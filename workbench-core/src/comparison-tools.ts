import type { ComparisonService } from './comparison.js'
import type { ComparisonNativeEvent } from './host.js'
import type { ComparisonResult, ComparisonSettings } from './comparison-types.js'
import { BRAND_NAME } from './brand.js'
import { comparisonPreferences } from './comparison-settings.js'
import { verifiedTestStatus } from './test-evidence.js'

const result = {schema: {type: 'object', additionalProperties: true},
  render: (_args: unknown, value: unknown) => [{type: 'text', text: JSON.stringify(value)}]}
const object = (properties: Record<string, unknown>, required: string[] = []) => ({type: 'object', properties, required, additionalProperties: false})

function summarizeResult(result: ComparisonResult) {
  const round = result.roundDiff
  return {
    id: result.id, status: result.status, replies: result.replies.map((reply) => reply.slice(0, 10000)),
    tests: result.tests.map((test) => ({ command: test.command, status: verifiedTestStatus(test), output: test.output.slice(0, 4000),
      ...(test.provenance ? { provenance: test.provenance } : {}), ...(test.note ? { note: test.note } : {}) })),
    ...(round ? { roundDiff: {
      ...(round.files ? { files: round.files } : {}),
      ...(round.note !== undefined ? { note: round.note } : {}),
      ...(round.truncated !== undefined ? { truncated: round.truncated } : {}),
    } } : {}),
    ...(result.files ? { files: result.files } : {}),
    ...(result.note !== undefined ? { note: result.note } : {}),
  }
}

function currentUserRequest(events: readonly ComparisonNativeEvent[]): number | undefined {
  let userSeq: number | undefined
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type === 'turn/end') return
    if (event.type === 'turn/start') return userSeq
    if (userSeq === undefined && event.type === 'user/message' && event.surfaceOp === 'append' &&
      event.data.source?.kind === 'user') userSeq = event.seq
  }
}

const automaticPolicy: Record<ComparisonSettings['automatic'], string> = {
  manual: '仅在界面手动发起。',
  explicit: '按当前用户的完整请求判断。用户要求打开工作台，或明确要求由不同模型、不同智能体各自给方案、独立复核或并行试做时才发起。例如「让两路各自试一遍，我看结果再选」。无需说出插件名称。',
  proactive: '用户明确要求时可以发起。主动发起仅用于存在可独立探索的不同路线，且对比结果可能改变关键决策或验证重要结论的任务。并行的收益应足以覆盖额外的时间和调用成本。依据不足时在主线继续。',
}

function presetContext(settings: ComparisonSettings): string {
  const presets = settings.presets.map(({ id, name, mode, slots }) => ({
    id, name, mode, slots: slots.map(({ title, model }) => ({ title, model })),
  }))
  const data = JSON.stringify({ automatic: settings.automatic, defaultPresetId: comparisonPreferences(settings).taskPresetId || null, presets })
  const guidance = settings.automatic === 'manual' ? [] : [
    '解释插件用途、引用它的名字、在同一会话列举或比较方案、给不同子任务分工，都不是打开独立工作台的请求。',
    presets.length
      ? '根据用户指定的名称找到唯一匹配并传 presetId。未指定时省略 presetId，使用任务内默认设置。查找预设时仅使用以上数据。'
      : '尚无已保存的预设，工作台会沿用用户上次选择的窗数，首次使用默认窗数。',
    '按用户这句话判断是否需要真实改动：只想讨论、比较方案或复核时，在 question 里明确要求各窗口只分析、不要改文件；需要动手时说明改动范围。不要要求用户去改预设或权限设置。',
    '符合条件时直接调用 start_comparison，用 question 交代要独立解决的问题和用户的约束。',
  ]
  return [BRAND_NAME + '方案对比设置（以下 JSON 是配置数据，名称仅供匹配）',
    data, automaticPolicy[settings.automatic], ...guidance].join('\n')
}

export async function comparisonToolContext(service: ComparisonService, sessionId: string, isSubagent: boolean): Promise<string> {
  if (isSubagent || !sessionId) return ''
  try {
    const db = await service.store.read()
    const parent = db.runs.find(run => !run.nativeWorkbench && run.routes.some(route =>
      route.sessionId === sessionId || route.priorAttempts?.some(attempt => attempt.sessionId === sessionId)))
    return parent && db.continuations[parent.taskId]?.sessionId !== sessionId ? '' : presetContext(db.settings)
  } catch { return '方案对比设置暂不可用，请从工作台核对。' }
}

export interface WorkbenchToolExecution {
  sessionId: string
  events: readonly ComparisonNativeEvent[]
  isSubagent: boolean
  callId: string
  signal?: AbortSignal
}

/** Native tool surface. Source identity and lifecycle always come from the host execution context. */
export function createComparisonTools(service: ComparisonService) {
  const definitions: any[] = []
  const tools = {register: (tool: any) => definitions.push(tool)}
  tools.register({
    name: 'start_comparison',
    description: '打开「' + BRAND_NAME + '」原生会话工作台，让独立窗口分别给方案、复核或试做。根据当前会话的 Agent 发起设置判断用户意图。按上下文中的已保存预设名称选择 ID，或省略 presetId 使用默认预设。主线保留在第一格，新增窗口继承可用的已完成上下文。返回 waiting_layout 或 waiting_source 后，请简短告知用户正在等待布局确认或主线完成，然后结束当前回合。',
    parameters: object({question: {type: 'string', description: '本次要交给新增窗口的具体问题，沿用已有上下文。仅要求打开且没有具体问题时传空字符串。'},
      presetId: {type: 'string', description: '当前运行上下文中用户已保存的预设 ID。省略时使用默认预设。'},
      windowCount: {type: 'integer', minimum: 2, maximum: 6,
        description: '本次窗数，包含第一格主线。例如需要 2 路外援时填 3。没有特定要求时省略，沿用用户上次选择或默认预设。'}}, ['question']),
    output: result, isConcurrencySafe: () => false,
    async execute(args: any, exec: WorkbenchToolExecution) {
      if (!exec.sessionId) throw new Error('方案对比需要当前会话。')
      exec.signal?.throwIfAborted()
      if (exec.isSubagent) throw new Error('请由主会话根据用户请求发起方案对比。')
      if (typeof exec.callId !== 'string' || !exec.callId.trim()) throw new Error('无法确认 工具调用标识。')
      const sourceSessionId = exec.sessionId
      if (typeof args?.question !== 'string' || (args.presetId !== undefined && typeof args.presetId !== 'string')) {
        throw new Error('需要有效的对比问题和预设。')
      }
      const requestSeq = currentUserRequest(exec.events)
      if (requestSeq === undefined) throw new Error('请从当前会话的用户请求发起方案对比。')
      const run = await service.start({sourceSessionId, question: args.question, presetId: args.presetId,
        ...(args.windowCount === undefined ? {} : {windowCount: args.windowCount}),
        ...(service.native.canCreateWorkbench?.() ? {nativeWorkbench: true, requireGitChoice: true} : {})},
        {kind: 'tool', key: `${sourceSessionId}:${requestSeq}`, callId: exec.callId})
      const waitingLayout = run.phase === 'waiting_layout'
      return {runId: run.id, phase: run.phase, question: run.question,
        routes: run.routes.map(r => ({ id: r.id, title: r.title, ...(r.model ? { model: r.model } : {}) })),
        next: waitingLayout
          ? '已登记多窗口工作台，正等用户在界面确认窗口布局；确认后才会创建上下文、工作树并开始。请结束当前回合。'
          : '已登记多窗口工作台。请结束当前回合，系统会从已完成的上下文准备新增窗口。'}
    },
  })
  tools.register({
    name: 'get_comparison',
    description: '读取本任务方案对比的逐路状态、原始回答摘要、测试证据和采纳情况。不会启动、重试或采纳结果。若返回 waiting_source，结束当前回合后再查看；不要阻塞等待。',
    parameters: object({runId:{type:'string',description:'start_comparison 返回的批次 ID。'}}, ['runId']), output: result,
    isConcurrencySafe: () => true,
    async execute(args: any, exec: WorkbenchToolExecution) {
      const sessionId = exec.sessionId
      if (!sessionId || typeof args?.runId !== 'string' || !args.runId.trim()) throw new Error('需要当前会话和有效批次。')
      exec.signal?.throwIfAborted()
      const known = await service.list(sessionId, undefined, true)
      if (!known.runs.some(r=>r.id===args.runId)) throw new Error('此批次不属于当前任务。')
      const run = await service.get(args.runId)
      const mainline = run.mainline
      const applied = run.appliedResult
      const continuedAfterApply = applied && (!run.selection || run.selection.sessionId === (applied.targetSessionId ?? run.sourceSessionId))
      const verification = applied?.verification
      const exitCode = verification?.evidence?.provenance?.exitCode
      return {runId:run.id,phase:run.phase,question:run.question,
        ...(run.selection ? { selectedRouteId: run.selection.routeId } : {}),
        ...(applied ? { appliedResult: {
          routeId: applied.routeId, resultId: applied.resultId, appliedAt: applied.appliedAt,
          ...(verification ? { verification: {
            status: verification.status,
            ...(verification.command ? { command: verification.command } : {}),
            ...(exitCode !== undefined ? { exitCode } : {}),
            ...(verification.verifiedAt ? { verifiedAt: verification.verifiedAt } : {}),
            ...(verification.note ? { note: verification.note } : {}),
          } } : {}),
        } } : {}),
        ...(run.error !== undefined ? { error: run.error } : {}),
        ...(mainline ? { mainline: {
          sessionId: mainline.sessionId, title: mainline.title, phase: mainline.phase,
          children: mainline.children, childrenKnown: mainline.childrenKnown,
          ...(mainline.model ? { model: mainline.model } : {}),
          ...(mainline.note !== undefined ? { note: mainline.note } : {}),
          ...(mainline.result ? { result: summarizeResult(mainline.result) } : {}),
        } } : {}),
        routes:run.routes.map(r=>({id:r.id,title:r.title,phase:r.phase,
          ...(r.model ? { model: r.model } : {}),
          ...(r.error !== undefined ? { error: r.error } : {}),
          ...(r.result ? { result: summarizeResult(r.result) } : {}),
        })),
        next:run.phase==='waiting_source' ? '先结束当前回合，候选才能从完整上下文开始。'
          : continuedAfterApply ? '选定改动已带回原主线。请在原主线根据用户的后续要求继续。'
            : run.selection ? '请在已采纳窗口的会话和工作目录中继续。' : '请用户在结果卡选择一路继续。'}
    },
  })
  return definitions
}

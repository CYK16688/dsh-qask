import { createComparisonTools } from '../../workbench-core/src/comparison-tools.js'
import type { ComparisonSettings } from '../../workbench-core/src/comparison-types.js'
import { ComparisonError, type ComparisonService } from './comparison.js'
import { isNativeSubagent } from './comparison-native.js'
import { optionalDshService } from './optional-host-service.js'

interface ToolActivationContext {
  agent: any
  signal: AbortSignal
}

async function resolvePreset(service: ComparisonService, args: unknown): Promise<unknown> {
  const input = args as Record<string, unknown> | null
  if (input?.presetName === undefined) return args
  if (typeof input.presetName !== 'string' || !input.presetName.trim() || input.presetId !== undefined) {
    throw new ComparisonError('bad-request', '请提供一个预设名称或一个预设 ID。')
  }
  const name = input.presetName.trim()
  const matches = (await service.settings()).presets.filter(preset => preset.name === name)
  if (matches.length !== 1) {
    throw new ComparisonError('needs-configuration', matches.length
      ? '有多个同名预设，请在「请外援」中选择。' : '找不到指定的预设，请核对名称。')
  }
  return { ...input, presetId: matches[0].id }
}

export function registerComparisonTools(scope: any, service: ComparisonService): void {
  const tools = optionalDshService(scope, 'tools')
  if (!tools?.register) return
  service.native.activateTools(scope)
  const [start, read] = createComparisonTools(service)
  let automatic: ComparisonSettings['automatic'] = 'explicit'
  const stepAccess = new WeakMap<ToolActivationContext, ReturnType<ComparisonService['store']['readToolAccess']>>()

  function accessForStep(context: ToolActivationContext) {
    let access = stepAccess.get(context)
    if (!access) {
      access = service.store.readToolAccess()
      stepAccess.set(context, access)
    }
    return access
  }

  async function available(context: ToolActivationContext, startTool: boolean): Promise<boolean> {
    const { agent, signal } = context
    const sessionId = agent?.session?.header?.id
    if (!sessionId || signal.aborted) return false
    try {
      if (isNativeSubagent(agent)) return false
      const access = await accessForStep(context)
      if (signal.aborted || access.restrictedSessions.has(sessionId)) return false
      if (!startTool) return access.resultSessions.has(sessionId)
      automatic = access.automatic
      return automatic !== 'manual'
    } catch {
      return false
    }
  }

  const execution = (exec: any) => ({
    sessionId: exec.agent?.session?.header?.id,
    events: exec.agent?.session?.snapshotEvents?.() ?? [],
    isSubagent: isNativeSubagent(exec.agent), callId: exec.callId, signal: exec.signal,
  })
  tools.register({
    ...start,
    get description() {
      const use = '用户明确要求其他模型或独立窗口另行出方案、复核或并行试做时，打开「请外援」。同一会话里的方案讨论由当前会话回答。'
      return automatic === 'proactive' ? use + '只有独立验证可能改变关键决策时才主动发起。' : use
    },
    parameters: { ...start.parameters, properties: { ...start.parameters.properties,
      question: {type: 'string', description: '交给独立窗口的问题和用户约束。只要求打开时传空字符串。'},
      presetName: {type: 'string', description: '用户指定的预设名称。省略时使用默认预设。'},
      presetId: {type: 'string', description: '已知的预设 ID。'},
    }},
    execute: (args: unknown, exec: any) => service.store.data.run(async () => {
      const context = execution(exec)
      context.signal?.throwIfAborted()
      if (context.isSubagent) throw new ComparisonError('forbidden', '请由主会话根据用户请求发起方案对比。')
      return start.execute(await resolvePreset(service, args), context)
    }),
  }, {when: (context: ToolActivationContext) => available(context, true)})
  tools.register({
    ...read,
    execute: (args: unknown, exec: any) => service.store.data.run(() => read.execute(args, execution(exec))),
  }, {when: (context: ToolActivationContext) => available(context, false)})
}

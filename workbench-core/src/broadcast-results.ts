import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { BroadcastMode, PaneTurnStatus } from './broadcast-types.js'
import { platformName } from './platform.js'
import { runGitText } from './safe-git.js'
import { TEST_CHECKOUT_RECORD, type TestEvidence, type TestCheckoutVersion } from './test-evidence.js'

export interface WorktreeBaseline { path: string; cwd: string; commit: string; dirty: boolean }
type RoundFileStat = { path: string; added: number; removed: number } | { path: string; binary: true }
export interface WorktreeDiff {
  patch?: string
  files?: string[]
  stats?: RoundFileStat[]
  truncated?: boolean
  note?: string
  source?: 'dsh-turn'
}
export interface BroadcastAttachment { name: string; type: string; size: number }
export interface BroadcastTarget {
  paneId: string
  sessionId: string
  title: string
  requestId: string
  attemptedAt: number
  delivery: PaneTurnStatus | 'sending'
  note?: string
  baseline?: WorktreeBaseline
  sharedCheckout?: boolean
  diff?: WorktreeDiff
}
export interface BroadcastBatch {
  id: string
  createdAt: string
  text: string
  mode: BroadcastMode
  attachments?: BroadcastAttachment[]
  attachmentCacheKey?: string
  targets: BroadcastTarget[]
}
export type { TestEvidence } from './test-evidence.js'
export interface TestEvidenceOptions {
  testCommand?: string
  sessionId?: string
  initialCwd?: string
  wholeTurn?: boolean
}
export interface BroadcastExecution {
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  replies: string[]
  tests: TestEvidence[]
  model?: string
  sharedTurn: boolean
  effectiveText?: string
  changeSeq?: number
}
export interface BroadcastResultTarget extends BroadcastTarget {
  execution?: BroadcastExecution
  evidenceUnavailable?: boolean
  canContinue: boolean
  effectiveText?: string
  retry?: 'ready' | 'attachments'
  retryTextOnly?: boolean
  attachments?: BroadcastAttachment[]
}
export interface BroadcastResults {
  batches: Pick<BroadcastBatch, 'id' | 'createdAt' | 'text'>[]
  batch?: Omit<BroadcastBatch, 'targets'> & { targets: BroadcastResultTarget[] }
}

interface PersistedMessage {
  id?: string
  content?: unknown
  source?: { kind?: unknown; rpcId?: unknown; callId?: unknown; model?: unknown }
  toolCallId?: string
  isError?: boolean
}
export interface PersistedEvent {
  type?: unknown
  seq?: unknown
  data?: (PersistedMessage & {
    message?: PersistedMessage
    turn?: number
    reason?: { kind?: string }
    callId?: string
    subCallId?: string
    name?: string
    arguments?: unknown
    meta?: { exitCode?: number; cwd?: string }
    cwd?: string
    checkout?: TestCheckoutVersion
    command?: string
    sessionId?: string
    exitCode?: number
    jobId?: string
    owner?: string
    kind?: string
    toolCall?: { callId?: string; subCallId?: string }
    cause?: string
    producerReported?: boolean
    detail?: string
    target?: 'next-turn' | 'next-step'
    start?: number
    removedCount?: number
    inserted?: PersistedMessage[]
    outcome?: string
  }) | null
}

export function contentText(content: unknown): string | null {
  if (!Array.isArray(content)) return null
  const parts = content.filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
  return parts.length ? parts.join('\n') : null
}

const shellTools = new Set(['bash', 'pwsh', 'powershell', 'shell', 'terminal'])
const testInvocation = '(?:pytest|vitest|jest|ctest|rspec|node\\s+--test|(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?test|(?:go|cargo|swift|dotnet)\\s+test|python\\d*\\s+-m\\s+(?:pytest|unittest)|make\\s+test)(?=$|[\\s;&|<>])'
const knownTest = new RegExp('(?:^|[\\s;&|])' + testInvocation)
const directTest = new RegExp('^' + testInvocation)

export function testCommand(data: NonNullable<PersistedEvent['data']>, expected?: string): { command: string; standalone: boolean } | undefined {
  if (!data.name || !shellTools.has(data.name)) return
  try {
    const args = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments
    const command = typeof args?.command === 'string' ? args.command.trim() : ''
    const configured = Boolean(command) && command === expected?.trim()
    if (!configured && !knownTest.test(command)) return
    // Shell operators or substitution make one exit status ambiguous, including inside a wrapper command.
    const standalone = (configured || directTest.test(command)) && !/[;&|<>()`$!#\r\n]/.test(command)
    return { command, standalone }
  } catch { /* An incomplete tool call has no command to display yet. */ }
}

interface RecordedTest {
  evidence: TestEvidence & { provenance: NonNullable<TestEvidence['provenance']> }
  witnessed?: {cwd: string; exitCode: number; checkout: TestCheckoutVersion}
  result?: { message: PersistedMessage; seq?: number; meta?: NonNullable<PersistedEvent['data']>['meta'] }
}

function nativeCwd(value: unknown): string | undefined {
  return typeof value === 'string' && isAbsolute(value) && !/[\0\r\n]/.test(value) ? value : undefined
}

function processExitCode(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 255 ? value : undefined
}

function finishTest(test: RecordedTest, jobExit?: number | null): TestEvidence {
  const { evidence, result } = test
  if (!result) return evidence
  const { message, seq, meta } = result
  const output = contentText(message.content) ?? ''
  const witnessed = test.witnessed?.cwd === nativeCwd(meta?.cwd) ? test.witnessed : undefined
  const toolExit = processExitCode(meta?.exitCode) ?? witnessed?.exitCode
  const conflicting = (witnessed && toolExit !== witnessed.exitCode) || jobExit === null || (jobExit !== undefined && toolExit !== undefined && jobExit !== toolExit)
  const exitCode = conflicting ? undefined : toolExit ?? jobExit ?? undefined
  const status = !evidence.provenance.standalone || exitCode === undefined || (exitCode === 0 && message.isError)
    ? 'reported' : exitCode === 0 ? 'passed' : 'failed'
  const note = !evidence.provenance.standalone ? '命令包含组合、包装或其他操作，无法单独确认测试退出状态。'
    : conflicting || (exitCode === 0 && message.isError) ? '原生退出记录不一致。'
    : exitCode === undefined ? platformName() + ' 未记录该命令的进程退出码。' : undefined
  return { ...evidence, status, output: output.length > 12000 ? `${output.slice(0, 12000)}\n…（输出已截断）` : output,
    provenance: { ...evidence.provenance, cwd: nativeCwd(meta?.cwd) ?? evidence.provenance.cwd, resultSeq: seq, exitCode,
      ...(witnessed && !conflicting ? {checkout: witnessed.checkout} : {}) },
    ...(note ? { note } : {}) }
}

export function broadcastMessageMatches(message: PersistedMessage, requestId: string, messageId?: string): boolean {
  return message.source?.rpcId === requestId || message.id === `msg-${requestId}` ||
    (messageId !== undefined && message.id === messageId)
}

/** Reconstruct pending queue entries and the turn which consumed the request. */
export function readBroadcastProgress(events: readonly (PersistedEvent | null)[], requestId: string, messageId?: string,
  options: TestEvidenceOptions = {}): {
  execution?: BroadcastExecution
  pending?: 'queued' | 'steered'
  effectiveText?: string
  cancelled: boolean
} {
  let currentTurn: number | undefined
  let targetTurn: number | undefined
  let userMessages = 0
  let status: BroadcastExecution['status'] = 'running'
  let laterTurn = false
  let sharedTurn = false
  let effectiveText: string | undefined
  let changeSeq: number | undefined
  let cancelled = false
  const inbox = { 'next-turn': [] as PersistedMessage[], 'next-step': [] as PersistedMessage[] }
  const matches = (message: PersistedMessage) => broadcastMessageMatches(message, requestId, messageId)
  let model: string | undefined
  const replies: string[] = []
  const tests = new Map<string, RecordedTest>()
  const jobs = new Map<string, string>()
  const jobExits = new Map<string, number | null>()
  let cwd = nativeCwd(options.initialCwd)
  for (const event of events) {
    const data = event?.data
    if (!data) continue
    const message = data.message ?? data
    if (event.type === 'working-directory/change') cwd = nativeCwd(data.cwd)
    // This DSH build records shell exits in job events and keeps only cwd in tool/result.meta.
    if (event.type === 'job/settled' && data.owner === options.sessionId && options.sessionId && data.jobId &&
      data.cause === 'producer' && data.producerReported === true) {
      const callId = jobs.get(data.jobId)
      const settledCallId = data.toolCall?.subCallId ?? data.toolCall?.callId
      const match = /^exit code: (\d+)$/.exec(data.detail ?? '')
      const exit = match && processExitCode(Number(match[1]))
      if (callId && (!settledCallId || settledCallId === callId) && typeof exit === 'number') {
        const previous = jobExits.get(callId)
        jobExits.set(callId, previous === undefined || previous === exit ? exit : null)
      }
    }
    if (event.type === 'agent/inbox/spliced' && (data.target === 'next-turn' || data.target === 'next-step')
      && typeof data.start === 'number' && Array.isArray(data.inserted)) {
      const removed = inbox[data.target].splice(data.start, data.removedCount ?? 0, ...data.inserted)
      if (removed.some(matches) && data.outcome === 'canceled') cancelled = true
      if (data.inserted.some(matches)) cancelled = false
      continue
    }
    if (event.type === 'turn/start') {
      if (targetTurn !== undefined && data.turn !== targetTurn) laterTurn = true
      currentTurn = data.turn
      userMessages = 0
    }
    if (event.type === 'user/message' && message.source?.kind === 'user') {
      const match = matches(message)
      if (!match || !options.wholeTurn) userMessages++
      if (match) {
        targetTurn = data.turn ?? currentTurn
        effectiveText = contentText(message.content) ?? ''
      }
      if (targetTurn !== undefined && (data.turn ?? currentTurn) === targetTurn) sharedTurn ||= userMessages > 1
    }
    if (targetTurn === undefined || (data.turn ?? currentTurn) !== targetTurn) continue
    const seq = typeof event.seq === 'number' ? event.seq : undefined
    if (event.type === 'assistant/message') {
      if (typeof message.source?.model === 'string') model = message.source.model
      const text = contentText(message.content)
      if (text !== null) replies.push(text)
    } else if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch') {
      const callId = event.type === 'tool/call' ? data.callId : data.subCallId
      if (!callId) continue
      let test = tests.get(callId)
      if (!test) {
        const spec = testCommand(data, options.testCommand)
        if (!spec) continue
        test = { evidence: { command: spec.command, output: '', status: 'running', provenance: {
          sessionId: options.sessionId, turn: targetTurn, cwd, standalone: spec.standalone, callSeq: seq,
        } } }
        tests.set(callId, test)
      }
      if (event.type === 'tool/ptc-dispatch') test.result = { message: data, seq, meta: data.meta }
    } else if (event.type === TEST_CHECKOUT_RECORD && options.sessionId && data.sessionId === options.sessionId) {
      const test = data.callId && tests.get(data.callId)
      const exitCode = processExitCode(data.exitCode)
      if (test && !test.result && test.evidence.command === data.command && data.checkout && data.cwd && exitCode !== undefined) {
        test.witnessed = {cwd: data.cwd, exitCode, checkout: data.checkout}
      }
    } else if (event.type === 'job/registered' && options.sessionId && data.owner === options.sessionId &&
      data.kind && shellTools.has(data.kind) && data.jobId) {
      const callId = data.toolCall?.subCallId ?? data.toolCall?.callId
      if (callId && tests.has(callId)) jobs.set(data.jobId, callId)
    } else if (event.type === 'tool/result') {
      const callId = message.toolCallId ?? message.source?.callId
      const test = typeof callId === 'string' ? tests.get(callId) : undefined
      if (!test) continue
      test.result = { message, seq, meta: data.meta }
    } else if (event.type === 'workspace/changes' && typeof event.seq === 'number') {
      changeSeq = event.seq
    } else if (event.type === 'turn/end') {
      const reason = data.reason?.kind
      status = reason === 'completed' ? 'completed' : reason === 'error' || reason === 'failed' ? 'failed' : 'interrupted'
    }
  }
  if (targetTurn !== undefined) {
    if (laterTurn && status === 'running') status = 'interrupted'
    return { execution: { status, replies, tests: [...tests].map(([id, test]) => finishTest(test, jobExits.get(id))),
      model, sharedTurn, effectiveText, changeSeq }, cancelled: false }
  }
  const queued = inbox['next-turn'].find(matches)
  const steered = inbox['next-step'].find(matches)
  const message = queued ?? steered
  if (message) return { pending: queued ? 'queued' : 'steered', effectiveText: contentText(message.content) ?? '', cancelled: false }
  return { cancelled }
}

const visiblePaths = ['--', '.', ':(exclude,top).dsh/multipane', ':(exclude,top).worktrees']
const maxPatch = 64_000

// A pane's checkout is user-controlled, so every git call goes through the
// shared hardened runner; keep the tight limits this read path always used.
function git(cwd: string, args: string[]): Promise<string> {
  return runGitText(cwd, args, { timeout: 4000, maxBytes: 256_000 })
}

export async function worktreeBaseline(cwd: string): Promise<WorktreeBaseline | undefined> {
  const path = await worktreeRoot(cwd)
  if (!path) return
  try {
    const commit = (await git(path, ['rev-parse', '--verify', 'HEAD'])).trim()
    const dirty = Boolean(await git(path, ['status', '--porcelain=v1', ...visiblePaths]))
    return { path, cwd, commit, dirty }
  } catch { return undefined }
}

export async function worktreeRoot(cwd: string): Promise<string | undefined> {
  try { return (await git(cwd, ['rev-parse', '--show-toplevel'])).trimEnd() }
  catch { return undefined }
}

interface DiffHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }
export interface NativeWorkspaceChanges {
  summary(sessionId: string, seq: number): { cwd: string; files: { path: string; added?: number; deleted?: number; binary?: boolean; oversized?: boolean }[]; total: number; note?: string } | undefined
  diff(sessionId: string, seq: number, index: number, signal: AbortSignal): Promise<
    { kind: 'text'; before: boolean; after: boolean; hunks: DiffHunk[] } | { kind: 'binary' | 'oversized' } | undefined>
}

export async function readNativeWorktreeDiff(service: NativeWorkspaceChanges, sessionId: string, seq: number,
  baseline: Pick<WorktreeBaseline, 'path' | 'cwd'>): Promise<WorktreeDiff | undefined> {
  const summary = service.summary(sessionId, seq)
  if (!summary) return
  if (summary.cwd !== baseline.cwd) return { source: 'dsh-turn', note: '工作目录已切换，无法确认该差异属于发送时的工作树。' }
  let patch = ''
  const files = new Set<string>()
  const stats: RoundFileStat[] = []
  let truncated = summary.files.length < summary.total
  const signal = AbortSignal.timeout(8000)
  for (const [index, file] of summary.files.entries()) {
    const path = relative(baseline.path, resolve(summary.cwd, file.path)).split(sep).join('/')
    if (!path || path === '..' || path.startsWith('../') || isAbsolute(path) ||
      path.startsWith('.dsh/multipane/') || path.startsWith('.worktrees/')) { truncated = true; continue }
    files.add(path)
    // DSH already computed numstat for this turn. Keep it even if the preview is clipped.
    const { added, deleted } = file
    const hasCounts = typeof added === 'number' && Number.isSafeInteger(added) && added >= 0 &&
      typeof deleted === 'number' && Number.isSafeInteger(deleted) && deleted >= 0
    if (file.binary) stats.push({ path, binary: true })
    else if (!file.oversized && hasCounts) stats.push({ path, added, removed: deleted })
    if (patch.length >= maxPatch || signal.aborted) { truncated = true; continue }
    const display = /[\r\n\t]/.test(path) ? JSON.stringify(path) : path
    const diff = await service.diff(sessionId, seq, index, signal).catch(() => undefined)
    if (!diff) { truncated = true; continue }
    patch += `diff --git a/${display} b/${display}\n`
    if (diff.kind !== 'text') {
      if (diff.kind === 'binary' && !file.binary && !hasCounts) stats.push({ path, binary: true })
      patch += diff.kind === 'binary' ? '二进制文件已更改\n' : '文件过大，无法展示文本差异\n'
      continue
    }
    patch += `--- ${diff.before ? 'a/' + display : '/dev/null'}\n+++ ${diff.after ? 'b/' + display : '/dev/null'}\n`
    if (!hasCounts && !file.oversized && !file.binary) {
      // Other hosts may expose only structured hunks, whose lines are all body lines.
      let added = 0
      let removed = 0
      for (const hunk of diff.hunks) for (const line of hunk.lines) {
        if (line.startsWith('+')) added++
        else if (line.startsWith('-')) removed++
      }
      stats.push({ path, added, removed })
    }
    for (const hunk of diff.hunks) {
      patch += `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join('\n')}\n`
      if (patch.length >= maxPatch) break
    }
  }
  return { source: 'dsh-turn', patch: patch.slice(0, maxPatch), files: [...files], stats, truncated: truncated || patch.length > maxPatch,
    ...(summary.note ? { note: summary.note } : {}) }
}

// Pure view-model helpers shared by the comparison workbench: label maps,
// phase normalisers, result summaries, batch grouping and small formatting
// utilities. Moved out of comparison-client.ts so the component file stays
// about rendering and state; behaviour is unchanged.
import { browserStorage } from './browser-storage.js'
import type { BroadcastFile, FileUploadService } from './broadcast-composer.js'
import type { BroadcastMode } from './host-contract.js'
import type { Reply } from './host-contract.js'
import type {
  ComparisonAttachment, ComparisonBroadcast, ComparisonBroadcastSubmission, ComparisonCleanupPreview, ComparisonDispatch, ComparisonMainline,
  TaskAdoptionCleanupPreview, ComparisonModel, ComparisonResult,
  ComparisonRoute, ComparisonRun, ComparisonSelection, ComparisonSlot, ComparisonStandaloneStart,
  WorkbenchGroup,
} from '../../workbench-core/src/comparison-types.js'
import { PRESETS } from './layout-ui.js'
import type { LayoutPresetId } from '../../workbench-core/src/layout.js'
import type { InitialGitPreview, WorkbenchGitState } from '../../workbench-core/src/comparison-git-setup.js'
import type { IntegrationPreview, IntegrationStep } from '../../workbench-core/src/comparison-git-merge.js'
import { comparisonPreferences } from '../../workbench-core/src/comparison-settings.js'
import type { NativeConversationKit } from './host-contract.js'
import type { PaneLayout } from '../../workbench-core/src/store.js'
import type { OpenWorkbenchGroupMenu } from './workbench-groups.js'
import type { WebChatSite } from './web-chat-settings.js'
import { verifiedTestStatus } from '../../workbench-core/src/test-evidence.js'
import type { WorkbenchAdoptionCapabilities } from '../../workbench-core/src/host.js'

export interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), dependencies: readonly unknown[]): void
}

export type ComparisonOpenIntent = { webReturnView?: ComparisonWebReturnView; focusRouteId?: string } & (
  | { entry: 'task'; sourceSessionId: string; runId?: string; continueRoute?: boolean; freshLaunch?: true; nativeWorkbench?: true; key: number }
  | { entry: 'standalone'; sourceSessionId?: never; cwd?: string; contextSessionId?: string; fresh?: boolean; runId?: string; continueRoute?: boolean; nativeWorkbench?: true; cleanupOnly?: true; key: number }
)

export interface WorkbenchProps extends NativeConversationKit {
  intent: ComparisonOpenIntent
  nativeLinkSidebar?: boolean
  sourceTitle?: string
  onOpen(sourceSessionId: string, runId?: string, continueRoute?: boolean): void
  onVisibleSession(key: number, sessionId?: string): void
  onVisibleRun?(key: number, runId?: string): void
  onOpenGroup?(group: WorkbenchGroup): void
  onOpenSession?(sessionId: string): boolean | void
  onStandaloneRun?(runId: string): void
  onStandalone?(cwd: string): void
  onOrdinary?(): void
  onWeb?(runId: string, view: ComparisonWebReturnView): void
  onWebSitesSaved?(sites: readonly WebChatSite[]): void
  /** Toolbar overflow trigger with the local menu as its factory fallback. */
  renderToolsTrigger?(actions: ToolsMenuAction[], label: string, fallback: any): any
  onExit(): void
}

export interface PaneMenuAction { label: string; run(): void }
export interface ToolsMenuAction { label: string; run(): void; disabled?: boolean; dialog?: boolean }

export interface Services {
  requireWorkbenchWorktrees?: boolean
  directWorktreeCleanupOnly?: boolean
  workbenchCleanupActions?: boolean
  explicitWorkbenchActions?: boolean
  keepOtherWindowsOnAdoption?: boolean
  prepareConflictsWithGit?(preview: IntegrationPreview, step: IntegrationStep, cwd?: string):
    {waiting?: string; instructions?: string[]; prompt?: string} | undefined
  webSettingsInWorkbench?: boolean
  adoption?: WorkbenchAdoptionCapabilities & { reviewBeforeAdoption?: boolean }
  localizeLabel?(label: string): string
  request(method: string, payload: object, signal?: AbortSignal): Promise<Reply>
  NativeConversation: (props: any) => any
  BroadcastComposer: (props: any) => any
  MarkdownText?: any
  Modal?: any
  Button?: any
  fileUpload?: FileUploadService
  directoryPicker?(): (() => Promise<string | undefined>) | undefined
  registerProjectDirectory?(path: string): Promise<string>
  appendNativeDraft?(sessionId: string, text: string): boolean
  readNativeDraft?(sessionId: string): 'empty' | 'present' | 'busy' | 'unknown'
  preserveNativeDraft?(sessionId: string): boolean
  captureRoundDrafts?(run: ComparisonRun, decisionId: string, routeIds?: readonly string[]): void
  restoreRoundDrafts?(run: ComparisonRun, routeIds?: readonly string[]): void
  clearRoundDrafts?(runId: string): void
  discardNativeDraft?(sessionId: string): boolean
  openWorkspaceDirectory?(cwd: string): Promise<boolean>
  canReviewWorkspaceChanges?(): boolean
  reviewWorkspaceChanges?(sessionId: string): boolean
  workbenchArchiving?: boolean
  openSessionMenu?(sessionId: string, title: string, point: { x: number; y: number }): boolean
  canOpenGroupMenu?(): boolean
  openGroupMenu?: OpenWorkbenchGroupMenu
  openPaneMenu?(actions: PaneMenuAction[], point: { x: number; y: number }): boolean
  dissolveGroup?(group: WorkbenchGroup): void
  onWorkbenchArchived?(group: WorkbenchGroup, archivedAt: string): void
}

export const G: any = globalThis
export const cls = (name: string) => 'dsh-comparison__' + name
export const mp = (name: string) => 'dsh-multipane__' + name
export const cacheId = (runId: string) => 'comparison:' + runId
export const broadcastCacheId = (runId: string, batchId: string) => cacheId(runId) + ':broadcast:' + batchId
export const modelKey = ({ provider, model }: ComparisonModel) => JSON.stringify([provider, model])
export const modelLabel = (model: ComparisonModel) => [model.provider, model.model].filter(Boolean).join(' / ')
/** The sandbox actually in effect for a window, shown as a fact (not a control). */
export const permissionLabel: Record<string, string> = {
  'read-only': '只读', 'workspace-write': '可写', 'danger-full-access': '完全访问',
}
export const routeLabel: Record<ComparisonRoute['phase'], string> = {
  idle: '待发送', pending: '等待准备', preparing: '准备中', 'needs-attachments': '等待附件', queued: '已排队', sent: '已接收',
  steered: '已提交引导', running: '执行中', completed: '已完成', failed: '失败', interrupted: '已中断',
  cancelled: '已取消', uncertain: '状态未确认', 'not-sent': '尚未发送',
}
export const runLabel: Record<ComparisonRun['phase'], string> = {
  waiting_source: '等待主线', waiting_layout: '等待确认布局', preparing: '准备中', running: '对比中', ready: '已完成',
  needs_attention: '需要处理', cancelled: '已取消',
}
// Plain-language label for the states a person needs to see. The fine-grained routeLabel
// above still drives data-phase and tooltips; only the visible text collapses to these words.
export const plainLabels = { idle: '待发送', preparing: '准备中', running: '在回答', completed: '完成', attention: '需要你处理' } as const
type PlainPhase = keyof typeof plainLabels
export function plainRoutePhase(phase: ComparisonRoute['phase']): PlainPhase {
  if (phase === 'idle') return 'idle'
  if (phase === 'completed') return 'completed'
  if (phase === 'failed' || phase === 'interrupted' || phase === 'cancelled' || phase === 'uncertain') return 'attention'
  if (phase === 'running' || phase === 'queued' || phase === 'sent' || phase === 'steered') return 'running'
  return 'preparing'
}
export function windowReplyLabel(phase?: ComparisonRoute['phase'] | 'unavailable'): string | undefined {
  switch (phase) {
    case undefined:
    case 'idle': return undefined
    case 'queued':
    case 'sent':
    case 'steered': return '已排队'
    case 'running': return '回答中'
    case 'completed': return '已完成'
    case 'unavailable': return mainlineStatus.unavailable
    default: return plainLabels[plainRoutePhase(phase)]
  }
}
export function plainRunPhase(phase: ComparisonRun['phase']): PlainPhase {
  if (phase === 'ready') return 'completed'
  if (phase === 'needs_attention' || phase === 'cancelled') return 'attention'
  if (phase === 'running') return 'running'
  return 'preparing'
}
export const mainlineId = 'mainline'
export const mainlineLabel = () => '主线'
export const mainlineStatus: Record<ComparisonMainline['phase'], string> = {
  running: '执行中', queued: '已排队', idle: '空闲', completed: '已完成',
  failed: '失败', interrupted: '已中断', unavailable: '状态暂不可用',
}
export const childStatus: Record<string, string> = {
  archived: '已归档', inactive: '未执行', unknown: '状态未确认',
}
export const testLabel = { passed: '通过', failed: '失败', running: '未记录到退出结果', reported: '未核实' }

export function resultTestSummary(result: ComparisonResult) {
  let passed = 0
  let failed = 0
  for (const test of result.tests) {
    const status = verifiedTestStatus(test)
    if (status === 'passed') passed++
    if (status === 'failed') failed++
  }
  const unverified = result.tests.length - passed - failed
  const text = [passed && `通过 ${passed}`, failed && `失败 ${failed}`, unverified && `未核实 ${unverified}`].filter(Boolean).join(' · ')
  return { text: text || '无测试记录', status: failed ? 'failed' : unverified ? 'unverified' : passed ? 'passed' : undefined }
}

export function resultChangeSummary(result: ComparisonResult): string {
  const round = result.roundDiff
  if (result.sharedTurn) return '共享轮次'
  if (round?.files?.length) return `${round.truncated ? '≥' : ''}${round.files.length} 个文件`
  return round?.files && !round.truncated ? '无改动' : '改动待核实'
}

export const continueHere = () => '在此窗口继续'
export const bringBackToMainline = () => '带回原主线'
export const mergeThisWindow = () => '合入此窗口'
export const mergeWindows = () => '合入多个窗口'

export function adoptionLabel(run: ComparisonRun, route: ComparisonRoute): string {
  if (route.id === mainlineId) return '保留主线'
  return run.nativeWorkbench && run.entry === 'task' ? bringBackToMainline() : continueHere()
}
export const retryable = new Set<ComparisonRoute['phase']>(['failed', 'interrupted', 'cancelled'])
export const busyRoutes = new Set<ComparisonRoute['phase']>(['preparing', 'pending', 'needs-attachments', 'queued', 'sent', 'steered', 'running'])
const followupReady = new Set<ComparisonRoute['phase']>(['idle', 'completed', 'failed', 'interrupted', 'cancelled', 'not-sent', 'queued', 'sent', 'steered', 'running'])
export const resendableBroadcast = new Set<ComparisonDispatch['phase']>(['not-sent', 'uncertain', 'cancelled'])
export const cancellableBroadcast = new Set<ComparisonDispatch['phase']>(['not-sent', 'queued', 'steered', 'sent', 'uncertain'])
const emptyModel: ComparisonModel = { provider: '', model: '' }
export const emptyDraft = { text: '', files: [] as BroadcastFile[] }

export interface AttemptIdentity { sessionId: string; cwd?: string; cleanedAt?: string; purgedAt?: string }
interface Evidence extends AttemptIdentity { result: ComparisonResult; question?: string; mode?: BroadcastMode; pending?: true }
export interface ResultTarget { runId: string; routeId: string; resultId: string }
export interface BroadcastAttempt {
  runId: string; input: ComparisonBroadcastSubmission & { clientRequestId: string }; files: BroadcastFile[]; uncertainSince?: number
}
export interface ApplicationDestination { sessionId: string; route?: ComparisonRoute }
export interface ApplicationPreview {
  fingerprint: string
  patch: string
  files: string[]
  canApply: boolean
  targetCwd: string
  targetSessionId?: string
  targetBranch?: string
  reason?: string
  truncated?: boolean
}
export interface ApplicationReview {
  target: ResultTarget; targetSessionId: string; preview?: ApplicationPreview; loading?: boolean; error?: string
}
export interface TaskAdoptionPreview {
  notice?: string
  kind: 'text' | 'code'
  canApply: boolean
  reason?: string
  fingerprint: string
  reply: string
  targetSessionId: string
  targetCwd: string
  application?: ApplicationPreview
  cleanup?: TaskAdoptionCleanupPreview
}
export interface TaskAdoptionRecovery {
  fingerprint: string
  code: 'none' | 'applied' | 'not-applied' | 'unknown'
  context: 'saved' | 'missing' | 'unknown'
  targetCwd: string
  canContinue: boolean
  canEnd: boolean
  reason?: string
  endReason?: string
}
export interface TaskAdoptionReview { target: ResultTarget; preview?: TaskAdoptionPreview; error?: string; loading?: boolean;
  recovery?: {preview?: TaskAdoptionRecovery} }
export interface SelectionReply {
  run: ComparisonRun
  sessionId: string
}
export type StandaloneStart = Omit<ComparisonStandaloneStart, 'clientRequestId'>
export interface WorktreePreparationRequest { runId: string; routeId: string; sessionId: string; decisionId: string }
type GitLaunch = { entry: 'standalone'; payload: StandaloneStart } | { entry: 'task'; runId: string }
  | { entry: 'prepare'; request: WorktreePreparationRequest; title: string }
export interface GitSetupReview {
  launch: GitLaunch
  cwd: string
  git?: WorkbenchGitState
  preview?: InitialGitPreview
  paths?: string[]
  filesExpanded?: boolean
  /** The first commit preview is being read; the dialog shows it only once it is known. */
  loading?: boolean
  error?: string
}
export interface MergeContinuation { run: ComparisonRun; routeId: string; sessionId: string }
export interface ResizeGitPreview {
  originalCommit: string
  latestCommit: string
  branch?: string
  dirty: boolean
}
export interface ResizeReview {
  preset: typeof PRESETS[number]
  windowIds: string[]
  removeIds: string[]
  removal?: {
    single?: ComparisonRoute
    preview?: ComparisonCleanupPreview
    unavailable?: boolean
    deleteIds: string[]
  }
  git?: ResizeGitPreview
  baseChoice?: 'latest' | 'original'
  stale?: boolean
  error?: string
}
export type DefaultLayout = ReturnType<typeof comparisonPreferences>['defaultLayout']
export type SettingsPage = 'workbench' | 'agent' | 'worktree' | 'web'
export const startupLayout = (layout: DefaultLayout): LayoutPresetId => layout === 'auto' ? 'dual' : layout
export const lastLayoutKey = (cwd: string) => 'dsh-multipane:last-layout:' + cwd

export function lastLayout(cwd: string): LayoutPresetId | undefined {
  try {
    const stored = browserStorage()?.getItem(lastLayoutKey(cwd))
    return PRESETS.find(preset => preset.id === stored)?.id
  } catch { return undefined }
}
export interface ComparisonPresentation {
  layout: 'single' | 'multiple'
  choice?: PaneLayout
  defaultLayout: DefaultLayout
  focused?: string
  manuallyFocusedDecision?: string
}

export interface ComparisonWebReturnView extends ComparisonPresentation {
  tab: 'conversation' | 'results'
  broadcastId: string | null
  versions: Record<string, string>
  historicalPane: (AttemptIdentity & { routeId: string }) | null
  maximized: boolean
}

export type GroupListState = { scope: string } & (
  { status: 'ready'; groups: WorkbenchGroup[] } |
  { status: 'unsupported' } |
  { status: 'error'; message: string }
)

export const presentationKey = (id: string) => 'dsh-multipane.presentation.' + id

export function savedPresentation(id?: string): ComparisonPresentation | undefined {
  if (!id) return
  try {
    const value = JSON.parse(browserStorage()?.getItem(presentationKey(id)) ?? 'null')
    if (value && (value.layout === 'single' || value.layout === 'multiple')
      && (value.defaultLayout === 'auto' || PRESETS.some((preset) => preset.id === value.defaultLayout))) {
      return { ...value, focused: typeof value.focused === 'string' ? value.focused : undefined }
    }
  } catch { /* Local presentation can be reconstructed when storage is unavailable. */ }
}

/** Remove local-only records once the host has deleted the workbench itself. */
export function clearWorkbenchLocalState(runId: string): void {
  const storage = browserStorage()
  if (!storage?.removeItem || !runId) return
  for (const key of [presentationKey(runId), 'qask:adoption-cleanup:' + runId, 'dsh-multipane:merge-conflict:' + runId]) {
    try { storage.removeItem(key) } catch { /* Other records can still be removed. */ }
  }
}

export function comparisonSections(replies: readonly string[]): Array<{ label: string; text: string }> | undefined {
  const fields = ['核心做法', '改动范围', '风险', '验证'] as const
  const bodies = new Map<string, string[]>()
  let current: string[] | undefined
  for (const line of replies.join('\n\n').split('\n')) {
    const heading = line.trim().replace(/^(?:#{1,6}|\d+[.)、]|[-*])\s+/, '')
    const match = /^(\*\*)?(核心做法|改动范围|风险|验证(?:方法|结果)?)([：:]?)\1\s*(.*)$/.exec(heading)
    if (!match || (!match[1] && !match[3] && match[4] && !/^[：:（(]/.test(match[4]))) {
      current?.push(line)
      continue
    }
    const label = match[2].startsWith('验证') ? '验证' : match[2]
    if (bodies.has(label)) return
    current = [match[4].replace(/^[：:]\s*/, '')]
    bodies.set(label, current)
  }
  const sections = fields.map((label) => ({ label, text: bodies.get(label)?.join('\n').trim() ?? '' }))
  if (sections.every((section) => section.text)) return sections
}

export function hasApplicableChanges(result: ComparisonResult): boolean {
  return Boolean(result.snapshotId && !result.sharedTurn && (result.files?.length ?? Boolean(result.patch)))
}

export function nativeCleanupCandidate(run: ComparisonRun, route: ComparisonRoute): boolean {
  if (route.id === mainlineId || route.id === run.selection?.routeId || route.id === run.appliedResult?.routeId ||
      (run.entry === 'standalone' && route.id === run.routes[0]?.id && route.cwd === run.sourceCwd)) return false
  const managed = route.allocatedWorktree?.linked?.ready || (!route.workspace && run.snapshotId && route.cwd && route.cwd !== run.sourceCwd)
  return Boolean(managed || route.cleanedAt)
}

export function shouldRemindCleanup(run: ComparisonRun): boolean {
  return Boolean(run.remindWorktreeCleanup && (run.selection || run.appliedResult) && run.phase === 'ready'
    && !run.routes.some(route => busyRoutes.has(route.phase))
    && run.routes.some(route => !route.cleanedAt && (run.nativeWorkbench ? nativeCleanupCandidate(run, route)
      : route.id !== run.selection?.routeId && route.id !== run.appliedResult?.routeId
        && !route.workspace && route.cwd && route.cwd !== run.sourceCwd)))
}


type NextStepKind =
  | 'confirm-layout' | 'waiting' | 'attention' | 'running' | 'choose' | 'merge' | 'cleanup' | 'dismissed'

interface NextStep {
  kind: NextStepKind
  text: string
  /** How many windows the text refers to, when it names a count. */
  count?: number
}

type NextStepRun = Pick<ComparisonRun, 'phase' | 'routes' | 'entry' | 'nativeWorkbench'> & {
  dismissedAt?: string
  selection?: ComparisonSelection
  merges?: ComparisonRun['merges']
  integrations?: ComparisonRun['integrations']
}

type NextStepCapabilities = { merge?: boolean; cleanup?: boolean; integration?: boolean }

/**
 * One sentence telling the user what to do next, derived from the run's state.
 *
 * The workbench can show a status strip, a comparison table, a change matrix and
 * a dozen buttons, but without this a first-time user has to infer the next action
 * from all of it. Pure so the ordering rules stay testable.
 */
export function nextStepHint(run: NextStepRun, capabilities: NextStepCapabilities = {}): NextStep | undefined {
  if (run.dismissedAt) return {kind: 'dismissed', text: '本次对比已结束。'}
  if (run.phase === 'cancelled') return {kind: 'dismissed', text: '此工作台已取消。'}
  if (run.phase === 'waiting_layout') return {kind: 'confirm-layout', text: '正在等你确认要开几个窗口。'}
  if (run.phase === 'waiting_source') return {kind: 'waiting', text: '等待主线完成本轮汇总后再准备窗口。'}
  if (run.phase === 'preparing') return {kind: 'waiting', text: '正在准备窗口，稍等。'}
  if (run.phase === 'needs_attention') return {kind: 'attention', text: '有窗口需要你处理后才能继续。'}

  const active = run.routes.filter(route => !route.cleanedAt && !route.detachedAt && busyRoutes.has(route.phase))
  if (active.length) {
    return {kind: 'running', text: '还有 ' + active.length + ' 个窗口在运行，完成后即可对比。', count: active.length}
  }

  // A merge record is created with status 'applying' and only becomes 'applied' on
  // success ('uncertain' if the outcome could not be confirmed). Treating "any record
  // exists" as merged would tell the user it is safe to reclaim worktrees whose
  // commits never actually landed.
  const selection = run.selection
  const integration = run.integrations?.at(-1)
  if (integration && (!selection || integration.sources.some(source => source.routeId === selection.routeId))) return undefined
  if (selection) {
    const merged = run.merges?.some(record => record.status === 'applied' && record.routeId === selection.routeId &&
      record.decisionId === (selection.decisionId ?? selection.selectedAt))
    if (merged) return capabilities.cleanup ? {kind: 'cleanup', text: '已合入所选分支，其他工作树可按需清理。'} : undefined
    return capabilities.merge ? {kind: 'merge', text: '可以预览当前窗口要合入目标分支的提交。'} : undefined
  }

  const done = run.routes.filter(route => !route.cleanedAt && !route.detachedAt && route.phase === 'completed')
  if (done.length) {
    const choose = run.nativeWorkbench && run.entry === 'task' ? '选一路带回原主线' : '选一个窗口继续对话'
    return {kind: 'choose', text: done.length + ' 个窗口已完成，可以' + choose +
      (capabilities.integration ? '，也可以预览合入多个窗口。' : '。'), count: done.length}
  }
  return undefined
}

function routeDispatches(route: ComparisonRoute): ComparisonDispatch[] {
  return [...route.priorAttempts ?? [], route].flatMap(attempt => attempt.dispatches ?? [])
}

type ResultBatch = Pick<ComparisonBroadcast, 'id' | 'question' | 'createdAt' | 'mainlineResultId'> & {
  dispatches: Map<string, ComparisonDispatch>
  comparableCount: number
}

export function hasComparableResult(result?: ComparisonResult): boolean {
  return Boolean(result && (result.replies.some(reply => reply.trim()) || result.roundDiff?.files?.length ||
    result.roundDiff?.patch || result.tests.length))
}

export function broadcastBatches(run: ComparisonRun): ResultBatch[] {
  const groups = new Map<string, ResultBatch>((run.broadcasts ?? []).map(batch =>
    [batch.id, { ...batch, dispatches: new Map(), comparableCount: 0 }]))
  for (const route of run.routes) {
    for (const dispatch of routeDispatches(route)) {
      const id = dispatch.broadcastId
      if (!id) continue
      let batch = groups.get(id)
      const createdAt = dispatch.createdAt || run.createdAt
      if (!batch) {
        batch = { id, question: dispatch.question, createdAt, dispatches: new Map(), comparableCount: 0 }
        groups.set(id, batch)
      } else if (createdAt < batch.createdAt) {
        batch.question = dispatch.question
        batch.createdAt = createdAt
      }
      batch.dispatches.set(route.id, dispatch)
    }
  }
  for (const batch of groups.values()) {
    for (const dispatch of batch.dispatches.values()) {
      if (hasComparableResult(dispatch.result ?? dispatch.pendingReply)) batch.comparableCount++
    }
  }
  return [...groups.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

export function currentWindowRound(run: ComparisonRun, latestBroadcast?: ResultBatch) {
  const latestByWindow = run.routes.flatMap(route => {
    const dispatch = route.dispatches.at(-1)
    return dispatch ? [[route.id, dispatch] as const] : []
  })
  // Sending in one native conversation starts its own round. Use send order,
  // since a reply from an earlier round can finish after a later send.
  const latestSingle = latestByWindow.filter(([, dispatch]) => !dispatch.broadcastId && !dispatch.initial && dispatch.createdAt)
    .sort(([, left], [, right]) => right.createdAt.localeCompare(left.createdAt))[0]
  if (latestSingle && (!latestBroadcast || latestSingle[1].createdAt > latestBroadcast.createdAt)) {
    return {dispatches: new Map([latestSingle]), singleRequest: true}
  }
  if (latestBroadcast) return {
    dispatches: new Map(latestByWindow.filter(([, dispatch]) => dispatch.broadcastId === latestBroadcast.id)),
    singleRequest: false,
  }
}

export function frozenVersions(route: ComparisonRoute): Evidence[] {
  return resultVersions(route, false)
}

export function resultVersions(route: ComparisonRoute, includePending = true): Evidence[] {
  const versions = new Map<string, Evidence>()
  for (const attempt of [...route.priorAttempts ?? [], route]) {
    const identity = { sessionId: attempt.sessionId, cwd: attempt.cwd, cleanedAt: attempt.cleanedAt, purgedAt: attempt.purgedAt }
    if (attempt.restoredResult) versions.set(attempt.restoredResult.id, { ...identity, result: attempt.restoredResult })
    for (const dispatch of attempt.dispatches ?? []) {
      const result = dispatch.result ?? (includePending ? dispatch.pendingReply : undefined)
      if (result) versions.set(result.id, {
        ...identity, result,
        pending: dispatch.result ? undefined : true,
        question: dispatch.purpose === 'implementation' ? '实施与验证' : dispatch.question, mode: dispatch.mode,
      })
    }
    if (attempt.result && !versions.has(attempt.result.id)) versions.set(attempt.result.id, { ...identity, result: attempt.result })
  }
  return [...versions.values()].reverse()
}

export function comparisonRecipients(run: ComparisonRun, chosen: readonly string[] | null, expanded = false): ComparisonRoute[] {
  if (run.dismissedAt || (run.nativeWorkbench && run.entry === 'task' &&
    (run.phase === 'waiting_source' || run.phase === 'preparing'))) return []
  const continuingRound = run.adoptionRound && run.adoptionRound.decisionId === (run.selection?.decisionId ?? run.selection?.selectedAt)
  return run.routes.filter((route) => route.sessionId && route.cwd && !route.cleanedAt && !route.purgedAt && !route.releasedWorktree && !route.detachedAt && followupReady.has(route.phase)
    && (continuingRound && expanded ? route.id !== mainlineId : !run.selection || (route.id === run.selection.routeId
      ? !run.selection.sessionId || route.sessionId === run.selection.sessionId : run.nativeWorkbench && expanded))
    && (chosen === null || chosen.includes(route.id)))
}

function attachmentMeta({ file }: BroadcastFile): ComparisonAttachment {
  return { name: file.name || (file.type.startsWith('image/') ? '图片' : '文件'), size: file.size, type: file.type }
}

export async function comparisonAttachmentManifest(files: readonly BroadcastFile[]): Promise<ComparisonAttachment[]> {
  const manifest: ComparisonAttachment[] = []
  for (let start = 0; start < files.length; start += 2) {
    const batch = await Promise.all(files.slice(start, start + 2).map(async attachment => {
      if (!G.crypto?.subtle) throw new Error('当前窗口无法核对附件内容，请重新打开工作台后发送。')
      const digest = await G.crypto.subtle.digest('SHA-256', await attachment.file.arrayBuffer())
      const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
      return { ...attachmentMeta(attachment), sha256 }
    }))
    manifest.push(...batch)
  }
  return manifest
}

export async function matchComparisonAttachments(expected: readonly ComparisonAttachment[], files: readonly BroadcastFile[]): Promise<BroadcastFile[] | undefined> {
  if (expected.length !== files.length) return
  const manifest = expected.some(item => item.sha256) ? await comparisonAttachmentManifest(files) : files.map(attachmentMeta)
  const remaining = files.map((file, index) => ({ file, meta: manifest[index] }))
  const matched: BroadcastFile[] = []
  for (const item of expected) {
    const index = remaining.findIndex(({ meta: actual }) => {
      return actual.name === item.name && actual.type === item.type && actual.size === item.size && (!item.sha256 || actual.sha256 === item.sha256)
    })
    if (index < 0) return
    matched.push(remaining.splice(index, 1)[0].file)
  }
  return matched
}

export function comparisonWindowTitle(title: string, index: number): string {
  const numberedWindow = /^窗口 (\d+)$/.exec(title)
  if (numberedWindow) return `窗口 ${numberedWindow[1]}`
  return !title.trim() || /^(?:方案|路线)\s+[A-Z1-9]$/.test(title) ? `窗口 ${index + 1}` : title
}

export function windowTitles<T extends Pick<ComparisonSlot, 'title'>>(slots: T[]): T[] {
  return slots.map((slot, index) => ({ ...slot, title: comparisonWindowTitle(slot.title, index) }))
}

export function blankSlot(index: number, model = emptyModel): ComparisonSlot {
  return { title: `窗口 ${index + 1}`, model, instruction: '' }
}


/** Old results may have a file list without line counts. */
export function roundChangeCell(diff: ComparisonResult['roundDiff'], path: string): string {
  const stat = diff?.stats?.find(file => file.path === path)
  if (stat) return 'binary' in stat ? '二进制' : `+${stat.added} −${stat.removed}`
  if (diff?.files?.includes(path)) return '已改动'
  return !diff?.files || diff.truncated || diff.note ? '待核实' : '—'
}

export function directorySize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB'
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + ' MiB'
  return (bytes / 1024 ** 3).toFixed(1) + ' GiB'
}

export class ComparisonRequestError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

import { browserStorage } from './browser-storage.js'
import { loadBroadcastAttachments, saveBroadcastAttachments } from './broadcast-attachment-cache.js'
import { MAX_BROADCAST_FILES, prepareBroadcastAttachments, type BroadcastFile, type FileUploadService } from './broadcast-composer.js'
import type { BroadcastMode } from './host-contract.js'
import type { Reply } from './host-contract.js'
import { hasWorkbenchConversation } from '../../workbench-core/src/comparison-types.js'
import type {
  ComparisonAttachment, ComparisonMergeRecord, ComparisonBroadcast, ComparisonBroadcastSubmission, ComparisonChild, ComparisonCleanupItem, ComparisonCleanupPreview, ComparisonDispatch, ComparisonMainline,
  TaskAdoptionCleanupPreview, ComparisonMode, ComparisonModel, ComparisonPrepare, ComparisonPreset, ComparisonProject, ComparisonResult,
  ComparisonRoute, ComparisonRun, ComparisonSettings, ComparisonSlot, ComparisonStandaloneStart, ComparisonStart, ComparisonSummary,
  ComparisonWorkspaceChoice, WorkbenchGroup,
} from '../../workbench-core/src/comparison-types.js'
import { layoutIcon } from './layout-icons.js'
import { layoutForPaneCount, PRESETS, MULTI_WINDOW_PRESETS } from './layout-ui.js'
import type { LayoutPresetId } from '../../workbench-core/src/layout.js'
import type { ComparisonGitStatus } from '../../workbench-core/src/comparison-git-status.js'
import type { InitialGitPreview, WorkbenchGitState } from '../../workbench-core/src/comparison-git-setup.js'
import type { WorkbenchMergePreview } from '../../workbench-core/src/comparison-git-merge.js'
import { BRAND_NAME } from '../../workbench-core/src/brand.js'
import { comparisonPreferences, defaultWorktreePreferences } from '../../workbench-core/src/comparison-settings.js'
import { createComparisonWorktreeControl, type ComparisonWorktreeOptions } from './comparison-worktree.js'
import type { NativeConversationKit } from './host-contract.js'
import type { PaneLayout } from '../../workbench-core/src/store.js'
import { verifiedTestStatus } from '../../workbench-core/src/test-evidence.js'
import { createWorkbenchGroupList, lastViewedWorkbench, rememberWorkbench } from './workbench-groups.js'
import { createSettingsOverlay } from './settings-overlay.js'
import { createWebChatSitesEditor, normalizeWebChatSites, readWebChatSettings, saveWebChatSettings, type WebChatSite } from './web-chat-settings.js'

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), dependencies: readonly unknown[]): void
}

export type ComparisonOpenIntent =
  | { entry: 'task'; sourceSessionId: string; runId?: string; continueRoute?: boolean; nativeWorkbench?: true; key: number }
  | { entry: 'standalone'; sourceSessionId?: never; cwd?: string; contextSessionId?: string; fresh?: boolean; runId?: string; continueRoute?: boolean; nativeWorkbench?: true; key: number }

interface WorkbenchProps extends NativeConversationKit {
  intent: ComparisonOpenIntent
  sourceTitle?: string
  onOpen(sourceSessionId: string, runId?: string, continueRoute?: boolean): void
  onVisibleSession(key: number, sessionId?: string): void
  onOpenGroup?(group: WorkbenchGroup): void
  onOpenSession?(sessionId: string): boolean | void
  onStandaloneRun?(runId: string): void
  onStandalone?(cwd: string): void
  onOrdinary?(): void
  onWeb?(): void
  onExit(): void
}

interface Services {
  request(method: string, payload: object, signal?: AbortSignal): Promise<Reply>
  NativeConversation: (props: any) => any
  BroadcastComposer: (props: any) => any
  MarkdownText?: any
  Modal?: any
  Button?: any
  fileUpload?: FileUploadService
  directoryPicker?(): (() => Promise<string | undefined>) | undefined
  nativeStopLabel?(): string
  appendNativeDraft?(sessionId: string, text: string): boolean
  openWorkspaceDirectory?(cwd: string): Promise<boolean>
  canReviewWorkspaceChanges?(): boolean
  reviewWorkspaceChanges?(sessionId: string): boolean
}

const G: any = globalThis
const cls = (name: string) => 'dsh-comparison__' + name
const mp = (name: string) => 'dsh-multipane__' + name
const cacheId = (runId: string) => 'comparison:' + runId
const broadcastCacheId = (runId: string, batchId: string) => cacheId(runId) + ':broadcast:' + batchId
const modelKey = ({ provider, model }: ComparisonModel) => JSON.stringify([provider, model])
const modelLabel = (model: ComparisonModel) => [model.provider, model.model].filter(Boolean).join(' / ')
const modeLabel: Record<ComparisonMode, string> = { plan: '先出方案', trial: '并行试做' }
const routeLabel: Record<ComparisonRoute['phase'], string> = {
  idle: '待发送', pending: '等待准备', preparing: '准备中', 'needs-attachments': '等待附件', queued: '已排队', sent: '已接收',
  steered: '已提交引导', running: '执行中', completed: '已完成', failed: '失败', interrupted: '已中断',
  cancelled: '已取消', uncertain: '状态未确认', 'not-sent': '尚未发送',
}
const runLabel: Record<ComparisonRun['phase'], string> = {
  waiting_source: '等待主线', preparing: '准备中', running: '对比中', ready: '已完成',
  needs_attention: '需要处理', cancelled: '已取消',
}
// Plain-language label for the four states a person needs to see. The fine-grained routeLabel
// above still drives data-phase and tooltips; only the visible text collapses to these words.
const plainLabels = { preparing: '准备中', running: '在回答', completed: '完成', attention: '需要你处理' } as const
type PlainPhase = keyof typeof plainLabels
function plainRoutePhase(phase: ComparisonRoute['phase']): PlainPhase {
  if (phase === 'completed') return 'completed'
  if (phase === 'failed' || phase === 'interrupted' || phase === 'cancelled' || phase === 'uncertain') return 'attention'
  if (phase === 'running' || phase === 'queued' || phase === 'sent' || phase === 'steered') return 'running'
  return 'preparing'
}
function plainRunPhase(phase: ComparisonRun['phase']): PlainPhase {
  if (phase === 'ready') return 'completed'
  if (phase === 'needs_attention' || phase === 'cancelled') return 'attention'
  if (phase === 'running') return 'running'
  return 'preparing'
}
const mainlineId = 'mainline'
const mainlineLabel = '主线'
const mainlineStatus: Record<ComparisonMainline['phase'], string> = {
  running: '执行中', queued: '已排队', idle: '空闲', completed: '已完成',
  failed: '失败', interrupted: '已中断', unavailable: '状态暂不可用',
}
const childStatus: Record<string, string> = {
  ...mainlineStatus, archived: '已归档', inactive: '未执行', unknown: '状态未确认',
}
const testLabel = { passed: '通过', failed: '失败', running: '未记录到退出结果', reported: '未核实' }
const retryable = new Set<ComparisonRoute['phase']>(['failed', 'interrupted', 'cancelled'])
const busyRoutes = new Set<ComparisonRoute['phase']>(['preparing', 'pending', 'needs-attachments', 'queued', 'sent', 'steered', 'running'])
const followupReady = new Set<ComparisonRoute['phase']>(['idle', 'completed', 'failed', 'interrupted', 'cancelled', 'not-sent', 'queued', 'sent', 'steered', 'running'])
const resendableBroadcast = new Set<ComparisonDispatch['phase']>(['not-sent', 'uncertain', 'cancelled'])
const cancellableBroadcast = new Set<ComparisonDispatch['phase']>(['not-sent', 'queued', 'steered', 'sent', 'uncertain'])
const emptyModel: ComparisonModel = { provider: '', model: '' }
const emptyDraft = { text: '', files: [] as BroadcastFile[] }

interface AttemptIdentity { sessionId: string; cwd?: string; cleanedAt?: string; purgedAt?: string }
interface Evidence extends AttemptIdentity { result: ComparisonResult; question?: string; mode?: BroadcastMode }
interface ResultTarget { runId: string; routeId: string; resultId: string }
interface BroadcastAttempt { runId: string; input: ComparisonBroadcastSubmission & { clientRequestId: string }; files: BroadcastFile[] }
interface ApplicationDestination { sessionId: string; route?: ComparisonRoute }
interface ApplicationPreview {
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
interface ApplicationReview { target: ResultTarget; targetSessionId: string; preview: ApplicationPreview }
interface TaskAdoptionPreview {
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
interface TaskAdoptionReview { target: ResultTarget; preview?: TaskAdoptionPreview; error?: string }
interface SelectionReview {
  runId: string
  routeId: string
  sessionId: string
  resultId?: string
  continueCurrent: boolean
  preview?: ComparisonCleanupPreview
  error?: string
}
interface SelectionReply {
  run: ComparisonRun
  sessionId: string
  cleanup?: { removed: string[]; kept: Array<{ routeId: string; reason: string }> }
}
type StandaloneStart = Omit<ComparisonStandaloneStart, 'clientRequestId'>
interface WorktreePreparationRequest { runId: string; routeId: string; sessionId: string; decisionId: string }
type GitLaunch = { entry: 'standalone'; payload: StandaloneStart } | { entry: 'task'; runId: string }
  | { entry: 'prepare'; request: WorktreePreparationRequest; title: string }
interface GitSetupReview {
  launch: GitLaunch
  cwd: string
  git?: WorkbenchGitState
  preview?: InitialGitPreview
  paths?: string[]
  error?: string
}
interface MergePreview extends WorkbenchMergePreview {
  applied?: boolean
  merge?: ComparisonMergeRecord
  testStatus?: 'passed' | 'failed' | 'unverified'
  testCommand?: string
  targetSessionId?: string | null
  blockingSessionId?: string
}
interface MergeReview { preview?: MergePreview; targetBranch?: string; error?: string; notice?: string }
type MultiWindowPreset = typeof MULTI_WINDOW_PRESETS[number]
interface ResizeReview { preset: MultiWindowPreset; windowIds: string[]; removeIds: string[]; error?: string }
type DefaultLayout = ReturnType<typeof comparisonPreferences>['defaultLayout']
type SettingsPage = 'workbench' | 'task' | 'worktree' | 'collaboration' | 'advanced' | 'web'
const startupLayout = (layout: DefaultLayout): LayoutPresetId => layout === 'auto' || layout === 'single' ? 'dual' : layout
const lastLayoutKey = (cwd: string) => 'dsh-multipane:last-layout:' + cwd

function lastLayout(cwd: string): LayoutPresetId | undefined {
  try {
    const stored = browserStorage()?.getItem(lastLayoutKey(cwd))
    return MULTI_WINDOW_PRESETS.find(preset => preset.id === stored)?.id
  } catch { return undefined }
}
interface ComparisonPresentation {
  layout: 'single' | 'multiple'
  choice?: PaneLayout
  defaultLayout: DefaultLayout
  focused?: string
  showUnselected?: boolean
}

type GroupListState = { scope: string } & (
  { status: 'ready'; groups: WorkbenchGroup[] } |
  { status: 'unsupported' } |
  { status: 'error'; message: string }
)

const presentationKey = (id: string) => 'dsh-multipane.presentation.' + id

function savedPresentation(id?: string): ComparisonPresentation | undefined {
  if (!id) return
  try {
    const value = JSON.parse(browserStorage()?.getItem(presentationKey(id)) ?? 'null')
    if (value && (value.layout === 'single' || value.layout === 'multiple')
      && (value.defaultLayout === 'auto' || PRESETS.some((preset) => preset.id === value.defaultLayout))) {
      return { ...value, focused: typeof value.focused === 'string' ? value.focused : undefined }
    }
  } catch { /* Local presentation can be reconstructed when storage is unavailable. */ }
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

function hasApplicableChanges(result: ComparisonResult): boolean {
  return Boolean(result.snapshotId && !result.sharedTurn && (result.files?.length ?? Boolean(result.patch)))
}

function nativeCleanupCandidate(run: ComparisonRun, route: ComparisonRoute): boolean {
  if (route.id === mainlineId || route.id === run.selection?.routeId || route.id === run.appliedResult?.routeId ||
      (run.entry === 'standalone' && route.id === run.routes[0]?.id && route.cwd === run.sourceCwd)) return false
  const managed = route.allocatedWorktree?.linked?.ready || (!route.workspace && run.snapshotId && route.cwd && route.cwd !== run.sourceCwd)
  return Boolean(managed || route.cleanedAt)
}

function shouldRemindCleanup(run: ComparisonRun): boolean {
  return Boolean(run.remindWorktreeCleanup && (run.selection || run.appliedResult) && run.phase === 'ready'
    && !run.routes.some(route => busyRoutes.has(route.phase))
    && run.routes.some(route => !route.cleanedAt && (run.nativeWorkbench ? nativeCleanupCandidate(run, route)
      : route.id !== run.selection?.routeId && route.id !== run.appliedResult?.routeId
        && !route.workspace && route.cwd && route.cwd !== run.sourceCwd)))
}

function routeDispatches(route: ComparisonRoute): ComparisonDispatch[] {
  return [...route.priorAttempts ?? [], route].flatMap(attempt => attempt.dispatches ?? [])
}

type ResultBatch = Pick<ComparisonBroadcast, 'id' | 'question' | 'createdAt' | 'mainlineResultId' | 'selectionDecisionId'>

function broadcastBatches(run: ComparisonRun): ResultBatch[] {
  const groups = new Map<string, ResultBatch>((run.broadcasts ?? []).map(batch => [batch.id, batch]))
  for (const route of run.routes) {
    for (const dispatch of routeDispatches(route)) {
      const id = dispatch.broadcastId
      const existing = id && groups.get(id)
      if (id && (!existing || dispatch.createdAt < existing.createdAt)) {
        groups.set(id, { id, question: dispatch.question, createdAt: dispatch.createdAt,
          ...(existing ? { mainlineResultId: existing.mainlineResultId, selectionDecisionId: existing.selectionDecisionId } : {}) })
      }
    }
  }
  return [...groups.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

export function frozenVersions(route: ComparisonRoute): Evidence[] {
  const versions = new Map<string, Evidence>()
  for (const attempt of [...route.priorAttempts ?? [], route]) {
    const identity = { sessionId: attempt.sessionId, cwd: attempt.cwd, cleanedAt: attempt.cleanedAt, purgedAt: attempt.purgedAt }
    if (attempt.restoredResult) versions.set(attempt.restoredResult.id, { ...identity, result: attempt.restoredResult })
    for (const dispatch of attempt.dispatches ?? []) {
      if (dispatch.result) versions.set(dispatch.result.id, {
        ...identity, result: dispatch.result,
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
  return run.routes.filter((route) => route.sessionId && route.cwd && !route.cleanedAt && !route.detachedAt && followupReady.has(route.phase)
    && (!run.selection || (route.id === run.selection.routeId
      ? !run.selection.sessionId || route.sessionId === run.selection.sessionId : run.nativeWorkbench && expanded))
    && (chosen === null || chosen.includes(route.id)))
}

function attachmentMeta({ file }: BroadcastFile): ComparisonAttachment {
  return { name: file.name || (file.type.startsWith('image/') ? '图片' : '文件'), size: file.size, type: file.type }
}

export async function comparisonAttachmentManifest(files: readonly BroadcastFile[]): Promise<ComparisonAttachment[]> {
  return Promise.all(files.map(async attachment => {
    if (!G.crypto?.subtle) throw new Error('当前窗口无法核对附件内容，请重新打开工作台后发送。')
    const digest = await G.crypto.subtle.digest('SHA-256', await attachment.file.arrayBuffer())
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    return { ...attachmentMeta(attachment), sha256 }
  }))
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
  return !title.trim() || /^(?:方案|路线)\s+[A-Z1-9]$/.test(title) ? `窗口 ${index + 1}` : title
}

function windowTitles<T extends Pick<ComparisonSlot, 'title'>>(slots: T[]): T[] {
  return slots.map((slot, index) => ({ ...slot, title: comparisonWindowTitle(slot.title, index) }))
}

function blankSlot(index: number, model = emptyModel): ComparisonSlot {
  return { title: `窗口 ${index + 1}`, model, instruction: '' }
}

function directorySize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB'
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + ' MiB'
  return (bytes / 1024 ** 3).toFixed(1) + ' GiB'
}

class ComparisonRequestError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

export function createComparisonWorkbench(React: ReactHost, {
  request, NativeConversation, BroadcastComposer, MarkdownText, Modal, Button, fileUpload, directoryPicker, nativeStopLabel,
  appendNativeDraft, openWorkspaceDirectory, canReviewWorkspaceChanges, reviewWorkspaceChanges,
}: Services) {
  const h = React.createElement
  const ComparisonWorktreeControl = createComparisonWorktreeControl(React)
  const WorkbenchGroupList = createWorkbenchGroupList(React)
  const SettingsOverlay = createSettingsOverlay(React, Modal)
  function SelectionDialog({ children, onClose, title = '采用窗口', wide = false }: {
    children: any; onClose(): void; title?: string; wide?: boolean
  }): any {
    const dialog = React.useRef<any>(null)
    React.useEffect(() => {
      if (Modal) return
      const element = dialog.current
      const previous = G.document?.activeElement
      element?.showModal?.()
      return () => { element?.close?.(); previous?.focus?.() }
    }, [])
    const props = { className: cls('selection-dialog') + (wide ? ' ' + cls('selection-dialog-wide') : ''), 'aria-label': title }
    return Modal ? h(Modal, { ...props, title, open: true, headless: true, backdropBlur: false, shortcutModal: true, onClose }, children)
      : h('dialog', { ...props, ref: dialog, onCancel: (event: any) => { event.preventDefault(); onClose() } }, children)
  }
  const WebChatSitesEditor = createWebChatSitesEditor(React)
  let fileSequence = 0
  let startSequence = 0
  let standaloneAttempt: { payload: string; id: string; request?: Promise<ComparisonRun>; run?: ComparisonRun } | undefined
  const mergeBranches = new Map<string, string>()

  function clientRequestId(): string {
    return G.crypto?.randomUUID?.() ?? `client-${Date.now()}-${++startSequence}`
  }

  function button(label: string, onClick: () => void, props: Record<string, unknown> = {}, content: any = label): any {
    return h('button', { type: 'button', className: mp('button'), onClick, ...props }, content)
  }

  function iconButton(label: string, onClick: () => void, content: any, props: Record<string, unknown> = {}): any {
    if (Button) return h(Button, { type: 'button', variant: 'ghost', size: 'sm', onClick,
      className: mp('button') + ' ' + mp('button--icon'), title: label, 'aria-label': label, ...props }, content)
    return button(label, onClick, { className: mp('button') + ' ' + mp('button--icon'), title: label, 'aria-label': label, ...props }, content)
  }

  function dialogButton(label: string, onClick: () => void, disabled: boolean, primary = false): any {
    const className = mp('button') + (primary ? ' ' + mp('button--primary') : '')
    return Button ? h(Button, { type: 'button', variant: primary ? 'primary' : 'ghost', size: 'sm', onClick, disabled,
      className: cls('dialog-button') }, label) : button(label, onClick, { className, disabled })
  }

  function toolIcon(path: string): any {
    return h('svg', { className: mp('icon'), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: path }))
  }

  function input(label: string, value: string, change: (value: string) => void, props: Record<string, unknown> = {}): any {
    return h('input', { className: mp('field'), 'aria-label': label, value,
      onChange: (event: any) => change(event.currentTarget.value), ...props })
  }

  function select(label: string, value: string, change: (value: string) => void, options: readonly any[], disabled = false): any {
    return h('select', { className: mp('field'), 'aria-label': label, value, disabled,
      onChange: (event: any) => change(event.currentTarget.value) }, ...options)
  }

  const option = (value: string, title: string, disabled = false) => h('option', { key: value, value, disabled }, title)

  async function call<T>(operation: string, payload: object, signal?: AbortSignal): Promise<T> {
    const reply = await request('comparison.' + operation, payload, signal)
    if (!reply.ok) throw new ComparisonRequestError(reply.error.code, reply.error.message)
    return reply.value as T
  }

  function openStandaloneWorkspace(payload: Omit<ComparisonStandaloneStart, 'clientRequestId'>): Promise<ComparisonRun> {
    const key = JSON.stringify(payload)
    if (!standaloneAttempt || standaloneAttempt.payload !== key || standaloneAttempt.run) {
      standaloneAttempt = { payload: key, id: clientRequestId() }
    }
    const attempt = standaloneAttempt
    if (attempt.run) return Promise.resolve(attempt.run)
    attempt.request ??= call<ComparisonRun>('standalone.open', { ...payload, clientRequestId: attempt.id })
      .then((value) => {
        if (value.entry !== 'standalone' || !value.id || value.mainline) throw new Error('宿主未返回独立对比。')
        attempt.run = value
        return value
      })
      .finally(() => { attempt.request = undefined })
    return attempt.request
  }

  function ChildTasks({ tasks, known }: { tasks: ComparisonChild[]; known?: boolean }): any {
    if (!tasks.length) return known === false ? h('span', { className: cls('muted') }, '子任务状态暂不可用') : null
    const activeCount = tasks.filter((child) => child.active).length
    return h('details', { className: cls('child-tasks') },
      h('summary', null, `子任务 ${tasks.length}`, activeCount > 0 && ` · ${activeCount} 项进行中`),
      h('ul', null, ...tasks.map((child) => h('li', { key: child.sessionId },
        h('span', null, child.title || '子任务 ' + child.sessionId.slice(-8)),
        h('span', { className: cls('muted') }, Object.hasOwn(childStatus, child.status) ? childStatus[child.status] : child.status)))),
      known === false && h('p', { className: cls('muted') }, '部分子任务状态暂不可用'),
    )
  }

  function ResultOverview({ result }: { result: ComparisonResult }): any {
    const passed = result.tests.filter(test => verifiedTestStatus(test) === 'passed').length
    const failed = result.tests.filter(test => verifiedTestStatus(test) === 'failed').length
    const unverified = result.tests.length - passed - failed
    const round = result.roundDiff
    // Lead with the two facts that decide a winner (changed code? tests green?), fold the rest
    // into a single tooltip so the row stays readable at a glance.
    const changed = result.sharedTurn ? '共享轮次'
      : round?.files?.length ? `${round.truncated ? '≥' : ''}${round.files.length} 个文件`
        : round?.files && !round.truncated ? '无改动' : '改动待核实'
    const testSummary = result.tests.length ? (failed ? `失败 ${failed}` : `通过 ${passed}`) : '无测试'
    const detail = [
      result.files && `累计 ${result.files.length} 个文件`,
      passed > 0 && `${passed} 项通过`, failed > 0 && `${failed} 项失败`,
      unverified > 0 && `${unverified} 项未确认`,
    ].filter(Boolean).join(' · ')
    return h('div', { className: cls('result-overview') },
      h('div', { className: cls('result-facts'), title: detail || undefined },
        h('span', { className: cls('fact-changed') }, changed),
        h('span', { 'data-status': failed ? 'failed' : passed ? 'passed' : undefined }, testSummary)))
  }

  function EvidenceCard({ latest, result }: { latest?: ComparisonResult; result: ComparisonResult }): any {
    const sections = comparisonSections(result.replies)
    const markdown = (text: string, key?: string | number) => h('div', { key, className: cls(MarkdownText ? 'markdown' : 'reply') },
      MarkdownText ? h(MarkdownText, { text, streaming: false, omitHtml: true, labels: {
        code: { copyLabel: '复制', copiedLabel: '已复制', toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消换行' } },
        footnotes: '脚注',
      } }) : text)
    const raw = result.replies.length ? result.replies.map((reply, index) => markdown(reply, index))
      : h('p', { className: cls('muted') }, '此版本没有回复')
    const round = result.roundDiff
    const files = (paths: string[]) => h('ul', null, ...paths.map((path) => h('li', { key: path }, h('code', null, path))))
    return h('div', { className: cls('evidence') },
      result.note && h('p', { className: cls('muted') }, result.note),
      result.sharedTurn && h('p', { className: cls('muted') }, '此回合包含其他排队消息或引导'),
      sections && h('details', null, h('summary', null, '方案详情'),
        ...sections.map(({ label, text }) => h('div', { key: label }, h('h4', null, label), markdown(text)))),
      h('details', { open: true, className: cls('result-response') }, h('summary', null, '原始回复'), raw),
      result.tests.length > 0 && h('details', null, h('summary', null, '测试记录'),
        result.snapshotId && h('p', { className: cls('muted') }, '以下是执行时的记录。累计快照需在目标目录复测。'),
        ...result.tests.map((test, index) => {
          const proof = test.provenance
          return h('details', { key: index },
            h('summary', null, testLabel[verifiedTestStatus(test)], ' · ', h('code', null, test.command)),
            proof && h('p', { className: cls('muted'), title: proof.sessionId },
              `第 ${proof.turn} 轮`, proof.exitCode !== undefined && ` · 退出码 ${proof.exitCode}`,
              proof.cwd && h('code', null, ' · ', proof.cwd)),
            (test.note || !proof) && h('p', { className: cls('muted') }, test.note ?? '历史记录缺少原生进程退出证据。'),
            test.output && h('pre', null, test.output))
        })),
      h('details', null, h('summary', null, '本轮改动'),
        round?.note && h('p', { className: cls('muted') }, round.note),
        round?.files?.length ? files(round.files) : null,
        round?.patch && h('pre', null, round.patch),
        round?.truncated && h('p', { className: cls('muted') }, '本轮差异未完整显示。'),
        round?.files && !round.files.length && !round.truncated && h('p', { className: cls('muted') }, '本轮无文件改动。'),
        !round && h('p', { className: cls('muted') }, '此记录没有可核实的本轮改动。')),
      (result.files?.length || result.patch) && h('details', null,
        h('summary', null, '累计改动', result.truncated && ' · 差异已截断'),
        result.files?.length ? files(result.files) : null,
        result.patch && h('pre', null, result.patch)),
      latest && latest.id !== result.id && h('p', { className: cls('muted') }, '此后有新进度'),
    )
  }

  return function ComparisonWorkbench({
    intent, sourceTitle, onOpen, onExit, onVisibleSession, onOpenGroup, onOpenSession,
    onStandaloneRun, onStandalone, onOrdinary, onWeb,
    SessionProvider, renderFactorySlot,
  }: WorkbenchProps): any {
    const standalone = intent.entry === 'standalone'
    const sourceSessionId = intent.sourceSessionId ?? ''
    const contextSessionId = intent.entry === 'standalone' ? intent.contextSessionId : undefined
    const [prepare, setPrepare] = React.useState<ComparisonPrepare | null>(null)
    const [settings, setSettings] = React.useState<ComparisonSettings | null>(null)
    const [settingsDraft, setSettingsDraft] = React.useState<ComparisonSettings | null>(null)
    const [settingsSites, setSettingsSites] = React.useState<WebChatSite[]>([])
    const settingsBaseline = React.useRef('')
    const sitesBaseline = React.useRef('')
    const [discardSettings, setDiscardSettings] = React.useState(false)
    const [editingTaskPreset, setEditingTaskPreset] = React.useState(false)
    const [settingsPage, setSettingsPage] = React.useState<SettingsPage>('workbench')
    const [settingsLayout, setSettingsLayout] = React.useState<LayoutPresetId>('dual')
    const [editedPresetId, setEditedPresetId] = React.useState('')
    const [settingsError, setSettingsError] = React.useState('')
    const [directoryCheck, setDirectoryCheck] = React.useState<{ label: string; path: string } | null>(null)
    const [run, setRun] = React.useState<ComparisonRun | null>(null)
    const [runId, setRunId] = React.useState(intent.runId ?? '')
    const [history, setHistory] = React.useState<ComparisonSummary[]>([])
    const [historyLoaded, setHistoryLoaded] = React.useState(false)
    const [continuationRunId, setContinuationRunId] = React.useState('')
    const [historyRevision, setHistoryRevision] = React.useState(0)
    const [historyOpen, setHistoryOpen] = React.useState(false)
    const [groupList, setGroupList] = React.useState<GroupListState | null>(null)
    const [groupRevision, setGroupRevision] = React.useState(0)
    const [question, setQuestion] = React.useState('')
    const guideKey = 'dsh-comparison:guide-seen'
    const [showGuide, setShowGuide] = React.useState(() => {
      try { return browserStorage()?.getItem(guideKey) !== '1' } catch { return true }
    })
    const dismissGuide = () => {
      setShowGuide(false)
      try { browserStorage()?.setItem(guideKey, '1') } catch {}
    }
    const [files, setFiles] = React.useState<BroadcastFile[]>([])
    const [sourceFiles, setSourceFiles] = React.useState<readonly BroadcastFile[]>([])
    const [slots, setSlots] = React.useState<ComparisonSlot[]>([blankSlot(0), blankSlot(1)])
    const [presetId, setPresetId] = React.useState('')
    const [mode, setMode] = React.useState<ComparisonMode>('plan')
    const [startFrom, setStartFrom] = React.useState<NonNullable<ComparisonStart['startFrom']>>('after-team')
    const [workspace, setWorkspace] = React.useState(intent.entry === 'standalone' ? intent.cwd ?? '' : '')
    const [workspaceDraft, setWorkspaceDraft] = React.useState('')
    const [projectOpen, setProjectOpen] = React.useState(false)
    const [projects, setProjects] = React.useState<ComparisonProject[]>([])
    const projectsLoaded = React.useRef(false)
    const projectTrigger = React.useRef<any>(null)
    const projectPopup = React.useRef<any>(null)
    const [checkingWorkspace, setCheckingWorkspace] = React.useState(false)
    const autoOpen = React.useRef(standalone && !intent.runId)
    const autoTask = React.useRef<'resume' | 'new' | null>(!standalone && intent.nativeWorkbench && !intent.runId ? 'resume' : null)
    const retryTaskStart = React.useRef<'resume' | 'new'>('resume')
    const skipResume = React.useRef(intent.entry === 'standalone' && Boolean(intent.fresh))
    const preparedOnce = React.useRef(false)
    const [testCommand, setTestCommand] = React.useState('')
    const [includeUntracked, setIncludeUntracked] = React.useState<string[]>([])
    const [selected, setSelected] = React.useState<string[] | null>(null)
    const [initialPresentation] = React.useState(() => savedPresentation(intent.runId))
    const [layout, setLayout] = React.useState<ComparisonPresentation['layout']>(initialPresentation?.layout ?? 'multiple')
    const [layoutChoice, setLayoutChoice] = React.useState<PaneLayout | undefined>(initialPresentation?.choice)
    const [defaultLayout, setDefaultLayout] = React.useState<DefaultLayout>(initialPresentation?.defaultLayout ?? 'auto')
    const [focused, setFocused] = React.useState(initialPresentation?.focused ?? '')
    const [highlighted, setHighlighted] = React.useState('')
    const tabNavigation = React.useRef(false)
    const [historicalPane, setHistoricalPane] = React.useState<(AttemptIdentity & { routeId: string }) | null>(null)
    const [focusRequest, setFocusRequest] = React.useState<{ id: string; stop?: boolean } | null>(null)
    const [maximized, setMaximized] = React.useState(false)
    const [tab, setTab] = React.useState<'conversation' | 'results'>('conversation')
    const [followup, setFollowup] = React.useState(emptyDraft)
    const [showUnselected, setShowUnselected] = React.useState(initialPresentation?.showUnselected === true)
    const [gitStatus, setGitStatus] = React.useState<{ runId: string; sessions: Record<string, ComparisonGitStatus> } | null>(null)
    const [resizeReview, setResizeReview] = React.useState<ResizeReview | null>(null)
    const broadcastDrafts = React.useRef(new Map<string, { draft: typeof emptyDraft; recipients: string[] | null }>())
    const [versions, setVersions] = React.useState<Record<string, string>>({})
    const [broadcastId, setBroadcastId] = React.useState<string | null>(null)
    const [application, setApplication] = React.useState<ApplicationReview | null>(null)
    const applicationDraft = React.useRef<{ runId: string; sessionId: string; text: string; verification?: boolean; commit?: boolean; destination?: string } | null>(null)
    const [cleanup, setCleanup] = React.useState<ComparisonCleanupPreview | null>(null)
    const [purging, setPurging] = React.useState<ComparisonCleanupItem | null>(null)
    const [resultStatus, setResultStatus] = React.useState('')
    const [taskAdoption, setTaskAdoption] = React.useState<TaskAdoptionReview | null>(null)
    const [selectionReview, setSelectionReview] = React.useState<SelectionReview | null>(null)
    const [adopting, setAdopting] = React.useState<{ routeId: string; resultId?: string } | null>(null)
    const [gitSetup, setGitSetup] = React.useState<GitSetupReview | null>(null)
    const [mergeReview, setMergeReview] = React.useState<MergeReview | null>(null)
    const [commitHandoff, setCommitHandoff] = React.useState<{ runId: string; sessionId: string; targetBranch?: string } | null>(null)
    const [implementing, setImplementing] = React.useState(false)
    const [attachmentProgress, setAttachmentProgress] = React.useState<{ completed: number; total: number } | undefined>(undefined)
    const [uploadErrors, setUploadErrors] = React.useState<Record<string, string>>({})
    const [error, setError] = React.useState('')
    const [pollError, setPollError] = React.useState('')
    const [working, setWorking] = React.useState(false)
    const [reload, setReload] = React.useState(0)
    const busy = React.useRef(false)
    const requestVersion = React.useRef(0)
    const startAttempt = React.useRef<{ payload: string; id: string } | null>(null)
    const broadcastAttempts = React.useRef(new Map<string, BroadcastAttempt>())
    const [unconfirmedBroadcast, setUnconfirmedBroadcast] = React.useState<string | undefined>(undefined)
    const [retryAttachmentTarget, setRetryAttachmentTarget] = React.useState<string | undefined>(undefined)
    const continueOnOpen = React.useRef(Boolean(intent.continueRoute))
    const resultHeading = React.useRef<any>(null)
    const applicationHeading = React.useRef<any>(null)
    const applicationTrigger = React.useRef<any>(null)
    const cleanupHeading = React.useRef<any>(null)
    const conversationTab = React.useRef<any>(null)
    const chooser = React.useRef<any>(null)
    const toolsMenu = React.useRef<any>(null)
    React.useEffect(() => {
      const owner = G.document
      if (!owner?.addEventListener) return
      const dismiss = (event: any) => {
        const menu = toolsMenu.current
        if (!menu?.open) return
        if (event.type === 'pointerdown' && !menu.contains(event.target)) menu.open = false
        if (event.type === 'keydown' && event.key === 'Escape' && menu.contains(event.target)) {
          menu.open = false; menu.querySelector('summary')?.focus(); event.stopPropagation()
        }
      }
      owner.addEventListener('pointerdown', dismiss, true)
      owner.addEventListener('keydown', dismiss, true)
      return () => { owner.removeEventListener('pointerdown', dismiss, true); owner.removeEventListener('keydown', dismiss, true) }
    }, [])
    const seenUploads = React.useRef(new Set<string>())
    const panes = React.useRef(new Map<string, any>())
    const currentRun = run?.id === runId ? { ...run, routes: windowTitles(run.routes) } : null
    const pendingTaskAdoption = currentRun?.taskAdoption
    const taskCleanupRetry: TaskAdoptionReview | null = currentRun && pendingTaskAdoption?.confirmedAt &&
      pendingTaskAdoption.cleanup && !pendingTaskAdoption.cleanup.completedAt ? {
        target: { runId: currentRun.id, routeId: pendingTaskAdoption.routeId, resultId: pendingTaskAdoption.resultId },
        preview: { kind: pendingTaskAdoption.kind, canApply: true, fingerprint: pendingTaskAdoption.fingerprint,
          reply: pendingTaskAdoption.text, targetSessionId: currentRun.sourceSessionId, targetCwd: currentRun.sourceCwd,
          cleanup: pendingTaskAdoption.cleanup },
      } : null
    const supportsGroups = Boolean(onOpenGroup && onOpenSession)
    const groupScope = currentRun?.sourceCwd ?? (prepare?.workspaceRequired ? '' : prepare?.source.cwd ?? '')
    const groups = groupList?.scope === groupScope ? groupList : null
    const currentGroup = groups?.status === 'ready' ? groups.groups.find(group => group.id === runId) : undefined
    const conversationStarted = currentRun ? hasWorkbenchConversation(currentRun) : false
    const nativeWorkbench = currentRun ? currentRun.nativeWorkbench === true
      : intent.nativeWorkbench === true && (!prepare || prepare.nativeWorkbench === true)
    const mainline = currentRun?.mainline
    const nativeMainlineRoute = currentRun?.nativeWorkbench && !standalone
      ? currentRun.routes.find(route => route.id === mainlineId && route.sessionId === sourceSessionId)
      : undefined
    const firstWindow = standalone && nativeWorkbench ? currentRun?.routes[0] : undefined
    const applicationLabel = firstWindow?.title ?? mainlineLabel
    const applicationDestination: ApplicationDestination | undefined = standalone
      ? firstWindow?.sessionId && !firstWindow.cleanedAt && !firstWindow.detachedAt && firstWindow.cwd === currentRun?.sourceCwd
        ? { sessionId: firstWindow.sessionId, route: firstWindow } : undefined
      : mainline && sourceSessionId ? { sessionId: sourceSessionId } : undefined
    const hasMainline = !standalone && (!currentRun || Boolean(mainline && !nativeMainlineRoute))
    const hideUnselected = Boolean(currentRun?.selection && (nativeWorkbench || (currentRun.collapseUnselected ?? true)) && !showUnselected)
    const openRoutes = currentRun?.routes.filter((route) => !route.cleanedAt && !route.detachedAt) ?? []
    const singleConversation = layout === 'single' || (nativeWorkbench && (hideUnselected || openRoutes.length === 1))
    const detachedRoutes = currentRun?.routes.filter(route => route.detachedAt && route.cwd && !route.cleanedAt) ?? []
    const canManageWindows = Boolean(nativeWorkbench && currentRun && !currentRun.restoration && !currentRun.dismissedAt && !currentRun.gitSetupRequired &&
      currentRun.sourceAtSeq !== undefined && ['ready', 'running'].includes(currentRun.phase))
    const visibleRoutes = hideUnselected ? openRoutes.filter(route => route.id === currentRun?.selection?.routeId) : openRoutes
    const showMainline = hasMainline && (!hideUnselected || currentRun?.selection?.routeId === mainlineId)
    const otherWindowCount = currentRun?.selection ? openRoutes.filter(route => route.id !== currentRun.selection?.routeId).length
      + Number(hasMainline && currentRun.selection.routeId !== mainlineId) : 0
    const gitFor = (sessionId?: string) => sessionId && gitStatus?.runId === runId ? gitStatus.sessions[sessionId] : undefined
    const mainlineSelected = currentRun?.selection?.routeId === mainlineId
    const sourceBusy = Boolean(prepare?.source.active || prepare?.source.children?.some((child) => child.active))
    const adopted = currentRun?.routes.find((route) => route.id === currentRun.selection?.routeId)
    const implementationDecisionId = currentRun?.selection?.decisionId ?? currentRun?.selection?.selectedAt
    const implementation = adopted?.dispatches.filter(dispatch => dispatch.purpose === 'implementation' &&
      (!nativeWorkbench || (dispatch.implementationDecisionId ? dispatch.implementationDecisionId === implementationDecisionId
        : Boolean(currentRun?.selection && dispatch.createdAt >= currentRun.selection.selectedAt)))).at(-1)
    const adoptedSessionId = currentRun?.selection?.sessionId ?? adopted?.sessionId
    const canPreviewMerge = Boolean(nativeWorkbench && currentRun?.mergeTarget && !currentRun.dismissedAt && adopted?.cwd
      && !adopted.cleanedAt && adoptedSessionId === adopted.sessionId && adopted.cwd !== currentRun.mergeTarget.cwd)
    const adoptedAttempt = adoptedSessionId !== adopted?.sessionId
      ? adopted?.priorAttempts?.find((attempt) => attempt.sessionId === adoptedSessionId) : undefined
    const focusedRoute = visibleRoutes.find((route) => route.id === focused)
    const activePaneId = showMainline && focused === mainlineId ? mainlineId
      : focusedRoute?.id ?? currentRun?.selection?.routeId ?? (showMainline ? mainlineId : currentRun?.routes.find((route) => !route.cleanedAt)?.id)
    const activeRoute = currentRun?.routes.find((route) => route.id === activePaneId)
    const historicalAttempt = activeRoute?.id === historicalPane?.routeId
      ? activeRoute?.priorAttempts?.find((attempt) => attempt.sessionId === historicalPane?.sessionId) : undefined
    const visibleAttempt = historicalAttempt ?? activeRoute
    const visibleSessionId = activePaneId === mainlineId ? sourceSessionId
      : visibleAttempt?.cwd && !visibleAttempt.cleanedAt ? visibleAttempt.sessionId : undefined
    const recipients = currentRun ? comparisonRecipients(currentRun, null, showUnselected && !singleConversation) : []
    const defaultRecipients = currentRun?.selection ? recipients.filter(route => route.id === currentRun.selection?.routeId)
      : nativeMainlineRoute && currentRun?.startFrom === 'after-team' ? recipients.filter(route => route.id !== mainlineId) : recipients
    const selectedIds = selected === null ? defaultRecipients.map(route => route.id)
      : recipients.filter(route => selected.includes(route.id)).map(route => route.id)

    React.useEffect(() => {
      if (!standalone || !currentRun?.nativeWorkbench || !currentRun.layout || currentRun.phase === 'cancelled' || currentRun.dismissedAt) return
      const preset = layoutForPaneCount(undefined, Math.max(2, openRoutes.length)).id
      try { browserStorage()?.setItem(lastLayoutKey(currentRun.sourceCwd), preset) } catch {}
    }, [standalone, currentRun?.layout, currentRun?.id, currentRun?.phase, currentRun?.dismissedAt, currentRun?.nativeWorkbench, currentRun?.sourceCwd, openRoutes.length])

    React.useEffect(() => {
      if (!runId || tab !== 'conversation') return
      const controller = new AbortController()
      let pending = false
      async function readStatus(): Promise<void> {
        if (pending || G.document?.visibilityState === 'hidden') return
        pending = true
        try {
          const sessions = await call<Record<string, ComparisonGitStatus>>('git.status', { runId }, controller.signal)
          if (!controller.signal.aborted) setGitStatus({ runId, sessions })
        } catch {
          if (!controller.signal.aborted) setGitStatus(null)
        } finally { pending = false }
      }
      void readStatus()
      const timer = G.setInterval(readStatus, 4000)
      return () => { controller.abort(); G.clearInterval(timer) }
    }, [runId, tab, currentRun?.phase])

    React.useEffect(() => {
      if (!currentRun?.id) return
      const value: ComparisonPresentation = { layout, choice: layoutChoice, defaultLayout, focused: focused || undefined,
        ...(showUnselected ? { showUnselected: true } : {}) }
      try { browserStorage()?.setItem(presentationKey(currentRun.id), JSON.stringify(value)) } catch {}
    }, [currentRun?.id, layout, layoutChoice, defaultLayout, focused, showUnselected])

    React.useEffect(() => {
      if (currentRun && (conversationStarted || currentGroup) && !currentRun.dismissedAt && currentRun.phase !== 'cancelled') {
        rememberWorkbench(currentRun.sourceCwd, currentRun.id)
      }
    }, [currentRun?.id, currentRun?.sourceCwd, currentRun?.dismissedAt, currentRun?.phase, conversationStarted, currentGroup?.id])

    React.useEffect(() => {
      if (!projectOpen && projectsLoaded.current) return
      const controller = new AbortController()
      void call<ComparisonProject[]>('projects', {}, controller.signal).then((value) => {
        if (!controller.signal.aborted) {
          projectsLoaded.current = true
          setProjects(value)
        }
      }).catch(() => { /* The directory picker remains available. */ })
      return () => controller.abort()
    }, [projectOpen])

    React.useEffect(() => {
      if (!projectOpen) return
      const popup = projectPopup.current
      if (!popup) return
      const dismiss = (event: any) => { if (event.newState === 'closed') setProjectOpen(false) }
      popup.addEventListener('toggle', dismiss)
      popup.showPopover?.({ source: projectTrigger.current })
      return () => {
        popup.removeEventListener('toggle', dismiss)
        if (popup.matches?.(':popover-open')) popup.hidePopover()
      }
    }, [projectOpen])

    function errorText(failure: unknown): string { return failure instanceof Error ? failure.message : String(failure) }

    function paneInteraction(id: string, navigate: () => void) {
      return {
        'data-focused': highlighted === id ? 'true' : undefined,
        onPointerDownCapture: () => { navigate(); setHighlighted(id) },
        onKeyDownCapture: () => setHighlighted(id),
        onFocusCapture: () => { navigate(); if (tabNavigation.current) setHighlighted(id) },
        onBlurCapture: (event: any) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setHighlighted(previous => previous === id ? '' : previous)
          }
        },
      }
    }

    async function mutate(operation: () => Promise<void>, onError = (failure: unknown) => setError(errorText(failure))): Promise<void> {
      if (busy.current) return
      busy.current = true
      requestVersion.current++
      setWorking(true)
      setError('')
      try { await operation() }
      catch (failure) { onError(failure) }
      finally {
        busy.current = false
        setWorking(false)
      }
    }

    function applyPreset(preset: ComparisonPreset): void {
      setPresetId(preset.id)
      setMode(preset.mode)
      setSlots(windowTitles(preset.slots))
      setTestCommand(preset.testCommand ?? '')
    }

    function applyLaunchDefaults(value: ComparisonPrepare, latestSettings = value.settings): void {
      const preferences = comparisonPreferences(latestSettings)
      if (!standalone) {
        const preset = latestSettings.presets.find((item) => item.id === preferences.taskPresetId)
        if (preset) applyPreset(preset)
        else {
          setPresetId('')
          setMode('plan')
          setSlots([blankSlot(0, value.source.model), blankSlot(1, value.source.model)])
          setTestCommand('')
        }
        setStartFrom(preferences.defaultStartFrom)
      }
      setDefaultLayout(standalone ? preferences.defaultLayout : 'auto')
      setLayout('multiple')
      setLayoutChoice(undefined)
    }

    React.useEffect(() => {
      const controller = new AbortController()
      const method = standalone ? 'standalone.prepare' : 'prepare'
      const launch = standalone ? { ...(workspace ? { cwd: workspace } : { contextSessionId }), layoutManaged: true } : { sourceSessionId }
      const payload = intent.nativeWorkbench ? { ...launch, nativeWorkbench: true } : launch
      if (standalone) setCheckingWorkspace(true)
      void call<ComparisonPrepare>(method, payload, controller.signal).then((value) => {
        if (controller.signal.aborted) return
        if (value.source.sessionId !== sourceSessionId) throw new Error('宿主返回了不同的来源会话。')
        setPrepare(value)
        setSettings(value.settings)
        if (standalone) setWorkspaceDraft(value.source.cwd)
        if (!preparedOnce.current) {
          if (!intent.runId) applyLaunchDefaults(value)
          preparedOnce.current = true
        }
      }).catch((failure) => {
        if (controller.signal.aborted) return
        setError(errorText(failure))
        if (!settings) void call<ComparisonSettings>('settings.get', {}, controller.signal)
          .then((value) => { if (!controller.signal.aborted) setSettings(value) }).catch(() => {})
      })
        .finally(() => { if (standalone && !controller.signal.aborted) setCheckingWorkspace(false) })
      return () => controller.abort()
    }, [sourceSessionId, standalone, contextSessionId, workspace, reload, intent.nativeWorkbench])

    React.useEffect(() => {
      const controller = new AbortController()
      void call<{ runs: ComparisonSummary[]; continuationRunId?: string }>('list',
        standalone ? { entry: 'standalone' } : { sourceSessionId }, controller.signal)
        .then((value) => {
          if (controller.signal.aborted) return
          setHistory(value.runs)
          setContinuationRunId(value.continuationRunId ?? '')
          setHistoryLoaded(true)
        })
        .catch((failure) => {
          if (controller.signal.aborted) return
          setHistoryLoaded(true)
          if (historyOpen) setError(errorText(failure))
        })
      return () => controller.abort()
    }, [sourceSessionId, standalone, historyOpen, runId, reload, historyRevision, conversationStarted])

    React.useEffect(() => {
      if (!supportsGroups || (!groupScope && !historyOpen)) return
      const controller = new AbortController()
      void call<WorkbenchGroup[]>('workbenches', groupScope ? { cwd: groupScope } : {}, controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) setGroupList({ scope: groupScope, status: 'ready', groups: value })
        })
        .catch((failure) => {
          if (controller.signal.aborted) return
          setGroupList(failure instanceof ComparisonRequestError && failure.code === 'not-found'
            ? { scope: groupScope, status: 'unsupported' }
            : { scope: groupScope, status: 'error', message: errorText(failure) })
        })
      return () => controller.abort()
    }, [supportsGroups, groupScope, historyOpen, runId, groupRevision, conversationStarted])

    React.useEffect(() => {
      if (!autoOpen.current || runId || checkingWorkspace || busy.current || !prepare?.source.cwd || prepare.workspaceRequired) return
      const preferences = comparisonPreferences(prepare.settings)
      const preferred = startupLayout(preferences.defaultLayout)
      if (prepare.nativeWorkbench) {
        if (!skipResume.current && supportsGroups) {
          if (!groups || groups.status === 'error') return
          if (groups.status === 'ready') {
            const eligible = groups.groups.filter(group => !group.dismissedAt && group.phase !== 'cancelled')
            const remembered = lastViewedWorkbench(prepare.source.cwd)
            const previous = eligible.find(group => group.id === remembered)
              ?? eligible.find(group => group.hasConversation) ?? eligible[0]
            if (previous) {
              openGroup(previous)
              return
            }
          }
        }
        const layout = preferences.startupBehavior === 'resume'
          ? lastLayout(prepare.source.cwd) ?? preferred : preferred
        void startStandalone({ cwd: prepare.source.cwd, layout, nativeWorkbench: true })
        return
      }
      if (!skipResume.current && preferences.startupBehavior === 'resume') {
        if (!historyLoaded) return
        const previous = history.find((entry) => entry.sourceCwd === prepare.source.cwd
          && (!entry.layout || entry.layout === preferred) && entry.phase !== 'cancelled' && !entry.dismissedAt)
        if (previous) {
          switchRun(previous.id, false, true)
          return
        }
      }
      void startStandalone({ cwd: prepare.source.cwd, layout: preferred, expectedFingerprint: prepare.code?.fingerprint })
    }, [historyLoaded, history, prepare, runId, checkingWorkspace, working, intent.nativeWorkbench, supportsGroups, groups])

    React.useEffect(() => {
      if (!autoTask.current || !prepare?.nativeWorkbench || runId || busy.current) return
      void startTaskWorkbench(autoTask.current === 'resume')
    }, [prepare, runId, working])

    React.useEffect(() => {
      if (currentRun?.gitSetupRequired && currentRun.phase !== 'cancelled' && !currentRun.dismissedAt) openTaskGitSetup(currentRun)
    }, [currentRun?.id, currentRun?.gitSetupRequired])

    React.useEffect(() => {
      if (!runId) return
      const controller = new AbortController()
      let reading = false
      async function read(): Promise<void> {
        if (reading || busy.current) return
        reading = true
        const version = requestVersion.current
        try {
          const signal = AbortSignal.any ? AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]) : controller.signal
          const value = await call<ComparisonRun>('get', { runId }, signal)
          if (controller.signal.aborted || version !== requestVersion.current) return
          if (value.id !== runId || (standalone ? value.entry !== 'standalone' : value.sourceSessionId !== sourceSessionId)) {
            throw new Error('宿主返回了不同的对比批次。')
          }
          setRun(value)
          setPollError('')
        } catch (failure) {
          if (!controller.signal.aborted && version === requestVersion.current) setPollError(errorText(failure))
        } finally { reading = false }
      }
      void read()
      const timer = G.setInterval(read, 2000)
      return () => { controller.abort(); G.clearInterval(timer) }
    }, [runId, sourceSessionId, standalone, reload])

    React.useEffect(() => {
      if (!runId) return
      let current = true
      void loadBroadcastAttachments(cacheId(runId)).then((restored) => {
        if (current && restored?.length) setSourceFiles((previous) => previous.length ? previous : restored)
      })
      return () => { current = false }
    }, [runId])

    async function uploadRoute(current: ComparisonRun, route: ComparisonRoute, attachments: readonly BroadcastFile[]): Promise<void> {
      if (!route.sessionId || route.phase !== 'needs-attachments') return
      try {
        const matched = await matchComparisonAttachments(current.attachments, attachments)
        if (!matched) throw new Error('请选择发起时的原附件。')
        setUploadErrors((previous) => ({ ...previous, [route.id]: '' }))
        const { attachmentReceipts, errors } = await prepareBroadcastAttachments(fileUpload, [route], matched, undefined,
          (completed, total) => setAttachmentProgress({ completed, total }))
        const receipts = attachmentReceipts[route.id]
        if (!receipts?.length) throw new Error(errors[route.id] || '附件上传未完成。')
        setRun(await call('dispatch', { runId: current.id, routeId: route.id, receipts }))
      } catch (failure) {
        setUploadErrors((previous) => ({ ...previous, [route.id]: errorText(failure) }))
      } finally { setAttachmentProgress(undefined) }
    }

    const waitingAttachment = currentRun?.routes.find((route) => route.phase === 'needs-attachments' && route.sessionId
      && !seenUploads.current.has(route.sessionId))
    React.useEffect(() => {
      if (!currentRun || !waitingAttachment || !sourceFiles.length || working || busy.current) return
      seenUploads.current.add(waitingAttachment.sessionId)
      void mutate(() => uploadRoute(currentRun, waitingAttachment, sourceFiles))
    }, [runId, waitingAttachment?.sessionId, sourceFiles, working])

    React.useEffect(() => {
      if (tab === 'results') resultHeading.current?.focus()
    }, [tab])

    React.useEffect(() => {
      if (application && tab === 'results') applicationHeading.current?.focus()
    }, [application, tab])

    React.useEffect(() => {
      if (cleanup) cleanupHeading.current?.focus()
    }, [cleanup, tab])

    React.useEffect(() => {
      if (tab !== 'conversation' || !visibleSessionId) return
      onVisibleSession(intent.key, visibleSessionId)
      return () => onVisibleSession(intent.key)
    }, [tab, visibleSessionId, intent.key, onVisibleSession])

    React.useEffect(() => {
      if (!continueOnOpen.current) return
      if (mainlineSelected && showMainline) {
        continueOnOpen.current = false
        openMainline(true)
        return
      }
      const route = adopted ?? (currentRun?.routes.length === 1 ? currentRun.routes[0] : undefined)
      const canOpen = adoptedAttempt ? !adoptedAttempt.cleanedAt : route?.cwd && !route.cleanedAt && (!adopted || adoptedSessionId === adopted.sessionId)
      if (route && canOpen && (!mainline || adopted || currentRun?.restoration)) {
        continueOnOpen.current = false
        openRoute(route, true, adoptedAttempt)
      }
    }, [currentRun?.id, currentRun?.routes.length, mainlineSelected, showMainline, adopted?.sessionId, adoptedSessionId, adopted?.cwd,
      adoptedAttempt?.cleanedAt, currentRun?.routes[0]?.cwd, currentRun?.routes[0]?.cleanedAt])

    React.useEffect(() => {
      if (!focusRequest || tab !== 'conversation') return
      const article = panes.current.get(focusRequest.id)
      if (!article) return
      article.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      let finished = false
      function focusInput(): void {
        const editor = focusRequest?.stop
          ? Array.from(article.querySelectorAll?.('[data-multipane-native-conversation] button:not([disabled])') ?? [])
            .find((element: any) => element.getAttribute('aria-label') === (nativeStopLabel?.() ?? '停止生成'))
          : article.querySelector('[data-multipane-native-conversation] [data-composer-input]')
        if (!editor || finished) return
        editor.focus({ preventScroll: true })
        setHighlighted(focusRequest!.id)
        finished = true
        setFocusRequest(null)
      }
      const observer = G.MutationObserver ? new G.MutationObserver(focusInput) : undefined
      observer?.observe(article, { childList: true, subtree: true })
      const timer = setTimeout(() => {
        observer?.disconnect()
        setFocusRequest((previous) => previous === focusRequest ? null : previous)
      }, 20_000)
      focusInput()
      if (focusRequest.stop && !finished) article.focus?.({ preventScroll: true })
      return () => { observer?.disconnect(); clearTimeout(timer) }
    }, [focusRequest, tab, layout])

    function openRoute(route: ComparisonRoute, single = false, attempt?: AttemptIdentity, stop = false): void {
      if (attempt?.cleanedAt || (!attempt && route.cleanedAt)) return
      if (hideUnselected && currentRun?.selection?.routeId !== route.id) setShowUnselected(true)
      setTab('conversation')
      setFocused(route.id)
      setHistoricalPane(attempt && attempt.sessionId !== route.sessionId
        ? { routeId: route.id, sessionId: attempt.sessionId, cwd: attempt.cwd } : null)
      if (single) setLayout('single')
      setFocusRequest({ id: route.id, stop })
    }

    function openMainline(single = false): void {
      if (hideUnselected && currentRun?.selection?.routeId !== mainlineId) setShowUnselected(true)
      setTab('conversation')
      setFocused(mainlineId)
      setHistoricalPane(null)
      if (single) setLayout('single')
      setFocusRequest({ id: mainlineId })
    }

    function switchRun(id: string, continueRoute = false, restorePresentation = false): void {
      continueOnOpen.current = continueRoute
      applicationDraft.current = null
      setCommitHandoff(null)
      setResizeReview(null)
      setBroadcastId(null)
      setUnconfirmedBroadcast(broadcastAttempts.current.has(id) ? id : undefined)
      setRetryAttachmentTarget(undefined)
      if (runId && standalone) {
        if (followup.text || followup.files.length || selected) {
          broadcastDrafts.current.set(runId, { draft: followup, recipients: selected })
        }
        else broadcastDrafts.current.delete(runId)
      }
      if (standalone) {
        if (!id) {
          if (standaloneAttempt?.run) standaloneAttempt = undefined
          const previousProject = currentRun?.sourceCwd ?? history.find(entry => entry.id === runId)?.sourceCwd
          prepareWorkspace(previousProject ?? (!prepare?.workspaceRequired ? prepare?.source.cwd : undefined) ?? workspace)
        } else {
          autoOpen.current = false
        }
        onStandaloneRun?.(id)
      }
      if (!standalone && !id && intent.nativeWorkbench) autoTask.current = 'new'
      setRunId(id)
      setRun(null)
      setSourceFiles([])
      setUploadErrors({})
      const previousBroadcast = standalone ? broadcastDrafts.current.get(id) : undefined
      setSelected(previousBroadcast?.recipients ?? null)
      setVersions({})
      setApplication(null)
      setCleanup(null)
      setPurging(null)
      setResultStatus('')
      setAdopting(null)
      setGitSetup(null)
      setMergeReview(null)
      setSelectionReview(null)
      setTaskAdoption(null)
      setImplementing(false)
      setFocused('')
      setHighlighted('')
      setShowUnselected(false)
      setHistoricalPane(null)
      setFocusRequest(null)
      if (id && restorePresentation) {
        const presentation = savedPresentation(id)
        setLayout(presentation?.layout ?? 'multiple')
        setLayoutChoice(presentation?.choice)
        setDefaultLayout(presentation?.defaultLayout ?? 'auto')
        setFocused(presentation?.focused ?? '')
        setShowUnselected(presentation?.showUnselected === true)
      } else if (!id && prepare && settings) {
        applyLaunchDefaults(prepare, settings)
        setQuestion('')
        setFiles([])
        setIncludeUntracked([])
      }
      setFollowup(previousBroadcast?.draft ?? emptyDraft)
      setHistoryOpen(false)
      setProjectOpen(false)
      setSettingsDraft(null)
      setTab('conversation')
      setError('')
      setPollError('')
    }

    function fileRecords(picked: ArrayLike<BroadcastFile['file']>): BroadcastFile[] {
      return Array.from(picked).map((file) => ({ id: 'comparison-file-' + (++fileSequence), file }))
    }

    function addFiles(picked: ArrayLike<BroadcastFile['file']>): void {
      if (busy.current || !picked?.length) return
      if (!fileUpload) { setError('当前会话无法上传对比附件。'); return }
      const room = MAX_BROADCAST_FILES - files.length
      if (picked.length > room) setError(`最多添加 ${MAX_BROADCAST_FILES} 个附件。`)
      setFiles([...files, ...fileRecords(Array.from(picked).slice(0, room))])
    }

    async function restoreFiles(picked: ArrayLike<BroadcastFile['file']>): Promise<void> {
      if (!currentRun || busy.current || !picked.length) return
      const matched = await matchComparisonAttachments(currentRun.attachments, fileRecords(picked))
      if (!matched) {
        setError('请选择发起时的原附件。')
        return
      }
      setSourceFiles(matched)
      setError('')
      void saveBroadcastAttachments(matched, cacheId(currentRun.id))
    }

    const availableModels = prepare?.models ?? []
    const validSlots = slots.length >= 1 && slots.length <= 3 && slots.every((slot) => slot.title.trim()
      && availableModels.some((model) => modelKey(model) === modelKey(slot.model)))
    const invalidWorktree = slots.find((slot) => {
      const choice = slot.workspace
      if (!choice) return false
      if (choice.mode === 'current') return mode === 'trial'
      if (choice.mode === 'create') return !prepare?.code
      return !prepare?.worktrees?.some((tree) => tree.path === choice.path)
    })
    const worktreeError = invalidWorktree && (invalidWorktree.workspace?.mode === 'current'
      ? `${invalidWorktree.title} 需要使用独立工作树。`
      : `${invalidWorktree.title} 的工作树不可用，请重新选择。`)
    const needsFirstSourceTurn = prepare?.source.latestCompletedSeq === null && !prepare.source.active
    const allowStart = Boolean(prepare?.capabilities[mode] && (mode === 'plan' || prepare.code)
      && validSlots && !invalidWorktree && !needsFirstSourceTurn && question.trim() && !working)

    async function finishStandalone(payload: StandaloneStart): Promise<void> {
      const created = await openStandaloneWorkspace(payload)
      switchRun(created.id)
      setRun(created)
      if (created.layout) {
        setLayout('multiple')
        setLayoutChoice(undefined)
      }
      setSettings((previous) => previous && { ...previous, standaloneCwd: created.sourceCwd })
      setSettingsDraft((previous) => previous && { ...previous, standaloneCwd: created.sourceCwd })
    }

    async function startStandalone(payload: StandaloneStart, refreshGit = false): Promise<void> {
      autoOpen.current = false
      await mutate(async () => {
        if (!payload.nativeWorkbench) { await finishStandalone(payload); return }
        const cwd = payload.cwd
        if (!cwd) throw new Error('请先选择项目。')
        const nativePayload = { ...payload, requireGitChoice: true } as const
        const git = refreshGit ? await call<WorkbenchGitState>('git.inspect', { cwd })
          : prepare?.source.cwd === cwd ? prepare?.git : undefined
        if (!payload.chatOnly && git && git.status !== 'ready') {
          setGitSetup({ launch: { entry: 'standalone', payload: nativePayload }, cwd, git })
          return
        }
        try { await finishStandalone(nativePayload) }
        catch (failure) {
          if (!(failure instanceof ComparisonRequestError && failure.code === 'git-setup-required')) throw failure
          setGitSetup({ launch: { entry: 'standalone', payload: nativePayload }, cwd, git: await call<WorkbenchGitState>('git.inspect', { cwd }) })
        }
      })
    }

    function openTaskGitSetup(value: ComparisonRun): void {
      const git = prepare?.source.cwd === value.sourceCwd ? prepare.git : undefined
      setGitSetup({ launch: { entry: 'task', runId: value.id }, cwd: value.sourceCwd,
        git: git?.status === 'ready' ? undefined : git })
    }

    function readInitialCommit(review: GitSetupReview): void {
      void mutate(async () => {
        setGitSetup({ ...review, error: undefined })
        const git = await call<WorkbenchGitState>('git.inspect', { cwd: review.cwd })
        if (git.status === 'ready') {
          setGitSetup({ ...review, git, preview: undefined, paths: undefined, error: undefined })
          return
        }
        const preview = await call<InitialGitPreview>('git.initial.preview', { cwd: review.cwd })
        const paths = preview.files.filter(file => review.paths ? review.paths.includes(file.path) : file.selected).map(file => file.path)
        setGitSetup({ ...review, git, preview, paths, error: undefined })
      }, failure => setGitSetup({ ...review, error: errorText(failure) }))
    }

    async function prepareAdoptedWorktree(request: WorktreePreparationRequest, preview?: InitialGitPreview, paths?: string[]): Promise<void> {
      const { run: updated } = await call<{ run: ComparisonRun }>('implementation.prepare', {
        ...request, ...(preview ? { initialCommit: { fingerprint: preview.fingerprint, paths: paths ?? [] } } : {}),
      })
      const route = updated.routes.find(item => item.id === request.routeId)
      if (updated.id !== request.runId || !route || updated.selection?.routeId !== route.id || updated.selection.sessionId !== route.sessionId) {
        throw new Error('宿主未确认所选窗口的工作树。')
      }
      setRun(updated)
      setGitSetup(null)
      setGitStatus(null)
      setSelected([route.id])
      setResultStatus('独立工作树已就绪，可以在此窗口继续对话。')
      setGroupRevision(previous => previous + 1)
      openRoute(route)
    }

    function prepareSelectedWorktree(route: ComparisonRoute): void {
      if (!currentRun || !implementationDecisionId) return
      const request = { runId, routeId: route.id, sessionId: route.sessionId, decisionId: implementationDecisionId }
      void mutate(async () => {
        try { await prepareAdoptedWorktree(request) }
        catch (failure) {
          if (!(failure instanceof ComparisonRequestError && failure.code === 'git-setup-required')) throw failure
          const cwd = currentRun.sourceCwd
          const git = await call<WorkbenchGitState>('git.inspect', { cwd })
          setGitSetup({ launch: { entry: 'prepare', request, title: route.title }, cwd, git })
        }
      })
    }

    function resolveGitSetup(review: GitSetupReview, chatOnly: boolean): void {
      let latest: GitSetupReview = { ...review, error: undefined }
      void mutate(async () => {
        setGitSetup(latest)
        if (review.launch.entry === 'prepare') {
          await prepareAdoptedWorktree(review.launch.request, review.preview, review.paths)
          return
        }
        if (!chatOnly && review.preview) {
          const committed = await call<{ head: string; branch: string }>('git.initial.commit', {
            cwd: review.cwd, fingerprint: review.preview.fingerprint, paths: review.paths ?? [],
          })
          latest = { ...latest, git: { status: 'ready', cwd: review.cwd, root: review.preview.root, ...committed },
            preview: undefined, paths: undefined }
          setGitSetup(latest)
          setPrepare(previous => previous?.source.cwd === review.cwd ? { ...previous, git: latest.git } : previous)
        }
        if (review.launch.entry === 'standalone') {
          await finishStandalone({ ...review.launch.payload, ...(chatOnly ? { chatOnly: true } : {}) })
        } else {
          const created = await call<ComparisonRun>('git.launch', { runId: review.launch.runId, ...(chatOnly ? { chatOnly: true } : {}) })
          if (created.id !== review.launch.runId || created.gitSetupRequired) throw new Error('工作台仍在等待 Git 设置，请重新检查。')
          setRun(created)
          setGitSetup(null)
        }
      }, failure => setGitSetup({ ...latest, error: errorText(failure) }))
    }

    function resizeWorkbench(review: ResizeReview): void {
      if (!canManageWindows || busy.current) return
      void mutate(async () => {
        const value = await call<ComparisonRun>('workbench.resize', {
          runId, layout: review.preset.id, windowIds: review.windowIds, removeIds: review.removeIds,
        })
        const removed = new Set(review.removeIds)
        setRun(value)
        setResizeReview(null)
        setLayout('multiple')
        setLayoutChoice(undefined)
        setShowUnselected(true)
        setFocused(previous => removed.has(previous) ? '' : previous)
        setHighlighted(previous => removed.has(previous) ? '' : previous)
        setHistoricalPane(previous => previous && removed.has(previous.routeId) ? null : previous)
        setFocusRequest(previous => previous && removed.has(previous.id) ? null : previous)
        setGroupRevision(previous => previous + 1)
      }, failure => {
        if (review.windowIds.length > review.preset.count) setResizeReview({ ...review, error: errorText(failure) })
        else setError(errorText(failure))
      })
    }

    function focusSingleWindow(): void {
      if (busy.current) return
      const route = openRoutes.find(candidate => candidate.id === activePaneId) ?? adopted ?? openRoutes[0]
      if (showMainline && activePaneId === mainlineId) openMainline(true)
      else if (route) openRoute(route, true)
    }

    function switchLayout(preset: MultiWindowPreset): void {
      if (!nativeWorkbench) {
        setLayout('multiple')
        setLayoutChoice({ preset: preset.id, paneCount: expandedPaneCount })
        return
      }
      if (!canManageWindows || busy.current) return
      const windowIds = openRoutes.map(route => route.id)
      if (windowIds.length === preset.count) {
        setLayout('multiple')
        setShowUnselected(true)
        return
      }
      const review = { preset, windowIds, removeIds: [] }
      if (windowIds.length > preset.count) setResizeReview(review)
      else resizeWorkbench(review)
    }

    function reattachWindow(route: ComparisonRoute): void {
      if (!canManageWindows || busy.current) return
      void mutate(async () => {
        setRun(await call<ComparisonRun>('workbench.window.attach', { runId, routeId: route.id }))
        setLayout('multiple')
        setShowUnselected(true)
        setGroupRevision(previous => previous + 1)
      })
    }

    async function startTaskWorkbench(resumeExisting = false): Promise<void> {
      autoTask.current = null
      retryTaskStart.current = resumeExisting ? 'resume' : 'new'
      await mutate(async () => {
        const key = JSON.stringify([sourceSessionId, resumeExisting])
        if (startAttempt.current?.payload !== key) startAttempt.current = { payload: key, id: clientRequestId() }
        const created = await call<ComparisonRun>('start', {
          nativeWorkbench: true, requireGitChoice: true, sourceSessionId, question: '', clientRequestId: startAttempt.current.id,
          ...(resumeExisting ? { resumeExisting: true } : {}),
        })
        if (created.sourceSessionId !== sourceSessionId || !created.nativeWorkbench) {
          throw new Error('宿主未返回当前会话的工作台。')
        }
        startAttempt.current = null
        switchRun(created.id, false, resumeExisting)
        setRun(created)
      })
    }

    async function start(): Promise<void> {
      if (!allowStart || !prepare) return
      const configured = {
        presetId, mode, includeUntracked,
        slots: slots.map((slot) => ({ ...slot, title: slot.title.trim(), instruction: slot.instruction.trim() })),
        testCommand: testCommand.trim(),
      }
      await mutate(async () => {
        const payload: ComparisonStart = {
          ...configured, sourceSessionId, question: question.trim(), startFrom: waitsForFirstTurn ? 'after-team' : startFrom,
          attachments: await comparisonAttachmentManifest(files),
          expectedFingerprint: sourceBusy || prepare.source.latestCompletedSeq === null ? undefined : prepare.code?.fingerprint,
        }
        const key = JSON.stringify({ payload, files: files.map(({ id }) => id) })
        if (startAttempt.current?.payload !== key) {
          startAttempt.current = { payload: key, id: clientRequestId() }
        }
        payload.clientRequestId = startAttempt.current.id
        const created = await call<ComparisonRun>('start', payload)
        if (created.sourceSessionId !== sourceSessionId) throw new Error('宿主返回了不同的来源会话。')
        startAttempt.current = null
        switchRun(created.id)
        setRun(created)
        setSourceFiles(files)
        void saveBroadcastAttachments(files, cacheId(created.id))
        setQuestion('')
        setFiles([])
      })
    }

    function changeSlot(index: number, change: Partial<ComparisonSlot>): void {
      setSlots((previous) => previous.map((slot, i) => i === index ? { ...slot, ...change } : slot))
    }

    async function switchRouteWorkspace(routeId: string, workspace: ComparisonWorkspaceChoice): Promise<void> {
      if (busy.current) throw new Error('请等待当前操作完成。')
      await mutate(async () => {
        const updated = await call<ComparisonRun>('worktree.set', { runId, routeId, workspace })
        if (updated.id !== runId || !updated.routes.some((route) => route.id === routeId)) {
          throw new Error('宿主返回的工作树不属于当前窗口。')
        }
        setGitStatus(null)
        setRun(updated)
      }, (failure) => { throw failure })
    }

    function changeSlotCount(value: string): void {
      const count = Number(value)
      setSlots((previous) => Array.from({ length: count }, (_, index) =>
        previous[index] ?? blankSlot(index, prepare?.source.model)))
    }

    function prepareWorkspace(path: string): void {
      autoOpen.current = true
      skipResume.current = true
      setError('')
      setPrepare(null)
      setCheckingWorkspace(true)
      setWorkspace(path)
      if (path === workspace) setReload((value) => value + 1)
    }

    function checkWorkspace(value = workspaceDraft): void {
      const path = value.trim()
      if (busy.current || checkingWorkspace || !path || (path === prepare?.source.cwd && !prepare.workspaceRequired)) return
      prepareWorkspace(path)
    }

    function resetWorkspace(): void {
      prepareWorkspace(intent.entry === 'standalone' ? intent.cwd ?? '' : '')
    }

    function openSettings(page: SettingsPage = 'workbench'): void {
      if (!settings || busy.current) return
      setProjectOpen(false)
      setHistoryOpen(false)
      setSettingsError('')
      setDiscardSettings(false)
      setEditingTaskPreset(false)
      setDirectoryCheck(null)
      setSettingsPage(nativeWorkbench && (page === 'worktree' || page === 'collaboration') ? 'advanced' : page)
      setSettingsLayout(startupLayout(currentRun?.layout ?? defaultLayout))
      void mutate(async () => {
        const saved = await call<ComparisonSettings>('settings.get', {})
        const preferences = comparisonPreferences(saved, nativeWorkbench)
        setSettings(saved)
        const draft = { ...saved, ...preferences, standaloneWorktree: saved.standaloneWorktree }
        const sites = readWebChatSettings().sites
        settingsBaseline.current = JSON.stringify(draft)
        sitesBaseline.current = JSON.stringify(sites)
        setSettingsSites(sites)
        setSettingsDraft(draft)
        setEditedPresetId(saved.presets.find(preset => preset.id === preferences.taskPresetId)?.id ?? saved.presets[0]?.id ?? '')
      })
    }

    function patchSettings(change: Partial<ComparisonSettings>): void {
      setSettingsDraft((previous) => previous && { ...previous, ...change })
      setSettingsError('')
    }

    function changeLayoutModel(preset: LayoutPresetId, index: number, model: ComparisonModel | null): void {
      setSettingsDraft(previous => {
        if (!previous) return previous
        const count = PRESETS.find(option => option.id === preset)!.count
        const models = previous.layoutModels?.[preset] ?? []
        return { ...previous, layoutModels: { ...previous.layoutModels,
          [preset]: Array.from({ length: count }, (_, slot) => slot === index ? model : models[slot] ?? null) } }
      })
      setSettingsError('')
    }

    function patchPreset(id: string, change: Partial<ComparisonPreset>): void {
      setSettingsDraft((previous) => previous && { ...previous,
        presets: previous.presets.map((preset) => preset.id === id ? { ...preset, ...change } : preset) })
      setSettingsError('')
    }

    function addPreset(draft: ComparisonSettings, from?: ComparisonPreset): void {
      const id = clientRequestId()
      const names = new Set(draft.presets.map(({ name }) => name))
      const base = from ? from.name + ' 副本' : '新预设'
      let name = base
      for (let index = 2; names.has(name); index++) name = base + ' ' + index
      patchSettings({ ...(nativeWorkbench && !comparisonPreferences(draft).taskPresetId
        ? { taskPresetId: id, defaultPresetId: id, taskWindowCount: undefined } : {}),
        presets: [...draft.presets, { id, name, mode: from?.mode ?? 'plan',
        slots: from?.slots.map((slot) => ({ ...slot, model: { ...slot.model } }))
          ?? (nativeWorkbench ? Array.from({ length: comparisonPreferences(draft).taskWindowCount - 1 }, (_, index) => blankSlot(index))
            : [blankSlot(0, prepare?.source.model), blankSlot(1, prepare?.source.model)]),
        testCommand: from?.testCommand ?? '' }] })
      setEditedPresetId(id)
    }

    function deletePreset(draft: ComparisonSettings, preset: ComparisonPreset): void {
      const presets = draft.presets.filter(({ id }) => id !== preset.id)
      const preferences = comparisonPreferences(draft)
      const taskPresetId = preferences.taskPresetId === preset.id ? '' : preferences.taskPresetId
      patchSettings({ presets, taskPresetId, defaultPresetId: taskPresetId,
        standalonePresetId: preferences.standalonePresetId === preset.id ? '' : preferences.standalonePresetId })
      setEditedPresetId(presets[0]?.id ?? '')
    }

    async function validateDirectory(path: string): Promise<string> {
      const checked = await call<ComparisonPrepare>('standalone.prepare', { cwd: path })
      if (!checked.source.cwd || checked.workspaceRequired) throw new Error('请选择可访问的目录。')
      return checked.source.cwd
    }

    function checkSettingsDirectory(label: string, path: string, update: (path: string) => void): void {
      if (!path.trim()) return
      void mutate(async () => {
        try {
          const resolved = await validateDirectory(path.trim())
          update(resolved)
          setDirectoryCheck({ label, path: resolved })
        } catch (failure) {
          setDirectoryCheck(null)
          setSettingsError(errorText(failure))
        }
      })
    }

    function chooseDirectory(update: (path: string) => void, settingsPanel = false): void {
      const pick = directoryPicker?.()
      if (!pick) return
      // The picker itself can be cancelled. Validate any selection after it closes.
      void pick().then((path) => { if (path) update(path) }, (failure) => {
        if (settingsPanel) setSettingsError(errorText(failure))
        else setError(errorText(failure))
      })
    }

    function closeSettings(): void {
      if (working) return
      if (settingsDraft && (JSON.stringify(settingsDraft) !== settingsBaseline.current || JSON.stringify(settingsSites) !== sitesBaseline.current)) {
        setDiscardSettings(true)
      } else setSettingsDraft(null)
    }

    function saveSettings(draft: ComparisonSettings): void {
      void mutate(async () => {
        try {
          const preferences = comparisonPreferences(draft, nativeWorkbench)
          let normalizedSites: WebChatSite[]
          try { normalizedSites = normalizeWebChatSites(settingsSites) }
          catch (failure) { setSettingsPage('web'); throw failure }
          const presets = draft.presets.map((preset) => ({ ...preset, name: preset.name.trim(), testCommand: preset.testCommand?.trim() ?? '',
            slots: preset.slots.map((slot) => ({ ...slot, title: slot.title.trim(), instruction: slot.instruction.trim() })) }))
          for (const preset of presets) {
            if (!preset.name || preset.slots.some((slot) => !slot.title || !slot.model.provider || !slot.model.model)) {
              setSettingsPage(nativeWorkbench ? 'advanced' : 'task')
              setEditedPresetId(preset.id)
              setEditingTaskPreset(true)
              throw new Error('请填写预设和窗口名称，并为每个窗口选择模型。')
            }
          }
          if (draft.automatic === 'proactive' && !preferences.taskPresetId) {
            setSettingsPage('task')
            throw new Error('允许 Agent 主动发起前，请先选择任务内默认预设。')
          }
          const worktree = preferences.worktree
          let directory = worktree.directory?.trim()
          if (worktree.location === 'custom') {
            setSettingsPage(nativeWorkbench ? 'advanced' : 'worktree')
            if (!directory) throw new Error('请选择工作树目录。')
            directory = await validateDirectory(directory)
          }
          const layoutModelChanges = PRESETS.flatMap(({ id, count }) => Array.from({ length: count }, (_, index) => {
            const before = settings?.layoutModels?.[id]?.[index] ?? null
            const model = draft.layoutModels?.[id]?.[index] ?? null
            return JSON.stringify(before) === JSON.stringify(model) ? [] : [{ layout: id, index, model }]
          }).flat())
          const saved = await call<ComparisonSettings>('settings.save', { settings: { ...draft, ...preferences, presets,
            defaultPresetId: preferences.taskPresetId, workspaceSource: 'context', fixedWorkspace: undefined, startMaximized: false,
            taskWindowCount: draft.taskWindowCount, standaloneWorktree: draft.standaloneWorktree,
            worktree: { ...worktree, directory, nameTemplate: worktree.nameTemplate.trim(), branchPrefix: worktree.branchPrefix.trim() } }, layoutModelChanges })
          setSettings(saved)
          settingsBaseline.current = JSON.stringify(draft)
          if (JSON.stringify(settingsSites) !== sitesBaseline.current) {
            try { saveWebChatSettings({ sites: normalizedSites }) }
            catch { throw new Error('窗口设置已保存，网页设置未保存。请重试。') }
          }
          setSettingsDraft(null)
          if (!prepare && !runId) setReload((value) => value + 1)
        } catch (failure) {
          setSettingsError(errorText(failure))
        }
      })
    }

    function setRecipient(id: string, checked: boolean): void {
      if (working || unconfirmedBroadcast === runId || !recipients.some((route) => route.id === id)) return
      setSelected((previous) => {
        const ids = previous ?? defaultRecipients.map((route) => route.id)
        return checked ? [...new Set([...ids, id])] : ids.filter((item) => item !== id)
      })
    }

    async function uploadBroadcastFiles(targets: ComparisonRoute[], files: readonly BroadcastFile[]) {
      try {
        return await prepareBroadcastAttachments(fileUpload, targets, files, undefined,
          (completed, total) => setAttachmentProgress({ completed, total }))
      } finally { setAttachmentProgress(undefined) }
    }

    async function submitBroadcast(attempt: BroadcastAttempt): Promise<void> {
      const { input, files } = attempt
      const batchId = input.clientRequestId
      const payload = { runId: attempt.runId, ...input }
      const alreadyUnconfirmed = broadcastAttempts.current.has(attempt.runId)
      broadcastAttempts.current.set(attempt.runId, attempt)
      if (files.length) void saveBroadcastAttachments(files, broadcastCacheId(attempt.runId, batchId))
      let reserved: ComparisonRun
      try {
        reserved = await call<ComparisonRun>('followup.reserve', payload)
        if (reserved.id !== attempt.runId || !reserved.broadcasts?.some(batch => batch.id === batchId)) {
          throw new Error('宿主未确认本次广播。')
        }
      } catch (failure) {
        if (!alreadyUnconfirmed && failure instanceof ComparisonRequestError && !['network', 'bad-reply', 'internal'].includes(failure.code)) {
          broadcastAttempts.current.delete(attempt.runId)
          throw failure
        }
        setUnconfirmedBroadcast(attempt.runId)
        throw new Error(`本次广播登记状态未确认，请核对原批次。${errorText(failure)}`)
      }
      broadcastAttempts.current.delete(attempt.runId)
      setUnconfirmedBroadcast(undefined)
      setRun(reserved)
      setBroadcastId(null)
      setFollowup(emptyDraft)
      let uploaded
      if (files.length) {
        const targets = reserved.routes.filter(route => route.dispatches.some(dispatch => dispatch.broadcastId === batchId && dispatch.phase === 'not-sent'))
        uploaded = await uploadBroadcastFiles(targets, files)
      }
      try {
        const delivered = await call<ComparisonRun>('followup', { ...payload,
          attachmentReceipts: uploaded?.attachmentReceipts, uploadErrors: uploaded?.errors })
        setRun(delivered)
        if (delivered.routes.some(route => route.dispatches.some(dispatch => dispatch.broadcastId === batchId &&
          ['not-sent', 'uncertain'].includes(dispatch.phase)))) { setBroadcastId(batchId); setTab('results') }
      } catch (failure) {
        setBroadcastId(batchId)
        setTab('results')
        throw new Error(`本次广播已登记，请在结果页核对或补发。${errorText(failure)}`)
      }
    }

    function follow(mode: BroadcastMode): void {
      if (!currentRun || !selectedIds.length || (!followup.text.trim() && !followup.files.length) || broadcastAttempts.current.has(runId)) return
      void mutate(async () => {
        await call('followup.check', { runId, routeIds: selectedIds })
        await submitBroadcast({ runId, files: followup.files, input: { clientRequestId: clientRequestId(), routeIds: selectedIds,
          text: followup.text, mode, attachments: await comparisonAttachmentManifest(followup.files) } })
      })
    }

    function retryBroadcast(route: ComparisonRoute, dispatch: ComparisonDispatch, picked?: ArrayLike<BroadcastFile['file']>): void {
      if (!dispatch.broadcastId || !currentRun) return
      const batchId = dispatch.broadcastId
      const manifest = currentRun.broadcasts?.find(batch => batch.id === batchId)?.attachments
      void mutate(async () => {
        const refreshed = await call<ComparisonRun>('get', { runId })
        setRun(refreshed)
        const current = refreshed.routes.find(target => target.id === route.id && target.sessionId === route.sessionId && !target.cleanedAt)
        const pending = current && [...current.dispatches].reverse().find(target => target.broadcastId === batchId)
        if (!pending || pending.id !== dispatch.id || !resendableBroadcast.has(pending.phase) || pending.result) {
          setRetryAttachmentTarget(undefined)
          return
        }
        let upload
        if (dispatch.hasAttachments) {
          if (!manifest?.length) throw new Error('这次历史广播缺少原附件清单，请在对应窗口重新发送。')
          const files = picked ? fileRecords(picked) : await loadBroadcastAttachments(broadcastCacheId(runId, batchId))
          const matched = files && await matchComparisonAttachments(manifest, files)
          if (!matched) {
            setRetryAttachmentTarget(dispatch.id)
            if (picked) throw new Error('请选择本次广播的原附件。')
            return
          }
          if (manifest.some(file => !file.sha256)) setResultStatus('旧批次未保存附件校验信息，本次按原文件名、类型和大小补发。')
          void saveBroadcastAttachments(matched, broadcastCacheId(runId, batchId))
          upload = await uploadBroadcastFiles([route], matched)
        }
        setRetryAttachmentTarget(undefined)
        setRun(await call<ComparisonRun>('followup.retry', { runId, broadcastId: batchId, routeId: route.id,
          dispatchId: dispatch.id, attachmentReceipts: upload?.attachmentReceipts[route.id], uploadError: upload?.errors[route.id] }))
      })
    }

    async function readSelectionReview(review: SelectionReview): Promise<void> {
      setSelectionReview({ ...review, preview: undefined, error: undefined })
      try {
        const preview = await call<ComparisonCleanupPreview>('selection.cleanup.preview',
          { runId: review.runId, routeId: review.routeId })
        setSelectionReview({ ...review, preview, error: undefined })
      } catch (failure) { setSelectionReview({ ...review, preview: undefined, error: errorText(failure) }) }
    }

    async function readTaskAdoption(target: ResultTarget): Promise<void> {
      setTaskAdoption({ target })
      try {
        const preview = await call<TaskAdoptionPreview>('task.adoption.preview', target)
        if (preview.targetSessionId !== sourceSessionId) throw new Error('目标会话与原主线不一致，请重新打开工作台。')
        setTaskAdoption({ target, preview })
      } catch (failure) { setTaskAdoption({ target, error: errorText(failure) }) }
    }

    function confirmTaskAdoption(review: TaskAdoptionReview, removeOthers = false, retryCleanup = false): void {
      if (!review.preview?.canApply || !review.preview.fingerprint || (removeOthers && !review.preview.cleanup?.fingerprint)) return
      void mutate(async () => {
        if (!retryCleanup) setTaskAdoption({ ...review, error: undefined })
        const value = await call<{ run: ComparisonRun; sessionId: string; confirmed: boolean; warning?: string;
          cleanup?: { removed: string[]; kept: Array<{ routeId: string; reason: string }> } }>(
          'task.adoption.confirm', { ...review.target, fingerprint: review.preview!.fingerprint,
            ...(removeOthers ? { cleanupFingerprint: review.preview!.cleanup!.fingerprint } : {}) })
        if (value.run?.id !== runId || value.sessionId !== sourceSessionId || !value.confirmed) {
          if (value.run?.id === runId) setRun(value.run)
          const warning = value.warning || '主线上下文尚未保存，请重新核对。其他窗口已保留。'
          if (retryCleanup) setResultStatus(warning)
          else setTaskAdoption({ ...review, preview: undefined, error: warning })
          return
        }
        setRun(value.run)
        setTaskAdoption(null)
        setAdopting(null)
        setSelected([mainlineId])
        setShowUnselected(false)
        setGitStatus(null)
        setHistoryRevision(previous => previous + 1)
        const complete = review.preview!.kind === 'code' ? '改动和回复已带回主线，代码尚未提交。' : '所选方案已保存到主线上下文。'
        setResultStatus([complete, value.cleanup ? `已删除 ${value.cleanup.removed.length} 个未选窗口。` : '',
          ...value.cleanup?.kept.map(item => `${review.preview!.cleanup?.items.find(candidate => candidate.routeId === item.routeId)?.title ?? item.routeId} 尚未删除：${item.reason}`) ?? [],
          value.warning ?? ''].filter(Boolean).join(' '))
        openMainline(true)
      }, failure => retryCleanup ? setResultStatus(`删除未完成：${errorText(failure)}`)
        : setTaskAdoption({ ...review, preview: undefined, error: errorText(failure) }))
    }

    function taskAdoptionDialog(): any {
      const review = taskAdoption
      if (!review || review.target.runId !== runId) return null
      const preview = review.preview
      const code = preview?.kind === 'code'
      const others = preview?.cleanup?.items ?? []
      const canDelete = others.length > 0 && others.every(item => item.canRemove) && Boolean(preview?.cleanup?.fingerprint)
      const close = () => { if (!busy.current) setTaskAdoption(null) }
      return h(SelectionDialog, { title: '带回主线', onClose: close, wide: code }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, '带回主线')),
        h('div', { className: cls('dialog-body') },
          preview && h('p', null, code ? '将回复和改动带回原主线，保存为上下文。你下次发言时再继续。'
            : '将所选方案保存到原主线上下文。你下次发言时再继续。'),
          code && h('p', { className: cls('muted') }, '改动相对于共同起点，带回后保持未提交，不创建提交或改写分支历史。'),
          preview && h('code', { className: cls('dialog-path') }, preview.targetCwd),
          preview?.reply && h('details', { open: !code }, h('summary', null, '所选回复'), h('pre', { className: cls('reply') }, preview.reply)),
          code && preview.application && h('details', { open: true },
            h('summary', null, `${preview.application.files.length} 个改动文件`),
            h('ul', { className: cls('selection-list') }, ...preview.application.files.map(path => h('li', { key: path }, h('code', null, path)))),
            preview.application.patch && h('pre', { className: cls('reply') }, preview.application.patch),
            preview.application.truncated && h('p', { className: cls('muted') }, '仅展示部分差异。')),
          others.length > 0 && h('section', { 'aria-label': '其他窗口处理' },
            h('h3', null, '其他窗口'),
            h('p', { className: cls('muted') }, '默认保留。选择删除会永久移除下列会话的聊天和工具记录，以及列出的独立工作树（含未提交、未合入改动），不做备份。先将结果保存到主线，成功后才删除。原主线、所选窗口和已带回的成果保留。'),
            h('ul', { className: cls('selection-list'), 'aria-label': '未选窗口删除范围' }, ...others.map(item =>
              h('li', { key: item.routeId, className: cls('adoption-item') },
                h('strong', null, item.title),
                h('span', { className: cls('muted') }, `会话记录：${item.sessionRevisions.length ? item.sessionRevisions.map(session => session.title ?? session.sessionId).join('、') : item.title}`),
                item.path && h('code', { className: cls('dialog-path') }, item.path),
                h('span', { className: cls('muted') }, item.deleteWorktree
                  ? `将删除独立工作树 · ${item.files} 个文件 · ${directorySize(item.bytes)}`
                  : '仅删除会话记录，目录及文件保留'),
                item.dirty && h('span', { className: cls('muted') }, '包含未提交改动'),
                !item.canRemove && h('span', { role: 'status' }, item.reason ?? '暂时不能安全删除，请保留或重新检查'))))),
          preview?.reason && h('p', { role: 'status' }, preview.reason),
          review.error && h('p', { role: 'alert' }, review.error),
          working && h('p', { role: 'status', className: cls('muted') }, '正在核对主线…')),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') }, dialogButton('取消', close, working),
            (review.error || (preview && !preview.canApply) || (others.length > 0 && !canDelete)) && dialogButton('重新检查', () => { void mutate(() => readTaskAdoption(review.target)) }, working)),
          others.length > 0 && dialogButton('删除并采用', () => confirmTaskAdoption(review, true), working || !preview?.canApply || !canDelete),
          dialogButton(others.length > 0 ? '保留并采用' : '确认采用', () => confirmTaskAdoption(review), working || !preview?.canApply || !preview.fingerprint, true))))
    }

    function requestAdoption(route: ComparisonRoute, resultId?: string, continueCurrent = false): void {
      if (!currentRun) return
      if (nativeWorkbench && currentRun.entry === 'task' && route.id !== mainlineId) {
        const result = resultId ?? route.result?.id ?? route.restoredResult?.id
        if (result) void mutate(() => readTaskAdoption({ runId, routeId: route.id, resultId: result }))
        return
      }
      const hasOtherOwnedWorktree = nativeWorkbench && currentRun.snapshotId && currentRun.routes.some(other =>
        other.id !== route.id && other.id !== mainlineId && !other.cleanedAt && !other.purgedAt && !other.detachedAt && !other.workspace &&
        other.cwd !== currentRun.sourceCwd && other.allocatedWorktree?.linked?.ready && other.allocatedWorktree.path === other.repoRoot)
      void mutate(() => hasOtherOwnedWorktree
        ? readSelectionReview({ runId, routeId: route.id, sessionId: route.sessionId, resultId, continueCurrent })
        : choose(route, resultId, continueCurrent))
    }

    function adoptionDialog(): any {
      const review = selectionReview
      if (!review || !currentRun || review.runId !== runId) return null
      const route = currentRun.routes.find(candidate => candidate.id === review.routeId && candidate.sessionId === review.sessionId)
      const removable = review.preview?.items.filter(item => item.canRemove) ?? []
      const close = () => { if (!busy.current) setSelectionReview(null) }
      const adopt = (remove: boolean) => {
        if (!route || (remove && (!review.preview?.fingerprint || !removable.length))) return
        void mutate(() => choose(route, review.resultId, review.continueCurrent, remove ? review.preview!.fingerprint : undefined))
      }
      return h(SelectionDialog, { title: '采用窗口', onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, '采用窗口')),
        h('div', { className: cls('dialog-body') },
          h('p', null, `采用「${route?.title ?? '所选窗口'}」后，将在单窗口中继续。是否删除其他工作树？`),
          h('p', { className: cls('muted') }, '默认保留其他窗口。删除会永久移除下列可删除工作树中的文件，包括未提交和未合入的改动，不做备份。聊天历史和原项目目录保留。'),
          review.preview && h('ul', { className: cls('selection-list'), 'aria-label': '其他工作树' }, ...review.preview.items.map(item =>
            h('li', { key: item.routeId, className: cls('adoption-item') },
              h('strong', null, currentRun.routes.find(candidate => candidate.id === item.routeId)?.title ?? item.routeId),
              item.path && h('code', { className: cls('dialog-path') }, item.path),
              h('span', { className: cls('muted') }, item.canRemove ? `将删除 · ${item.files} 个文件 · ${directorySize(item.bytes)}` : item.reason ?? '暂时不能删除'),
              item.dirty && h('span', { className: cls('muted') }, '包含未提交改动')))),
          review.error && h('p', { role: 'alert' }, review.error),
          working && h('p', { role: 'status', className: cls('muted') }, '正在核对工作树…')),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') }, dialogButton('取消', close, working),
            review.error && dialogButton('重新预览', () => { void mutate(() => readSelectionReview(review)) }, working)),
          dialogButton('删除并继续', () => adopt(true), working || !route || !removable.length || !review.preview?.fingerprint),
          dialogButton('保留并继续', () => adopt(false), working || !route, true))))
    }

    async function choose(route: ComparisonRoute, resultId?: string, continueCurrent = false, cleanupFingerprint?: string): Promise<void> {
      if (!currentRun) return
      try {
        const value = await call<SelectionReply>('select', {
          runId, routeId: route.id, resultId: continueCurrent ? undefined : resultId,
          ...(continueCurrent ? { continueCurrent: true } : {}), ...(cleanupFingerprint ? { cleanupFingerprint } : {}) })
        if (value.run.id !== runId || value.sessionId !== route.sessionId || value.run.selection?.routeId !== route.id) {
          throw new Error('宿主未确认采用所选窗口。')
        }
        setRun(value.run)
        setSelectionReview(null)
        setAdopting(null)
        setApplication(null)
        setResultStatus(value.cleanup ? [
          `已删除 ${value.cleanup.removed.length} 个工作树。`,
          ...value.cleanup.kept.map(item => `${currentRun.routes.find(candidate => candidate.id === item.routeId)?.title ?? item.routeId} 已保留：${item.reason}`),
        ].join(' ') : '')
        setSelected([route.id])
        setImplementing(false)
        if (route.id === mainlineId) openMainline(true)
        else openRoute(route, true)
        setShowUnselected(false)
        setHistoryRevision((previous) => previous + 1)
      } catch (failure) {
        if (failure instanceof ComparisonRequestError && failure.code === 'comparison-stale-result') {
          setSelectionReview(null)
          setAdopting({ routeId: route.id, resultId })
          return
        }
        if (selectionReview) {
          setSelectionReview({ ...selectionReview, preview: undefined, error: errorText(failure) })
          return
        }
        throw failure
      }
    }

    function resizeDialog(): any {
      const review = resizeReview
      if (!review || !currentRun) return null
      const needed = review.windowIds.length - review.preset.count
      const changed = !review.windowIds.every((id, index) => openRoutes[index]?.id === id) || openRoutes.length !== review.windowIds.length
      const title = `切换到${review.preset.label}布局`
      const close = () => { if (!busy.current) setResizeReview(null) }
      return h(SelectionDialog, { title, onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, title)),
        h('div', { className: cls('dialog-body') },
          h('p', null, `请选择 ${needed} 个窗口移出组合。会话和工作树会保留。`),
          openRoutes.some(route => review.removeIds.includes(route.id) && busyRoutes.has(route.phase)) &&
            h('p', { role: 'status', className: cls('muted') }, '选中的窗口仍有任务，移出后会继续运行，可从侧栏打开会话查看或停止。'),
          h('ul', { className: cls('selection-list') + ' ' + cls('git-file-list'), 'aria-label': '选择要移出的窗口' },
            ...openRoutes.map(route => {
              const reason = route.id === nativeMainlineRoute?.id ? '主线保留' : route.id === currentRun.selection?.routeId ? '已采用' : ''
              const checked = review.removeIds.includes(route.id)
              return h('li', { key: route.id }, h('label', null,
                h('input', { type: 'checkbox', checked, disabled: working || changed || Boolean(reason) || Boolean(route.directDeleteIntent) ||
                    (!checked && review.removeIds.length >= needed),
                  'aria-label': '移出 ' + route.title,
                  onChange: (event: any) => setResizeReview({ ...review, error: undefined, removeIds: event.currentTarget.checked
                    ? [...review.removeIds, route.id] : review.removeIds.filter(id => id !== route.id) }) }),
                route.title, reason && h('span', { className: cls('muted') }, reason)))
            })),
          (changed || review.error) && h('p', { role: 'alert', className: mp('alert') }, changed ? '窗口已变化，请重新选择布局。' : review.error)),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') }, dialogButton('取消', close, working)),
          dialogButton('移出并切换', () => resizeWorkbench(review), working || changed || review.removeIds.length !== needed, true))))
    }

    function gitSetupDialog(): any {
      const review = gitSetup
      if (!review || (review.launch.entry === 'task' && (!currentRun?.gitSetupRequired || currentRun.phase === 'cancelled' || currentRun.dismissedAt))) return null
      const preparing = review.launch.entry === 'prepare'
      const preview = review.preview
      const ready = review.git?.status === 'ready'
      const missing = (preview?.status ?? review.git?.status) === 'missing'
      const title = preview ? '确认首个 Git 提交' : ready ? preparing ? '准备工作树' : '开启并行修改' : missing ? '此项目还没有 Git 仓库'
        : review.git ? '项目需要首个 Git 提交' : '项目需要 Git 设置'
      const confirm = preparing ? preview ? missing ? '初始化 Git 并准备工作树' : '创建首个提交并准备工作树' : ready ? '准备工作树' : '预览首个提交'
        : preview ? missing ? '初始化 Git 并打开' : '创建首个提交并打开' : ready ? '打开独立工作树' : '预览首个提交'
      const close = () => { if (!busy.current) setGitSetup(null) }
      return h(SelectionDialog, { title, onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, title)),
        h('div', { className: cls('dialog-body') },
        h('code', { className: cls('dialog-path'), title: preview?.root ?? review.git?.root ?? review.cwd }, preview?.root ?? review.git?.root ?? review.cwd),
        h('p', null, preview ? '勾选要纳入首个提交的文件。工作树将从这个提交创建。'
          : ready ? '新增窗口将从当前提交创建独立工作树。'
            : 'Git 记录项目版本。独立工作树让各窗口从同一提交开始，在不同目录修改文件。'),
        !preparing && !preview && !ready && h('p', { className: cls('muted') }, '仅打开对话时，新增窗口使用只读权限。'),
        preview && (preview.files.length ? h('ul', { className: cls('selection-list') + ' ' + cls('git-file-list'), 'aria-label': '首个提交的文件' },
          ...preview.files.map(file => h('li', { key: file.path }, h('label', null,
            h('input', { type: 'checkbox', checked: review.paths?.includes(file.path) ?? false, disabled: working,
              onChange: (event: any) => {
                const paths = review.paths ?? []
                setGitSetup({ ...review, paths: event.currentTarget.checked ? [...paths, file.path] : paths.filter(path => path !== file.path) })
              } }), h('code', null, file.path), file.staged && h('span', { className: cls('muted') }, '已暂存')))))
          : h('p', { className: cls('muted') }, '没有可纳入的文件。可以仅打开对话。')),
        review.error && h('p', { role: 'alert', className: mp('alert') }, review.error),
        working && h('p', { role: 'status', className: cls('muted') }, '正在检查项目或准备窗口…')),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') },
            preview ? dialogButton('返回', () => setGitSetup({ ...review, preview: undefined, paths: undefined, error: undefined }), working)
              : dialogButton('取消', close, working),
            !preparing && !ready && (!preview || !preview.files.length) && dialogButton('仅打开对话', () => resolveGitSetup(review, true), working),
            (review.error && (preview || ready)) &&
              dialogButton('重新检查 Git', () => readInitialCommit(review), working)),
          dialogButton(confirm,
            () => preview || ready ? resolveGitSetup(review, false) : readInitialCommit(review),
            working || Boolean(preview && !review.paths?.length), true))))
    }

    function readMergePreview(targetBranch?: string): void {
      void mutate(async () => {
        if (targetBranch) mergeBranches.set(runId, targetBranch)
        setMergeReview({ targetBranch })
        const preview = await call<MergePreview>('git.merge.preview', { runId, ...(targetBranch ? { targetBranch } : {}) })
        setMergeReview({ targetBranch: targetBranch ?? preview.target.branch, preview })
      }, failure => setMergeReview({ targetBranch, error: errorText(failure) }))
    }

    function mergeTargetSession(preview: MergePreview): string | undefined {
      if (preview.targetSessionId !== undefined) return preview.targetSessionId ?? undefined
      // Older hosts only identify the original target by its Git checkout.
      return !standalone && preview.target.cwd === currentRun?.mergeTarget?.cwd &&
        preview.target.branch === currentRun?.mergeTarget?.branch ? sourceSessionId : undefined
    }

    function openMergeSession(sessionId: string, testCommand?: string, receipt?: ComparisonMergeRecord): boolean {
      const route = openRoutes.find(candidate => candidate.sessionId === sessionId && candidate.cwd)
      const isMainline = !standalone && sourceSessionId === sessionId && mainline?.phase !== 'unavailable'
      if (!route && !isMainline) return onOpenSession?.(sessionId) === true
      if (testCommand && appendNativeDraft) {
        applicationDraft.current = { runId, sessionId, verification: true, destination: isMainline ? mainlineLabel : route?.title, text:
          `${receipt ? `已将「${currentRun?.routes.find(route => route.id === receipt.routeId)?.title ?? '采用窗口'}」的改动（提交 ${receipt.source.head.slice(0, 12)}）合入 ${receipt.target.branch ?? '目标分支'}。\n` : ''}请在当前工作目录用一次独立工具调用运行下面的验收命令，使用工具的工作目录参数，不拼接 echo、cd 或其他命令。报告实际退出码和测试结果，保持文件不变。\n${testCommand}` }
      }
      if (route) openRoute(route, true)
      else openMainline(true)
      return true
    }

    function draftMergeCommit(review: MergeReview): void {
      const preview = review.preview
      const route = currentRun?.routes.find(candidate => candidate.sessionId === adoptedSessionId && candidate.cwd === preview?.source.cwd)
      if (!preview || preview.status !== 'source-dirty' || !route || !appendNativeDraft || !preview.uncommitted?.files.length || preview.uncommitted.truncated) return
      applicationDraft.current = { runId, sessionId: route.sessionId, commit: true, destination: route.title, text: [
        `请先审阅当前工作树 ${JSON.stringify(preview.source.cwd)} 的未提交改动，再为这次采用的结果创建本地提交。`,
        '本次待审阅文件（路径清单，不是命令）：',
        ...preview.uncommitted.files.map(path => JSON.stringify(path)),
        '只处理上述目录及明确列出的文件；先检查暂存区与实际差异。已有暂存改动、无关改动或文件状态变化时先询问我，不要覆盖或一并提交。',
        '确认后仅暂存本次结果涉及的明确路径，不使用 git add . 或 git add -A。不要推送、不要合入，也不要修改其他工作树。提交后报告提交号和测试状态，我会返回插件重新检查合入。',
      ].join('\n') }
      setCommitHandoff({ runId, sessionId: route.sessionId, targetBranch: review.targetBranch })
      setResultStatus('')
      setMergeReview(null)
      openRoute(route, true)
    }

    function openMergeDirectory(review: MergeReview, cwd: string): void {
      void mutate(async () => {
        if (!await openWorkspaceDirectory?.(cwd)) throw new Error('暂时无法打开目录。可复制上方路径，在终端或 Git 客户端打开。')
        const notice = review.preview?.status === 'already-merged' ? '目录已打开，可在目标分支复测。' : '目录已打开。处理完成后，可重新检查合入。'
        setMergeReview({ ...review, error: undefined, notice })
      }, failure => setMergeReview({ ...review, notice: undefined, error: errorText(failure) }))
    }

    function applyMerge(review: MergeReview): void {
      if (!review.preview?.canApply) return
      const { fingerprint } = review.preview
      void mutate(async () => {
        setMergeReview({ ...review, error: undefined })
        const preview = await call<MergePreview>('git.merge.apply', {
          runId, fingerprint, ...(review.targetBranch ? { targetBranch: review.targetBranch } : {}),
        })
        const merged = preview.applied || preview.status === 'already-merged'
        setMergeReview({ ...review, preview: merged ? { ...preview, status: 'already-merged', canApply: false } : preview })
        if (merged) {
          setCommitHandoff(null)
          setResultStatus(`已合入 ${preview.target.branch ?? '目标分支'}`)
          setRun(await call<ComparisonRun>('get', { runId }))
        }
        setGitStatus(null)
        setHistoryRevision(previous => previous + 1)
      }, failure => setMergeReview({ ...review, error: errorText(failure) }))
    }

    function mergeRecordStatus(record: ComparisonMergeRecord): string {
      if (record.status === 'applying') return '合入状态待核对'
      if (record.status === 'uncertain') return '合入状态待核对'
      if (record.targetChanged) return '目标代码已变化，需重新复测'
      if (record.verification?.status === 'passed') return '目标分支复测通过'
      if (record.verification?.status === 'failed') return '目标分支复测失败'
      return '目标分支待复测'
    }

    function mergeReceipt(record?: ComparisonMergeRecord): any {
      if (!record) return null
      return h('div', { className: cls('merge-receipt'), role: 'status' },
        h('span', null, record.status === 'applied' ? '已合入 ' : '合入 ', h('strong', null, record.target.branch ?? '目标分支')),
        h('code', { title: record.target.head }, record.target.head.slice(0, 8)),
        h('span', { 'data-status': record.targetChanged ? 'pending' : record.verification?.status ?? 'pending' }, mergeRecordStatus(record)),
        record.targetSessionId && button('打开目标会话', () => openMergeSession(record.targetSessionId!), { disabled: working }),
        record.status !== 'applied' && button('核对合入状态', () => readMergePreview(record.target.branch), { disabled: working }))
    }

    function gitMergeDialog(): any {
      const review = mergeReview
      if (!review) return null
      const preview = review.preview
      const merged = preview?.status === 'already-merged'
      const title = merged ? '已合入项目分支' : '预览合入项目分支'
      const close = () => { if (!busy.current) setMergeReview(null) }
      const branch = (value: MergePreview['target']) => value.branch ?? (value.head ? value.head.slice(0, 10) : '未选择分支')
      const availableTarget = preview?.targets.some(target => target.branch === review.targetBranch) ? review.targetBranch : undefined
      const allowBranchChoice = !merged && preview && (preview.targets.length > 1 || (!availableTarget && preview.targets.length > 0))
      const targetSessionId = preview && mergeTargetSession(preview)
      const sourceIssue = preview && ['source-dirty', 'source-busy', 'source-unavailable'].includes(preview.status)
      const directory = preview && (sourceIssue ? preview.source.cwd : preview.target.cwd)
      const blocked = preview && !merged && !preview.canApply
      const handoffSession = blocked && (preview.blockingSessionId || (sourceIssue ? adoptedSessionId : targetSessionId))
      const handoffLabel = preview?.status === 'target-busy' ? '打开占用目标目录的会话'
        : preview?.status === 'source-busy' ? '打开正在运行的窗口' : sourceIssue ? '返回所选窗口' : '打开目标会话'
      const canReview = preview?.uncommitted && handoffSession && canReviewWorkspaceChanges?.()
      const canDraftCommit = preview?.status === 'source-dirty' && appendNativeDraft && preview.uncommitted?.files.length &&
        !preview.uncommitted.truncated && openRoutes.some(route => route.sessionId === adoptedSessionId && route.cwd === preview.source.cwd)
      const canDraft = targetSessionId && appendNativeDraft && ((!standalone && sourceSessionId === targetSessionId && mainline?.phase !== 'unavailable') ||
        openRoutes.some(route => route.sessionId === targetSessionId && route.cwd))
      const showDirectory = (merged && !targetSessionId) || (blocked && (!handoffSession || (sourceIssue && !canReview))) || Boolean(review.error)
      const evidenceLabel = { passed: '已记录通过', failed: '已记录失败', unverified: '当前提交未核实' }
      return h(SelectionDialog, { title, onClose: close, wide: true }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, title)),
        h('div', { className: cls('dialog-body') },
        preview && h('dl', { className: cls('git-merge-refs') },
          h('dt', null, '采用的分支'), h('dd', null, h('code', { title: preview.source.cwd }, branch(preview.source))),
          h('dt', null, '合入到'), h('dd', null, allowBranchChoice ?
            select('合入到分支', availableTarget ?? '', readMergePreview,
              [...(!availableTarget ? [option('', '选择项目分支', true)] : []), ...preview.targets.map(target => option(target.branch, target.branch))], working)
            : h('code', { title: preview.target.cwd }, branch(preview.target)))),
        preview?.reason && h('p', { role: 'status', className: blocked ? cls('merge-blocker') : cls('muted') }, preview.reason,
          canReview && h('span', { className: cls('muted') }, '在「本地变更」中选择「未提交」可查看差异。')),
        (merged || blocked) && directory && h('code', { className: cls('dialog-path'), tabIndex: 0,
          'aria-label': sourceIssue ? '所选窗口目录' : '目标分支目录' }, directory),
        preview && (preview.commits.length > 0 || preview.files.length > 0) && h('div', { className: cls('git-merge-preview') },
          preview.commits.length > 0 && h('details', { open: !blocked },
            h('summary', null, `${preview.commits.length} 个提交`),
            h('ul', { className: cls('selection-list'), 'aria-label': '将合入的提交' },
              ...preview.commits.map(commit => h('li', { key: commit.id, className: cls('merge-commit') },
                h('code', null, commit.id.slice(0, 8)), h('span', null, commit.subject))))),
          preview.files.length > 0 && h('details', null, h('summary', null, `${preview.files.length} 个改动文件${preview.truncated ? '（部分）' : ''}`),
            h('ul', { className: cls('selection-list'), 'aria-label': '改动文件' }, ...preview.files.map(path => h('li', { key: path }, h('code', null, path)))))),
        preview?.uncommitted && h('details', { open: true, className: cls('git-merge-preview') },
          h('summary', null, `未提交文件${preview.uncommitted.truncated ? '（部分）' : ''}`),
          h('ul', { className: cls('selection-list'), 'aria-label': '未提交文件' },
            ...preview.uncommitted.files.map(path => h('li', { key: path }, h('code', null, path))))),
        preview && h('p', { className: cls('merge-evidence') }, '采用窗口测试 ', evidenceLabel[preview.testStatus ?? 'unverified']),
        merged && mergeReceipt(preview.merge),
        merged && preview.testCommand && h('p', { className: cls('merge-evidence') }, '验收命令 ', h('code', null, preview.testCommand)),
        review.error && h('p', { role: 'alert', className: mp('alert') }, review.error),
        review.notice && h('p', { role: 'status', className: cls('muted') }, review.notice),
        working && h('p', { role: 'status', className: cls('muted') }, '正在核对分支…')),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') },
            dialogButton(merged ? '完成' : '关闭', close, working),
            showDirectory && directory && openWorkspaceDirectory && (handoffSession || targetSessionId || !merged) &&
              dialogButton(sourceIssue ? '打开所选工作树' : '打开目标目录', () => openMergeDirectory(review, directory), working),
            !merged && (review.error || (preview && !preview.canApply)) && dialogButton('重新检查', () => readMergePreview(review.targetBranch), working)),
          merged && targetSessionId && dialogButton(canDraft && preview.testCommand ? '填入验收请求' : '打开目标会话', () => {
            if (openMergeSession(targetSessionId, canDraft ? preview.testCommand : undefined, preview.merge)) close()
            else setMergeReview({ ...review, error: '暂时无法打开目标会话，请从目标目录复测。' })
          }, working, true),
          merged && !targetSessionId && directory && openWorkspaceDirectory &&
            dialogButton('打开目标目录', () => openMergeDirectory(review, directory), working, true),
          handoffSession && !canReview && dialogButton(handoffLabel, () => {
            if (openMergeSession(handoffSession)) close()
            else setMergeReview({ ...review, error: '暂时无法打开会话。请打开对应目录处理。' })
          }, working, true),
          canReview && handoffSession &&
            dialogButton(sourceIssue ? '审阅所选窗口改动' : '审阅目标分支改动', () => {
              if (reviewWorkspaceChanges?.(handoffSession)) close()
              else setMergeReview({ ...review, error: '暂时无法打开本地变更，请返回对应会话或打开目录处理。' })
            }, working, !canDraftCommit),
          canDraftCommit && dialogButton('填入提交请求', () => draftMergeCommit(review), working, true),
          preview?.canApply && !merged && dialogButton('确认合入', () => applyMerge(review), working || Boolean(review.error), true))))
    }

    function keepMainline(): void {
      if (!mainline) return
      void mutate(async () => {
        const value = await call<{ run: ComparisonRun; sessionId: string }>('select', { runId, routeId: mainlineId })
        if (value.run.id !== runId || value.sessionId !== sourceSessionId) throw new Error('宿主确认的会话与主线不一致。')
        setRun(value.run)
        setApplication(null)
        setAdopting(null)
        setImplementing(false)
        setResultStatus('')
        setHistoryRevision((previous) => previous + 1)
        if (nativeMainlineRoute) setSelected([mainlineId])
        openMainline(true)
        setShowUnselected(false)
      })
    }

    function implement(route: ComparisonRoute): void {
      void mutate(async () => {
        const value = await call<{ run: ComparisonRun; text: string }>('implement', { runId, routeId: route.id })
        setRun(value.run)
        setImplementing(false)
      })
    }

    function dismiss(): void {
      void mutate(async () => {
        const dismissed = await call<ComparisonRun>('dismiss', { runId })
        if (dismissed.id !== runId || !dismissed.dismissedAt) throw new Error('宿主未确认弃用。')
        if (toolsMenu.current) toolsMenu.current.open = false
        setRun(dismissed)
        setAdopting(null)
        setApplication(null)
        setTab('results')
        setHistoryRevision((previous) => previous + 1)
      })
    }

    function retryRoute(route: ComparisonRoute): any {
      const fromBaseline = route.dispatches.length > 1 && (route.phase === 'failed' || route.phase === 'interrupted')
      return button(fromBaseline ? '从共同起点重做' : '重试此路线', () => {
        void mutate(async () => setRun(await call('retry', { runId, routeId: route.id, ...(fromBaseline ? { fromBaseline } : {}) })))
      }, {
        disabled: working,
        'aria-label': (fromBaseline ? '从共同起点重做 ' : '重试 ') + route.title,
        title: fromBaseline ? '用初始问题创建新尝试' : undefined,
      })
    }

    function previewApplication(target: ResultTarget): void {
      const destination = applicationDestination
      if (!destination || currentRun?.id !== target.runId || currentRun.dismissedAt) return
      applicationTrigger.current = G.document?.activeElement
      void mutate(async () => {
        setApplication(null)
        setResultStatus('')
        const preview = await call<ApplicationPreview>('application.preview', { ...target, toMainline: true })
        if (preview.targetSessionId && preview.targetSessionId !== destination.sessionId) {
          throw new Error('目标会话已变化，请重新预览。')
        }
        setApplication({ target, targetSessionId: destination.sessionId, preview })
      })
    }

    function applyApplication(review: ApplicationReview): void {
      const { target, preview } = review
      const destination = applicationDestination
      if (review !== application || !preview.canApply || !preview.fingerprint || currentRun?.id !== target.runId
        || currentRun.dismissedAt || !destination || destination.sessionId !== review.targetSessionId) return
      void mutate(async () => {
        // A fresh preview is required after any attempted write, including a lost response.
        setApplication(null)
        let value: { applied: boolean; reason?: string; sessionId?: string; run?: ComparisonRun; warning?: string }
        try {
          value = await call('application.apply', { ...target, fingerprint: preview.fingerprint, toMainline: true })
        } catch (failure) {
          if (failure instanceof ComparisonRequestError && ['network', 'bad-reply', 'internal'].includes(failure.code)) {
            setResultStatus('请重新预览目标目录，核对应用状态。')
          }
          throw failure
        }
        if (!value.applied) {
          if (value.run?.id === runId) setRun(value.run)
          setApplication({ ...review, preview: { ...preview, canApply: false,
            reason: value.reason || '应用未完成，请重新预览。' } })
          return
        }
        if (value.sessionId !== destination.sessionId || (value.run && value.run.id !== runId)) {
          setResultStatus(`文件已应用，请核对${applicationLabel}工作区后重新测试。`)
          return
        }
        if (value.run) setRun(value.run)
        setAdopting(null)
        setImplementing(false)
        setHistoryRevision((previous) => previous + 1)
        setResultStatus(value.warning ?? `改动已带回${applicationLabel}。请在这里重新测试。`)
        openApplicationDestination(destination)
        if (value.run?.selection?.routeId === (destination.route?.id ?? mainlineId)) {
          setShowUnselected(false)
          if (destination.route || nativeMainlineRoute) setSelected([destination.route?.id ?? mainlineId])
        }
      })
    }

    function openApplicationDestination(destination: ApplicationDestination): void {
      if (destination.route) openRoute(destination.route, true)
      else openMainline(true)
    }

    function bringAdvice(route: ComparisonRoute, result: ComparisonResult): void {
      const destination = applicationDestination
      if (!appendNativeDraft || !currentRun || currentRun.dismissedAt || !destination) return
      const reply = result.replies.join('\n\n').trim()
      if (!reply) return
      const context = standalone ? '当前任务' : '主线任务'
      applicationDraft.current = { runId, sessionId: destination.sessionId,
        text: `请结合${context}核对「${route.title}」的建议。\n\n${reply.slice(0, 16_000)}${reply.length > 16_000 ? '\n\n（后续内容见结果卡原始回复）' : ''}` }
      setResultStatus('')
      openApplicationDestination(destination)
    }

    function onApplicationDraftReady(sessionId: string): (() => void) | undefined {
      const draft = applicationDraft.current
      if (!draft || draft.runId !== runId || draft.sessionId !== sessionId) return
      return () => {
        if (draft !== applicationDraft.current) return
        applicationDraft.current = null
        let appended = false
        try { appended = appendNativeDraft?.(sessionId, draft.text) === true } catch { /* Native binding may no longer be active. */ }
        const destination = draft.destination ?? applicationLabel
        const draftLabel = destination === mainlineLabel ? `${destination}草稿` : `「${destination}」的草稿`
        setResultStatus(draft.verification
          ? appended ? `已在${draftLabel}填入验收请求。` : `暂时无法填入草稿，请在${destination}输入验收请求。`
          : draft.commit ? appended ? `已在${draftLabel}填入提交请求。` : `暂时无法填入草稿，请在${destination}审阅并提交改动。`
          : appended ? `建议已加入${draftLabel}，确认后发送。` : `暂时无法加入${draftLabel}，请打开原始回复查看建议。`)
      }
    }

    function applicationStatus(sessionId?: string): any {
      const intent = currentRun?.applicationIntent
      const applied = currentRun?.appliedResult
      const recordedTarget = (intent ?? applied)?.targetSessionId ?? (standalone ? firstWindow?.sessionId : sourceSessionId)
      if (sessionId && recordedTarget !== sessionId) return null
      if (intent) return h('div', { className: cls('mainline-notice'), role: 'status' },
        '上次应用的写入结果待核对。', button(standalone ? '核对目标文件' : '核对主线文件', () => {
          void mutate(async () => {
            const updated = await call<ComparisonRun>('application.recheck', { runId })
            setRun(updated)
            if (!updated.applicationIntent) setApplication(null)
          })
        }, { disabled: working }))
      if (!applied) return null
      const destination = applicationDestination?.sessionId === sessionId ? applicationDestination : undefined
      const verification = applied.verification
      const adoptedWindow = currentRun?.routes.find(route => route.id === applied.routeId)
      const status = verification?.status === 'passed' ? '验证通过'
        : verification?.status === 'failed' ? '验证失败' : '待验证'
      return h('div', { className: cls('mainline-notice'), role: 'status' },
        h('strong', null, `已带回${applicationLabel} · `, status),
        adoptedWindow && h('span', null, '采用 ', adoptedWindow.title),
        verification?.command && h('code', null, verification.command),
        verification?.note && h('span', null, verification.note),
        sessionId && destination && verification?.command && verification.status !== 'passed' && appendNativeDraft &&
        button('填入验收请求', () => {
          const result = adoptedWindow && frozenVersions(adoptedWindow)
            .find(version => version.result.id === applied.resultId)?.result
          const reply = result?.replies.join('\n\n').trim()
          const context = [
            adoptedWindow && (standalone ? `已将「${adoptedWindow.title}」的结果带回${applicationLabel}。`
              : `当前主线已采用「${adoptedWindow.title}」的结果。`),
            result?.files?.length && `已带回的文件：${result.files.slice(0, 8).join('、')}${result.files.length > 8 ? '等' : ''}。`,
            reply && `以下为已采用窗口的原始回复摘录，供核对本次改动：\n${reply.slice(0, 1600)}${reply.length > 1600 ? '…' : ''}`,
          ].filter(Boolean).join('\n\n')
          applicationDraft.current = {runId, sessionId, verification: true,
            text: `${context ? context + '\n\n' : ''}请在当前工作目录用原生终端工具原样运行下一行的验收命令。命令只包含这一行，直接报告该次执行的退出结果，并保持文件不变。\n${verification.command}`}
          setResultStatus('')
          openApplicationDestination(destination)
        }, { disabled: working }))
    }

    async function readCleanup(): Promise<void> {
      setCleanup(await call<ComparisonCleanupPreview>('cleanup.preview', { runId }))
    }

    function previewCleanup(): void {
      void mutate(async () => {
        setCleanup(null)
        setPurging(null)
        setResultStatus('')
        await readCleanup()
      })
    }

    function recycleRoutes(preview: ComparisonCleanupPreview): void {
      if (preview !== cleanup || !preview.fingerprint || !preview.items.some((item) => item.canRemove)) return
      finishCleanup('cleanup.apply', { runId, fingerprint: preview.fingerprint }, '目录已移入回收区，可以恢复或永久删除。')
    }

    function changeRecycledRoute(item: ComparisonCleanupItem, purge = false): void {
      if (!cleanup?.items.includes(item) || !item.fingerprint || item.purgedAt
        || (purge ? !item.canPurge || item !== purging : !item.canRestore)) return
      finishCleanup(purge ? 'cleanup.purge' : 'cleanup.restore', { runId, routeId: item.routeId, fingerprint: item.fingerprint },
        purge ? '目录已永久删除。' : '目录已恢复。')
    }

    function finishCleanup(operation: string, payload: object, status: string): void {
      void mutate(async () => {
        setCleanup(null)
        setPurging(null)
        setResultStatus('')
        try { setRun(await call(operation, payload)) }
        catch (failure) {
          setResultStatus('请重新预览，核对目录状态。')
          throw failure
        }
        setResultStatus(status)
        await readCleanup()
      })
    }

    function cleanupReview(): any {
      if (!cleanup || !currentRun) return null
      const removable = cleanup.items.filter((item) => item.canRemove)
      const bytes = removable.reduce((total, item) => total + item.bytes, 0)
      const close = () => { if (!busy.current) { setCleanup(null); setPurging(null) } }
      return h(SelectionDialog, { title: '清理工作树', onClose: close }, h('section', { className: cls('dialog-frame'), 'aria-label': '清理预览' },
        h('header', { className: cls('dialog-header') }, h('h2', { ref: cleanupHeading, tabIndex: -1 }, '清理工作树')),
        h('div', { className: cls('dialog-body') }, h('p', { className: cls('muted') }, '回收工作树后可恢复；永久删除会移除目录中的文件。聊天记录和原项目目录保留。'),
        cleanup.items.length ? h('ul', { className: cls('cleanup-list') }, ...cleanup.items.map((item) => {
          const routeTitle = currentRun.routes.find((route) => route.id === item.routeId)?.title ?? item.routeId
          return h('li', { key: item.routeId + ':' + item.sessionId },
            h('div', { className: cls('options') }, h('strong', null, routeTitle),
              (item.fingerprint || item.bytes > 0 || item.files > 0)
                && h('span', { className: cls('muted') }, `${item.files} 个文件 · ${directorySize(item.bytes)}`),
              item.dirty && h('span', { className: cls('muted') }, '含未提交改动'),
              h('span', null, item.purgedAt ? '已永久删除' : item.canRemove ? '可回收' : item.reason || '暂时无法回收')),
            item.path && h('code', null, item.path),
            (item.canRestore || item.canPurge) && h('div', { className: mp('actions') },
              item.canRestore && button('恢复目录', () => changeRecycledRoute(item), { disabled: working || !item.fingerprint,
                'aria-label': '恢复 ' + routeTitle + ' 的目录' }),
              item.canPurge && button(item.purgePending ? '继续永久删除' : '永久删除…', () => setPurging(item), { disabled: working || !item.fingerprint,
                'aria-label': '永久删除 ' + routeTitle + ' 的目录' })),
            purging === item && h('div', { className: cls('purge-confirm'), role: 'group', 'aria-label': '确认永久删除 ' + routeTitle },
              h('p', null, item.purgePending ? '将继续永久删除剩余文件。目录已不完整，无法恢复。' : '永久删除这棵工作树及未合入的文件，无法恢复。聊天记录和已合入主线的成果保留。'),
              item.quarantinePath && h('code', null, item.quarantinePath),
              h('div', { className: mp('actions') },
                button('确认永久删除', () => changeRecycledRoute(item, true), { disabled: working }),
                button('取消', () => setPurging(null), { disabled: working }))))
        })) : h('p', { className: cls('muted') }, '此工作台没有可清理的工作树。')),
        h('footer', { className: cls('dialog-footer') },
          removable.length > 0 && button(`确认回收 ${removable.length} 个目录 · ${directorySize(bytes)}`,
            () => recycleRoutes(cleanup), { className: mp('button') + ' ' + mp('button--primary'),
              disabled: working || !cleanup.fingerprint }),
          button('关闭清理预览', close, { disabled: working })),
      ))
    }

    function restoreResult(target: ResultTarget, createWorktree = false): void {
      void mutate(async () => {
        const restored = await call<ComparisonRun>('restore', createWorktree ? { ...target, createWorktree: true } : target)
        if (!restored.id || restored.id === target.runId || !restored.sourceSessionId || !restored.routes.length) {
          throw new Error('宿主未返回新的历史路线。')
        }
        if (standalone ? restored.entry === 'standalone' : restored.sourceSessionId === sourceSessionId) {
          switchRun(restored.id, true)
          setRun(restored)
        } else onOpen(restored.sourceSessionId, restored.id, true)
      })
    }

    function canContinueInWorktree(run: ComparisonRun, cwd: string | undefined, result: ComparisonResult | undefined): boolean {
      return !run.nativeWorkbench && standalone && run.mode === 'plan' && !run.dismissedAt && cwd === run.sourceCwd &&
        result?.status === 'completed' && result.endSeq !== undefined && !result.snapshotId
    }

    function unselect(): void {
      if (!adopted && !mainlineSelected) return
      void mutate(async () => {
        const value = await call<{ run: ComparisonRun; sessionId: string }>('unselect', { runId })
        if (value.run.id !== runId) throw new Error('宿主返回了不同的对比批次。')
        setRun(value.run)
        setApplication(null)
        setAdopting(null)
        setImplementing(false)
        if (adopted) setSelected([adopted.id])
        setResultStatus(currentRun?.appliedResult && (mainlineSelected || adopted?.id === firstWindow?.id)
          ? `已恢复上次继续位置。${applicationLabel}中的文件改动仍保留。`
          : mainlineSelected ? '已撤销本次保留。' : '已撤销本次采用。')
        setHistoryRevision((previous) => previous + 1)
      })
    }

    const choosingProject = standalone && !runId
    const paneCount = currentRun ? visibleRoutes.length + Number(showMainline) : standalone ? 1 : 2
    const expandedPaneCount = hideUnselected ? paneCount + otherWindowCount : paneCount
    const multiplePreset = nativeWorkbench && currentRun ? layoutForPaneCount(undefined, expandedPaneCount) : layoutForPaneCount(layoutChoice ??
      (defaultLayout !== 'auto' && defaultLayout !== 'single'
        ? { preset: defaultLayout, paneCount: expandedPaneCount } : undefined), expandedPaneCount)
    const resultPreset = layoutForPaneCount(undefined, (currentRun?.routes.length ?? 0) + Number(hasMainline))
    const layoutPreset = currentRun && (layout === 'single' || singleConversation) ? PRESETS[0]
      : multiplePreset
    const maxColumns = layoutPreset.id === 'triple' || layoutPreset.id === 'hexa' ? 3 : 2
    const gridGeometry = nativeWorkbench && paneCount > 0 && paneCount <= maxColumns && layoutPreset.id !== 'single'
      ? layoutForPaneCount(undefined, paneCount) : layoutPreset
    const maximizeLabel = maximized ? '还原工作台' : '最大化工作台'
    const sourceLabel = sourceTitle || sourceSessionId.slice(-8)
    const continuationRun = history.find((entry) => entry.id === continuationRunId)
    const sourcePhase = mainline ? mainlineStatus[mainline.phase] : sourceBusy ? mainlineStatus.running : undefined
    const mainlineResults = mainline?.results?.length ? mainline.results : mainline?.result ? [mainline.result] : []
    const mainlineResult = mainlineResults.find((result) => result.id === versions[mainlineId]) ?? mainline?.result ?? mainlineResults[0]
    const waitsForFirstTurn = prepare?.source.latestCompletedSeq === null
    const isolatedWorktree = Boolean(currentRun?.snapshotId || currentRun?.baseCommit)
    const canPreviewCleanup = currentRun && (nativeWorkbench
      ? Boolean((nativeMainlineRoute || firstWindow) && (currentRun.selection || currentRun.appliedResult || currentRun.dismissedAt) &&
        currentRun.routes.some(route => nativeCleanupCandidate(currentRun, route)))
      : isolatedWorktree && currentRun.routes.some(route => (route.cwd && route.cwd !== currentRun.sourceCwd) || route.cleanedAt))
    const batchNotice = currentRun && (['waiting_source', 'preparing', 'needs_attention'].includes(currentRun.phase)
      || currentRun.error || currentRun.contextPartial || attachmentProgress
      || currentRun.routes.some((route) => route.phase === 'needs-attachments'))

    function standaloneEmpty(): any {
      if (runId) return h('div', { className: mp('empty'), role: 'status' }, pollError ? '对比暂不可用' : '读取对比…')
      if (supportsGroups && prepare?.nativeWorkbench && !prepare.workspaceRequired && !skipResume.current) {
        if (groups?.status === 'error') return h('div', { className: mp('empty') },
          h('span', { role: 'alert' }, groups.message), button('重试读取工作台', reloadGroups))
        if (!groups) return h('div', { className: mp('empty'), role: 'status' }, '读取工作台…')
      }
      return h('div', { className: mp('empty') },
        checkingWorkspace || working || (!error && !prepare) ? h('span', { role: 'status' }, '准备窗口…')
          : prepare?.workspaceRequired || !prepare?.source.cwd
            ? h('span', null, '请在顶部选择项目')
            : !gitSetup && (error ? button('重试打开窗口', () => prepareWorkspace(prepare.source.cwd))
              : prepare.nativeWorkbench && button('打开多窗口', () => {
                const preferences = comparisonPreferences(prepare.settings)
                const layout = preferences.startupBehavior === 'resume'
                  ? lastLayout(prepare.source.cwd) ?? startupLayout(preferences.defaultLayout) : startupLayout(preferences.defaultLayout)
                void startStandalone({ cwd: prepare.source.cwd, layout, nativeWorkbench: true }, true)
              })),
      )
    }

    function setupPane(): any {
      return h('article', { key: 'setup', className: mp('pane'), 'aria-label': '新增窗口配置' },
        h('header', { className: mp('pane-header') },
          h('h2', { className: mp('pane-title') }, '新增窗口')),
        h('div', { className: cls('preflight') }, setupContent()),
      )
    }

    function setupWorktree(slot: ComparisonSlot, index: number, title: string): any {
      return h(ComparisonWorktreeControl, {
        id: 'draft-' + intent.key + '-' + index, title, pending: true,
        cwd: prepare?.source.cwd, branch: slot.workspace?.mode === 'existing' ? undefined : prepare?.source.branch,
        kind: prepare?.code ? 'isolated' : 'shared', projectDirectory: prepare?.source.cwd,
        options: { git: Boolean(prepare?.code), worktrees: prepare?.worktrees ?? [] },
        selection: slot.workspace, currentAllowed: mode === 'plan', busy: working || checkingWorkspace,
        onChoose: (workspace: ComparisonWorkspaceChoice) => changeSlot(index, { workspace }),
        onSettings: () => openSettings('worktree'),
      })
    }

    function workspaceField(): any {
      const matchesPrepared = workspaceDraft.trim() === prepare?.source.cwd
      const needsConfirmation = matchesPrepared && prepare?.workspaceRequired && Boolean(prepare.source.cwd)
      return h('div', { className: cls('workspace') },
        h('label', null, '工作目录 ', input('工作目录', workspaceDraft, setWorkspaceDraft,
          { disabled: working || checkingWorkspace, autoComplete: 'off', spellCheck: false })),
        directoryPicker?.() && button('选择目录', () => chooseDirectory((path) => {
          setWorkspaceDraft(path)
          checkWorkspace(path)
        }), { disabled: working || checkingWorkspace }),
        button(checkingWorkspace ? '检查中…' : needsConfirmation ? '使用此目录' : '检查目录', () => checkWorkspace(),
          { disabled: working || checkingWorkspace || !workspaceDraft.trim() || (matchesPrepared && !needsConfirmation) }),
        (workspace || workspaceDraft !== prepare?.source.cwd) && button('重置目录', resetWorkspace,
          { disabled: working || checkingWorkspace }))
    }

    function projectControl(): any {
      const sourcePath = currentRun?.sourceCwd ?? (runId ? history.find(entry => entry.id === runId)?.sourceCwd : prepare?.source.cwd)
      const snapshot = currentRun?.snapshot as {projectRoot?: string; repoRoot?: string} | undefined
      const root = snapshot?.projectRoot ?? snapshot?.repoRoot ?? (!runId ? prepare?.code?.repoRoot : undefined) ?? sourcePath
      const project = projects.filter(item => [sourcePath, root].some(path =>
        path === item.path || path?.startsWith(item.path.replace(/[/\\]$/, '') + '/')))
        .sort((left, right) => right.path.length - left.path.length)[0]
      const path = project?.path ?? root
      const name = project?.name ?? path?.split(/[/\\]/).filter(Boolean).at(-1) ?? path
      const id = 'dsh-comparison-project-' + intent.key
      const anchor = '--' + id
      function selectProject(directory: string): void {
        if (!directory.trim()) return
        setProjectOpen(false)
        projectTrigger.current?.focus({ preventScroll: true })
        if (choosingProject) {
          setWorkspaceDraft(directory)
          checkWorkspace(directory)
        } else onStandalone?.(directory.trim())
      }
      return h('div', { className: cls('project') },
        button('项目', () => setProjectOpen(previous => !previous), {
          ref: projectTrigger, className: mp('button') + ' ' + cls('project-trigger'), title: path,
          'aria-label': '项目', 'aria-description': path, 'aria-haspopup': 'dialog', 'aria-expanded': projectOpen,
          'aria-controls': projectOpen ? id : undefined, style: { anchorName: anchor }, disabled: working,
        }, h('span', { className: cls('project-label') },
          toolIcon('M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z'),
          h('span', null, name || '选择项目'), toolIcon('m7 10 5 5 5-5'))),
        projectOpen && h('div', { id, ref: projectPopup, popover: 'auto', role: 'dialog', 'aria-label': '选择项目',
          className: 'dsh-pane-worktree__menu ' + cls('project-popover'), style: { positionAnchor: anchor } },
          !choosingProject && path && h('code', { className: cls('project-path') }, path),
          projects.length > 0 && h('div', { className: cls('project-list') }, ...projects.map(item => button(item.name,
            () => selectProject(item.path), { key: item.path, title: item.path,
              'aria-current': item.path === path ? 'true' : undefined,
              disabled: working || checkingWorkspace || (!choosingProject && !onStandalone) ||
                (item.path === sourcePath && (!choosingProject || !prepare?.workspaceRequired)) },
            [h('span', { key: 'name' }, item.name), projects.some(other => other.path !== item.path && other.name === item.name)
              && h('small', { key: 'path', className: cls('muted') }, item.path)]))),
          choosingProject ? workspaceField() : onStandalone && h('div', { className: cls('workspace') },
            directoryPicker?.() && button('选择目录', () => chooseDirectory(selectProject), { disabled: working }),
            h('label', null, '其他项目目录', input('其他项目目录', workspaceDraft, setWorkspaceDraft,
              { placeholder: '输入目录路径', autoComplete: 'off', spellCheck: false, disabled: working })),
            button('打开项目', () => selectProject(workspaceDraft), { disabled: working || !workspaceDraft.trim() }))),
      )
    }

    function slotFields(slot: ComparisonSlot, index: number, change: (change: Partial<ComparisonSlot>) => void,
      withWorktree = false, showLabels = false): any {
      const number = index + 1
      const selectedModel = modelKey(slot.model)
      const modelAvailable = availableModels.some((model) => modelKey(model) === selectedModel)
      const field = (label: string, control: any, wide = false) => showLabels
        ? h('label', { className: wide ? cls('settings-wide') : undefined }, label, control) : control
      return h('fieldset', { className: cls('slot') + (withWorktree ? ' ' + cls('slot--worktree') : ''), key: number, disabled: working,
        'aria-label': showLabels ? undefined : (standalone ? '窗口 ' : '新增窗口 ') + number },
        showLabels && h('legend', null, `外援 ${number}`),
        field('名称', input(`窗口 ${number} 名称`, slot.title, (title) => change({ title }), { required: true })),
        field('模型', select(`窗口 ${number} 模型`, modelAvailable ? selectedModel : '', (value) => {
          const model = availableModels.find((entry) => modelKey(entry) === value)
          if (model) change({ model })
        }, [option('', slot.model.model ? modelLabel(slot.model) + ' · 不可用' : '选择模型', true),
          ...availableModels.map((model) => option(modelKey(model), model.name ? `${model.name} · ${modelLabel(model)}` : modelLabel(model)))], working)),
        field('分工（可选）', input(`窗口 ${number} 分工`, slot.instruction, (instruction) => change({ instruction }),
          { placeholder: showLabels ? undefined : '分工（可选）' }), true),
        withWorktree && setupWorktree(slot, index, slot.title.trim() || `窗口 ${number}`),
        !modelAvailable && slot.model.model && h('small', { className: cls('slot-note') }, '启动前请选择可用模型。'))
    }

    const startFromOptions = [option('after-team', '等团队完成并汇总'), option('latest-completed', '最近完整回合')]
    const slotCountOptions = [option('1', '1 个'), option('2', '2 个'), option('3', '3 个')]

    function settingsPanel(draft: ComparisonSettings): any {
      const preferences = comparisonPreferences(draft, nativeWorkbench)
      const worktree = preferences.worktree
      const edited = draft.presets.find((preset) => preset.id === editedPresetId)
      const taskPreset = draft.presets.find(preset => preset.id === preferences.taskPresetId)
      const presetOptions = draft.presets.map((preset) => option(preset.id, preset.name || '未命名预设'))
      const settingsTabs: [SettingsPage, string][] = nativeWorkbench
        ? [['workbench', '常用'], ['task', '任务内请外援'], ['advanced', '高级']]
        : [['workbench', '工作台'], ['task', '任务内唤起'], ['advanced', '高级']]
      if (onWeb) settingsTabs.push(['web', '网页对话'])
      function button(label: string, onClick: () => void, props: Record<string, unknown> = {}, content: any = label): any {
        const primary = String(props.className ?? '').includes(mp('button--primary'))
        return Button ? h(Button, { type: 'button', size: 'sm', variant: primary ? 'primary' : 'ghost', onClick,
          ...props, className: cls('settings-button') }, content)
          : h('button', { type: 'button', onClick, className: mp('button'), ...props }, content)
      }
      function worktreeChange(value: Partial<typeof worktree>): void {
        setSettingsDraft((previous) => previous && { ...previous, worktree: { ...comparisonPreferences(previous).worktree, ...value } })
        setSettingsError('')
      }
      function directoryField(label: string, path: string, update: (path: string) => void, reset: string): any {
        return h('div', { className: cls('settings-directory') },
          h('label', null, label, input(label, path, (value) => { setDirectoryCheck(null); update(value) },
            { disabled: working, autoComplete: 'off', spellCheck: false })),
          h('div', { className: mp('actions') },
            directoryPicker?.() && button('选择目录', () => chooseDirectory((value) => {
              update(value)
              checkSettingsDirectory(label, value, update)
            }, true), { disabled: working, 'aria-label': '选择' + label }),
            button('检查目录', () => checkSettingsDirectory(label, path, update),
              { disabled: working || !path.trim(), 'aria-label': '检查' + label }),
            button('重置', () => { update(reset); setDirectoryCheck(null) },
              { disabled: working || path === reset, 'aria-label': '重置' + label }),
            directoryCheck?.label === label && directoryCheck.path === path && h('span', { role: 'status' }, '目录可用')))
      }
      function checkbox(label: string, checked: boolean, change: (checked: boolean) => void): any {
        return h('label', { className: cls('check') }, h('input', { type: 'checkbox', checked, disabled: working,
          onChange: (event: any) => change(event.currentTarget.checked) }), label)
      }
      function section(title: string, ...fields: any[]): any {
        return h('section', { className: cls('settings-section'), 'aria-label': title },
          h('h3', { className: cls('settings-section-title') }, title),
          h('div', { className: cls('settings-group') }, ...fields))
      }

      function workbenchSettings(): any {
        const modelCount = PRESETS.find(preset => preset.id === settingsLayout)!.count
        return [
          section('打开工作台',
            h('label', null, nativeWorkbench ? '布局来源' : '打开工作台时',
              select(nativeWorkbench ? '布局来源' : '打开工作台时', preferences.startupBehavior,
                value => patchSettings({ startupBehavior: value as ComparisonSettings['startupBehavior'] }),
                nativeWorkbench ? [option('preset', '使用启动布局'), option('resume', '使用上次布局')]
                  : [option('preset', '新建工作台'), option('resume', '恢复当前项目的最近工作台')], working)),
            h('label', null, '启动布局', select('启动布局', startupLayout(preferences.defaultLayout),
              value => patchSettings({ defaultLayout: value as LayoutPresetId }),
              MULTI_WINDOW_PRESETS.map(preset => option(preset.id, preset.label)), working))),
          section('各布局的默认模型',
            h('div', { className: cls('settings-model-controls') + ' ' + cls('settings-wide') },
              h('div', { role: 'group', 'aria-label': '配置布局', className: mp('layout') }, ...MULTI_WINDOW_PRESETS.map(preset =>
                iconButton(preset.label + '模型', () => setSettingsLayout(preset.id), layoutIcon(h, preset.id), {
                  key: preset.id, 'aria-pressed': settingsLayout === preset.id, disabled: working,
                }))),
              h('small', { className: cls('settings-note') }, '在聊天框选过的模型会按布局记住。')),
            ...Array.from({ length: modelCount }, (_, index) => {
              const model = preferences.layoutModels[settingsLayout]?.[index]
              const label = `窗口 ${index + 1} 默认模型`
              const key = model ? modelKey(model) : ''
              const unavailable = model && !availableModels.some(entry => modelKey(entry) === key)
              return h('label', { key: index }, `窗口 ${index + 1}`, select(label, key, value =>
                changeLayoutModel(settingsLayout, index, availableModels.find(entry => modelKey(entry) === value) ?? null),
                [option('', '留空'), ...(unavailable ? [option(key, modelLabel(model) + ' · 不可用', true)] : []),
                  ...availableModels.map(entry => option(modelKey(entry), entry.name || modelLabel(entry)))], working))
            })),
        ]
      }

      function taskSettings(): any {
        const showEditor = !nativeWorkbench || (settingsPage === 'advanced' && editingTaskPreset)
        return [
          settingsPage !== 'advanced' && section('发起方式',
            h('label', null, 'Agent 发起', select('Agent 发起', draft.automatic,
              value => patchSettings({ automatic: value as ComparisonSettings['automatic'] }),
              [option('manual', '仅手动'), option('explicit', '按明确要求'), option('proactive', '允许主动发起')], working)),
            !nativeWorkbench && h('label', null, '任务默认起点', select('任务默认起点', preferences.defaultStartFrom,
              value => patchSettings({ defaultStartFrom: value as ComparisonSettings['defaultStartFrom'] }), startFromOptions, working)),
            nativeWorkbench && h('p', { className: cls('settings-note') + ' ' + cls('settings-wide') },
              '主线排第一并保留原目录。外援在主线汇总本轮后开始。')),
          settingsPage !== 'advanced' && section('默认窗口组合',
            h('label', null, '任务内默认预设', select('任务内默认预设', preferences.taskPresetId,
              taskPresetId => patchSettings({ taskPresetId, defaultPresetId: taskPresetId,
                ...(nativeWorkbench ? { taskWindowCount: undefined } : {}) }),
              [option('', nativeWorkbench ? '按窗口数打开' : '手动配置'), ...presetOptions], working)),
            nativeWorkbench && !taskPreset && h('label', null, '任务内窗口总数',
              select('任务内窗口总数', String(preferences.taskWindowCount),
                value => patchSettings({ taskWindowCount: Number(value) }),
                [2, 3, 4, 5, 6].map(count => option(String(count), `${count} 个，含主线`)), working)),
            nativeWorkbench && taskPreset && h('label', null, '运行方式', select('默认组合运行方式', taskPreset.mode,
              value => patchPreset(taskPreset.id, { mode: value as ComparisonMode }),
              Object.entries(modeLabel).map(([id, label]) => option(id, label)), working)),
            ...(nativeWorkbench && taskPreset ? taskPreset.slots.map((slot, index) => h('label', { key: index }, `外援 ${index + 1}`,
              select(`外援 ${index + 1} 默认模型`, modelKey(slot.model), value => {
                const model = availableModels.find(entry => modelKey(entry) === value)
                if (model) patchPreset(taskPreset.id, { slots: taskPreset.slots.map((entry, position) => position === index ? { ...entry, model } : entry) })
              }, [...(!availableModels.some(entry => modelKey(entry) === modelKey(slot.model))
                ? [option(modelKey(slot.model), modelLabel(slot.model) + ' · 不可用', true)] : []),
                ...availableModels.map(entry => option(modelKey(entry), entry.name || modelLabel(entry)))], working))) : []),
            nativeWorkbench && !showEditor && h('div', { className: cls('settings-wide') },
              button(draft.presets.length ? '管理预设' : '新建预设', () => {
                setEditingTaskPreset(true)
                setSettingsPage('advanced')
                if (!draft.presets.length) addPreset(draft)
                else setEditedPresetId(taskPreset?.id ?? draft.presets[0].id)
              }, { disabled: working }))),
          showEditor && section('预设编辑',
            h('div', { className: cls('settings-preset-toolbar') },
              edited && h('label', null, '编辑预设', select('编辑预设', edited.id, setEditedPresetId, presetOptions, working)),
              button('新增预设', () => addPreset(draft), { disabled: working }),
              edited && button('复制预设', () => addPreset(draft, edited), { disabled: working }),
              edited && button('删除预设', () => deletePreset(draft, edited),
                { disabled: working, title: '删除预设配置，保留已创建的会话' })),
            edited && h('div', { className: cls('settings-preset') },
              h('label', null, '预设名称', input('预设名称', edited.name, name => patchPreset(edited.id, { name }), { disabled: working })),
              h('label', null, '运行方式', select('预设运行方式', edited.mode,
                value => patchPreset(edited.id, { mode: value as ComparisonMode }),
                Object.entries(modeLabel).map(([id, label]) => option(id, label)), working)),
              h('label', null, nativeWorkbench ? '窗口总数' : '窗口数量', select('预设窗口数量', String(edited.slots.length),
                value => patchPreset(edited.id, { slots: Array.from({ length: Number(value) },
                  (_, index) => edited.slots[index] ?? blankSlot(index, prepare?.source.model)) }),
                nativeWorkbench ? [1, 2, 3, 4, 5].map(count => option(String(count), `${count + 1} 个，含主线`))
                  : slotCountOptions, working)),
              ...edited.slots.map((slot, index) => slotFields(slot, index, change => patchPreset(edited.id,
                { slots: edited.slots.map((entry, position) => index === position ? { ...entry, ...change } : entry) }), false, true)),
              h('label', null, '验收命令', input('预设验收命令', edited.testCommand ?? '',
                value => patchPreset(edited.id, { testCommand: value }), { disabled: working })))),
        ]
      }

      function worktreeSettings(): any {
        return [
          !nativeWorkbench && section('目录分配',
            h('label', { className: cls('settings-wide') }, '独立打开时', select('独立打开时', preferences.standaloneWorktree,
              value => patchSettings({ standaloneWorktree: value as ComparisonSettings['standaloneWorktree'] }),
              [option('current', '使用项目目录（只读）'), option('create', '新建独立工作树')], working))),
          section('存放位置',
            h('label', null, '工作树位置', select('工作树位置', worktree.location,
              value => worktreeChange({ location: value as typeof worktree.location }),
              [option('managed', '插件管理目录'), option('adjacent', '项目同级目录'), option('custom', '自定义目录')], working)),
            worktree.location === 'custom' && directoryField('工作树目录', worktree.directory ?? '',
              directory => worktreeChange({ directory }), settings?.worktree?.directory ?? '')),
          section('命名规则',
            h('label', null, '目录名称模板', input('目录名称模板', worktree.nameTemplate,
              nameTemplate => worktreeChange({ nameTemplate }), { disabled: working, spellCheck: false }),
              h('small', { className: cls('settings-note') }, '{project}、{window}、{date}。自动追加唯一后缀。')),
            h('label', null, '分支前缀', input('分支前缀', worktree.branchPrefix,
              branchPrefix => worktreeChange({ branchPrefix }), { disabled: working, spellCheck: false })),
            h('div', { className: cls('settings-wide') },
              button('恢复命名和位置', () => { patchSettings({ worktree: { ...defaultWorktreePreferences } }); setDirectoryCheck(null) },
                { disabled: working }))),
        ]
      }

      function collaborationSettings(): any {
        return [
          section('采用结果后',
            h('div', { className: cls('settings-checks') + ' ' + cls('settings-wide') },
              !nativeWorkbench && checkbox('采用后收起其他窗口', preferences.collapseUnselected, collapseUnselected => patchSettings({ collapseUnselected })),
              checkbox('采用后取消其他窗口的待发广播', draft.stopOthersOnSelect, stopOthersOnSelect => patchSettings({ stopOthersOnSelect }))),
            h('small', { className: cls('settings-note') + ' ' + cls('settings-wide') }, '已开始的轮次会继续运行。')),
          section('工作树回收',
            checkbox('完成后提醒回收未采用的工作树', preferences.remindWorktreeCleanup, remindWorktreeCleanup => patchSettings({ remindWorktreeCleanup })),
            h('small', { className: cls('settings-note') + ' ' + cls('settings-wide') },
              '未采用的工作树默认保留，回收前需确认。')),
        ]
      }

      const pages = {
        workbench: workbenchSettings,
        task: taskSettings,
        worktree: worktreeSettings,
        collaboration: collaborationSettings,
        advanced: () => [
          ...collaborationSettings(),
          h('details', { open: false, className: cls('settings-wide') },
            h('summary', null, '工作树位置与命名'), ...worktreeSettings()),
          h('details', { open: editingTaskPreset, className: cls('settings-wide'),
            onToggle: (event: any) => setEditingTaskPreset(event.currentTarget.open) },
            h('summary', null, '专用预设'), ...taskSettings()),
        ],
        web: () => section('常用网站', h('div', { className: cls('settings-wide') },
          h(WebChatSitesEditor, { value: settingsSites, onChange: (sites: WebChatSite[]) => {
            setSettingsSites(sites); setSettingsError(''); setDiscardSettings(false)
          } }))),
      }
      return h(SettingsOverlay, { onClose: closeSettings },
      h('section', { className: cls('settings'), 'aria-label': '对比设置' },
        h('header', { className: cls('settings-heading') }, h('h2', null, '请外援设置'),
          iconButton('关闭设置', closeSettings, toolIcon('m6 6 12 12M18 6 6 18'), { disabled: working })),
        h('div', { className: cls('settings-body') },
          h('nav', { className: cls('settings-navigation'), 'aria-label': '设置分类' },
            ...settingsTabs.map(([id, label]) => button(label, () => setSettingsPage(id), {
              key: id, 'aria-current': settingsPage === id ? 'page' : undefined,
            }))),
          h('div', { key: settingsPage, className: cls('settings-fields') }, pages[settingsPage]())),
        h('div', { className: cls('settings-actions') },
          settingsError && h('span', { className: mp('alert'), role: 'alert' }, settingsError),
          discardSettings && h('span', { role: 'alert' }, '有未保存的修改。'),
          discardSettings ? button('放弃修改', () => setSettingsDraft(null), { disabled: working })
            : button('取消', closeSettings, { disabled: working }),
          discardSettings && button('继续编辑', () => setDiscardSettings(false), { disabled: working }),
          button(working ? '保存中…' : '保存设置', () => saveSettings(draft),
            { disabled: working, className: mp('button') + ' ' + mp('button--primary') }))))
    }

    function setupContent(): any {
      if (runId) return h('div', { className: mp('empty'), role: 'status' }, pollError ? '对比暂不可用' : '读取对比…')
      function retryPrepare(): void { setError(''); setReload((value) => value + 1) }
      if (!prepare) return h('div', { className: mp('empty'), role: 'status' }, error
        ? button('重新读取来源', retryPrepare)
        : '读取来源…')
      return h('div', { className: cls('setup') },
        continuationRun && button(continuationRun.selectedRouteId === mainlineId ? '继续已保留主线' : '继续已采用路线',
          () => openHistory(continuationRun, true), { disabled: working }),
        showGuide && h('div', { className: cls('guide'), role: 'note', 'aria-label': '新手引导' },
          h('p', { className: cls('guide-title') }, '三步开始对比'),
          h('ol', { className: cls('guide-steps') },
            h('li', null, '写下要问的问题'),
            h('li', null, '几个窗口各自回答（默认模型已配好）'),
            h('li', null, '看完并排结果，选一路继续')),
          h('button', { type: 'button', className: cls('guide-dismiss'), onClick: dismissGuide, 'aria-label': '关闭引导' }, '知道了')),
        h('form', { className: cls('form'), onSubmit: (event: any) => { event.preventDefault(); void start() } },
          !waitsForFirstTurn && h('label', { className: cls('options') }, '对话起点 ',
            select('对话起点', startFrom, (value) => setStartFrom(value as NonNullable<ComparisonStart['startFrom']>),
              startFromOptions, working)),
          needsFirstSourceTurn && h('div', { className: cls('options') },
            h('p', { role: 'status', className: cls('muted') }, '请先在主线完成一轮对话。'),
            button('重新读取主线', retryPrepare, { disabled: working })),
          !needsFirstSourceTurn && (waitsForFirstTurn
            ? h('p', { role: 'status', className: cls('muted') }, '主线汇总后，新增路线才会开始。')
            : sourceBusy && h('p', { className: cls('muted') }, startFrom === 'after-team'
              ? '当前子任务结束且主线汇总后，新增路线才会开始。'
              : '此刻从上个完整回合分出路线。进行中的结果尚未进入该回合。')),
          h('div', { className: cls('question'),
            onDragOver: (event: any) => { if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) event.preventDefault() },
            onDrop: (event: any) => { event.preventDefault(); addFiles(event.dataTransfer.files) } },
            h('textarea', { className: mp('field'), value: question, 'aria-label': '对比问题', placeholder: '让新增路线处理什么？',
              disabled: working, rows: 4, onChange: (event: any) => setQuestion(event.currentTarget.value),
              onPaste: (event: any) => { if (event.clipboardData?.files?.length) addFiles(event.clipboardData.files) } }),
            h('input', { ref: chooser, type: 'file', hidden: true, multiple: true, 'aria-label': '对比附件文件',
              onChange: (event: any) => { addFiles(event.currentTarget.files); event.currentTarget.value = '' } }),
            h('div', { className: mp('actions') },
              button('添加文件或图片', () => chooser.current?.click(), { disabled: working || !fileUpload || files.length >= MAX_BROADCAST_FILES }),
              ...files.map((attachment) => button(attachmentMeta(attachment).name + ' ×',
                () => setFiles((previous) => previous.filter(({ id }) => id !== attachment.id)),
                { key: attachment.id, disabled: working, title: '移除附件', 'aria-label': '移除附件 ' + attachmentMeta(attachment).name }))),
          ),
          h('details', { className: cls('advanced'), open: !presetId },
            h('summary', null, '高级选项', presetId && ' · 已用预设'),
            h('div', { className: cls('options') },
            h('label', null, '运行方式 ', select('运行方式', mode, (value) => setMode(value as ComparisonMode),
              Object.entries(modeLabel).map(([id, label]) => option(id, label, !prepare.capabilities[id as ComparisonMode])), working)),
            h('label', null, '新增窗口 ', select('新增窗口', String(slots.length), changeSlotCount,
              slotCountOptions, working)),
            settings?.presets.length ? h('label', null, '预设 ', select('预设', presetId, (value) => {
              const preset = settings.presets.find((entry) => entry.id === value)
              if (preset) applyPreset(preset)
              else setPresetId('')
            }, [option('', '自定义'), ...settings.presets.map((preset) => option(preset.id, preset.name))], working)) : null,
          ),
          !prepare.capabilities[mode] && h('p', { role: 'status', className: cls('muted') },
            prepare.capabilities.reason || '当前权限配置无法运行此方式。'),
          !availableModels.length && h('p', { role: 'status', className: cls('muted') }, '未读取到已配置的模型。'),
          ...slots.map((slot, index) => slotFields(slot, index, (change) => changeSlot(index, change), true)),
          worktreeError && h('p', { role: 'status', className: cls('muted') }, worktreeError),
          (prepare.code || (prepare.codeError && mode === 'trial')) && h('details', { className: cls('code'), open: Boolean(prepare.code?.untracked.length || prepare.codeError) },
            h('summary', null, '代码起点', prepare.code && ' · ' + prepare.code.head.slice(0, 10)),
            prepare.codeError ? h('p', { role: 'status' }, prepare.codeError) : h('div', null,
              h('p', { className: cls('muted') }, '新增路线使用启动时的工作区快照，包含已跟踪文件的改动。'),
              ...((prepare.code?.untracked ?? []).map((path) => h('label', { className: cls('check'), key: path },
                h('input', { type: 'checkbox', disabled: working, checked: includeUntracked.includes(path),
                  onChange: (event: any) => {
                    const checked = event.currentTarget.checked
                    setIncludeUntracked((previous) => checked ? [...previous, path] : previous.filter((file) => file !== path))
                  } }), h('code', null, path))))),
          ),
          !prepare.code && prepare.source.cwd && mode === 'plan' && h('p', { className: cls('muted') }, '实时目录 · 只读'),
          input('共同验收命令', testCommand, setTestCommand, { placeholder: '共同验收命令（可选）', disabled: working }),
          ),
          h('div', { className: cls('options') },
            h('button', { className: mp('button') + ' ' + mp('button--primary'), type: 'submit', disabled: !allowStart },
              '开始对比'),
            !allowStart && !working && (() => {
              const reason = !question.trim() ? '先写下要问的问题'
                : needsFirstSourceTurn ? '请先在主线完成一轮对话'
                  : !prepare?.capabilities[mode] ? '当前权限不支持此运行方式'
                    : mode === 'trial' && !prepare?.code ? '并行试做需要 Git 项目'
                      : invalidWorktree ? invalidWorktree.title + ' 的工作树不可用'
                        : '检查模型和窗口设置'
              return h('span', { className: cls('muted'), role: 'status' }, reason)
            })(),
          ),
        ),
      )
    }

    function mainlinePane(): any {
      return h('article', { key: mainlineId, 'aria-label': mainlineLabel, tabIndex: -1,
        className: mp('pane'), hidden: Boolean(currentRun && layout === 'single' && activePaneId !== mainlineId),
        ...paneInteraction(mainlineId, () => setFocused(mainlineId)),
        ref: (element: any) => { if (element) panes.current.set(mainlineId, element); else panes.current.delete(mainlineId) } },
      h('header', { className: mp('pane-header') },
        h('h2', { className: mp('pane-title'), title: sourceTitle || mainline?.title || sourceLabel }, mainlineLabel),
        mainlineSelected && h('span', { className: cls('adopted') }, '已保留'),
        h(ComparisonWorktreeControl, { key: sourceSessionId, id: 'mainline-' + sourceSessionId, title: mainlineLabel,
          cwd: mainline?.cwd ?? prepare?.source.cwd ?? currentRun?.sourceCwd, kind: 'mainline',
          branch: mainline ? mainline.branch : prepare?.source.branch, gitStatus: gitFor(sourceSessionId),
          unconfirmed: mainline?.phase === 'unavailable', onSettings: () => openSettings('worktree') }),
        sourcePhase && h('span', { role: 'status', className: cls('pane-status'), 'data-phase': mainline?.phase }, sourcePhase),
        h(ChildTasks, { tasks: mainline?.children ?? prepare?.source.children ?? [], known: mainline?.childrenKnown ?? prepare?.source.childrenKnown })),
      tab === 'conversation' && (resultStatus || taskCleanupRetry) && h('p', { className: cls('mainline-notice'), role: 'status' }, resultStatus || '采用结果已带回主线，未选窗口尚未删完。',
        taskCleanupRetry?.target.runId === runId && dialogButton('重试删除', () => confirmTaskAdoption(taskCleanupRetry, true, true), working)),
      tab === 'conversation' && applicationStatus(sourceSessionId),
      h('div', { className: mp('conversation') },
        h(NativeConversation, { sessionId: sourceSessionId, SessionProvider, renderFactorySlot,
          fallback: button('打开原对话', onExit), onReady: onApplicationDraftReady(sourceSessionId) })),
      )
    }

    const batches = currentRun && tab === 'results' ? broadcastBatches(currentRun) : []
    const selectedBatch = broadcastId ? batches.find(batch => batch.id === broadcastId) : undefined
    const resultTitle = selectedBatch ? selectedBatch.question || '附件广播' : '结果对比'

    function closeApplicationReview(): void {
      setApplication(null)
      applicationTrigger.current?.focus?.({ preventScroll: true })
    }

    function applicationReview(): any {
      const review = application
      if (!review || review.target.runId !== currentRun?.id) return null
      const route = currentRun.routes.find(item => item.id === review.target.routeId)
      if (!route) return null
      const targetChanged = applicationDestination?.sessionId !== review.targetSessionId
      return h('section', { className: cls('application-review'), 'aria-label': '应用预览',
        onKeyDown: (event: any) => { if (event.key === 'Escape' && !working) { event.stopPropagation(); closeApplicationReview() } } },
              h('header', { className: cls('application-heading') },
                h('h3', { ref: applicationHeading, tabIndex: -1 }, standalone ? `带回${applicationLabel}的预览` : '带回主线预览'),
                iconButton('关闭预览', closeApplicationReview, toolIcon('M6 6l12 12M18 6L6 18'), { disabled: working })),
              h('div', { className: cls('application-meta') },
                h('span', null, route.title, ` → ${applicationLabel}`),
                review.preview.targetBranch && h('span', null, '分支 ', h('code', null, review.preview.targetBranch)),
                h('code', { title: standalone ? `${applicationLabel}的目录` : '主线目录' }, review.preview.targetCwd)),
              review.preview.files.length > 0 && h('ul', null,
                ...review.preview.files.map((path) => h('li', { key: path }, h('code', null, path)))),
              review.preview.patch && h('pre', { tabIndex: 0, 'aria-label': '将应用的文件差异' }, review.preview.patch),
              review.preview.truncated && h('p', null, '差异预览已截断。'),
              (targetChanged || review.preview.reason) && h('p', { role: 'status' },
                targetChanged ? '目标会话或目录已变化，请重新预览。' : review.preview.reason),
              !targetChanged && review.preview.canApply && h('p', { className: cls('muted') },
                `确认后写入这些文件，回${applicationLabel}重新测试。暂存和提交由你决定。`),
              h('div', { className: mp('actions') },
                button(`确认带回${applicationLabel}`, () => applyApplication(review), {
                  className: mp('button') + ' ' + mp('button--primary'),
                  disabled: working || targetChanged || !review.preview.canApply || !review.preview.fingerprint,
                }),
                button('取消', closeApplicationReview, { disabled: working })))
    }

    // One-glance comparison strip above the result cards: one row per route with the few facts
    // needed to choose a winner (model, whether it changed code, test results, status). Details stay
    // in each card below.
    function resultSummaryTable(): any {
      if (!currentRun) return null
      const routes = currentRun.routes.filter(route => selectedBatch
        ? route.id === nativeMainlineRoute?.id || routeDispatches(route).some(dispatch => dispatch.broadcastId === selectedBatch.id)
        : !route.detachedAt)
      if (routes.length < 2) return null
      const rows = routes.map((route) => {
        const isMain = route.id === nativeMainlineRoute?.id
        const evidence = frozenVersions(route)
        const version = selectedBatch
          ? evidence.find(entry => entry.result.id === routeDispatches(route).find(d => d.broadcastId === selectedBatch.id)?.result?.id) ?? evidence[0]
          : evidence.find(entry => entry.result.id === versions[route.id]) ?? evidence[0]
        const result = version?.result
        const passed = result?.tests.filter(t => verifiedTestStatus(t) === 'passed').length ?? 0
        const failed = result?.tests.filter(t => verifiedTestStatus(t) === 'failed').length ?? 0
        const files = result?.files?.length ?? 0
        const changed = Boolean(result && hasApplicableChanges(result))
        const phase = result?.status ?? route.phase
        return { route, isMain, model: result?.model || (route.model && modelLabel(route.model)), changed, files, passed, failed,
          status: plainLabels[plainRoutePhase(phase as ComparisonRoute['phase'])] }
      })
      return h('div', { className: cls('summary-table'), role: 'table', 'aria-label': '各窗口对比' },
        h('div', { className: cls('summary-row') + ' ' + cls('summary-head'), role: 'row' },
          h('span', { role: 'columnheader' }, '窗口'),
          h('span', { role: 'columnheader' }, '模型'),
          h('span', { role: 'columnheader' }, '改动'),
          h('span', { role: 'columnheader' }, '测试'),
          h('span', { role: 'columnheader' }, '状态')),
        ...rows.map(row => h('div', { className: cls('summary-row'), role: 'row', key: row.route.id },
          h('span', { role: 'cell', className: cls('summary-title'), title: row.route.title },
            row.isMain ? '主线' : row.route.title),
          h('span', { role: 'cell', className: cls('summary-model'), title: row.model }, row.model ?? '—'),
          h('span', { role: 'cell' }, row.changed ? `${row.files} 个文件` : '无改动'),
          h('span', { role: 'cell' }, row.passed || row.failed ? `通过 ${row.passed} · 失败 ${row.failed}` : '无测试'),
          h('span', { role: 'cell', className: cls('summary-status') }, row.status))))
    }

    function mainlineCard(): any {
      if (!mainline || nativeMainlineRoute) return null
      return h('article', { className: cls('result-card'), key: mainlineId, 'aria-label': '主线的结果', 'data-selected': mainlineSelected || undefined },
        h('header', { className: cls('result-card-heading') }, h('h3', { title: sourceTitle || mainline.title || sourceLabel }, selectedBatch ? '主线参考' : mainlineLabel),
          mainlineSelected && h('span', { className: cls('adopted') }, '已保留')),
        h('div', { className: cls('result-meta') },
          h('span', { className: cls('result-model') }, mainlineResult?.model || (mainline.model && modelLabel(mainline.model))),
          h('span', { className: cls('result-status'), 'data-phase': mainline.phase }, mainlineStatus[mainline.phase])),
        h(ChildTasks, { tasks: mainline.children, known: mainline.childrenKnown }),
        mainline.phase === 'unavailable' && mainline.note && h('p', { className: cls('muted') }, mainline.note),
        mainlineResults.length > 1 && mainlineResult && select('主线的结果版本', mainlineResult.id,
          (id) => setVersions((previous) => ({ ...previous, [mainlineId]: id })),
          mainlineResults.map((result) => option(result.id, `${new Date(result.createdAt).toLocaleString()} · ${mainlineStatus[result.status]}`)), working),
        mainlineResult && h(ResultOverview, { result: mainlineResult }),
        mainlineResult ? h(EvidenceCard, { latest: mainline.result, result: mainlineResult }) :
          h('p', { className: cls('muted') + ' ' + cls('result-empty') }, mainline.phase === 'running' || mainline.phase === 'queued'
            ? '等待主线结果' : '此批次暂无主线结果'),
        h('div', { className: mp('actions') + ' ' + cls('result-decision') },
          button('继续主线', mainlineSelected || currentRun?.dismissedAt ? () => openMainline(true) : keepMainline,
            { disabled: working || mainline.phase === 'unavailable', className: mp('button') + ' ' + mp('button--primary') }),
          mainlineSelected && button('撤销保留', unselect, { disabled: working })),
      )
    }

    function openHistory(entry: ComparisonSummary, continueRoute = false): void {
      if (standalone || entry.sourceSessionId === sourceSessionId) {
        switchRun(entry.id, continueRoute, true)
        if (entry.dismissedAt) setTab('results')
      } else onOpen(entry.sourceSessionId, entry.id, continueRoute)
    }

    function openGroup(group: WorkbenchGroup): void {
      if (busy.current) return
      autoOpen.current = false
      if (group.id === currentRun?.id) {
        setHistoryOpen(false)
        return
      }
      if (standalone ? group.entry === 'standalone' : group.entry === 'task' && group.sourceSessionId === sourceSessionId) {
        switchRun(group.id, false, true)
        if (group.dismissedAt) setTab('results')
      } else {
        setHistoryOpen(false)
        onOpenGroup?.(group)
      }
    }

    async function renameGroup(id: string, title: string): Promise<void> {
      const renamed = await call<WorkbenchGroup>('workbench.rename', { runId: id, title })
      if (renamed.id !== id) throw new Error('宿主返回了不同的工作台。')
      setGroupList(previous => previous?.status === 'ready'
        ? { ...previous, groups: previous.groups.map(group => group.id === id ? renamed : group) }
        : previous)
    }

    function toggleHistory(): void {
      setSettingsDraft(null)
      setProjectOpen(false)
      setHistoryOpen(previous => !previous)
    }

    function reloadGroups(): void {
      setGroupList(null)
      setGroupRevision(previous => previous + 1)
    }

    const groupedHistory = supportsGroups && groups?.status !== 'unsupported'

    return h('section', { className: 'dsh-multipane dsh-comparison', 'aria-label': nativeWorkbench ? '请外援工作台' : '方案对比工作台',
      onKeyDownCapture: (event: any) => {
        if (event.key !== 'Tab') return
        tabNavigation.current = true
        setTimeout(() => { tabNavigation.current = false }, 0)
      },
      'data-source-session-id': sourceSessionId || undefined, 'data-comparison-entry': intent.entry,
      'data-comparison-run': runId || undefined,
      'data-maximized': maximized ? 'true' : undefined, 'data-view': tab },
    h('header', { className: mp('header') },
      h('div', { className: mp('header-leading') },
        h('h1', { className: mp('title') }, currentGroup
          ? button(currentGroup.title, toggleHistory, {
            className: cls('group-title'), title: currentGroup.title, 'aria-expanded': historyOpen, disabled: working,
          })
          : BRAND_NAME),
        currentRun && tab === 'conversation' && (standalone || expandedPaneCount > 1 || canManageWindows) &&
          h('div', { className: cls('window-controls') },
          h('div', { role: 'group', 'aria-label': '窗口布局', className: mp('layout') },
          iconButton('单窗口布局', focusSingleWindow, layoutIcon(h, PRESETS[0].id), {
            key: 'single', 'data-layout-preset': 'single', 'aria-pressed': layoutPreset.id === 'single',
            disabled: working || (!openRoutes.length && !showMainline),
          }),
          ...MULTI_WINDOW_PRESETS.map((preset) =>
            iconButton(preset.label + '布局', () => switchLayout(preset), layoutIcon(h, preset.id), {
              key: preset.id, 'data-layout-preset': preset.id,
              'aria-pressed': layoutPreset.id === preset.id && (!nativeWorkbench || paneCount === preset.count),
              disabled: working || (nativeWorkbench && !canManageWindows),
            }))),
        canManageWindows && detachedRoutes.length > 0 && h('details', { className: cls('more-tools') + ' ' + cls('detached-windows') },
          h('summary', { className: mp('button'), 'aria-label': '已移出的会话' },
            h('span', null, `已移出 ${detachedRoutes.length}`), toolIcon('m7 10 5 5 5-5')),
          h('ul', { className: mp('popover') + ' ' + cls('detached-list') }, ...detachedRoutes.map(route =>
            h('li', { key: route.id },
              onOpenSession ? button(`打开 ${route.title}`, () => onOpenSession(route.sessionId), {
                'aria-label': `打开 ${route.title}`, title: route.title, disabled: working, className: mp('button') + ' ' + cls('detached-open'),
              }, h('span', null, route.title)) : h('span', { className: cls('detached-title'), title: route.title }, route.title),
              button(`加回 ${route.title}`, () => reattachWindow(route), {
                'aria-label': `加回 ${route.title}`, disabled: working || openRoutes.length >= 6,
                className: mp('button') + ' ' + cls('detached-attach'),
              }, '加回')))))),
        projectControl(),
        currentRun && h('div', { role: 'group', 'aria-label': '对比视图', className: cls('view-switch') },
          button('对话', () => { setTab('conversation'); conversationTab.current?.focus() },
            { ref: conversationTab, 'aria-pressed': tab === 'conversation' }),
          button('结果', () => setTab('results'), { 'aria-pressed': tab === 'results' })),
        !standalone && button(sourceLabel, onExit, { className: mp('button') + ' ' + cls('source'), title: '返回来源 · ' + sourceLabel }),
      ),
      h('div', { className: mp('toolbar') },
        onWeb && button('网页对话', onWeb, { disabled: working }),
        canPreviewCleanup && iconButton('清理工作树', previewCleanup, toolIcon('M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6m4-6v6'),
          { disabled: working, 'aria-expanded': Boolean(cleanup) }),
        iconButton(groupedHistory ? '工作台列表' : '历史', toggleHistory, toolIcon('M3 11a9 9 0 1 1 2.7 7M3 4v7h7m2-5v6l4 2'),
          { 'aria-expanded': historyOpen, disabled: working }),
        iconButton('设置', () => { if (settingsDraft) closeSettings(); else openSettings() }, toolIcon('M4 7h16M4 17h16M8 4v6m8 4v6'),
          { 'aria-expanded': Boolean(settingsDraft), disabled: working || !settings }),
        !nativeWorkbench && (onOrdinary || (currentRun && !currentRun.selection && !currentRun.dismissedAt)) && h('details', { className: cls('more-tools'), ref: toolsMenu },
          h('summary', { className: mp('button') + ' ' + mp('button--icon'), title: '更多操作', 'aria-label': '更多操作' },
            toolIcon('M5 12h.01M12 12h.01M19 12h.01')),
          h('div', { className: mp('popover') },
            onOrdinary && button('普通窗格', onOrdinary, { disabled: working, className: mp('button') + ' ' + mp('popover-action') }),
            currentRun && !currentRun.selection && !currentRun.dismissedAt && button('都不采用', dismiss,
              { disabled: working || currentRun.phase === 'waiting_source' || currentRun.phase === 'preparing', className: mp('button') + ' ' + mp('popover-action') }))),
        iconButton(maximizeLabel, () => setMaximized((previous) => !previous),
          h('svg', { className: mp('icon'), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.7, 'aria-hidden': true },
          h('path', { d: maximized ? 'M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5' : 'M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5' }))),
        iconButton(nativeWorkbench ? '关闭工作台' : '关闭方案对比', onExit, h('svg', { className: mp('icon'), viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true }, h('path', { d: 'm6 6 12 12M18 6 6 18' }))),
      )),
    settingsDraft && settingsPanel(settingsDraft),
    resizeDialog(),
    taskAdoptionDialog(),
    adoptionDialog(),
    gitSetupDialog(),
    gitMergeDialog(),
    cleanupReview(),
    historyOpen && (groupedHistory ? h('div', { className: cls('group-history') },
      h(WorkbenchGroupList, {
        groups: groups?.status === 'ready' ? groups.groups : [], currentId: runId, loading: !groups,
        error: groups?.status === 'error' ? groups.message : undefined, disabled: working,
        onOpenGroup: openGroup,
        onOpenSession: (sessionId: string) => onOpenSession?.(sessionId),
        onRename: renameGroup, onNew: () => switchRun(''),
      }),
      groups?.status === 'error' && button('重新加载', reloadGroups, { disabled: working }),
    ) : h('div', { className: cls('history'), 'aria-label': '对比历史' },
      button(standalone || nativeWorkbench ? '新建工作台' : '发起新对比', () => switchRun(''), { disabled: working }),
      history.length ? h('ul', null, ...history.map((entry) => h('li', { key: entry.id },
        button(entry.question || '空白工作台', () => openHistory(entry), {
          disabled: working, 'aria-current': entry.id === runId ? 'true' : undefined, title: entry.question || undefined }),
        h('span', { className: cls('muted') }, entry.dismissedAt ? '已弃用' : entry.selectedRouteId === mainlineId ? '已保留主线'
          : entry.selectedRouteId ? '已采用' : standalone && !entry.question && entry.phase === 'ready' ? '待发送' : runLabel[entry.phase]),
        h('time', { className: cls('muted'), dateTime: entry.createdAt }, new Date(entry.createdAt).toLocaleString()),
      ))) : h('div', { className: cls('history-empty') },
        h('p', { className: cls('muted') }, '还没有对比记录'),
        h('p', { className: cls('muted') }, '在上方写下问题，点「开始对比」，几个窗口会各给一版方案。')),
    )),
    (error || pollError) && h('div', { role: 'alert', className: mp('alert') }, error || pollError,
      nativeWorkbench && !standalone && !runId && button('重新打开工作台', () => {
        if (prepare) void startTaskWorkbench(retryTaskStart.current === 'resume')
        else { autoTask.current = retryTaskStart.current; setReload(value => value + 1) }
      }, { disabled: working }),
      pollError && button('重新查询', () => setReload((value) => value + 1), { disabled: working }),
      standalone && pollError && button('新建工作台', () => switchRun(''), { disabled: working })),
    !singleConversation && unconfirmedBroadcast === runId && button('核对并继续本次广播', () => {
      const attempt = broadcastAttempts.current.get(runId)
      if (attempt) void mutate(() => submitBroadcast(attempt))
    }, { disabled: working }),
    currentRun?.gitSetupRequired && currentRun.phase !== 'cancelled' && !currentRun.dismissedAt && h('div', { className: cls('workbench-notice') },
      h('span', { role: 'status' }, '外援等待 Git 设置'),
      h('div', { className: mp('actions') },
        dialogButton('取消准备', () => { void mutate(async () => setRun(await call('cancel', { runId }))) }, working),
        dialogButton('选择如何打开', () => openTaskGitSetup(currentRun), working, true))),
    currentRun?.chatOnly && !currentRun.selection && h('div', { className: cls('workbench-notice') },
      h('span', { role: 'status', className: cls('muted') }, '仅对话 · 新增窗口共用项目目录'),
      dialogButton('新建并行修改工作台', () => {
        if (standalone) void startStandalone({ cwd: currentRun.sourceCwd, layout: currentRun.layout ?? 'dual', nativeWorkbench: true }, true)
        else void startTaskWorkbench()
      }, working)),
    currentRun?.gitWarning && h('div', { className: cls('batch-line') },
      h('span', { role: 'status', className: cls('muted') }, '新窗口从共同提交开始，不包含原目录的未提交改动。原目录及其改动会保留。'),
      !standalone && sourceSessionId && canReviewWorkspaceChanges?.()
        ? button('查看原目录改动', () => { if (!reviewWorkspaceChanges?.(sourceSessionId)) setError('暂时无法打开本地变更，请打开原项目目录查看。') }, { disabled: working })
        : openWorkspaceDirectory && currentRun.sourceCwd && button('打开原项目目录', () => {
          void mutate(async () => { if (!await openWorkspaceDirectory(currentRun.sourceCwd)) throw new Error('暂时无法打开原项目目录。') })
        }, { disabled: working })),
    currentRun && batchNotice && !currentRun.gitSetupRequired
      && h('div', { className: cls('batch-line') },
      h('span', { role: 'status', className: cls('muted'), title: runLabel[currentRun.phase] },
        plainLabels[plainRunPhase(currentRun.phase)], currentRun.error && ' · ' + currentRun.error),
      currentRun.phase === 'waiting_source' && (currentRun.waitReason || nativeMainlineRoute) && h('span', { className: cls('muted') },
        currentRun.waitReason || '等待官方子任务结束，由主线汇总后再准备外援。'),
      currentRun.phase === 'waiting_source' && currentRun.startFrom === 'latest-completed'
        && !currentRun.waitReason
        && h('span', { className: cls('muted') }, '新增路线等待主线完成第一个回合。'),
      currentRun.contextPartial && h('span', { className: cls('muted') },
        nativeWorkbench
          ? currentRun.sourceAtSeq === -1 ? '主线尚无完整回合，新增窗口从空白开始。' : '新增窗口使用最近已完成的对话。'
          : '新增路线从上个完整回合开始，未继承当时进行中的结果。',
        !nativeWorkbench && currentRun.snapshotId && ' 代码取启动时的快照。'),
      attachmentProgress && h('span', { role: 'status' }, `上传附件 ${attachmentProgress.completed}/${attachmentProgress.total}`),
      currentRun.phase === 'waiting_source' && button('取消等待', () => {
        void mutate(async () => setRun(await call('cancel', { runId })))
      }, { disabled: working }),
      currentRun.phase === 'preparing' && button('取消准备', () => {
        void mutate(async () => setRun(await call('cancel', { runId })))
      }, { disabled: working }),
      currentRun.phase === 'needs_attention'
        && button(currentRun.sourceAtSeq === undefined ? (standalone ? '重新准备窗口' : '从当前进度重新准备') : '重新检查',
          async () => {
            if (currentRun.sourceAtSeq === undefined) void mutate(async () => setRun(await call('retry', { runId })))
            else await mutate(async () => setRun(await call('retry', { runId })))
          }, { disabled: working, className: mp('button') + ' ' + mp('button--primary') }),
      currentRun.routes.some((route) => route.phase === 'needs-attachments') && !sourceFiles.length
        && h('label', { className: cls('check') }, '选择原附件 ',
          h('input', { type: 'file', multiple: true, 'aria-label': '选择原附件', disabled: working,
            onChange: (event: any) => { void restoreFiles(event.currentTarget.files).catch(failure => setError(errorText(failure))); event.currentTarget.value = '' } })),
    ),
    h('div', { className: cls('conversations'), hidden: tab !== 'conversation' },
      showGuide && currentRun && !currentRun.dismissedAt && tab === 'conversation' && h('div', { className: cls('guide'), role: 'note', 'aria-label': '新手引导' },
        h('p', { className: cls('guide-title') }, '三步使用'),
        h('ol', { className: cls('guide-steps') },
          h('li', null, '在各窗口分别对话，或勾选窗口后发送同一条问题'),
          h('li', null, '点「结果」并排对比每个窗口的回答和改动'),
          h('li', null, '选一路继续，或用「带回主线」把改动拿回去')),
        h('button', { type: 'button', className: cls('guide-dismiss'), onClick: dismissGuide, 'aria-label': '关闭引导' }, '知道了')),
      otherWindowCount > 0 && (nativeWorkbench || currentRun?.collapseUnselected !== false) && h('div', { className: cls('route-switch') },
        button(hideUnselected ? `显示其他窗口（${otherWindowCount}）` : '收起其他窗口', () => {
          setShowUnselected(hideUnselected)
          setLayout(nativeWorkbench && !hideUnselected ? 'single' : 'multiple')
          if (!hideUnselected) { setFocused(''); setHistoricalPane(null); setHighlighted('') }
        }, { 'aria-expanded': !hideUnselected })),
      currentRun && layout === 'single' && paneCount > 1 && h('div', { className: cls('route-switch'), role: 'group', 'aria-label': '窗口导航' },
        showMainline && button(mainlineLabel, () => openMainline(), { key: mainlineId, 'aria-pressed': activePaneId === mainlineId }),
        ...visibleRoutes.map((route) => button(route.title, () => openRoute(route),
          { key: route.id, 'aria-pressed': route.id === activePaneId, disabled: Boolean(route.cleanedAt),
            title: route.cleanedAt ? route.purgedAt ? '路线目录已永久删除' : '路线目录已回收' : undefined }))),
      currentRun && !nativeWorkbench && adopted && !adopted.cleanedAt && adoptedSessionId === adopted.sessionId && !historicalPane
        && currentRun.mode === 'plan' && implementing && h('div', { className: mp('panel') },
        h('div', { className: mp('actions'), role: 'group', 'aria-label': '实施权限' },
          h('span', { className: cls('path') }, '允许 ' + adopted.title + ' 写入 ', h('code', null, adopted.cwd), '？'),
          button('授权并启动实施团队', () => implement(adopted), { disabled: working }),
          button('取消', () => setImplementing(false), { disabled: working })),
      ),
      h('div', { className: mp('grid'), 'data-layout': layoutPreset.id,
        style: { '--qask-columns': gridGeometry.columns, '--qask-rows': gridGeometry.rows } },
        showMainline && mainlinePane(),
        !currentRun && (standalone ? standaloneEmpty() : nativeWorkbench ? null : setupPane()),
        ...(currentRun ? visibleRoutes.map((route) => {
          const isNativeMainline = route.id === nativeMainlineRoute?.id
          const prior = historicalPane?.routeId === route.id
            ? route.priorAttempts?.find((attempt) => attempt.sessionId === historicalPane.sessionId) : undefined
          const attempt = prior ?? route
          const isApplicationPane = !prior && (isNativeMainline || route.id === firstWindow?.id)
          const latestDispatch = route.dispatches.at(-1)
          const cancellable = latestDispatch && !latestDispatch.origin && !latestDispatch.result && cancellableBroadcast.has(latestDispatch.phase)
          const recoverable = latestDispatch?.broadcastId && !latestDispatch.result && resendableBroadcast.has(latestDispatch.phase)
          const missingModelMessage = '请在此窗口选择模型，然后继续本次请求。'
          const missingModel = latestDispatch?.phase === 'not-sent' && Boolean(route.cwd)
            && (route.error === missingModelMessage || latestDispatch.error === missingModelMessage)
          const modelRequestReady = currentRun.entry === 'task' && Boolean(route.cwd)
            && latestDispatch?.broadcastId === `initial-${currentRun.id}` && latestDispatch.phase === 'not-sent'
            && !route.error && !latestDispatch.error
          const compactModelRequest = !uploadErrors[route.id] && (missingModel || modelRequestReady)
          const cleaned = attempt.cleanedAt ? attempt.purgedAt ? '路线目录已永久删除' : '路线目录已回收' : ''
          const canSwitch = !historicalPane && !cleaned && !currentRun.selection && !currentRun.restoration && !currentRun.gitLaunch && !currentRun.chatOnly
            && !currentRun.dismissedAt && (nativeWorkbench
              ? route.id !== mainlineId && !busyRoutes.has(route.phase)
              : (route.phase === 'idle' || route.phase === 'failed') && !route.dispatches.length && !route.result && !route.restoredResult)
          const hasWorktree = Boolean(route.workspaceSnapshot || isolatedWorktree || route.allocatedWorktree ||
            (nativeWorkbench && route.workspace?.mode === 'existing')) && route.workspace?.mode !== 'current'
          const canImplement = hasWorktree && route.cwd !== currentRun.sourceCwd
          const continueInWorktree = canContinueInWorktree(currentRun, route.cwd, route.result)
          const paneResult = isNativeMainline ? mainline?.result : route.result ?? route.restoredResult
          const paneBusy = busyRoutes.has(route.phase) || (isNativeMainline && (mainline ? mainline.phase === 'running' || mainline.phase === 'queued' || mainline.children.some(child => child.active) : sourceBusy))
          const panePhase = isNativeMainline && mainline ? mainline.phase : route.phase
          const returnedToMainline = Boolean(currentRun.taskAdoption?.confirmedAt && currentRun.taskAdoption.routeId === route.id && currentRun.taskAdoption.resultId === paneResult?.id)
          const canAdoptPane = !returnedToMainline && nativeWorkbench && !prior && !cleaned && !currentRun.dismissedAt && !currentRun.gitSetupRequired &&
            !paneBusy && panePhase === 'completed' &&
            paneResult?.status === 'completed' && paneResult.replies.some(reply => reply.trim()) &&
            !(currentRun.selection?.routeId === route.id && (singleConversation || currentRun.selection.resultId === paneResult.id))
          return h('article', { key: route.id, 'aria-label': route.title, tabIndex: -1,
          className: mp('pane'), hidden: layout === 'single' && activePaneId !== route.id,
          ...paneInteraction(route.id, () => setFocused(route.id)),
          ref: (element: any) => { if (element) panes.current.set(route.id, element); else panes.current.delete(route.id) } },
        h('header', { className: mp('pane-header') },
          !singleConversation && !historicalPane && h('input', { type: 'checkbox', className: mp('checkbox'), checked: selectedIds.includes(route.id),
            disabled: working || !recipients.some((entry) => entry.id === route.id),
            'aria-label': '选中 ' + route.title + ' 作为广播对象',
            onChange: (event: any) => setRecipient(route.id, event.currentTarget.checked) }),
          h('h2', { className: mp('pane-title'), title: isNativeMainline ? sourceTitle || mainline?.title || sourceLabel : undefined }, route.title),
          h(ComparisonWorktreeControl, { key: prior?.sessionId ?? route.id, id: 'route-' + route.id + '-' + attempt.sessionId,
            title: route.title, cwd: attempt.cwd, branch: attempt.branch, gitStatus: gitFor(attempt.sessionId),
            kind: route.id === mainlineId ? 'mainline' : attempt.cwd === currentRun.sourceCwd ? 'shared' : hasWorktree ? 'isolated' : 'directory',
            historical: Boolean(prior), cleanedAt: attempt.cleanedAt, purgedAt: attempt.purgedAt,
            selection: prior ? undefined : route.workspace,
            projectDirectory: currentRun.sourceCwd, currentAllowed: nativeWorkbench || currentRun.mode === 'plan',
            currentReadOnly: !nativeWorkbench || Boolean(currentRun.chatOnly), busy: working,
            readOptions: canSwitch ? (signal: AbortSignal) => call<ComparisonWorktreeOptions>('worktree.list', { runId }, signal) : undefined,
            onChoose: canSwitch ? (workspace: ComparisonWorkspaceChoice) => switchRouteWorkspace(route.id, workspace) : undefined,
            onSettings: () => openSettings('worktree'),
            taskControls: nativeWorkbench && currentRun.entry === 'task' && !isNativeMainline && !prior && !cleaned
              ? h('div', { className: cls('task-mode'), role: 'group', 'aria-label': route.title + ' 的任务权限' },
                h('label', null, '本轮方式', select(route.title + ' 的本轮方式', route.taskMode ?? currentRun.mode,
                  (mode) => { void mutate(async () => setRun(await call<ComparisonRun>('mode', { runId, routeId: route.id, mode }))) },
                  Object.entries(modeLabel).map(([mode, label]) => option(mode, label, mode === 'trial' && (!canImplement || Boolean(currentRun.chatOnly)))),
                  working || busyRoutes.has(route.phase) || !route.cwd || Boolean(currentRun.dismissedAt))),
                currentRun.presetId && button('设为默认', () => { void mutate(async () => {
                  setRun(await call<ComparisonRun>('mode', { runId, routeId: route.id, mode: route.taskMode ?? currentRun.mode, remember: true }))
                  setSettings(await call<ComparisonSettings>('settings.get', {}))
                }) }, { disabled: working || busyRoutes.has(route.phase) || !route.cwd || Boolean(currentRun.dismissedAt),
                  'aria-label': '将 ' + route.title + ' 的本轮方式设为默认' })) : undefined }),
          canAdoptPane ? button('采用并继续', () => requestAdoption(route, paneResult!.id), {
            className: mp('button') + ' ' + cls('adopt-button'), disabled: working,
            'aria-label': '采用并继续 · ' + route.title, title: '采用此窗口并切到单窗口继续' })
          : h('span', { className: cls('pane-status'), role: 'status', 'data-phase': panePhase,
            title: implementation && adopted?.id === route.id ? '已请求启动实施团队。' : (route.error || routeLabel[route.phase]) },
          cleaned ? '已回收' : prior ? '历史' : returnedToMainline && !paneBusy ? '已带回主线' : !paneBusy && panePhase === 'completed' && adopted?.id === route.id
            ? isNativeMainline ? '已保留' : '已采用' : isNativeMainline && sourcePhase ? sourcePhase : plainLabels[plainRoutePhase(route.phase)]),
          canPreviewMerge && adopted?.id === route.id && !prior && singleConversation
            && button(commitHandoff?.runId === runId && commitHandoff.sessionId === route.sessionId ? '重新检查合入' : '预览合入',
              () => readMergePreview(commitHandoff?.runId === runId ? commitHandoff.targetBranch : mergeBranches.get(runId)), { disabled: working }),
          nativeWorkbench && standalone && currentRun.chatOnly && !route.implementationEnabled && adopted?.id === route.id && !prior && !cleaned &&
            button('准备工作树', () => prepareSelectedWorktree(route), { disabled: working || paneBusy }),
          isNativeMainline && h(ChildTasks, { tasks: mainline?.children ?? prepare?.source.children ?? [],
            known: mainline?.childrenKnown ?? prepare?.source.childrenKnown }),
          !nativeWorkbench && !cleaned && !prior && adopted?.id === route.id && adoptedSessionId === route.sessionId && currentRun.mode === 'plan'
            && !implementation && !implementing && (continueInWorktree ? button('新建独立工作树并继续', () =>
              restoreResult({ runId, routeId: route.id, resultId: route.result!.id }, true),
              { disabled: working, className: mp('button') + ' ' + cls('implement-button') }) : button('按此方案实施', () => setImplementing(true),
              { disabled: working || !canImplement, className: mp('button') + ' ' + cls('implement-button'),
                title: !canImplement ? '并行实施需要 Git 项目的独立工作树' : undefined })),
          !cleaned && !prior && (cancellable || (!latestDispatch && ['pending', 'needs-attachments'].includes(route.phase))) && route.sessionId
            && iconButton('取消待发 · ' + route.title, () => {
            void mutate(async () => setRun(await call('cancel', { runId, routeId: route.id, dispatchId: latestDispatch?.id })))
          }, toolIcon('M6 6l12 12M18 6 6 18'), { disabled: working }),
          !cleaned && !prior && ['running', 'sent', 'steered'].includes(route.phase) && route.sessionId
            && iconButton('转到原生停止控件 · ' + route.title, () => openRoute(route, false, undefined, true),
              toolIcon('M7 7h10v10H7z'), { disabled: working }),
        ),
        adopting?.routeId === route.id && h('div', { className: mp('delivery') },
          h('span', { role: 'status' }, '此窗口已有新进度，采用后将从当前会话继续。'),
          button('按当前进度继续', () => requestAdoption(route, undefined, true), { disabled: working || paneBusy }),
          button('取消', () => setAdopting(null), { disabled: working })),
        (cleaned || uploadErrors[route.id] || route.error || route.phase === 'needs-attachments' || retryable.has(route.phase) || recoverable
          || (route.phase === 'pending' && currentRun.phase === 'needs_attention')) && h('div', { className: mp('delivery') },
          cleaned && h('span', { role: 'status' }, cleaned),
          ...(prior || cleaned ? [] : [
          (uploadErrors[route.id] || route.error) && h('span', { className: mp('delivery-detail'),
            title: uploadErrors[route.id] || route.error }, compactModelRequest && missingModel ? '请选择模型' : uploadErrors[route.id] || route.error),
          route.phase === 'needs-attachments' && sourceFiles.length > 0 && button('上传附件', () => {
            seenUploads.current.add(route.sessionId)
            void mutate(() => uploadRoute(currentRun, route, sourceFiles))
          }, { disabled: working, 'aria-label': '上传附件给 ' + route.title }),
          !currentRun.dismissedAt && recoverable && route.cwd && button('继续本次请求', () => retryBroadcast(route, latestDispatch), { disabled: working, 'aria-label': '继续本次请求 · ' + route.title }),
          !currentRun.dismissedAt && recoverable && !compactModelRequest && button('查看本次广播', () => { setBroadcastId(latestDispatch.broadcastId!); setTab('results') }),
          !currentRun.dismissedAt && (!recoverable || !route.cwd) && (retryable.has(route.phase) || (route.phase === 'pending' && currentRun.phase === 'needs_attention' && currentRun.sourceAtSeq !== undefined))
            && retryRoute(route),
          ]),
        ),
        !prior && route.implementationPreparationHistory?.length && h('details', { className: cls('retained-preparations') },
          h('summary', null, '上次准备的目录'),
          ...route.implementationPreparationHistory.filter(previous => previous.allocated).map(previous =>
            h('div', { key: previous.attempt }, h('code', null, previous.allocated!.path),
              openWorkspaceDirectory && button('打开目录', () => {
                void openWorkspaceDirectory(previous.allocated!.path).catch(failure => setError(errorText(failure)))
              }, { disabled: working, 'aria-label': '打开上次准备的目录 ' + previous.allocated!.path })))),
        (isApplicationPane || (nativeWorkbench && !prior)) && tab === 'conversation' && (resultStatus || (isNativeMainline && taskCleanupRetry))
          && activePaneId === route.id && h('p', { className: cls('mainline-notice'), role: 'status' }, resultStatus || '采用结果已带回主线，未选窗口尚未删完。',
            isNativeMainline && taskCleanupRetry && dialogButton('重试删除', () => confirmTaskAdoption(taskCleanupRetry, true, true), working)),
        isApplicationPane && tab === 'conversation' && applicationStatus(attempt.sessionId),
        !cleaned && attempt.cwd && attempt.sessionId && h('div', { className: mp('conversation') },
          h(NativeConversation, { sessionId: attempt.sessionId, SessionProvider, renderFactorySlot,
            ...(isNativeMainline ? { fallback: button('打开原对话', onExit) } : {}),
            onReady: !prior ? onApplicationDraftReady(attempt.sessionId) : undefined,
            layoutManaged: standalone && Boolean(currentRun.layout),
            taskModelManaged: nativeWorkbench && currentRun.entry === 'task' && !isNativeMainline })),
          )
        }) : []),
        currentRun && !paneCount && h('div', { className: mp('empty') },
          h('p', null, '此工作台的路线已回收'), button('查看结果', () => setTab('results'))),
      ),
      !singleConversation && !historicalPane && recipients.length > 0 && h('footer', { className: mp('footer') },
        h(BroadcastComposer, { ...followup, busy: working || unconfirmedBroadcast === runId, recipients, selectedPaneIds: selectedIds, attachmentProgress,
          audienceLabel: hasMainline ? '新增窗口' : undefined,
          onSelectRecipient: setRecipient,
          onTextChange: (text: string) => setFollowup((previous) => ({ ...previous, text })),
          onFilesChange: (files: BroadcastFile[]) => setFollowup((previous) => ({ ...previous, files })),
          onSend: follow,
        })),
    ),
    currentRun && tab === 'results' && h('div', { className: cls('results') },
      h('header', { className: cls('results-heading') },
        h('div', { className: cls('results-toolbar') },
          h('h2', { ref: resultHeading, tabIndex: -1, title: resultTitle }, resultTitle)),
        !nativeWorkbench && h('div', { className: cls('result-context') + ' ' + cls('muted') },
          h('span', null, standalone && '独立工作台 · ', modeLabel[currentRun.mode]),
          !isolatedWorktree && h('span', null, '实时目录 · 只读'),
          currentRun.dismissedAt && h('span', { role: 'status' }, '已弃用'),
          currentRun.baseCommit && h('code', { title: '共同起点' }, currentRun.baseCommit.slice(0, 10)),
          currentRun.testCommand && h('span', null, '验收 ', h('code', null, currentRun.testCommand)),
          currentRun.attachments.length > 0 && h('span', { title: currentRun.attachments.map((file) => file.name).join('、') }, `${currentRun.attachments.length} 个附件`)),
        nativeMainlineRoute && currentRun.baseCommit && h('div', { className: cls('result-context') + ' ' + cls('muted') },
          h('span', null, '外援共同起点 ', h('code', { title: currentRun.baseCommit }, currentRun.baseCommit.slice(0, 10))),
          currentRun.testCommand && h('span', null, '验收 ', h('code', null, currentRun.testCommand))),
        batches.length > 0 && h('label', { className: cls('result-batches') }, '广播批次',
          select('广播批次', selectedBatch?.id ?? '', (id) => {
            setBroadcastId(id)
            setApplication(null)
            setAdopting(null)
            setRetryAttachmentTarget(undefined)
          }, [option('', '最新结果'), ...batches.map(batch => option(batch.id,
            `${new Date(batch.createdAt).toLocaleString()} · ${(batch.question || '附件广播').slice(0, 60)}`))], working)),
        shouldRemindCleanup(currentRun) && h('p', { className: cls('muted') }, '本次对比已完成，可在「清理工作树」预览未采用的工作树。'),
        applicationStatus(),
        mergeReceipt(currentRun.merges?.at(-1)),
        (resultStatus || taskCleanupRetry) && h('p', { role: 'status' }, resultStatus || '采用结果已带回主线，未选窗口尚未删完。',
          taskCleanupRetry?.target.runId === runId && dialogButton('重试删除', () => confirmTaskAdoption(taskCleanupRetry, true, true), working)),
      ),
      applicationReview(),
      resultSummaryTable(),
      h('div', { className: cls('result-grid'),
        style: { '--comparison-columns': resultPreset.columns } },
        mainlineCard(),
        ...currentRun.routes.filter(route => selectedBatch
          ? route.id === nativeMainlineRoute?.id || routeDispatches(route).some(dispatch => dispatch.broadcastId === selectedBatch.id)
          : !route.detachedAt).map((route) => {
          const isNativeMainline = route.id === nativeMainlineRoute?.id
          const windowEvidence = frozenVersions(route)
          const sourceEvidence: Evidence[] = isNativeMainline ? mainlineResults.map(result =>
            ({ sessionId: route.sessionId, cwd: route.cwd, result })) : []
          const evidence = isNativeMainline ? [...windowEvidence,
            ...sourceEvidence.filter(source => !windowEvidence.some(entry => entry.result.id === source.result.id))]
            .sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt)) : windowEvidence
          const adoptedResult = adopted?.id === route.id ? currentRun.selection?.resultId : undefined
          const appliedResult = currentRun.appliedResult?.routeId === route.id ? currentRun.appliedResult.resultId : undefined
          const batchDispatch = selectedBatch && routeDispatches(route).reverse().find(dispatch => dispatch.broadcastId === selectedBatch.id)
          const mainlineReference = selectedBatch && !batchDispatch && (selectedBatch.mainlineResultId
            ? sourceEvidence.find(entry => entry.result.id === selectedBatch.mainlineResultId)
            : sourceEvidence.filter(entry => entry.result.createdAt <= selectedBatch.createdAt)
              .sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt))[0])
          const currentBatchTarget = batchDispatch && !route.cleanedAt && !currentRun.dismissedAt &&
            route.dispatches.some(dispatch => dispatch.id === batchDispatch.id)
          const canResendBatchTarget = currentBatchTarget && !route.detachedAt && !batchDispatch.result && resendableBroadcast.has(batchDispatch.phase)
          const version = selectedBatch ? mainlineReference || evidence.find(entry => entry.result.id === batchDispatch?.result?.id)
            : evidence.find(entry => entry.result.id === versions[route.id]) ?? evidence[0]
          const currentProgress = !selectedBatch && !versions[route.id] && busyRoutes.has(route.phase)
          const displayedPhase = currentProgress ? route.phase : version?.result.status ?? batchDispatch?.phase ?? (selectedBatch ? undefined : route.phase)
          const target = version ? { runId, routeId: route.id, resultId: version.result.id } : undefined
          const restorable = Boolean(version?.result.snapshotId && version.result.endSeq !== undefined)
          const versionCwd = version ? version.cwd : route.cwd
          const removed = version?.cleanedAt ?? (!version ? route.cleanedAt : undefined)
          const purged = version?.purgedAt ?? (!version ? route.purgedAt : undefined)
          const canOpenVersion = !removed && (versionCwd || (version && version.sessionId !== route.sessionId))
          const continueInWorktree = !removed && canContinueInWorktree(currentRun, versionCwd, version?.result)
          const review = application?.target.routeId === route.id && application.target.resultId === target?.resultId ? application : null
          const applied = appliedResult && appliedResult === target?.resultId
          const resultModel = version?.result.model || (route.model && modelLabel(route.model))
          const canContinue = !currentRun.dismissedAt && !removed && !route.cleanedAt && !route.detachedAt && route.cwd && version
            && (nativeWorkbench ? version.sessionId === route.sessionId : ['completed', 'failed', 'interrupted'].includes(route.phase))
          const incomplete = version?.result.status !== 'completed'
          const returnedToMainline = Boolean(currentRun.taskAdoption?.confirmedAt && currentRun.taskAdoption.routeId === route.id && currentRun.taskAdoption.resultId === version?.result.id)
          const continueLabel = returnedToMainline ? '回到主线继续' : incomplete ? '回到窗口继续' : nativeWorkbench && adoptedResult !== version?.result.id ? '采用并继续' : '在此窗口继续'
          const canBringBack = !(nativeWorkbench && currentRun.entry === 'task') && !currentRun.mergeTarget && !isNativeMainline && !route.detachedAt && route.id !== firstWindow?.id && Boolean(applicationDestination) &&
            !currentRun.dismissedAt && !removed
          const canApplyChanges = canBringBack && version && target && hasApplicableChanges(version.result)
          return h('article', { className: cls('result-card'), key: route.id,
            'aria-label': isNativeMainline ? '主线的结果' : route.title + ' 的结果',
            'data-selected': Boolean(applied || (isNativeMainline && mainlineSelected) || (adoptedResult && adoptedResult === target?.resultId)) || undefined },
            h('header', { className: cls('result-card-heading') },
              h('h3', { title: isNativeMainline ? sourceTitle || mainline?.title || sourceLabel : undefined }, mainlineReference ? '主线参考' : route.title),
              returnedToMainline ? h('span', { className: cls('adopted') }, '已带回主线')
                : applied ? h('span', { className: cls('adopted') }, `已带回${applicationLabel}`)
                : isNativeMainline && mainlineSelected ? h('span', { className: cls('adopted') }, '已保留')
                  : adoptedResult === target?.resultId && adoptedResult && h('span', { className: cls('adopted') }, '已采用')),
            (resultModel || displayedPhase) && h('div', { className: cls('result-meta') },
              resultModel && h('span', { className: cls('result-model'), title: resultModel }, resultModel),
              displayedPhase && h('span', { className: cls('result-status'), 'data-phase': displayedPhase,
                title: routeLabel[displayedPhase] }, plainLabels[plainRoutePhase(displayedPhase)]),
              route.detachedAt && h('span', { className: cls('muted') }, '已移出')),
            isNativeMainline && h(ChildTasks, { tasks: mainline?.children ?? prepare?.source.children ?? [],
              known: mainline?.childrenKnown ?? prepare?.source.childrenKnown }),
            !nativeWorkbench && route.instruction && h('p', null, route.instruction),
            (selectedBatch ? batchDispatch?.error : route.error) && h('p', { className: cls('muted') },
              selectedBatch ? batchDispatch?.error : route.error),
            currentBatchTarget && !batchDispatch.result && h('div', { className: mp('actions') },
              canResendBatchTarget && button(batchDispatch.phase === 'uncertain' ? '核对并补发此窗口' : '补发此窗口',
                () => retryBroadcast(route, batchDispatch), { disabled: working, 'aria-label': `补发本次广播 · ${route.title}` }),
              cancellableBroadcast.has(batchDispatch.phase) && button('取消本次待发', () => {
                void mutate(async () => setRun(await call('cancel', { runId, routeId: route.id, dispatchId: batchDispatch.id })))
              }, { disabled: working, 'aria-label': `取消本次待发 · ${route.title}` }),
              retryAttachmentTarget === batchDispatch.id && currentRun.broadcasts?.find(batch => batch.id === batchDispatch.broadcastId)?.attachments?.some(file => !file.sha256)
                && h('p', { className: cls('muted') }, '旧记录无法校验附件内容，请确认选择的是当时的原文件。'),
              retryAttachmentTarget === batchDispatch.id && h('label', null, '重新选择原附件 ',
                h('input', { type: 'file', multiple: true, disabled: working, 'aria-label': `重新选择原附件 · ${route.title}`,
                  onChange: (event: any) => {
                    const files = event.currentTarget.files as ArrayLike<BroadcastFile['file']>
                    if (files.length) retryBroadcast(route, batchDispatch, files)
                    event.currentTarget.value = ''
                  } }))),
            removed && h('p', { className: cls('muted') }, purged ? '路线目录已永久删除。' : '路线目录已回收，可在清理预览中查看。'),
            !selectedBatch && evidence.length > 1 && version && select(route.title + ' 的结果版本', version.result.id,
              (id) => {
                setVersions((previous) => ({ ...previous, [route.id]: id }))
                if (application?.target.routeId === route.id) setApplication(null)
              },
              evidence.map(({ result, question }) => option(result.id,
                `${new Date(result.createdAt).toLocaleString()} · ${question ?? result.status}${result.id === adoptedResult ? ' · 已采用版本' : ''}${result.id === appliedResult ? ' · 已带回' + applicationLabel : ''}`)), working),
            !selectedBatch && version?.question && version.question !== currentRun.question && h('p', { className: cls('reply') }, version.question),
            version?.mode === 'steer' && h('p', { className: cls('muted') }, '包含本轮引导'),
            currentProgress && version && h('p', { className: cls('muted') }, '本轮仍在进行，下面是上次完成的结果。'),
            version && h(ResultOverview, { result: version.result }),
            version ? h(EvidenceCard, { latest: mainlineReference ? mainline?.result : route.result, result: version.result })
              : !batchDispatch && h('p', { className: cls('muted') + ' ' + cls('result-empty') },
                isNativeMainline && selectedBatch ? '这次广播没有已保存的主线参考'
                  : selectedBatch ? '未参与这次广播' : busyRoutes.has(route.phase) ? '等待此窗口的结果' : '此窗口没有已保存的结果'),
            (canOpenVersion || removed) && h('div', { className: mp('actions') + ' ' + cls('result-decision') },
              route.detachedAt && onOpenSession && button('打开会话', () => onOpenSession(route.sessionId), { disabled: working }),
              canContinue && button(continueLabel, () => {
                if (incomplete) { openRoute(route, true, version); return }
                if (returnedToMainline) { openMainline(true); return }
                if (isNativeMainline && !mainlineSelected) { requestAdoption(route); return }
                if (version.result.id !== adoptedResult && !isNativeMainline) { requestAdoption(route, version.result.id); return }
                if (nativeWorkbench) setSelected([route.id])
                openRoute(route, true, version)
              }, { disabled: working,
                'aria-label': `${continueLabel} · ${route.title}`, className: mp('button') + ' ' + mp('button--primary') }),
              continueInWorktree && target && button('新建独立工作树并继续', () => restoreResult(target, true), { disabled: working }),
              canApplyChanges && target && !applied && button(review ? '重新预览' : `预览并带回${applicationLabel}`, () => previewApplication(target), {
                disabled: working, 'aria-expanded': Boolean(review),
              }),
              canBringBack && !canApplyChanges && appendNativeDraft && version?.result.replies.some(reply => reply.trim())
                && button(`把建议带回${applicationLabel}`, () => bringAdvice(route, version.result), { disabled: working }),
              adopting?.routeId === route.id && h('div', { className: cls('continue-current'), role: 'group', 'aria-label': '路线已有新进度' },
                h('span', null, '此结果之后已有新进度。'),
                button('按当前进度继续', () => requestAdoption(route, adopting.resultId, true), { disabled: working }),
                button('取消', () => setAdopting(null), { disabled: working })),
            ),
            (target || versionCwd || adopted?.id === route.id || (nativeWorkbench && route.instruction)) && h('details', { className: cls('result-actions') },
              h('summary', { 'aria-label': route.title + ' 的更多结果操作' }, '更多'),
              nativeWorkbench && route.instruction && h('details', null,
                h('summary', null, '分工要求'), h('p', { className: cls('reply') }, route.instruction)),
              versionCwd && h('details', { className: cls('route-directory') + ' ' + cls('muted') },
                h('summary', null, '路线目录'), h('p', null, h('code', null, versionCwd))),
              h('div', { className: mp('actions') },
                !route.detachedAt && (canOpenVersion || removed) && button('查看对话', () => openRoute(route, true, version), { 'aria-label': '打开 ' + route.title,
                  disabled: Boolean(removed), title: removed ? purged ? '路线目录已永久删除' : '路线目录已回收' : undefined }),
                target && !isNativeMainline && !continueInWorktree && button('从此结果另开', () => restoreResult(target),
                  { disabled: working || !restorable }),
                adopted?.id === route.id && button(isNativeMainline ? '撤销保留' : '撤销采用', unselect, { disabled: working })),
              target && !isNativeMainline && !restorable && !continueInWorktree
                && h('p', { className: cls('muted') }, '此版本缺少可恢复的会话位置或代码快照。'),
            ),
          )
        }),
      ),
    ),
    )
  }
}

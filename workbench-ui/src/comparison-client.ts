import { browserStorage } from './browser-storage.js'
import { loadAdoptionCleanup, remainingAdoptionCleanup, endCleanupItemKey, canSelectEndCleanup, canSelectWindowBranch,
  selectedWindowCleanupItems, chooseWindowCleanupItems, approvedWindowCleanupItems, hasWindowCleanupSelection,
  cleanupItemId, isProjectCleanupEntry, type AdoptionCleanupPlan, type EndComparisonReview, type WindowCleanupReview,
} from './comparison-cleanup-review.js'
import { loadBroadcastAttachments, saveBroadcastAttachments } from './broadcast-attachment-cache.js'
import { prepareBroadcastAttachments, type BroadcastComposerProps, type BroadcastFile } from './broadcast-composer.js'
import type { BroadcastMode } from './host-contract.js'
import { adoptionRoundCandidates, adoptionRoundReady, canCancelComparisonDispatch, comparisonAdoptionEligibility, comparisonAdoptionRoundProgress, hasPreparedRoundBinding, hasRetainedWorktrees, hasWorkbenchCleanupRecovery, hasWorkbenchConversation,
  inheritedWorkspaceReplyEnds, orderedWorkbenchWindowIds, unfinishedComparisonPhases, worktreeDeletionNotice } from '../../workbench-core/src/comparison-types.js'
import type {
  ComparisonMergeRecord, ComparisonIntegrationRecord, ComparisonMergeIntegration, ComparisonChild, ComparisonCleanupItem, ComparisonCleanupPreview, ComparisonDispatch,
  ComparisonAdoptionRoundProgress, ComparisonDismissCleanupItem, ComparisonDismissCleanupResult, ComparisonWindowCleanupProgress,
  ComparisonModel, ComparisonPrepare, ComparisonPreset, ComparisonProject, ComparisonResult,
  ComparisonRoute, ComparisonRun, ComparisonSettings, ComparisonSlot, ComparisonStandaloneStart, ComparisonSummary,
  ComparisonWorkspaceChoice, ProjectCleanupPreview, WorkbenchArchiveFilter, WorkbenchGroup,
} from '../../workbench-core/src/comparison-types.js'
import { layoutIcon } from './layout-icons.js'
import { layoutForPaneCount, PRESETS } from './layout-ui.js'
import { TASK_LAYOUT_CHOICES, type LayoutPresetId, type TaskLayoutChoice } from '../../workbench-core/src/layout.js'
import type { ComparisonGitStatus, ScopedComparisonGitStatus } from '../../workbench-core/src/comparison-git-status.js'
import type { WindowCommitPreview } from '../../workbench-core/src/comparison-window-commit.js'
import type { InitialGitPreview, WorkbenchGitState } from '../../workbench-core/src/comparison-git-setup.js'
import type { IntegrationApplyResult, IntegrationPreview, IntegrationStep } from '../../workbench-core/src/comparison-git-merge.js'
import { BRAND_NAME } from '../../workbench-core/src/brand.js'
import { comparisonPreferences, defaultWorktreePreferences } from '../../workbench-core/src/comparison-settings.js'
import { createComparisonWorktreeControl, type ComparisonWorktreeOptions, type WorktreeDeleteRequest } from './comparison-worktree.js'
import type { PaneLayout } from '../../workbench-core/src/store.js'
import { verifiedTestStatus } from '../../workbench-core/src/test-evidence.js'
import { canForgetWorkbench, createWorkbenchGroupList, lastViewedWorkbench, rememberWorkbench, WORKBENCHES_CHANGED_EVENT } from './workbench-groups.js'
import { createSettingsOverlay } from './settings-overlay.js'
import { createWebChatSitesEditor, readWebChatSettings, saveWebChatSites, type WebChatSite } from './web-chat-settings.js'
import { subscribeToForeground } from './foreground.js'

// Pure helpers, labels and view-model types now live in comparison-client-helpers.ts.
import {
  G, cls, mp, cacheId, broadcastCacheId, modelKey, modelLabel, permissionLabel, routeLabel, runLabel, plainLabels, plainRoutePhase, plainRunPhase, mainlineId, mainlineLabel, mainlineStatus, childStatus, testLabel, resultTestSummary, resultChangeSummary, adoptionLabel, continueHere, bringBackToMainline, mergeThisWindow, mergeWindows, retryable, busyRoutes, resendableBroadcast, cancellableBroadcast, emptyDraft, startupLayout, lastLayoutKey, lastLayout, presentationKey, savedPresentation, clearWorkbenchLocalState, comparisonSections, hasApplicableChanges, nativeCleanupCandidate, shouldRemindCleanup, broadcastBatches, frozenVersions, comparisonRecipients, comparisonAttachmentManifest, matchComparisonAttachments, windowTitles, blankSlot, directorySize, roundChangeCell, nextStepHint,
} from './comparison-client-helpers.js'
import type {
  ReactHost, WorkbenchProps, Services, PaneMenuAction, ToolsMenuAction, AttemptIdentity, ResultTarget, BroadcastAttempt, ApplicationDestination, ApplicationPreview, ApplicationReview, TaskAdoptionPreview, TaskAdoptionReview, SelectionReply, StandaloneStart, WorktreePreparationRequest, GitSetupReview, MergeContinuation, ResizeGitPreview, ResizeReview, DefaultLayout, SettingsPage, ComparisonPresentation, GroupListState,
} from './comparison-client-helpers.js'
import { ComparisonRequestError } from './comparison-client-helpers.js'
import { comparisonWindowTitle, currentWindowRound, hasComparableResult, resultVersions, windowReplyLabel } from './comparison-client-helpers.js'
import type { TaskAdoptionRecovery } from './comparison-client-helpers.js'

const ACTIVE_REFRESH_MS = 2_000
const IDLE_REFRESH_MS = 10_000
const GIT_REFRESH_MS = 12_000
const REFRESH_TIMEOUT_MS = 12_000
const UNCERTAIN_FAST_REFRESH_MS = 90_000
const PREPARING_REFRESH_MS = 300
const PREPARING_FAST_REFRESH_MS = 8_000
const ROUND_PROGRESS_DELAY_MS = 350
const ROUND_PROGRESS_INTERVAL_MS = 600

type RoundPreparation = { runId: string; decisionId: string }

function confirmedRound(run: ComparisonRun, attempt: RoundPreparation) {
  const round = run.adoptionRound
  return run.id === attempt.runId && (run.selection?.decisionId ?? run.selection?.selectedAt) === attempt.decisionId &&
    round?.decisionId === attempt.decisionId ? round : undefined
}

// Polls decode fresh JSON objects even when the workbench has not changed.
function sameSnapshotValue(previous: unknown, next: unknown): boolean {
  if (Object.is(previous, next)) return true
  if (!previous || !next || typeof previous !== 'object' || typeof next !== 'object' ||
      Array.isArray(previous) !== Array.isArray(next)) return false
  const before = previous as Record<string, unknown>
  const after = next as Record<string, unknown>
  const keys = Object.keys(before)
  return keys.length === Object.keys(after).length &&
    keys.every(key => Object.hasOwn(after, key) && sameSnapshotValue(before[key], after[key]))
}

function createVisibleRefresh(read: (signal: AbortSignal) => Promise<void>, blocked: () => boolean,
  intervalMs: number, fastIntervalMs = intervalMs) {
  const controller = new AbortController()
  let reading = false
  let requested = false
  let initialRead = false
  let fastUntil = 0
  let preparingUntil = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let downgrade: ReturnType<typeof setTimeout> | undefined

  async function poll(): Promise<void> {
    if (controller.signal.aborted || reading || blocked() || (!initialRead && !foreground.isActive())) return
    reading = true
    initialRead = false
    requested = false
    const signal = AbortSignal.any
      ? AbortSignal.any([controller.signal, AbortSignal.timeout(REFRESH_TIMEOUT_MS)]) : controller.signal
    try { await read(signal) }
    finally { reading = false; resume() }
  }

  function resume(): void {
    if (requested) void poll()
  }

  function request(initial = false): void {
    // Keep one explicit refresh if a read or a mutation is already in progress.
    initialRead ||= initial
    requested = true
    resume()
  }

  function stopTimers(): void {
    if (timer !== undefined) G.clearInterval(timer)
    if (downgrade !== undefined) G.clearTimeout(downgrade)
    timer = undefined
    downgrade = undefined
  }

  function schedule(): void {
    stopTimers()
    if (controller.signal.aborted || !foreground.isActive()) return
    const time = Date.now()
    const preparing = preparingUntil > time
    const remaining = (preparing ? preparingUntil : fastUntil) - time
    timer = G.setInterval(poll, preparing ? PREPARING_REFRESH_MS : remaining > 0 ? fastIntervalMs : intervalMs)
    if (remaining > 0 && Number.isFinite(remaining)) {
      downgrade = G.setTimeout(schedule, Math.min(remaining, UNCERTAIN_FAST_REFRESH_MS))
    }
  }

  const foreground = subscribeToForeground(() => {
    schedule()
    request()
  }, stopTimers)
  schedule()
  return {
    request, resume, signal: controller.signal,
    setFastUntil(deadline: number, preparationDeadline = 0) {
      if (deadline === fastUntil && preparationDeadline === preparingUntil) return
      fastUntil = deadline
      preparingUntil = preparationDeadline
      schedule()
    },
    dispose() {
      controller.abort()
      foreground.dispose()
      stopTimers()
    },
  }
}

function workbenchFastRefreshUntil(run: ComparisonRun, unconfirmedRoutes: Map<string, number>): number {
  if (run.archivedAt || run.dismissedAt || run.phase === 'cancelled') {
    unconfirmedRoutes.clear()
    return 0
  }
  const mainline = run.mainline
  let active = Boolean((!run.gitSetupRequired && (run.phase === 'preparing' || run.phase === 'waiting_source')) ||
    mainline?.phase === 'running' || mainline?.phase === 'queued' || mainline?.children.some(child => child.active))
  const observedRoutes = new Set<string>()
  let deadline = 0
  for (const route of run.routes) {
    if (route.cleanedAt || route.releasedWorktree) continue
    if (!route.detachedAt && route.phase !== 'uncertain' && route.phase !== 'needs-attachments' &&
        unfinishedComparisonPhases.has(route.phase)) active = true
    let hasUnconfirmedDispatch = false
    for (const dispatch of route.dispatches) {
      if (dispatch.result || !unfinishedComparisonPhases.has(dispatch.phase) || dispatch.phase === 'needs-attachments') continue
      if (dispatch.phase === 'uncertain') {
        hasUnconfirmedDispatch = true
        const since = Date.parse(dispatch.uncertainSince ?? dispatch.createdAt)
        if (Number.isFinite(since)) deadline = Math.max(deadline, since + UNCERTAIN_FAST_REFRESH_MS)
      } else active = true
    }
    if (!route.detachedAt && route.phase === 'uncertain' && !hasUnconfirmedDispatch) {
      // An incomplete record gets one bounded window to recover its dispatch.
      const key = JSON.stringify([run.id, route.id, route.sessionId, route.attempt])
      const since = unconfirmedRoutes.get(key) ?? Date.now()
      observedRoutes.add(key)
      unconfirmedRoutes.set(key, since)
      deadline = Math.max(deadline, since + UNCERTAIN_FAST_REFRESH_MS)
    }
  }
  for (const key of unconfirmedRoutes.keys()) {
    if (!observedRoutes.has(key)) unconfirmedRoutes.delete(key)
  }
  return active ? Infinity : deadline
}

type IntegrationRequest = { ids: string[]; only?: string; merge?: ComparisonMergeIntegration;
  continuationResultId?: string; continueInTarget?: true; adoptionDecisionId?: string }
type IntegrationOpening = { route?: ComparisonRoute; mainlineOnly: boolean }
type MergedWorktreeCleanup = { removed: string[]; kept: { routeId: string; reason: string }[] }
type IntegrationReview = IntegrationRequest & { resolver?: string; requestId?: string; preview?: IntegrationPreview; conflictModel?: string;
  result?: IntegrationApplyResult; legacyReceipt?: ComparisonMergeRecord; error?: string; continuationError?: string; continuationHead?: string;
  continuationCompleted?: boolean; deleteMergedWorktrees?: boolean; cleanup?: MergedWorktreeCleanup;
  pushCopyStatus?: 'copying' | 'copied' | 'failed';
  alternatives?: WindowCleanupReview; optionsOpen?: boolean; cleanupToRecheck?: WindowCleanupReview; opening?: IntegrationOpening;
  empty?: boolean }
type ConflictHandoff = IntegrationRequest & { runId: string; sessionId: string; prompt?: string }
type PaneOrderTarget = { id: string; after: boolean; inline: boolean }
type PaneOrderGesture = { runId: string; id: string; pointerId: number; x: number; y: number; moving: boolean; windowIds: string[] }
type PanePointerEvent = PointerEvent & { currentTarget: HTMLElement }

const PREVIEW_REQUEST_TIMEOUT_MS = 35_000

function withRequestDeadline(signal: AbortSignal, timeout: number): AbortSignal {
  return typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal
}

function paneOrderAfterDrop(windowIds: string[], source: string, target: string, after: boolean): string[] {
  const next = windowIds.filter(id => id !== source)
  next.splice(next.indexOf(target) + Number(after), 0, source)
  return next
}
type CleanupReviewState = ComparisonCleanupPreview & {
  routeIds?: string[]
  projectCwd?: string
  projectTarget?: WorktreeDeleteRequest
  deleteLocalBranch?: boolean
  selectedIds: string[]
  loading?: boolean
  deleting?: boolean
  error?: string
}
type PaneAdoptionReview = {
  key: number
  runId: string
  routeId: string
  sessionId: string
  resultId?: string
  expectedDecisionId?: string | null
  merge: boolean
  checkingMerge?: boolean
  mergePreviewKey?: number
  preview?: IntegrationPreview
  mergeError?: string
  alternatives: WindowCleanupReview
  decisionId?: string
  awaitingMerge?: boolean
  recovery?: AdoptionCleanupPlan
  error?: string
}
// Keep the public surface unchanged for importers of this module.
export { comparisonSections, frozenVersions, comparisonRecipients, comparisonWindowTitle, comparisonAttachmentManifest, matchComparisonAttachments, roundChangeCell, nextStepHint } from './comparison-client-helpers.js'
export type { ComparisonOpenIntent, ComparisonWebReturnView, PaneMenuAction, ToolsMenuAction } from './comparison-client-helpers.js'

/**
 * Whether a history entry may be offered for permanent deletion. Only settled,
 * non-adopted entries qualify; the host (ComparisonService.forgetRun) re-checks
 * every guard and is the authority, so this just avoids offering a doomed action.
 */
export const canForgetEntry = canForgetWorkbench

interface BroadcastDraftState {
  draft: typeof emptyDraft
  recipients: string[] | null
  attempt?: BroadcastAttempt
  sending?: 'registering' | 'delivering'
}

interface BroadcastView {
  isVisible(): boolean
  isCurrent(): boolean
  canOpenResults(): boolean
  publish(run: ComparisonRun): void
}

function broadcastHasDraft({ draft }: BroadcastDraftState): boolean {
  return Boolean(draft.text || draft.files.length)
}

function broadcastDraftLocked({ sending, attempt }: BroadcastDraftState): boolean {
  return sending === 'registering' || Boolean(attempt)
}

function keyForBroadcast({ entry, sourceSessionId, id }: { entry?: 'standalone' | 'task'; sourceSessionId?: string; id: string }): string {
  return JSON.stringify([entry ?? 'task', entry === 'standalone' ? '' : sourceSessionId, id])
}

export function createComparisonWorkbench(React: ReactHost, {
  request, NativeConversation, BroadcastComposer, MarkdownText, Modal, Button, fileUpload, directoryPicker, registerProjectDirectory,
  appendNativeDraft, readNativeDraft, preserveNativeDraft, captureRoundDrafts, restoreRoundDrafts, clearRoundDrafts, discardNativeDraft, openWorkspaceDirectory, canReviewWorkspaceChanges,
  reviewWorkspaceChanges, workbenchArchiving, requireWorkbenchWorktrees, directWorktreeCleanupOnly, workbenchCleanupActions,
  explicitWorkbenchActions, keepOtherWindowsOnAdoption, adoption, prepareConflictsWithGit, webSettingsInWorkbench = true,
  localizeLabel = label => label,
  openSessionMenu, canOpenGroupMenu, openGroupMenu, openPaneMenu, dissolveGroup, onWorkbenchArchived,
}: Services) {
  const h = React.createElement
  const supportsWorkbenchCleanup = Boolean(directWorktreeCleanupOnly || workbenchCleanupActions)
  const ComparisonWorktreeControl = createComparisonWorktreeControl(React, {
    directWorktreeCleanupOnly, createWithDefaults: requireWorkbenchWorktrees,
  })
  const WorkbenchGroupList = createWorkbenchGroupList(React)
  const SettingsOverlay = createSettingsOverlay(React, Modal)
  function SelectionDialog({ children, onClose, title = '采纳窗口', wide = false }: {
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
  /**
   * Irreversible action button. DSH styles its own delete confirmations as an
   * outline button with the error colour; `button-danger` maps the same token
   * so every permanent deletion in the workbench reads the same way.
   */
  function dangerButton(label: string, onClick: () => void, disabled: boolean, className = ''): any {
    const shared = cls('dialog-button') + ' ' + cls('button-danger') + (className ? ' ' + className : '')
    return Button
      ? h(Button, { type: 'button', variant: 'outline', size: 'sm', onClick, disabled, className: shared }, label)
      : button(label, onClick, { className: mp('button') + ' ' + cls('button-danger') + (className ? ' ' + className : ''), disabled })
  }
  const WebChatSitesEditor = createWebChatSitesEditor(React)
  let fileSequence = 0
  let startSequence = 0
  let standaloneAttempt: { payload: string; id: string; request?: Promise<ComparisonRun>; run?: ComparisonRun } | undefined
  const shownGitLaunchNotices = new Set<string>()
  // The host can remount a workbench while a draft or broadcast is in progress.
  const broadcastDrafts = new Map<string, BroadcastDraftState>()
  const broadcastListeners = new Set<(key: string) => void>()
  const emptyBroadcast: BroadcastDraftState = { draft: emptyDraft, recipients: null }

  function updateBroadcast(key: string, change: (previous: BroadcastDraftState) => BroadcastDraftState): void {
    const previous = broadcastDrafts.get(key) ?? emptyBroadcast
    const next = change(previous)
    if (previous === next) return
    if (next.draft.text || next.draft.files.length || next.recipients !== null || next.attempt || next.sending) broadcastDrafts.set(key, next)
    else broadcastDrafts.delete(key)
    for (const listener of broadcastListeners) listener(key)
  }

  function WorkbenchBroadcastComposer({ draftKey, ...props }: Omit<BroadcastComposerProps, 'text' | 'files'> & { draftKey: string }) {
    const readDraft = () => broadcastDrafts.get(draftKey)?.draft ?? emptyDraft
    const [draft, setDraft] = React.useState(readDraft)
    React.useEffect(() => {
      const refresh = (key: string) => {
        if (key === draftKey) setDraft(readDraft())
      }
      broadcastListeners.add(refresh)
      refresh(draftKey)
      return () => { broadcastListeners.delete(refresh) }
    }, [draftKey])
    return h(BroadcastComposer, { ...props, ...draft })
  }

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

  function dialogButton(label: string, onClick: () => void, disabled: boolean, primary = false, outline = false): any {
    const className = mp('button') + (primary ? ' ' + mp('button--primary') : '')
    return Button ? h(Button, { type: 'button', variant: primary ? 'primary' : outline ? 'outline' : 'ghost', size: 'sm', onClick, disabled,
      className: cls('dialog-button') }, label) : button(label, onClick, { className, disabled })
  }

  function WindowCommitDialog({runId, route, close, completed}: {
    runId: string; route: ComparisonRoute; close(): void; completed(): void
  }): any {
    const [preview, setPreview] = React.useState<WindowCommitPreview | undefined>(undefined)
    const [paths, setPaths] = React.useState<string[]>([])
    const [message, setMessage] = React.useState('')
    const [error, setError] = React.useState('')
    const [revision, setRevision] = React.useState(0)
    const [saving, setSaving] = React.useState(false)
    const submitting = React.useRef(false)
    React.useEffect(() => {
      const controller = new AbortController()
      setPreview(undefined)
      setError('')
      void call<WindowCommitPreview>('git.commit.preview', {runId, routeId: route.id}, controller.signal)
        .then(value => {
          if (!controller.signal.aborted) {
            setPreview(value)
            setPaths(value.files.filter(file => file.staged).map(file => file.path))
          }
        }).catch(failure => {
          if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
        })
      return () => controller.abort()
    }, [runId, route.id, route.sessionId, revision])
    const apply = async () => {
      if (submitting.current || !preview || !paths.length || !message.trim()) return
      submitting.current = true
      setSaving(true)
      setError('')
      try {
        await call('git.commit.apply', {runId, routeId: route.id, fingerprint: preview.fingerprint, paths, message})
        completed()
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
        submitting.current = false
        setSaving(false)
      }
    }
    const title = '选择文件并提交'
    const selected = new Set(paths)
    return h(SelectionDialog, {title, onClose: () => { if (!submitting.current) close() }},
      h('div', {className: cls('dialog-frame')},
        h('header', {className: cls('dialog-header')}, h('h2', null, title)),
        h('div', {className: cls('dialog-body')},
          h('p', null, route.title, ' · ', h('code', null, preview?.branch ?? route.branch), preview && ' · ' + preview.head.slice(0, 8)),
          !preview && !error && h('p', {role: 'status'}, '正在检查 Git 改动…'),
          preview && (preview.files.length ? h('ul', {className: cls('selection-list') + ' ' + cls('git-file-list')},
            ...preview.files.map(file => h('li', {key: file.path}, h('label', null,
              h('input', {type: 'checkbox', checked: selected.has(file.path), disabled: saving,
                onChange: (e: any) => setPaths(e.currentTarget.checked ? [...paths, file.path] : paths.filter(p => p !== file.path))}),
              h('code', null, file.path), h('span', {className: cls('muted')}, file.deleted ? '删除' : file.staged ? '暂存版本' : '工作树版本')))))
            : h('p', null, '工作树没有待提交的文件。')),
          !!preview?.files.length && h('label', null, '提交说明', h('input', {type: 'text', value: message, maxLength: 4096,
            disabled: saving, onChange: (e: any) => setMessage(e.currentTarget.value)})),
          error && h('p', {role: 'alert', className: mp('alert')}, error)),
        h('footer', {className: cls('dialog-footer')},
          dialogButton('取消', close, saving),
          error && dialogButton('重新预览', () => setRevision(n => n + 1), saving),
          dialogButton(saving ? '正在提交…' : '提交所选文件', () => { void apply() },
            saving || !preview || !paths.length || !message.trim(), true))))
  }

  function canCommitWindow(route: ComparisonRoute): boolean {
    const allocation = route.allocatedWorktree
    return !!allocation?.linked?.ready && allocation.branch === route.branch && allocation.createdBranch === route.branch &&
      route.repoRoot === allocation.path && !!route.cwd && !route.cleanedAt && !route.purgedAt && !route.releasedWorktree &&
      !route.observedWorkspace && !route.detachedAt && !route.workspaceTransition && !route.implementationPreparation
  }

  function windowSwitchedBranch(route: ComparisonRoute): boolean {
    const allocation = route.allocatedWorktree
    return Boolean(allocation?.createdBranch && route.branch && allocation.path === route.repoRoot &&
      allocation.createdBranch !== route.branch)
  }

  function toolIcon(path: string): any {
    return h('svg', { className: mp('icon'), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: path }))
  }

  function maximizeIcon(maximized: boolean): any {
    return toolIcon(maximized ? 'M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5' : 'M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5')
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
        h('span', { className: cls('muted') }, Object.hasOwn(childStatus, child.status) ? childStatus[child.status]
          : Object.hasOwn(mainlineStatus, child.status) ? mainlineStatus[child.status as keyof typeof mainlineStatus] : child.status)))),
      known === false && h('p', { className: cls('muted') }, '部分子任务状态暂不可用'),
    )
  }

  function ResultOverview({ result, pending }: { result: ComparisonResult; pending?: boolean }): any {
    const tests = resultTestSummary(result)
    return h('div', { className: cls('result-overview') },
      h('div', { className: cls('result-facts'), title: result.files && `累计 ${result.files.length} 个文件` },
        h('span', { className: cls('fact-changed'), role: pending ? 'status' : undefined },
          pending ? '正在核对文件改动…' : resultChangeSummary(result)),
        h('span', { 'data-status': tests.status }, tests.text)))
  }

  function EvidenceCard({ latest, result, collapseReply = false, pending }: {
    latest?: ComparisonResult; result: ComparisonResult; collapseReply?: boolean; pending?: boolean
  }): any {
    const sections = comparisonSections(result.replies)
    const excerpt = collapseReply && (sections?.find(section => section.label === '核心做法')?.text ||
      result.replies.slice().reverse().find(reply => reply.trim()))?.trim().replace(/\s+/g, ' ')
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
      excerpt && h('p', { className: cls('reply-excerpt') },
        excerpt.length > 120 ? excerpt.slice(0, 120) + '…' : excerpt),
      result.note && h('p', { className: cls('muted') }, result.note),
      result.sharedTurn && h('p', { className: cls('muted') }, '此回合包含其他排队消息或引导'),
      sections && h('details', null, h('summary', null, '方案详情'),
        ...sections.map(({ label, text }) => h('div', { key: label }, h('h4', null, localizeLabel(label)), markdown(text)))),
      h('details', { key: result.id, open: !collapseReply, className: cls('result-response') }, h('summary', null, '原始回复'), raw),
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
      !pending && h('details', null, h('summary', null, '本轮改动'),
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
    intent, sourceTitle, onOpen, onExit, onVisibleSession, onVisibleRun, onOpenGroup, onOpenSession,
    onStandaloneRun, onStandalone, onOrdinary, onWeb, onWebSitesSaved,
    SessionProvider, renderFactorySlot, renderToolsTrigger, nativeLinkSidebar,
  }: WorkbenchProps): any {
    const continueHereHint = '沿用原工作目录'
    const bringBackHint = '回原会话，按预览带回回复和未提交改动'
    const mergeOnlyHint = '合入已提交改动，对话留在原处。'
    const continueInMergeTargetLabel = '合入后在目标目录继续'
    const deleteMergedWorktreesLabel = '合入成功后删除已合入的工作树'
    const deleteMergedWorktreesHint = '永久删除通过检查的工作树目录，保留 Git 分支、聊天记录和原项目目录。继续会话时会从原分支重建。'
    const unavailableWorktree = directWorktreeCleanupOnly ? '原工作树不可用' : '工作树已回收'
    const bringBackLabel = '带回原对话'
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
    const [worktreeNamingOpen, setWorktreeNamingOpen] = React.useState(false)
    const [editingTaskPreset, setEditingTaskPreset] = React.useState(false)
    const presetSettingsSection = React.useRef<HTMLElement | null>(null)
    const [settingsPage, setSettingsPage] = React.useState<SettingsPage>('workbench')
    const [settingsLayout, setSettingsLayout] = React.useState<LayoutPresetId>('dual')
    const [editedPresetId, setEditedPresetId] = React.useState('')
    const [settingsError, setSettingsError] = React.useState('')
    const [websiteError, setWebsiteError] = React.useState('')
    const [directoryCheck, setDirectoryCheck] = React.useState<{ label: string; path: string } | null>(null)
    React.useEffect(() => {
      if (settingsPage === 'workbench' && editingTaskPreset) presetSettingsSection.current?.scrollIntoView?.({ block: 'start' })
    }, [settingsPage, editingTaskPreset])
    const [run, setRun] = React.useState<ComparisonRun | null>(null)
    const [runId, setRunId] = React.useState(intent.runId ?? '')
    const runNavigation = React.useRef(0)
    const launchingRunId = React.useRef(intent.entry === 'task' && intent.freshLaunch ? intent.runId : undefined)
    const [gitLaunchNoticeId, setGitLaunchNoticeId] = React.useState<string | undefined>(undefined)
    const gitLaunchNoticeClose = React.useRef<HTMLButtonElement | null>(null)
    const showGitLaunchNotice = gitLaunchNoticeId === runId
    const [history, setHistory] = React.useState<ComparisonSummary[]>([])
    const [historyLoaded, setHistoryLoaded] = React.useState(false)
    const [historyRevision, setHistoryRevision] = React.useState(0)
    const [historyOpen, setHistoryOpen] = React.useState(false)
    const [forgetTarget, setForgetTarget] = React.useState<{ id: string; label: string; broadcastKey: string; error?: string } | null>(null)
    const [windowCleanup, setWindowCleanup] = React.useState<ComparisonWindowCleanupProgress | null>(null)
    const windowCleanupRead = React.useRef<AbortController | null>(null)
    const [endReview, setEndReview] = React.useState<EndComparisonReview | null>(null)
    const [paneAdoption, setPaneAdoption] = React.useState<PaneAdoptionReview | null>(null)
    const paneAdoptionKey = React.useRef(0)
    const adoptionAlternativesRead = React.useRef<AbortController | null>(null)
    React.useEffect(() => () => { adoptionAlternativesRead.current?.abort() }, [runId])
    const adoptionCleanupByRun = React.useRef(new Map<string, AdoptionCleanupPlan | null>())
    const [, refreshAdoptionCleanup] = React.useState(0)
    const [closeDraftReview, setCloseDraftReview] = React.useState(false)
    const [closingWorkbench, setClosingWorkbench] = React.useState(false)

    const [layoutChoiceOverride, setLayoutChoiceOverride] = React.useState<{ runId: string; layout: TaskLayoutChoice } | null>(null)
    const [integration, setIntegration] = React.useState<IntegrationReview | null>(null)
    const [applyingIntegration, setApplyingIntegration] = React.useState(false)
    const [integrationReading, setIntegrationReading] = React.useState(false)
    const integrationRead = React.useRef<AbortController | null>(null)
    const continuationCleanup = React.useRef(new Set<string>())
    const integrationHeading = React.useRef<any>(null)
    const integrationTrigger = React.useRef<any>(null)
    const [groupLists, setGroupLists] = React.useState<Partial<Record<WorkbenchArchiveFilter, GroupListState>>>({})
    const [archiveFilter, setArchiveFilter] = React.useState<WorkbenchArchiveFilter>('active')
    const [groupRevision, setGroupRevision] = React.useState(0)
    const [sourceFiles, setSourceFiles] = React.useState<readonly BroadcastFile[]>([])
    const [workspace, setWorkspace] = React.useState(intent.entry === 'standalone' ? intent.cwd ?? '' : '')
    const [workspaceDraft, setWorkspaceDraft] = React.useState('')
    const [projectOpen, setProjectOpen] = React.useState(false)
    const [projects, setProjects] = React.useState<ComparisonProject[]>([])
    const projectsLoaded = React.useRef(false)
    const projectTrigger = React.useRef<any>(null)
    const projectPopup = React.useRef<any>(null)
    const projectMounted = React.useRef(true)
    React.useEffect(() => {
      projectMounted.current = true
      return () => {
        projectMounted.current = false
        windowCleanupRead.current?.abort()
        const previous = integrationRead.current
        integrationRead.current = null
        previous?.abort()
      }
    }, [])
    const [checkingWorkspace, setCheckingWorkspace] = React.useState(false)
    const autoOpen = React.useRef(standalone && !intent.runId && !intent.cleanupOnly)
    const autoTask = React.useRef<'resume' | 'new' | null>(!standalone && intent.nativeWorkbench && !intent.runId ? 'resume' : null)
    const retryTaskStart = React.useRef<'resume' | 'new'>('resume')
    const skipResume = React.useRef(intent.entry === 'standalone' && Boolean(intent.fresh))
    const preparedOnce = React.useRef(false)
    const [initialPresentation] = React.useState(() => intent.webReturnView ?? savedPresentation(intent.runId))
    const [layout, setLayout] = React.useState<ComparisonPresentation['layout']>(intent.focusRouteId ? 'single' : initialPresentation?.layout ?? 'multiple')
    const [layoutChoice, setLayoutChoice] = React.useState<PaneLayout | undefined>(initialPresentation?.choice)
    const [defaultLayout, setDefaultLayout] = React.useState<DefaultLayout>(initialPresentation?.defaultLayout ?? 'auto')
    const [focused, setFocused] = React.useState(intent.focusRouteId ?? initialPresentation?.focused ?? '')
    const [highlighted, setHighlighted] = React.useState('')
    const tabNavigation = React.useRef(false)
    const [historicalPane, setHistoricalPane] = React.useState<(AttemptIdentity & { routeId: string }) | null>(intent.webReturnView?.historicalPane ?? null)
    const [manuallyFocusedDecision, setManuallyFocusedDecision] = React.useState(initialPresentation?.manuallyFocusedDecision)
    const [roundPreparation, setRoundPreparation] = React.useState<RoundPreparation | null>(null)
    const roundRequest = React.useRef<{ attempt: RoundPreparation; controller: AbortController } | null>(null)
    const [roundRead, setRoundRead] = React.useState<{ attempt: RoundPreparation; progress?: ComparisonAdoptionRoundProgress } | null>(null)
    const [focusRequest, setFocusRequest] = React.useState<{ id: string } | null>(null)
    const [maximized, setMaximized] = React.useState(intent.webReturnView?.maximized ?? false)
    const [tab, setCurrentTab] = React.useState<'conversation' | 'results'>(intent.webReturnView?.tab ?? 'conversation')
    const resultNavigation = React.useRef(0)
    const [broadcastAttention, setBroadcastAttention] = React.useState<string | undefined>(undefined)
    function setTab(next: typeof tab): void {
      resultNavigation.current++
      setCurrentTab(next)
    }
    const [, setBroadcastRevision] = React.useState(0)
    const broadcastKey = keyForBroadcast({ entry: intent.entry, sourceSessionId, id: runId })
    const broadcast = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast
    const { recipients: selected, sending, attempt: unconfirmedBroadcast } = broadcast
    const broadcasting = Boolean(sending)

    function setSelected(recipients: string[]): void {
      updateBroadcast(broadcastKey, previous => ({ ...previous, recipients }))
    }

    React.useEffect(() => {
      if (!runId) return
      let observed = broadcast
      const refresh = (key: string) => {
        if (key !== broadcastKey) return
        const next = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast
        const changed = next.recipients !== observed.recipients || next.sending !== observed.sending ||
          next.attempt !== observed.attempt || broadcastHasDraft(next) !== broadcastHasDraft(observed)
        observed = next
        if (changed) setBroadcastRevision(previous => previous + 1)
      }
      broadcastListeners.add(refresh)
      refresh(broadcastKey)
      return () => { broadcastListeners.delete(refresh) }
    }, [broadcastKey])
    const composerCollapseKey = 'dsh-comparison:composer-collapsed'
    const [composerCollapsed, setComposerCollapsed] = React.useState(() => {
      try { return browserStorage()?.getItem(composerCollapseKey) === '1' } catch { return false }
    })
    const toggleComposer = () => setComposerCollapsed((previous) => {
      const next = !previous
      try { browserStorage()?.setItem(composerCollapseKey, next ? '1' : '0') } catch {}
      return next
    })
    const [gitStatus, setGitStatus] = React.useState<{ runId: string; sessions: Record<string, ComparisonGitStatus> } | null>(null)
    const gitReads = React.useRef({ sequence: 0, full: 0, scoped: new Map<string, number>() })
    const [gitStatusRevision, setGitStatusRevision] = React.useState(0)
    const [resizeReview, setResizeReview] = React.useState<ResizeReview | null>(null)
    const [versions, setVersions] = React.useState<Record<string, string>>(intent.webReturnView?.versions ?? {})
    const [broadcastId, setBroadcastId] = React.useState<string | null>(intent.webReturnView?.broadcastId ?? null)
    const [broadcastHistoryOpen, setBroadcastHistoryOpen] = React.useState(false)
    const [application, setApplication] = React.useState<ApplicationReview | null>(null)
    const applicationPreviewRead = React.useRef<AbortController | null>(null)
    React.useEffect(() => {
      setApplication(null)
      return cancelApplicationPreviewRead
    }, [runId, tab])
    const applicationDraft = React.useRef<{ runId: string; sessionId: string; text: string; verification?: boolean; conflict?: boolean; destination?: string } | null>(null)
    const [cleanup, setCleanup] = React.useState<CleanupReviewState | null>(null)
    const cleanupPreviewRead = React.useRef<AbortController | null>(null)
    React.useEffect(() => () => { cleanupPreviewRead.current?.abort() }, [runId])
    const [purging, setPurging] = React.useState<{ item: ComparisonCleanupItem; deleteBranch: boolean } | null>(null)
    const [resultNotice, setResultNotice] = React.useState<{ text: string; temporary?: boolean } | null>(null)
    const resultStatus = resultNotice?.text ?? ''
    const setResultStatus = (text: string) => setResultNotice(text ? { text } : null)
    const [taskAdoption, setTaskAdoption] = React.useState<TaskAdoptionReview | null>(null)
    const taskAdoptionRead = React.useRef<AbortController | null>(null)
    React.useEffect(() => () => { taskAdoptionRead.current?.abort() }, [runId])
    const [adopting, setAdopting] = React.useState<{ routeId: string; resultId?: string } | null>(null)
    const [commitWindow, setCommitWindow] = React.useState<{runId: string; route: ComparisonRoute} | null>(null)
    const [gitSetup, setGitSetup] = React.useState<GitSetupReview | null>(null)
    const gitSetupVersion = React.useRef(0)
    React.useEffect(() => () => { gitSetupVersion.current++ }, [])

    const [conflictHandoff, setConflictHandoff] = React.useState<ConflictHandoff | null>(null)
    React.useEffect(() => {
      if (!runId) return
      try {
        const raw = browserStorage()?.getItem('dsh-multipane:merge-conflict:' + runId)
        if (raw) {
          const saved = JSON.parse(raw) as ConflictHandoff
          if (saved.runId === runId && Array.isArray(saved.ids) && saved.sessionId) setConflictHandoff(saved)
        }
      } catch {}
    }, [runId])
    const [attachmentProgress, setAttachmentProgress] = React.useState<{ completed: number; total: number } | undefined>(undefined)
    const [uploadErrors, setUploadErrors] = React.useState<Record<string, string>>({})
    const [worktreeResumeErrors, setWorktreeResumeErrors] = React.useState<Record<string, string>>({})
    const [error, setError] = React.useState('')
    const [pollError, setPollError] = React.useState('')
    const [draftRecovery, setDraftRecovery] = React.useState<{ runId: string; sessionId: string; message: string } | null>(null)
    const [working, setWorking] = React.useState(false)
    const [reload, setReload] = React.useState(0)
    const busy = React.useRef(false)
    const cleanupPreview = integration?.preview
    const cleanupRoute = integration?.only
    const cleanupToRecheck = integration?.cleanupToRecheck
    const optionalCleanup = !working && !integration?.result && !integration?.error && cleanupPreview?.target.head &&
      (!directWorktreeCleanupOnly || (cleanupPreview.canApply && (integration?.optionsOpen || cleanupToRecheck))) &&
      !integration?.alternatives?.items && !integration?.alternatives?.error ? integration?.alternatives : undefined
    React.useEffect(() => {
      if (!optionalCleanup || !cleanupRoute || !cleanupPreview) return
      const controller = new AbortController()
      const update = (alternatives: WindowCleanupReview) => {
        if (controller.signal.aborted || busy.current) return
        setIntegration(current => current?.preview === cleanupPreview && current.alternatives === optionalCleanup && !current.result
          ? { ...current, alternatives, cleanupToRecheck: undefined } : current)
      }
      void call<{ items: ComparisonDismissCleanupItem[] }>('git.integration.alternatives.preview',
        { runId, routeId: cleanupRoute, targetHead: cleanupPreview.target.head },
        withRequestDeadline(controller.signal, PREVIEW_REQUEST_TIMEOUT_MS)).then(({ items }) => {
        if (!Array.isArray(items) || items.some(item => item.routeId === cleanupRoute)) {
          throw new Error('宿主未返回有效的其他窗口清单。')
        }
        const approvals = new Map(cleanupToRecheck ? selectedWindowCleanupItems(cleanupToRecheck)
          .map(item => [endCleanupItemKey(item), item]) : [])
        const approvedKeys = items.filter(item => {
          const approved = approvals.get(endCleanupItemKey(item))
          return canSelectEndCleanup(item) && approved && approved.fingerprint === item.fingerprint &&
            approved.branchFingerprint === item.branchFingerprint && approved.canDeleteBranch === item.canDeleteBranch
        }).map(endCleanupItemKey)
        update({ items, selections: new Set(approvedKeys), ...(optionalCleanup.branchSelections && {
          branchSelections: new Set(approvedKeys.filter(key => cleanupToRecheck?.branchSelections?.has(key))) }) })
      }).catch(failure => update({ ...optionalCleanup, error: `暂时无法核对其他窗口。${errorText(failure)}` }))
      return () => controller.abort()
    }, [runId, cleanupRoute, cleanupPreview, optionalCleanup, cleanupToRecheck])
    const snapshotRefresh = React.useRef<ReturnType<typeof createVisibleRefresh> | null>(null)
    const gitRefresh = React.useRef<ReturnType<typeof createVisibleRefresh> | null>(null)
    const lastTab = React.useRef(tab)
    const paneGrid = React.useRef<HTMLDivElement | null>(null)
    const paneOrderGesture = React.useRef<PaneOrderGesture | null>(null)
    const [paneOrderDrag, setPaneOrderDrag] = React.useState<{ id: string; target?: PaneOrderTarget } | null>(null)
    const requestVersion = React.useRef(0)
    const startAttempt = React.useRef<{ payload: string; id: string } | null>(null)
    const [retryAttachmentTarget, setRetryAttachmentTarget] = React.useState<string | undefined>(undefined)
    const continueOnOpen = React.useRef(Boolean(intent.continueRoute))
    const resultHeading = React.useRef<any>(null)

    const applicationHeading = React.useRef<any>(null)
    const applicationTrigger = React.useRef<any>(null)
    const cleanupHeading = React.useRef<any>(null)
    const workbenchHeading = React.useRef<HTMLHeadingElement | null>(null)
    const resultGrid = React.useRef<HTMLDivElement | null>(null)
    const toolsMenu = React.useRef<any>(null)
    const windowMenu = React.useRef<HTMLDetailsElement | null>(null)
    const detachedMenu = React.useRef<HTMLDetailsElement | null>(null)
    React.useEffect(() => {
      const owner = G.document
      if (!owner?.addEventListener) return
      const dismiss = (event: any) => {
        for (const menu of [toolsMenu.current, windowMenu.current, detachedMenu.current]) {
          if (!menu?.open) continue
          if (event.type === 'pointerdown' && !menu.contains(event.target)) menu.open = false
          if (event.type === 'keydown' && event.key === 'Escape' && menu.contains(event.target)) {
            menu.open = false
            menu.querySelector('summary')?.focus()
            event.stopPropagation()
          }
        }
      }
      owner.addEventListener('pointerdown', dismiss, true)
      owner.addEventListener('keydown', dismiss, true)
      return () => { owner.removeEventListener('pointerdown', dismiss, true); owner.removeEventListener('keydown', dismiss, true) }
    }, [])
    const seenUploads = React.useRef(new Set<string>())
    const panes = React.useRef(new Map<string, any>())
    const currentRun = run?.id === runId ? { ...run, routes: windowTitles(run.routes) } : null
    const batches = currentRun ? broadcastBatches(currentRun) : []
    const recentBatch = batches[0]
    const replyRound = currentRun && currentWindowRound(currentRun, recentBatch)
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
    const groups = groupLists.active?.scope === groupScope ? groupLists.active : null
    const visibleGroups = groupLists[archiveFilter]?.scope === groupScope ? groupLists[archiveFilter] : null
    const groupedHistory = supportsGroups && groups?.status !== 'unsupported'
    const needsLegacyHistory = (historyOpen && !groupedHistory) || Boolean(
      !explicitWorkbenchActions && standalone && !runId && prepare && !prepare.nativeWorkbench && !skipResume.current &&
      comparisonPreferences(prepare.settings).startupBehavior === 'resume')
    const currentGroup = (groups?.status === 'ready' ? groups.groups.find(group => group.id === runId) : undefined)
      ?? (visibleGroups?.status === 'ready' ? visibleGroups.groups.find(group => group.id === runId) : undefined)
    const currentProjectPath = currentRun?.sourceCwd ?? currentGroup?.sourceCwd ??
      (runId ? history.find(entry => entry.id === runId)?.sourceCwd ?? (standalone ? workspace || undefined : undefined) : undefined)
    const conversationStarted = currentRun ? hasWorkbenchConversation(currentRun) : false
    const mainline = currentRun?.mainline
    const unconfirmedRoutes = React.useRef(new Map<string, number>())
    const unconfirmedBroadcastSince = unconfirmedBroadcast?.uncertainSince
    const gitScope = currentRun && (tab === 'conversation' || currentRun.mergeTarget) ? JSON.stringify([
      currentRun.mergeTarget?.cwd, currentRun.mergeTarget?.branch, currentRun.integrations?.length,
      mainline?.sessionId, mainline?.cwd, mainline?.phase === 'unavailable', mainline?.result?.id,
      currentRun.routes.filter(route => !route.detachedAt).map(route => [
        route.sessionId, route.cwd, route.repoRoot, route.branch, Boolean(route.cleanedAt), Boolean(route.releasedWorktree), route.result?.id,
      ]),
    ]) : undefined
    const nativeMainlineRoute = currentRun?.nativeWorkbench && !standalone
      ? currentRun.routes.find(route => route.id === mainlineId && route.sessionId === sourceSessionId)
      : undefined
    const firstWindow = standalone ? currentRun?.routes[0] : undefined
    const applicationLabel = firstWindow?.title ?? mainlineLabel()
    const applicationDestination: ApplicationDestination | undefined = standalone
      ? firstWindow?.sessionId && !firstWindow.cleanedAt && !firstWindow.detachedAt && firstWindow.cwd === currentRun?.sourceCwd
        ? { sessionId: firstWindow.sessionId, route: firstWindow } : undefined
      : mainline && sourceSessionId ? { sessionId: sourceSessionId } : undefined
    const hasMainline = !standalone && (!currentRun || Boolean(mainline && !nativeMainlineRoute))
    const legacyTask = Boolean(currentRun && !standalone && !currentRun.nativeWorkbench)
    const openRoutes = currentRun?.routes.filter((route) => !route.cleanedAt && !route.detachedAt) ?? []
    const singleConversation = layout === 'single' || openRoutes.length + Number(hasMainline) === 1
    const detachedRoutes = currentRun?.routes.filter(route => route.detachedAt && route.cwd && !route.purgedAt) ?? []
    const detachedActiveCount = detachedRoutes.filter(route => !route.cleanedAt && plainRoutePhase(route.phase) === 'running').length
    const archiveRollbackPending = Boolean(currentRun?.workbenchArchiveRollback?.length)
    const workbenchReadOnly = Boolean(currentRun?.archivedAt || archiveRollbackPending || currentRun?.workbenchDeletion)
    const showDetachedWindows = detachedRoutes.length > 0 && !workbenchReadOnly
    const canManageWindows = Boolean(currentRun && !currentRun.restoration && !currentRun.dismissedAt && !currentRun.gitSetupRequired &&
      !workbenchReadOnly &&
      currentRun.sourceAtSeq !== undefined && ['ready', 'running'].includes(currentRun.phase))
    const routesById = new Map(openRoutes.map(route => [route.id, route]))
    const displayedWindowIds = orderedWorkbenchWindowIds(currentRun?.windowOrder, [...routesById.keys()])
    const displayedRoutes = displayedWindowIds.map(id => routesById.get(id)!)
    const focusedHistory = layout === 'single' && focused === intent.focusRouteId && currentRun?.id === intent.runId
      ? currentRun?.routes.find(route => route.id === focused && route.releasedWorktree) : undefined
    const visibleRoutes = focusedHistory ? [focusedHistory] : displayedRoutes
    const canOrderWindows = canManageWindows && currentRun?.nativeWorkbench === true && !currentRun.archivedAt &&
      !currentRun.workbenchDeletion && !archiveRollbackPending && tab === 'conversation' && !singleConversation &&
      visibleRoutes.length > 1
    const showMainline = hasMainline
    const gitStatusFor = (sessionId?: string) => sessionId && gitStatus?.runId === runId ? gitStatus.sessions[sessionId] : undefined
    const gitFor = (sessionId?: string) => {
      const status = gitStatusFor(sessionId)
      return status?.unavailable ? undefined : status
    }
    const mainlineSelected = currentRun?.selection?.routeId === mainlineId
    const sourceBusy = Boolean(prepare?.source.active || prepare?.source.children?.some((child) => child.active))
    const mainlineBusy = mainline ? mainline.phase === 'running' || mainline.phase === 'queued' || mainline.children.some(child => child.active) : sourceBusy
    const repliesPending = broadcasting || unconfirmedBroadcast || openRoutes.some(route => {
      if (!replyRound) return busyRoutes.has(route.phase)
      const phase = replyRound.dispatches.get(route.id)?.phase
      return phase !== undefined && (busyRoutes.has(phase) || phase === 'uncertain')
    }) ||
      ((showMainline || nativeMainlineRoute) && mainlineBusy)
    const nativePaneMenu = Boolean(openPaneMenu && canOpenGroupMenu?.())
    const reviewPaneAdoption = Boolean(adoption?.reviewBeforeAdoption && !legacyTask)
    const versionedPaneAdoption = Boolean(adoption?.versionedResults && !legacyTask)
    const adopted = currentRun?.routes.find((route) => route.id === currentRun.selection?.routeId)
    const implementationDecisionId = currentRun?.selection?.decisionId ?? currentRun?.selection?.selectedAt
    const roundDecisionId = adoption?.isolateNextRound && currentRun?.nativeWorkbench && !workbenchReadOnly &&
      !currentRun.dismissedAt && openRoutes.some(route => route.id !== mainlineId) ? implementationDecisionId : undefined
    const visibleRoundDecision = React.useRef(roundDecisionId)
    visibleRoundDecision.current = roundDecisionId
    const currentRound = roundDecisionId && currentRun?.adoptionRound?.decisionId === roundDecisionId ? currentRun.adoptionRound : undefined
    const roundReady = Boolean(currentRound && currentRun && adoptionRoundReady(currentRun, currentRound))
    const preparedRound = roundReady ? currentRound : undefined
    const partialRound = currentRound && !roundReady ? currentRound : undefined
    const preparingRound = roundPreparation?.runId === runId && roundPreparation.decisionId === roundDecisionId
    const visibleRoundRead = preparingRound && roundRead?.attempt === roundPreparation ? roundRead : undefined
    const roundProgress = visibleRoundRead?.progress ?? (partialRound && currentRun
      ? comparisonAdoptionRoundProgress(currentRun, partialRound.decisionId) : undefined)
    const activeRoundRoute = roundProgress?.activeRoute
    const roundWindowTitle = (window: Pick<ComparisonRoute, 'id' | 'title' | 'generatedTitle'>) => {
      const index = currentRun?.routes.findIndex(route => route.id === window.id) ?? -1
      return index < 0 ? window.title : comparisonWindowTitle(window.title, index)
    }
    const roundStatus = activeRoundRoute ? `正在准备「${roundWindowTitle(activeRoundRoute)}」…`
      : visibleRoundRead && !roundProgress?.ready ? '正在准备新一轮…' : undefined
    const waitingRoundTitles = currentRun && roundProgress && adoptionRoundCandidates(currentRun).filter(route =>
      roundProgress.waitingRoutes?.some(waiting => waiting.id === route.id) ||
      (partialRound && !hasPreparedRoundBinding(partialRound, route) && busyRoutes.has(route.phase) &&
        route.id !== activeRoundRoute?.id)).map(roundWindowTitle).join('、')
    const countedRound = roundProgress && roundProgress.total > 0 ? roundProgress : undefined
    const showRoundProgress = Boolean(roundStatus || countedRound)
    React.useEffect(() => () => {
      const request = roundRequest.current
      if (request?.attempt.runId === runId && request.attempt.decisionId === roundDecisionId) {
        request.controller.abort()
      }
    }, [runId, roundDecisionId])
    const storedAdoptionCleanup = currentAdoptionCleanup()
    const pendingAdoptionCleanup = storedAdoptionCleanup?.routeId === adopted?.id &&
      storedAdoptionCleanup?.decisionId === implementationDecisionId ? storedAdoptionCleanup : undefined
    const implementation = adopted?.dispatches.filter(dispatch => dispatch.purpose === 'implementation' &&
      (dispatch.implementationDecisionId ? dispatch.implementationDecisionId === implementationDecisionId
        : Boolean(currentRun?.selection && dispatch.createdAt >= currentRun.selection.selectedAt))).at(-1)
    const adoptedSessionId = currentRun?.selection?.sessionId ?? adopted?.sessionId
    const pendingMergeReceipts = [...currentRun?.merges ?? [], ...currentRun?.integrations ?? []]
      .filter(canRecoverMergeContinuation)
      .sort((left, right) => (('at' in right ? right.at : right.startedAt) ?? '').localeCompare(
        ('at' in left ? left.at : left.startedAt) ?? ''))
    const pendingMergeReceipt = pendingMergeReceipts[0]
    const shownReceiptIds = [currentRun?.merges?.at(-1)?.id, currentRun?.integrations?.at(-1)?.id, pendingMergeReceipt?.id]
    const olderMergeReceipts = [...currentRun?.merges ?? [], ...currentRun?.integrations ?? []]
      .filter(receipt => !shownReceiptIds.includes(receipt.id))
      .sort((left, right) => ('at' in right ? right.at : right.startedAt).localeCompare('at' in left ? left.at : left.startedAt))
    const adoptedAttempt = adoptedSessionId !== adopted?.sessionId
      ? adopted?.priorAttempts?.find((attempt) => attempt.sessionId === adoptedSessionId) : undefined
    const focusedRoute = visibleRoutes.find((route) => route.id === focused)
    const adoptedVisibleRoute = visibleRoutes.find(route => route.id === currentRun?.selection?.routeId)
    const activePaneId = showMainline && focused === mainlineId ? mainlineId
      : focusedRoute?.id ?? adoptedVisibleRoute?.id ?? (showMainline ? mainlineId : visibleRoutes[0]?.id)
    const activeRoute = visibleRoutes.find((route) => route.id === activePaneId)
    const historicalAttempt = activeRoute?.id === historicalPane?.routeId
      ? activeRoute?.priorAttempts?.find((attempt) => attempt.sessionId === historicalPane?.sessionId) : undefined
    const visibleAttempt = historicalAttempt ?? activeRoute
    const visibleSessionId = activePaneId === mainlineId ? sourceSessionId
      : visibleAttempt?.cwd && !visibleAttempt.cleanedAt ? visibleAttempt.sessionId : undefined
    const preparingWindows = Boolean(currentRun?.nativeWorkbench && currentRun.phase === 'preparing' && !currentRun.gitSetupRequired)
    const preparingToolQuestion = Boolean(preparingWindows && currentRun?.trigger === 'tool' && currentRun.question &&
      !currentRun.routes.some(route => route.additionRequestId))
    const recipients = currentRun ? comparisonRecipients(currentRun, null, !singleConversation)
      .filter(route => !roundDecisionId || route.id !== mainlineId) : []
    const composerAvailable = !workbenchReadOnly && !singleConversation && !historicalPane && recipients.length > 0
    const defaultRecipients = preparedRound ? recipients : currentRun?.selection ? recipients.filter(route => route.id === currentRun.selection?.routeId)
      : nativeMainlineRoute && currentRun?.startFrom === 'after-team' ? recipients.filter(route => route.id !== mainlineId) : recipients
    const selectedIds = selected === null ? defaultRecipients.map(route => route.id)
      : recipients.filter(route => selected.includes(route.id)).map(route => route.id)

    const pendingLayout = currentRun?.pendingLayout === 'hexa' && currentRun.routes.length === 5 ? 'five' : currentRun?.pendingLayout
    const layoutConfirmChoice = (layoutChoiceOverride?.runId === runId ? layoutChoiceOverride.layout : pendingLayout) ?? 'dual'

    React.useEffect(() => {
      if (currentRun?.dismissedAt) updateBroadcast(broadcastKey, () => emptyBroadcast)
    }, [currentRun?.dismissedAt, broadcastKey])

    React.useEffect(() => {
      if (!currentRun || currentRun.id !== launchingRunId.current || !['ready', 'running'].includes(currentRun.phase)) return
      launchingRunId.current = undefined
      if (!currentRun.gitWarning || currentRun.chatOnly || currentRun.dismissedAt || shownGitLaunchNotices.has(currentRun.id)) return
      shownGitLaunchNotices.add(currentRun.id)
      setGitLaunchNoticeId(currentRun.id)
    }, [currentRun?.id, currentRun?.phase, currentRun?.gitWarning, currentRun?.chatOnly, currentRun?.dismissedAt])

    function dismissGitLaunchNotice(): void {
      const close = gitLaunchNoticeClose.current
      if (close && G.document?.activeElement === close) workbenchHeading.current?.focus({ preventScroll: true })
      setGitLaunchNoticeId(undefined)
    }

    React.useEffect(() => {
      if (!gitLaunchNoticeId) return
      const timer = setTimeout(dismissGitLaunchNotice, 7000)
      return () => clearTimeout(timer)
    }, [gitLaunchNoticeId])

    React.useEffect(() => {
      if (!resultNotice?.temporary) return
      const timer = setTimeout(() => setResultNotice(current => current === resultNotice ? null : current), 4000)
      return () => clearTimeout(timer)
    }, [resultNotice])

    React.useEffect(() => {
      if (!standalone || !currentRun?.nativeWorkbench || !currentRun.layout || currentRun.phase === 'cancelled' ||
          currentRun.dismissedAt || !openRoutes.length) return
      const preset = layoutForPaneCount(undefined, openRoutes.length).id
      try { browserStorage()?.setItem(lastLayoutKey(currentRun.sourceCwd), preset) } catch {}
    }, [standalone, currentRun?.layout, currentRun?.id, currentRun?.phase, currentRun?.dismissedAt, currentRun?.nativeWorkbench, currentRun?.sourceCwd, openRoutes.length])

    React.useEffect(() => {
      if (!runId || !gitScope) return
      const refresh = createVisibleRefresh(async signal => {
        const version = requestVersion.current
        const sequence = ++gitReads.current.sequence
        try {
          const sessions = await call<Record<string, ComparisonGitStatus>>('git.status', { runId, activeOnly: true }, signal)
          if (!signal.aborted && version === requestVersion.current) {
            publishGitPoll(sequence, sessions)
          }
        } catch {
          if (!refresh.signal.aborted && version === requestVersion.current) {
            const expected = currentRun?.routes.filter(route => route.cwd && !route.cleanedAt && !route.releasedWorktree &&
              !route.detachedAt && (route.branch || currentRun.mergeTarget)).map(route => route.sessionId) ?? []
            if (mainline?.sessionId && mainline.phase !== 'unavailable' && (mainline.branch || currentRun?.mergeTarget)) expected.push(mainline.sessionId)
            const unavailable: ComparisonGitStatus = {unavailable: true}
            const sessions = Object.fromEntries(expected.map(id => [id, unavailable]))
            publishGitPoll(sequence, sessions)
          }
        }
      }, () => busy.current, GIT_REFRESH_MS)
      gitRefresh.current = refresh
      refresh.request()
      return () => {
        gitRefresh.current = null
        refresh.dispose()
      }
    }, [runId, gitScope, gitStatusRevision])

    React.useEffect(() => {
      if (!currentRun?.id) return
      const value: ComparisonPresentation = { layout, choice: layoutChoice, defaultLayout, focused: focused || undefined, manuallyFocusedDecision }
      try { browserStorage()?.setItem(presentationKey(currentRun.id), JSON.stringify(value)) } catch {}
    }, [currentRun?.id, layout, layoutChoice, defaultLayout, focused, manuallyFocusedDecision])

    React.useEffect(() => {
      if (currentRun && (conversationStarted || currentGroup) && !currentRun.archivedAt && !currentGroup?.archivedAt &&
        !currentRun.dismissedAt && currentRun.phase !== 'cancelled') {
        rememberWorkbench(currentRun.sourceCwd, currentRun.id)
      }
    }, [currentRun?.id, currentRun?.sourceCwd, currentRun?.archivedAt, currentRun?.dismissedAt, currentRun?.phase,
      conversationStarted, currentGroup?.id, currentGroup?.archivedAt])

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

    function transferRoundDrafts(operation: () => void): void {
      try { operation() }
      catch (failure) {
        if (failure && typeof failure === 'object' && 'sessionId' in failure && typeof failure.sessionId === 'string') {
          const issue = { runId, sessionId: failure.sessionId, message: errorText(failure) }
          setDraftRecovery(previous => previous?.runId === runId && previous.sessionId === issue.sessionId &&
            previous.message === issue.message ? previous : issue)
        }
        throw failure
      }
    }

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

    async function mutate(operation: () => Promise<void>, onError = (failure: unknown) => setError(errorText(failure)),
      signal?: AbortSignal): Promise<void> {
      if (busy.current || signal?.aborted) return
      busy.current = true
      requestVersion.current++
      setWorking(true)
      setError('')
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        signal?.removeEventListener('abort', finish)
        busy.current = false
        if (!projectMounted.current) return
        setWorking(false)
        snapshotRefresh.current?.resume()
        gitRefresh.current?.resume()
      }
      signal?.addEventListener('abort', finish, { once: true })
      try { await operation() }
      catch (failure) { if (!signal?.aborted) onError(failure) }
      finally { finish() }
    }

    function publishGitPoll(sequence: number, sessions: Record<string, ComparisonGitStatus>): void {
      const reads = gitReads.current
      if (sequence < reads.full) return
      reads.full = sequence
      const newerScopes = [...reads.scoped].filter(([, scoped]) => scoped > sequence)
      reads.scoped = new Map(newerScopes)
      setGitStatus(previous => {
        const next = { ...sessions }
        if (previous?.runId === runId) {
          for (const [id] of newerScopes) {
            if (previous.sessions[id]) next[id] = previous.sessions[id]
          }
          if (sameSnapshotValue(previous.sessions, next)) return previous
        }
        return { runId, sessions: next }
      })
    }

    function invalidateGitStatus(): void {
      gitReads.current.scoped.clear()
      setGitStatus(null)
      setGitStatusRevision(revision => revision + 1)
    }

    function closeWorkbench(action?: 'keep' | 'discard'): void {
      if (busy.current) return
      if (!readNativeDraft || !currentRun?.nativeWorkbench || hasWorkbenchConversation(currentRun)) {
        onExit()
        return
      }
      const nativeDrafts = currentRun.routes.filter(route => route.sessionId.startsWith(`session-comparison-${route.id}-`))
        .map(route => ({sessionId: route.sessionId, draft: readNativeDraft(route.sessionId)}))
      const currentBroadcast = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast
      const unsettled = Boolean(currentBroadcast.sending || currentBroadcast.attempt) || nativeDrafts.some(item => item.draft === 'busy')
      const hasDraft = broadcastHasDraft(currentBroadcast) || nativeDrafts.some(item => item.draft === 'present')
      if (!action && hasDraft && !unsettled) {
        setCloseDraftReview(true)
        return
      }
      const keep = action === 'keep' || unsettled || nativeDrafts.some(item => item.draft === 'unknown') ||
        (action === 'discard' && nativeDrafts.filter(item => item.draft === 'present')
          .some(item => discardNativeDraft?.(item.sessionId) !== true))
      if (keep && nativeDrafts.some(item => item.draft !== 'empty' && preserveNativeDraft?.(item.sessionId) === false)) {
        setCloseDraftReview(false)
        setError('暂时无法保留草稿。请处理草稿后再关闭工作台。')
        return
      }
      if (action === 'discard' && !unsettled) {
        updateBroadcast(broadcastKey, previous => ({ ...previous, draft: emptyDraft }))
      }
      setCloseDraftReview(false)
      setClosingWorkbench(true)
      void mutate(async () => {
        const result = await call<{status: 'removed' | 'retained'}>('workbench.close', {
          runId, sessionIds: currentRun.routes.map(route => route.sessionId), ...(keep ? {keep: true} : {}),
        })
        if (result.status === 'removed') {
          broadcastDrafts.delete(broadcastKey)
          if (standaloneAttempt?.run?.id === runId) standaloneAttempt = undefined
          onStandaloneRun?.('')
        }
        onExit()
      }, failure => {
        setClosingWorkbench(false)
        setError(errorText(failure))
      })
    }

    function cancelWorkbenchPreparation(): void {
      if (!currentRun || currentRun.preparationCancelRequested) return
      void mutate(async () => setRun(await call('cancel', { runId,
        ...(currentRun.nativeWorkbench && { preparationOnly: true }) })))
    }

    function savePaneOrder(id: string, target: PaneOrderTarget, expectedWindowIds: string[], focus?: HTMLElement): void {
      if (!canOrderWindows || busy.current || !expectedWindowIds.includes(target.id)) return
      const windowIds = paneOrderAfterDrop(expectedWindowIds, id, target.id, target.after)
      if (windowIds.every((windowId, index) => windowId === expectedWindowIds[index])) return
      void mutate(async () => {
        setRun(await call<ComparisonRun>('workbench.window.order', { runId, windowIds, expectedWindowIds }))
        if (focus) G.requestAnimationFrame?.(() => focus.isConnected && focus.focus({ preventScroll: true }))
      }, failure => {
        setError(errorText(failure))
        if (failure instanceof ComparisonRequestError && failure.code === 'stale') setReload(previous => previous + 1)
      })
    }

    function paneOrderTarget(source: string, x: number, y: number): PaneOrderTarget | undefined {
      const grid = paneGrid.current?.getBoundingClientRect()
      if (!grid || x < grid.left || x > grid.right || y < grid.top || y > grid.bottom) return
      const boxes = visibleRoutes.flatMap(route => {
        const box = panes.current.get(route.id)?.getBoundingClientRect() as DOMRect | undefined
        return box?.width && box.height ? [{ id: route.id, box }] : []
      })
      let nearest: typeof boxes[number] | undefined
      let distance = Infinity
      for (const candidate of boxes) {
        const { box } = candidate
        const dx = Math.max(box.left - x, x - box.right, 0)
        const dy = Math.max(box.top - y, y - box.bottom, 0)
        const nextDistance = dx * dx + dy * dy
        if (nextDistance < distance) { distance = nextDistance; nearest = candidate }
      }
      if (!nearest || nearest.id === source) return
      const { id, box } = nearest
      const inline = boxes.some(other => other.id !== id && Math.abs(other.box.top - box.top) < 2)
      const after = inline ? x > (box.left + box.right) / 2 : y > (box.top + box.bottom) / 2
      return { id, inline, after }
    }

    function clearPaneOrderGesture(): void {
      paneOrderGesture.current = null
      setPaneOrderDrag(null)
    }

    React.useEffect(() => {
      clearPaneOrderGesture()
    }, [runId, tab, layout])

    function paneOrderHandle(route: ComparisonRoute): any {
      if (!canOrderWindows) return null
      return h('div', { className: cls('pane-order-handle'), 'data-pane-order-handle': true,
        role: 'group', tabIndex: 0, 'aria-label': `调整 ${route.title} 的位置`,
        'aria-description': '拖动此处，或用方向键改变窗口位置。',
        onPointerDown: (event: PanePointerEvent) => {
          if (working || busy.current || paneOrderGesture.current || event.button !== 0 || !event.isPrimary) return
          event.preventDefault()
          event.currentTarget.focus({ preventScroll: true })
          event.currentTarget.setPointerCapture(event.pointerId)
          paneOrderGesture.current = { id: route.id, runId, pointerId: event.pointerId,
            x: event.clientX, y: event.clientY, moving: false, windowIds: displayedWindowIds }
        },
        onPointerMove: (event: PanePointerEvent) => {
          const drag = paneOrderGesture.current
          if (!drag || drag.pointerId !== event.pointerId || drag.runId !== runId) return
          if (busy.current) { clearPaneOrderGesture(); return }
          if (!drag.moving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
          drag.moving = true
          const target = paneOrderTarget(drag.id, event.clientX, event.clientY)
          setPaneOrderDrag(previous => previous?.id === drag.id && previous.target?.id === target?.id &&
            previous.target?.after === target?.after && previous.target?.inline === target?.inline ? previous : { id: drag.id, target })
        },
        onPointerUp: (event: PanePointerEvent) => {
          const drag = paneOrderGesture.current
          if (!drag || drag.pointerId !== event.pointerId) return
          clearPaneOrderGesture()
          if (drag.runId !== runId || !drag.moving) return
          const target = paneOrderTarget(drag.id, event.clientX, event.clientY)
          if (target) savePaneOrder(drag.id, target, drag.windowIds)
        },
        onPointerCancel: (event: PanePointerEvent) => {
          if (paneOrderGesture.current?.pointerId === event.pointerId) clearPaneOrderGesture()
        },
        onLostPointerCapture: (event: PanePointerEvent) => {
          if (paneOrderGesture.current?.pointerId === event.pointerId) clearPaneOrderGesture()
        },
        onKeyDown: (event: { key: string; currentTarget: HTMLElement; preventDefault(): void; stopPropagation(): void }) => {
          if (event.key === 'Escape' && paneOrderGesture.current) {
            event.preventDefault(); event.stopPropagation(); clearPaneOrderGesture()
            return
          }
          const after = event.key === 'ArrowRight' || event.key === 'ArrowDown'
          if (!after && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp') return
          event.preventDefault(); event.stopPropagation()
          const target = displayedWindowIds[displayedWindowIds.indexOf(route.id) + (after ? 1 : -1)]
          if (target) savePaneOrder(route.id, { id: target, after, inline: true }, displayedWindowIds, event.currentTarget)
        },
      })
    }

    function applyLaunchDefaults(value: ComparisonPrepare, latestSettings = value.settings): void {
      const preferences = comparisonPreferences(latestSettings)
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
      if (!needsLegacyHistory) return
      const controller = new AbortController()
      void call<{ runs: ComparisonSummary[]; continuationRunId?: string }>('list',
        standalone ? { entry: 'standalone' } : { sourceSessionId }, controller.signal)
        .then((value) => {
          if (controller.signal.aborted) return
          setHistory(value.runs)
          setHistoryLoaded(true)
        })
        .catch((failure) => {
          if (controller.signal.aborted) return
          setHistoryLoaded(true)
          if (historyOpen && !groupedHistory) setError(errorText(failure))
        })
      return () => controller.abort()
    }, [needsLegacyHistory, sourceSessionId, standalone, historyOpen, groupedHistory, runId, reload, historyRevision, conversationStarted])

    function fetchGroupList(filter: WorkbenchArchiveFilter): () => void {
      const controller = new AbortController()
      function loaded(list: GroupListState): void {
        if (!controller.signal.aborted) setGroupLists(previous => ({ ...previous, [filter]: list }))
      }
      void call<WorkbenchGroup[]>('workbenches', { ...(groupScope ? { cwd: groupScope } : {}), archiveFilter: filter }, controller.signal)
        .then(value => loaded({ scope: groupScope, status: 'ready', groups: value }))
        .catch(failure => loaded(filter === 'active' && failure instanceof ComparisonRequestError && failure.code === 'not-found'
          ? { scope: groupScope, status: 'unsupported' }
          : { scope: groupScope, status: 'error', message: errorText(failure) }))
      return () => controller.abort()
    }

    React.useEffect(() => {
      if (supportsGroups && (groupScope || historyOpen)) return fetchGroupList('active')
    }, [supportsGroups, groupScope, historyOpen, runId, groupRevision, conversationStarted])

    React.useEffect(() => {
      if (supportsGroups && workbenchArchiving && historyOpen && archiveFilter !== 'active') return fetchGroupList(archiveFilter)
    }, [supportsGroups, workbenchArchiving, groupScope, historyOpen, archiveFilter, groupRevision])

    function refreshGroupLists(): void {
      setGroupRevision(previous => previous + 1)
      setHistoryRevision(previous => previous + 1)
    }

    React.useEffect(() => {
      if (!supportsGroups || !workbenchArchiving) return
      G.addEventListener?.(WORKBENCHES_CHANGED_EVENT, refreshGroupLists)
      return () => G.removeEventListener?.(WORKBENCHES_CHANGED_EVENT, refreshGroupLists)
    }, [supportsGroups, workbenchArchiving])

    React.useEffect(() => {
      if (!autoOpen.current || runId || checkingWorkspace || busy.current || !prepare?.source.cwd || prepare.workspaceRequired) return
      const preferences = comparisonPreferences(prepare.settings)
      const preferred = startupLayout(preferences.defaultLayout)
      if (prepare.nativeWorkbench) {
        if (!explicitWorkbenchActions && preferences.startupBehavior === 'resume' && !skipResume.current && supportsGroups) {
          if (!groups || groups.status === 'error') return
          if (groups.status === 'ready') {
            const eligible = groups.groups.filter(group =>
              !group.archivedAt && !group.dismissedAt && group.phase !== 'cancelled')
            const remembered = lastViewedWorkbench(prepare.source.cwd)
            const previous = eligible.find(group => group.id === remembered)
              ?? eligible.find(group => group.hasConversation) ?? eligible[0]
            if (previous) {
              openGroup(previous)
              return
            }
          }
        }
        if (prepare.worktreeError) return
        const layout = lastLayout(prepare.source.cwd) ?? preferred
        void startStandalone({ cwd: prepare.source.cwd, layout, nativeWorkbench: true })
        return
      }
      if (!explicitWorkbenchActions && !skipResume.current && preferences.startupBehavior === 'resume') {
        if (!historyLoaded) return
        const previous = history.find((entry) => entry.sourceCwd === prepare.source.cwd
          && (!entry.layout || entry.layout === preferred) && entry.phase !== 'cancelled' && !entry.dismissedAt)
        if (previous) {
          switchRun(previous.id, false, true)
          return
        }
      }
      const layout = lastLayout(prepare.source.cwd) ?? preferred
      void startStandalone({ cwd: prepare.source.cwd, layout, expectedFingerprint: prepare.code?.fingerprint })
    }, [historyLoaded, history, prepare, runId, checkingWorkspace, working, intent.nativeWorkbench, supportsGroups, groups])

    React.useEffect(() => {
      if (!autoTask.current || !prepare?.nativeWorkbench || runId || busy.current) return
      if (prepare.worktreeError && autoTask.current !== 'resume') return
      void startTaskWorkbench(autoTask.current === 'resume')
    }, [prepare, runId, working])

    React.useEffect(() => {
      if (currentRun?.gitSetupRequired && currentRun.phase !== 'cancelled' && !currentRun.dismissedAt) openTaskGitSetup(currentRun)
    }, [currentRun?.id, currentRun?.gitSetupRequired])

    React.useEffect(() => {
      if (!runId) return
      const refresh = createVisibleRefresh(async signal => {
        const version = requestVersion.current
        try {
          const value = await call<ComparisonRun>('get', { runId, view: 'workbench', ...(intent.nativeWorkbench &&
            { includePreparationProgress: true, includeResultProgress: true }) }, signal)
          if (signal.aborted || version !== requestVersion.current) return
          if (value.id !== runId || (standalone ? value.entry !== 'standalone' : value.sourceSessionId !== sourceSessionId)) {
            throw new Error('宿主返回了不同的对比记录。')
          }
          setRun(previous => previous?.id === value.id && previous.updatedAt === value.updatedAt && sameSnapshotValue(previous, value)
            ? previous : value)
          if (value.adoptionRound && restoreRoundDrafts) transferRoundDrafts(() => restoreRoundDrafts(value))
          setPollError('')
        } catch (failure) {
          if (!refresh.signal.aborted && version === requestVersion.current) setPollError(errorText(failure))
        }
      }, () => busy.current, IDLE_REFRESH_MS, ACTIVE_REFRESH_MS)
      snapshotRefresh.current = refresh
      // A newly opened window can be visible beside the terminal before WebKit grants focus.
      refresh.request(true)
      return () => {
        snapshotRefresh.current = null
        refresh.dispose()
      }
    }, [runId, sourceSessionId, standalone, reload, intent.nativeWorkbench])

    React.useEffect(() => {
      if (!run || run.id !== runId) {
        unconfirmedRoutes.current.clear()
        snapshotRefresh.current?.setFastUntil(Infinity)
        return
      }
      const routeDeadline = workbenchFastRefreshUntil(run, unconfirmedRoutes.current)
      const registrationDeadline = unconfirmedBroadcastSince === undefined ? 0
        : unconfirmedBroadcastSince + UNCERTAIN_FAST_REFRESH_MS
      const recentPreparation = preparingWindows ? Date.parse(run.updatedAt) + PREPARING_FAST_REFRESH_MS : 0
      snapshotRefresh.current?.setFastUntil(broadcasting ? Infinity : Math.max(routeDeadline, registrationDeadline),
        Number.isFinite(recentPreparation) ? recentPreparation : 0)
    }, [run, runId, sourceSessionId, standalone, reload, broadcasting, unconfirmedBroadcastSince, preparingWindows])

    React.useEffect(() => {
      if (tab === 'results' && lastTab.current !== 'results') {
        snapshotRefresh.current?.request()
        gitRefresh.current?.request()
      }
      lastTab.current = tab
    }, [tab])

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

    const cleanupOpen = Boolean(cleanup)
    React.useEffect(() => {
      if (cleanupOpen) cleanupHeading.current?.focus({ preventScroll: true })
    }, [cleanupOpen])

    React.useEffect(() => {
      if (tab !== 'conversation' || !visibleSessionId) return
      onVisibleSession(intent.key, visibleSessionId)
      return () => onVisibleSession(intent.key)
    }, [tab, visibleSessionId, intent.key, onVisibleSession])

    React.useEffect(() => {
      if (!onVisibleRun || !runId) return
      onVisibleRun(intent.key, runId)
      return () => onVisibleRun(intent.key)
    }, [intent.key, runId, onVisibleRun])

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
        const editor = article.querySelector('[data-multipane-native-conversation]:not([data-multipane-history-only]) [data-composer-input]')
        if (!editor || finished) return
        editor.focus({ preventScroll: true })
        setHighlighted(focusRequest!.id)
        finished = true
        setFocusRequest(null)
      }
      const observer = G.MutationObserver ? new G.MutationObserver(focusInput) : undefined
      observer?.observe(article, { childList: true, subtree: true, attributeFilter: ['data-multipane-history-only'] })
      const timer = setTimeout(() => {
        observer?.disconnect()
        setFocusRequest((previous) => previous === focusRequest ? null : previous)
      }, 20_000)
      focusInput()
      return () => { observer?.disconnect(); clearTimeout(timer) }
    }, [focusRequest, tab, layout])

    function openRoute(route: ComparisonRoute, single = false, attempt?: AttemptIdentity): void {
      if (attempt?.cleanedAt || (!attempt && route.cleanedAt)) return
      const historical = attempt && attempt.sessionId !== route.sessionId
      setTab('conversation')
      setFocused(route.id)
      setHistoricalPane(historical
        ? { routeId: route.id, sessionId: attempt.sessionId, cwd: attempt.cwd } : null)
      if (single) setLayout('single')
      setFocusRequest(historical || workbenchReadOnly || route.releasedWorktree ? null : { id: route.id })
    }

    function resumeReleasedRoute(route: ComparisonRoute, adoptResult = false): void {
      void mutate(async () => {
        setWorktreeResumeErrors(previous => ({ ...previous, [route.id]: '' }))
        const updated = await call<ComparisonRun>('worktree.resume', { runId, routeId: route.id })
        const resumed = updated.routes.find(item => item.id === route.id)
        if (!resumed || resumed.releasedWorktree) throw new Error('工作树尚未重建，请重试。')
        invalidateGitStatus()
        setRun(updated)
        setGroupRevision(previous => previous + 1)
        if (resumed.detachedAt) onOpenSession?.(resumed.sessionId)
        else if (adoptResult && updated.selection?.routeId !== resumed.id) await choose(resumed, undefined, true)
        else openRoute(resumed, adoptResult)
      }, failure => {
        const message = errorText(failure)
        setWorktreeResumeErrors(previous => ({ ...previous, [route.id]: message }))
        setError(message)
      })
    }

    function openMainline(single = false): void {
      setTab('conversation')
      setFocused(mainlineId)
      setHistoricalPane(null)
      if (single) setLayout('single')
      setFocusRequest({ id: mainlineId })
    }

    function switchRun(id: string, continueRoute = false, restorePresentation = false): void {
      cancelIntegrationRead()
      cancelTaskAdoptionRead()
      adoptionAlternativesRead.current?.abort()
      cancelCleanupPreviewRead()
      requestVersion.current++
      runNavigation.current++
      setRoundPreparation(null)
      windowCleanupRead.current?.abort()
      setWindowCleanup(null)
      continueOnOpen.current = continueRoute
      launchingRunId.current = undefined
      setGitLaunchNoticeId(undefined)
      applicationDraft.current = null
      setConflictHandoff(null)
      setResizeReview(null)
      setEndReview(null)
      setCloseDraftReview(false)
      setBroadcastId(null)
      setBroadcastHistoryOpen(false)
      setBroadcastAttention(undefined)
      setAttachmentProgress(undefined)
      setRetryAttachmentTarget(undefined)
      if (standalone) {
        if (!id) {
          if (standaloneAttempt?.run) standaloneAttempt = undefined
          prepareWorkspace(currentProjectPath ?? (!prepare?.workspaceRequired ? prepare?.source.cwd : undefined) ?? workspace)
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
      setWorktreeResumeErrors({})
      setVersions({})
      setApplication(null)
      setCleanup(null)
      setPurging(null)
      setResultStatus('')
      setAdopting(null)
      closeGitSetup()
      setIntegration(null)
      setPaneAdoption(null)
      setForgetTarget(null)
      setTaskAdoption(null)
      setFocused('')
      setHighlighted('')
      setHistoricalPane(null)
      setFocusRequest(null)
      setManuallyFocusedDecision(undefined)
      if (id && restorePresentation) {
        const presentation = savedPresentation(id)
        setLayout(presentation?.layout ?? 'multiple')
        setLayoutChoice(presentation?.choice)
        setDefaultLayout(presentation?.defaultLayout ?? 'auto')
        setFocused(presentation?.focused ?? '')
        setManuallyFocusedDecision(presentation?.manuallyFocusedDecision)
      } else if (!id && prepare && settings) {
        applyLaunchDefaults(prepare, settings)
      }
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

    async function finishStandalone(payload: StandaloneStart): Promise<void> {
      const created = await openStandaloneWorkspace(payload)
      switchRun(created.id)
      launchingRunId.current = created.id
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
      let pendingPreview: GitSetupReview | undefined
      await mutate(async () => {
        if (payload.nativeWorkbench !== true) { await finishStandalone(payload); return }
        const cwd = payload.cwd
        if (!cwd) throw new Error('请先选择项目。')
        const nativePayload = { ...payload, requireGitChoice: true } as const
        const git = refreshGit ? await call<WorkbenchGitState>('git.inspect', { cwd })
          : prepare?.source.cwd === cwd ? prepare?.git : undefined
        if (git && git.status !== 'ready') {
          pendingPreview = showGitSetup({ launch: { entry: 'standalone', payload: nativePayload }, cwd, git })
          return
        }
        try { await finishStandalone(nativePayload) }
        catch (failure) {
          if (!(failure instanceof ComparisonRequestError && failure.code === 'git-setup-required')) throw failure
          pendingPreview = showGitSetup({ launch: { entry: 'standalone', payload: nativePayload }, cwd, git: await call<WorkbenchGitState>('git.inspect', { cwd }) })
        }
      })
      if (pendingPreview) readInitialCommit(pendingPreview)
    }

    function openTaskGitSetup(value: ComparisonRun): void {
      const git = prepare?.source.cwd === value.sourceCwd ? prepare.git : undefined
      const pending = showGitSetup({ launch: { entry: 'task', runId: value.id }, cwd: value.sourceCwd,
        git: git?.status === 'ready' ? undefined : git })
      if (pending) readInitialCommit(pending)
    }

    /**
     * Open the Git dialog. Returns the review when its read-only preview still has
     * to be fetched — the caller must do that *after* its own mutate() finishes,
     * because mutate() ignores nested calls while one is in flight.
     */
    function showGitSetup(review: GitSetupReview): GitSetupReview | undefined {
      const pending = !review.preview && review.git?.status !== 'ready'
      gitSetupVersion.current += 1
      setGitSetup(pending ? { ...review, loading: true } : review)
      return pending ? review : undefined
    }

    /** Closing must not let an in-flight preview reopen the dialog. */
    function closeGitSetup(): void {
      gitSetupVersion.current += 1
      setGitSetup(null)
    }

    /**
     * Reading the first commit is a read-only preview: it must not take the mutate
     * lock, so the user can cancel while a large project loads.
     */
    function readInitialCommit(review: GitSetupReview): void {
      const version = ++gitSetupVersion.current
      const apply = (next: GitSetupReview) => { if (gitSetupVersion.current === version) setGitSetup(next) }
      void (async () => {
        apply({ ...review, loading: true, error: undefined })
        try {
          const git = await call<WorkbenchGitState>('git.inspect', { cwd: review.cwd }, AbortSignal.timeout?.(REFRESH_TIMEOUT_MS))
          if (gitSetupVersion.current !== version) return
          if (git.status === 'ready') {
            const ready = { ...review, git, preview: undefined, paths: undefined, loading: false, error: undefined }
            setGitSetup(ready)
            if (requireWorkbenchWorktrees && review.launch.entry !== 'prepare') resolveGitSetup(ready)
            return
          }
          const preview = await call<InitialGitPreview>('git.initial.preview', { cwd: review.cwd },
            AbortSignal.timeout?.(PREVIEW_REQUEST_TIMEOUT_MS))
          const paths = preview.files.filter(file => review.paths ? review.paths.includes(file.path) : file.selected).map(file => file.path)
          apply({ ...review, git, preview, paths, loading: false, error: undefined })
        } catch (failure) {
          apply({ ...review, loading: false, error: errorText(failure) })
        }
      })()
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
      closeGitSetup()
      invalidateGitStatus()
      setSelected([route.id])
      setResultStatus('独立工作树已就绪，可以在此窗口继续对话。')
      setGroupRevision(previous => previous + 1)
      openRoute(route)
    }

    function prepareSelectedWorktree(route: ComparisonRoute): void {
      if (!currentRun || !implementationDecisionId) return
      const request = { runId, routeId: route.id, sessionId: route.sessionId, decisionId: implementationDecisionId }
      let pendingPreview: GitSetupReview | undefined
      void mutate(async () => {
        try { await prepareAdoptedWorktree(request) }
        catch (failure) {
          if (!(failure instanceof ComparisonRequestError && failure.code === 'git-setup-required')) throw failure
          const cwd = currentRun.sourceCwd
          const git = await call<WorkbenchGitState>('git.inspect', { cwd })
          pendingPreview = showGitSetup({ launch: { entry: 'prepare', request, title: route.title }, cwd, git })
        }
      }).then(() => { if (pendingPreview) readInitialCommit(pendingPreview) })
    }

    function resolveGitSetup(review: GitSetupReview, chatOnly = false): void {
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
          closeGitSetup()
        } else {
          const created = await call<ComparisonRun>('git.launch', { runId: review.launch.runId, ...(chatOnly ? { chatOnly: true } : {}) })
          if (created.id !== review.launch.runId || created.gitSetupRequired) throw new Error('工作台仍在等待 Git 设置，请重新检查。')
          launchingRunId.current = created.id
          setRun(created)
          closeGitSetup()
          if (created.phase === 'preparing') snapshotRefresh.current?.request()
        }
      }, failure => setGitSetup({ ...latest, error: errorText(failure) }))
    }

    async function applyWorkbenchResize(review: ResizeReview): Promise<void> {
      const choice = review.baseChoice ?? 'latest'
      const commit = choice === 'latest' ? review.git?.latestCommit : review.git?.originalCommit
      const single = review.removal?.single
      const value = single ? await call<ComparisonRun>('workbench.window.detach', { runId, routeId: single.id })
        : await call<ComparisonRun>('workbench.resize', {
        runId, layout: review.preset.id, windowIds: review.windowIds, removeIds: review.removeIds,
        ...(commit ? { base: { choice, commit } } : {}),
      })
      const removed = new Set(review.removeIds)
      const remaining = value.routes.filter(route => !route.cleanedAt && !route.detachedAt)
      if (!review.removal && review.preset.count > review.windowIds.length) {
        const previousIds = new Set(review.windowIds)
        const addedIds = remaining.filter(route => !previousIds.has(route.id)).map(route => route.id)
        if (addedIds.length) updateBroadcast(broadcastKey, previous => {
          const previousSelection = previous.recipients ?? (value.selection ? [value.selection.routeId] : null)
          return previousSelection === null ? previous : { ...previous, recipients: [...new Set([...previousSelection, ...addedIds])] }
        })
        if (value.phase === 'preparing') snapshotRefresh.current?.request()
      }
      setRun(value)
      setResizeReview(null)
      if (!single) {
        setLayout('multiple')
        setLayoutChoice(undefined)
      }
      setFocused(previous => removed.has(previous) ? '' : previous)
      setHighlighted(previous => removed.has(previous) ? '' : previous)
      setHistoricalPane(previous => previous && (!single || removed.has(previous.routeId)) ? null : previous)
      const fallback = remaining.find(route => route.id === value.selection?.routeId)?.id ?? (showMainline ? mainlineId : remaining[0]?.id)
      const focusRemaining = remaining.length === 1 || (single && layout === 'single' && activePaneId === single.id)
      setFocusRequest(previous => focusRemaining && fallback ? { id: fallback }
        : previous && removed.has(previous.id) ? null : previous)
      setGroupRevision(previous => previous + 1)
      if (review.removal?.preview && review.removal.deleteIds.length) {
        const {preview, deleteIds} = review.removal
        try {
          await deleteRunWorktrees(preview, deleteIds, deleteIds)
        } catch (failure) {
          const detail = errorText(failure)
          setError(`窗口已移出。请重新核对待删除的工作树。${detail}`)
          await readCleanup(deleteIds, detail).catch(() => undefined)
        }
      }
    }

    function resizeWorkbench(review: ResizeReview): void {
      if (!canManageWindows || review.stale || busy.current) return
      void mutate(() => applyWorkbenchResize(review), failure => {
        if (review.git) {
          const stale = failure instanceof ComparisonRequestError && failure.code === 'stale'
          setResizeReview({ ...review, stale, error: errorText(failure) })
          return
        }
        if (review.removal) setResizeReview({ ...review, error: errorText(failure) })
        else setError(errorText(failure))
      })
    }

    function previewWorkbenchExpansion(review: ResizeReview): void {
      if (!canManageWindows || busy.current) return
      void mutate(async () => {
        const readBase = () => call<{ git?: ResizeGitPreview }>('workbench.resize.preview', {
          runId, layout: review.preset.id, windowIds: review.windowIds,
        })
        const { git } = await readBase()
        const checked = { ...review, git, stale: undefined, error: undefined }
        if (review.git) {
          if (!git) throw new Error('Git 起点已不可用。关闭弹窗后可重新选择布局。')
          setResizeReview(checked)
        } else if (git && git.originalCommit !== git.latestCommit) {
          setResizeReview(checked)
        } else {
          try {
            await applyWorkbenchResize(checked)
          } catch (failure) {
            if (!git || !(failure instanceof ComparisonRequestError) || failure.code !== 'stale') throw failure
            const { git: refreshed } = await readBase()
            if (!refreshed) throw failure
            setResizeReview({ ...checked, git: refreshed, error: errorText(failure) })
          }
        }
      }, failure => {
        if (review.git) setResizeReview({ ...review, error: errorText(failure) })
        else setError(errorText(failure))
      })
    }

    function confirmWorkbenchLayout(layoutId: TaskLayoutChoice): void {
      if (busy.current) return
      void mutate(async () => {
        const created = await call<ComparisonRun>('confirmLayout', { runId, layout: layoutId })
        launchingRunId.current = runId
        setRun(created)
        if (created.phase === 'preparing' && !created.gitSetupRequired) snapshotRefresh.current?.request()
        setLayout('multiple')
        setGroupRevision(previous => previous + 1)
      })
    }

    function restoreWindowLayout(focusWindowButton = false): void {
      if (busy.current) return
      showWindowLayout(focusWindowButton)
    }

    function showWindowLayout(focusWindowButton = false): void {
      if (historicalPane) {
        setHistoricalPane(null)
        setFocusRequest(null)
      }
      setLayout('multiple')
      if (focusWindowButton) {
        const pane = activePaneInLayout ? panes.current.get(activePaneId) as HTMLElement | undefined : undefined
        const target = pane?.querySelector<HTMLElement>('[data-pane-view-toggle]') ?? workbenchHeading.current
        target?.focus({ preventScroll: true })
      }
    }

    async function prepareNextRound(source: ComparisonRun, decisionId: string, requestedIds?: string[]) {
      let routeIds = requestedIds
      let draftFailure: unknown
      if (captureRoundDrafts) {
        if (requestedIds) {
          transferRoundDrafts(() => captureRoundDrafts(source, decisionId, requestedIds))
        } else {
          const available = adoptionRoundCandidates(source)
          const capturable = available.filter(route => {
            try {
              captureRoundDrafts(source, decisionId, [route.id])
              return true
            } catch (error) {
              draftFailure ??= error
              return false
            }
          })
          if (!capturable.length && draftFailure) transferRoundDrafts(() => { throw draftFailure })
          if (draftFailure) routeIds = capturable.map(route => route.id)
        }
      }
      const attempt = { runId: source.id, decisionId }
      const controller = new AbortController()
      const { signal } = controller
      roundRequest.current = { attempt, controller }
      setRoundPreparation(attempt)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const value = await new Promise<ComparisonRun>((resolve, reject) => {
          let unreachableSince: number | undefined
          async function poll(): Promise<void> {
            const started = Date.now()
            try {
              const progress = await call<ComparisonAdoptionRoundProgress>('round.progress', attempt, withRequestDeadline(signal, REFRESH_TIMEOUT_MS))
              if (signal.aborted) return
              if (progress.runId !== attempt.runId || progress.decisionId !== attempt.decisionId) {
                throw new Error('宿主未确认本轮广播的工作树，请重试。')
              }
              setRoundRead(previous => previous?.attempt === attempt && sameSnapshotValue(previous.progress, progress)
                ? previous : { attempt, progress })
              if (progress.ready || (routeIds && progress.readyCount >= routeIds.length)) {
                // The host can commit the result before the write response arrives.
                const saved = await call<ComparisonRun>('get', { runId: attempt.runId, view: 'workbench' }, withRequestDeadline(signal, REFRESH_TIMEOUT_MS))
                const confirmed = confirmedRound(saved, attempt)
                if (!signal.aborted && confirmed && (routeIds
                  ? routeIds.every(id => saved.routes.some(route => route.id === id && hasPreparedRoundBinding(confirmed, route)))
                  : comparisonAdoptionRoundProgress(saved, decisionId).ready)) {
                  resolve(saved)
                  return
                }
              }
              unreachableSince = undefined
            } catch (failure) {
              if (signal.aborted) return
              if (failure instanceof ComparisonRequestError && failure.code === 'comparison-stale-selection') { reject(failure); return }
              if (unreachableSince !== undefined && Date.now() - unreachableSince >= REFRESH_TIMEOUT_MS) {
                reject(new Error('无法连接宿主，请检查连接后重试准备。'))
                return
              }
              unreachableSince ??= started
              setRoundRead(previous => previous?.attempt === attempt && previous.progress?.activeRoute
                ? { attempt, progress: { ...previous.progress, activeRoute: undefined } } : previous)
            }
            if (!signal.aborted) timer = G.setTimeout(poll, ROUND_PROGRESS_INTERVAL_MS)
          }
          timer = G.setTimeout(() => { setRoundRead({ attempt }); void poll() }, ROUND_PROGRESS_DELAY_MS)
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          // A live host may take longer than the transport's default deadline to create a worktree.
          void call<ComparisonRun>('round.prepare', {...attempt, ...(routeIds && {routeIds})}, signal).then(resolve, reject)
        })
        const round = confirmedRound(value, attempt)
        if (!round) throw new Error('宿主未确认本轮广播的工作树，请重试。')
        if (restoreRoundDrafts) transferRoundDrafts(() => restoreRoundDrafts(value, routeIds))
        const recipientIds = comparisonRecipients(value, round.routeIds, true)
          .filter(route => hasPreparedRoundBinding(round, route)).map(route => route.id)
        return { run: value, recipientIds, draftFailure }
      } finally {
        if (timer !== undefined) G.clearTimeout(timer)
        controller.abort()
        if (roundRequest.current?.controller === controller) roundRequest.current = null
        if (projectMounted.current) setRoundPreparation(previous => previous === attempt ? null : previous)
      }
    }

    function openNextRound(decisionId: string): void {
      if (!currentRun) return
      const navigation = runNavigation.current
      const visible = () => projectMounted.current && runNavigation.current === navigation && visibleRoundDecision.current === decisionId
      void mutate(async () => {
        const { run, recipientIds, draftFailure } = await prepareNextRound(currentRun, decisionId)
        if (!visible()) return
        setRun(run)
        invalidateGitStatus()
        if (layout === 'single') setSelected(recipientIds)
        showWindowLayout(true)
        if (draftFailure) transferRoundDrafts(() => { throw draftFailure })
      }, failure => {
        if (visible()) {
          setError(errorText(failure))
          snapshotRefresh.current?.request()
        }
      })
    }

    function switchLayout(preset: ResizeReview['preset']): void {
      if (!canManageWindows || busy.current) return
      const windowIds = openRoutes.map(route => route.id)
      if (windowIds.length === preset.count) {
        restoreWindowLayout()
        return
      }
      const review = { preset, windowIds, removeIds: [] }
      if (windowIds.length > preset.count) previewWorkbenchRemoval(review)
      else previewWorkbenchExpansion(review)
    }

    function removalBlockedReason(route: ComparisonRoute): string {
      if (route.id === nativeMainlineRoute?.id) return '主线保留'
      if (route.id === currentRun?.selection?.routeId) return '已采纳'
      if (!route.cwd || route.directDeleteIntent || route.purgeIntent) return '暂不能移出'
      return ''
    }

    function previewWorkbenchRemoval(review: ResizeReview, single?: ComparisonRoute): void {
      const windowIds = review.windowIds
      const routeIds = single ? [single.id] : openRoutes.filter(route => !removalBlockedReason(route)).map(route => route.id)
      setResizeReview({ ...review, removal: { single, deleteIds: [] } })
      if (!routeIds.length) return
      const update = (result: { preview?: ComparisonCleanupPreview; unavailable?: boolean }) => {
        setResizeReview(previous => previous?.windowIds === windowIds && previous.removal
          ? { ...previous, removal: { ...previous.removal, ...result } } : previous)
      }
      void call<ComparisonCleanupPreview>('cleanup.delete.preview', { runId, routeIds }).then(
        preview => update({ preview }), () => update({ unavailable: true }))
    }

    function detachWindow(route: ComparisonRoute): void {
      if (!canManageWindows || busy.current || openRoutes.length <= 1 || removalBlockedReason(route)) return
      const preset = layoutForPaneCount(undefined, openRoutes.length - 1)
      previewWorkbenchRemoval({ preset, windowIds: openRoutes.map(candidate => candidate.id), removeIds: [route.id] }, route)
    }

    function reattachWindow(route: ComparisonRoute): void {
      if (!canManageWindows || busy.current) return
      void mutate(async () => {
        setRun(await call<ComparisonRun>('workbench.window.attach', { runId, routeId: route.id }))
        setLayout('multiple')
        setHistoricalPane(null)
        setGroupRevision(previous => previous + 1)
      })
    }

    async function startTaskWorkbench(resumeExisting = false): Promise<void> {
      autoTask.current = null
      retryTaskStart.current = resumeExisting ? 'resume' : 'new'
      await mutate(async () => {
        const key = JSON.stringify([sourceSessionId, resumeExisting])
        if (startAttempt.current?.payload !== key) startAttempt.current = { payload: key, id: clientRequestId() }
        const requestId = startAttempt.current.id
        const created = await call<ComparisonRun>('start', {
          nativeWorkbench: true, requireGitChoice: true, sourceSessionId, question: '', clientRequestId: requestId,
          ...(resumeExisting ? { resumeExisting: true } : {}),
        })
        if (created.sourceSessionId !== sourceSessionId || !created.nativeWorkbench) {
          throw new Error('宿主未返回当前会话的工作台。')
        }
        startAttempt.current = null
        switchRun(created.id, false, resumeExisting)
        if (!resumeExisting || created.triggerKey === `client:${requestId}`) launchingRunId.current = created.id
        setRun(created)
      })
    }

    async function updateRouteWorkspace(routeId: string, operation: 'set' | 'branch' | 'cancel',
      input: {workspace?: ComparisonWorkspaceChoice; branch?: string} = {}): Promise<void> {
      if (busy.current) throw new Error('请等待当前操作完成。')
      await mutate(async () => {
        const updated = await call<ComparisonRun>('worktree.' + operation, { runId, routeId, ...input })
        const route = updated.routes.find(item => item.id === routeId)
        if (updated.id !== runId || !route) {
          throw new Error('宿主返回的工作树不属于当前窗口。')
        }
        invalidateGitStatus()
        setRun(updated)
        if (operation === 'set') openRoute(route)
      }, (failure) => { throw failure })
    }

    function readProjectWorktrees(signal: AbortSignal) {
      return call<ComparisonWorktreeOptions>('worktree.list', { runId }, signal)
    }

    async function readWorktreeGitStatus(route: ComparisonRoute, signal: AbortSignal): Promise<boolean> {
      const version = requestVersion.current
      const reads = gitReads.current
      const sequence = ++reads.sequence
      const scope = await call<ScopedComparisonGitStatus>('git.status', { runId, routeId: route.id, includeTarget: false }, withRequestDeadline(signal, REFRESH_TIMEOUT_MS))
      if (signal.aborted || version !== requestVersion.current ||
          !scope || !sameIntegrationCheckout(route, scope.source) || scope.source.branch !== route.branch ||
          !sameIntegrationTarget(scope.target, currentRun?.mergeTarget)) return false
      const status = scope.sessions[route.sessionId]
      if (!status) return false
      if (sequence > reads.full && sequence > (reads.scoped.get(route.sessionId) ?? 0)) {
        reads.scoped.set(route.sessionId, sequence)
        setGitStatus(previous => ({ runId, sessions: {
          ...(previous?.runId === runId ? previous.sessions : {}), [route.sessionId]: status,
        } }))
      }
      return true
    }

    function createProjectWorktree(workspace: Extract<ComparisonWorkspaceChoice, {mode: 'create'}>) {
      return call<{path: string; branch: string}>('worktree.create', { runId, workspace })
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

    function resetWorkspace(): void {
      prepareWorkspace(intent.entry === 'standalone' ? intent.cwd ?? '' : '')
    }

    function openSettings(page: SettingsPage = 'workbench'): void {
      if (!settings || busy.current) return
      setProjectOpen(false)
      setHistoryOpen(false)
      setSettingsError('')
      setWebsiteError('')
      setDiscardSettings(false)
      setEditingTaskPreset(false)
      setDirectoryCheck(null)
      setWorktreeNamingOpen(false)
      setSettingsPage(page)
      setSettingsLayout(startupLayout(currentRun?.layout ?? defaultLayout))
      void mutate(async () => {
        const saved = await call<ComparisonSettings>('settings.get', {})
        const preferences = comparisonPreferences(saved, true)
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
      patchSettings({ ...(!comparisonPreferences(draft).taskPresetId
        ? { taskPresetId: id, defaultPresetId: id, taskWindowCount: undefined } : {}),
        presets: [...draft.presets, { id, name, mode: from?.mode ?? 'trial',
        slots: from?.slots.map((slot) => ({ ...slot, model: { ...slot.model } }))
          ?? Array.from({ length: comparisonPreferences(draft).taskWindowCount - 1 }, (_, index) => blankSlot(index)),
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
      return call<string>('worktree.directory.check', {path})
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

    function saveWebsiteSettings(draft: ComparisonSettings): void {
      try {
        const { sites } = saveWebChatSites(settingsSites)
        onWebSitesSaved?.(sites)
        sitesBaseline.current = JSON.stringify(sites)
        setSettingsSites(sites)
        setWebsiteError('')
        setDiscardSettings(false)
        if (JSON.stringify(draft) === settingsBaseline.current) setSettingsDraft(null)
      } catch (failure) {
        setWebsiteError(errorText(failure))
      }
    }

    function saveSettings(draft: ComparisonSettings): void {
      void mutate(async () => {
        try {
          const preferences = comparisonPreferences(draft, true)
          const presets = draft.presets.map((preset) => ({ ...preset, name: preset.name.trim(), testCommand: preset.testCommand?.trim() ?? '',
            slots: preset.slots.map((slot) => ({ ...slot, title: slot.title.trim(), instruction: slot.instruction.trim() })) }))
          for (const preset of presets) {
            if (!preset.name || preset.slots.some((slot) => !slot.title || !slot.model.provider || !slot.model.model)) {
              setSettingsPage('workbench')
              setEditedPresetId(preset.id)
              setEditingTaskPreset(true)
              throw new Error('请填写预设和窗口名称，并为每个窗口选择模型。')
            }
          }
          if (draft.automatic === 'proactive' && !preferences.taskPresetId) {
            setSettingsPage('agent')
            throw new Error('允许 Agent 主动发起前，请先选择默认外援预设。')
          }
          const worktree = preferences.worktree
          let directory = worktree.directory?.trim()
          if (worktree.location === 'custom' && (settings?.worktree?.location !== 'custom' || settings.worktree.directory !== directory)) {
            try {
              if (!directory) throw new Error('请选择工作树目录。')
              directory = await validateDirectory(directory)
            } catch (failure) {
              setSettingsPage('worktree')
              throw failure
            }
          }
          const layoutModelChanges = PRESETS.flatMap(({ id, count }) => Array.from({ length: count }, (_, index) => {
            const before = settings?.layoutModels?.[id]?.[index] ?? null
            const model = draft.layoutModels?.[id]?.[index] ?? null
            return JSON.stringify(before) === JSON.stringify(model) ? [] : [{ layout: id, index, model }]
          }).flat())
          const saved = await call<ComparisonSettings>('settings.save', { settings: { ...draft, ...preferences, presets,
            defaultPresetId: preferences.taskPresetId,
            taskWindowCount: draft.taskWindowCount, standaloneWorktree: draft.standaloneWorktree,
            worktree: { ...worktree, directory, nameTemplate: worktree.nameTemplate.trim(), branchPrefix: worktree.branchPrefix.trim() } }, layoutModelChanges })
          setSettings(saved)
          const savedDraft = { ...saved, ...comparisonPreferences(saved, true), standaloneWorktree: saved.standaloneWorktree }
          settingsBaseline.current = JSON.stringify(savedDraft)
          setSettingsError('')
          setDiscardSettings(false)
          setSettingsDraft(JSON.stringify(settingsSites) === sitesBaseline.current ? null : savedDraft)
          if (!runId && (!prepare || prepare.worktreeError || JSON.stringify(settings?.worktree) !== JSON.stringify(saved.worktree))) {
            setReload((value) => value + 1)
          }
        } catch (failure) {
          setSettingsError(errorText(failure))
        }
      })
    }

    function setRecipient(id: string, checked: boolean): void {
      if (working || !recipients.some((route) => route.id === id)) return
      updateBroadcast(broadcastKey, previous => {
        if (broadcastDraftLocked(previous)) return previous
        const ids = previous.recipients ?? defaultRecipients.map((route) => route.id)
        return { ...previous, recipients: checked ? [...new Set([...ids, id])] : ids.filter((item) => item !== id) }
      })
    }

    function editBroadcast(change: Partial<typeof emptyDraft>): void {
      updateBroadcast(broadcastKey, previous => broadcastDraftLocked(previous)
        ? previous : { ...previous, draft: { ...previous.draft, ...change } })
    }

    function sendBroadcast(operation: (view: BroadcastView) => Promise<void>, sending: NonNullable<BroadcastDraftState['sending']>): void {
      if (busy.current || broadcastDrafts.get(broadcastKey)?.sending) return
      const navigation = runNavigation.current
      const startView = resultNavigation.current
      let version = requestVersion.current
      const isVisible = () => projectMounted.current && runNavigation.current === navigation
      const isCurrent = () => isVisible() && version === requestVersion.current
      const canOpenResults = () => isCurrent() && resultNavigation.current === startView
      const publish = (value: ComparisonRun) => {
        if (!isCurrent() || value.id !== runId) return
        version = ++requestVersion.current
        setRun(value)
      }
      setError('')
      updateBroadcast(broadcastKey, previous => ({ ...previous, sending }))
      void operation({ isVisible, isCurrent, canOpenResults, publish }).catch(failure => {
        if (isCurrent()) setError(errorText(failure))
      }).finally(() => {
        updateBroadcast(broadcastKey, previous => ({ ...previous, sending: undefined,
          ...(previous.attempt && { attempt: { ...previous.attempt, uncertainSince: Date.now() } }),
        }))
        if (isVisible()) snapshotRefresh.current?.request()
      })
    }

    async function uploadBroadcastFiles(view: BroadcastView, targets: ComparisonRoute[], files: readonly BroadcastFile[],
      onTargetReady?: (id: string, receipts?: string[], error?: string) => void) {
      try {
        return await prepareBroadcastAttachments(fileUpload, targets, files, undefined,
          (completed, total) => { if (view.isVisible()) setAttachmentProgress({ completed, total }) }, onTargetReady)
      } finally { if (view.isVisible()) setAttachmentProgress(undefined) }
    }

    async function submitBroadcast(attempt: BroadcastAttempt, view: BroadcastView): Promise<void> {
      const { input, files } = attempt
      const batchId = input.clientRequestId
      const payload = { runId: attempt.runId, ...input }
      const showDeliveryResults = () => {
        if (!view.isVisible()) return
        if (view.canOpenResults() && !broadcastHasDraft(broadcastDrafts.get(broadcastKey) ?? emptyBroadcast)) {
          openBroadcastResults(batchId)
        } else {
          setBroadcastAttention(batchId)
        }
      }
      const alreadyUnconfirmed = Boolean(broadcastDrafts.get(broadcastKey)?.attempt)
      updateBroadcast(broadcastKey, previous => ({ ...previous, attempt }))
      if (files.length) void saveBroadcastAttachments(files, broadcastCacheId(attempt.runId, batchId))
      let reserved: ComparisonRun
      try {
        reserved = await call<ComparisonRun>('followup.reserve', payload, G.AbortSignal?.timeout?.(15_000))
        if (reserved.id !== attempt.runId || !reserved.broadcasts?.some(batch => batch.id === batchId)) {
          throw new Error('宿主未确认本次广播。')
        }
      } catch (failure) {
        const rejected = failure instanceof ComparisonRequestError &&
          ['bad-request', 'bad-state', 'model-required', 'not-found', 'comparison-stale-selection', 'round-not-ready'].includes(failure.code)
        if (rejected) {
          if (alreadyUnconfirmed) {
            let verified: ComparisonRun | undefined
            try {
              verified = await call<ComparisonRun>('get', { runId: attempt.runId }, G.AbortSignal?.timeout?.(15_000))
              if (verified.id !== attempt.runId) throw new Error('宿主返回了其他工作台。')
            } catch (lookupFailure) {
              if (!(lookupFailure instanceof ComparisonRequestError && lookupFailure.code === 'not-found')) {
                throw new Error(`暂时无法核对本次广播登记。请重试核对。${errorText(lookupFailure)}`)
              }
            }
            if (verified) {
              view.publish(verified)
              if (verified.broadcasts?.some(batch => batch.id === batchId)) {
                updateBroadcast(broadcastKey, previous => ({ ...previous, attempt: undefined, draft: emptyDraft }))
                showDeliveryResults()
                return
              }
            }
          }
          updateBroadcast(broadcastKey, previous => ({ ...previous, attempt: undefined }))
          throw new Error(`本次广播未登记，草稿已保留。${errorText(failure)}`)
        }
        throw new Error(`本次广播登记状态未确认，请核对原广播。${errorText(failure)}`)
      }
      updateBroadcast(broadcastKey, previous => ({ ...previous, attempt: undefined, draft: emptyDraft, sending: 'delivering' }))
      view.publish(reserved)
      try {
        let delivered: ComparisonRun
        if (!files.length) delivered = await call<ComparisonRun>('followup', payload)
        else {
          const targets = new Map(reserved.routes.flatMap(route => {
            const dispatch = route.dispatches.find(item => item.broadcastId === batchId && item.phase === 'not-sent')
            return dispatch ? [[route.id, { route, dispatch }] as const] : []
          }))
          const deliveries: Promise<void>[] = []
          const failures: unknown[] = []
          await uploadBroadcastFiles(view, [...targets.values()].map(({ route }) => route), files, (routeId, receipts, error) => {
            const { route, dispatch } = targets.get(routeId)!
            deliveries.push(call('followup.deliver', { ...payload, delivery: { routeId, sessionId: route.sessionId, dispatchId: dispatch.id },
              ...(receipts && { attachmentReceipts: { [routeId]: receipts } }),
              ...(error && { uploadErrors: { [routeId]: error } }),
            }).then(() => {
              if (view.isVisible()) snapshotRefresh.current?.request()
            }, failure => { failures.push(failure) }))
          })
          await Promise.all(deliveries)
          // Read one final snapshot after the independent deliveries have settled.
          delivered = await call<ComparisonRun>('get', { runId: attempt.runId }, G.AbortSignal?.timeout?.(REFRESH_TIMEOUT_MS))
          if (delivered.id !== attempt.runId) throw new Error('宿主返回了其他工作台。')
          if (failures.length) {
            view.publish(delivered)
            throw failures[0]
          }
        }
        view.publish(delivered)
        if (delivered.routes.some(route => route.dispatches.some(dispatch => dispatch.broadcastId === batchId &&
          ['not-sent', 'uncertain'].includes(dispatch.phase)))) showDeliveryResults()
      } catch (failure) {
        showDeliveryResults()
        throw new Error(`本次广播已登记，请在结果页核对或补发。${errorText(failure)}`)
      }
    }

    function follow(mode: BroadcastMode): void {
      const { draft: followup, attempt } = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast
      if (!currentRun || preparingWindows || !selectedIds.length || (!followup.text.trim() && !followup.files.length) || attempt) return
      sendBroadcast(async view => {
        if (roundDecisionId && (!currentRound || selectedIds.some(id => !hasPreparedRoundBinding(currentRound, routesById.get(id)!)))) {
          const stillSelected = () => view.isCurrent() && visibleRoundDecision.current === roundDecisionId
          const next = await prepareNextRound(currentRun, roundDecisionId, selectedIds).catch(failure => {
            if (stillSelected()) throw failure
          })
          if (!next || !stillSelected()) return
          const { run, recipientIds } = next
          view.publish(run)
          invalidateGitStatus()
          if (!selectedIds.every(id => recipientIds.includes(id))) {
            const waiting = run.routes.filter(route => selectedIds.includes(route.id) &&
              run.adoptionRound?.bindings[route.id]?.waiting).map(route => route.title).join('、')
            throw new Error(waiting ? `「${waiting}」尚未就绪。请等当前任务和工作树操作结束后重试。`
              : '可广播的窗口已变化，请重新选择。')
          }
        } else if (currentRound && restoreRoundDrafts) transferRoundDrafts(() => restoreRoundDrafts(currentRun, selectedIds))
        await submitBroadcast({ runId, files: followup.files, input: { clientRequestId: clientRequestId(), routeIds: selectedIds,
          ...(roundDecisionId && { roundDecisionId }), text: followup.text, mode, attachments: await comparisonAttachmentManifest(followup.files) } }, view)
      }, 'registering')
    }

    function retryBroadcast(route: ComparisonRoute, dispatch: ComparisonDispatch, picked?: ArrayLike<BroadcastFile['file']>): void {
      if (!dispatch.broadcastId || !currentRun) return
      const batchId = dispatch.broadcastId
      const manifest = currentRun.broadcasts?.find(batch => batch.id === batchId)?.attachments
      sendBroadcast(async view => {
        const refreshed = await call<ComparisonRun>('get', { runId })
        view.publish(refreshed)
        const current = refreshed.routes.find(target => target.id === route.id && target.sessionId === route.sessionId && !target.cleanedAt)
        const pending = current && [...current.dispatches].reverse().find(target => target.broadcastId === batchId)
        if (!pending || pending.id !== dispatch.id || !resendableBroadcast.has(pending.phase) || pending.result) {
          if (view.isCurrent()) setRetryAttachmentTarget(undefined)
          return
        }
        let upload
        if (dispatch.hasAttachments) {
          if (!manifest?.length) throw new Error('这次历史广播缺少原附件清单，请在对应窗口重新发送。')
          const files = picked ? fileRecords(picked) : await loadBroadcastAttachments(broadcastCacheId(runId, batchId))
          const matched = files && await matchComparisonAttachments(manifest, files)
          if (!matched) {
            if (view.isCurrent()) setRetryAttachmentTarget(dispatch.id)
            if (picked) throw new Error('请选择本次广播的原附件。')
            return
          }
          if (view.isCurrent() && manifest.some(file => !file.sha256)) setResultStatus('旧记录未保存附件校验信息，本次按原文件名、类型和大小补发。')
          void saveBroadcastAttachments(matched, broadcastCacheId(runId, batchId))
          upload = await uploadBroadcastFiles(view, [route], matched)
        }
        if (view.isCurrent()) setRetryAttachmentTarget(undefined)
        view.publish(await call<ComparisonRun>('followup.retry', { runId, broadcastId: batchId, routeId: route.id,
          dispatchId: dispatch.id, attachmentReceipts: upload?.attachmentReceipts[route.id], uploadError: upload?.errors[route.id] }))
      }, 'delivering')
    }

    async function readTaskAdoptionRecovery(target: ResultTarget, error?: string, signal?: AbortSignal): Promise<void> {
      setTaskAdoption({ target, recovery: {}, loading: Boolean(signal) })
      try {
        const preview = await call<TaskAdoptionRecovery>('task.adoption.recovery.preview', { runId: target.runId },
          signal && withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS))
        if (!signal?.aborted) setTaskAdoption({ target, recovery: { preview }, error })
      } catch (failure) {
        if (!signal?.aborted) setTaskAdoption({ target, recovery: {}, error: errorText(failure) })
      }
    }

    async function readTaskAdoption(target: ResultTarget, signal: AbortSignal): Promise<void> {
      const pending = currentRun?.taskAdoption
      if (pending && !pending.confirmedAt) {
        return readTaskAdoptionRecovery({ runId: target.runId, routeId: pending.routeId, resultId: pending.resultId }, undefined, signal)
      }
      setTaskAdoption({ target, loading: true })
      try {
        const preview = await call<TaskAdoptionPreview>('task.adoption.preview', { ...target, includeCleanup: false },
          withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS))
        if (signal.aborted) return
        if (preview.targetSessionId !== sourceSessionId) throw new Error('目标会话与原主线不一致，请重新打开工作台。')
        setTaskAdoption({ target, preview })
      } catch (failure) {
        if (!signal.aborted) setTaskAdoption({ target, error: errorText(failure) })
      }
    }

    function requestTaskAdoptionPreview(target: ResultTarget, recovery = false): void {
      if (busy.current || target.runId !== runId) return
      const controller = new AbortController()
      taskAdoptionRead.current = controller
      const signal = controller.signal
      const read = () => recovery ? readTaskAdoptionRecovery(target, undefined, signal) : readTaskAdoption(target, signal)
      void mutate(read, undefined, signal).finally(() => {
        if (taskAdoptionRead.current === controller) taskAdoptionRead.current = null
      })
    }

    function cancelTaskAdoptionRead(): void {
      const pending = taskAdoptionRead.current
      taskAdoptionRead.current = null
      pending?.abort()
    }

    function closeTaskAdoption(): void {
      if (busy.current && !taskAdoptionRead.current) return
      cancelTaskAdoptionRead()
      setTaskAdoption(null)
    }

    function confirmTaskAdoption(review: TaskAdoptionReview, retryCleanup = false): void {
      const preview = review.preview
      if (!preview?.canApply || !preview.fingerprint || (retryCleanup && !preview.cleanup?.fingerprint)) return
      void mutate(async () => {
        if (!retryCleanup) setTaskAdoption({ ...review, error: undefined })
        const value = await call<{ run: ComparisonRun; sessionId: string; confirmed: boolean; warning?: string;
          cleanup?: { removed: string[]; kept: Array<{ routeId: string; reason: string }> } }>(
          'task.adoption.confirm', { ...review.target, fingerprint: preview.fingerprint,
            ...(retryCleanup ? { cleanupFingerprint: preview.cleanup?.fingerprint } : {}) })
        if (value.run?.id !== runId || value.sessionId !== sourceSessionId || !value.confirmed) {
          if (value.run?.id === runId) setRun(value.run)
          const warning = value.warning || '主线上下文尚未保存，请重新核对。其他窗口已保留。'
          if (retryCleanup) setResultStatus(warning)
          else if (value.run?.id === runId && value.run.taskAdoption && !value.run.taskAdoption.confirmedAt) {
            await readTaskAdoptionRecovery(review.target, warning)
          } else setTaskAdoption({ ...review, preview: undefined, error: warning })
          return
        }
        setRun(value.run)
        setTaskAdoption(null)
        setAdopting(null)
        setSelected([mainlineId])
        invalidateGitStatus()
        setHistoryRevision(previous => previous + 1)
        const complete = preview.kind === 'text' ? '所选方案已保存到主线上下文。' : ''
        setResultStatus([complete, value.cleanup?.removed.length ? `已删除 ${value.cleanup.removed.length} 个未选窗口。` : '',
          ...value.cleanup?.kept.map(item => `${preview.cleanup?.items.find(candidate => candidate.routeId === item.routeId)?.title ?? item.routeId} 尚未删除：${item.reason}`) ?? [],
          value.warning ?? ''].filter(Boolean).join(' '))
        openMainline(true)
      }, failure => retryCleanup ? setResultStatus(`删除未完成：${errorText(failure)}`)
        : setTaskAdoption({ ...review, preview: undefined, error: errorText(failure) }))
    }

    function resolveTaskHandoff(review: TaskAdoptionReview, action: 'continue' | 'end'): void {
      const preview = review.recovery?.preview
      if (!preview || (action === 'continue' ? !preview.canContinue : !preview.canEnd)) return
      void mutate(async () => {
        const value = await call<{ run: ComparisonRun; sessionId: string; confirmed: boolean; warning?: string }>(
          'task.adoption.recovery.resolve', { runId, fingerprint: preview.fingerprint, action })
        if (value.run?.id !== runId || value.sessionId !== sourceSessionId) throw new Error('宿主返回了不同的工作台或会话。')
        setRun(value.run)
        if (action === 'continue' && !value.confirmed) {
          if (value.run.taskAdoption && !value.run.taskAdoption.confirmedAt) await readTaskAdoptionRecovery(review.target, value.warning)
          else setTaskAdoption({ target: review.target, error: value.warning ?? '交接未完成，请重新预览。' })
          return
        }
        setTaskAdoption(null)
        setHistoryRevision(previous => previous + 1)
        if (action === 'end') {
          setResultStatus('已结束交接。当前文件、上下文和其他窗口均已保留。')
          return
        }
        setAdopting(null)
        setSelected([mainlineId])
        invalidateGitStatus()
        setResultStatus('结果已保存到主线。')
        openMainline(true)
      }, failure => setTaskAdoption({ target: review.target, recovery: {}, error: errorText(failure) }))
    }

    function taskHandoffDialog(review: TaskAdoptionReview): any {
      const preview = review.recovery?.preview
      const close = closeTaskAdoption
      const fileState = { none: '仅交接回复', applied: '已写入主线', 'not-applied': '尚未写入', unknown: '待核对' }
      const contextState = { saved: '已保存', missing: '尚未确认保存', unknown: '待核对' }
      return h(SelectionDialog, { title: '核对交接', onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, '核对交接')),
        h('div', { className: cls('dialog-body') },
          preview && h('dl', { className: cls('git-merge-refs') },
            h('dt', null, '代码改动'), h('dd', null, fileState[preview.code]),
            h('dt', null, '主线上下文'), h('dd', null, contextState[preview.context])),
          preview && h('code', { className: cls('dialog-path') }, preview.targetCwd),
          preview && h('p', { className: cls('muted') }, '结束交接会保留当前文件、已保存的上下文和其他窗口。'),
          preview?.reason && h('p', { role: 'status' }, preview.reason),
          preview?.endReason && h('p', { role: 'status' }, preview.endReason),
          review.error && h('p', { role: 'alert' }, review.error),
          working && h('p', { role: 'status' }, '正在核对主线…')),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') }, dialogButton('关闭', close, working && !review.loading),
            (!preview || !preview.canContinue || !preview.canEnd) && dialogButton('重新核对', () => {
              requestTaskAdoptionPreview(review.target, true)
            }, working)),
          dialogButton('结束交接', () => resolveTaskHandoff(review, 'end'), working || !preview?.canEnd),
          dialogButton('继续交接', () => resolveTaskHandoff(review, 'continue'), working || !preview?.canContinue, true))))
    }

    function taskAdoptionDialog(): any {
      const review = taskAdoption
      if (!review || review.target.runId !== runId) return null
      if (review.recovery) return taskHandoffDialog(review)
      const preview = review.preview
      const code = preview?.kind === 'code'
      const close = closeTaskAdoption
      return h(SelectionDialog, { title: bringBackLabel, onClose: close, wide: code }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, bringBackLabel)),
        h('div', { className: cls('dialog-body') },
          preview && h('p', null, preview.notice ?? (code ? '将回复和改动带回原主线，保存为上下文。你下次发言时再继续。'
            : '将所选方案保存到原主线上下文。你下次发言时再继续。')),
          code && h('p', { className: cls('muted') }, '改动相对于起点，带回后保持未提交，不创建提交或改写分支历史。'),
          preview && h('code', { className: cls('dialog-path') }, preview.targetCwd),
          preview?.reply && h('details', { open: !code }, h('summary', null, '所选回复'), h('pre', { className: cls('reply') }, preview.reply)),
          code && preview.application && h('details', { open: true },
            h('summary', null, `${preview.application.files.length} 个改动文件`),
            h('ul', { className: cls('selection-list') }, ...preview.application.files.map(path => h('li', { key: path }, h('code', null, path)))),
            preview.application.patch && h('pre', { className: cls('reply') }, preview.application.patch),
            preview.application.truncated && h('p', { className: cls('muted') }, '仅展示部分差异。')),
          preview?.reason && h('p', { role: 'status' }, preview.reason),
          review.error && h('p', { role: 'alert' }, review.error),
          working && h('p', { role: 'status', className: cls('muted') }, '正在核对主线…')),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') }, dialogButton('取消', close, working && !review.loading),
            (review.error || (preview && !preview.canApply)) && dialogButton('重新检查', () => requestTaskAdoptionPreview(review.target), working)),
          dialogButton('确认带回', () => confirmTaskAdoption(review), working || !preview?.canApply || !preview.fingerprint, true))))
    }

    function requestAdoption(route: ComparisonRoute, resultId?: string): void {
      if (!currentRun) return
      if (currentRun.nativeWorkbench && currentRun.entry === 'task' && route.id !== mainlineId) {
        const result = resultId ?? route.result?.id ?? route.restoredResult?.id
        // Task adoption already returns to the mainline; merging is a standalone concern.
        if (result) requestTaskAdoptionPreview({ runId, routeId: route.id, resultId: result })
        return
      }
      void mutate(async () => { await choose(route, resultId) })
    }

    function adoptPane(route: ComparisonRoute, result = route.result ?? route.restoredResult): void {
      if (busy.current) return
      const selected = currentRun?.selection?.routeId === route.id
      if (versionedPaneAdoption && currentRun && route.id !== mainlineId &&
        comparisonAdoptionEligibility(currentRun, route, result) !== 'eligible') return
      if (reviewPaneAdoption && currentRun && route.id !== mainlineId) {
        openPaneAdoption(route, result?.id)
        return
      }
      if (reviewPaneAdoption && currentRun && !selected) openPaneAdoption(route)
      else if (route.releasedWorktree) resumeReleasedRoute(route, true)
      else if (selected && route.id === mainlineId) openMainline(true)
      else if (selected) openRoute(route, true)
      else if (legacyTask) requestAdoption(route, result?.id)
      else void mutate(async () => { await choose(route, versionedPaneAdoption ? result?.id : undefined, true) })
    }

    function openPaneAdoption(route: ComparisonRoute, resultId?: string): void {
      if (!currentRun) return
      adoptionAlternativesRead.current?.abort()
      const review: PaneAdoptionReview = { key: ++paneAdoptionKey.current, runId, routeId: route.id, sessionId: route.sessionId,
        resultId, expectedDecisionId: implementationDecisionId ?? null, merge: false,
        alternatives: { selections: new Set(), branchSelections: new Set() } }
      if (!currentRun.routes.some(other => other.id !== route.id && other.cwd && !other.purgedAt)) review.alternatives.items = []
      setPaneAdoption(review)
      if (!review.alternatives.items) readAdoptionAlternatives(review)
    }

    function currentAdoptionCleanup(): AdoptionCleanupPlan | undefined {
      return adoptionCleanupByRun.current.has(runId) ? adoptionCleanupByRun.current.get(runId) ?? undefined : loadAdoptionCleanup(runId)
    }

    function rememberAdoptionCleanup(plan: AdoptionCleanupPlan): void {
      const pending = plan.operations.length ? plan : null
      adoptionCleanupByRun.current.set(runId, pending)
      refreshAdoptionCleanup(version => version + 1)
      try { browserStorage()?.setItem('qask:adoption-cleanup:' + runId, pending ? JSON.stringify(pending) : '') }
      catch { /* Recovery remains available while this workbench stays open. */ }
    }

    function readAdoptionAlternatives(review: PaneAdoptionReview, previousPlan?: AdoptionCleanupPlan): void {
      adoptionAlternativesRead.current?.abort()
      const controller = new AbortController()
      adoptionAlternativesRead.current = controller
      setPaneAdoption(current => current?.key === review.key
        ? { ...current, alternatives: { ...current.alternatives, error: undefined } } : current)
      const recovery = review.recovery
      const routeIds = recovery?.operations.map(item => item.routeId)
      const payload = { runId, routeId: review.routeId, ...(recovery && { decisionId: recovery.decisionId, routeIds,
        ...(recovery.integrationId && { integrationId: recovery.integrationId }) }) }
      void call<{ items: ComparisonDismissCleanupItem[] }>('adoption.cleanup.preview', payload,
        withRequestDeadline(controller.signal, PREVIEW_REQUEST_TIMEOUT_MS)).then(({ items }) => {
        if (controller.signal.aborted) return
        if (!Array.isArray(items) || items.some(item => item.routeId === review.routeId || (routeIds && !routeIds.includes(item.routeId))) ||
            (routeIds && routeIds.some(id => !items.some(item => item.routeId === id)))) {
          throw new Error('无法核对其他窗口的清理范围。')
        }
        const remaining = recovery && remainingAdoptionCleanup(recovery, items)
        const latest = currentAdoptionCleanup()
        if (recovery && latest?.decisionId === recovery.decisionId) {
          const updated = remainingAdoptionCleanup(latest, items)
          if (updated !== latest) rememberAdoptionCleanup(updated)
        }
        const reviewedOperations = (remaining ?? previousPlan)?.operations
        const visibleItems = recovery ? items.map(item => {
          const operation = recovery.operations.find(op => op.routeId === item.routeId)
          if (operation?.directoryDone && !item.directoryRemoved && item.canRemove) {
            return { ...item, canRemove: false, canDeleteBranch: false, reason: '工作树已重新出现，保留当前目录和分支。' }
          }
          return { ...item, canDeleteBranch: item.canDeleteBranch && operation?.deleteBranch === true }
        }) : items
        const selections = reviewedOperations && new Set(visibleItems.filter(item => canSelectEndCleanup(item) &&
          reviewedOperations.some(operation => operation.routeId === item.routeId)).map(endCleanupItemKey))
        setPaneAdoption(current => current?.key === review.key ? { ...current, recovery: remaining,
          alternatives: { ...current.alternatives, items: visibleItems, ...(selections && { selections }) } } : current)
      }).catch(failure => {
        if (!controller.signal.aborted) setPaneAdoption(current => current?.key === review.key
          ? { ...current, alternatives: { ...current.alternatives, error: errorText(failure) } } : current)
      }).finally(() => {
        if (adoptionAlternativesRead.current === controller) adoptionAlternativesRead.current = null
      })
    }

    function openAdoptionCleanupRecovery(route: ComparisonRoute, plan: AdoptionCleanupPlan): void {
      adoptionAlternativesRead.current?.abort()
      const receipt = plan.afterMerge && currentRun?.integrations?.find(item =>
        item.id === plan.integrationId || item.fingerprint === plan.mergeFingerprint)
      if (receipt && receipt.continueInTarget && !receipt.continuation?.completedAt && canRecoverMergeContinuation(receipt)) {
        setPaneAdoption(null)
        showMergeContinuation(receipt)
        return
      }
      const hasToMerge = Boolean(plan.afterMerge && !receipt)
      const recovery = !hasToMerge ? { ...plan, ...(receipt && { integrationId: receipt.id }) } : undefined
      const review: PaneAdoptionReview = { key: ++paneAdoptionKey.current, runId, routeId: route.id, sessionId: route.sessionId,
        decisionId: plan.decisionId, resultId: hasToMerge ? currentRun?.selection?.resultId : undefined,
        awaitingMerge: hasToMerge, merge: hasToMerge, recovery,
        alternatives: { selections: new Set(), branchSelections: new Set() } }
      setIntegration(null)
      setPaneAdoption(review)
      if (hasToMerge) setAdoptionMerge(review, true)
      readAdoptionAlternatives(review, hasToMerge ? plan : undefined)
    }

    function setAdoptionMerge(review: PaneAdoptionReview, merge: boolean): void {
      const mergePreviewKey = ++paneAdoptionKey.current
      setPaneAdoption({ ...review, merge, mergePreviewKey, preview: undefined, mergeError: undefined })
      if (!merge) return
      const currentResult = currentRun?.routes.find(route => route.id === review.routeId)?.result
      const continuationResultId = review.decisionId && review.resultId && currentResult?.id === review.resultId ? review.resultId : undefined
      void call<IntegrationPreview>('git.integration.preview', { runId, routeIds: [review.routeId],
        ...(standalone ? { continueInTarget: true, ...(!review.decisionId && { beforeAdoption: true }),
          ...(continuationResultId && { continuationResultId }) } : review.decisionId ? { adoptionDecisionId: review.decisionId } : {}) }).then(preview => {
        setPaneAdoption(current => current?.mergePreviewKey === mergePreviewKey ? { ...current, preview } : current)
      }).catch(failure => setPaneAdoption(current => current?.mergePreviewKey === mergePreviewKey
        ? { ...current, mergeError: errorText(failure) } : current))
    }

    async function cleanAdoptedAlternatives(routeId: string, decisionId: string, alternatives: WindowCleanupReview,
      integrationId?: string, recovery?: AdoptionCleanupPlan): Promise<WindowCleanupReview> {
      const items = approvedWindowCleanupItems(alternatives)
      const { results } = await runWindowCleanup('adoption.cleanup.apply', {
        runId, routeId, decisionId, items, ...(integrationId && { integrationId }), ...(recovery && { recheck: true }) })
      if (!Array.isArray(results) || results.length !== items.length ||
          !items.every(item => results.some(outcome => outcome.routeId === item.routeId && typeof outcome.directoryRemoved === 'boolean'))) {
        throw new Error('宿主未返回完整的清理结果。')
      }
      const plan = currentAdoptionCleanup() ?? recovery
      if (plan?.routeId === routeId && plan.decisionId === decisionId) rememberAdoptionCleanup(remainingAdoptionCleanup(plan, results))
      invalidateGitStatus()
      setGroupRevision(previous => previous + 1)
      return { ...alternatives, results, error: undefined }
    }

    function confirmPaneAdoption(review: PaneAdoptionReview, route: ComparisonRoute): void {
      if (busy.current || review.runId !== runId || route.sessionId !== review.sessionId ||
          (review.merge && (!review.preview?.canApply || review.preview.target.branch !== currentRun?.mergeTarget?.branch))) return
      if (paneAdoptionChanged(review, route)) {
        setPaneAdoption({ ...review, error: '结果或采纳状态已变化，请关闭弹窗后核对最新回复。' })
        return
      }
      adoptionAlternativesRead.current?.abort()
      let decisionId = review.decisionId
      let adoptedRun = currentRun ?? undefined
      void mutate(async () => {
        if (review.recovery && decisionId) {
          if (!hasWindowCleanupSelection(review.alternatives)) return
          const alternatives = await cleanAdoptedAlternatives(route.id, decisionId, review.alternatives, review.recovery.integrationId, review.recovery)
          const recovery = remainingAdoptionCleanup(review.recovery, alternatives.results ?? [])
          setPaneAdoption({ ...review, error: undefined, recovery, alternatives })
          await refreshWorkbenchAfterGit()
          return
        }
        if (review.merge) setPaneAdoption({ ...review, checkingMerge: true })
        if (!decisionId) {
          let candidate = route
          if (route.releasedWorktree) {
            const run = await call<ComparisonRun>('worktree.resume', { runId, routeId: route.id })
            const resumed = run.routes.find(item => item.id === route.id)
            if (!resumed || resumed.releasedWorktree) throw new Error('工作树尚未重建，请重试。')
            setRun(run)
            invalidateGitStatus()
            setGroupRevision(previous => previous + 1)
            candidate = resumed
          }
          adoptedRun = (await choose(candidate, review.resultId, true, review.expectedDecisionId))?.run
          const selected = adoptedRun?.selection
          if (!selected) { setPaneAdoption(null); return }
          decisionId = selected.decisionId ?? selected.selectedAt
        }
        const requested = approvedWindowCleanupItems(review.alternatives).map(item => ({ routeId: item.routeId, deleteBranch: Boolean(item.branchFingerprint) }))
        const plan: AdoptionCleanupPlan = { routeId: route.id, decisionId, operations: requested, ...(review.merge && { afterMerge: true }) }
        if (review.merge) {
          if (requested.length || review.awaitingMerge) rememberAdoptionCleanup(plan)
          const approved = adoptedRun?.routes.find(item => item.id === route.id)?.result
          const continuationResultId = standalone && review.resultId && approved?.id === review.resultId ? review.resultId : undefined
          const request = { runId, routeIds: [route.id], ...(standalone ? { continueInTarget: true,
            ...(continuationResultId && { continuationResultId }) } : { adoptionDecisionId: decisionId }) }
          const preview = await call<IntegrationPreview>('git.integration.preview', request)
          const approvedEvidence = review.preview?.gitFingerprint
          const currentEvidence = preview.gitFingerprint
          if (!preview.canApply || !approvedEvidence || approvedEvidence !== currentEvidence || !preview.fingerprint) {
            setPaneAdoption({ ...review, decisionId, awaitingMerge: true, preview,
              error: 'Git 状态已变化，请核对当前预览后再确认。' })
            return
          }
          const integrationReview: IntegrationReview = { ids: [route.id], only: route.id, preview, adoptionDecisionId: decisionId,
            ...(standalone ? { continueInTarget: true, continuationResultId } : {}), alternatives: review.alternatives }
          if (requested.length) rememberAdoptionCleanup({ ...plan, mergeFingerprint: preview.fingerprint })
          await applyIntegrationReview(integrationReview, adoptedRun)
          return
        }
        if (requested.length || review.awaitingMerge) rememberAdoptionCleanup(plan)
        if (!requested.length) {
          setPaneAdoption(null)
          return
        }
        const adoptedReview = { ...review, decisionId, error: undefined }
        setPaneAdoption(adoptedReview)
        const alternatives = await cleanAdoptedAlternatives(route.id, decisionId, review.alternatives)
        setPaneAdoption({ ...adoptedReview, alternatives })
        await refreshWorkbenchAfterGit()
      }, failure => {
        setPaneAdoption({ ...review, decisionId, awaitingMerge: Boolean(decisionId && review.merge && !review.recovery),
          error: errorText(failure) })
      })
    }

    function paneAdoptionChanged(review: PaneAdoptionReview, route: ComparisonRoute): boolean {
      if (review.decisionId) return review.decisionId !== implementationDecisionId ||
        (Boolean(review.awaitingMerge && review.resultId) && (route.result ?? route.restoredResult)?.id !== review.resultId)
      return review.expectedDecisionId !== (implementationDecisionId ?? null) ||
        (route.id !== mainlineId && (route.result ?? route.restoredResult)?.id !== review.resultId)
    }

    function paneAdoptionDialog(): any {
      const review = paneAdoption
      const route = currentRun?.routes.find(item => item.id === review?.routeId)
      if (!review || review.runId !== runId || !route) return null
      const target = currentRun?.mergeTarget
      const mergeAllowed = Boolean(target?.branch && !currentRun?.chatOnly && !route.releasedWorktree && route.id !== mainlineId &&
        (route.repoRoot ?? route.cwd) !== target.cwd)
      const mergeLabel = target?.branch ? `合入 ${target.branch}` : '合入主线'
      const close = () => {
        if (busy.current) return
        adoptionAlternativesRead.current?.abort()
        setPaneAdoption(null)
      }
      const { alternatives, preview } = review
      const title = review.recovery ? '核对剩余清理' : review.decisionId ? '已采纳' : '采纳窗口'
      const step = preview?.steps[0]
      const mergeReady = Boolean(preview?.canApply && preview.target.branch === target?.branch)
      const deciding = !review.decisionId || review.awaitingMerge
      const choosingCleanup = deciding || Boolean(review.recovery && !alternatives.results)
      const pendingPlan = pendingAdoptionCleanup ?? review.recovery
      const priorContinuation = !review.decisionId && implementationDecisionId && pendingMergeReceipts.find(receipt =>
        receipt.decisionId === implementationDecisionId)
      const relatedMainlineWindows = target?.cwd ? openRoutes.filter(other => other.id !== route.id &&
        (other.repoRoot ?? other.cwd) === target.cwd).map(other => other.title) : []
      const currentGit = gitFor(route.sessionId)
      const sourceBranch = step?.branch ?? currentGit?.branch ?? route.branch
      const sourceCommit = step?.commit ?? currentGit?.commit
      const targetCommit = preview?.target.head
      const dirty = preview?.uncommitted
      const blockedFiles = dirty ?? (step?.status === 'conflict' ? step : undefined)
      const changesDirectory = dirty?.cwd ?? (step?.status === 'conflict' ? route.cwd : undefined)
      const chooseCleanup = (keys: string[], checked: boolean, operation?: 'branch') => setPaneAdoption(current => {
        if (current?.key !== review.key || current.alternatives.results) return current
        return { ...current, alternatives: chooseWindowCleanupItems(current.alternatives, keys, checked, operation) }
      })
      const recheckCleanup = pendingPlan?.operations.length ? () => openAdoptionCleanupRecovery(route, pendingPlan) : undefined
      return h(SelectionDialog, { title, onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, title)),
        h('div', { className: cls('dialog-body') },
          h('p', null, review.recovery ? '只列出上次选择的项目。分支删除需要重新勾选。'
            : review.decisionId ? `已采纳「${route.title}」。` : `确认后将采纳并放大「${route.title}」。`),
          !review.decisionId && (priorContinuation || pendingAdoptionCleanup) && h('section', { className: cls('merge-alternatives') },
            priorContinuation && h('p', null, '继续这次采纳会结束上次尚未完成的主线接续。已合入的提交会保留。'),
            pendingAdoptionCleanup && h('p', null, '上次待清理的分支和工作树会保留，可从项目菜单另行核对。'),
            priorContinuation && dialogButton('查看上次接续', () => { close(); showMergeContinuation(priorContinuation) }, working),
            pendingAdoptionCleanup && adopted && dialogButton('核对上次清理', () =>
              openAdoptionCleanupRecovery(adopted, pendingAdoptionCleanup), working)),
          deciding && h('section', { className: cls('merge-alternatives'), 'aria-label': '合入主线' },
            h('h3', null, '合入主线'),
            sourceBranch && h('p', { className: cls('muted') }, '当前工作树 ', h('code', null, sourceBranch),
              sourceCommit && h('code', { title: sourceCommit }, ' ' + sourceCommit.slice(0, 8))),
            h('label', { className: cls('check') }, h('input', { type: 'checkbox', className: mp('checkbox'),
              'aria-label': mergeLabel, checked: review.merge, disabled: working || !mergeAllowed,
              onChange: (event: any) => setAdoptionMerge(review, event.currentTarget.checked) }), mergeLabel),
            !mergeAllowed && h('p', { className: cls('muted') }, target?.cwd === (route.repoRoot ?? route.cwd)
              ? '此窗口已在主线工作树。' : '此窗口当前没有可合入的主线目标。'),
            !review.merge && mergeAllowed && h('p', { className: cls('muted') }, '只采纳会在当前工作树继续。'),
            review.merge && targetCommit && h('p', { className: cls('muted') }, '目标工作树 ', h('code', null, target?.branch),
              h('code', { title: targetCommit }, ' ' + targetCommit.slice(0, 8))),
            review.merge && standalone && relatedMainlineWindows.length > 0 && h('p', { className: cls('muted') },
              `接续后将与${relatedMainlineWindows.map(title => `「${title}」`).join('、')}共用主线工作树。`),
            review.merge && (review.mergeError ? h('p', { role: 'alert' }, review.mergeError)
              : !preview ? h('p', { role: 'status' }, '正在检查 Git 改动…')
                : !mergeReady ? h('p', { role: 'alert' }, dirty
                  ? dirty.cwd === preview.target.cwd ? '主线工作树有未提交改动。' : '所选窗口有未提交改动。'
                  : step?.status === 'conflict' ? '合入会发生冲突，请处理后重新检查。'
                    : preview.reason || step?.reason || '暂时无法合入，请先处理 Git 改动。')
                  : h('p', { role: 'status' }, step?.status === 'included'
                    ? `此窗口的提交已在 ${target?.branch}。确认后将在主线工作树继续。`
                    : `将合入此窗口的已提交改动。${standalone ? '合入后将在主线工作树继续。' : ''}`)),
            review.merge && blockedFiles && h('details', { open: true, className: cls('cleanup-detail') },
              h('summary', null, dirty ? '未提交文件' : '冲突文件'),
              changesDirectory && h('code', { className: cls('dialog-path') }, changesDirectory),
              h('ul', { className: cls('selection-list') }, ...blockedFiles.files.map(path => h('li', { key: path }, h('code', null, path)))),
              blockedFiles.truncated && h('p', { className: cls('muted') }, '仅显示部分文件。')),
            review.merge && mergeReady && step?.status === 'clean' && Boolean(step.commits?.length || step.files.length) &&
              h('details', { className: cls('cleanup-detail') }, h('summary', null, '查看将合入的提交和文件'),
                h('ul', { className: cls('selection-list'), 'aria-label': '将合入的提交' }, ...(step.commits ?? []).map(commit =>
                  h('li', { key: commit.id }, h('code', { title: commit.id }, commit.id.slice(0, 8)), ' ', commit.subject))),
                h('ul', { className: cls('selection-list'), 'aria-label': '将合入的文件' }, ...step.files.map(path =>
                  h('li', { key: path }, h('code', null, path)))),
                step.truncated && h('p', { className: cls('muted') }, '仅显示部分提交和文件。')),
            review.merge && (preview || review.mergeError) && h('div', { className: mp('actions') },
              changesDirectory && openWorkspaceDirectory && dialogButton('打开工作树', () => {
                void mutate(async () => {
                  if (!await openWorkspaceDirectory(changesDirectory)) throw new Error('暂时无法打开工作树。')
                }, failure => setPaneAdoption(current => current?.key === review.key ? { ...current, error: errorText(failure) } : current))
              }, working),
              dialogButton('重新检查', () => setAdoptionMerge({ ...review, error: undefined }, true), working))),
          h('section', { className: cls('merge-alternatives'), 'aria-label': '其他窗口' },
            h('h3', null, '其他窗口'),
            deciding && h('p', { className: cls('muted') }, '只清理勾选的目录和分支。对话和结果记录会保留。'),
            !alternatives.items && !alternatives.error && h('p', { role: 'status' }, '正在核对其他窗口的工作树…'),
            alternatives.error && h('p', { role: 'alert' }, alternatives.error),
            alternatives.error && !review.decisionId &&
              dialogButton('重新检查其他窗口', () => readAdoptionAlternatives(review), working),
            !review.decisionId && alternatives.items?.length === 0 && h('p', { className: cls('muted') }, '其他窗口没有待清理的工作树。'),
            renderWindowCleanupProgress(alternatives.items) ?? (choosingCleanup && cleanupSelectionList(alternatives, chooseCleanup, working,
              (keys, checked) => chooseCleanup(keys, checked, 'branch'))),
            review.decisionId && alternatives.results && cleanupResultList(alternatives.items, alternatives.results)),
          review.error && h('p', { role: 'alert' }, review.error)),
        h('footer', { className: cls('dialog-footer') },
          dialogButton(review.decisionId ? '关闭' : '取消', close, working),
          review.recovery && recheckCleanup && dialogButton('保留剩余项', () => {
            rememberAdoptionCleanup({ ...pendingPlan!, operations: [] })
            close()
          }, working),
          deciding ? dialogButton(applyingIntegration && review.merge ? step?.status === 'included' ? '正在核对主线提交…'
            : `正在合入到 ${target?.branch ?? '目标分支'}…`
            : review.checkingMerge ? '正在核对合入…'
            : review.decisionId ? review.merge ? '确认合入' : '完成采纳'
            : review.merge ? '确认采纳并合入' : '确认采纳', () => confirmPaneAdoption(review, route),
          working || route.sessionId !== review.sessionId || (review.merge && !mergeReady), true)
            : review.recovery && !alternatives.results && !alternatives.error && !review.error
              ? dialogButton('确认重试清理', () => confirmPaneAdoption(review, route), working || !hasWindowCleanupSelection(alternatives), true)
              : recheckCleanup && dialogButton('重新核对未完成项', recheckCleanup, working, true))))
    }

    async function choose(route: ComparisonRoute, resultId?: string, continueCurrent = false,
      expectedDecisionId?: string | null): Promise<SelectionReply | undefined> {
      if (!currentRun) return
      try {
        const value = await call<SelectionReply>('select', {
          runId, routeId: route.id, resultId: continueCurrent && expectedDecisionId === undefined ? undefined : resultId,
          ...(expectedDecisionId !== undefined && { expectedDecisionId }),
          ...(continueCurrent ? { continueCurrent: true } : {}) })
        if (value.run.id !== runId || value.sessionId !== route.sessionId || value.run.selection?.routeId !== route.id) {
          throw new Error('宿主未确认采纳所选窗口。')
        }
        const storedCleanup = currentAdoptionCleanup()
        if (storedCleanup && storedCleanup.decisionId !== (value.run.selection.decisionId ?? value.run.selection.selectedAt)) {
          rememberAdoptionCleanup({ ...storedCleanup, operations: [] })
        }
        setRun(value.run)
        setAdopting(null)
        setApplication(null)
        setResultStatus('')
        setManuallyFocusedDecision(undefined)
        setSelected([route.id])
        setHistoryRevision((previous) => previous + 1)
        if (route.id === mainlineId) openMainline(true)
        else openRoute(route, true)
        return value
      } catch (failure) {
        if (failure instanceof ComparisonRequestError && failure.code === 'comparison-stale-result') {
          setAdopting({ routeId: route.id, resultId })
          return
        }
        throw failure
      }
    }

    function resizeDialog(): any {
      const review = resizeReview
      if (!review || !currentRun) return null
      const needed = review.removal?.single ? 1 : review.windowIds.length - review.preset.count
      const changed = !review.windowIds.every((id, index) => openRoutes[index]?.id === id) || openRoutes.length !== review.windowIds.length
      const close = () => { if (!busy.current) setResizeReview(null) }
      const git = review.git
      if (git) {
        const title = '选择新窗口的 Git 起点'
        const disabled = working || changed || !canManageWindows
        const options = [
          { choice: 'latest', title: '从主线最新提交开始', commit: git.latestCommit },
          { choice: 'original', title: '从组合原起点开始', commit: git.originalCommit },
        ] as const
        return h(SelectionDialog, { title, onClose: close }, h('div', { className: cls('dialog-frame') },
          h('header', { className: cls('dialog-header') }, h('h2', null, title)),
          h('div', { className: cls('dialog-body') },
            h('p', null, `新增 ${-needed} 个窗口，每个窗口都有独立的工作树和分支。`),
            h('ul', { className: cls('selection-list') + ' ' + cls('git-file-list'), role: 'radiogroup', 'aria-label': 'Git 起点' },
              ...options.map(({ choice, title, commit }) => h('li', { key: choice, role: 'presentation' }, h('label', null,
                h('input', { type: 'radio', name: `${runId}-resize-base`, value: choice, 'aria-label': title,
                  checked: (review.baseChoice ?? 'latest') === choice, disabled: disabled || review.stale,
                  onChange: (event: any) => {
                    if (event.currentTarget.checked) setResizeReview({ ...review, baseChoice: choice, error: undefined })
                  } }),
                title, h('code', { title: commit }, commit.slice(0, 10)))))),
            git.branch && h('p', { className: cls('muted') }, '当前主线分支 ', h('code', null, git.branch)),
            git.dirty && h('p', { className: cls('muted') }, '主线的未提交改动会留在原目录。要带上这些改动，可以取消本次操作，提交后再切换布局。'),
            (changed || review.error) && h('p', { role: 'alert', className: mp('alert') }, changed ? '窗口已变化，请重新选择布局。' : review.error)),
          h('footer', { className: cls('dialog-footer') },
            h('div', { className: cls('dialog-secondary') }, dialogButton('取消', close, working)),
            review.stale
              ? dialogButton('重新核对起点', () => previewWorkbenchExpansion(review), disabled, true)
              : dialogButton('确认扩容', () => resizeWorkbench(review), disabled, true))))
      }
      const removal = review.removal
      if (!removal) return null
      const single = removal.single
      const title = single ? `移出「${single.title}」` : `切换到${review.preset.label}布局`
      const canRemoveEnough = single || openRoutes.filter(route => !removalBlockedReason(route)).length >= needed
      const selectedItems = removal.preview?.items.filter(item => review.removeIds.includes(item.routeId)) ?? []
      const selectedDeletes = removal.deleteIds.filter(id => selectedItems.some(item => item.routeId === id && item.canRemove && item.fingerprint && !item.dirty))
      const checkingWorktrees = !removal.preview && !removal.unavailable
      const unavailableWorktree = removal.unavailable || (single && removal.preview && !selectedItems.length)
      const confirm = single ? selectedDeletes.length ? '移出并永久删除工作树' : '移出窗口'
        : selectedDeletes.length ? `移出 ${needed} 个并永久删除 ${selectedDeletes.length} 棵工作树` : `移出 ${needed} 个并切换`
      return h(SelectionDialog, { title, onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, title)),
        h('div', { className: cls('dialog-body') },
          h('p', null, single ? '窗口会退出布局和广播。会话和工作树默认保留。'
            : `请选择 ${needed} 个窗口移出组合。会话和工作树默认保留。`),
          !canRemoveEnough && h('p', { role: 'status', className: cls('muted') }, '有多个窗口需要保留，当前无法缩到所选布局。'),
          openRoutes.some(route => review.removeIds.includes(route.id) && busyRoutes.has(route.phase)) &&
            h('p', { role: 'status', className: cls('muted') }, '运行中的会话会继续在后台，可从顶部「已移出」或侧栏打开。'),
          !single && h('ul', { className: cls('selection-list') + ' ' + cls('git-file-list'), 'aria-label': '选择要移出的窗口' },
            ...displayedRoutes.map(route => {
              const reason = removalBlockedReason(route)
              const item = removal.preview?.items.find(candidate => candidate.routeId === route.id)
              const status = [activePaneId === route.id && '当前窗口', busyRoutes.has(route.phase) && '运行中', item?.dirty && '有未提交改动', reason]
                .filter(Boolean).join(' · ')
              const checked = review.removeIds.includes(route.id)
              return h('li', { key: route.id }, h('label', null,
                h('input', { type: 'checkbox', checked, disabled: working || changed || Boolean(reason) || (!checked && review.removeIds.length >= needed),
                  'aria-label': '移出 ' + route.title,
                  onChange: (event: any) => {
                    const include = event.currentTarget.checked
                    setResizeReview(previous => previous?.removal ? { ...previous, error: undefined, removeIds: include
                      ? [...previous.removeIds, route.id] : previous.removeIds.filter(id => id !== route.id),
                    removal: { ...previous.removal, deleteIds: previous.removal.deleteIds.filter(id => id !== route.id) } } : previous)
                  } }), route.title, status && h('span', { className: cls('muted') }, status)))
            })),
          review.removeIds.length > 0 && (checkingWorktrees || unavailableWorktree) && h('p', { role: 'status', className: cls('muted') }, unavailableWorktree
            ? '暂时无法核对工作树。移出后可从「已移出」管理。' : '正在核对工作树…'),
          selectedItems.length > 0 && h('div', { role: 'group', 'aria-label': '移出时处理工作树' },
            h('ul', { className: cls('selection-list') + ' ' + cls('git-file-list') }, ...selectedItems.map(item => {
              const name = item.title ?? currentRun.routes.find(route => route.id === item.routeId)?.title ?? item.routeId
              const canDelete = item.canRemove && item.fingerprint && !item.dirty
              return h('li', { key: item.routeId },
                single && canDelete && h('p', null, '没有发现未提交的改动。'),
                canDelete ? h('label', null, h('input', { type: 'checkbox', checked: selectedDeletes.includes(item.routeId), disabled: working || changed,
                  'aria-label': `永久删除 ${name} 的工作树`, onChange: (event: any) => {
                    const include = event.currentTarget.checked
                    setResizeReview(previous => previous?.removal ? { ...previous, error: undefined, removal: { ...previous.removal,
                      deleteIds: include ? [...previous.removal.deleteIds, item.routeId] : previous.removal.deleteIds.filter(id => id !== item.routeId),
                    } } : previous)
                  } }), single ? '同时永久删除这棵工作树' : `永久删除「${name}」的工作树`)
                  : h('p', { className: cls('muted') }, single ? item.reason ?? '工作树保留' : `${name} · ${item.reason ?? '工作树保留'}`),
                single && (canDelete || item.dirty) && h('p', { className: cls('muted') }, '请确认编辑器里的修改已保存，并提交需要保留的改动。'))
            })), selectedDeletes.length > 0 && h('p', { className: cls('muted') }, '所选目录将永久删除。对话、Git 分支和原项目目录会保留，继续会话时会从原分支重建工作树。')),
          (changed || review.error) && h('p', { role: 'alert', className: mp('alert') }, changed
            ? single ? '窗口已变化，请重新打开移出确认。' : '窗口已变化，请重新选择布局。'
            : review.error)),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') }, dialogButton('取消', close, working)),
          dialogButton(confirm, () => resizeWorkbench(review), working || changed || !canRemoveEnough ||
            review.removeIds.length !== needed || Boolean(single && checkingWorktrees), true))))
    }

    function gitSetupDialog(): any {
      const review = gitSetup
      if (!review || (review.launch.entry === 'task' && (!currentRun?.gitSetupRequired || currentRun.phase === 'cancelled' || currentRun.dismissedAt))) return null
      const preparing = review.launch.entry === 'prepare'
      const preview = review.preview
      const paths = review.paths ?? []
      const canCommitEmpty = preview && preview.files.length === 0 && preview.cwd === preview.root
      const directory = preview?.requiredDirectory
      const missingDirectoryFile = Boolean(directory && !paths.some(path => path.startsWith(directory + '/')))
      const directoryHasNoCandidates = Boolean(directory && !preview?.files.some(file => file.path.startsWith(directory + '/')))
      const ready = review.git?.status === 'ready'
      const allowChatOnly = !requireWorkbenchWorktrees && !preparing && !ready
      const gitState = preview?.status ?? review.git?.status
      const missing = gitState === 'missing'
      const title = ready ? preparing ? '准备工作树' : '开启并行修改'
        : missing ? '初始化 Git' : gitState === 'unborn' ? '创建首个 Git 提交' : '准备 Git'
      const confirm = preparing ? preview ? missing ? '初始化 Git 并准备工作树' : '创建首个提交并准备工作树' : ready ? '准备工作树' : '预览首个提交'
        : preview ? missing ? '初始化 Git 并打开' : '创建首个提交并打开' : ready ? '打开独立工作树' : '预览首个提交'
      const loading = Boolean(review.loading)
      const failed = Boolean(review.error) && !preview && !ready
      const summary = ready ? '新增窗口将从当前提交创建独立工作树。'
        : directoryHasNoCandidates ? `「${directory}」中没有可纳入的文件。请从仓库根目录打开，或添加文件后重试。`
        : missingDirectoryFile ? `请至少选择一个「${directory}」中的文件。`
        : canCommitEmpty ? '将创建一个空的本地提交，再创建工作树。'
        : paths.length ? `将把 ${paths.length} 个文件纳入首个本地提交，再创建工作树。`
        : preview ? '请选择要纳入首个提交的文件。' : '工作树需要一个 Git 提交作为起点。'
      const selectedPaths = review.filesExpanded ? new Set(paths) : undefined
      const openRootIsNext = Boolean(directoryHasNoCandidates && review.launch.entry === 'standalone' && onStandalone && preview)
      const openRoot = () => { if (preview) { closeGitSetup(); onStandalone?.(preview.root) } }
      const close = () => {
        if (busy.current) return
        closeGitSetup()
        if (requireWorkbenchWorktrees && review.launch.entry === 'standalone' && !runId) onExit()
      }
      return h(SelectionDialog, { title, onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, title)),
        h('div', { className: cls('dialog-body') },
        h('code', { className: cls('dialog-path'), title: preview?.root ?? review.git?.root ?? review.cwd }, preview?.root ?? review.git?.root ?? review.cwd),
        !loading && !failed && h('p', null, summary),
        preview && preview.files.length > 0 && h('div', { className: cls('git-file-section') },
          h('div', { className: cls('git-file-tools') },
            button('查看或调整文件', () => setGitSetup({ ...review, filesExpanded: !review.filesExpanded }),
              { className: mp('button') + ' ' + cls('git-file-tool'), 'aria-expanded': Boolean(selectedPaths), disabled: working || loading })),
          selectedPaths && h('div', { className: cls('git-file-tools') },
            h('span', { className: cls('muted') }, `已选 ${paths.length} / ${preview.files.length} 个文件`),
            button('全选', () => setGitSetup({ ...review, paths: preview.files.map(file => file.path) }),
              { className: mp('button') + ' ' + cls('git-file-tool'), disabled: working || loading }),
            button('清空', () => setGitSetup({ ...review, paths: [] }),
              { className: mp('button') + ' ' + cls('git-file-tool'), disabled: working || loading })),
          selectedPaths && h('ul', { className: cls('selection-list') + ' ' + cls('git-file-list'), 'aria-label': '首个提交的文件' },
            ...preview.files.map(file => h('li', { key: file.path }, h('label', null,
              h('input', { type: 'checkbox', checked: selectedPaths.has(file.path), disabled: working || loading,
                onChange: (event: any) => {
                  setGitSetup({ ...review, paths: event.currentTarget.checked ? [...paths, file.path] : paths.filter(path => path !== file.path) })
                } }), h('code', null, file.path), file.staged && h('span', { className: cls('muted') }, '已暂存')))))),
        review.error && h('p', { role: 'alert', className: mp('alert') }, review.error),
        working && h('p', { role: 'status', className: cls('muted') }, '正在准备工作树…')),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') },
            preview && !requireWorkbenchWorktrees ? dialogButton('返回', () => setGitSetup({ ...review, preview: undefined,
              paths: undefined, filesExpanded: undefined, error: undefined }), working || loading)
              : dialogButton('取消', close, working),
            allowChatOnly && !failed && dialogButton('仅打开对话', () => resolveGitSetup(review, true), working),
            failed && allowChatOnly && dialogButton('重试读取', () => readInitialCommit(review), working),
            ((review.error && (preview || ready)) || directoryHasNoCandidates || (preview?.files.length === 0 && !canCommitEmpty)) &&
              dialogButton('重新检查 Git', () => readInitialCommit(review), working || loading)),
          failed && allowChatOnly
            ? dialogButton('仅打开对话', () => resolveGitSetup(review, true), working, true)
            : openRootIsNext
              ? dialogButton('从仓库根目录打开', openRoot, working || loading, true)
              : dialogButton(loading ? '正在读取…' : failed ? '重试读取' : confirm,
                () => preview || ready ? resolveGitSetup(review) : readInitialCommit(review),
                working || loading || missingDirectoryFile || Boolean(preview && !paths.length && !canCommitEmpty), true))))
    }

    function openMergeSession(sessionId: string, testCommand?: string, receipt?: ComparisonMergeRecord | ComparisonIntegrationRecord): boolean {
      const route = openRoutes.find(candidate => candidate.sessionId === sessionId && candidate.cwd)
      const isMainline = !standalone && sourceSessionId === sessionId && mainline?.phase !== 'unavailable'
      if (!route && !isMainline) return onOpenSession ? onOpenSession(sessionId) !== false : false
      if (testCommand && appendNativeDraft) {
        const mergeContext = receipt && ('sources' in receipt
          ? `已将 ${receipt.sources.length} 个窗口的提交合入 ${receipt.target.branch ?? '目标分支'}（${receipt.target.head.slice(0, 12)}）。\n`
          : `已将「${currentRun?.routes.find(route => route.id === receipt.routeId)?.title ?? '采纳窗口'}」的改动（提交 ${receipt.source.head.slice(0, 12)}）合入 ${receipt.target.branch ?? '目标分支'}。\n`)
        applicationDraft.current = { runId, sessionId, verification: true, destination: isMainline ? mainlineLabel() : route?.title, text:
          `${mergeContext ?? ''}请在当前工作目录用一次独立的前台终端调用运行下面的验收命令，使用工具的工作目录参数，不拼接 echo、cd 或其他命令。报告实际退出码和测试结果，保持文件不变。\n${testCommand}` }
      }
      if (route) openRoute(route, true)
      else openMainline(true)
      return true
    }

    function completedAdoptedIntegration(run: ComparisonRun | undefined, receipt: ComparisonIntegrationRecord): MergeContinuation | undefined {
      const saved = run?.integrations?.find(record => record.id === receipt.id)
      const routeId = receipt.continuationSource?.routeId
      const sessionId = saved?.continuation?.sessionId ?? saved?.targetSessionId
      const route = run?.routes.find(candidate => candidate.id === routeId)
      if (!run || run.id !== runId || !receipt.continueInTarget || !saved?.continuation?.completedAt || saved.decisionId !== receipt.decisionId ||
          !routeId || !sessionId || route?.sessionId !== sessionId || route.cleanedAt || route.detachedAt ||
          route.branch !== receipt.target.branch || route.cwd !== receipt.target.cwd ||
          run.selection?.routeId !== routeId || run.selection.sessionId !== sessionId ||
          (run.selection.decisionId ?? run.selection.selectedAt) !== receipt.decisionId) return
      return { run, routeId, sessionId }
    }

    function readWorkbenchAfterGit(): Promise<ComparisonRun | undefined> {
      return call<ComparisonRun>('get', { runId, view: 'workbench' }).catch(() => undefined)
    }

    async function refreshWorkbenchAfterGit(): Promise<void> {
      const navigation = runNavigation.current
      const run = await readWorkbenchAfterGit()
      if (run?.id === runId && projectMounted.current && runNavigation.current === navigation) setRun(run)
    }

    async function continueToMergeTarget(receipt: ComparisonMergeRecord | ComparisonIntegrationRecord, confirmedHead?: string): Promise<MergeContinuation> {
      const integrated = 'sources' in receipt
      const confirmation = confirmedHead ? { confirmedHead } : {}
      let value: MergeContinuation
      try {
        value = integrated
          ? await call<MergeContinuation>('git.integration.continue', { runId, integrationId: receipt.id, ...confirmation })
          : await call<MergeContinuation>('git.merge.continue', { runId, mergeId: receipt.id, ...confirmation })
      } catch (failure) {
        if (!integrated || !receipt.continueInTarget) throw failure
        const run = await readWorkbenchAfterGit()
        const completed = completedAdoptedIntegration(run, receipt)
        if (!completed) throw failure
        value = completed
      }
      const routeId = receipt.continuationSource?.routeId ?? (!integrated ? receipt.routeId : undefined)
      const route = value.run.routes.find(candidate => candidate.id === value.routeId)
      if (value.run.id !== runId || value.routeId !== routeId || !route || !value.sessionId || route.sessionId !== value.sessionId ||
          route.cwd !== receipt.target.cwd || route.branch !== receipt.target.branch || route.cleanedAt || route.detachedAt ||
          value.run.selection?.sessionId !== value.sessionId || value.run.selection.routeId !== routeId) {
        throw new Error('宿主未确认所选对话已接续到目标目录。')
      }
      setRun(value.run)
      setManuallyFocusedDecision(undefined)
      setSelected([route.id])
      openRoute(route, true)
      const targetBranch = receipt.target.branch ?? '目标分支'
      setResultStatus(integrated && receipt.sources.every(source => source.included)
        ? `已回到 ${targetBranch}。可在 ${route.cwd} 继续对话。`
        : `已合入 ${targetBranch}。可在 ${route.cwd} 继续对话。`)
      setHistoryRevision(previous => previous + 1)
      return value
    }

    function checkContinuationHead(review: IntegrationReview): void {
      const receipt = review.result?.receipt ?? review.legacyReceipt
      if (!receipt) return
      const update = (continuationHead?: string, continuationError?: string) => {
        setIntegration({ ...review, continuationHead, continuationError })
      }
      readIntegrationTask(async (signal, isCurrent) => {
        const current = await call<IntegrationPreview['target']>('git.continuation.preview', { runId, receiptId: receipt.id },
          withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS))
        if (!isCurrent()) return
        if (current.cwd !== receipt.target.cwd || current.branch !== receipt.target.branch || !current.head) {
          throw new Error('无法核对回执中的目标分支。')
        }
        if (current.head === receipt.target.head) update(undefined, '当前提交与合入回执一致，可重试接续。')
        else update(current.head)
      }, failure => update(undefined, errorText(failure)))
    }

    function continuationHeadNotice(head?: string): any {
      return head && h('div', { className: cls('merge-evidence'), role: 'status' },
        h('p', null, '目标分支包含原合入提交。确认后将在以下提交接续，原合入回执和复测记录保留。'),
        h('code', { className: cls('dialog-path'), 'aria-label': '当前目标提交', title: head }, head))
    }

    function canRecoverMergeContinuation(receipt: ComparisonMergeRecord | ComparisonIntegrationRecord): boolean {
      return canRecoverMergeContinuationForRun(receipt, currentRun ?? undefined)
    }

    function canRecoverMergeContinuationForRun(receipt: ComparisonMergeRecord | ComparisonIntegrationRecord, run?: ComparisonRun): boolean {
      const source = receipt.continuationSource
      const intent = 'sources' in receipt ? source?.routeId : receipt.status === 'applied' && receipt.continueInTarget && receipt.routeId
      if ('sources' in receipt && !receipt.continuation?.completedAt && completedAdoptedIntegration(run, receipt)) return true
      if ('sources' in receipt && source && !receipt.decisionId) {
        const route = run?.routes.find(candidate => candidate.id === source.routeId)
        return Boolean(standalone && route && !receipt.continuation?.completedAt && !route.cleanedAt && !route.releasedWorktree && !route.detachedAt &&
          !route.pendingWorkspace && route.sessionId === source.sessionId && route.cwd === source.cwd && route.attempt === source.attempt)
      }
      const selection = run?.selection
      const adopted = run?.routes.find(route => route.id === selection?.routeId)
      return Boolean(intent && !receipt.continuation?.completedAt && intent === adopted?.id && !adopted.cleanedAt && !adopted.releasedWorktree &&
        !adopted.detachedAt && !adopted.pendingWorkspace &&
        (!source || (source.sessionId === (selection?.sessionId ?? adopted.sessionId) && source.cwd === adopted.cwd)) &&
        receipt.decisionId === (selection?.decisionId ?? selection?.selectedAt))
    }

    function showMergeContinuation(receipt: ComparisonMergeRecord | ComparisonIntegrationRecord): void {
      integrationTrigger.current = G.document?.activeElement
      const integrated = 'sources' in receipt
      const ids = integrated ? receipt.sources.map(source => source.routeId) : [receipt.routeId]
      const result: IntegrationApplyResult = { applied: true, target: receipt.target, warning: receipt.warning,
        receipt: integrated ? receipt : undefined, steps: ids.map(ref => ({ ref, status: 'merged' })) }
      setIntegration({ ids, result, legacyReceipt: integrated ? undefined : receipt,
        continuationResultId: receipt.continuationSource?.resultId,
        continueInTarget: integrated ? receipt.continueInTarget : undefined,
        deleteMergedWorktrees: continuationCleanup.current.has(receipt.id) })
    }

    function mergeRecordStatus(record: ComparisonMergeRecord | ComparisonIntegrationRecord): string {
      if ('status' in record && record.status !== 'applied') return '合入状态待核对'
      if (record.targetChanged) return '目标代码已变化，需重新复测'
      if (record.verification?.status === 'passed') return '目标分支复测通过'
      if (record.verification?.status === 'failed') return '目标分支复测失败'
      return record.verification?.note || '目标分支待复测'
    }

    function canDraftMergeRetest(record: ComparisonMergeRecord | ComparisonIntegrationRecord): boolean {
      const id = record.targetSessionId
      return Boolean(!record.targetChanged && record.verification?.version &&
        record.verification.status !== 'passed' && record.verification.command && appendNativeDraft && id &&
        (openRoutes.some(route => route.sessionId === id && route.cwd) ||
          (!standalone && sourceSessionId === id && mainline?.phase !== 'unavailable')))
    }

    function mergeReceipt(record?: ComparisonMergeRecord | ComparisonIntegrationRecord, actions = true): any {
      if (!record) return null
      const integrated = 'sources' in record
      const applied = integrated || record.status === 'applied'
      const targetSessionId = record.targetSessionId
      const canDraft = canDraftMergeRetest(record)
      const alreadyIncluded = integrated && record.sources.length > 0 && record.sources.every(source => source.included)
      return h('div', { className: cls('merge-receipt'), role: 'status' },
        h('span', null, alreadyIncluded ? '提交已在 ' : integrated ? `${record.sources.length} 个窗口已合入 ` : applied ? '已合入 ' : '合入 ',
          h('strong', null, record.target.branch ?? '目标分支')),
        h('code', { title: record.target.head }, record.target.head.slice(0, 8)),
        h('span', { 'data-status': record.targetChanged ? 'pending' : record.verification?.status ?? 'pending' }, mergeRecordStatus(record)),
        integrated && h('span', { className: cls('muted'), title: record.target.cwd }, record.sources.map(source => source.label).join('、')),
        integrated && record.warning && h('span', { className: cls('muted') }, '合入时提示：' + record.warning),
        actions && canRecoverMergeContinuation(record) &&
          button('查看对话接续', () => showMergeContinuation(record), { disabled: working }),
        actions && targetSessionId && button(canDraft ? '填入复测请求' : '打开目标会话', () => {
          if (!openMergeSession(targetSessionId, canDraft ? record.verification?.command : undefined, record)) {
            setResultStatus('暂时无法打开目标会话，请从目标目录继续。')
          }
        }, { disabled: working }),
        actions && integrated && !targetSessionId && h('code', { title: record.target.cwd, 'aria-label': '目标分支目录' }, record.target.cwd),
        actions && integrated && !targetSessionId && openWorkspaceDirectory && button('打开目标目录复测', () => {
          void mutate(async () => {
            if (!await openWorkspaceDirectory(record.target.cwd)) throw new Error('暂时无法打开目标目录。可复制目录路径继续。')
          })
        }, { disabled: working }),
        actions && !applied && button('核对合入状态', () => { void mutate(async () => setRun(await call<ComparisonRun>('get', { runId }))) }, { disabled: working }))
    }

    function canSendConflict(route: ComparisonRoute): boolean {
      const writable = route.permissionMode ? route.permissionMode !== 'read-only'
        : currentRun?.entry === 'task' ? (route.taskMode ?? currentRun.mode) === 'trial' : Boolean(currentRun?.nativeWorkbench && !currentRun.chatOnly)
      return Boolean(route.model && writable)
    }

    function handOffConflict(route: ComparisonRoute, step: IntegrationStep, preparedPrompt?: string): void {
      const preview = integration?.preview
      if (!integration || !preview || !route.cwd || !route.branch || busy.current) return
      if (prepareConflictsWithGit && !preparedPrompt) {
        const plan = prepareConflictsWithGit(preview, step, route.repoRoot ?? route.cwd)
        if (!plan?.prompt) return
        let verified = false
        void mutate(async () => {
          const state = await call<{ready: boolean}>('git.conflict.ready', {
            runId, routeId: route.id, sourceHead: step.commit, targetHead: preview.target.head,
          })
          if (!state.ready) throw new Error('未在所选窗口找到这次预览对应的 Git 冲突。请核对工作树和提交。')
          if (integration.conflictModel) {
            const selection = availableModels.find(model => modelKey(model) === integration.conflictModel)
            if (!selection) throw new Error('所选模型已不可用，请重新选择。')
            await call(standalone ? 'layout.model.select' : 'task.model.select', {sessionId: route.sessionId, selection})
          }
          verified = true
        }, failure => setIntegration({ ...integration, error: errorText(failure) })).then(() => {
          if (verified) handOffConflict(route, step, plan.prompt)
        })
        return
      }
      const prefix = preview.steps.slice(0, preview.steps.indexOf(step) + 1)
      const files = []
      let fileChars = 0
      for (const path of step.files) {
        const quoted = JSON.stringify(path)
        fileChars += quoted.length + 1
        if (fileChars > 16000) break
        files.push(quoted)
      }
      const prompt = preparedPrompt ?? [
        '请解决这次 Git 合并冲突，保留各任务的预期行为。先核对当前工作树和分支；如果工作目录有未提交修改、正在合并、或下面的分支已移动，请先停下说明情况。',
        '仅在此工作树处理：' + JSON.stringify(route.cwd) + '，分支 ' + JSON.stringify(route.branch) + '。',
        '目标分支 ' + JSON.stringify(preview.target.branch) + '，预检提交 ' + preview.target.head + '。',
        '本次冲突涉及的窗口分支与提交：',
        ...prefix.map(item => JSON.stringify(item.branch) + ' ' + item.commit),
        'Git 预检报告的冲突文件' + ((step.truncated || files.length < step.files.length) ? '（部分文件，完整清单以 Git 为准）' : '') + '：',
        ...files,
        '在当前窗口分支用 Git 合入上述目标提交和其他所列窗口提交，逐一解决冲突。核对差异、运行相关测试，并在当前分支保存解决结果，报告提交号及测试情况。不要修改目标分支、其他工作树或推送远端。',
      ].join('\n')
      const ids = [route.id, ...integration.ids.filter(id => id !== route.id)]
      const handoff = { runId, sessionId: route.sessionId, ids, only: integration.only, merge: integration.merge,
        continuationResultId: integration.continuationResultId, continueInTarget: integration.continueInTarget }
      try { browserStorage()?.setItem('dsh-multipane:merge-conflict:' + runId, JSON.stringify(handoff)) } catch {}
      if (preparedPrompt || integration.resolver === 'pick-model' || !canSendConflict(route)) {
        setConflictHandoff({ ...handoff, prompt })
        applicationDraft.current = { runId, sessionId: route.sessionId, conflict: true, destination: route.title, text: prompt }
        setIntegration(null)
        setResultStatus('')
        openRoute(route, true)
        return
      }
      const requestId = integration.resolver === route.id && integration.requestId ? integration.requestId : clientRequestId()
      const review = { ...integration, requestId, resolver: route.id }
      setIntegration(review)
      void mutate(async () => {
        const updated = await call<ComparisonRun>('followup', {
          runId, clientRequestId: requestId, routeIds: [route.id], mode: 'queue', text: prompt, attachments: [],
        })
        const dispatch = updated.routes.find(item => item.id === route.id)?.dispatches.find(item => item.broadcastId === requestId)
        if (!dispatch) throw new Error('未收到处理窗口的投递记录，请重新核对本次请求。')
        setRun(updated)
        setConflictHandoff(handoff)
        setIntegration(null)
        if (resendableBroadcast.has(dispatch.phase)) {
          setBroadcastId(requestId)
          setTab('results')
          setResultStatus('冲突任务投递待核对，请查看本次发送记录。')
        } else {
          openRoute(route, true)
          setResultStatus(nativePaneMenu ? '冲突任务已交给此窗口。处理完成后，右键窗口顶部选择「重新预检合并」。'
            : '冲突任务已交给此窗口。处理完成后，从窗口操作中选择「重新预检合并」。')
        }
      }, failure => setIntegration({ ...review, error: errorText(failure) }))
    }

    async function copyPushHint(review: IntegrationReview, hint: string): Promise<void> {
      const updateCopyStatus = (pushCopyStatus: IntegrationReview['pushCopyStatus']) => {
        setIntegration(previous => previous && previous.result === review.result
          ? { ...previous, pushCopyStatus } : previous)
      }
      updateCopyStatus('copying')
      try {
        await G.navigator.clipboard.writeText(hint)
        updateCopyStatus('copied')
      } catch {
        updateCopyStatus('failed')
      }
    }

    function integrationDialog(): any {
      const review = integration
      if (!review) return null
      const preview = review.preview
      const close = () => {
        if (busy.current && !integrationRead.current) return
        cancelIntegrationRead()
        setIntegration(null)
        integrationTrigger.current?.focus?.({ preventScroll: true })
      }
      const closeDisabled = working && !integrationReading
      const merged = review.result?.applied
      const mainlineOnly = adoption?.continueInIntegrationTarget && Boolean(review.only)
      const alternatives = review.alternatives
      const cleanAlternatives = hasWindowCleanupSelection(alternatives)
      const cleaningAlternatives = Boolean(merged && working && cleanAlternatives && !alternatives?.results && !alternatives?.error &&
        (!review.continueInTarget || review.continuationCompleted))
      const continueRequested = Boolean(review.continueInTarget || review.continuationResultId)
      const alreadyIncluded = review.continueInTarget && (preview?.canApply && preview.steps[0]?.status === 'included' ||
        review.result?.receipt?.sources.every(source => source.included))
      const confirmation = alreadyIncluded ? cleanAlternatives ? '回到主线并清理' : '回到主线继续'
        : cleanAlternatives || (mainlineOnly && review.deleteMergedWorktrees)
          ? continueRequested ? '合入、接续和清理' : '合入并清理'
          : continueRequested ? '确认合入并继续' : '确认合入'
      const chooseAlternatives = (keys: string[], checked: boolean, operation?: 'branch') => {
        setIntegration(previous => {
          if (!previous || !alternatives || previous.alternatives !== alternatives || previous.result?.applied) return previous
          return { ...previous, alternatives: chooseWindowCleanupItems(alternatives, keys, checked, operation) }
        })
      }
      const available = review.merge && review.merge.targetCwd !== currentRun?.mergeTarget?.cwd
        ? singleMergeRoutes.filter(route => (route.repoRoot ?? route.cwd) !== review.merge!.targetCwd) : mergeableRoutes
      const candidates = (currentRun?.routes ?? []).filter(route => review.ids.includes(route.id) ||
        (!review.opening && !merged && !review.only && available.includes(route)))
      const conflictStep = preview?.steps.find(step => step.status === 'conflict')
      const resolvers = conflictStep && preview ? candidates.filter(route => {
        const source = preview.steps.find(item => item.ref === route.id)
        return source && ['conflict', 'clean', 'included'].includes(source.status) && route.branch === source.branch &&
          !route.detachedAt && !route.cleanedAt &&
        (mergeableRoutes.includes(route) || (review.merge && !busyRoutes.has(route.phase)) ||
          Boolean(review.requestId && route.id === review.resolver))
      }) : []
      const resolver = resolvers.find(route => route.id === review.resolver) ?? resolvers.find(route => route.id === conflictStep?.ref) ?? resolvers[0]
      const gitResolver = prepareConflictsWithGit && resolvers.find(route => route.id === conflictStep?.ref)
      const nativeConflict = gitResolver && preview && conflictStep &&
        prepareConflictsWithGit?.(preview, conflictStep, gitResolver.repoRoot ?? gitResolver.cwd)
      const receipt = review.result?.receipt ?? review.legacyReceipt
      const continueTarget = merged && !review.continuationCompleted && receipt && canRecoverMergeContinuation(receipt)
      const continuationIsNext = Boolean(continueTarget && (continueRequested || review.continuationHead || review.continuationError))
      const mainlineTarget = mainlineOnly ? currentRun?.mergeTarget : undefined
      const destination = review.result?.target ?? preview?.target ?? (mainlineTarget && { ...mainlineTarget, head: '' })
      const targets = preview?.targets ?? []
      const selectedTarget = targets.find(item => item.cwd === destination?.cwd && item.branch === destination?.branch)
      const pushHint = merged ? preview?.pushHint : undefined
      const dirty = !merged ? preview?.uncommitted : undefined
      const dirtySession = dirty?.sessionId
      const dirtyTarget = dirty && dirty.cwd === destination?.cwd
      const dirtyRoute = dirty && !dirtyTarget && candidates.find(route =>
        route.sessionId === dirtySession || route.repoRoot === dirty.cwd)
      const changesSession = dirtySession ?? (merged && (receipt?.targetChanged || receipt?.warning) ? receipt.targetSessionId : undefined)
      const targetSession = receipt?.targetSessionId
      const canReview = changesSession && canReviewWorkspaceChanges?.()
      const continuationResult = !merged ? integrationContinuationResult(review) : undefined
      const offerContinuation = !merged && !review.continueInTarget && Boolean(continuationResult || review.continuationResultId)
      const offerCleanup = supportsWorkbenchCleanup && !merged && !alreadyIncluded
      const title = merged ? alreadyIncluded ? '已确认主线' : '已合入目标分支'
        : mainlineOnly ? '合入主线' : adoption?.continueInIntegrationTarget ? '合入提交' : review.only || review.ids.length <= 1 ? mergeThisWindow() : mergeWindows()
      const options = [
        offerContinuation && h('label', { key: 'continue', className: cls('check') },
          h('input', { type: 'checkbox', className: mp('checkbox'), checked: Boolean(review.continuationResultId),
            disabled: working || (!continuationResult && !review.continuationResultId), 'aria-label': continueInMergeTargetLabel,
            onChange: (event: any) => readIntegration({ ...review,
              continuationResultId: event.currentTarget.checked ? continuationResult : undefined }) }), continueInMergeTargetLabel),
        offerCleanup && h('label', { key: 'cleanup', className: cls('check'), title: deleteMergedWorktreesHint },
          h('input', { type: 'checkbox', className: mp('checkbox'), checked: Boolean(review.deleteMergedWorktrees), disabled: working || !preview?.canApply,
            'aria-label': deleteMergedWorktreesLabel, 'aria-description': deleteMergedWorktreesHint,
            onChange: (event: any) => setIntegration({ ...review, deleteMergedWorktrees: event.currentTarget.checked }) }), deleteMergedWorktreesLabel),
      ]
      const showHeadCheck = continueTarget && (receipt.targetChanged || review.continuationError || receipt.warning)
      const source = candidates[0]
      const step = preview?.steps.find(item => item.ref === source?.id)
      const files = dirty?.files ?? step?.files ?? []
      const changesLabel = dirty ? '未提交文件' : conflictStep ? '冲突文件' : '改动文件'
      const targetRef = destination?.branch || mainlineTarget?.branch || destination?.head?.slice(0, 8)
      const mainlineBlocker = dirty
        ? dirtyTarget ? '目标分支有未提交改动，请先处理。' : `请先提交${source ? `「${source.title}」` : '来源窗口'}的改动。`
        : preview?.reason || step?.reason || (preview && !preview.canApply ? '暂时无法合入。' : undefined)
      const retryPreview = !merged && (!preview?.canApply || review.error || review.result || (!mainlineOnly && alternatives?.error))
      const canConfirm = Boolean(preview?.canApply && !review.error && !review.result && review.ids.length)
      const emptySources = review.empty ? integrationCandidates(currentRun, gitFor, true) : []
      const reviewIsNext = mainlineOnly && !merged && Boolean(dirty)
      const reviewAction = canReview ? dialogButton(merged || dirtyTarget ? '审阅目标分支改动' : mainlineOnly ? '审阅窗口改动' : '审阅所选窗口改动', () => {
        if (reviewWorkspaceChanges?.(changesSession)) close()
        else setIntegration({ ...review, error: '暂时无法打开本地变更，请从相关目录审阅。' })
      }, working, reviewIsNext) : dirtySession ? dialogButton(dirtyTarget ? '打开目标会话' : '返回所选窗口', () => {
        if (openMergeSession(dirtySession)) close()
        else setIntegration({ ...review, error: '暂时无法打开会话。' })
      }, working, reviewIsNext) : dirty && openWorkspaceDirectory && dialogButton('打开工作树', () => {
        void mutate(async () => {
          if (!await openWorkspaceDirectory(dirty.cwd)) throw new Error('暂时无法打开工作树。')
        }, failure => setIntegration({ ...review, error: errorText(failure) }))
      }, working, reviewIsNext)
      const retryIsNext = mainlineOnly && !canConfirm && !reviewAction && !resolver
      const retryAction = retryPreview && (!mainlineOnly || preview || review.error) &&
        dialogButton(mainlineOnly ? '重新检查' : '重新预检', () => {
          if (mainlineOnly) integrationHeading.current?.focus?.({ preventScroll: true })
          readIntegration(review)
        }, working || (!review.opening && !review.ids.length), retryIsNext)
      const offersMergeOptions = mainlineOnly && !merged && (offerContinuation || offerCleanup || alternatives) &&
        (preview?.canApply || (offerContinuation && review.continuationResultId) || review.deleteMergedWorktrees || cleanAlternatives)
      const selectedOptions = Number(offerContinuation && Boolean(review.continuationResultId)) + Number(Boolean(review.deleteMergedWorktrees)) +
        (alternatives?.selections.size ?? 0)
      const alternativesPanel = alternatives && (!merged || cleanAlternatives) && h('section', { className: cls('merge-alternatives'), 'aria-label': '其他窗口' },
        h('h3', null, '其他窗口'),
        !merged && h('p', { className: cls('muted') }, review.continueInTarget
          ? '其他窗口的分支和工作树默认保留。回到主线后只清理勾选项，并保留对话和结果记录。'
          : '合入成功后清理勾选项，保留对话和结果记录。'),
        alternatives.error && h('p', { role: 'alert', className: mp('alert') }, alternatives.error),
        merged && review.adoptionDecisionId && pendingAdoptionCleanup && adopted && (alternatives.error || alternatives.results) &&
          dialogButton('重新核对未完成项', () => openAdoptionCleanupRecovery(adopted, pendingAdoptionCleanup), working),
        merged && !review.adoptionDecisionId && cleanAlternatives && alternatives.error && review.result?.receipt && h('div', { className: mp('actions') },
          dialogButton('重试清理其他窗口', () => {
            void mutate(async () => {
              const next = { ...review, alternatives: { ...alternatives, error: undefined } }
              setIntegration(next)
              setIntegration(await cleanupIntegrationAlternatives(next))
              await refreshWorkbenchAfterGit()
            })
          }, working)),
        mainlineOnly && !merged && preview?.canApply && alternatives.error &&
          dialogButton('重新检查其他窗口', () => setIntegration({ ...review, alternatives: { ...alternatives, error: undefined } }), working),
        !merged && !alternatives.items && !alternatives.error && h('p', { role: 'status' }, '正在核对其他窗口的工作树…'),
        !merged && alternatives.items?.length === 0 && h('p', { role: 'status' }, '其他窗口没有待清理的工作树。'),
        !merged && cleanupSelectionList(alternatives, chooseAlternatives, working || !preview?.canApply,
          alternatives.branchSelections && ((keys, checked) => chooseAlternatives(keys, checked, 'branch'))),
        cleaningAlternatives && (renderWindowCleanupProgress(alternatives.items) ?? h('p', { role: 'status' }, '正在清理其他窗口…')),
        alternatives.results && cleanupResultList(alternatives.items, alternatives.results))
      function gitSummary(label: string, value: any, icon: string, content?: any, status?: string): any {
        const row = h(content ? 'summary' : 'div', { className: cls('merge-summary-row') },
          toolIcon(icon), h('span', null, label), h('span', { className: cls('merge-summary-value'), 'data-status': status }, value))
        return content ? h('details', null, row, h('div', { className: cls('merge-summary-content') }, content)) : row
      }
      return h(SelectionDialog, { title, onClose: close, wide: !mainlineOnly }, h('div', {
        className: cls('dialog-frame') + (mainlineOnly ? ' ' + cls('mainline-merge-dialog') : ''),
      },
        h('header', { className: cls('dialog-header') }, h('h2', { ref: integrationHeading, tabIndex: -1 }, title)),
        h('div', { className: cls('dialog-body') },
          !merged && !mainlineOnly && !review.empty && h('p', { className: cls('muted') },
            review.continuationResultId ? '合入已提交改动，然后在目标目录接续此窗口的对话。'
              : (review.only ? '' : '可以取消勾选暂不合入的窗口。') +
                (offerContinuation ? '可以选择合入后在目标目录继续对话。' : mergeOnlyHint)),
          !merged && review.continueInTarget && h('p', { className: cls('muted') }, alreadyIncluded
            ? `此窗口的提交已在 ${targetRef ?? '主线分支'}。确认后回到主线工作树继续对话。`
            : `确认后将此窗口的已提交改动合入 ${targetRef ?? '主线分支'}，并在主线工作树继续对话。`),
          mainlineOnly && h('section', { className: cls('merge-summary'), 'aria-label': 'Git 合入预览' },
            gitSummary('分支', h('span', { className: cls('merge-summary-refs') },
              source && h('span', { title: step?.branch ?? source.branch }, source.title),
              source && h('span', { role: 'img', 'aria-label': '合入到' }, '→'),
              h('code', { title: targetRef }, targetRef ?? '待确认')),
            'M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM6 8v8m12-8c0 6-12 1-12 8',
            destination && h('dl', { className: cls('merge-summary-paths') },
              source && h('dt', null, source.title),
              source && h('dd', null,
                (step?.branch ?? source.branch) && h('code', null, step?.branch ?? source.branch),
                source.cwd && h('code', { className: cls('dialog-path') }, source.cwd)),
              h('dt', null, '目标分支'),
              h('dd', null, h('code', { className: cls('dialog-path'), 'aria-label': '目标分支目录' }, destination.cwd)))),
            !merged && gitSummary('提交', step?.commits?.length ? `${step.commits.length} 个${step.truncated ? '（部分）' : ''}`
              : dirty && !dirtyTarget ? '待提交' : step?.status === 'included' ? '已在目标分支' : '—',
            'M3 12h5m8 0h5m-5 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
            step?.commits?.length ? h('ul', { className: cls('selection-list'), 'aria-label': '将合入的提交' },
              ...step.commits.map(commit => h('li', { key: commit.id, className: cls('merge-commit') },
                h('code', { title: commit.id }, commit.id.slice(0, 8)), h('span', null, commit.subject)))) : undefined),
            !merged && gitSummary('改动', dirty || conflictStep || step?.status === 'clean'
              ? `${files.length} 个${changesLabel}${(dirty?.truncated ?? step?.truncated) ? '（部分）' : ''}` : '—',
            'M6 3h8l4 4v14H6zM14 3v5h4m-6 3v6m-3-3h6',
            files.length > 0 && h('ul', { className: cls('selection-list'), 'aria-label': changesLabel },
              ...files.map(path => h('li', { key: path }, h('code', null, path)))), dirty || conflictStep ? 'blocked' : undefined)),
          destination && !mainlineOnly && h('p', { className: cls('merge-evidence') }, '合入到 ',
            !merged && targets.length > 0 && (targets.length > 1 || !selectedTarget)
              ? select('合入到分支', selectedTarget?.branch ?? '', branch => {
                const target = targets.find(item => item.branch === branch)
                if (target) readIntegration({ ...review, merge: { targetBranch: target.branch, targetCwd: target.cwd } })
              }, [...(!selectedTarget ? [option('', '选择目标分支')] : []), ...targets.map(target => option(target.branch, target.branch))], working)
              : h('code', null, destination.branch || mainlineTarget?.branch || destination.head?.slice(0, 8))),
          destination && !mainlineOnly && h('code', { className: cls('dialog-path'), 'aria-label': '目标分支目录' }, destination.cwd),
          !merged && !mainlineOnly && targets.length > 0 && h('p', {className: cls('muted')},
            '目标分支须已在独立工作树中检出。要合入其他分支，请先为该分支创建或切换一个独立工作树。'),
          dirtyRoute && windowSwitchedBranch(dirtyRoute) && h('p', {className: cls('muted')},
            '此工作树已切换分支。请在该工作树的终端提交，再重新预检。'),
          review.empty && (emptySources.length ? h('ul', {className: cls('selection-list'), 'aria-label': '窗口提交状态'},
            ...emptySources.map(route => {
              const git = gitFor(route.sessionId)
              const changed = Boolean(git?.changed)
              const note = !git ? '无法读取工作树的 Git 状态，请检查目录后重新预检。'
                : git.conflicts ? '工作树有未解决的冲突，请在窗口中处理后重新预检。'
                : changed ? windowSwitchedBranch(route) ? '此工作树已切换分支。请在该工作树的终端提交，再重新预检。'
                  : '有未提交的改动。请先提交要合入的文件。'
                : git.includedInTarget === true ? '当前提交已在目标分支，没有新的提交可合入。'
                : git.includedInTarget === false ? '已有新的提交，请重新预检。'
                : '无法确认当前提交是否已在目标分支，请重新预检。'
              return h('li', {key: route.id}, h('strong', null, route.title), h('p', null, note),
                changed && (canCommitWindow(route) && !git?.conflicts && !git?.shared
                  ? dialogButton('选择文件并提交', () => setCommitWindow({runId, route}), working)
                  : dialogButton('返回所选窗口', () => { close(); openRoute(route, true) }, working)))
            })) : h('p', {role: 'status'}, '请等独立工作树中的窗口就绪后重新预检。')),
          !mainlineOnly && !review.empty && h('ul', { className: cls('selection-list'), 'aria-label': merged ? '已合入的窗口' : '选择要合入的窗口' },
            ...candidates.map(route => {
              const checked = review.ids.includes(route.id)
              const step = preview?.steps.find(item => item.ref === route.id)
              return h('li', { key: route.id },
                h('label', null,
                  !review.only && !merged && h('input', { type: 'checkbox', checked, disabled: working || Boolean(review.opening),
                    'aria-label': '合入 ' + route.title,
                    onChange: () => toggleIntegrationRoute(route.id) }),
                  h('span', null, route.title),
                  merged && h('span', { className: cls('integration-status') }, step?.status === 'included' ||
                    review.result?.receipt?.sources.some(source => source.routeId === route.id && source.included) ? '已在目标分支' : '已合入'),
                  !merged && step && h('span', {
                    className: checked ? cls('integration-status') : cls('muted'),
                    'data-status': step.status,
                  }, step.status === 'clean' ? step.reason ?? '可合入' : step.status === 'included' ? '已包含在所选分支中' : step.status === 'conflict' ? '有冲突'
                    : step.status === 'unavailable' ? step.reason ?? '无法合入' : '未参与')),
                !merged && step?.commits?.length ? h('details', { className: cls('git-merge-preview') },
                  h('summary', null, `${step.commits.length} 个提交${step.truncated ? '（部分）' : ''}`),
                  h('ul', { className: cls('selection-list'), 'aria-label': '将合入的提交' },
                    ...step.commits.map(commit => h('li', { key: commit.id, className: cls('merge-commit') },
                      h('code', null, commit.id.slice(0, 8)), h('span', null, commit.subject))))) : null,
                !merged && step?.status === 'clean' && step.files.length > 0 && h('details', { className: cls('git-merge-preview') },
                  h('summary', null, `${step.files.length} 个改动文件${step.truncated ? '（部分）' : ''}`),
                  h('ul', { className: cls('selection-list'), 'aria-label': '改动文件' },
                    ...step.files.map(path => h('li', { key: path }, h('code', null, path))))))
            })),
          !review.ids.length && !working && !review.error && !review.empty && h('p', { role: 'status', className: cls('muted') }, '请选择要合入的窗口。'),
          dirty && !mainlineOnly && h('details', { open: true, className: cls('git-merge-preview') },
            h('summary', null, `未提交文件${dirty.truncated ? '（部分）' : ''}`),
            h('code', { className: cls('dialog-path') }, dirty.cwd),
            h('ul', { className: cls('selection-list'), 'aria-label': '未提交文件' },
              ...dirty.files.map(path => h('li', { key: path }, h('code', null, path))))),
          conflictStep && h('div', { className: cls('merge-blocker'), role: 'alert' },
            !mainlineOnly && h('p', null, '「' + conflictStep.label + '」合入目标分支时有冲突。'),
            !mainlineOnly && conflictStep.files.length > 0 && h('ul', { className: cls('selection-list'), 'aria-label': '冲突文件' },
              ...conflictStep.files.map(path => h('li', { key: path }, h('code', null, path)))),
            prepareConflictsWithGit ? nativeConflict && h('div', null,
              nativeConflict.waiting && h('p', null, nativeConflict.waiting),
              nativeConflict.instructions && h('ol', null, ...nativeConflict.instructions.map(instruction =>
                h('li', { key: instruction }, instruction))),
              nativeConflict.prompt && gitResolver && availableModels.length > 0 &&
                h('label', null, '处理模型 ', select('处理模型', review.conflictModel ?? '',
                  value => setIntegration({ ...review, conflictModel: value || undefined }),
                  [option('', gitResolver.model ? '沿用 ' + modelLabel(gitResolver.model) : '在窗口选择模型'),
                    ...availableModels.map(model => option(modelKey(model), modelLabel(model)))], working)),
              nativeConflict.prompt && gitResolver && dialogButton('核对 Git 冲突并准备请求',
                () => handOffConflict(gitResolver, conflictStep), working, true)) :
            resolver ? h('div', { className: mp('actions') },
              h('label', null, '处理窗口与模型 ', select('处理窗口与模型', review.resolver === 'pick-model' ? 'pick-model' : resolver.id,
                id => setIntegration({ ...review, resolver: id, requestId: undefined, error: undefined }), [...resolvers.map(route =>
                  option(route.id, route.title + ' · ' + (route.model ? modelLabel(route.model) : '在窗口选择模型'))),
                  option('pick-model', '选择其他模型…')], working)),
              dialogButton(canSendConflict(resolver) && review.resolver !== 'pick-model' ? '交给模型处理' : '在窗口准备处理', () => handOffConflict(resolver, conflictStep), working, true))
              : h('p', { className: cls('muted') }, '请在参与合并的独立工作树中处理冲突，提交后重新预检。')),
          !preview && !review.error && working && h('p', { role: 'status', className: cls('muted') }, '正在预演合并…'),
          mainlineOnly && !merged && !conflictStep && mainlineBlocker && h('p', { role: 'status', className: cls('merge-blocker') }, mainlineBlocker),
          !mainlineOnly && preview && !preview.canApply && !conflictStep && preview.reason &&
            h('p', { role: 'status', className: cls('merge-blocker') }, preview.reason),
          review.error && h('p', { role: 'alert', className: mp('alert') }, review.error),
          review.continuationError && h('p', { role: 'alert', className: mp('alert') }, review.continuationError),
          continuationHeadNotice(review.continuationHead),
          review.result && !review.result.applied && review.result.error &&
            h('p', { role: 'alert', className: mp('alert') }, review.result.error),
          review.result?.warning && h('p', { role: 'status', className: cls('muted') }, review.result.warning),
          merged && working && !cleaningAlternatives && (continueRequested && !review.continuationCompleted
            ? h('p', { role: 'status' }, '正在接续对话…')
            : review.deleteMergedWorktrees && !review.cleanup && h('p', { role: 'status' }, '正在检查并清理已合入的工作树…')),
          review.cleanup && h('p', { role: 'status' }, review.cleanup.removed.length
            ? `已删除 ${review.cleanup.removed.length} 棵工作树。Git 分支、聊天记录和原项目目录已保留。` : '工作树目录已保留。'),
          review.cleanup && review.cleanup.kept.length > 0 && h('ul', { className: cls('selection-list'), 'aria-label': '保留的工作树' },
            ...review.cleanup.kept.map(({ routeId, reason }) => h('li', { key: routeId },
              `${currentRun?.routes.find(route => route.id === routeId)?.title ?? routeId} · ${reason}`))),
          merged && review.error && review.deleteMergedWorktrees && !review.cleanup && review.result?.receipt &&
            (!continueRequested || review.continuationCompleted) && h('div', { className: mp('actions') },
              dialogButton('重试清理工作树', () => {
                void mutate(() => cleanupMergedWorktrees({ ...review, error: undefined }))
              }, working)),
          merged && pushHint && h('div', null,
            h('div', { className: mp('actions') },
              h('code', { className: cls('dialog-path'), title: '推送到远端请在目标目录执行' }, pushHint),
              dialogButton('复制推送命令', () => { void copyPushHint(review, pushHint) }, working || review.pushCopyStatus === 'copying')),
            h('p', { role: 'status', className: cls('muted') }, review.pushCopyStatus === 'copied' ? '已复制推送命令。'
              : review.pushCopyStatus === 'failed' ? '无法复制推送命令，请手动选择并复制。' : null)),
          merged && h('p', { role: 'status', className: cls('muted') },
            alreadyIncluded ? '此窗口的提交已在目标分支。' : `已合入 ${review.result!.steps.filter(step => step.status === 'merged').length} 路`,
            destination?.head && h('code', { title: destination.head }, destination.head.slice(0, 8))),
          (!mainlineOnly || merged) && alternativesPanel,
          offersMergeOptions && h('details', { className: cls('merge-options'), open: Boolean(review.optionsOpen),
            onToggle: (event: any) => {
              const open = event.currentTarget.open
              setIntegration(current => current && current.preview === preview && !current.result && Boolean(current.optionsOpen) !== open
                ? { ...current, optionsOpen: open } : current)
            } },
            h('summary', null, selectedOptions ? `合入后选项（已选 ${selectedOptions} 项）` : '合入后选项'),
            h('div', { className: cls('merge-options-body') }, ...options,
              review.deleteMergedWorktrees && h('p', { className: cls('muted') }, deleteMergedWorktreesHint), review.optionsOpen && alternativesPanel)),
          !mainlineOnly && !review.result && review.deleteMergedWorktrees && h('p', { className: cls('muted') }, deleteMergedWorktreesHint)),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') },
            !mainlineOnly && dialogButton(merged ? '完成' : '取消', close, closeDisabled),
            ...(!mainlineOnly && !review.empty ? options : []),
            showHeadCheck && dialogButton('核对当前目标提交', () => checkContinuationHead(review), working),
            !reviewIsNext && reviewAction,
            merged && targetSession && receipt && !receipt.warning && canDraftMergeRetest(receipt) && dialogButton('填入复测请求', () => {
              if (openMergeSession(targetSession, receipt.verification?.command, receipt)) close()
              else setIntegration({ ...review, error: '暂时无法打开目标会话。' })
            }, working),
            merged && targetSession && dialogButton('打开目标会话', () => {
              if (openMergeSession(targetSession)) close()
              else setIntegration({ ...review, error: '暂时无法打开目标会话。' })
            }, working),
            merged && !receipt?.targetSessionId && destination && openWorkspaceDirectory && dialogButton('打开目标目录', () => {
              void mutate(async () => {
                if (!await openWorkspaceDirectory(destination.cwd)) throw new Error('暂时无法打开目标目录。')
              }, failure => setIntegration({ ...review, error: errorText(failure) }))
            }, working),
            !retryIsNext && retryAction),
          mainlineOnly && dialogButton(merged ? '完成' : '取消', close, closeDisabled, Boolean(merged && !continuationIsNext), true),
          retryIsNext && retryAction,
          dirtyRoute && currentRun && canCommitWindow(dirtyRoute) &&
            dialogButton('选择文件并提交', () => setCommitWindow({runId: currentRun.id, route: dirtyRoute}), working, true),
          reviewIsNext && reviewAction,
          continueTarget && dialogButton(review.continuationHead ? '确认在此提交接续' : review.continuationError ? '重试接续对话' : '接续到目标目录',
            () => { void mutate(async () => { await continueIntegrationNow(review, review.continuationHead) }) }, working, !mainlineOnly || continuationIsNext),
          !merged && (!mainlineOnly || canConfirm) && dialogButton(applyingIntegration ? alreadyIncluded ? '正在核对主线提交…'
            : `正在合入到 ${destination?.branch ?? '目标分支'}…` : confirmation, () => applyIntegrationNow(),
            working || !canConfirm || Boolean(review.cleanupToRecheck), true))))
    }

    function keepMainline(): void {
      if (!mainline) return
      void mutate(async () => {
        const value = await call<{ run: ComparisonRun; sessionId: string }>('select', { runId, routeId: mainlineId })
        if (value.run.id !== runId || value.sessionId !== sourceSessionId) throw new Error('宿主确认的会话与主线不一致。')
        setRun(value.run)
        setApplication(null)
        setAdopting(null)
        setResultStatus('')
        setHistoryRevision((previous) => previous + 1)
        if (nativeMainlineRoute) setSelected([mainlineId])
        openMainline(true)
      })
    }

    const pendingEndWindows = currentRun?.routes.filter(route => currentRun.sourceAtSeq === undefined
      ? route.phase === 'pending'
      : !route.detachedAt && (route.phase === 'pending' || route.phase === 'needs-attachments' ||
        route.dispatches.some(canCancelComparisonDispatch))) ?? []
    const hasBroadcastDraft = broadcastHasDraft(broadcast)
    const supportsEndCleanup = Boolean(supportsWorkbenchCleanup && currentRun?.nativeWorkbench)
    // One stable entry and title. The cleanup scope is a choice inside the dialog,
    // so the label no longer flips before the user has seen what it will delete.
    const endComparisonLabel = '结束本次对比'
    const hasUnfinishedEndBranch = Boolean(currentRun?.dismissedAt && [...currentRun.routes, ...currentRun.retainedWorktrees ?? []].some(owner => {
      const release = owner.releasedWorktree
      return release?.dismissal?.runId === currentRun.id && (release.dismissal.worktreeId ?? release.dismissal.routeId) === owner.id &&
        release.branchDeletion && release.branchDeletion.status !== 'deleted' && !owner.purgedBranchRemoved
    }))
    const endedCleanupLabel = hasUnfinishedEndBranch ? '重新核对未完成项' : '清理剩余工作树'
    const canReviewEndedCleanup = supportsEndCleanup && currentRun?.dismissedAt && !workbenchReadOnly &&
      (hasUnfinishedEndBranch || currentRun.retainedWorktrees?.some(tree => !tree.purgedAt && tree.allocation?.linked?.ready) ||
        currentRun.routes.some(route => !route.cleanedAt && (!route.releasedWorktree || route.releasedWorktree.pending) &&
          route.allocatedWorktree?.linked?.ready))

    function requestEndComparison(): void {
      if (busy.current || !currentRun) return
      const menu = toolsMenu.current
      if (menu?.open) {
        menu.open = false
        menu.querySelector('summary')?.focus({ preventScroll: true })
      }
      const review: EndComparisonReview = { runId, selections: new Set(), ...(directWorktreeCleanupOnly && { branchSelections: new Set<string>() }) }
      if (!supportsEndCleanup && !pendingEndWindows.length && !broadcastHasDraft(broadcastDrafts.get(broadcastKey) ?? emptyBroadcast)) {
        dismiss(review)
        return
      }
      setEndReview(review)
      if (supportsEndCleanup) {
        void call<{items: ComparisonDismissCleanupItem[]}>('dismiss.preview', { runId },
          AbortSignal.timeout?.(PREVIEW_REQUEST_TIMEOUT_MS)).then(({ items }) => {
          setEndReview(previous => previous === review ? { ...review, items } : previous)
        }).catch(failure => {
          setEndReview(previous => previous === review ? { ...review, error: errorText(failure) } : previous)
        })
      }
    }

    async function runWindowCleanup(operation: string, payload: {runId: string; items: {routeId: string}[]} & Record<string, unknown>) {
      const operationId = clientRequestId()
      const controller = new AbortController()
      windowCleanupRead.current = controller
      const {signal} = controller
      const total = payload.items.length
      setWindowCleanup({total, results: [], complete: false})
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await new Promise<{results: ComparisonDismissCleanupResult[]; dismissedAt?: string}>((resolve, reject) => {
          let networkFailure: unknown
          const poll = async () => {
            try {
              const progress = await call<ComparisonWindowCleanupProgress | null>('cleanup.progress',
                {runId: payload.runId, operationId}, withRequestDeadline(signal, REFRESH_TIMEOUT_MS))
              if (signal.aborted) return
              if (progress && progress.total === total && Array.isArray(progress.results)) {
                setWindowCleanup(previous => sameSnapshotValue(previous, progress) ? previous : progress)
                if (networkFailure && progress.complete) { resolve({results: progress.results, dismissedAt: progress.dismissedAt}); return }
              } else if (networkFailure) { reject(networkFailure); return }
            } catch {
              if (networkFailure) { reject(networkFailure); return }
            }
            if (!signal.aborted) timer = G.setTimeout(poll, 600)
          }
          timer = G.setTimeout(poll, 600)
          signal.addEventListener('abort', () => reject(signal.reason), {once: true})
          // Keep the host's normal transport deadline. If it loses the response, follow
          // the original operation's receipts; never submit the destructive request again.
          void call<{results: ComparisonDismissCleanupResult[]; dismissedAt?: string}>(operation, {...payload, operationId}).then(resolve, failure => {
            if (failure instanceof ComparisonRequestError && failure.code === 'network') networkFailure = failure
            else reject(failure)
          })
        })
      } finally {
        if (timer !== undefined) G.clearTimeout(timer)
        controller.abort()
        if (windowCleanupRead.current === controller) {
          windowCleanupRead.current = null
          if (projectMounted.current) setWindowCleanup(null)
        }
      }
    }

    function renderWindowCleanupProgress(items?: ComparisonDismissCleanupItem[]): any {
      if (!windowCleanup) return null
      const current = items?.find(item => item.routeId === windowCleanup.currentRouteId && item.worktreeId === windowCleanup.currentWorktreeId)
      return h('div', null,
        h('p', {role: 'status'}, current ? `正在清理「${current.title}」…` : '正在清理…',
          ' ', `已处理 ${windowCleanup.results.length}/${windowCleanup.total}`),
        windowCleanup.results.length > 0 && cleanupResultList(items, windowCleanup.results))
    }

    function dismiss(review: EndComparisonReview): void {
      if (!currentRun || review.runId !== runId) return
      const items = approvedWindowCleanupItems(review)

      const navigation = runNavigation.current
      const visible = () => projectMounted.current && runNavigation.current === navigation
      void mutate(async () => {
        const ending = !currentRun.dismissedAt
        if (supportsEndCleanup && items.length) {
          const {results, dismissedAt} = await runWindowCleanup('dismiss.cleanup', {runId, items, ...(ending && {endComparison: true})})
          if (!visible()) return
          if (ending && !dismissedAt) throw new Error('宿主未确认结束本次对比。')
          if (!Array.isArray(results) || results.length !== items.length || !items.every(item => results.some(result =>
              result.routeId === item.routeId && result.worktreeId === item.worktreeId && typeof result.directoryRemoved === 'boolean'))) {
            throw new Error('宿主未返回完整的清理结果。')
          }
          if (ending) setRun(previous => previous?.id === runId ? {...previous, dismissedAt} : previous)
          setEndReview({ ...review, selections: new Set(), results })
          invalidateGitStatus()
          setGroupRevision(previous => previous + 1)
          setReload(previous => previous + 1)
        } else {
          if (ending) {
            setEndReview({...review, ending: true})
            const dismissed = await call<ComparisonRun>('dismiss', { runId })
            if (dismissed.id !== runId || !dismissed.dismissedAt) throw new Error('宿主未确认结束本次对比。')
            if (!visible()) return
            setRun(dismissed)
          }
          setEndReview(null)
        }
        if (ending) {
          setAdopting(null)
          setApplication(null)
          setTab('results')
          setHistoryRevision(previous => previous + 1)
        }
      }, failure => {
        if (!visible()) return
        if (supportsEndCleanup) {
          setEndReview({ runId, selections: new Set(), error: errorText(failure) })
          setReload(previous => previous + 1)
        } else {
          setEndReview(null)
          setError(errorText(failure))
        }
      })
    }

    function cleanupResultList(items: ComparisonDismissCleanupItem[] | undefined, results: ComparisonDismissCleanupResult[]): any {
      return h('ul', { className: cls('cleanup-list'), 'aria-label': '工作树清理结果' },
        ...results.map(item => h('li', { key: endCleanupItemKey(item) },
          h('strong', null, items?.find(preview => endCleanupItemKey(preview) === endCleanupItemKey(item))?.title ?? item.branch ?? item.path),
          h('code', { className: cls('dialog-path') }, item.path),
          h('p', null, item.directoryRemoved ? '工作树目录已删除。' : '未删除工作树目录。',
            item.branchDeleted === true ? `本地分支 ${item.branch ?? ''} 已删除。`
              : item.directoryRemoved && item.branch
                ? `本地分支 ${item.branch} 已保留。`
                : item.branchDeleted === false ? `本地分支 ${item.branch ?? ''} 未删除。` : ''),
          item.reason && h('p', { className: cls('muted') }, item.reason))))
    }

    function cleanupSelectionList(review: WindowCleanupReview, choose: (keys: string[], checked: boolean) => void, disabled: boolean,
      chooseBranches?: (keys: string[], checked: boolean) => void): any {
      const items = review.items
      if (!items?.length) return null
      const selectable = items.filter(canSelectEndCleanup)
      const selected = selectedWindowCleanupItems(review)
      const selectedBranches = approvedWindowCleanupItems(review).filter(item => item.branchFingerprint).length
      const selectAllLabel = chooseBranches ? '全选可删除的工作树目录' : '全选可清理项'
      return h('div', { className: cls('cleanup-selection') },
        selectable.length > 1 && h('label', { className: cls('cleanup-option') },
          h('input', { type: 'checkbox', disabled, checked: selected.length === selectable.length,
            'aria-label': selectAllLabel,
            onChange: (event: any) => choose(selectable.map(endCleanupItemKey), event.currentTarget.checked) }), selectAllLabel),
        h('ul', { className: cls('cleanup-list'), 'aria-label': '工作树清理清单' },
          ...items.map(item => {
            const key = endCleanupItemKey(item)
            const checked = review.selections.has(key)
            const removable = canSelectEndCleanup(item)
            const canDeleteBranch = canSelectWindowBranch(item)
            const branchChecked = canDeleteBranch && (chooseBranches
              ? Boolean(review.branchSelections?.has(key)) && (checked || item.directoryRemoved) : checked)
            const label = !chooseBranches && canDeleteBranch ? '删除工作树和本地分支' : '删除工作树目录'
            const unmerged = canDeleteBranch ? (item.unmergedCommits ?? 0) : 0
            const duplicateTitle = items.some(other => other !== item && other.title === item.title)
            const rowName = `${item.title}${duplicateTitle ? ` · ${item.path}` : ''}`
            const directory = item.path && h('code', { className: cls('dialog-path') }, item.path)
            return h('li', { key },
              h('div', { className: cls('options') }, h('strong', null, item.title),
                item.branch && h('code', null, item.branch)),
              removable ? h('label', { className: cls('cleanup-option') },
                h('input', { type: 'checkbox', disabled, checked, 'aria-label': `${label} · ${rowName}`,
                  onChange: (event: any) => choose([key], event.currentTarget.checked) }),
                label, !chooseBranches && unmerged > 0 && `（${unmerged} 个提交未合入）`)
                : h('p', { className: cls('muted') }, item.directoryRemoved ? '工作树目录已删除。'
                  : item.reason || '暂不能删除此工作树。'),
              chooseBranches && canDeleteBranch && (removable || item.directoryRemoved) && h('label', { className: cls('cleanup-option') },
                h('input', { type: 'checkbox', disabled: disabled || !(checked || item.directoryRemoved), checked: Boolean(branchChecked),
                  'aria-label': `删除本地分支 · ${rowName}`,
                  onChange: (event: any) => chooseBranches([key], event.currentTarget.checked) }),
                item.directoryRemoved ? '删除本地分支' : '同时删除本地分支', unmerged > 0 && `（${unmerged} 个提交未合入）`),
              chooseBranches && item.branchDeleted === true && h('p', { className: cls('muted') }, '本地分支已删除。'),
              directory && (checked || duplicateTitle || !item.branch ? directory
                : h('details', { className: cls('cleanup-detail') }, h('summary', null, '目录详情'), directory)),
              (removable || item.directoryRemoved) && item.branchDeleted !== true && !canDeleteBranch && (item.branch || item.branchReason) && h('p', { className: cls('muted') },
                item.branch && '本地分支会保留。', item.branchReason),
              branchChecked && unmerged > 0 && h('p', { className: mp('alert') }, '删除分支后，未合入的提交可能无法找回。'),
              branchChecked && chooseBranches && !item.worktreeId && h('p', { className: cls('muted') }, '历史对话可查看，继续工作需新建会话。'))
          })),
        (selectable.length > 0 || (chooseBranches && items.some(item => item.directoryRemoved && canSelectWindowBranch(item)))) &&
        h('p', { role: 'status' }, selected.length > 0 || selectedBranches > 0
          ? `将删除 ${selected.length} 棵工作树、${selectedBranches} 个本地分支。` : '未选择要删除的工作树或分支。'),
        selected.length > 0 && h('p', { className: mp('alert') }, '请确认编辑器里的修改已保存，并提交需要保留的改动。'))
    }

    function endComparisonDialog(): any {
      const review = endReview
      if (!review || review.runId !== runId || !currentRun || workbenchReadOnly) return null
      const ended = Boolean(currentRun.dismissedAt)
      const title = review.results ? '清理结果' : windowCleanup ? '清理工作树' : ended ? endedCleanupLabel : endComparisonLabel
      const unfinishedBranch = review.results?.some(item => item.directoryRemoved && item.branchDeleted === false &&
        review.branchSelections?.has(endCleanupItemKey(item)))
      const pendingEffects = [
        pendingEndWindows.length > 0 && `将尝试取消${pendingEndWindows.map(route => `「${route.title}」`).join('、')}中尚未开始的请求。`,
        (pendingEndWindows.length > 0 || currentRun.routes.some(route => route.phase === 'running')) && '已在运行的回复会继续。',
        hasBroadcastDraft && '未发送的广播草稿将被清除。',
      ].filter(Boolean).join('')
      const close = () => { if (!busy.current) setEndReview(null) }
      const choose = (keys: string[], checked: boolean, operation?: 'branch'): void => {
        setEndReview(previous => {
          if (!previous || previous.runId !== review.runId || previous.items !== review.items) return previous
          return { ...previous, ...chooseWindowCleanupItems(previous, keys, checked, operation) }
        })
      }

      return h(SelectionDialog, { title, onClose: close, wide: Boolean(review.items?.length || review.results?.length) },
        h('div', { className: cls('dialog-frame') },
          h('header', { className: cls('dialog-header') }, h('h2', null, review.results || windowCleanup || review.ending ? title : `${title}？`)),
          h('div', { className: cls('dialog-body') },
            !ended && h('p', null,
              standalone ? '结束后，此工作台无法再合入提交。' : '结束后，此工作台无法再把结果带回原对话或合入提交。',
              supportsEndCleanup ? '已有对话和结果记录会保留。' : '已有对话、结果和工作树会保留。'),
            !ended && pendingEffects && h('p', null, pendingEffects),
            supportsEndCleanup && !review.items && !review.error && h('p', { role: 'status' }, '正在核对工作树…'),
            ended && review.items?.length === 0 && h('p', { role: 'status' }, '没有待清理的工作树。'),
            review.error && h('p', { role: 'alert', className: mp('alert') }, review.error),
            review.ending ? h('p', {role: 'status'}, '正在结束对比…') : renderWindowCleanupProgress(review.items) ??
            (review.results ? h('div', null,
              h('p', { role: 'status' }, `已处理 ${review.results.length}/${review.results.length}`),
              cleanupResultList(review.items, review.results)) : cleanupSelectionList(review, choose, working,
              review.branchSelections && ((keys, checked) => choose(keys, checked, 'branch'))))),
          h('footer', { className: cls('dialog-footer') },
            review.results ? dialogButton('完成', close, working, true) : dialogButton('取消', close, working),
            (review.error || unfinishedBranch || review.results?.some(item => !item.directoryRemoved)) && supportsEndCleanup &&
              dialogButton(unfinishedBranch ? '重新核对未完成项' : '重新核对', requestEndComparison, working),
            !review.results && (hasWindowCleanupSelection(review)
              ? dangerButton(review.ending ? '正在结束对比…' : windowCleanup ? '正在清理…' : ended ? '确认清理' : '结束并清理', () => dismiss(review), working)
              : !ended && dialogButton(review.ending ? '正在结束对比…' : '确认结束', () => dismiss(review), working, true)))))
    }

    function requestForget(entry: ComparisonSummary): void {
      if (working || !canForgetEntry(entry)) return
      setForgetTarget({ id: entry.id, label: entry.question || '空白工作台', broadcastKey: keyForBroadcast(entry) })
    }

    function requestForgetGroup(group: WorkbenchGroup): void {
      if (working || !canForgetWorkbench(group)) return
      setForgetTarget({ id: group.id, label: group.title, broadcastKey: keyForBroadcast(group) })
    }

    function performForget(target: { id: string; label: string; broadcastKey: string }): void {
      void mutate(async () => {
        const result = await call<{ forgotten: boolean }>('forget', { runId: target.id })
        if (!result.forgotten) throw new Error('宿主未确认删除工作台。')
        clearWorkbenchLocalState(target.id)
        clearRoundDrafts?.(target.id)
        updateBroadcast(target.broadcastKey, () => emptyBroadcast)
        setForgetTarget(null)
        updateGroupLists(groups => groups.filter(group => group.id !== target.id))
        setHistory(previous => previous.filter(entry => entry.id !== target.id))
        refreshGroupLists()
        if (target.id === runId) switchRun('')
      }, failure => setForgetTarget({ ...target, error: errorText(failure) }))
    }

    function forgetDialog(): any {
      const target = forgetTarget
      if (!target) return null
      const close = () => { if (!busy.current) setForgetTarget(null) }
      return h(SelectionDialog, { title: '删除这次对比记录', onClose: close }, h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, '删除这次对比记录')),
        h('div', { className: cls('dialog-body') },
          h('p', null, `将从历史中永久删除「${target.label}」这条对比记录。`),
          h('p', { className: cls('muted') }, '会话、工作树和已合入的改动都会保留。删除后无法恢复这次对比记录。'),
          target.error && h('p', { role: 'alert', className: mp('alert') }, target.error)),
        h('footer', { className: cls('dialog-footer') },
          h('div', { className: cls('dialog-secondary') }, dialogButton('取消', close, working)),
          dangerButton('永久删除', () => performForget(target), working))))
    }

    function retryRoute(route: ComparisonRoute, actionButton = button): any {
      const fromBaseline = route.dispatches.length > 1 && (route.phase === 'failed' || route.phase === 'interrupted')
      return actionButton(fromBaseline ? '从起点重做' : '重试此窗口', () => {
        void mutate(async () => setRun(await call('retry', { runId, routeId: route.id, ...(fromBaseline ? { fromBaseline } : {}) })))
      }, {
        disabled: working,
        'aria-label': (fromBaseline ? '从起点重做 ' : '重试 ') + route.title,
        title: fromBaseline ? '用初始问题创建新尝试' : undefined,
      })
    }

    function previewApplication(target: ResultTarget, preserveTrigger = false): void {
      const destination = applicationDestination
      if (busy.current || !destination || currentRun?.id !== target.runId || currentRun.dismissedAt) return
      if (!preserveTrigger) applicationTrigger.current = G.document?.activeElement
      const controller = new AbortController()
      applicationPreviewRead.current = controller
      const review: ApplicationReview = { target, targetSessionId: destination.sessionId, loading: true }
      const show = (update: Pick<ApplicationReview, 'preview' | 'error'>) => {
        if (!controller.signal.aborted) setApplication(current => current === review ? { ...review, loading: false, ...update } : current)
      }
      void mutate(async () => {
        setApplication(review)
        setResultStatus('')
        const preview = await call<ApplicationPreview>('application.preview', { ...target, toMainline: true },
          withRequestDeadline(controller.signal, PREVIEW_REQUEST_TIMEOUT_MS))
        if (preview.targetSessionId && preview.targetSessionId !== destination.sessionId) {
          throw new Error('目标会话已变化，请重新预览。')
        }
        show({ preview })
      }, failure => show({ error: errorText(failure) }), controller.signal).finally(() => {
        if (applicationPreviewRead.current === controller) applicationPreviewRead.current = null
      })
    }

    function applyApplication(review: ApplicationReview): void {
      const { target, preview } = review
      const destination = applicationDestination
      if (review !== application || !preview?.canApply || !preview.fingerprint || currentRun?.id !== target.runId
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
        setHistoryRevision((previous) => previous + 1)
        setResultStatus(value.warning ?? `改动已带回${applicationLabel}。请在这里重新测试。`)
        openApplicationDestination(destination)
        if (value.run?.selection?.routeId === (destination.route?.id ?? mainlineId)) {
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
        const draftLabel = destination === mainlineLabel() ? `${destination}草稿` : `「${destination}」的草稿`
        if (draft.conflict) {
          if (appended) setConflictHandoff(current => current?.sessionId === sessionId ? { ...current, prompt: undefined } : current)
          setResultStatus(appended ? '冲突任务已填入。请在窗口选好模型并确认可写权限，再发送。' +
            (nativePaneMenu ? '处理完成后，右键窗口顶部选择「重新预检合并」。' : '处理完成后，从窗口操作中选择「重新预检合并」。')
            : '未能填入草稿，可展开「冲突任务」复制到当前窗口。')
          return
        }
        setResultStatus(draft.verification
          ? appended ? `已在${draftLabel}填入验收请求。` : `暂时无法填入草稿，请在${destination}输入验收请求。`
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
      const result = adoptedWindow && frozenVersions(adoptedWindow).find(version => version.result.id === applied.resultId)?.result
      const fileCount = result?.files?.length
      const status = verification?.status === 'passed' ? '验证通过'
        : verification?.status === 'failed' ? '验证失败' : '待复测'
      return h('div', { className: cls('mainline-notice'), role: 'status' },
        h('strong', null, `已带回${applicationLabel}${fileCount ? ` ${fileCount} 个文件` : ''} · `, status),
        adoptedWindow && h('span', null, '采纳 ', adoptedWindow.title),
        verification?.note && h('span', null, verification.note),
        sessionId && destination && verification?.command && verification.status !== 'passed' && appendNativeDraft &&
        button('填入验收请求', () => {
          const reply = result?.replies.join('\n\n').trim()
          const context = [
            adoptedWindow && (standalone ? `已将「${adoptedWindow.title}」的结果带回${applicationLabel}。`
              : `当前主线已采纳「${adoptedWindow.title}」的结果。`),
            result?.files?.length && `已带回的文件：${result.files.slice(0, 8).join('、')}${result.files.length > 8 ? '等' : ''}。`,
            reply && `以下为已采纳窗口的原始回复摘录，供核对本次改动：\n${reply.slice(0, 1600)}${reply.length > 1600 ? '…' : ''}`,
          ].filter(Boolean).join('\n\n')
          applicationDraft.current = {runId, sessionId, verification: true,
            text: `${context ? context + '\n\n' : ''}请在当前工作目录用原生终端工具原样运行下一行的验收命令。命令只包含这一行，直接报告该次执行的退出结果，并保持文件不变。\n${verification.command}`}
          setResultStatus('')
          openApplicationDestination(destination)
        }, { disabled: working }))
    }

    async function readCleanup(routeIds?: string[], error?: string, signal?: AbortSignal): Promise<void> {
      const preview = await call<ComparisonCleanupPreview>('cleanup.delete.preview', { runId, ...(routeIds ? { routeIds } : {}) },
        signal && withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS))
      if (signal?.aborted) return
      setCleanup({ ...preview, items: preview.items.filter(item => !item.purgedAt), routeIds, selectedIds: [], error })
    }

    async function readProjectCleanup(cwd: string, target?: WorktreeDeleteRequest, error?: string, signal?: AbortSignal): Promise<void> {
      const {items} = await call<ProjectCleanupPreview>('cleanup.project.delete.preview', { cwd, ...(target ? { id: target.id } : {}) },
        signal && withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS))
      if (signal?.aborted) return
      if (!error && target && !target.pauseList()) return
      const match = target && items.find(item => item.id === target.id && item.path === target.path &&
        (item.state === 'detached' || item.state === 'retained' || item.state === 'git'))
      const checked = target ? match ? [match] : [] : items
      setCleanup({ fingerprint: '', items: checked, projectCwd: cwd, projectTarget: target,
        selectedIds: match?.canRemove && match.fingerprint ? [match.id] : [],
        error: error ?? (target && !match ? '这棵工作树的状态已变化，请重新打开列表。' : undefined) })
    }

    function cancelCleanupPreviewRead(): void {
      const pending = cleanupPreviewRead.current
      cleanupPreviewRead.current = null
      pending?.abort()
    }

    async function openCleanupPreview(projectCwd?: string, routeIds?: string[]): Promise<void> {
      if (busy.current) return
      const controller = new AbortController()
      cleanupPreviewRead.current = controller
      const initial: CleanupReviewState = { fingerprint: '', items: [], selectedIds: [], projectCwd, routeIds }
      await mutate(async () => {
        setPurging(null)
        setResultStatus('')
        setCleanup({ ...initial, loading: true })
        if (projectCwd) await readProjectCleanup(projectCwd, undefined, undefined, controller.signal)
        else await readCleanup(routeIds, undefined, controller.signal)
      }, failure => setCleanup({ ...initial, error: errorText(failure) }), controller.signal)
      if (cleanupPreviewRead.current === controller) cleanupPreviewRead.current = null
    }

    function previewProjectCleanup(cwd: string, target?: WorktreeDeleteRequest): Promise<void> {
      if (!target) return openCleanupPreview(cwd)
      const controller = new AbortController()
      cleanupPreviewRead.current = controller
      return mutate(async () => {
        setPurging(null)
        setResultStatus('')
        await readProjectCleanup(cwd, target, undefined, controller.signal)
      }, failure => { throw failure }, controller.signal).finally(() => {
        if (cleanupPreviewRead.current === controller) cleanupPreviewRead.current = null
      })
    }

    async function previewWorktreeDeletion(target: WorktreeDeleteRequest): Promise<void> {
      if (currentRun?.sourceCwd) await previewProjectCleanup(currentRun.sourceCwd, target)
    }

    React.useEffect(() => {
      if (intent.entry === 'standalone' && intent.cleanupOnly && intent.cwd) previewProjectCleanup(intent.cwd)
    }, [intent.key])

    async function deleteRunWorktrees(preview: ComparisonCleanupPreview, selectedIds: string[], routeIds?: string[]): Promise<void> {
      const selected = preview.items.filter(item => selectedIds.includes(cleanupItemId(item)) && item.canRemove && item.fingerprint)
      const items = selected.map(({ routeId, worktreeId, fingerprint }) => ({ routeId, ...(worktreeId ? { worktreeId } : {}), fingerprint }))
      if (!selectedIds.length || items.length !== selectedIds.length) throw new Error('删除范围已变化，请重新核对。')
      setRun(await call<ComparisonRun>('cleanup.delete', { runId, ...(routeIds ? { routeIds } : {}), items }))
      setGroupRevision(previous => previous + 1)
      setResultNotice({ text: worktreeDeletionNotice(selected), temporary: true })
    }

    function integrationCandidates(snapshot = currentRun, readGit = gitFor, includeIdle = false): ComparisonRoute[] {
      const target = snapshot?.mergeTarget
      if (!snapshot || !target?.branch || snapshot.archivedAt || snapshot.dismissedAt || snapshot.chatOnly) return []
      return snapshot.routes.filter(route => {
        const git = readGit(route.sessionId)
        const selected = route.id === snapshot.selection?.routeId
        return route.id !== mainlineId && !route.cleanedAt && !route.releasedWorktree && !route.detachedAt &&
          !route.pendingWorkspace && !route.implementationPreparation && route.cwd && (route.branch || selected) &&
          (route.repoRoot ?? route.cwd) !== target.cwd &&
          ['idle', 'completed', 'failed', 'interrupted', 'cancelled'].includes(route.phase) &&
          (includeIdle || !adoption?.continueInIntegrationTarget || canContinueAdoptedIntegration(route, snapshot) || route.phase !== 'idle' ||
            route.result || git?.includedInTarget === false || (selected && Boolean(git?.changed)))
      })
    }

    function canContinueAdoptedIntegration(route: ComparisonRoute, snapshot = currentRun): boolean {
      const result = route.result ?? route.restoredResult
      return Boolean(adoption?.continueInIntegrationTarget && standalone && snapshot?.nativeWorkbench && !snapshot.chatOnly &&
        snapshot.selection?.routeId === route.id && snapshot.selection.sessionId === route.sessionId &&
        (!result || result.id === snapshot.selection.resultId))
    }

    function integrationContinuationResult({ ids, merge }: IntegrationRequest, snapshot = currentRun,
      candidates = singleMergeRoutes): string | undefined {
      if (!standalone || !snapshot?.nativeWorkbench || snapshot.chatOnly || merge?.decisionId || ids.length !== 1) return
      const route = candidates.find(item => item.id === ids[0])
      return route?.result?.status === 'completed' ? route.result.id : undefined
    }

    function pendingIntegrationRoutes(snapshot: ComparisonRun | null, candidates: ComparisonRoute[], readGit = gitFor): ComparisonRoute[] {
      const latest = snapshot?.integrations?.at(-1)
      const target = snapshot?.mergeTarget
      const landed = latest && !latest.targetChanged && latest.target.cwd === target?.cwd &&
        latest.target.branch === target?.branch ? latest.sources : []
      return candidates.filter(route => {
        const git = readGit(route.sessionId)
        const commit = git?.commit
        return !(git?.includedInTarget ?? Boolean(commit && landed.some(source =>
          source.routeId === route.id && source.commit === commit)))
      })
    }

    function uniqueIntegrationIds(candidates: ComparisonRoute[]): string[] {
      return candidates.filter((route, index) => candidates.findIndex(
        other => (other.repoRoot ?? other.cwd) === (route.repoRoot ?? route.cwd)) === index).map(route => route.id)
    }

    function sameIntegrationCheckout(route: ScopedComparisonGitStatus['source'], other?: ScopedComparisonGitStatus['source']): boolean {
      return Boolean(other && route.id === other.id && route.sessionId === other.sessionId && route.attempt === other.attempt &&
        route.cwd === other.cwd && route.repoRoot === other.repoRoot)
    }

    function sameIntegrationTarget(target: ComparisonRun['mergeTarget'], other: ComparisonRun['mergeTarget']): boolean {
      return target?.cwd === other?.cwd && target?.branch === other?.branch && target?.repositoryIdentity === other?.repositoryIdentity
    }

    async function loadIntegration({ ids, only, merge, continuationResultId, continueInTarget, deleteMergedWorktrees,
      alternatives: previousAlternatives, preview: previousPreview, optionsOpen, cleanupToRecheck, opening }: IntegrationReview, snapshot: ComparisonRun,
      signal: AbortSignal, isCurrent: () => boolean): Promise<void> {
      const checkAlternatives = supportsWorkbenchCleanup && only && snapshot.selection?.routeId === only && snapshot.nativeWorkbench &&
        snapshot.routes.some(route => route.id !== only && route.id !== mainlineId && !route.purgedAt && route.cwd)
      const alternatives: WindowCleanupReview | undefined = checkAlternatives ? { selections: new Set(),
        ...(directWorktreeCleanupOnly && { branchSelections: new Set<string>() }) } : undefined
      const review = { ids, only, merge, continuationResultId, continueInTarget, deleteMergedWorktrees, alternatives, optionsOpen,
        cleanupToRecheck: alternatives && (cleanupToRecheck ?? (hasWindowCleanupSelection(previousAlternatives) ? previousAlternatives : undefined)) }
      // Keep the expanded options mounted while refreshing a ready mainline preview.
      const showingOptions = adoption?.continueInIntegrationTarget && only && previousPreview?.canApply
      setIntegration(showingOptions ? { ...review, preview: previousPreview, alternatives: previousAlternatives ?? alternatives }
        : { ...review, opening })
      if (!ids.length) return
      const preview = await call<IntegrationPreview>('git.integration.preview', { runId: snapshot.id, routeIds: ids, ...(merge ? { merge } : {}),
        ...(continuationResultId ? { continuationResultId } : {}), ...(continueInTarget ? { continueInTarget } : {}) },
        withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS))
      if (!isCurrent()) return
      if (alternatives && !preview.target.head) alternatives.error = '请先核对目标分支，再查看其他窗口的清理清单。'
      setIntegration({ ...review, preview })
    }

    function cancelIntegrationRead(): void {
      const controller = integrationRead.current
      if (!controller) return
      integrationRead.current = null
      controller.abort()
      setIntegrationReading(false)
    }

    function readIntegrationTask(operation: (signal: AbortSignal, isCurrent: () => boolean) => Promise<void>,
      onError: (failure: unknown) => void): void {
      if (busy.current) return
      const controller = new AbortController()
      integrationRead.current = controller
      setIntegrationReading(true)
      void mutate(async () => {
        const version = requestVersion.current
        const isCurrent = () => !controller.signal.aborted && projectMounted.current && version === requestVersion.current
        try { await operation(controller.signal, isCurrent) }
        catch (failure) { if (isCurrent()) onError(failure) }
        finally {
          if (integrationRead.current === controller) {
            integrationRead.current = null
            setIntegrationReading(false)
          }
        }
      }, undefined, controller.signal)
    }

    function readIntegration(request: IntegrationReview): void {
      if (busy.current || !currentRun) return
      const opening = request.opening
      let review: IntegrationReview = { ...request, error: undefined, empty: undefined,
        ...(opening && { continueInTarget: undefined, continuationResultId: undefined }) }
      if (opening) setIntegration(review)
      readIntegrationTask(async (signal, isCurrent) => {
        let snapshot = currentRun
        if (opening) {
          const route = opening.route
          const readScopedGit = (id: string) => call<ScopedComparisonGitStatus>('git.status', { runId, routeId: id },
            withRequestDeadline(signal, REFRESH_TIMEOUT_MS))
          const [updated, initialScope] = await Promise.all([
            call<ComparisonRun>('get', { runId, ...(adoption?.continueInIntegrationTarget && { view: 'workbench' }) },
              withRequestDeadline(signal, REFRESH_TIMEOUT_MS)),
            route ? readScopedGit(route.id) : undefined,
          ])
          if (!isCurrent()) return
          if (updated.id !== runId || (standalone ? updated.entry !== 'standalone' : updated.sourceSessionId !== sourceSessionId)) {
            throw new Error('宿主返回了不同的对比记录。')
          }
          const selected = route && updated.routes.find(candidate => candidate.id === route.id)
          if (route && (!selected || !sameIntegrationCheckout(route, selected) ||
              (selected.result ?? selected.restoredResult)?.id !== (route.result ?? route.restoredResult)?.id)) {
            setRun(updated)
            throw new Error('所选窗口已变化，请重新核对。')
          }
          let scope = initialScope
          if (selected) {
            const sourceMatches = (status?: ScopedComparisonGitStatus) => Boolean(status &&
              sameIntegrationCheckout(selected, status.source) && status.source.branch === selected.branch)
            // Refresh may reconcile a branch or target after the parallel Git read starts.
            if (!sourceMatches(scope) || !sameIntegrationTarget(scope?.target, updated.mergeTarget)) {
              scope = await readScopedGit(selected.id)
            }
            if (!isCurrent()) return
            if (!sourceMatches(scope)) throw new Error('所选窗口已变化，请重新核对。')
            if (!sameIntegrationTarget(scope?.target, updated.mergeTarget)) throw new Error('合入目标已变化，请重新核对。')
          }
          const sessions = scope ? scope.sessions : await call<Record<string, ComparisonGitStatus>>('git.status', { runId, activeOnly: true },
            withRequestDeadline(signal, REFRESH_TIMEOUT_MS))
          if (!isCurrent()) return
          setRun(updated)
          if (scope && sameIntegrationTarget(currentRun.mergeTarget, updated.mergeTarget)) {
            const checked = new Set(scope.sessionIds)
            const unchanged = updated.routes.filter(candidate => {
              if (checked.has(candidate.sessionId) || candidate.cleanedAt || candidate.releasedWorktree) return false
              const previous = currentRun.routes.find(item => item.id === candidate.id)
              return sameIntegrationCheckout(candidate, previous) && candidate.branch === previous?.branch
            })
            setGitStatus(previous => {
              const retained: Record<string, ComparisonGitStatus> = {}
              if (previous?.runId === runId) {
                for (const {sessionId} of unchanged) {
                  if (previous.sessions[sessionId]) retained[sessionId] = previous.sessions[sessionId]
                }
              }
              return { runId, sessions: { ...retained, ...sessions } }
            })
          } else setGitStatus({ runId, sessions })
          snapshot = updated
          const readGit = (id?: string) => {
            const status = id ? sessions[id] : undefined
            return status?.unavailable ? undefined : status
          }
          const candidates = integrationCandidates(snapshot, readGit)
          if (route) {
            const source = candidates.find(candidate => candidate.id === route.id)
            if (!source) throw new Error('所选窗口已变化，请重新核对。')
            if (opening.mainlineOnly && canContinueAdoptedIntegration(source, snapshot)) {
              review = { ...review, continueInTarget: true, continuationResultId: integrationContinuationResult(review, snapshot, candidates) }
            }
          } else {
            const ids = uniqueIntegrationIds(pendingIntegrationRoutes(snapshot, candidates, readGit))
            if (!ids.length) {
              setIntegration({...review, empty: true})
              return
            }
            // The candidate list is ready. A preview failure should still let the user adjust it.
            review = { ...review, ids, opening: undefined }
          }
        }
        await loadIntegration(review, snapshot, signal, isCurrent)
      }, failure => setIntegration({ ...review, preview: undefined, error: errorText(failure) }))
    }

    function openIntegration(route?: ComparisonRoute, mainlineOnly = false): void {
      if (busy.current) return
      integrationTrigger.current = G.document?.activeElement
      readIntegration({ ids: route ? [route.id] : [], only: !adoption?.continueInIntegrationTarget || mainlineOnly ? route?.id : undefined,
        opening: { route, mainlineOnly } })
    }

    function windowMenuButton(label: string, action: () => void, props: Record<string, unknown> = {}): any {
      return button(label, () => {
        const menu = windowMenu.current
        if (menu?.open) {
          menu.open = false
          menu.querySelector('summary')?.focus({ preventScroll: true })
        }
        action()
      }, { disabled: working, className: mp('button') + ' ' + mp('popover-action'), ...props })
    }

    function singleMergeButton(route: ComparisonRoute, actionButton = button): any {
      const hint = '预览此窗口的已提交改动'
      return singleMergeRoutes.includes(route) && actionButton(mergeThisWindow(), () => openIntegration(route), {
        disabled: working, 'aria-label': mergeThisWindow() + ' · ' + route.title,
        title: hint, 'aria-description': hint,
      })
    }

    function toggleIntegrationRoute(id: string): void {
      if (!integration || integration.only) return
      const { ids } = integration
      readIntegration({ ...integration, continuationResultId: undefined,
        ids: ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id] })
    }

    function applyIntegrationNow(): void {
      const current = integration
      if (!current || current.cleanupToRecheck || busy.current) return
      void mutate(() => applyIntegrationReview(current), failure => setIntegration({ ...current, error: errorText(failure) }))
    }

    async function applyIntegrationReview(current: IntegrationReview, confirmedRun = currentRun ?? undefined): Promise<void> {
      const fingerprint = current.preview?.fingerprint
      if (!current.preview?.canApply || !fingerprint) return
      const continueRequested = Boolean(current.continueInTarget || current.continuationResultId)
      const match = (run?: ComparisonRun) => run?.integrations?.find(record => record.fingerprint === fingerprint)
      let result: IntegrationApplyResult
      let refreshed: ComparisonRun | undefined
      setApplyingIntegration(true)
      try {
        result = await call<IntegrationApplyResult>('git.integration.apply',
          { runId, routeIds: current.ids, fingerprint, ...(current.merge ? { merge: current.merge } : {}),
            ...(current.continueInTarget ? { continueInTarget: true } : {}),
            ...(!current.continueInTarget && current.adoptionDecisionId && { adoptionDecisionId: current.adoptionDecisionId }),
            ...(current.continuationResultId ? { continuationResultId: current.continuationResultId } : {}) })
      } catch (failure) {
        refreshed = await readWorkbenchAfterGit()
        const receipt = match(refreshed)
        if (!receipt) throw failure
        result = { applied: true, target: receipt.target, receipt, warning: receipt.warning,
          steps: receipt.sources.map(source => ({ ref: source.routeId, status: source.included ? 'included' : 'merged' })) }
      } finally {
        setApplyingIntegration(false)
      }
      if (!result.applied) {
        if (current.adoptionDecisionId) throw new Error(result.error || '合入未完成，请重新检查 Git 状态。')
        setIntegration({ ...current, result })
        return
      }
      if (conflictHandoff?.runId === runId && conflictHandoff.ids.every(id => current.ids.includes(id)) &&
          conflictHandoff.merge?.targetBranch === current.merge?.targetBranch &&
          conflictHandoff.merge?.targetCwd === current.merge?.targetCwd &&
          conflictHandoff.merge?.decisionId === current.merge?.decisionId) {
        setConflictHandoff(null)
        try { browserStorage()?.setItem('dsh-multipane:merge-conflict:' + runId, '') } catch {}
      }
      invalidateGitStatus()
      const merged = result.steps.filter(step => step.status === 'merged').length
      const summary = current.continueInTarget && result.steps.every(step => step.status === 'included')
        ? '已确认所选窗口的提交在主线分支中。'
        : `已合入 ${merged} 个窗口分支到 ${result.target?.branch ?? '目标分支'}。`
      setResultStatus([summary, result.warning].filter(Boolean).join(' '))
      setHistoryRevision(previous => previous + 1)
      if (!result.receipt) {
        refreshed ??= await readWorkbenchAfterGit()
        result = { ...result, receipt: match(refreshed) }
      }
      if (current.adoptionDecisionId && result.receipt) {
        const plan = currentAdoptionCleanup()
        if (plan && plan.decisionId === current.adoptionDecisionId && plan.mergeFingerprint === fingerprint) {
          rememberAdoptionCleanup({ ...plan, integrationId: result.receipt.id })
        }
      }
      let completed: IntegrationReview = { ...current, result }
      if (current.adoptionDecisionId) setPaneAdoption(null)
      setIntegration(completed)
      if (!current.continueInTarget && hasWindowCleanupSelection(current.alternatives)) {
        completed = await cleanupIntegrationAlternatives(completed)
        setIntegration(completed)
        refreshed = undefined
      }
      if (!continueRequested && current.deleteMergedWorktrees) {
        await cleanupMergedWorktrees(completed)
        return
      }
      const updated = refreshed ?? await readWorkbenchAfterGit()
      if (updated) setRun(updated)
      if (continueRequested) {
        if (result.receipt && current.deleteMergedWorktrees) continuationCleanup.current.add(result.receipt.id)
        const liveRun = updated ?? confirmedRun
        if (result.receipt && canRecoverMergeContinuationForRun(result.receipt, liveRun)) await continueIntegrationNow(completed, undefined, liveRun)
        else setIntegration({ ...completed, continuationError: 'Git 已合入，暂时无法确认对话接续。请核对合入回执。' })
      }
    }

    async function cleanupIntegrationAlternatives(review: IntegrationReview): Promise<IntegrationReview> {
      const { alternatives, only, preview, result } = review
      if (!alternatives) return review
      const items = approvedWindowCleanupItems(alternatives)
      if (!items.length) return review
      const receipt = result?.applied ? result.receipt : undefined
      try {
        if (!receipt?.id || !preview || receipt.sources.length !== 1 || receipt.sources[0].routeId !== only ||
            receipt.before !== preview.target.head || receipt.target.cwd !== preview.target.cwd || receipt.target.branch !== preview.target.branch) {
          throw new Error('无法核对本次合入主线的回执。')
        }
        if (review.adoptionDecisionId) {
          const cleaned = await cleanAdoptedAlternatives(only, review.adoptionDecisionId, alternatives,
            review.continueInTarget ? undefined : receipt.id)
          return { ...review, alternatives: cleaned }
        }
        const { results } = await runWindowCleanup('git.integration.alternatives.cleanup',
          { runId, integrationId: receipt.id, items })
        if (!Array.isArray(results) || results.length !== items.length ||
            !items.every(item => results.some(outcome => outcome.routeId === item.routeId && typeof outcome.directoryRemoved === 'boolean'))) {
          throw new Error('宿主未返回完整的清理结果。')
        }
        invalidateGitStatus()
        setGroupRevision(previous => previous + 1)
        return { ...review, alternatives: { ...alternatives, results, error: undefined } }
      } catch (failure) {
        const outcome = receipt?.continueInTarget ? '已回到主线。' : '已合入主线。'
        return { ...review, alternatives: { ...alternatives, error: `${outcome}其他窗口的清理结果待核对。${errorText(failure)}` } }
      }
    }

    async function cleanupMergedWorktrees(review: IntegrationReview): Promise<void> {
      const receipt = review.result?.receipt
      try {
        if (!receipt) throw new Error('未取得合入回执。')
        const cleanup = await call<MergedWorktreeCleanup>('git.integration.cleanup', { runId, integrationId: receipt.id })
        continuationCleanup.current.delete(receipt.id)
        setIntegration({ ...review, cleanup })
      } catch (failure) {
        setIntegration({ ...review, error: `Git 已合入，工作树清理结果待核对。${errorText(failure)}` })
      }
      await refreshWorkbenchAfterGit()
    }

    async function continueIntegrationNow(review: IntegrationReview, confirmedHead?: string, confirmedRun = currentRun ?? undefined): Promise<boolean> {
      const receipt = review.result?.receipt ?? review.legacyReceipt
      if (!receipt || !canRecoverMergeContinuationForRun(receipt, confirmedRun)) return false
      try {
        const continued = await continueToMergeTarget(receipt, confirmedHead)
        if (review.result && 'sources' in receipt && (review.deleteMergedWorktrees || hasWindowCleanupSelection(review.alternatives))) {
          const updatedReceipt = continued.run.integrations?.find(record => record.id === receipt.id) ?? receipt
          let completed: IntegrationReview = { ...review, result: { ...review.result, receipt: updatedReceipt },
            continuationCompleted: true, continuationError: undefined, continuationHead: undefined }
          setIntegration(completed)
          if (review.continueInTarget && hasWindowCleanupSelection(review.alternatives)) {
            completed = await cleanupIntegrationAlternatives(completed)
            setIntegration(completed)
            if (!review.deleteMergedWorktrees) await refreshWorkbenchAfterGit()
          }
          if (review.deleteMergedWorktrees) await cleanupMergedWorktrees(completed)
        } else setIntegration(null)
        return true
      } catch (failure) {
        const outcome = 'sources' in receipt && receipt.continueInTarget && receipt.sources.every(source => source.included)
          ? '已确认提交在主线。' : 'Git 已合入，'
        setIntegration({ ...review, continuationHead: undefined,
          continuationError: `${outcome}对话接续未完成。${review.deleteMergedWorktrees ? '接续成功后再清理工作树。' : ''}${errorText(failure)}` })
        return false
      }
    }

    function previewCleanup(): void {
      void openCleanupPreview()
    }

    function projectBranchDeletionFingerprint(preview: CleanupReviewState, item?: ComparisonCleanupItem): string | undefined {
      if (!preview.projectTarget || !item || !isProjectCleanupEntry(item) ||
          item.state !== 'git' || item.id !== preview.projectTarget.id || item.path !== preview.projectTarget.path ||
          !item.canRemove || !item.fingerprint || !item.canDeleteBranch) return undefined
      return item.branchFingerprint
    }

    function deleteSelectedWorktrees(preview: CleanupReviewState): void {
      if (preview !== cleanup || !preview.selectedIds.length) return
      const { selectedIds, routeIds } = preview
      if (preview.projectCwd) {
        const items = preview.items.filter(isProjectCleanupEntry).filter(item => selectedIds.includes(item.id) && item.canRemove && item.fingerprint)
          .map(item => {
            const branchFingerprint = preview.deleteLocalBranch ? projectBranchDeletionFingerprint(preview, item) : undefined
            return {id: item.id, fingerprint: item.fingerprint, ...(branchFingerprint ? {deleteBranch: true, branchFingerprint} : {})}
          })
        if (items.length === selectedIds.length) mutateProjectCleanup('delete', {items})
        return
      }
      void mutate(async () => {
        setPurging(null)
        setResultStatus('')
        setCleanup({ ...preview, deleting: true })
        try {
          await deleteRunWorktrees(preview, selectedIds, routeIds)
          await readCleanup(routeIds)
        } catch (failure) {
          const detail = errorText(failure)
          await readCleanup(routeIds, detail).catch(() => setCleanup({ ...preview, error: detail, selectedIds: [] }))
        }
      })
    }

    function changeRecycledRoute(item: ComparisonCleanupItem, purge = false): void {
      if (!cleanup?.items.includes(item) || !item.fingerprint || item.purgedAt
        || (purge ? !item.canPurge || item !== purging?.item : !item.canRestore)
        || (directWorktreeCleanupOnly && (!purge || !item.purgePending))) return
      const deleteBranch = !directWorktreeCleanupOnly && purge && purging?.deleteBranch && item.canDeleteBranch && item.branchFingerprint
      if (cleanup.projectCwd && isProjectCleanupEntry(item)) {
        mutateProjectCleanup(purge ? 'purge' : 'restore', { id: item.id, fingerprint: item.fingerprint,
          ...(deleteBranch ? {deleteBranch: true, branchFingerprint: item.branchFingerprint} : {}) })
        return
      }
      const deletionNotice = deleteBranch ? '目录已永久删除。' : worktreeDeletionNotice([item])
      finishCleanup(purge ? 'cleanup.purge' : 'cleanup.restore', { runId, routeId: item.routeId, fingerprint: item.fingerprint,
        ...(deleteBranch ? { deleteBranch: true, branchFingerprint: item.branchFingerprint } : {}),
        ...(item.worktreeId ? { worktreeId: item.worktreeId } : {}) },
        purge ? deletionNotice : '目录已恢复。')
    }

    function mutateProjectCleanup(operation: 'delete' | 'purge' | 'restore', payload: object): void {
      const cwd = cleanup?.projectCwd
      if (!cwd) return
      const target = cleanup.projectTarget
      void mutate(async () => {
        setPurging(null)
        setResultStatus('')
        if (operation === 'delete') setCleanup({ ...cleanup, deleting: true })
        try {
          const value = await call<ProjectCleanupPreview>(`cleanup.project.${operation}`, {
            cwd, ...payload, ...(operation === 'delete' && target ? {skipProjectPreview: true} : {}),
          })
          if (operation === 'delete') {
            setCleanup(target ? null : { fingerprint: '', items: value.items, projectCwd: cwd, selectedIds: [] })
            target?.restoreList(true, value.deletedBranch)
          } else await readProjectCleanup(cwd)
          if (value.notice) setResultNotice({ text: value.notice, temporary: operation === 'delete' })
          setGroupRevision(previous => previous + 1)
          if (runId) setReload(previous => previous + 1)
        } catch (failure) {
          const error = errorText(failure)
          await readProjectCleanup(cwd, target, error).catch(() => setCleanup({ ...cleanup, selectedIds: [], deleteLocalBranch: false, error }))
        }
      })
    }

    function finishCleanup(operation: string, payload: object, status: string): void {
      const routeIds = cleanup?.routeIds
      void mutate(async () => {
        setPurging(null)
        setResultStatus('')
        let branchNotice: string | undefined
        try {
          const run = await call<ComparisonRun>(operation, payload)
          setRun(run)
          if (operation === 'cleanup.purge' && 'routeId' in payload) {
            branchNotice = run.routes.find(route => route.id === payload.routeId)?.cleanupBranchNotice
          }
          setGroupRevision(previous => previous + 1)
        }
        catch (failure) {
          if (cleanup) {
            const detail = errorText(failure)
            await readCleanup(routeIds, detail).catch(() => setCleanup({ ...cleanup, selectedIds: [], error: detail }))
            return
          }
          setCleanup(null)
          setResultStatus('请重新预览，核对目录状态。')
          throw failure
        }
        setResultNotice({ text: branchNotice ?? status, temporary: directWorktreeCleanupOnly && operation === 'cleanup.purge' && !branchNotice })
        await readCleanup(routeIds)
      })
    }

    function cleanupReview(): any {
      if (!cleanup || (!currentRun && !cleanup.projectCwd)) return null
      const removable = cleanup.items.filter(item => item.canRemove && item.fingerprint)
      const selectedForCleanup = removable.filter(item => cleanup.selectedIds.includes(cleanupItemId(item)))
      const close = () => {
        if (busy.current && !cleanupPreviewRead.current) return
        cancelCleanupPreviewRead()
        setCleanup(null)
        setPurging(null)
        cleanup.projectTarget?.restoreList(false)
        if (intent.entry === 'standalone' && intent.cleanupOnly) onExit()
      }
      if (cleanup.projectTarget) {
        const item = cleanup.items[0]
        const directoryOnly = directWorktreeCleanupOnly || (item && isProjectCleanupEntry(item) && item.state === 'git')
        const title = directoryOnly ? '删除工作树目录' : '删除工作树'
        const directory = item?.path ?? cleanup.projectTarget.path
        const archives = directoryOnly ? 0 : item?.sessions?.filter(session => !session.archived).length ?? 0
        const reason = cleanup.error || item?.reason
        const canDeleteBranch = Boolean(projectBranchDeletionFingerprint(cleanup, item))
        const deleteBranch = canDeleteBranch && cleanup.deleteLocalBranch === true
        const confirmLabel = deleteBranch ? '永久删除目录及分支'
          : directoryOnly ? '永久删除工作树目录' : '永久删除工作树'
        return h(SelectionDialog, { title, onClose: close }, h('section', {
          className: cls('dialog-frame') + ' ' + cls('worktree-delete-dialog'), 'aria-label': '清理预览',
        },
          h('header', { className: cls('dialog-header') }, h('h2', { ref: cleanupHeading, tabIndex: -1 }, title)),
          h('div', { className: cls('dialog-body') },
            h('div', { className: cls('worktree-delete-target') },
              (item?.branch || item?.title) && h('code', { className: cls('worktree-delete-name') }, item?.branch || item?.title),
              h('code', { className: cls('worktree-delete-path') }, directory),
              item && (item.files > 0 || item.bytes > 0) && h('small', null, `${item.files} 个文件 · ${directorySize(item.bytes)}`)),
            removable.length > 0 && h('p', { className: cls('muted') }, deleteBranch
              ? '将先永久删除工作树目录，成功后再删除本地分支。聊天记录和原项目会保留。'
              : directoryOnly && item?.sessionId ? '所选目录将被永久删除。Git 分支、聊天记录和原项目会保留。继续会话时会重建工作树。'
                : '所选目录将被永久删除。Git 分支、聊天记录和原项目会保留。',
              archives > 0 && ` ${archives} 个关联会话会归档。`),
            canDeleteBranch && h('label', { className: cls('cleanup-option') },
              h('input', { type: 'checkbox', 'aria-label': '同时删除本地分支', checked: deleteBranch, disabled: working,
                onChange: (event: any) => {
                  const checked = event.currentTarget.checked
                  setCleanup(previous => previous === cleanup ? { ...cleanup, deleteLocalBranch: checked } : previous)
                } }), '同时删除本地分支'),
            reason && h('span', { className: cls('worktree-delete-reason'), role: 'alert' }, reason)),
          h('footer', { className: cls('dialog-footer') },
            dialogButton('取消', close, working),
            removable.length > 0 && dangerButton(cleanup.deleting ? '正在删除…' : confirmLabel,
              () => deleteSelectedWorktrees(cleanup), working || selectedForCleanup.length === 0)),
        ))
      }
      const title = '清理工作树'
      const bytes = selectedForCleanup.reduce((total, item) => total + item.bytes, 0)
      const titleCounts = new Map<string, number>()
      const entries = [...removable, ...cleanup.items.filter(item => !removable.includes(item))].map(item => {
        const name = item.title ?? currentRun?.routes.find(route => route.id === item.routeId)?.title ?? item.routeId
        const routeTitle = item.worktreeId ? `${name} · 旧工作树` : name
        titleCounts.set(routeTitle, (titleCounts.get(routeTitle) ?? 0) + 1)
        return { item, routeTitle }
      })
      return h(SelectionDialog, { title, onClose: close }, h('section', { className: cls('dialog-frame'), 'aria-label': '清理预览' },
        h('header', { className: cls('dialog-header') }, h('h2', { ref: cleanupHeading, tabIndex: -1 }, title)),
        h('div', { className: cls('dialog-body') },
        removable.length > 0 && h('p', { className: cls('muted') }, '勾选要永久删除的工作树。聊天记录、Git 分支和原项目目录保留。'),
        cleanup.loading ? h('p', { role: 'status' }, '正在核对工作树…')
          : entries.length ? h('ul', { className: cls('cleanup-list') }, ...entries.map(({ item, routeTitle }) => {
          const duplicateTitle = (titleCounts.get(routeTitle) ?? 0) > 1
          const directory = directWorktreeCleanupOnly ? item.quarantinePath ?? item.path : item.path
          const actionTitle = item.worktreeId || duplicateTitle ? `${routeTitle} · ${item.path}` : routeTitle
          const projectEntry = isProjectCleanupEntry(item) ? item : undefined
          const archives = !directWorktreeCleanupOnly && item.canRemove ? item.sessions?.filter(session => !session.archived).length ?? 0 : 0
          const itemKey = cleanupItemId(item)
          const canRestore = !directWorktreeCleanupOnly && item.canRestore
          const canPurge = item.canPurge && (!directWorktreeCleanupOnly || item.purgePending)
          const status = directWorktreeCleanupOnly && item.quarantinePath && !item.purgedAt
            ? item.purgePending ? canPurge ? '永久删除尚未完成，可以继续删除。' : '暂不能继续删除，目录已保留。' : '旧版目录已保留'
            : item.reason || (item.purgedAt ? '已永久删除' : item.quarantinePath ? '已回收' : '保留')
          const selectable = Boolean(item.canRemove && item.fingerprint)
          const showSize = item.fingerprint || item.bytes > 0 || item.files > 0
          const showPathInDetails = directory && !duplicateTitle
          return h('li', { key: projectEntry?.id ?? item.worktreeId ?? (item.routeId + ':' + item.path) },
            h('div', { className: cls('options') },
              selectable ? h('label', { className: cls('cleanup-option') }, h('input', {
                type: 'checkbox', checked: cleanup.selectedIds.includes(itemKey), disabled: working,
                'aria-label': `选择删除 ${actionTitle}`, onChange: (event: any) => {
                  const include = event.currentTarget.checked
                  setCleanup(previous => previous ? { ...previous, error: undefined, selectedIds: include
                    ? [...previous.selectedIds, itemKey] : previous.selectedIds.filter(id => id !== itemKey) } : previous)
                },
              }), h('strong', null, routeTitle)) : h('strong', null, routeTitle),
              h('span', { className: item.canRemove ? cls('cleanup-ready') : cls('muted') },
                item.canRemove ? '可删除' : status),
              item.dirty && h('span', { className: cls('muted') }, '含未提交改动')),
            duplicateTitle && directory && h('code', { className: cls('dialog-path') }, directory),
            archives > 0 && h('p', { className: cls('muted') }, `删除目录时会归档 ${archives} 个关联会话。`),
            (showPathInDetails || showSize || item.branch) && h('details', { className: cls('cleanup-detail') },
              h('summary', null, '详情'),
              showPathInDetails && h('code', null, directory),
              showSize && h('p', { className: cls('muted') }, `${item.files} 个文件 · ${directorySize(item.bytes)}`),
              item.branch && h('p', { className: cls('muted') },
                cleanup.selectedIds.includes(itemKey) ? '保留分支 ' : '分支 ', h('code', null, item.branch))),
            (canRestore || canPurge) && h('div', { className: mp('actions') },
              canRestore && button('恢复目录', () => changeRecycledRoute(item), { disabled: working || !item.fingerprint,
                'aria-label': '恢复 ' + actionTitle + ' 的目录' }),
              canPurge && button(item.purgePending ? '继续永久删除' : '永久删除…', () => setPurging({ item, deleteBranch: false }), { disabled: working || !item.fingerprint,
                'aria-label': '永久删除 ' + actionTitle + ' 的目录' })),
            purging?.item === item && h('div', { className: cls('purge-confirm'), role: 'group', 'aria-label': '确认永久删除 ' + actionTitle },
              h('p', null, directWorktreeCleanupOnly ? '将继续永久删除剩余文件。聊天记录、Git 分支和原项目目录保留。'
                : item.purgePending ? '将继续永久删除剩余文件。目录已不完整，无法恢复。' : '永久删除这棵工作树及未合入的文件，无法恢复。聊天记录和已合入主线的成果保留。'),
              !directWorktreeCleanupOnly && item.quarantinePath && h('code', null, item.quarantinePath),
              item.branch && (!directWorktreeCleanupOnly && item.canDeleteBranch && item.branchFingerprint
                ? h('label', { className: cls('cleanup-option') }, h('input', { type: 'checkbox', checked: purging.deleteBranch, disabled: working,
                  onChange: (event: any) => setPurging({ item, deleteBranch: event.currentTarget.checked }) }),
                  `同时删除本地分支 ${item.branch}`)
                : h('p', null, `保留本地分支 ${item.branch}${item.branchReason ? ' · ' + item.branchReason : ''}`)),
              h('div', { className: mp('actions') },
                button('取消', () => setPurging(null), { disabled: working }),
                dangerButton('确认永久删除', () => changeRecycledRoute(item, true), working))))
        })) : !cleanup.error && h('p', { className: cls('muted') }, cleanup.projectCwd ? '此项目暂无待清理的工作树。' : '此工作台没有可清理的工作树。'),
        !cleanup.error && resultStatus && h('p', { className: cls('cleanup-summary'), role: 'status' }, resultStatus),
        cleanup.error && h('p', { role: 'alert', className: mp('alert') }, cleanup.error)),
        h('footer', { className: cls('dialog-footer') },
          dialogButton('关闭清理预览', close, working && !cleanup.loading),
          cleanup.error && !cleanup.projectTarget &&
            dialogButton('重新核对', () => { void openCleanupPreview(cleanup.projectCwd, cleanup.routeIds) }, working),
          removable.length > 0 && dangerButton(cleanup.deleting ? '正在删除…' : selectedForCleanup.length
            ? `永久删除 ${selectedForCleanup.length} 棵工作树 · ${directorySize(bytes)}` : '永久删除所选工作树',
            () => deleteSelectedWorktrees(cleanup), working || selectedForCleanup.length === 0)),
      ))
    }

    function unselect(): void {
      if (!adopted && !mainlineSelected) return
      void mutate(async () => {
        const value = await call<{ run: ComparisonRun; sessionId: string }>('unselect', { runId })
        if (value.run.id !== runId) throw new Error('宿主返回了不同的对比记录。')
        setRun(value.run)
        setApplication(null)
        setAdopting(null)
        if (adopted) setSelected([adopted.id])
        setResultStatus(currentRun?.appliedResult && (mainlineSelected || adopted?.id === firstWindow?.id)
          ? `已恢复上次继续位置。${applicationLabel}中的文件改动仍保留。`
          : mainlineSelected ? '已撤销本次保留。' : '已撤销本次采纳。')
        setHistoryRevision((previous) => previous + 1)
      })
    }

    const choosingProject = standalone && !runId
    const paneCount = currentRun ? visibleRoutes.length + Number(showMainline) : standalone ? 1 : 2
    const expandedPaneCount = currentRun ? openRoutes.length + Number(hasMainline) : paneCount
    const focusedView = layout === 'single'
    const activePaneInLayout = Boolean(activePaneId && (routesById.has(activePaneId) || (hasMainline && activePaneId === mainlineId)))
    const otherPaneCount = expandedPaneCount - Number(activePaneInLayout)
    const multiplePreset = currentRun ? layoutForPaneCount(undefined, expandedPaneCount) : layoutForPaneCount(layoutChoice ??
      (defaultLayout !== 'auto' && defaultLayout !== 'single'
        ? { preset: defaultLayout, paneCount: expandedPaneCount } : undefined), expandedPaneCount)
    const resultPreset = layoutForPaneCount(undefined, (currentRun?.routes.length ?? 0) + Number(hasMainline))
    const layoutPreset = currentRun && (layout === 'single' || singleConversation) ? PRESETS[0]
      : multiplePreset
    const maxColumns = layoutPreset.id === 'triple' || layoutPreset.id === 'hexa' ? 3 : 2
    const gridGeometry = paneCount > 0 && paneCount <= maxColumns && layoutPreset.id !== 'single'
      ? layoutForPaneCount(undefined, paneCount) : layoutPreset
    const maximizeLabel = maximized ? '还原工作台' : '最大化工作台'
    const sourceLabel = sourceTitle || sourceSessionId.slice(-8)
    const sourcePhase = mainline?.phase ?? (sourceBusy ? 'running' : undefined)
    const sourceStatus = windowReplyLabel(sourcePhase)
    const mainlineResults = mainline?.results?.length ? mainline.results : mainline?.result ? [mainline.result] : []
    const mainlineResult = mainlineResults.find((result) => result.id === versions[mainlineId]) ?? mainline?.result ?? mainlineResults[0]
    const isolatedWorktree = Boolean(currentRun?.snapshotId || currentRun?.baseCommit)
    const canPreviewCleanup = currentRun && !workbenchReadOnly && (
      hasRetainedWorktrees(currentRun) || hasWorkbenchCleanupRecovery(currentRun) ||
      Boolean((nativeMainlineRoute || firstWindow) && (currentRun.selection || currentRun.appliedResult || currentRun.dismissedAt) &&
        currentRun.routes.some(route => !route.releasedWorktree && nativeCleanupCandidate(currentRun, route))))
    const singleMergeRoutes = integrationCandidates()
    const mergeableRoutes = pendingIntegrationRoutes(currentRun, singleMergeRoutes)
    const allMergeIds = uniqueIntegrationIds(mergeableRoutes)
    const canPreviewIntegration = integrationCandidates(currentRun, gitFor, true).length > 0
    const batchNotice = currentRun && (['waiting_source', 'waiting_layout', 'preparing', 'needs_attention', 'cancelled'].includes(currentRun.phase)
      || currentRun.error || currentRun.contextPartial || attachmentProgress
      || currentRun.routes.some((route) => route.phase === 'needs-attachments'))

    function standaloneEmpty(): any {
      if (runId) return h('div', { className: mp('empty'), role: 'status' }, pollError ? '对比暂不可用' : '读取对比…')
      if (!explicitWorkbenchActions && supportsGroups && prepare?.nativeWorkbench && !prepare.workspaceRequired && !skipResume.current &&
        comparisonPreferences(prepare.settings).startupBehavior === 'resume') {
        if (groups?.status === 'error') return h('div', { className: mp('empty') },
          h('span', { role: 'alert' }, groups.message), button('重试读取工作台', reloadGroups))
        if (!groups) return h('div', { className: mp('empty'), role: 'status' }, '读取工作台…')
      }
      return h('div', { className: mp('empty') },
        checkingWorkspace || working || (!error && !prepare) ? h('span', { role: 'status' }, '准备窗口…')
          : prepare?.workspaceRequired || !prepare?.source.cwd
            ? (prepare?.source.cwd ? button('使用此目录', () => selectProject(prepare.source.cwd, true), { title: prepare.source.cwd },
              '使用此目录 · ' + prepare.source.cwd) : h('span', null, '请在顶部选择项目'))
            : !gitSetup && (error || prepare.worktreeError ? button('重试打开窗口', () => prepareWorkspace(prepare.source.cwd))
              : prepare.nativeWorkbench && button('打开多窗口', () => {
                const preferences = comparisonPreferences(prepare.settings)
                const preferred = startupLayout(preferences.defaultLayout)
                const layout = lastLayout(prepare.source.cwd) ?? preferred
                void startStandalone({ cwd: prepare.source.cwd, layout, nativeWorkbench: true }, true)
              })),
      )
    }

    function selectProject(directory: string, register = false): void {
      const path = directory.trim()
      if (!path || busy.current || checkingWorkspace || !projectMounted.current) return
      function open(cwd: string): void {
        if (!choosingProject || !register || registerProjectDirectory) {
          setProjectOpen(false)
          projectTrigger.current?.focus({ preventScroll: true })
        }
        if (choosingProject) {
          setWorkspaceDraft(cwd)
          if (cwd !== prepare?.source.cwd || prepare.workspaceRequired) prepareWorkspace(cwd)
        } else onStandalone?.(cwd)
      }
      if (!register || !registerProjectDirectory || projects.some(project => project.path === path)) {
        open(path)
        return
      }
      setWorkspaceDraft(path)
      void mutate(async () => {
        const cwd = await registerProjectDirectory(path)
        if (projectMounted.current) open(cwd)
      })
    }

    function workspaceField(): any {
      const matchesPrepared = workspaceDraft.trim() === prepare?.source.cwd
      const needsConfirmation = matchesPrepared && prepare?.workspaceRequired && Boolean(prepare.source.cwd)
      return h('div', { className: cls('workspace') },
        h('label', null, '工作目录 ', input('工作目录', workspaceDraft, setWorkspaceDraft,
          { disabled: working || checkingWorkspace, autoComplete: 'off', spellCheck: false })),
        directoryPicker?.() && button('选择目录', () => chooseDirectory(path => selectProject(path, true)),
          { disabled: working || checkingWorkspace }),
        button(checkingWorkspace ? '检查中…' : needsConfirmation ? '使用此目录' : registerProjectDirectory ? '打开项目' : '检查目录',
          () => selectProject(workspaceDraft, true),
          { disabled: working || checkingWorkspace || !workspaceDraft.trim() || (matchesPrepared && !needsConfirmation) }),
        (workspace || workspaceDraft !== prepare?.source.cwd) && button('重置目录', resetWorkspace,
          { disabled: working || checkingWorkspace }))
    }

    function projectControl(): any {
      const sourcePath = currentProjectPath ?? (!runId ? prepare?.source.cwd : undefined)
      const snapshot = currentRun?.snapshot as {projectRoot?: string; repoRoot?: string} | undefined
      const root = snapshot?.projectRoot ?? snapshot?.repoRoot ?? (!runId ? prepare?.code?.repoRoot : undefined) ?? sourcePath
      const project = projects.filter(item => [sourcePath, root].some(path =>
        path === item.path || path?.startsWith(item.path.replace(/[/\\]$/, '') + '/')))
        .sort((left, right) => right.path.length - left.path.length)[0]
      const path = project?.path ?? root
      const name = project?.name ?? path?.split(/[/\\]/).filter(Boolean).at(-1) ?? path
      const id = 'dsh-comparison-project-' + intent.key
      const anchor = '--' + id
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
          !choosingProject && path && button('清理工作树', () => {
            setProjectOpen(false)
            previewProjectCleanup(path)
          }, {disabled: working}),
          projects.length > 0 && h('div', { className: cls('project-list') }, ...projects.map(item => button(item.name,
            () => selectProject(item.path), { key: item.path, title: item.path,
              'aria-current': item.path === path ? 'true' : undefined,
              disabled: working || checkingWorkspace || (!choosingProject && !onStandalone) ||
                (item.path === sourcePath && (!choosingProject || !prepare?.workspaceRequired)) },
            [h('span', { key: 'name' }, item.name), projects.some(other => other.path !== item.path && other.name === item.name)
              && h('small', { key: 'path', className: cls('muted') }, item.path)]))),
          choosingProject ? workspaceField() : onStandalone && h('div', { className: cls('workspace') },
            directoryPicker?.() && button('选择目录', () => chooseDirectory(directory => selectProject(directory, true)), { disabled: working }),
            h('label', null, '其他项目目录', input('其他项目目录', workspaceDraft, setWorkspaceDraft,
              { placeholder: '输入目录路径', autoComplete: 'off', spellCheck: false, disabled: working })),
            button('打开项目', () => selectProject(workspaceDraft, true), { disabled: working || !workspaceDraft.trim() })),
          error && h('div', { role: 'alert', className: mp('alert') }, error)),
      )
    }

    function presetSlotFields(slot: ComparisonSlot, index: number, change: (change: Partial<ComparisonSlot>) => void): any {
      const number = index + 1
      const selectedModel = modelKey(slot.model)
      const modelAvailable = availableModels.some((model) => modelKey(model) === selectedModel)
      const field = (label: string, control: any, wide = false) =>
        h('label', { className: wide ? cls('settings-wide') : undefined }, label, control)
      return h('fieldset', { className: cls('slot'), key: number, disabled: working },
        h('legend', null, `外援 ${number}`),
        field('名称', input(`窗口 ${number} 名称`, slot.title, (title) => change({ title }), { required: true })),
        field('模型', select(`窗口 ${number} 模型`, modelAvailable ? selectedModel : '', (value) => {
          const model = availableModels.find((entry) => modelKey(entry) === value)
          if (model) change({ model })
        }, [option('', slot.model.model ? modelLabel(slot.model) + ' · 不可用' : '选择模型', true),
          ...availableModels.map((model) => option(modelKey(model), model.name ? `${model.name} · ${modelLabel(model)}` : modelLabel(model)))], working)),
        field('分工（可选）', input(`窗口 ${number} 分工`, slot.instruction, (instruction) => change({ instruction })), true),
        !modelAvailable && slot.model.model && h('small', { className: cls('slot-note') }, '启动前请选择可用模型。'))
    }

    function settingsPanel(draft: ComparisonSettings): any {
      const preferences = comparisonPreferences(draft, true)
      const worktree = preferences.worktree
      const edited = draft.presets.find((preset) => preset.id === editedPresetId)
      const taskPreset = draft.presets.find(preset => preset.id === preferences.taskPresetId)
      const presetOptions = draft.presets.map((preset) => option(preset.id, preset.name || '未命名预设'))
      const settingsTabs: [SettingsPage, string][] = [['workbench', '窗口与模型'], ['agent', 'Agent 发起'], ['worktree', '工作树与分支']]
      if (onWeb && webSettingsInWorkbench) settingsTabs.push(['web', '网页对话'])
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
      function directoryField(label: string, path: string, update: (path: string) => void): any {
        return h('div', { className: cls('settings-directory') },
          h('label', null, label, input(label, path, (value) => { setDirectoryCheck(null); update(value) },
            { disabled: working, autoComplete: 'off', spellCheck: false })),
          h('div', { className: mp('actions') },
            directoryPicker?.() && button('选择目录', () => chooseDirectory((value) => {
              update(value)
              checkSettingsDirectory(label, value, update)
            }, true), { disabled: working, 'aria-label': `选择${label}` }),
            directoryCheck?.label === label && directoryCheck.path === path && h('span', { role: 'status' }, '目录可用')))
      }
      function row(label: string, control: any, note?: string): any {
        return h('label', { className: cls('settings-row') }, h('span', null, label,
          note && h('small', { className: cls('settings-note') }, note)), control)
      }
      function checkbox(label: string, checked: boolean, change: (checked: boolean) => void): any {
        return h('label', { className: cls('check') }, h('input', { type: 'checkbox', checked, disabled: working,
          onChange: (event: any) => change(event.currentTarget.checked) }), label)
      }
      function section(title: string | { label: string; action: any }, ...fields: any[]): any {
        const label = typeof title === 'string' ? title : title.label
        const heading = h('h3', { className: cls('settings-section-title') }, label)
        return h('section', { className: cls('settings-section'), 'aria-label': label },
          typeof title === 'string' ? heading : h('div', { className: cls('settings-section-heading') }, heading, title.action),
          h('div', { className: cls('settings-group') }, ...fields))
      }

      function workbenchSettings(): any {
        const modelCount = PRESETS.find(preset => preset.id === settingsLayout)!.count
        return [
          section('新建工作台',
            !explicitWorkbenchActions && row('打开工作台时',
              select('打开工作台时', preferences.startupBehavior,
                value => patchSettings({ startupBehavior: value as ComparisonSettings['startupBehavior'] }),
                [option('preset', '新建工作台'), option('resume', '回到上次的工作台')], working)),
            row('首次使用的布局', select('首次使用的布局', startupLayout(preferences.defaultLayout),
              value => patchSettings({ defaultLayout: value as LayoutPresetId }),
              PRESETS.map(preset => option(preset.id, preset.label)), working),
              '每个项目会记住上次使用的布局。')),
          section('各布局的默认模型',
            h('div', { className: cls('settings-model-controls') + ' ' + cls('settings-wide') },
              h('div', { role: 'group', 'aria-label': '配置布局', className: mp('layout') }, ...PRESETS.map(preset =>
                iconButton(`${preset.label}模型`, () => setSettingsLayout(preset.id), layoutIcon(h, preset.id), {
                  key: preset.id, 'aria-pressed': settingsLayout === preset.id, disabled: working,
                }))),
              h('small', { className: cls('settings-note') }, '在聊天框选过的模型会按布局记住。')),
            ...Array.from({ length: modelCount }, (_, index) => {
              const model = preferences.layoutModels[settingsLayout]?.[index]
              const label = `窗口 ${index + 1} 默认模型`
              const key = model ? modelKey(model) : ''
              const unavailable = model && !availableModels.some(entry => modelKey(entry) === key)
              return h('div', { key: index }, row(`窗口 ${index + 1}`, select(label, key, value =>
                changeLayoutModel(settingsLayout, index, availableModels.find(entry => modelKey(entry) === value) ?? null),
                [option('', '留空'), ...(unavailable ? [option(key, modelLabel(model) + ' · 不可用', true)] : []),
                  ...availableModels.map(entry => option(modelKey(entry), entry.name || modelLabel(entry)))], working)))
            })),
          presetSettings(),
        ]
      }

      function agentSettings(): any {
        return section('发起权限',
            row('Agent 发起', select('Agent 发起', draft.automatic,
              value => patchSettings({ automatic: value as ComparisonSettings['automatic'] }),
              [option('manual', '仅手动'), option('explicit', '按明确要求'), option('proactive', '允许主动发起')], working),
              '设置 Agent 何时可以替你打开外援窗口。'),
            draft.automatic !== 'manual' && row('Agent 发起时',
              select('Agent 发起时', preferences.agentAutoLayout === 'ask' ? 'ask' : 'direct',
                value => patchSettings({ agentAutoLayout: value === 'direct' ? 'direct' : 'ask' }),
                [option('ask', '先确认窗口数'), option('direct', '直接开始')], working)),
            draft.automatic !== 'manual' && h('div', { className: cls('settings-linked') },
              h('span', null, taskPreset ? `默认外援预设：${taskPreset.name}` : draft.automatic === 'proactive'
                ? '允许主动发起前，请先选择默认外援预设。' : '发起时使用默认窗数。'),
              button('配置外援预设', () => {
                setSettingsPage('workbench')
                setEditingTaskPreset(true)
              }, { disabled: working })))
      }

      function presetSettings(): any {
        const manage = button(editingTaskPreset ? '收起预设编辑' : draft.presets.length ? '管理预设' : '新建预设', () => {
          if (!editingTaskPreset && !draft.presets.length) addPreset(draft)
          setEditingTaskPreset(!editingTaskPreset)
        }, { disabled: working, 'aria-expanded': editingTaskPreset })
        return h('div', { className: cls('settings-preset-section'), ref: presetSettingsSection },
          section({ label: '外援预设', action: manage },
            row('默认外援预设', select('默认外援预设', preferences.taskPresetId,
              taskPresetId => patchSettings({ taskPresetId, defaultPresetId: taskPresetId,
                taskWindowCount: undefined }),
              [option('', '使用默认窗数'), ...presetOptions], working)),
            !taskPreset && row('首次打开的窗口数',
              select('首次打开的窗口数', String(preferences.taskWindowCount),
                value => patchSettings({ taskWindowCount: Number(value) }),
                [2, 3, 4, 5, 6].map(count => option(String(count), `${count} 个，含主线`)), working)),
            h('p', { className: cls('settings-note') + ' ' + cls('settings-wide') },
              '从已有会话请外援时，原会话留在第一窗。手动打开会沿用上次选的窗数。')),
          editingTaskPreset && section('预设编辑',
            h('div', { className: cls('settings-preset-toolbar') },
              edited && h('label', null, '编辑预设', select('编辑预设', edited.id, setEditedPresetId, presetOptions, working)),
              button('新增预设', () => addPreset(draft), { disabled: working }),
              edited && button('复制预设', () => addPreset(draft, edited), { disabled: working }),
              edited && button('删除预设', () => deletePreset(draft, edited),
                { disabled: working, title: '删除预设配置，保留已创建的会话' })),
            edited && h('div', { className: cls('settings-preset') },
              row('预设名称', input('预设名称', edited.name, name => patchPreset(edited.id, { name }), { disabled: working })),
              row('窗口总数', select('预设窗口数量', String(edited.slots.length),
                value => patchPreset(edited.id, { slots: Array.from({ length: Number(value) },
                  (_, index) => edited.slots[index] ?? blankSlot(index, prepare?.source.model)) }),
                [1, 2, 3, 4, 5].map(count => option(String(count), `${count + 1} 个，含主线`)), working)),
              ...edited.slots.map((slot, index) => presetSlotFields(slot, index, change => patchPreset(edited.id,
                { slots: edited.slots.map((entry, position) => index === position ? { ...entry, ...change } : entry) }))),
              row('验收命令（可选）', input('预设验收命令', edited.testCommand ?? '',
                value => patchPreset(edited.id, { testCommand: value }), { disabled: working })))))
      }

      function worktreeSettings(): any {
        const prefix = worktree.branchPrefix.trim()
        const example = prefix && prefix + (prefix.endsWith('/') ? '' : '-') + '5f8a2c-1'
        return [
          section('存放位置',
            row('工作树位置', select('工作树位置', worktree.location,
              value => worktreeChange({ location: value as typeof worktree.location }),
              [option('managed', '插件管理目录'), option('adjacent', '项目同级目录'), option('custom', '自定义目录')], working)),
            worktree.location === 'custom' && directoryField('工作树目录', worktree.directory ?? '',
              directory => worktreeChange({ directory })),
            h('p', { className: cls('settings-note') },
              '位置和命名用于新建工作台，已有工作台继续沿用原配置。')),
          section('命名规则',
            row('Git 分支前缀', input('Git 分支前缀', worktree.branchPrefix,
              branchPrefix => worktreeChange({ branchPrefix }), { disabled: working, spellCheck: false })),
            example && h('small', { className: cls('settings-note') }, '分支名示例 ', h('code', null, example)),
            h('details', { open: worktreeNamingOpen, className: cls('settings-wide'),
              onToggle: (event: any) => setWorktreeNamingOpen(event.currentTarget.open) },
              h('summary', null, '自定义命名'),
              row('目录名称模板', input('目录名称模板', worktree.nameTemplate,
                nameTemplate => worktreeChange({ nameTemplate }), { disabled: working, spellCheck: false }),
                '{project}、{window}、{date}。自动追加唯一后缀。')),
            h('div', { className: cls('settings-wide') },
              button('恢复默认', () => { patchSettings({ worktree: { ...defaultWorktreePreferences } }); setDirectoryCheck(null) },
                { disabled: working }))),
          ...(!explicitWorkbenchActions ? collaborationSettings() : []),
        ]
      }

      function collaborationSettings(): any {
        return [
          !keepOtherWindowsOnAdoption && section('采纳结果后',
            h('div', { className: cls('settings-checks') + ' ' + cls('settings-wide') },
              checkbox('采纳后取消其他窗口的待发广播', draft.stopOthersOnSelect, stopOthersOnSelect => patchSettings({ stopOthersOnSelect }))),
            h('small', { className: cls('settings-note') + ' ' + cls('settings-wide') }, '已开始的轮次会继续运行。')),
          section('工作树清理',
            checkbox('完成后提醒清理未采纳的工作树', preferences.remindWorktreeCleanup, remindWorktreeCleanup => patchSettings({ remindWorktreeCleanup })),
            h('small', { className: cls('settings-note') + ' ' + cls('settings-wide') },
              '未采纳的工作树默认保留，删除前需确认。')),
        ]
      }

      const pages = {
        workbench: workbenchSettings,
        agent: agentSettings,
        worktree: worktreeSettings,
        web: () => section('常用网站', h('div', { className: cls('settings-wide') },
          h(WebChatSitesEditor, { value: settingsSites, onChange: (sites: WebChatSite[]) => {
            setSettingsSites(sites)
            setWebsiteError('')
            setDiscardSettings(false)
          } }))),
      }
      const websitePage = settingsPage === 'web'
      const saveError = websitePage ? websiteError : settingsError
      return h(SettingsOverlay, { onClose: closeSettings },
      h('section', { className: cls('settings'), 'aria-label': '对比设置' },
        h('header', { className: cls('settings-heading') }, h('h2', null, '请外援设置'),
          iconButton('关闭设置', closeSettings, toolIcon('m6 6 12 12M18 6 6 18'), { disabled: working })),
        h('div', { className: cls('settings-body') },
          h('nav', { className: cls('settings-navigation'), 'aria-label': '设置分类' },
            ...settingsTabs.map(([id, label]) => button(label, () => { setSettingsPage(id); setDiscardSettings(false) }, {
              key: id, disabled: working, 'aria-current': settingsPage === id ? 'page' : undefined,
            }))),
          h('div', { key: settingsPage, className: cls('settings-fields') }, pages[settingsPage]())),
        h('div', { className: cls('settings-actions') },
          saveError && h('span', { className: mp('alert'), role: 'alert' }, saveError),
          discardSettings && h('span', { role: 'alert' }, '有未保存的修改。'),
          discardSettings ? button('放弃修改', () => setSettingsDraft(null), { disabled: working })
            : button('取消', closeSettings, { disabled: working }),
          discardSettings && button('继续编辑', () => setDiscardSettings(false), { disabled: working }),
          button(websitePage ? '保存网站' : working ? '保存中…' : '保存设置',
            () => websitePage ? saveWebsiteSettings(draft) : saveSettings(draft),
            { disabled: working, className: mp('button') + ' ' + mp('button--primary') }))))
    }

    function paneViewButton(id: string, title: string): any {
      if (!currentRun || (focusedView ? otherPaneCount === 0 : expandedPaneCount <= 1)) return null
      const label = focusedView ? '还原窗口' : '最大化窗口'
      return iconButton(`${label} · ${title}`, () => {
        if (busy.current) return
        if (focusedView) restoreWindowLayout(!activePaneInLayout)
        else {
          setManuallyFocusedDecision(roundDecisionId)
          setFocused(id)
          setLayout('single')
        }
      }, maximizeIcon(focusedView), { title: label, disabled: working, 'data-pane-view-toggle': true })
    }

    const compactPaneDecisions = new Map([
      [continueHere(), '继续'],
      [bringBackToMainline(), '带回'],
      ['带回原对话', '带回'],
      ['重建工作树', '重建'],
      ['采纳此窗口', '采纳'],
      ['回到主线继续', '回主线'],
      ['保留主线', '保留'],
    ])
    function paneDecisionText(label: string): any {
      return h('span', null,
        h('span', { className: cls('pane-decision-full') }, label),
        h('span', { className: cls('pane-decision-short'), 'aria-hidden': true }, compactPaneDecisions.get(label) ?? label))
    }

    function mainlinePane(): any {
      return h('article', { key: mainlineId, 'aria-label': mainlineLabel(), tabIndex: -1,
        className: mp('pane'), hidden: Boolean(currentRun && layout === 'single' && activePaneId !== mainlineId),
        ...paneInteraction(mainlineId, () => setFocused(mainlineId)),
        ref: (element: any) => { if (element) panes.current.set(mainlineId, element); else panes.current.delete(mainlineId) } },
      h('header', { className: mp('pane-header') },
        h('h2', { className: mp('pane-title'), title: sourceTitle || mainline?.title || sourceLabel }, mainlineLabel()),
        mainlineSelected && h('span', { className: cls('adopted') }, '已保留'),
        h(ComparisonWorktreeControl, { key: sourceSessionId, id: 'mainline-' + sourceSessionId, title: mainlineLabel(),
          cwd: mainline?.cwd ?? prepare?.source.cwd ?? currentRun?.sourceCwd, kind: 'mainline',
          branch: mainline ? mainline.branch : prepare?.source.branch, gitStatus: gitStatusFor(sourceSessionId),
          projectDirectory: currentRun?.sourceCwd, currentAllowed: true, busy: working,
          readOptions: currentRun ? readProjectWorktrees : undefined, readOptionsScope: currentRun?.id,
          onCreate: currentRun && !workbenchReadOnly && !currentRun.dismissedAt ? createProjectWorktree : undefined,
          onDelete: currentRun && !workbenchReadOnly ? previewWorktreeDeletion : undefined,
          unconfirmed: mainline?.phase === 'unavailable', onSettings: () => openSettings('worktree') }),
        h('div', { className: cls('pane-actions') },
          sourceStatus && h('span', { role: 'status', className: cls('pane-status'), 'data-phase': sourcePhase }, sourceStatus),
          h(ChildTasks, { tasks: mainline?.children ?? prepare?.source.children ?? [], known: mainline?.childrenKnown ?? prepare?.source.childrenKnown }),
          paneViewButton(mainlineId, mainlineLabel()))),
      tab === 'conversation' && (resultStatus || taskCleanupRetry) && h('p', { className: cls('mainline-notice'), role: 'status' }, resultStatus || '采纳的结果已带回主线，未选窗口尚未删完。',
        taskCleanupRetry?.target.runId === runId && dialogButton('重试删除', () => confirmTaskAdoption(taskCleanupRetry, true), working)),
      tab === 'conversation' && applicationStatus(sourceSessionId),
      h('div', { className: mp('conversation') },
        h(NativeConversation, { sessionId: sourceSessionId, SessionProvider, renderFactorySlot, nativeLinkSidebar,
          fallback: button('打开原对话', onExit), historyOnly: workbenchReadOnly,
          onReady: workbenchReadOnly ? undefined : onApplicationDraftReady(sourceSessionId) })),
      )
    }

    const selectedBatch = broadcastId === null ? recentBatch : batches.find(batch => batch.id === broadcastId)
    const missingBatch = Boolean(broadcastId && !selectedBatch)
    const resultTitle = selectedBatch ? selectedBatch.question || '附件广播'
      : missingBatch ? '找不到这轮广播' : '各窗口最新结果'
    const batchMainlineResult = mainlineResults.find(result => result.id === selectedBatch?.mainlineResultId)
    const displayedMainline = selectedBatch ? batchMainlineResult : mainlineResult
    const resultRows = tab === 'results' && !missingBatch ? (currentRun?.routes ?? []).flatMap(route => {
      const isNativeMainline = route.id === nativeMainlineRoute?.id
      const batchDispatch = selectedBatch?.dispatches.get(route.id)
      if (route.detachedAt && !batchDispatch && !(supportsEndCleanup && currentRun?.dismissedAt && route.purgedBranchRemoved)) return []
      const evidence = resultVersions(route)
      if (isNativeMainline) {
        const sourceEvidence = mainlineResults.filter(result => !evidence.some(entry => entry.result.id === result.id))
          .map(result => ({ sessionId: route.sessionId, cwd: route.cwd, result }))
        evidence.push(...sourceEvidence)
        evidence.sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt))
      }
      const mainlineReference = isNativeMainline && selectedBatch && !batchDispatch && batchMainlineResult
      const displayedResultId = (batchDispatch?.result ?? batchDispatch?.pendingReply)?.id ?? (mainlineReference ? mainlineReference.id : undefined)
      const version = selectedBatch ? evidence.find(entry => entry.result.id === displayedResultId)
        : evidence.find(entry => entry.result.id === versions[route.id]) ?? evidence[0]
      const currentProgress = !selectedBatch && !versions[route.id] && !route.dispatches.at(-1)?.pendingReply && busyRoutes.has(route.phase)
      const displayedPhase = currentProgress ? route.phase : version?.result.status ?? batchDispatch?.phase ?? (selectedBatch ? undefined : route.phase)
      return [{ route, isNativeMainline, batchDispatch, evidence, mainlineReference, version, currentProgress, displayedPhase }]
    }) : []

    function openBroadcastResults(id: string): void {
      if (toolsMenu.current) toolsMenu.current.open = false
      setBroadcastHistoryOpen(false)
      setBroadcastAttention(previous => previous === id ? undefined : previous)
      setBroadcastId(id)
      setApplication(null)
      setAdopting(null)
      setRetryAttachmentTarget(undefined)
      setTab('results')
    }

    let compare: BroadcastComposerProps['compare']
    if (tab === 'conversation' && composerAvailable && !composerCollapsed) {
      if (recentBatch && recentBatch.comparableCount >= 2) {
        compare = { scope: 'round', onClick: () => openBroadcastResults(recentBatch.id) }
      } else {
        const windowsWithResults = openRoutes.filter(route => hasComparableResult(route.result) ||
          (route === nativeMainlineRoute && mainlineResults.some(hasComparableResult)) ||
          resultVersions(route).some(({ result }) => hasComparableResult(result)))
        if (windowsWithResults.length + Number(hasMainline && mainlineResults.some(hasComparableResult)) >= 2) {
          compare = { scope: 'latest', onClick() { setVersions({}); openBroadcastResults('') } }
        }
      }
    }

    function broadcastHistoryDialog(): any {
      if (!broadcastHistoryOpen) return null
      const close = () => setBroadcastHistoryOpen(false)
      return h(SelectionDialog, { title: '广播记录', onClose: close },
        h('div', { className: cls('selection-content') },
          h('header', { className: cls('dialog-header') }, h('h2', null, '广播记录')),
          h('div', { className: cls('dialog-body') },
            h('ul', { className: cls('broadcast-history') }, ...batches.map(batch => {
              const title = batch.question || '附件广播'
              const action = batch.comparableCount >= 2 ? '对比本轮' : '查看本轮'
              return h('li', { key: batch.id },
                h('div', null, h('p', null, title),
                  h('time', { dateTime: batch.createdAt, className: cls('muted') },
                    new Date(batch.createdAt).toLocaleString(), ` · ${batch.comparableCount} 个窗口有结果`)),
                button(action, () => openBroadcastResults(batch.id), { 'aria-label': `${action} · ${title}` }))
            }))),
          h('footer', { className: cls('dialog-footer') }, button('关闭', close))))
    }

    function cancelApplicationPreviewRead(): void {
      const controller = applicationPreviewRead.current
      applicationPreviewRead.current = null
      controller?.abort()
    }

    function closeApplicationReview(): void {
      if (busy.current && !applicationPreviewRead.current) return
      cancelApplicationPreviewRead()
      setApplication(null)
      applicationTrigger.current?.focus?.({ preventScroll: true })
    }

    function applicationReview(): any {
      const review = application
      if (!review || review.target.runId !== currentRun?.id) return null
      const route = currentRun.routes.find(item => item.id === review.target.routeId)
      if (!route) return null
      const preview = review.preview
      const closeDisabled = working && !review.loading
      const targetChanged = applicationDestination?.sessionId !== review.targetSessionId
      return h('section', { className: cls('application-review'), 'aria-label': '应用预览',
        onKeyDown: (event: any) => { if (event.key === 'Escape' && !closeDisabled) { event.stopPropagation(); closeApplicationReview() } } },
              h('header', { className: cls('application-heading') },
                h('h3', { ref: applicationHeading, tabIndex: -1 }, standalone ? `带回${applicationLabel}的预览` : '带回主线预览'),
                iconButton('关闭预览', closeApplicationReview, toolIcon('M6 6l12 12M18 6L6 18'), { disabled: closeDisabled })),
              review.loading && h('p', { role: 'status' }, '正在检查 Git 改动…'),
              review.error && h('p', { role: 'alert' }, review.error),
              preview && h('div', { className: cls('application-meta') },
                h('span', null, route.title, ` → ${applicationLabel}`),
                preview.targetBranch && h('span', null, '分支 ', h('code', null, preview.targetBranch)),
                h('code', { title: standalone ? `${applicationLabel}的目录` : '主线目录' }, preview.targetCwd)),
              preview && preview.files.length > 0 && h('ul', null,
                ...preview.files.map((path) => h('li', { key: path }, h('code', null, path)))),
              preview?.patch && h('pre', { tabIndex: 0, 'aria-label': '将应用的文件差异' }, preview.patch),
              preview?.truncated && h('p', null, '差异预览已截断。'),
              (targetChanged || preview?.reason) && h('p', { role: 'status' },
                targetChanged ? '目标会话或目录已变化，请重新预览。' : preview?.reason),
              !targetChanged && preview?.canApply && h('p', { className: cls('muted') },
                `确认后写入这些文件，回${applicationLabel}重新测试。暂存和提交由你决定。`),
              h('div', { className: mp('actions') },
                review.error && button('重试', () => previewApplication(review.target, true), { disabled: working || !applicationDestination }),
                preview && button(`确认带回${applicationLabel}`, () => applyApplication(review), {
                  className: mp('button') + ' ' + mp('button--primary'),
                  disabled: working || targetChanged || !preview.canApply || !preview.fingerprint,
                }),
                button('取消', closeApplicationReview, { disabled: closeDisabled })))
    }

    function focusLayoutConfirm(): void {
      const doc = (globalThis as any).document
      const element = doc?.querySelector?.('.dsh-comparison__layout-confirm')
      if (!element) return
      element.scrollIntoView?.({ block: 'nearest' })
      element.querySelector?.('button')?.focus?.({ preventScroll: true })
    }

    function nextStepBar(): any {
      if (!currentRun || workbenchReadOnly) return null
      if (selectedBatch) {
        const waiting = [...selectedBatch.dispatches.values()].filter(dispatch =>
          !dispatch.result && !dispatch.pendingReply && busyRoutes.has(dispatch.phase)).length
        if (waiting) {
          return h('div', { className: cls('next-step'), role: 'status' },
            `${selectedBatch.comparableCount} 个窗口有结果，${waiting} 个窗口等待回复。`)
        }
      }
      const step = nextStepHint(currentRun, { merge: Boolean(adopted && mergeableRoutes.includes(adopted)), cleanup: Boolean(canPreviewCleanup), integration: allMergeIds.length >= 2 })
      if (!step || step.kind === 'dismissed') return null
      if (step.kind === 'running' && resultRows.some(row => row.version?.pending)) return null
      if (selectedBatch && step.kind !== 'merge' && step.kind !== 'cleanup') return null

      const actions: any[] = []
      if (step.kind === 'confirm-layout') {
        actions.push(button('去确认布局', focusLayoutConfirm, { className: mp('button') + ' ' + mp('button--primary') }))
      } else if (step.kind === 'cleanup') {
        actions.push(button('清理工作树', () => previewCleanup(), {
          disabled: working, className: mp('button') + ' ' + mp('button--primary') }))
      } else if (step.kind === 'merge' && adopted) {
        actions.push(button('合入主线…', () => openIntegration(adopted), {
          disabled: working, className: mp('button') + ' ' + mp('button--primary') }))
      } else if (step.kind === 'choose') {
        actions.push(button('查看各窗口结果', () => {
          const target = resultGrid.current?.querySelector<HTMLElement>('[data-result-adoption]:not(:disabled)') ?? resultGrid.current
          target?.scrollIntoView({block: 'nearest'})
          target?.focus({preventScroll: true})
        }, {className: mp('button')}))
      }
      return h('div', { className: cls('next-step'), 'data-kind': step.kind, role: 'status' },
        h('span', { className: cls('next-step-text') }, step.text),
        actions.length > 0 && h('span', { className: cls('next-step-action') }, ...actions))
    }

    function diffMatrix(): any {
      const columns = resultRows
        .filter(({ route, batchDispatch }) => selectedBatch ? Boolean(batchDispatch) : !route.cleanedAt)
        .map(({ route, isNativeMainline, version }) => ({
          id: route.id,
          title: isNativeMainline ? mainlineLabel() : route.title,
          diff: version?.result.roundDiff,
        }))
      if (columns.length < 2) return null
      const paths = [...new Set(columns.flatMap(column => column.diff?.files ?? []))].sort()
      if (!paths.length) return null
      return h('details', { className: cls('diff-matrix') },
        h('summary', null, `改动对照 · ${columns.length} 个窗口 · ${paths.length} 个文件`),
        h('div', { className: cls('diff-matrix-table'), role: 'table', 'aria-label': '各窗口改动对照',
          style: { '--diff-matrix-columns': 'minmax(140px, 1.4fr) ' + 'repeat(' + columns.length + ', minmax(64px, .6fr))' } },
          h('div', { className: cls('diff-matrix-row') + ' ' + cls('diff-matrix-head'), role: 'row' },
            h('span', { role: 'columnheader' }, '文件'),
            ...columns.map(column => h('span', { role: 'columnheader', key: column.id, title: column.title }, column.title))),
          ...paths.map(path => h('div', { className: cls('diff-matrix-row'), role: 'row', key: path },
            h('code', { role: 'cell', className: cls('diff-matrix-path'), title: path }, path),
            ...columns.map(column => h('span', { role: 'cell', key: column.id, className: cls('diff-matrix-cell'),
              'data-changed': column.diff?.files?.includes(path) || undefined }, roundChangeCell(column.diff, path)))))))
    }

    function mainlineCard(): any {
      if (!mainline || nativeMainlineRoute || missingBatch) return null
      const phase = selectedBatch ? displayedMainline?.status : mainline.phase
      return h('article', { className: cls('result-card'), key: mainlineId, 'aria-label': '主线的结果',
        'data-selected': mainlineSelected || undefined },
        h('header', { className: cls('result-card-heading') }, h('h3', { title: sourceTitle || mainline.title || sourceLabel }, selectedBatch ? '主线参考' : mainlineLabel()),
          mainlineSelected && h('span', { className: cls('adopted') }, '已保留')),
        h('div', { className: cls('result-meta') },
          h('span', { className: cls('result-model') }, displayedMainline?.model || (mainline.model && modelLabel(mainline.model))),
          phase && h('span', { className: cls('result-status'), 'data-phase': phase }, mainlineStatus[phase])),
        h(ChildTasks, { tasks: mainline.children, known: mainline.childrenKnown }),
        mainline.phase === 'unavailable' && mainline.note && h('p', { className: cls('muted') }, mainline.note),
        !selectedBatch && mainlineResults.length > 1 && mainlineResult && select('主线的结果版本', mainlineResult.id,
          (id) => setVersions((previous) => ({ ...previous, [mainlineId]: id })),
          mainlineResults.map((result) => option(result.id, `${new Date(result.createdAt).toLocaleString()} · ${mainlineStatus[result.status]}`)), working),
        displayedMainline && h(ResultOverview, { result: displayedMainline }),
        displayedMainline ? h(EvidenceCard, { latest: mainline.result, result: displayedMainline, collapseReply: Boolean(selectedBatch) }) :
          h('p', { className: cls('muted') + ' ' + cls('result-empty') }, selectedBatch ? '本轮没有主线参考'
            : mainline.phase === 'running' || mainline.phase === 'queued' ? '等待主线结果' : '本次暂无主线结果'),
        h('div', { className: mp('actions') + ' ' + cls('result-decision') },
          button(workbenchReadOnly ? '查看主线' : mainlineSelected || currentRun?.dismissedAt ? '回到主线继续' : '保留主线',
            workbenchReadOnly || mainlineSelected || currentRun?.dismissedAt ? () => openMainline(true) : keepMainline,
            { disabled: working || mainline.phase === 'unavailable', className: mp('button') + ' ' + mp('button--primary') }),
          !workbenchReadOnly && mainlineSelected && button('撤销保留', unselect, { disabled: working })),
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
      updateGroupLists(groups => groups.map(group => group.id === id ? renamed : group))
    }

    function updateGroupLists(update: (groups: WorkbenchGroup[], filter: WorkbenchArchiveFilter) => WorkbenchGroup[]): void {
      setGroupLists(previous => {
        const next = { ...previous }
        for (const filter of ['active', 'archived', 'all'] as const) {
          const list = previous[filter]
          if (list?.status === 'ready') next[filter] = { ...list, groups: update(list.groups, filter) }
        }
        return next
      })
    }

    async function setGroupArchived(group: WorkbenchGroup, archived: boolean): Promise<void> {
      const result = await call<{ id: string; archivedAt?: string }>(
        archived ? 'workbench.archive' : 'workbench.unarchive', { runId: group.id })
      if (result?.id !== group.id || (archived ? typeof result.archivedAt !== 'string' || !result.archivedAt : result.archivedAt !== undefined)) {
        throw new Error(archived ? '宿主未确认归档工作台。' : '宿主未确认恢复工作台。')
      }
      updateGroupLists((groups, filter) => filter === 'all' || (filter === 'archived') === archived
        ? groups.map(item => item.id === group.id ? { ...item, archivedAt: result.archivedAt } : item)
        : groups.filter(item => item.id !== group.id))
      if (group.id === runId) {
        requestVersion.current++
        setRun(previous => previous?.id === group.id ? { ...previous, archivedAt: result.archivedAt } : previous)
      }
      if (G.dispatchEvent && G.addEventListener) G.dispatchEvent(new G.Event(WORKBENCHES_CHANGED_EVENT))
      else refreshGroupLists()
      if (archived && result.archivedAt) onWorkbenchArchived?.(group, result.archivedAt)
    }

    function toggleHistory(): void {
      setSettingsDraft(null)
      setProjectOpen(false)
      setHistoryOpen(previous => !previous)
    }

    function reloadGroups(): void {
      setGroupLists({})
      setGroupRevision(previous => previous + 1)
    }

    function recoverArchiveState(): void {
      void mutate(async () => {
        await call('workbench.archive.recover', { runId })
        setRun(await call('get', { runId, view: 'workbench' }))
        if (G.dispatchEvent && G.addEventListener) G.dispatchEvent(new G.Event(WORKBENCHES_CHANGED_EVENT))
        else refreshGroupLists()
      })
    }

    const closeToolsMenu = () => {
      const menu = toolsMenu.current
      if (!menu?.open) return
      menu.open = false
      menu.querySelector('summary')?.focus({ preventScroll: true })
    }
    // One action list for both the host menu and the local fallback, so DSH can
    // render its own overflow trigger without the workbench forking the items.
    const toolActions: ToolsMenuAction[] = []
    if (currentRun && tab === 'conversation') toolActions.push({ label: '各窗口最新结果', run: () => openBroadcastResults('') })
    if (currentRun && tab === 'conversation' && recentBatch && (!composerAvailable || composerCollapsed)) {
      toolActions.push({ label: '广播记录', run: () => setBroadcastHistoryOpen(true) })
    }
    if (canPreviewCleanup) toolActions.push({ label: '清理工作树', dialog: true, disabled: working, run: () => { closeToolsMenu(); previewCleanup() } })
    if (onOrdinary) toolActions.push({ label: '普通对话窗口', run: onOrdinary })
    if (currentRun && !workbenchReadOnly && !currentRun.selection && !currentRun.dismissedAt) {
      toolActions.push({ label: endComparisonLabel, dialog: supportsEndCleanup, run: requestEndComparison,
        disabled: working || broadcasting || currentRun.phase === 'waiting_source' || currentRun.phase === 'preparing' })
    }
    const toolsMenuFallback = toolActions.length > 0 && h('details', { className: cls('more-tools'), ref: toolsMenu },
      h('summary', { className: mp('button') + ' ' + mp('button--icon'), title: '更多操作', 'aria-label': '更多操作' },
        toolIcon('M5 12h.01M12 12h.01M19 12h.01')),
      h('div', { className: mp('popover') }, ...toolActions.map(action => button(action.label, action.run, {
        key: action.label, disabled: action.disabled,
        'aria-label': action.label, 'aria-haspopup': action.dialog ? 'dialog' : undefined,
        className: mp('button') + ' ' + mp('popover-action'),
      }))))
    const toolsTrigger = toolsMenuFallback && (renderToolsTrigger?.(toolActions, '更多操作', toolsMenuFallback) || toolsMenuFallback)

    const currentError = (!projectOpen && (error || (!runId && !checkingWorkspace && prepare?.worktreeError))) || pollError
    return h('section', { className: 'dsh-multipane dsh-comparison', 'aria-label': '请外援工作台',
      onKeyDownCapture: (event: any) => {
        if (event.key !== 'Tab') return
        tabNavigation.current = true
        setTimeout(() => { tabNavigation.current = false }, 0)
      },
      'data-source-session-id': sourceSessionId || undefined, 'data-comparison-entry': intent.entry,
      'data-comparison-run': runId || undefined,
      'data-native-link-sidebar': nativeLinkSidebar || undefined,
      'data-maximized': maximized ? 'true' : undefined, 'data-view': tab },
    h('header', { className: mp('header') },
      h('div', { className: mp('header-leading') },
        h('h1', { className: mp('title'), ref: workbenchHeading, tabIndex: -1 }, currentGroup
          ? h('span', { className: cls('group-title'), title: currentGroup.title }, currentGroup.title)
          : localizeLabel(BRAND_NAME)),
        currentRun?.archivedAt && h('span', { className: cls('muted'), title: '恢复工作台后可继续操作' }, '已归档'),
        currentRun && tab === 'conversation' && (standalone || expandedPaneCount > 1 || canManageWindows || showDetachedWindows) &&
          h('div', { className: cls('window-controls') },
          h('div', { role: 'group', 'aria-label': '窗口布局', className: mp('layout') },
          ...PRESETS.map((preset) =>
            iconButton(preset.id === 'single' ? '单窗口布局' : `${preset.label}布局`, () => switchLayout(preset), layoutIcon(h, preset.id), {
              key: preset.id, 'data-layout-preset': preset.id,
              'aria-pressed': multiplePreset.id === preset.id && expandedPaneCount === preset.count,
              disabled: working || workbenchReadOnly || !canManageWindows,
            })))),
        projectControl(),
        currentRun && tab === 'conversation' && showDetachedWindows && h('details', {
          ref: detachedMenu, className: cls('more-tools') + ' ' + cls('detached-windows'),
        },
          h('summary', { className: mp('button'), 'aria-label': '已移出的会话' },
            h('span', null, `已移出 ${detachedRoutes.length}`),
            detachedActiveCount > 0 && h('span', { className: cls('detached-running'), title: '仍在后台运行' }, `运行中 ${detachedActiveCount}`),
            toolIcon('m7 10 5 5 5-5')),
          h('div', { className: mp('popover') + ' ' + cls('detached-menu') },
            h('p', { className: cls('muted') + ' ' + cls('detached-hint') }, '移出的窗口退出广播，运行中的会话会继续。'),
            h('ul', { className: cls('detached-list') }, ...detachedRoutes.map(route => {
              const status = route.releasedWorktree ? '工作树已删除' : route.cleanedAt ? unavailableWorktree : plainLabels[plainRoutePhase(route.phase)]
              return h('li', { key: route.id, 'data-phase': plainRoutePhase(route.phase) },
                h('span', { className: cls('detached-title'), title: route.title }, route.title),
                h('span', { className: cls('detached-status') + ' ' + cls('muted'), role: 'status', 'data-phase': plainRoutePhase(route.phase) }, status),
                !route.cleanedAt && onOpenSession && button('打开', () => onOpenSession(route.sessionId), {
                  'aria-label': `打开 ${route.title}`, title: '在原生会话中打开', disabled: working, className: mp('button') + ' ' + cls('detached-open'),
                }),
                canManageWindows && !route.cleanedAt && button('加回', () => reattachWindow(route), {
                  'aria-label': `加回 ${route.title}`, title: '把这个窗口放回布局', disabled: working || openRoutes.length >= 6,
                  className: mp('button') + ' ' + cls('detached-attach'),
                }))
            }), currentRun.sourceCwd && detachedRoutes.some(route => !route.releasedWorktree && (route.branch || route.quarantinePath)) && h('li', { key: 'cleanup' },
              button('管理工作树…', () => previewProjectCleanup(currentRun.sourceCwd), { disabled: working,
                className: mp('button') + ' ' + mp('popover-action') }))))),
        partialRound && tab === 'conversation' &&
          button('继续准备本轮窗口', () => openNextRound(partialRound.decisionId),
            { 'aria-busy': preparingRound, disabled: working || broadcasting }),
        currentRun && tab === 'conversation' && !focusedView && !currentRound && roundDecisionId &&
          button(currentRun.chatOnly ? '继续多窗口对话' : '在此分支上继续多窗口对话', () => openNextRound(roundDecisionId),
            { 'aria-busy': preparingRound, disabled: working || broadcasting }),
        currentRun && tab === 'conversation' && focusedView && otherPaneCount > 0 &&
          (roundDecisionId && !partialRound && manuallyFocusedDecision !== roundDecisionId && !historicalPane && activePaneId === currentRun.selection?.routeId
            ? button(currentRun.chatOnly || (currentRound && !currentRound.baseCommit)
              ? '继续多窗口对话' : '在此分支上继续多窗口对话', () => openNextRound(roundDecisionId),
              { 'aria-expanded': false, 'aria-busy': preparingRound, disabled: working || broadcasting })
            : button(`显示其他 ${otherPaneCount} 个窗口`, () => restoreWindowLayout(true),
              { 'aria-expanded': false, disabled: working })),
        currentRun && tab === 'results' && button('返回对话', () => {
          if (applicationPreviewRead.current) closeApplicationReview()
          setTab('conversation')
          workbenchHeading.current?.focus({ preventScroll: true })
        }),
        !standalone && button(sourceLabel, onExit, { className: mp('button') + ' ' + cls('source'), title: '返回来源 · ' + sourceLabel }),
      ),
      h('div', { className: mp('toolbar') },
        onWeb && button('网页对话', () => onWeb(runId, { layout, choice: layoutChoice, defaultLayout, focused, manuallyFocusedDecision,
          tab, broadcastId, versions, historicalPane, maximized }), { disabled: working }),
        canPreviewIntegration && button('合入…', () => openIntegration(), {
          disabled: working, 'aria-label': '合入提交到目标分支',
          'aria-description': '选择要合入的窗口和目标分支',
          'aria-expanded': Boolean(integration), title: '合入提交到目标分支',
        }),
        iconButton(groupedHistory ? '工作台列表' : '历史', toggleHistory, toolIcon('M3 11a9 9 0 1 1 2.7 7M3 4v7h7m2-5v6l4 2'),
          { 'aria-expanded': historyOpen, disabled: working }),
        iconButton('设置', () => { if (settingsDraft) closeSettings(); else openSettings() }, toolIcon('M4 7h16M4 17h16M8 4v6m8 4v6'),
          { 'aria-expanded': Boolean(settingsDraft), disabled: working || !settings }),
        toolsTrigger,
        iconButton(maximizeLabel, () => setMaximized((previous) => !previous), maximizeIcon(maximized)),
        iconButton('关闭工作台', () => closeWorkbench(), h('svg', { className: mp('icon'), viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true }, h('path', { d: 'm6 6 12 12M18 6 6 18' })), { disabled: closingWorkbench }),
      ),
      h('div', { className: cls('launch-notice'), 'data-visible': showGitLaunchNotice || undefined },
        h('span', { role: 'status' }, showGitLaunchNotice && '原目录有未提交改动，新窗口不会包含这些改动。'),
        showGitLaunchNotice && button('关闭提示', dismissGitLaunchNotice, {
          className: cls('launch-notice-close'), ref: gitLaunchNoticeClose,
          'aria-label': '关闭未提交改动提示', title: '关闭提示',
        }, toolIcon('m6 6 12 12M18 6 6 18')))),
    settingsDraft && settingsPanel(settingsDraft),
    closeDraftReview && h(SelectionDialog, { title: '保留未发送的草稿？', onClose: () => setCloseDraftReview(false) },
      h('div', { className: cls('dialog-frame') },
        h('header', { className: cls('dialog-header') }, h('h2', null, '保留未发送的草稿？')),
        h('div', { className: cls('dialog-body') },
          h('p', null, '放弃后，未发送的内容会丢失。保留后，下次打开这个工作台时可以继续编辑。')),
        h('footer', { className: cls('dialog-footer') },
          dangerButton('放弃草稿并关闭', () => closeWorkbench('discard'), working),
          dialogButton('保留草稿并关闭', () => closeWorkbench('keep'), working, true)))),
    endComparisonDialog(),
    broadcastHistoryDialog(),
    !workbenchReadOnly && resizeDialog(),
    !workbenchReadOnly && taskAdoptionDialog(),
    !workbenchReadOnly && paneAdoptionDialog(),
    forgetDialog(),
    !workbenchReadOnly && !(commitWindow && commitWindow.runId === runId) && integrationDialog(),
    !workbenchReadOnly && commitWindow && commitWindow.runId === runId && h(WindowCommitDialog, {
      key: commitWindow.route.sessionId, runId, route: commitWindow.route, close: () => setCommitWindow(null),
      completed: () => { setCommitWindow(null); gitRefresh.current?.request(); if (integration) readIntegration(integration) },
    }),
    gitSetupDialog(),
    !workbenchReadOnly && cleanupReview(),
    historyOpen && (groupedHistory ? h('div', { className: cls('group-history') },
      h(WorkbenchGroupList, {
        groups: visibleGroups?.status === 'ready' ? visibleGroups.groups : [], currentId: runId, loading: !visibleGroups,
        error: visibleGroups?.status === 'error' ? visibleGroups.message : undefined, disabled: working,
        onOpenGroup: openGroup,
        onOpenSession: (sessionId: string) => onOpenSession?.(sessionId),
        onOpenSessionMenu: openSessionMenu,
        onOpenGroupMenu: canOpenGroupMenu?.() ? openGroupMenu : undefined,
        onDissolve: dissolveGroup,
        onRename: renameGroup, onNew: () => switchRun(''),
        onForget: requestForgetGroup,
        archiveFilter,
        onArchiveFilter: workbenchArchiving ? setArchiveFilter : undefined,
        onSetArchived: workbenchArchiving ? setGroupArchived : undefined,
      }),
      visibleGroups?.status === 'error' && button('重新加载', reloadGroups, { disabled: working }),
    ) : h('div', { className: cls('history'), 'aria-label': '对比历史' },
      button('新建工作台', () => switchRun(''), { disabled: working }),
      history.length ? h('ul', null, ...history.map((entry) => h('li', { key: entry.id },
        button(entry.question || '空白工作台', () => openHistory(entry), {
          disabled: working, 'aria-current': entry.id === runId ? 'true' : undefined, title: entry.question || undefined }),
        h('span', { className: cls('muted') }, entry.dismissedAt ? '对比已结束' : entry.selectedRouteId === mainlineId ? '已保留主线'
          : entry.selectedRouteId ? '已采纳' : standalone && !entry.question && entry.phase === 'ready' ? '待发送' : runLabel[entry.phase]),
        h('time', { className: cls('muted'), dateTime: entry.createdAt }, new Date(entry.createdAt).toLocaleString()),
        canForgetEntry(entry) && iconButton('删除这次对比记录', () => requestForget(entry),
          toolIcon('M6 6l12 12M18 6L6 18'), { disabled: working, className: cls('history-delete') }),
      ))) : h('div', { className: cls('history-empty') },
        h('p', { className: cls('muted') }, '还没有对比记录')),
    )),
    h('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': true,
      'data-round-progress': showRoundProgress ? true : undefined, className: showRoundProgress ? cls('round-progress') : undefined },
      roundStatus && h('span', null, roundStatus),
      countedRound && h('progress', { max: countedRound.total, value: countedRound.readyCount, 'aria-hidden': true }),
      countedRound && h('span', null, `已就绪 ${countedRound.readyCount}/${countedRound.total} 个窗口`),
      waitingRoundTitles && h('span', null, `等待「${waitingRoundTitles}」完成当前任务或工作树操作。`)),
    currentError && h('div', { role: 'alert', className: mp('alert') }, currentError,
      onOpenSession && draftRecovery?.runId === runId && draftRecovery.message === currentError &&
        button('打开原会话', () => {
          if (onOpenSession(draftRecovery.sessionId) === false) setError('暂时无法打开此窗口的对话。')
        }, { disabled: working }),
      !standalone && !runId && button('重新打开工作台', () => {
        if (prepare && !prepare.worktreeError) void startTaskWorkbench(retryTaskStart.current === 'resume')
        else { autoTask.current = retryTaskStart.current; setReload(value => value + 1) }
      }, { disabled: working }),
      pollError && button('重新查询', () => setReload((value) => value + 1), { disabled: working }),
      standalone && pollError && button('新建工作台', () => switchRun(''), { disabled: working })),
    unconfirmedBroadcast && !broadcasting && button('核对并继续本次广播', () => {
      const attempt = broadcastDrafts.get(broadcastKey)?.attempt
      if (attempt) sendBroadcast(view => submitBroadcast(attempt, view), 'registering')
    }, { disabled: working }),
    broadcastAttention && h('div', { className: cls('workbench-notice') },
      h('span', { role: 'status' }, '有一轮广播待核对。'),
      button('查看本次广播', () => openBroadcastResults(broadcastAttention), { disabled: working })),
    archiveRollbackPending && h('div', { className: cls('workbench-notice') },
      h('span', { role: 'status' }, '部分窗口的归档状态尚未恢复，暂时只能查看对话。'),
      button('重试恢复归档状态', recoverArchiveState, { disabled: working })),
    !workbenchReadOnly && currentRun?.gitSetupRequired && currentRun.phase !== 'cancelled' && !currentRun.dismissedAt && h('div', { className: cls('workbench-notice') },
      h('span', { role: 'status' }, '外援等待 Git 设置'),
      h('div', { className: mp('actions') },
        dialogButton('取消准备', cancelWorkbenchPreparation, working || Boolean(currentRun.preparationCancelRequested)),
        dialogButton(requireWorkbenchWorktrees ? '准备工作树' : '选择如何打开', () => openTaskGitSetup(currentRun), working, true))),
    currentRun?.chatOnly && !currentRun.selection && h('div', { className: cls('workbench-notice') },
      h('span', { role: 'status', className: cls('muted') }, standalone ? '窗口只读 · 共用项目目录' : '外援窗口只读 · 共用项目目录'),
      dialogButton('新建并行修改工作台', () => {
        if (standalone) void startStandalone({ cwd: currentRun.sourceCwd, layout: currentRun.layout ?? 'dual', nativeWorkbench: true }, true)
        else void startTaskWorkbench()
      }, working)),
    !workbenchReadOnly && currentRun?.phase === 'waiting_layout' && h('div', { className: cls('layout-confirm'), role: 'group', 'aria-label': '确认窗口布局' },
      h('div', { className: cls('layout-confirm-head') },
        h('span', { className: cls('layout-confirm-badge'), 'aria-hidden': true },
          h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
            h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }), h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
            h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }), h('rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }))),
        h('div', { className: cls('layout-confirm-heading') },
          h('p', { className: cls('layout-confirm-title') }, '开始前，先确认要开几个窗口'),
          h('p', { className: cls('layout-confirm-subtitle') }, '窗口数包含当前主线。确认后会记住这次的选择。'))),
      h('div', { className: cls('layout-confirm-choices'), role: 'radiogroup', 'aria-label': '窗口布局' },
        TASK_LAYOUT_CHOICES.map(preset =>
          h('button', {
            key: preset.id, type: 'button', role: 'radio', 'aria-checked': layoutConfirmChoice === preset.id,
            'aria-label': `${preset.label}，${preset.count} 个窗口`,
            className: cls('layout-confirm-choice') + (layoutConfirmChoice === preset.id ? ' ' + cls('is-active') : ''),
            disabled: working, onClick: () => setLayoutChoiceOverride({ runId, layout: preset.id }),
          },
            h('span', { className: cls('layout-confirm-choice-icon'), 'aria-hidden': true }, layoutIcon(h, preset.layout)),
            h('span', { className: cls('layout-confirm-choice-label') }, preset.label),
            h('span', { className: cls('layout-confirm-choice-count') }, `${preset.count} 窗`)))),
      h('div', { className: cls('layout-confirm-foot') },
        button('取消本次请求', () => { void mutate(async () => {
          setRun(await call<ComparisonRun>('cancelLayout', { runId }))
          onExit()
        }) }, { disabled: working }),
        button('确认并开始', () => confirmWorkbenchLayout(layoutConfirmChoice), {
          className: mp('button') + ' ' + mp('button--primary') + ' ' + cls('layout-confirm-go'), disabled: working }))),
    !workbenchReadOnly && currentRun?.taskAdoption && !currentRun.taskAdoption.confirmedAt && h('div', { className: cls('batch-line') },
      h('span', { role: 'status' }, '有一次带回主线的交接待核对。'),
      button('核对交接', () => {
        const pending = currentRun.taskAdoption!
        requestTaskAdoptionPreview({runId, routeId: pending.routeId, resultId: pending.resultId}, true)
      }, { disabled: working })),
    currentRun && batchNotice && !currentRun.gitSetupRequired
      && h('div', { className: cls('batch-line') },
      h('span', { role: 'status', className: cls('muted'), title: runLabel[currentRun.phase] },
        currentRun.preparationCancelRequested ? '正在取消准备…'
          : currentRun.phase === 'cancelled' ? runLabel.cancelled : plainLabels[plainRunPhase(currentRun.phase)],
        currentRun.error && ' · ' + currentRun.error),
      currentRun.phase === 'waiting_source' && (currentRun.waitReason || nativeMainlineRoute) && h('span', { className: cls('muted') },
        currentRun.waitReason || '等待官方子任务结束，由主线汇总后再准备外援。'),
      currentRun.phase === 'waiting_source' && currentRun.startFrom === 'latest-completed'
        && !currentRun.waitReason
        && h('span', { className: cls('muted') }, '新增窗口等待主线完成第一个回合。'),
      currentRun.contextPartial && h('span', { className: cls('muted') },
        currentRun.sourceAtSeq === -1 ? '主线尚无完整回合，新增窗口从空白开始。' : '新增窗口使用最近已完成的对话。'
        ),
      attachmentProgress && h('span', { role: 'status' }, `上传附件 ${attachmentProgress.completed}/${attachmentProgress.total}`),
      !workbenchReadOnly && !currentRun.preparationCancelRequested && currentRun.phase === 'waiting_source' &&
        button('取消等待', cancelWorkbenchPreparation, { disabled: working }),
      !workbenchReadOnly && !currentRun.preparationCancelRequested && currentRun.phase === 'preparing' &&
        button('取消准备', cancelWorkbenchPreparation, { disabled: working }),
      !workbenchReadOnly && currentRun.phase === 'needs_attention'
        && button(currentRun.sourceAtSeq === undefined ? (standalone ? '重新准备窗口' : '从当前进度重新准备') : '重新检查',
          async () => {
            if (currentRun.sourceAtSeq === undefined) void mutate(async () => setRun(await call('retry', { runId })))
            else await mutate(async () => setRun(await call('retry', { runId })))
          }, { disabled: working, className: mp('button') + ' ' + mp('button--primary') }),
      !workbenchReadOnly && currentRun.routes.some((route) => route.phase === 'needs-attachments') && !sourceFiles.length
        && h('label', { className: cls('check') }, '选择原附件 ',
          h('input', { type: 'file', multiple: true, 'aria-label': '选择原附件', disabled: working,
            onChange: (event: any) => { void restoreFiles(event.currentTarget.files).catch(failure => setError(errorText(failure))); event.currentTarget.value = '' } })),
    ),
    h('div', { className: cls('conversations'), hidden: tab !== 'conversation' },
      h('div', { className: mp('grid'), 'data-layout': layoutPreset.id, ref: paneGrid, inert: closingWorkbench || undefined,
        style: { '--qask-columns': gridGeometry.columns, '--qask-rows': gridGeometry.rows } },
        showMainline && mainlinePane(),
        !currentRun && standalone && standaloneEmpty(),
        ...(currentRun ? visibleRoutes.map((route) => {
          const isNativeMainline = route.id === nativeMainlineRoute?.id
          const prior = historicalPane?.routeId === route.id
            ? route.priorAttempts?.find((attempt) => attempt.sessionId === historicalPane.sessionId) : undefined
          const attempt = prior ?? route
          const hasConversation = Boolean(attempt.cwd && attempt.sessionId)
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
          const released = Boolean(!prior && route.releasedWorktree)
          const awaitingRoundWorktree = Boolean(!prior && !isNativeMainline && !released && partialRound &&
            !hasPreparedRoundBinding(partialRound, route))
          const cleaned = attempt.cleanedAt ? attempt.purgedAt ? '窗口目录已永久删除' : unavailableWorktree : ''
          const canEditWorktree = !workbenchReadOnly && !historicalPane && !cleaned
          const canSwitch = canEditWorktree && !released && !currentRun.restoration && !route.implementationPreparation
            && !currentRun.dismissedAt && route.id !== mainlineId && !busyRoutes.has(route.phase)
          const hasWorktree = Boolean(route.workspaceSnapshot || isolatedWorktree || route.allocatedWorktree ||
            route.workspace?.mode === 'existing') && route.workspace?.mode !== 'current'
          const paneResult = isNativeMainline ? mainline?.result : route.result ?? route.restoredResult
          const paneBusy = busyRoutes.has(route.phase) || (isNativeMainline && mainlineBusy)
          const panePhase = isNativeMainline && mainline ? mainline.phase : route.phase
          const roundDispatch = replyRound?.dispatches.get(route.id)
          const inReplyRound = !replyRound || Boolean(roundDispatch)
          const replyPhase = roundDispatch?.phase ?? panePhase
          const checkingReply = Boolean(latestDispatch?.pendingReply && !latestDispatch.result)
          const paneStatus = cleaned ? attempt.purgedAt ? '目录已删除' : directWorktreeCleanupOnly ? '目录不可用' : '已回收'
            : prior ? '历史' : checkingReply ? '正在核对文件改动…'
              : (inReplyRound || replyPhase === 'running') ? windowReplyLabel(replyPhase) : undefined
          const returnedToMainline = Boolean(currentRun.taskAdoption?.confirmedAt && currentRun.taskAdoption.routeId === route.id && currentRun.taskAdoption.resultId === paneResult?.id)
          const canUsePane = !paneBusy && !prior && !cleaned && !currentRun.dismissedAt && !workbenchReadOnly && !currentRun.gitSetupRequired && !awaitingRoundWorktree
          const hasCompletedReply = panePhase === 'completed' && paneResult?.status === 'completed' &&
            paneResult.replies.some(reply => reply.trim())
          const adoptedHere = adopted?.id === route.id
          const adoptionStatus = versionedPaneAdoption && !isNativeMainline && !prior
            ? comparisonAdoptionEligibility(currentRun, route, paneResult) : undefined
          const inheritedReply = adoption?.continueInheritedResults && inheritedWorkspaceReplyEnds(route).size > 0
          const canAdoptHere = canUsePane && route.cwd &&
            (replyRound?.singleRequest || !repliesPending || (adoptionStatus && currentRun.selection && !broadcasting && !unconfirmedBroadcast)) &&
            (adoptionStatus ? adoptionStatus === 'eligible' && (hasCompletedReply || inheritedReply)
              : adoptedHere || hasCompletedReply || inheritedReply)
          const canBringBackHere = (canAdoptHere || adoptionStatus === 'adopted') && !released && canUsePane &&
            currentRun.nativeWorkbench && currentRun.entry === 'task' && !isNativeMainline &&
            hasCompletedReply && !returnedToMainline && !mainlineBusy
          const adoptedWindowReady = adoptedHere && canUsePane && Boolean(route.cwd) && !released
          const gitStatus = gitFor(route.sessionId)
          const canMergeAdoptedWindow = adoptedWindowReady && singleMergeRoutes.includes(route) &&
            (canContinueAdoptedIntegration(route) || gitStatus?.includedInTarget !== true || gitStatus.changed > 0)
          const showMergeInHeader = !reviewPaneAdoption && singleConversation && canMergeAdoptedWindow
          const onMainlineCheckout = standalone && currentRun.mergeTarget?.cwd === route.cwd &&
            currentRun.mergeTarget?.branch === route.branch
          const paneMenuActions: PaneMenuAction[] = []
          const paneMenuButton: typeof windowMenuButton = (label, action, props) => {
            if (!nativePaneMenu) return windowMenuButton(label, action, props)
            if (!working && !props?.disabled) paneMenuActions.push({ label, run: action })
            return null
          }
          const routeReceipt = prior ? undefined : pendingMergeReceipts.find(receipt =>
            (receipt.continuationSource?.routeId ?? ('routeId' in receipt ? receipt.routeId : undefined)) === route.id)
          const mergeAction = !workbenchReadOnly && !prior && (conflictHandoff?.runId === runId && conflictHandoff.sessionId === route.sessionId
            ? paneMenuButton('重新预检合并', () => readIntegration({ ...conflictHandoff,
              continuationResultId: conflictHandoff.continuationResultId && (route.result?.status === 'completed' ? route.result.id : conflictHandoff.continuationResultId) }),
            { disabled: working || paneBusy })
            : reviewPaneAdoption && canMergeAdoptedWindow && adoptionStatus !== 'eligible'
              ? paneMenuButton('合入主线', () => openIntegration(route, true), { disabled: working })
              : !showMergeInHeader && singleMergeButton(route, paneMenuButton))
          const canPrepareWorktree = !workbenchReadOnly && standalone && currentRun.chatOnly && !route.implementationEnabled &&
            adopted?.id === route.id && !prior && !cleaned && !released
          const showRemovePane = canManageWindows && openRoutes.length > 1 && !route.detachedAt && !prior
          const detachBlocked = removalBlockedReason(route)
          const deliveryDetail = uploadErrors[route.id] || route.error
          const canUploadAttachments = !workbenchReadOnly && route.phase === 'needs-attachments' && sourceFiles.length > 0
          const canResumeRequest = !workbenchReadOnly && !currentRun.dismissedAt && recoverable && route.cwd
          const canViewBroadcast = !currentRun.dismissedAt && recoverable && !compactModelRequest
          const preparationNotice = !cleaned && !released && !hasConversation && (prior || !deliveryDetail)
            ? !prior && (route.phase === 'pending' || route.phase === 'preparing') ? '准备窗口…'
              : !prior && route.phase === 'cancelled' ? '此窗口的准备已取消。' : '此窗口没有可打开的会话。'
            : undefined
          const showDelivery = cleaned || preparationNotice || !prior && !released && (deliveryDetail || canUploadAttachments || canResumeRequest || canViewBroadcast)
          const canRetryPane = !workbenchReadOnly && !prior && !cleaned && !released && !currentRun.dismissedAt &&
            !currentRun.gitSetupRequired && !currentRun.preparationCancelRequested && (!recoverable || !route.cwd) &&
            (!currentRun.nativeWorkbench || !route.cwd && !isNativeMainline) &&
            (retryable.has(route.phase) || route.phase === 'pending' && currentRun.phase === 'needs_attention' && currentRun.sourceAtSeq !== undefined)
          const paneMenuFallback = [mergeAction,
            canMergeAdoptedWindow && canBringBackHere && paneMenuButton(bringBackLabel, () => requestAdoption(route, paneResult?.id)),
            !workbenchReadOnly && routeReceipt && paneMenuButton('查看对话接续', () => showMergeContinuation(routeReceipt)),
            canPrepareWorktree && paneMenuButton('准备工作树', () => prepareSelectedWorktree(route), { disabled: working || paneBusy }),
            canRetryPane && !showDelivery && retryRoute(route, paneMenuButton),
          ].filter(Boolean)
          const openPaneActions = paneMenuActions.length ? (event: any) => {
            const keyboard = event.type === 'keydown'
            if (keyboard && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
            const area = keyboard ? event.currentTarget.getBoundingClientRect() : null
            const point = area ? { x: area.left + 8, y: area.bottom } : { x: event.clientX, y: event.clientY }
            if (openPaneMenu?.(paneMenuActions, point)) { event.preventDefault(); event.stopPropagation() }
          } : undefined
          const drop = paneOrderDrag?.target
          const orderEdge = drop?.id === route.id ? `${drop.after ? 'after' : 'before'}-${drop.inline ? 'inline' : 'block'}` : undefined
          return h('article', { key: route.id, 'aria-label': route.title, tabIndex: -1,
          'data-adopted': adoptedHere && !prior || undefined,
          'data-pane-order-id': route.id, 'data-pane-order-edge': orderEdge,
          'data-pane-order-moving': paneOrderDrag?.id === route.id || undefined,
          className: mp('pane'), hidden: layout === 'single' && activePaneId !== route.id,
          ...paneInteraction(route.id, () => setFocused(route.id)),
          ref: (element: any) => { if (element) panes.current.set(route.id, element); else panes.current.delete(route.id) } },
        h('header', { className: mp('pane-header'), 'data-pane-sortable': canOrderWindows || undefined,
          onContextMenu: openPaneActions, onKeyDown: openPaneActions,
          tabIndex: openPaneActions && !canOrderWindows ? 0 : undefined,
          'aria-keyshortcuts': openPaneActions ? 'Shift+F10' : undefined,
          title: openPaneActions ? '右键查看窗口操作' : undefined },
          !workbenchReadOnly && !singleConversation && !historicalPane && h('input', { type: 'checkbox', className: mp('checkbox'), checked: selectedIds.includes(route.id),
            disabled: working || broadcasting || Boolean(unconfirmedBroadcast) || !recipients.some((entry) => entry.id === route.id),
            'aria-label': `选中 ${route.title} 作为广播对象`,
            onChange: (event: any) => setRecipient(route.id, event.currentTarget.checked) }),
          h('h2', { className: mp('pane-title'), title: isNativeMainline ? sourceTitle || mainline?.title || sourceLabel : undefined,
            'aria-description': adoptedHere && !prior ? '已采纳' : undefined }, route.title),
          paneOrderHandle(route),
          h(ComparisonWorktreeControl, { key: prior?.sessionId ?? route.id, id: 'route-' + route.id + '-' + attempt.sessionId,
            title: route.title, cwd: attempt.cwd, worktreeDirectory: prior ? undefined : route.repoRoot,
            branch: attempt.branch, gitStatus: gitStatusFor(attempt.sessionId),
            kind: route.id === mainlineId ? 'mainline' : attempt.cwd === currentRun.sourceCwd ? 'shared' : hasWorktree ? 'isolated' : 'directory',
            historical: Boolean(prior), cleanedAt: attempt.cleanedAt, purgedAt: attempt.purgedAt, released,
            selection: prior ? undefined : route.workspace,
            projectDirectory: currentRun.sourceCwd, currentAllowed: true,
            currentReadOnly: true, busy: working,
            readOptions: readProjectWorktrees,
            readGitStatus: !prior && route.cwd && !route.cleanedAt && !route.detachedAt && !route.releasedWorktree
              ? (signal: AbortSignal) => readWorktreeGitStatus(route, signal) : undefined,
            readOptionsScope: JSON.stringify([currentRun.id, route.sessionId, route.attempt, route.cwd, route.repoRoot, route.branch]),
            onCreate: !canSwitch && canEditWorktree && !released && !currentRun.dismissedAt ? createProjectWorktree : undefined,
            onCommit: !workbenchReadOnly && !prior && !isNativeMainline && !currentRun.dismissedAt && !paneBusy &&
              canCommitWindow(route) ? () => setCommitWindow({runId: currentRun.id, route}) : undefined,
            onDelete: canEditWorktree ? previewWorktreeDeletion : undefined,
            onChoose: canSwitch ? (workspace: ComparisonWorkspaceChoice) => updateRouteWorkspace(route.id, 'set', {workspace}) : undefined,
            onBranch: canSwitch && hasWorktree && route.repoRoot !== currentRun.mergeTarget?.cwd && !route.observedWorkspace
              ? (branch: string) => updateRouteWorkspace(route.id, 'branch', {branch}) : undefined,
            retry: canSwitch ? route.workspaceTransition?.choice : undefined,
            onCancelSwitch: () => updateRouteWorkspace(route.id, 'cancel'),
            observedDirectory: prior ? undefined : route.observedWorkspace?.cwd,
            onSettings: () => openSettings('worktree') }),
          h('div', { className: cls('pane-actions') },
            // Permission is shown as a fact, not a setting: the sandbox that is actually
            // in effect, so the user never mistakes a read-only window for a writable one.
            currentRun.entry === 'task' && !isNativeMainline && route.cwd &&
              h('span', { className: cls('pane-permission'), role: 'status',
                'aria-label': `${route.title} 的权限`, title: '这个窗口实际生效的写入权限' },
                route.permissionMode ? permissionLabel[route.permissionMode] ?? route.permissionMode : undefined),
            reviewPaneAdoption && adoptedHere && !prior && !canAdoptHere ? h('span', { className: cls('pane-status'), role: 'status' }, '已采纳')
              : adoptionStatus === 'old' && !cleaned && (hasCompletedReply || inheritedReply) ? h('span', { className: cls('pane-status'), role: 'status',
                title: '继续对话，完成新回复后可以采纳。' }, '本轮未采纳')
              : !reviewPaneAdoption && singleConversation && adoptedWindowReady ? showMergeInHeader ? button('合入主线…', () => openIntegration(route, true), {
              className: mp('button') + ' ' + cls('pane-decision'), disabled: working, 'aria-haspopup': 'dialog',
              'aria-label': `合入主线 · ${route.title}`, title: '预览此窗口合入主线的改动',
            }) : !canBringBackHere && h('span', { className: cls('pane-status'), role: 'status' }, onMainlineCheckout ? '已在主线' : '已采纳')
              : (canAdoptHere || (!reviewPaneAdoption && adoptedWindowReady)) ? button('采纳', () => adoptPane(route, paneResult), {
              className: mp('button') + ' ' + cls('pane-decision'), disabled: working,
              'aria-label': `采纳 · ${route.title}`, 'aria-pressed': reviewPaneAdoption ? undefined : adoptedHere,
              'aria-haspopup': reviewPaneAdoption ? 'dialog' : undefined,
              title: reviewPaneAdoption ? '确认采纳及其他窗口的处理方式' : released ? '重建工作树后采纳'
                : adoptedHere ? '已采纳，点击放大此窗口' : continueHereHint,
            }) : released && canUsePane ? button('重建', () => resumeReleasedRoute(route), {
              className: mp('button') + ' ' + cls('pane-decision'), disabled: working,
              'aria-label': `重建工作树 · ${route.title}`, title: '从原分支重建工作树，接着此对话继续',
            }, paneDecisionText('重建工作树')) : paneStatus && h('span', { className: cls('pane-status'), role: 'status', 'data-phase': replyPhase,
                title: implementation && adopted?.id === route.id ? '已请求启动实施团队。' : (roundDispatch?.error || route.error || paneStatus) },
                paneStatus),
            reviewPaneAdoption && adoptedHere && !prior && !workbenchReadOnly && pendingAdoptionCleanup?.routeId === route.id &&
              button('核对剩余清理', () => openAdoptionCleanupRecovery(route, pendingAdoptionCleanup), {
                disabled: working, 'aria-haspopup': 'dialog', className: mp('button') + ' ' + cls('pane-decision'),
              }),
            canBringBackHere && !canMergeAdoptedWindow && button(bringBackLabel, () => requestAdoption(route, paneResult?.id), {
              className: mp('button') + ' ' + cls('pane-decision'), disabled: working,
              'aria-label': `${bringBackLabel} · ${route.title}`, title: bringBackHint,
            }, paneDecisionText(bringBackLabel)),
            isNativeMainline && h(ChildTasks, { tasks: mainline?.children ?? prepare?.source.children ?? [],
              known: mainline?.childrenKnown ?? prepare?.source.childrenKnown }),
            !workbenchReadOnly && !cleaned && !prior && (cancellable || (!latestDispatch && ['pending', 'needs-attachments'].includes(route.phase))) && route.sessionId
              && iconButton('取消待发 · ' + route.title, () => {
              void mutate(async () => setRun(await call('cancel', { runId, routeId: route.id, dispatchId: latestDispatch?.id })))
            }, toolIcon('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM6 18 18 6'), { disabled: working }),
            paneMenuFallback.length > 0 &&
              h('details', { className: cls('more-tools') + ' ' + cls('window-menu'), onToggle: (event: any) => {
                const menu = event.currentTarget as HTMLDetailsElement
                if (menu.open) {
                  if (windowMenu.current && windowMenu.current !== menu) windowMenu.current.open = false
                  windowMenu.current = menu
                } else if (windowMenu.current === menu) windowMenu.current = null
              } }, h('summary', { className: mp('button') + ' ' + mp('button--icon'), 'aria-label': '窗口操作 · ' + route.title, title: '窗口操作' },
                toolIcon('M5 12h.01M12 12h.01M19 12h.01')),
              h('div', { className: mp('popover') }, ...paneMenuFallback)),
            paneViewButton(route.id, route.title),
            showRemovePane && iconButton('移出此窗口 · ' + route.title, () => detachWindow(route),
              toolIcon('M6 6l12 12M18 6 6 18'), { disabled: working || Boolean(detachBlocked),
                'aria-haspopup': 'dialog', title: adoptedHere ? '先采纳其他窗口，再移出此窗口' : detachBlocked || '移出此窗口' }),
          ),
        ),
        adopting?.routeId === route.id && h('div', { className: mp('delivery') },
          h('span', { role: 'status' }, '此窗口已有新进度，采纳后将从当前会话继续。'),
          button('按当前进度继续',
            () => adoptPane(route), { disabled: working || paneBusy }),
          button('取消', () => setAdopting(null), { disabled: working })),
        showDelivery && h('div', { className: mp('delivery') },
          cleaned && h('span', { role: 'status' }, cleaned),
          preparationNotice && h('span', { role: 'status' }, preparationNotice),
          ...(prior || cleaned ? [] : [
          deliveryDetail && h('span', { className: mp('delivery-detail'),
            title: deliveryDetail }, compactModelRequest && missingModel ? '请选择模型' : deliveryDetail),
          canUploadAttachments && button('上传附件', () => {
            seenUploads.current.add(route.sessionId)
            void mutate(() => uploadRoute(currentRun, route, sourceFiles))
          }, { disabled: working, 'aria-label': '上传附件给 ' + route.title }),
          canResumeRequest && button('继续本次请求', () => retryBroadcast(route, latestDispatch), { disabled: working || broadcasting, 'aria-label': '继续本次请求 · ' + route.title }),
          canViewBroadcast && button('查看本次广播', () => { setBroadcastId(latestDispatch.broadcastId!); setTab('results') }),
          canRetryPane && retryRoute(route),
          ]),
        ),
        !prior && route.implementationPreparationHistory?.length && h('details', { className: cls('retained-preparations') },
          h('summary', null, '上次准备的目录'),
          ...route.implementationPreparationHistory.filter(previous => previous.allocated).map(previous =>
            h('div', { key: previous.attempt }, h('code', null, previous.allocated!.path),
              openWorkspaceDirectory && button('打开目录', () => {
                void openWorkspaceDirectory(previous.allocated!.path).catch(failure => setError(errorText(failure)))
              }, { disabled: working, 'aria-label': '打开上次准备的目录 ' + previous.allocated!.path })))),
        !prior && tab === 'conversation' && (resultStatus || (isNativeMainline && taskCleanupRetry))
          && activePaneId === route.id && h('p', { className: cls('mainline-notice'), role: 'status' }, resultStatus || '采纳的结果已带回主线，未选窗口尚未删完。',
            isNativeMainline && taskCleanupRetry && dialogButton('重试删除', () => confirmTaskAdoption(taskCleanupRetry, true), working)),
        !prior && tab === 'conversation' && conflictHandoff?.runId === runId && conflictHandoff.sessionId === attempt.sessionId && conflictHandoff.prompt &&
          h('details', null, h('summary', null, '冲突任务'), h('pre', null, conflictHandoff.prompt)),
        isApplicationPane && tab === 'conversation' && applicationStatus(attempt.sessionId),
        prior && h('div', { className: cls('mainline-notice') },
          h('span', { role: 'status' }, '正在查看旧会话。'),
          button('返回当前窗口', () => route.cleanedAt ? setHistoricalPane(null) : openRoute(route), { disabled: working })),
        !cleaned && hasConversation && h('div', { className: mp('conversation') },
          h(NativeConversation, { sessionId: attempt.sessionId, SessionProvider, renderFactorySlot, nativeLinkSidebar,
            ...(isNativeMainline ? { fallback: button('打开原对话', onExit) } : {}),
            historyOnly: Boolean(prior) || released || awaitingRoundWorktree || workbenchReadOnly || (preparingToolQuestion && !isNativeMainline),
            onReady: !workbenchReadOnly && !prior && !released && !awaitingRoundWorktree && (!preparingToolQuestion || isNativeMainline)
              ? onApplicationDraftReady(attempt.sessionId) : undefined,
            layoutManaged: standalone && Boolean(currentRun.layout),
            taskModelManaged: currentRun.entry === 'task' && !isNativeMainline })),
        awaitingRoundWorktree && !cleaned && h('p', { className: cls('muted'), role: 'status' }, '本轮工作树准备好后即可继续输入。',
          paneBusy && onOpenSession && button('打开原会话', () => onOpenSession(route.sessionId), { disabled: working })),
        released && !cleaned && h('div', { className: cls('released-worktree') },
          h('span', null, workbenchReadOnly || currentRun.dismissedAt ? '此窗口的工作树已清理。'
            : '工作树已清理。重建后可继续原对话。'),
          canUsePane && button('重建并继续', () => resumeReleasedRoute(route), { disabled: working,
            className: mp('button') + ' ' + mp('button--primary'), 'aria-label': `重建并继续 · ${route.title}` }),
          worktreeResumeErrors[route.id] && h('div', { role: 'alert' }, worktreeResumeErrors[route.id])),
          )
        }) : []),
        currentRun && !paneCount && h('div', { className: mp('empty') },
          h('p', null, '此工作台没有打开的窗口'), button('查看结果', () => setTab('results'))),
      ),
      composerAvailable && (composerCollapsed
        ? h('footer', { className: mp('footer') + ' ' + cls('composer-collapsed') },
            button(`展开广播栏 · 发给 ${recipients.length} 个窗口`, toggleComposer,
              { className: cls('composer-expand'), 'aria-expanded': false,
                title: '展开底部广播栏，给多个窗口发同一条消息' },
              [toolIcon('m7 14 5-5 5 5'), `展开广播栏 · 发给 ${recipients.length} 个窗口`]))
        : h('footer', { className: mp('footer') },
            h(WorkbenchBroadcastComposer, { key: broadcastKey, draftKey: broadcastKey,
              busy: working || broadcastDraftLocked(broadcast), recipients, selectedPaneIds: selectedIds, attachmentProgress,
              sendBlocked: preparingWindows ? '窗口准备完成后可以广播' : broadcasting ? '上一条广播仍在发送' : undefined,
              audienceLabel: hasMainline ? '新增窗口' : undefined,
              onCollapse: toggleComposer,
              compare,
              onOpenBroadcastHistory: recentBatch ? () => setBroadcastHistoryOpen(true) : undefined,
              onSelectRecipient: setRecipient,
              onTextChange: (text: string) => editBroadcast({ text }),
              onFilesChange: (files: BroadcastFile[]) => editBroadcast({ files }),
              onSend: follow,
            }))),
    ),
    currentRun && tab === 'results' && h('div', { className: cls('results') },
      h('header', { className: cls('results-heading') },
        h('div', { className: cls('results-toolbar') },
          h('h2', { ref: resultHeading, tabIndex: -1, title: resultTitle }, resultTitle),
          (standalone || supportsEndCleanup) && currentRun.dismissedAt && h('span', { role: 'status', className: cls('muted') }, '对比已结束'),
          canReviewEndedCleanup && button(endedCleanupLabel, requestEndComparison, {
            disabled: working, 'aria-haspopup': 'dialog',
          })),
        standalone && h('div', { className: cls('result-context') + ' ' + cls('muted') },
          h('span', null, '独立工作台'),
          currentRun.baseCommit && h('span', null, '组合原起点 ', h('code', { title: currentRun.baseCommit }, currentRun.baseCommit.slice(0, 10))),
          currentRun.testCommand && h('span', null, '验收 ', h('code', null, currentRun.testCommand)),
          currentRun.attachments.length > 0 && h('span', { title: currentRun.attachments.map((file) => file.name).join('、') }, `${currentRun.attachments.length} 个附件`)),
        nativeMainlineRoute && currentRun.baseCommit && h('div', { className: cls('result-context') + ' ' + cls('muted') },
          h('span', null, '组合原起点 ', h('code', { title: currentRun.baseCommit }, currentRun.baseCommit.slice(0, 10))),
          currentRun.testCommand && h('span', null, '验收 ', h('code', null, currentRun.testCommand))),
        (batches.length > 0 || missingBatch) && h('label', { className: cls('result-batches') }, '广播记录',
          select('广播记录', selectedBatch?.id ?? broadcastId ?? '', openBroadcastResults,
            [...(missingBatch ? [option(broadcastId!, '找不到这轮广播')] : []), ...batches.map((batch, index) => option(batch.id,
            `${index === 0 ? '最新一轮' : new Date(batch.createdAt).toLocaleString()} · ${(batch.question || '附件广播').slice(0, 60)}`)),
            option('', '各窗口最新结果')], working)),
        !explicitWorkbenchActions && !workbenchReadOnly && shouldRemindCleanup(currentRun) && h('p', { className: cls('muted') }, '本次对比已完成，可在「清理工作树」预览未采纳的工作树。'),
        !workbenchReadOnly && applicationStatus(),
        mergeReceipt(currentRun.merges?.at(-1), !workbenchReadOnly),
        mergeReceipt(currentRun.integrations?.at(-1), !workbenchReadOnly),
        pendingMergeReceipt && pendingMergeReceipt.id !== currentRun.merges?.at(-1)?.id &&
          pendingMergeReceipt.id !== currentRun.integrations?.at(-1)?.id && mergeReceipt(pendingMergeReceipt, !workbenchReadOnly),
        olderMergeReceipts.length > 0 && h('details', { className: cls('git-merge-preview') },
          h('summary', null, '更早的合入记录'),
          ...olderMergeReceipts.map(receipt => h('div', { key: receipt.id },
            h('time', { className: cls('muted'), dateTime: 'at' in receipt ? receipt.at : receipt.startedAt },
              new Date('at' in receipt ? receipt.at : receipt.startedAt).toLocaleString()),
            mergeReceipt(receipt, false)))),
        (resultStatus || taskCleanupRetry) && h('p', { role: 'status' }, resultStatus || '采纳的结果已带回主线，未选窗口尚未删完。',
          taskCleanupRetry?.target.runId === runId && dialogButton('重试删除', () => confirmTaskAdoption(taskCleanupRetry, true), working)),
      ),
      !workbenchReadOnly && applicationReview(),
      nextStepBar(),
      diffMatrix(),
      h('div', { ref: resultGrid, tabIndex: -1, className: cls('result-grid'),
        style: { '--comparison-columns': resultPreset.columns } },
        mainlineCard(),
        ...resultRows.map(({ route, isNativeMainline, evidence, batchDispatch, mainlineReference, version, currentProgress, displayedPhase }) => {
          const adoptedResult = adopted?.id === route.id ? currentRun.selection?.resultId : undefined
          const appliedResult = currentRun.appliedResult?.routeId === route.id ? currentRun.appliedResult.resultId : undefined
          const currentBatchTarget = !workbenchReadOnly && batchDispatch && !route.cleanedAt && !currentRun.dismissedAt &&
            route.dispatches.some(dispatch => dispatch.id === batchDispatch.id)
          const canResendBatchTarget = currentBatchTarget && !route.detachedAt && !batchDispatch.result && !batchDispatch.pendingReply && resendableBroadcast.has(batchDispatch.phase)
          const target = version && !version.pending ? { runId, routeId: route.id, resultId: version.result.id } : undefined
          const versionCwd = version ? version.cwd : route.cwd
          const removed = version?.cleanedAt ?? (!version ? route.cleanedAt : undefined)
          const purged = version?.purgedAt ?? (!version ? route.purgedAt : undefined)
          const canOpenVersion = !removed && (versionCwd || (version && version.sessionId !== route.sessionId))
          const review = application?.target.routeId === route.id && application.target.resultId === target?.resultId ? application : null
          const applied = appliedResult && appliedResult === target?.resultId
          const resultModel = version?.result.model || (route.model && modelLabel(route.model))
          const waitingForReply = batchDispatch && !version && busyRoutes.has(batchDispatch.phase)
          const canContinue = !workbenchReadOnly && !currentRun.dismissedAt && !removed && !route.cleanedAt && !route.detachedAt && route.cwd && version && !version.pending
            && version.sessionId === route.sessionId
          const incomplete = version?.result.status !== 'completed'
          const returnedToMainline = Boolean(currentRun.taskAdoption?.confirmedAt && currentRun.taskAdoption.routeId === route.id && currentRun.taskAdoption.resultId === version?.result.id)
          const adoptionStatus = versionedPaneAdoption && !isNativeMainline && version && !version.pending
            ? comparisonAdoptionEligibility(currentRun, route, version.result) : undefined
          const canAdoptCard = canContinue && !incomplete && !busyRoutes.has(route.phase) &&
            (!adoptionStatus || (adoptionStatus === 'eligible' && route.phase === 'completed'))
          const canBringBackCard = (canAdoptCard || (canContinue && adoptionStatus === 'adopted' && !busyRoutes.has(route.phase))) &&
            currentRun.nativeWorkbench && currentRun.entry === 'task' && !isNativeMainline && !route.releasedWorktree &&
            !returnedToMainline && !mainlineBusy && version?.result.replies.some(reply => reply.trim())
          const continueLabel = canAdoptCard ? '采纳' : adoptionStatus || route.releasedWorktree || incomplete ? continueHere() : returnedToMainline || (isNativeMainline && mainlineSelected) ? '回到主线继续'
            : adoptedResult !== version?.result.id ? adoptionLabel(currentRun, route) : continueHere()
          const continueHint = continueLabel === bringBackToMainline() ? bringBackHint : (continueLabel === continueHere() || canAdoptCard) ? continueHereHint : ''
          const canBringBack = !workbenchReadOnly && (legacyTask || currentRun.entry !== 'task') && !currentRun.mergeTarget &&
            !isNativeMainline && !route.detachedAt && route.id !== firstWindow?.id && Boolean(applicationDestination) &&
            !currentRun.dismissedAt && !removed && !route.releasedWorktree && !version?.pending
          const canApplyChanges = canBringBack && version && target && hasApplicableChanges(version.result)
          const canBringAdvice = canBringBack && !canApplyChanges && appendNativeDraft && version?.result.replies.some(reply => reply.trim())
          const sessionToView = version?.sessionId ?? route.sessionId
          const canViewSavedConversation = Boolean(supportsEndCleanup && currentRun.dismissedAt && removed && onOpenSession && sessionToView)
          const canViewConversation = !selectedBatch && !route.detachedAt && (canOpenVersion || removed)
          const canMergeThis = singleMergeRoutes.includes(route) && !removed && !version?.pending && (!selectedBatch || version) &&
            (!version || version.result.id === route.result?.id)
          const canOpenVersionCard = canViewSavedConversation || canViewConversation || Boolean(selectedBatch && !removed && !route.detachedAt)
          const hasResultActions = (canApplyChanges && !applied) || canBringAdvice || canOpenVersionCard || canMergeThis || adopted?.id === route.id
          return h('article', { className: cls('result-card'), key: route.id,
            'aria-label': isNativeMainline ? '主线的结果' : `${route.title} 的结果`,
            'data-selected': Boolean(applied || (isNativeMainline && mainlineSelected) || (adoptedResult && adoptedResult === target?.resultId)) || undefined },
            h('header', { className: cls('result-card-heading') },
              h('h3', { title: isNativeMainline ? sourceTitle || mainline?.title || sourceLabel : undefined }, mainlineReference ? '主线参考' : route.title),
              returnedToMainline ? h('span', { className: cls('adopted') }, '已带回主线')
                : applied ? h('span', { className: cls('adopted') }, `已带回${applicationLabel}`)
                : isNativeMainline && mainlineSelected ? h('span', { className: cls('adopted') }, '已保留')
                : adoptionStatus === 'old' ? h('span', { className: cls('muted') }, '本轮未采纳')
                  : adoptedResult === target?.resultId && adoptedResult && h('span', { className: cls('adopted') }, '已采纳')),
            (resultModel || (displayedPhase && !waitingForReply) || route.detachedAt) && h('div', { className: cls('result-meta') },
              resultModel && h('span', { className: cls('result-model'), title: resultModel }, resultModel),
              displayedPhase && !waitingForReply && h('span', { className: cls('result-status'), 'data-phase': displayedPhase,
                title: routeLabel[displayedPhase] }, plainLabels[plainRoutePhase(displayedPhase)]),
              route.detachedAt && h('span', { className: cls('muted') }, '已移出')),
            isNativeMainline && h(ChildTasks, { tasks: mainline?.children ?? prepare?.source.children ?? [],
              known: mainline?.childrenKnown ?? prepare?.source.childrenKnown }),
            (selectedBatch ? batchDispatch?.error : route.error) && h('p', { className: cls('muted') },
              selectedBatch ? batchDispatch?.error : route.error),
            currentBatchTarget && !batchDispatch.result && !batchDispatch.pendingReply && h('div', { className: mp('actions') },
              canResendBatchTarget && button(batchDispatch.phase === 'uncertain' ? '核对并补发此窗口' : '补发此窗口',
                () => retryBroadcast(route, batchDispatch), { disabled: working || broadcasting, 'aria-label': `补发本次广播 · ${route.title}` }),
              cancellableBroadcast.has(batchDispatch.phase) && button('取消本次待发', () => {
                void mutate(async () => setRun(await call('cancel', { runId, routeId: route.id, dispatchId: batchDispatch.id })))
              }, { disabled: working, 'aria-label': `取消本次待发 · ${route.title}` }),
              retryAttachmentTarget === batchDispatch.id && currentRun.broadcasts?.find(batch => batch.id === batchDispatch.broadcastId)?.attachments?.some(file => !file.sha256)
                && h('p', { className: cls('muted') }, '旧记录无法校验附件内容，请确认选择的是当时的原文件。'),
              retryAttachmentTarget === batchDispatch.id && h('label', null, '重新选择原附件 ',
                h('input', { type: 'file', multiple: true, disabled: working || broadcasting, 'aria-label': `重新选择原附件 · ${route.title}`,
                  onChange: (event: any) => {
                    const files = event.currentTarget.files as ArrayLike<BroadcastFile['file']>
                    if (files.length) retryBroadcast(route, batchDispatch, files)
                    event.currentTarget.value = ''
                  } }))),
            removed && h('p', { className: cls('muted') }, purged ? '窗口目录已永久删除。'
              : directWorktreeCleanupOnly ? '原工作树不可用。' : '窗口目录已回收，可在清理预览中查看。'),
            !selectedBatch && evidence.length > 1 && version && select(`${route.title} 的结果版本`, version.result.id,
              (id) => {
                setVersions((previous) => ({ ...previous, [route.id]: id }))
                if (application?.target.routeId === route.id) setApplication(null)
              },
              evidence.map(({ result, question }) => option(result.id,
                `${new Date(result.createdAt).toLocaleString()} · ${question ?? result.status}${result.id === adoptedResult ? ' · 已采纳版本' : ''}${result.id === appliedResult ? ' · 已带回' + applicationLabel : ''}`)), working),
            !selectedBatch && version?.question && version.question !== currentRun.question && h('p', { className: cls('reply') }, version.question),
            version?.mode === 'steer' && h('p', { className: cls('muted') }, '包含本轮引导'),
            currentProgress && version && h('p', { className: cls('muted') }, '本轮仍在进行，下面是上次完成的结果。'),
            version && h(ResultOverview, { result: version.result, pending: version.pending }),
            version ? h(EvidenceCard, { latest: mainlineReference ? mainline?.result : route.result, result: version.result,
              collapseReply: Boolean(selectedBatch), pending: version.pending })
              : h('p', { className: cls('muted') + ' ' + cls('result-empty') },
                batchDispatch ? waitingForReply ? '等待本轮回复' : '本轮没有已保存的结果'
                  : isNativeMainline && selectedBatch ? '本轮没有主线参考'
                    : selectedBatch ? '未参与本轮广播' : busyRoutes.has(route.phase) ? '等待此窗口的结果' : '此窗口没有已保存的结果'),
            (canOpenVersion || removed) && h('div', { className: mp('actions') + ' ' + cls('result-decision') },
              canContinue && button(continueLabel, () => {
                if (canAdoptCard) {
                  if (legacyTask) { requestAdoption(route, version.result.id); return }
                  if (adoptionStatus) { adoptPane(route, version.result); return }
                  if (!route.releasedWorktree && !isNativeMainline && adopted?.id !== route.id &&
                      version.result.id !== (route.result ?? route.restoredResult)?.id) {
                    if (reviewPaneAdoption) openPaneAdoption(route, version.result.id)
                    else void mutate(async () => { await choose(route, version.result.id) })
                  }
                  else adoptPane(route)
                  return
                }
                if (route.releasedWorktree) { resumeReleasedRoute(route); return }
                if (adoptionStatus) { openRoute(route, true, version); return }
                if (incomplete) { openRoute(route, true, version); return }
                if (returnedToMainline) { openMainline(true); return }
                if (isNativeMainline && !mainlineSelected) { requestAdoption(route); return }
                if (version.result.id !== adoptedResult && !isNativeMainline) { requestAdoption(route, version.result.id); return }
                setSelected([route.id])
                openRoute(route, true, version)
              }, { disabled: working, title: continueHint || undefined, 'aria-description': continueHint || undefined,
                'data-result-adoption': canAdoptCard || canBringBackCard || undefined,
                'aria-pressed': canAdoptCard ? currentRun.selection?.routeId === route.id : undefined,
                'aria-label': `${continueLabel} · ${route.title}`, className: mp('button') + ' ' + mp('button--primary') }),
              canBringBackCard && button(bringBackLabel, () => requestAdoption(route, version.result.id), {
                disabled: working, 'data-result-adoption': true,
                'aria-label': `${bringBackLabel} · ${route.title}`, title: bringBackHint, 'aria-description': bringBackHint }),
              route.detachedAt && onOpenSession && button('打开会话', () => onOpenSession(route.sessionId), { disabled: working }),
              adopting?.routeId === route.id && h('div', { className: cls('continue-current'), role: 'group', 'aria-label': '窗口已有新进度' },
                h('span', null, '此结果之后已有新进度。'),
                button('按当前进度继续',
                  () => adoptPane(route), { disabled: working }),
                button('取消', () => setAdopting(null), { disabled: working })),
            ),
            (versionCwd || hasResultActions || route.instruction) && h('details', { className: cls('result-actions') },
              h('summary', { 'aria-label': `${route.title} 的更多结果操作` }, '更多'),
              route.instruction && h('details', null,
                h('summary', null, '分工要求'), h('p', { className: cls('reply') }, route.instruction)),
              versionCwd && h('details', { className: cls('route-directory') + ' ' + cls('muted') },
                h('summary', null, '窗口目录'), h('p', null, h('code', null, versionCwd))),
              hasResultActions && h('div', { className: mp('actions') },
                canMergeThis && singleMergeButton(route),
                canApplyChanges && target && !applied && button(review ? '重新预览' : `预览并带回${applicationLabel}`, () => previewApplication(target), {
                  disabled: working, 'aria-expanded': Boolean(review),
                }),
                canBringAdvice && version
                  && button(`把建议带回${applicationLabel}`, () => bringAdvice(route, version.result), { disabled: working }),
                canOpenVersionCard && button('查看对话', () => {
                  if (canViewSavedConversation) {
                    if (onOpenSession?.(sessionToView) === false) setResultStatus('暂时无法打开此窗口的对话。')
                  } else openRoute(route, true, version)
                }, { 'aria-label': '打开 ' + route.title, disabled: Boolean(removed && !canViewSavedConversation),
                  title: canViewSavedConversation ? '打开已保存的原生对话'
                    : removed ? purged ? '窗口目录已永久删除' : unavailableWorktree : undefined }),
                !workbenchReadOnly && adopted?.id === route.id && button(isNativeMainline ? '撤销保留' : '撤销采纳', unselect, { disabled: working })),
            ),
          )
        }),
      ),
    ),
    )
  }
}

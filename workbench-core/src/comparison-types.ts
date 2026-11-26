/** Shared wire values for the native-session comparison workflow. */
import type { LayoutPresetId, TaskLayoutChoice } from './layout.js'
import type { WorktreeDiff } from './broadcast-results.js'
import type { TestEvidence } from './test-evidence.js'
import type { WorkbenchGitState } from './comparison-git-setup.js'

export interface ComparisonModel { provider: string; model: string; reasoningEffort?: string }
export type ComparisonLayoutModels = Partial<Record<LayoutPresetId, Array<ComparisonModel | null>>>
export interface ComparisonLayoutModelChange { layout: LayoutPresetId; index: number; model: ComparisonModel | null }
export interface ComparisonProject { path: string; name: string }
export type ComparisonWorkspaceChoice = {mode: 'current'} | {mode: 'existing'; path: string}
  | {mode: 'create'; baseRef?: string; branch?: string; directoryName?: string}
export interface ComparisonSlot { title: string; model: ComparisonModel; instruction: string; workspace?: ComparisonWorkspaceChoice }
export type ComparisonStandaloneSlot = Omit<ComparisonSlot, 'model'> & { model?: ComparisonModel }
export type ComparisonMode = 'plan' | 'trial'
export interface ComparisonPreset { id: string; name: string; mode: ComparisonMode; slots: ComparisonSlot[]; testCommand?: string }
export interface ComparisonWorktreePreferences {
  location: 'managed' | 'adjacent' | 'custom'
  directory?: string
  nameTemplate: string
  branchPrefix: string
}
export interface ComparisonSettings {
  automatic: 'manual' | 'explicit' | 'proactive'
  defaultPresetId: string
  presets: ComparisonPreset[]
  stopOthersOnSelect: boolean
  standaloneCwd?: string
  standalonePresetId?: string
  taskPresetId?: string
  taskWindowCount?: number
  startupBehavior?: 'preset' | 'resume'
  defaultStartFrom?: 'after-team' | 'latest-completed'
  defaultLayout?: 'auto' | 'single' | 'dual' | 'triple' | 'quad' | 'hexa'
  layoutModels?: ComparisonLayoutModels
  collapseUnselected?: boolean
  remindWorktreeCleanup?: boolean
  standaloneWorktree?: 'current' | 'create'
  agentAutoLayout?: 'ask' | 'direct'
  worktree?: ComparisonWorktreePreferences
}
export interface ComparisonAttachment { name: string; type: string; size: number; sha256?: string }
export type ComparisonTest = TestEvidence
export interface ComparisonResult {
  workspaceBaseline?: unknown
  id: string; createdAt: string; replies: string[]; tests: ComparisonTest[]
  status: 'completed' | 'failed' | 'interrupted'
  model?: string; patch?: string; files?: string[]; truncated?: boolean; note?: string
  roundDiff?: WorktreeDiff
  endSeq?: number; snapshotId?: string; snapshot?: unknown; sharedTurn?: boolean
  /** Native ingress for the request this completed reply answers, including earlier queue admission. */
  adoptionRequest?: { seq: number; time?: number }
}
export interface ComparisonChild {
  sessionId: string; title?: string; status: string; active: boolean; parentSessionId?: string; lastEventSeq?: number
  lastTurnStartAt?: number; lastTurnEndAt?: number
}
export interface ComparisonMainline {
  sessionId: string; title: string; cwd: string; model?: ComparisonModel; branch?: string
  phase: 'running' | 'queued' | 'idle' | 'completed' | 'failed' | 'interrupted' | 'unavailable'
  children: ComparisonChild[]; childrenKnown: boolean
  result?: ComparisonResult; results?: ComparisonResult[]; note?: string; evidenceKey?: string
}
export type ComparisonRoutePhase = 'idle' | 'pending' | 'preparing' | 'needs-attachments' | 'not-sent' | 'queued' | 'sent' | 'steered' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled' | 'uncertain'
export interface ComparisonBroadcast {
  id: string; question: string; mode: 'queue' | 'steer'; routeIds: string[]; createdAt: string
  attachments?: ComparisonAttachment[]
  mainlineResultId?: string
  selectionDecisionId?: string
}
export interface ComparisonBroadcastSubmission {
  clientRequestId?: string
  routeIds: string[]; text: string; mode?: 'queue' | 'steer'; attachments?: ComparisonAttachment[]
  attachmentReceipts?: Record<string, string[]>
  uploadErrors?: Record<string, string>
}
export interface ComparisonDispatch {
  id: string; question: string; text: string; requestId: string; mode: 'queue' | 'steer'
  broadcastId?: string
  cancelledBeforeAdmission?: boolean
  admissionCancelRequested?: boolean
  phase: ComparisonRoutePhase; createdAt: string; uncertainSince?: string; error?: string; result?: ComparisonResult
  origin?: 'native'; initial?: boolean; hasAttachments?: boolean; effectiveText?: string
  nativeMessageId?: string; nativeAtSeq?: number
  purpose?: 'implementation'
  implementationDecisionId?: string
}
export const unfinishedComparisonPhases: ReadonlySet<ComparisonRoutePhase> = new Set([
  'pending', 'preparing', 'needs-attachments', 'queued', 'sent', 'steered', 'running', 'uncertain',
])
export function canCancelComparisonDispatch(dispatch: ComparisonDispatch): boolean {
  return dispatch.origin !== 'native' && !dispatch.result && dispatch.phase !== 'running' &&
    (dispatch.phase === 'not-sent' || unfinishedComparisonPhases.has(dispatch.phase))
}

export interface ComparisonWorktreeAllocation {
  path: string; branch: string; linked?: {
    repoRoot: string; repositoryIdentity: string; commit: string; ready?: true; directoryIdentity?: string
  }
  /** Ref first created by this allocation. Rebasing the checkout onto another ref gives no ownership of that ref. */
  createdBranch?: string
}
export interface RetainedComparisonWorktree {
  id: string; routeId: string; title: string; sessionId: string; path: string; cwd: string
  allocation?: ComparisonWorktreeAllocation
  snapshotId?: string; routeKey?: string; sourceRoot?: string
  quarantinePath?: string; recyclePending?: true; purgedAt?: string
  cleanupArchivedSessionIds?: string[]
  purgedBranchCommit?: string
  purgedBranchRemoved?: true
  purgeIntent?: {quarantinePath: string; fingerprint: string; startedAt: string; branchCommit?: string}
  directDeleteIntent?: {fingerprint: string; branchCommit?: string}
  directDeleteFingerprint?: string
  directoryReleased?: true
}
export interface ProjectComparisonWorktree extends RetainedComparisonWorktree {
  runId: string; projectCwd: string; retainedBranch?: string
}
export interface ComparisonRoute {
  id: string; title: string; model?: ComparisonModel; instruction: string
  detachedAt?: string
  additionRequestId?: string
  layoutModelSlot?: {layout: LayoutPresetId; index: number}
  layoutModelSince?: number
  taskMode?: ComparisonMode
  permissionMode?: import('./host.js').ComparisonNativeObservation['permissionMode']
  sessionId: string; cwd?: string; branch?: string; repoRoot?: string
  observedWorkspace?: {cwd: string; repoRoot: string}
  workspace?: ComparisonWorkspaceChoice
  workspaceReadOnly?: true
  workspaceSnapshot?: unknown
  allocatedWorktree?: ComparisonWorktreeAllocation
  /** Paths written by older versions. Ownership must be verified before cleanup. */
  previousManagedWorktrees?: string[]
  releasedWorktree?: {path: string; branch?: string; commit: string; repositoryIdentity: string;
    durableRepositoryIdentity?: string; durableDirectoryIdentity?: string;
    pending?: true; fingerprint?: string; directoryIdentity?: string; sessionIds?: string[]}
  pendingWorkspace?: {choice: ComparisonWorkspaceChoice; attempt: number; model?: ComparisonModel | null; allocated?: ComparisonWorktreeAllocation}
  workspaceTransition?: {
    choice: ComparisonWorkspaceChoice; sourceSessionId: string; sourceCwd: string; atSeq: number;
    attempt: number; model?: ComparisonModel; allocated?: ComparisonWorktreeAllocation
    destinationCwd?: string; created?: true
  }
  workspaceAttempt?: number
  inheritedThroughSeq?: number
  implementationPreparation?: {decisionId: string; fromSessionId: string; atSeq: number; model: ComparisonModel;
    snapshot: unknown; attempt: number; allocated?: ComparisonRoute['allocatedWorktree']}
  implementationPreparationHistory?: Array<NonNullable<ComparisonRoute['implementationPreparation']>>
  phase: ComparisonRoutePhase; error?: string; attempt: number; implementationEnabled?: boolean
  dispatches: ComparisonDispatch[]; result?: ComparisonResult
  restoredResult?: ComparisonResult
  cleanedAt?: string
  quarantinePath?: string
  cleanupArchivedSessionIds?: string[]
  detachedCleanupFingerprint?: string
  cleanupBranchNotice?: string
  purgedBranchCommit?: string
  purgedBranchRemoved?: true
  purgedAt?: string
  purgeIntent?: {quarantinePath: string; fingerprint: string; startedAt: string; deleteBranch?: string; branchCommit?: string}
  directDeleteIntent?: {path: string; fingerprint?: string; branchCommit?: string}
  directDeleteFingerprint?: string
  priorAttempts?: Array<{sessionId: string; cwd?: string; branch?: string; workspace?: ComparisonWorkspaceChoice;
    workspaceSnapshot?: unknown; result?: ComparisonResult; dispatches?: ComparisonDispatch[]; restoredResult?: ComparisonResult;
    cleanedAt?: string; purgedAt?: string}>
}
export interface ComparisonSelection {
  routeId: string; resultId?: string; selectedAt: string; priorSessionId: string
  continuedFromCurrent?: boolean
  decisionId?: string
  sessionId?: string
  priorDecision?: {runId: string; decisionId: string}
  /** Last observed native event in each participating session at the adoption. */
  replyBoundaries?: Array<{sessionId: string; seq: number}>
}
export interface ComparisonMainlineVerification {
  status: 'pending' | 'passed' | 'failed'
  command?: string
  sourceAtSeq: number
  version?: {head: string; contentFingerprint: string}
  evidence?: ComparisonTest
  verifiedAt?: string
  endSeq?: number
  note?: string
}
export interface ComparisonApplicationIntent {
  routeId: string; resultId: string; startedAt: string; sourceAtSeq: number; gitFingerprint: string
  targetSessionId?: string
  previousContinuation?: {runId: string; routeId: string; sessionId: string; decisionId?: string}
  uncertain?: boolean
}
export interface ComparisonAppliedResult {
  routeId: string; resultId: string; appliedAt: string; verification?: ComparisonMainlineVerification
  targetSessionId?: string
}
export interface ComparisonMergeIntegration {
  targetBranch: string
  targetCwd: string
  decisionId?: string
}

interface ComparisonMergeContinuation {
  sourceSessionId: string; attempt: number; atSeq: number; model?: ComparisonModel; completedAt?: string
  decisionId?: string
  historyFingerprint?: string
  targetHead?: string
  sessionId?: string
}

interface ComparisonMergeContinuationSource {
  routeId: string; sessionId: string; attempt: number; cwd: string; branch?: string; head: string; resultId?: string
}

export interface ComparisonMergeRecord {
  id: string; routeId: string; resultId?: string; decisionId: string; fingerprint: string
  source: {cwd: string; branch?: string; head: string}
  target: {cwd: string; branch?: string; head: string}
  targetSessionId?: string
  startedAt: string; appliedAt?: string
  status: 'applying' | 'applied' | 'uncertain'
  verification?: ComparisonMainlineVerification
  targetChanged?: boolean
  warning?: string
  continueInTarget?: true
  continuationSource?: ComparisonMergeContinuationSource
  continuation?: ComparisonMergeContinuation
}
export interface ComparisonIntegrationRecord {
  fingerprint?: string
  id: string
  at: string
  target: {cwd: string; branch?: string; head: string}
  before: string
  after: string
  sources: Array<{routeId: string; label: string; commit: string; included?: true;
    worktree?: {path: string; cwd: string; branch: string; sessionId: string; attempt: number}}>
  targetSessionId?: string
  verification?: ComparisonMainlineVerification
  targetChanged?: boolean
  warning?: string
  continueInTarget?: true
  continuationSource?: ComparisonMergeContinuationSource
  continuation?: ComparisonMergeContinuation
  decisionId?: string
}
export interface WorkbenchSessionDeletion {
  sessionId: string
  revision: string
  parentSessionId?: string
}
export interface ComparisonRun {
  entry?: 'standalone' | 'task'
  nativeWorkbench?: true
  gitLaunch?: true
  gitSetupRequired?: true
  chatOnly?: true
  gitWarning?: string
  mergeTarget?: {cwd: string; branch?: string; repositoryIdentity: string}
  merges?: ComparisonMergeRecord[]
  /** Each successful multi-window integration (several branches folded into the mainline at once). */
  integrationIntents?: ComparisonIntegrationRecord[]
  integrations?: ComparisonIntegrationRecord[]
  layout?: LayoutPresetId
  /** Display order only. Route membership and the layout's model slots retain their own order. */
  windowOrder?: string[]
  workbenchName?: string
  archivedAt?: string
  /** Native sessions actually archived by the most recent group archive. */
  workbenchArchivedSessionIds?: string[]
  /** Members also shown as native sidebar rows after an individual restore. */
  workbenchStandaloneSessionIds?: string[]
  /** Write-ahead log of native changes to reverse if the group transition did not commit. */
  workbenchArchiveRollback?: string[]
  workbenchDeletion?: WorkbenchSessionDeletion[]
  /** An explicitly closed, unsent workbench still being kept for its draft or resources. */
  keepClosedDraft?: true
  conversationStarted?: boolean
  workbenchSourceSeq?: number
  id: string; taskId: string; sourceSessionId: string; sourceCwd: string; createdAt: string; updatedAt: string
  sourceAtSeq?: number; sourceTurnStartSeq?: number; trigger: 'manual' | 'tool'; triggerKey?: string
  sourceToolCallId?: string; manualSourceRetry?: boolean
  phase: 'waiting_source' | 'waiting_layout' | 'preparing' | 'running' | 'ready' | 'needs_attention' | 'cancelled'
  /** Set while an agent-opened workbench waits for the user to confirm its layout. */
  waitingLayout?: true
  /** Proposed total window count while awaiting the user's confirmation. */
  pendingLayout?: TaskLayoutChoice
  question: string; mode: ComparisonMode; presetId?: string; testCommand?: string; attachments: ComparisonAttachment[]
  includeUntracked: string[]; snapshot?: unknown; snapshotId?: string; baseCommit?: string
  routes: ComparisonRoute[]; selection?: ComparisonSelection; error?: string; parentRunId?: string
  retainedWorktrees?: RetainedComparisonWorktree[]
  broadcasts?: ComparisonBroadcast[]
  previousTaskAdoption?: ComparisonRun['taskAdoption']
  taskAdoptionRevision?: string
  taskAdoption?: {routeId: string; resultId: string; fingerprint: string; requestId: string; text: string;
    kind: 'text' | 'code'; startedAt: string; sourceAtSeq?: number; targetBranch?: string; deliveryAttemptedAt?: string; contextAttemptedAt?: string; gitFingerprint?: string; codeAppliedAt?: string;
    continuationAtStart?: ComparisonApplicationIntent['previousContinuation'] | null
    targetVersion?: {head?: string; contentFingerprint: string}; confirmedAt?: string;
    cleanup?: TaskAdoptionCleanupPreview & {removed?: string[]; deletedSessionIds?: string[]; deletingSessionIds?: string[]; completedAt?: string}}
  applicationIntent?: ComparisonApplicationIntent
  appliedResult?: ComparisonAppliedResult
  selectionHistory?: Array<ComparisonSelection & {revokedAt?: string}>
  restoration?: {resultId: string; createWorktree?: true}
  startFrom?: 'latest-completed' | 'after-current' | 'after-team'
  waitingChildren?: Array<{sessionId: string; parentSessionId?: string; baselineSeq?: number; priorTurnEndAt?: number; mustAdvance?: boolean}>
  sourceRequestSeq?: number
  waitReason?: string
  waitStartedAt?: string
  contextPartial?: boolean
  snapshotCapturedAt?: string
  mainline?: ComparisonMainline
  worktree?: ComparisonWorktreePreferences
  dismissedAt?: string
  stopOthersOnSelect?: boolean
  collapseUnselected?: boolean
  remindWorktreeCleanup?: boolean
}

export function orderedWorkbenchWindowIds(windowOrder: string[] | undefined, windowIds: string[]): string[] {
  const remaining = new Set(windowIds)
  const ordered = windowOrder?.filter(id => remaining.delete(id)) ?? []
  return [...ordered, ...remaining]
}

export function hasWorkbenchConversation(run: ComparisonRun): boolean {
  if (run.conversationStarted === true) return true
  return run.routes.some(route => {
    // The source already had a transcript before this workbench opened.
    if (route.sessionId === run.sourceSessionId) {
      return route.dispatches.some(dispatch => dispatch.result &&
        (dispatch.origin !== 'native' || dispatch.createdAt >= run.createdAt))
    }
    return route.result || route.restoredResult || route.dispatches.some(dispatch => dispatch.result) ||
      route.priorAttempts?.some(attempt => attempt.result || attempt.restoredResult ||
        attempt.dispatches?.some(dispatch => dispatch.result))
  })
}

export function inheritedWorkspaceReplyEnds(route: ComparisonRoute): Set<number> {
  const ends = new Set<number>()
  const boundary = route.inheritedThroughSeq
  if (boundary === undefined || route.workspaceAttempt !== route.attempt || route.phase !== 'idle' ||
      route.workspaceTransition || route.pendingWorkspace || route.observedWorkspace ||
      route.result || route.restoredResult || route.dispatches.length) return ends
  for (const attempt of route.priorAttempts ?? []) {
    for (const result of [attempt.result, attempt.restoredResult, ...(attempt.dispatches ?? []).map(dispatch => dispatch.result)]) {
      if (result?.status === 'completed' && result.endSeq !== undefined && result.endSeq <= boundary &&
          result.replies.some(reply => reply.trim())) ends.add(result.endSeq)
    }
  }
  return ends
}

export function comparisonAdoptionEligibility(run: ComparisonRun, route: ComparisonRoute,
  result = route.result ?? route.restoredResult): 'eligible' | 'adopted' | 'old' | 'unavailable' {
  const selection = run.selection
  if (selection?.routeId === route.id && (!result || result.id === selection.resultId)) return 'adopted'
  if (!result) {
    return inheritedWorkspaceReplyEnds(route).size ? selection ? 'old' : 'eligible' : 'unavailable'
  }
  if (result.status !== 'completed' || !result.replies.some(reply => reply.trim())) return 'unavailable'
  if (result.id !== (route.result ?? route.restoredResult)?.id) return selection ? 'old' : 'unavailable'
  if (!selection) return 'eligible'
  const request = result.adoptionRequest
  if (!request || !Number.isSafeInteger(request.seq) || request.seq <= (route.inheritedThroughSeq ?? -1)) return 'old'
  const cutoff = selection.replyBoundaries?.find(boundary => boundary.sessionId === route.sessionId)
  const selectedAt = Date.parse(selection.selectedAt)
  if (!cutoff) return request.time !== undefined && request.time > selectedAt ? 'eligible' : 'old'
  return request.seq > cutoff.seq && (request.time === undefined || request.time >= selectedAt) ? 'eligible' : 'old'
}

export function hasWorkbenchCleanupRecovery(run: ComparisonRun): boolean {
  return run.routes.some(route => !route.purgedAt && Boolean(route.quarantinePath || route.cleanedAt ||
    route.purgeIntent || route.directDeleteIntent || route.cleanupArchivedSessionIds)) ||
    Boolean(run.retainedWorktrees?.some(worktree => !worktree.purgedAt &&
      (worktree.quarantinePath || worktree.recyclePending || worktree.purgeIntent || worktree.directDeleteIntent ||
        worktree.cleanupArchivedSessionIds?.length)))
}

export function hasRetainedWorktrees(run: ComparisonRun): boolean {
  return Boolean(run.retainedWorktrees?.some(worktree => !worktree.purgedAt) ||
    run.routes.some(route => route.previousManagedWorktrees?.length))
}

export interface WorkbenchMember {
  sessionId: string
  title: string
  archived?: true
  unavailable?: true
  createdByWorkbench?: true
  showSeparately?: true
}
export type WorkbenchArchiveFilter = 'active' | 'archived' | 'all'

export interface ReleasedWorkbenchSession {
  sessionIds: string[]
  runId: string
  routeId: string
  sourceSessionId: string
  sourceCwd: string
  entry: 'standalone' | 'task'
}

export interface WorkbenchGroup {
  id: string
  entry: 'standalone' | 'task'
  nativeWorkbench?: true
  sourceSessionId: string
  sourceCwd: string
  workspaceId?: string
  layout?: LayoutPresetId
  createdAt: string
  updatedAt: string
  phase: ComparisonRun['phase']
  dismissedAt?: string
  archivedAt?: string
  selectedRouteId?: string
  canForget?: boolean
  hasConversation?: true
  pendingPreparation?: true
  deletionPending?: true
  title: string
  members: WorkbenchMember[]
}
export interface ComparisonSummary {
  entry?: 'standalone' | 'task'
  nativeWorkbench?: true
  layout?: LayoutPresetId
  id: string; sourceSessionId: string; question: string; createdAt: string; phase: ComparisonRun['phase']; selectedRouteId?: string
  sourceCwd?: string
  dismissedAt?: string
  canForget?: boolean
}
export interface ComparisonPrepare {
  nativeWorkbench?: true
  git?: WorkbenchGitState
  source: {sessionId: string; cwd: string; active: boolean; model?: ComparisonModel; branch?: string;
    children?: ComparisonChild[]; childrenKnown?: boolean; latestCompletedSeq?: number | null}
  settings: ComparisonSettings
  models: Array<ComparisonModel & {name?: string}>
  capabilities: {plan: boolean; trial: boolean; reason?: string}
  code?: {repoRoot: string; head: string; dirty: boolean; untracked: string[]; fingerprint: string}
  codeError?: string
  worktrees?: Array<{path: string; branch: string; inUse?: string}>
  workspaceRequired?: boolean
  workspaceOrigin?: 'context' | 'recent' | 'selected'
}
export interface ComparisonStart {
  clientRequestId?: string
  nativeWorkbench?: true
  resumeExisting?: true
  requireGitChoice?: true
  windowCount?: number
  sourceSessionId: string; question: string; presetId?: string; mode?: ComparisonMode; slots?: ComparisonSlot[]
  attachments?: ComparisonAttachment[]; includeUntracked?: string[]; expectedFingerprint?: string; testCommand?: string
  startFrom?: 'latest-completed' | 'after-current' | 'after-team'
}

export interface ComparisonStandaloneStart {
  clientRequestId: string; cwd?: string; presetId?: string; mode?: ComparisonMode; slots?: ComparisonStandaloneSlot[]
  nativeWorkbench?: true
  requireGitChoice?: true
  chatOnly?: true
  layout?: LayoutPresetId
  contextSessionId?: string
  includeUntracked?: string[]; expectedFingerprint?: string; testCommand?: string
}

export interface ComparisonCleanupItem {
  routeId: string; sessionId: string; path: string; bytes: number; files: number; dirty: boolean
  worktreeId?: string; title?: string
  canRemove: boolean; reason?: string; fingerprint?: string; quarantinePath?: string
  purgedAt?: string; canRestore?: boolean; canPurge?: boolean
  purgePending?: boolean
  branch?: string; canDeleteBranch?: boolean; branchFingerprint?: string; branchReason?: string
  sessions?: Array<{sessionId: string; archived: boolean}>
}
export interface ComparisonCleanupPreview { fingerprint: string; items: ComparisonCleanupItem[]; worktreeId?: string }
export interface ComparisonDismissCleanupItem {
  routeId: string; worktreeId?: string; title: string; path: string; branch?: string
  canRemove: boolean; reason?: string; fingerprint?: string
  canDeleteBranch?: boolean; branchFingerprint?: string; unmergedCommits?: number; branchReason?: string
  directoryRemoved?: boolean; branchDeleted?: boolean
}
export interface ComparisonDismissCleanupResult {
  routeId: string; path: string; branch?: string; directoryRemoved: boolean; branchDeleted?: boolean; reason?: string
}
export interface ProjectCleanupItem extends ComparisonCleanupItem {
  id: string; runId?: string; state: 'detached' | 'retained' | 'recycled' | 'git'
}
export interface ProjectCleanupPreview { items: ProjectCleanupItem[]; notice?: string; deletedBranch?: string }

export function worktreeDeletionNotice(items: ReadonlyArray<Pick<ComparisonCleanupItem, 'branch'>>): string {
  const branches = [...new Set(items.flatMap(item => item.branch ? [item.branch] : []))]
  return `已永久删除 ${items.length} 棵工作树。` + (branches.length ? `已保留分支 ${branches.join('、')}。` : '')
}

export interface TaskAdoptionCleanupItem extends ComparisonCleanupItem {
  title: string
  deleteWorktree: boolean
  sessionRevisions: Array<{sessionId: string; title?: string; revision: string}>
}
export interface TaskAdoptionCleanupPreview {fingerprint: string; items: TaskAdoptionCleanupItem[]}

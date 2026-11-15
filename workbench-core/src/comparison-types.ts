/** Shared wire values for the native-session comparison workflow. */
import type { LayoutPresetId } from './layout.js'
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
  workspaceSource?: 'context' | 'ask' | 'fixed' | 'recent'
  fixedWorkspace?: string
  defaultStartFrom?: 'after-team' | 'latest-completed'
  defaultLayout?: 'auto' | 'single' | 'dual' | 'triple' | 'quad' | 'hexa'
  layoutModels?: ComparisonLayoutModels
  collapseUnselected?: boolean
  remindWorktreeCleanup?: boolean
  standaloneWorktree?: 'current' | 'create'
  startMaximized?: boolean
  worktree?: ComparisonWorktreePreferences
}
export interface ComparisonAttachment { name: string; type: string; size: number; sha256?: string }
export type ComparisonTest = TestEvidence
export interface ComparisonResult {
  id: string; createdAt: string; replies: string[]; tests: ComparisonTest[]
  status: 'completed' | 'failed' | 'interrupted'
  model?: string; patch?: string; files?: string[]; truncated?: boolean; note?: string
  roundDiff?: WorktreeDiff
  endSeq?: number; snapshotId?: string; snapshot?: unknown; sharedTurn?: boolean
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
  phase: ComparisonRoutePhase; createdAt: string; error?: string; result?: ComparisonResult
  origin?: 'native'; initial?: boolean; hasAttachments?: boolean; effectiveText?: string
  nativeMessageId?: string; nativeAtSeq?: number
  purpose?: 'implementation'
  implementationDecisionId?: string
}
export interface ComparisonRoute {
  id: string; title: string; model?: ComparisonModel; instruction: string
  detachedAt?: string
  additionRequestId?: string
  layoutModelSlot?: {layout: LayoutPresetId; index: number}
  layoutModelSince?: number
  taskMode?: ComparisonMode
  sessionId: string; cwd?: string; branch?: string; repoRoot?: string
  workspace?: ComparisonWorkspaceChoice
  workspaceSnapshot?: unknown
  allocatedWorktree?: {path: string; branch: string; linked?: {
    repoRoot: string; repositoryIdentity: string; commit: string; ready?: true; directoryIdentity?: string
  }}
  pendingWorkspace?: {choice: ComparisonWorkspaceChoice; attempt: number; model?: ComparisonModel | null; allocated?: {path: string; branch: string}}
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
  purgedAt?: string
  purgeIntent?: {quarantinePath: string; fingerprint: string; startedAt: string}
  directDeleteIntent?: {path: string}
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
export interface ComparisonMergeRecord {
  id: string; routeId: string; resultId?: string; decisionId: string; fingerprint: string
  source: {cwd: string; branch?: string; head: string}
  target: {cwd: string; branch?: string; head: string}
  targetSessionId?: string
  startedAt: string; appliedAt?: string
  status: 'applying' | 'applied' | 'uncertain'
  verification?: ComparisonMainlineVerification
  targetChanged?: boolean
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
  layout?: LayoutPresetId
  workbenchName?: string
  conversationStarted?: boolean
  workbenchSourceSeq?: number
  id: string; taskId: string; sourceSessionId: string; sourceCwd: string; createdAt: string; updatedAt: string
  sourceAtSeq?: number; sourceTurnStartSeq?: number; trigger: 'manual' | 'tool'; triggerKey?: string
  sourceToolCallId?: string; manualSourceRetry?: boolean
  phase: 'waiting_source' | 'preparing' | 'running' | 'ready' | 'needs_attention' | 'cancelled'
  question: string; mode: ComparisonMode; presetId?: string; testCommand?: string; attachments: ComparisonAttachment[]
  includeUntracked: string[]; snapshot?: unknown; snapshotId?: string; baseCommit?: string
  routes: ComparisonRoute[]; selection?: ComparisonSelection; error?: string; parentRunId?: string
  broadcasts?: ComparisonBroadcast[]
  taskAdoption?: {routeId: string; resultId: string; fingerprint: string; requestId: string; text: string;
    kind: 'text' | 'code'; startedAt: string; sourceAtSeq?: number; targetBranch?: string; deliveryAttemptedAt?: string; contextAttemptedAt?: string; gitFingerprint?: string; codeAppliedAt?: string;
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

export interface WorkbenchMember {
  sessionId: string
  title: string
  unavailable?: true
  createdByWorkbench?: true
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
  hasConversation?: true
  pendingPreparation?: true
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
  worktrees?: Array<{path: string; branch: string}>
  workspaceRequired?: boolean
  workspaceOrigin?: 'context' | 'fixed' | 'recent' | 'selected'
}
export interface ComparisonStart {
  clientRequestId?: string
  nativeWorkbench?: true
  resumeExisting?: true
  requireGitChoice?: true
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
  canRemove: boolean; reason?: string; fingerprint?: string; quarantinePath?: string
  purgedAt?: string; canRestore?: boolean; canPurge?: boolean
  purgePending?: boolean
  sessions?: Array<{sessionId: string; archived: boolean}>
}
export interface ComparisonCleanupPreview { fingerprint: string; items: ComparisonCleanupItem[] }

export interface TaskAdoptionCleanupItem extends ComparisonCleanupItem {
  title: string
  deleteWorktree: boolean
  sessionRevisions: Array<{sessionId: string; title?: string; revision: string}>
}
export interface TaskAdoptionCleanupPreview {fingerprint: string; items: TaskAdoptionCleanupItem[]}

import { directCleanupKey, windowCleanupId, retainedCleanupId, gitCleanupPrefix, gitCleanupId, scopedCheckoutFingerprint,
  recheckedBranchOnlyFingerprint, projectCleanupScope, inProjectCleanup, type DirectCleanupSelection, type DismissCleanupSelection,
  type IntegrationAlternativeScope, type AdoptionAlternativeScope, type CleanupAlternativeScope,
} from './comparison-cleanup-scope.js'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { inspectManagedRoute, inspectQuarantinedRoute, cleanupManagedRoute, restoreManagedRoute, purgeManagedRoute, findQuarantinedRoute,
  findManagedRouteProvenance, assertManagedRouteUnused, type ManagedRouteTarget } from './comparison-cleanup.js'
import { inspectLinkedRoute, findQuarantinedLinkedRoute, cleanupLinkedRoute, restoreLinkedRoute, purgeLinkedRoute, removeLinkedRoute,
  inspectLinkedBranch, inspectLinkedWorktreeBranch, inspectUnattachedLinkedBranch, inspectMergedWorktreeBranch, deleteMergedWorktreeBranch,
  createDismissBranchCheckoutCheck, inspectDismissBranch, deleteDismissBranch } from './comparison-linked-cleanup.js'
import { BRAND_NAME } from './brand.js'
import { comparisonPreferences, defaultWorktreePreferences } from './comparison-settings.js'
import { ComparisonStore, ComparisonSnapshotUnavailableError, readSnapshotReference, storedSnapshotId, type ComparisonDatabase, type ReleasedGitCheckout,
  type WorktreeRelease } from './comparison-store.js'
import { ComparisonProcessCoordination } from './comparison-store-lock.js'
import { exclusiveWorkbenchMembers, removeSessionFromComparisons, removeWorkbenchConversation, runReferencesSession, sessionWorkDirectories, workbenchDeletionScope } from './session-removal.js'
import { forgetPanesSession, panesSessionRemovalImpact } from './store.js'
import { latestSafeBoundary, validateBoundary } from './native-events.js'
import type { ComparisonNative, ComparisonNativeEvent, ComparisonNativeObservation, WorkbenchHostPort } from './host.js'
import { ADOPTION_CONTEXT_RECORD } from './host.js'
import { assertCommittedWorkbenchCompatibility, assertCommittedWorkbenchDirectory, captureCommittedComparisonSnapshot, captureComparisonSnapshot, captureResultSnapshot, compareSnapshots, comparisonRouteLayoutPath,
  comparisonRouteLocation, comparisonStorageGit, comparisonStorageRoot, comparisonWorktreeName, inspectSnapshotSource,
  materializeComparisonSnapshot, readComparisonRepositoryIdentity, type ComparisonSnapshot } from './comparison-snapshot.js'
import { assertReservedNamedWorktree, createNamedWorktree, ensureReservedNamedWorktree, gitWorktreeBranch, gitWorktreeHead, gitWorktreeRoot,
  listLocalBranches, listWorktrees, recreateReleasedWorktree, reserveNamedWorktree, switchLocalBranch } from './worktree.js'
import { createGitWorktreeRemovalLookup, gitWorktreeChooserEntries, inspectGitWorktreeRemoval, removeGitWorktree } from './git-worktree-removal.js'
import { runGitText } from './safe-git.js'
import { durableWorktreeDirectoryIdentity, matchesReleasedWorktreeRepository, matchesRenumberedWorktreeDirectory,
  readWorktreeRepositoryEvidence } from './worktree-identity.js'
import { applyWindowCommit, previewWindowCommit } from './comparison-window-commit.js'
import { comparisonGitStatus } from './comparison-git-status.js'
import { inspectWorkbenchGit, previewInitialGitCommit, createInitialGitCommit, type WorkbenchGitState } from './comparison-git-setup.js'
import { applyIntegration as applyIntegrationGit, integrationBranchContains, isExactMergeTarget, readMergedCheckoutHead,
  previewIntegration as previewIntegrationGit, type IntegrationPreview } from './comparison-git-merge.js'
import { broadcastMessageMatches, contentText, readBroadcastProgress, readNativeWorktreeDiff, type WorktreeDiff } from './broadcast-results.js'
import { previewComparisonApplication, applyComparisonApplication, checkComparisonApplication, withTargetWorktreeLock } from './comparison-apply.js'
import { LAYOUT_PRESET_LIST, TASK_LAYOUT_CHOICES, type LayoutPresetId } from './layout.js'
import { adoptionRoundCandidates, adoptionRoundReady, comparisonAdoptionRoundProgress, hasPreparedRoundBinding, isNativeMainline,
  canCancelComparisonDispatch, unfinishedComparisonPhases as unfinished, hasRetainedWorktrees, hasWorkbenchConversation,
  comparisonAdoptionEligibility, inheritedWorkspaceReplyEnds, orderedWorkbenchWindowIds, worktreeDeletionNotice } from './comparison-types.js'
import { verifiedTestStatus } from './test-evidence.js'
import type { ComparisonAdoptionRoundProgress, ComparisonBroadcast, ComparisonBroadcastSubmission, ComparisonDispatch, ComparisonMainline, ComparisonModel, ComparisonPrepare, ComparisonProject, ComparisonResult, ComparisonRoute, ComparisonRun, ComparisonSelection,
  ComparisonSettings, ComparisonStart, ComparisonStandaloneSlot, ComparisonStandaloneStart, ComparisonCleanupPreview,
  ComparisonApplicationIntent, ComparisonAppliedResult, ComparisonMainlineVerification, ComparisonMergeRecord, ComparisonIntegrationRecord, ComparisonMergeIntegration,
  ComparisonWorkspaceChoice, WorkbenchArchiveFilter, WorkbenchGroup, WorkbenchSessionDeletion, TaskAdoptionCleanupPreview, TaskAdoptionCleanupItem,
  ComparisonWorktreeAllocation, RetainedComparisonWorktree, ProjectCleanupItem, ProjectCleanupPreview, ProjectComparisonWorktree, ReleasedWorkbenchSession,
  ComparisonDismissCleanupItem, ComparisonDismissCleanupResult, ComparisonWindowCleanupProgress } from './comparison-types.js'
import { ComparisonError,
  ownsSession, isWorkbenchRouteSession, workbenchUserMessage, isWorkbenchMessage, sourceWorkbenchTitle, workbenchMembers, workbenchWorkspaceId,
  workbenchGroup, activeSourceWorkbench, waitingForWorkbenchPreparation, forgetRunBlocker, selectionKey, continuationCheckpoint,
  applicationTargetFingerprint, selectedSession, assertImplementationSelection, previousSelection, recordRouteSelection, adoptionRequestEvidence,
  lastSourceEvent, sourceBusy, sourceRootBusy, hasSummaryAfter, lastUserRequest, mainlineReply, nativeDispatches,
  confirmsToolStart } from './comparison-helpers.js'
export { ComparisonError } from './comparison-helpers.js'
import { listWorkbenches, listWorkbenchGroups, type ReadModelContext } from './comparison-read-model.js'
import { text, requireLayout, layoutModelChanges, writeLayoutModel, newerLayoutModel, parseSlots,
  workspaceChoice, assertWorkspaceMode, within, routeBaseline, recordAttempt, command, directorySetting,
  validateComparisonSettings, validateComparisonSlots, registeredWorktrees } from './comparison-validation.js'
export { validateComparisonSlots, validateComparisonSettings } from './comparison-validation.js'

type Native = ComparisonNative
type ResultEvidenceJob = () => Promise<void>
type TaskHandoff = NonNullable<ComparisonRun['taskAdoption']>
type WorktreeCreation = Extract<ComparisonWorkspaceChoice, {mode: 'create'}>
type DirectRouteProof = {worktree: string; branch: Awaited<ReturnType<typeof inspectLinkedWorktreeBranch>>; branchCommit?: string}
type GitCleanupReview = Map<string, ReturnType<typeof createGitWorktreeRemovalLookup>>
type RepositoryEvidence = Awaited<ReturnType<typeof readWorktreeRepositoryEvidence>>
type DismissBranchReview = {db: ComparisonDatabase; repository: RepositoryEvidence;
  checkCheckouts: ReturnType<typeof createDismissBranchCheckoutCheck>}
type BoundWorktreeOwner = {run: ComparisonRun; route: ComparisonRoute}
type ReleasedWorktree = NonNullable<ComparisonRoute['releasedWorktree']>
type RouteDirectory = {cwd: string; repoRoot: string; branch?: string; workspaceSnapshot?: ComparisonSnapshot}
type RouteProjectRoot = (sourceRoot: string) => Promise<string>
type RouteAllocationQueue = (prepare: (projectRoot: RouteProjectRoot) => Promise<RouteDirectory | undefined>) => Promise<RouteDirectory | undefined>
type WorkbenchPreparation = {completion: Promise<void>; modelWrites?: Set<Promise<unknown>>}
type BroadcastTarget = {route: ComparisonRoute; dispatch: ComparisonDispatch; roundDecisionId?: string}
type DispatchReceipt = {phase: ComparisonDispatch['phase']; error?: string}
type BroadcastAdmission = {operation: Promise<void>; started: boolean}
const INTEGRATION_READ_CONCURRENCY = 3
const INTEGRATION_FINGERPRINT_REFRESH_MS = 30_000
const ACTIVE_HOST_TICK_MS = 2_000
const IDLE_HOST_TICK_MS = 10_000
const SESSION_EVENT_TICK_MS = 200
type NativeWorktreeRecovery = {
  runId: string; routeId: string; worktreeId?: string; projectCwd?: string
  path: string; cwd: string; quarantinePath?: string; linked: boolean
  archivedSessionIds?: string[]; ready: boolean
  inspect: (quarantinePath?: string) => Promise<{worktreePath: string; cwd: string; fingerprint: string}>
}
const now = () => new Date().toISOString()
const pathExists = (path: string) => lstat(path).then(() => true, error => {
  if (error.code === 'ENOENT') return false
  throw error
})

function taskLayout(choice: unknown) {
  const preset = TASK_LAYOUT_CHOICES.find(preset => preset.id === choice)
  if (!preset) throw new ComparisonError('bad-request', '请选择两个至六个窗口。')
  return preset
}

function workbenchResizeLayout(target: unknown, expected: unknown) {
  const layout = requireLayout(target)
  if (!Array.isArray(expected) || expected.length > 6 ||
      expected.some(routeId => typeof routeId !== 'string') || new Set(expected).size !== expected.length) {
    throw new ComparisonError('bad-request', '请选择正确数量的窗口。')
  }
  return {layout, windowIds: expected as string[]}
}

function staleResizeBase() {
  return new ComparisonError('stale', '扩容起点已变化，请重新确认。')
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)




export class ComparisonService {
  readonly native: Native
  readonly store: ComparisonStore
  private locks = new Map<string, Promise<unknown>>()
  private windowCleanups = new Map<string, {
    request: string; progress: ComparisonWindowCleanupProgress; result: Promise<{results: ComparisonDismissCleanupResult[]; dismissedAt?: string}>
  }>()
  private workbenchPreparations = new Map<string, WorkbenchPreparation>()
  private preparingRoundRoutes = new Map<string, {decisionId: string; routeId: string}>()
  private workbenchPreparationCancellations = new Set<string>()
  private broadcastAdmissions = new Map<string, BroadcastAdmission>()
  private pendingReplies = new Map<string, ReadonlyMap<string, ComparisonResult>>()
  private pendingReplyReaders = new Map<string, Set<(replies: ReadonlyMap<string, ComparisonResult>) => void>>()
  private timer?: ReturnType<typeof setTimeout>
  private hostTickDelay = IDLE_HOST_TICK_MS
  private trackedTickSessions = new Set<string>()
  private pendingTickSessions = new Set<string>()
  private sessionEventTimer?: ReturnType<typeof setTimeout>
  private watchingSessionEvents = false
  private layoutChecks = new Map<string, number>()
  private integrationVersionChecks = new Map<string, {receiptId: string; identity: string; contentFingerprint: string; at: number}>()
  private lastSnapshotTempSweep = 0
  private tickWork?: Promise<void>
  private disposed = false
  private allowedSources = new Set<string>()
  private modelWrites = new Set<Promise<unknown>>()
  private conversationWrite = Promise.resolve()
  private legacyConversationChecks = new Map<string, Promise<boolean>>()
  constructor(readonly host: WorkbenchHostPort, readonly options: {
    store: ComparisonStore; native: Native; validateModel(model: ComparisonModel): Promise<void>
    models?(): Promise<Array<ComparisonModel & {name?: string}>>
    keepOtherWindowsOnAdoption?: boolean
  }) {
    this.store = options.store
    this.native = options.native
  }

  private get supportsWorkbenchCleanup(): boolean {
    return Boolean(this.host.directWorktreeCleanupOnly || this.host.workbenchCleanupActions)
  }

  activate(): () => Promise<void> {
    const unwatch = this.host.subscribeSessionEvents?.((sessionId, event) => {
      if (this.disposed || typeof sessionId !== 'string') return
      if (event.type === 'model/selection' && sessionId.startsWith('session-comparison-')) {
        void this.trackModelWrite(this.rememberLayoutModel(sessionId)).catch(() => undefined)
      }
      if (workbenchUserMessage(event)) {
        this.conversationWrite = this.conversationWrite.then(() => this.recordWorkbenchMessage(sessionId, event)).catch(() => undefined)
      }
      if ((event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'user/message' ||
          event.type === 'agent/inbox/spliced' || event.type === 'working-directory/change') &&
          (this.trackedTickSessions.has(sessionId) || sessionId.startsWith('session-comparison-'))) {
        this.pendingTickSessions.add(sessionId)
        this.scheduleSessionEventTick()
      }
    })
    this.watchingSessionEvents = typeof unwatch === 'function'
    const maintenance = Promise.all([this.maintainSnapshotStorage(true), this.recoverWorkbenchArchives()]).catch(() => undefined)
    void this.tick().catch(() => undefined).finally(() => this.scheduleHostTick())
    return async () => {
      this.disposed = true
      if (typeof unwatch === 'function') unwatch()
      if (this.timer) clearTimeout(this.timer)
      if (this.sessionEventTimer) clearTimeout(this.sessionEventTimer)
      // Stopping the timer does not stop a refresh already holding the store.
      // Drain accepted work before the host disposes sessions or its data root.
      await Promise.allSettled([maintenance, this.tickWork, this.conversationWrite, ...this.modelWrites,
        ...this.locks.values(), ...[...this.workbenchPreparations.values()].map(preparation => preparation.completion)])
    }
  }

  private scheduleHostTick(): void {
    if (this.disposed || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      // A periodic pass still has to run if it falls during a session event pass.
      const running = this.tickWork
      void (running ? running.catch(() => undefined).then(() => this.tick()) : this.tick())
        .catch(() => undefined).finally(() => this.scheduleHostTick())
    }, this.hostTickDelay)
    this.timer.unref?.()
  }

  private scheduleSessionEventTick(): void {
    if (this.disposed || this.tickWork || this.sessionEventTimer || !this.pendingTickSessions.size) return
    this.sessionEventTimer = setTimeout(() => {
      this.sessionEventTimer = undefined
      if (this.pendingTickSessions.size) void this.tick(true).catch(() => undefined)
    }, SESSION_EVENT_TICK_MS)
    this.sessionEventTimer.unref?.()
  }

  private async recordWorkbenchMessage(sessionId: string, event: ComparisonNativeEvent): Promise<void> {
    const ids = new Set((await this.store.readMetadata()).runs.filter(run => !hasWorkbenchConversation(run) &&
      run.routes.some(route => !route.detachedAt && route.sessionId === sessionId && isWorkbenchMessage(run, route, event))).map(run => run.id))
    if (ids.size) await this.store.update(db => {
      for (const run of db.runs) if (ids.has(run.id)) run.conversationStarted = true
    }, false, false)
  }

  private async workbenchConversation(run: ComparisonRun): Promise<boolean> {
    if (run.workbenchDeletion) return true
    if (hasWorkbenchConversation(run)) return true
    if (run.conversationStarted === false || run.sourceAtSeq === undefined) return false
    // Older records can have a native message even if the last workbench poll missed it.
    let check = this.legacyConversationChecks.get(run.id)
    if (!check) {
      check = (async () => {
        for (const route of run.routes) {
          for (const attempt of [route, ...route.priorAttempts ?? []]) {
            if (!attempt.cwd || (attempt.sessionId === run.sourceSessionId && !attempt.dispatches?.length)) continue
            const events = await this.native.readOwnEvents(attempt.sessionId).catch(() => [])
            if (events.some(event => isWorkbenchMessage(run, {...attempt, dispatches: attempt.dispatches ?? []}, event))) return true
          }
        }
        return false
      })()
      if (run.phase !== 'preparing') this.legacyConversationChecks.set(run.id, check)
    }
    return check
  }

  private locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(id) ?? Promise.resolve()).catch(() => undefined)
      .then(() => this.host.enableSnapshotCleanup ? this.store.withSnapshotActivity(fn) : this.store.data.run(fn))
    this.locks.set(id, next)
    void next.finally(() => { if (this.locks.get(id) === next) this.locks.delete(id) }).catch(() => undefined)
    return next
  }

  private prepareWorkbenchInBackground(id: string, prepare: () => Promise<void>): Promise<void> {
    const completion = this.locked(id, async () => {
      const modelWrites = new Set<Promise<unknown>>()
      preparation.modelWrites = modelWrites
      try { await prepare() }
      finally {
        preparation.modelWrites = undefined
        // A ready pane can select its model during preparation. Drain those edits before another run mutation.
        await Promise.allSettled(modelWrites)
      }
    }).catch(error => this.fail(id, error))
    const preparation: WorkbenchPreparation = {completion}
    this.workbenchPreparations.set(id, preparation)
    void completion.finally(() => {
      if (this.workbenchPreparations.get(id) === preparation) this.workbenchPreparations.delete(id)
    })
    return completion
  }

  private maintainSnapshotStorage(startup = false): Promise<unknown> {
    if (!this.host.enableSnapshotCleanup) return startup ? this.store.maintenance() : Promise.resolve()
    // Stale file scans run hourly. A released snapshot can leave the queue as soon as the host is idle.
    const cleanTemp = Date.now() - this.lastSnapshotTempSweep >= 60 * 60_000
    if (cleanTemp) this.lastSnapshotTempSweep = Date.now()
    return this.store.maintainSnapshots(cleanTemp)
  }

  private broadcastAdmissionPending(sessionId: string): boolean {
    return this.locks.has(`broadcast:${sessionId}`)
  }

  private async read(id: string, db?: ComparisonDatabase, requireSnapshots = true): Promise<ComparisonRun> {
    return this.requireReadableRun(await this.store.readRun(id, db, requireSnapshots))
  }

  private async readRunMetadata(id: string, db?: ComparisonDatabase): Promise<ComparisonRun> {
    return this.requireReadableRun(await this.store.readRunMetadata(id, db))
  }

  private requireReadableRun(run: ComparisonRun | undefined): ComparisonRun {
    if (!run) throw new ComparisonError('not-found', '找不到这次方案对比。', 404)
    if (run.workbenchDeletion) throw new ComparisonError('busy', '组合会话正在删除。请回到项目侧栏查看。', 409)
    return run
  }

  private mutate(id: string, change: (run: ComparisonRun, db: ComparisonDatabase) => void, releaseSnapshots = false,
    view?: 'workbench'): Promise<ComparisonRun> {
    return this.store.update(db => {
      const run = db.runs.find(r => r.id === id)
      if (!run) throw new ComparisonError('not-found', '找不到这次方案对比。', 404)
      change(run, db); run.updatedAt = now()
      return structuredClone(run)
    }, releaseSnapshots && this.host.enableSnapshotCleanup, view === 'workbench' ? false : id)
  }

  async gitStatus(id: string, routeId?: string, activeOnly = false, includeTarget = true) {
    const db = await this.store.readMetadata()
    const run = this.requireReadableRun(db.runs.find(candidate => candidate.id === id))
    const route = routeId ? run.routes.find(candidate => candidate.id === routeId) : undefined
    if (routeId && (!route?.cwd || route.cleanedAt || route.releasedWorktree || route.detachedAt)) {
      throw new ComparisonError('bad-state', '所选窗口已变化，请重新核对。')
    }
    const sharedCheckouts = new Set<string>()
    const paths = new Set(run.routes.flatMap(candidate => candidate.repoRoot ? [candidate.repoRoot] : []))
    for (const owner of this.worktreeBindings(db, paths)) {
      const path = owner.route.repoRoot!
      if (owner.run.id !== id && !owner.route.releasedWorktree &&
          run.routes.some(candidate => candidate.repoRoot === path && candidate.sessionId !== owner.route.sessionId)) {
        sharedCheckouts.add(path)
      }
    }
    return comparisonGitStatus(run, sharedCheckouts, route, activeOnly, includeTarget)
  }

  private async windowCommitBinding(id: string, routeId: string) {
    const db = await this.store.readMetadata()
    const run = this.requireReadableRun(db.runs.find(candidate => candidate.id === id))
    this.requireActiveRun(run)
    const route = run.routes.find(item => item.id === routeId)
    const allocation = route?.allocatedWorktree
    const root = route?.repoRoot
    if (!run.nativeWorkbench || !route?.cwd || !root || !allocation?.linked?.ready || !allocation.linked.directoryIdentity ||
        !allocation.branch || allocation.createdBranch !== allocation.branch || route.branch !== allocation.branch ||
        root !== allocation.path || !within(root, route.cwd) || this.overlapsRunDirectory(run, root) ||
        isNativeMainline(run, route) || route.detachedAt || route.cleanedAt || route.releasedWorktree || route.purgedAt ||
        route.workspaceTransition || route.implementationPreparation || route.observedWorkspace || run.restoration) {
      throw new ComparisonError('bad-state', '只能向此窗口当前独占的独立工作树提交。', 409)
    }
    const others = this.worktreeBindings(db, root).some(owner => !owner.route.releasedWorktree &&
      owner.route.sessionId !== route.sessionId)
    const refs = await this.native.readSessionReferences(root)
    if (others || refs.some(ref => !ref.archived && ref.sessionId !== route.sessionId)) {
      throw new ComparisonError('in-use', '其他会话仍在使用此工作树。', 409)
    }
    await this.idleWorkspaceSession(route, route.cwd)
    const changed = () => new ComparisonError('stale-preview', '窗口工作树或分支已变化，请重新核对。', 409)
    const [proof, observedRoot] = await Promise.all([inspectLinkedWorktreeBranch(allocation, root), gitWorktreeRoot(route.cwd)])
      .catch(() => { throw changed() })
    if (observedRoot !== root) throw changed()
    return {runId: id, routeId, sessionId: route.sessionId, sessionCwd: route.cwd, cwd: root, branch: allocation.branch, head: proof.commit,
      repositoryIdentity: allocation.linked.repositoryIdentity, directoryIdentity: allocation.linked.directoryIdentity}
  }

  async previewCandidateCommit(id: string, routeId: string) {
    return previewWindowCommit(await this.windowCommitBinding(id, routeId))
  }

  async candidateConflictReady(id: string, routeId: string, sourceHead: string, targetHead: string) {
    const binding = await this.windowCommitBinding(id, routeId)
    if (sourceHead !== binding.head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(targetHead)) {
      return {ready: false}
    }
    const [parent, conflicts] = await Promise.all([
      comparisonStorageGit(binding.cwd, ['rev-parse', '--verify', 'MERGE_HEAD']).catch(() => ''),
      comparisonStorageGit(binding.cwd, ['ls-files', '--unmerged', '-z']),
    ])
    return {ready: parent === targetHead && conflicts.length > 0}
  }

  async commitCandidateFiles(id: string, routeId: string, fingerprint: string, paths: unknown, message: string) {
    return this.locked(id, async () => {
      const initial = await this.windowCommitBinding(id, routeId)
      return withTargetWorktreeLock(initial.cwd, root => {
        if (root !== initial.cwd) throw new ComparisonError('stale-preview', '窗口工作树或分支已变化，请重新核对。', 409)
        return applyWindowCommit(() => this.windowCommitBinding(id, routeId), fingerprint, paths, message)
      })
    })
  }

  async settings(): Promise<ComparisonSettings> { return this.store.readSettings() }
  async saveSettings(value: unknown, modelChanges?: unknown): Promise<ComparisonSettings> {
    const settings = validateComparisonSettings(value)
    const changes = layoutModelChanges(modelChanges)
    let keepCustomDirectory = false
    if (settings.worktree?.location === 'custom') {
      const previous = (await this.settings()).worktree
      keepCustomDirectory = previous?.location === 'custom' && previous.directory === settings.worktree.directory
      if (!keepCustomDirectory) settings.worktree.directory = await this.checkWorktreeDirectory(settings.worktree.directory!)
    }
    await this.store.update(db => {
      const preferences = comparisonPreferences(db.settings)
      if (keepCustomDirectory && settings.worktree) {
        settings.worktree.location = preferences.worktree.location
        settings.worktree.directory = preferences.worktree.directory
      }
      for (const run of db.runs) {
        run.stopOthersOnSelect ??= db.settings.stopOthersOnSelect
        run.collapseUnselected ??= preferences.collapseUnselected
        run.remindWorktreeCleanup ??= preferences.remindWorktreeCleanup
      }
      settings.standaloneCwd = db.settings.standaloneCwd
      settings.layoutModels = db.settings.layoutModels
      db.settings = settings
      const time = Date.now()
      for (const change of changes) writeLayoutModel(db, change, {time})
    }, false, false)
    return settings
  }

  private trackModelWrite<T>(operation: Promise<T>): Promise<T> {
    this.modelWrites.add(operation)
    const remove = () => { this.modelWrites.delete(operation) }
    void operation.then(remove, remove)
    return operation
  }

  private async layoutRunForSession(sessionId: string): Promise<ComparisonRun | undefined> {
    return (await this.store.readMetadata()).runs.find(run => run.entry === 'standalone' && run.layout && !run.dismissedAt &&
      run.routes.some(route => route.sessionId === sessionId && route.cwd && !route.cleanedAt))
  }

  private async rememberLayoutModel(sessionId: string): Promise<void> {
    const run = await this.layoutRunForSession(sessionId)
    if (run) await this.rememberLayoutModels(run, sessionId)
  }

  private async rememberLayoutModels(run: ComparisonRun, sessionId?: string): Promise<void> {
    const layout = run.layout
    if (run.entry !== 'standalone' || !layout || run.dismissedAt) return
    const db = await this.store.readMetadata()
    const updates = await Promise.all(run.routes.filter(route => !route.cleanedAt && !route.detachedAt).map(async (route, index) => {
      if (!route.cwd || route.cleanedAt || route.detachedAt || (sessionId && sessionId !== route.sessionId)) return
      const slot = route.layoutModelSlot ?? {layout, index}
      const selection = await this.native.readLayoutModelSelection(route.sessionId)
      if (!selection || !Number.isSafeInteger(selection.time) || !Number.isSafeInteger(selection.seq)) return
      if (!sessionId && route.layoutModelSince !== undefined && selection.time <= route.layoutModelSince) return
      const revision = {time: selection.time, sessionId: route.sessionId, seq: selection.seq}
      if (newerLayoutModel(revision, db.layoutModelRevisions?.[slot.layout]?.[slot.index])) return {slot, model: selection.model, revision}
    }))
    if (!updates.some(Boolean)) return
    await this.store.update(state => {
      const current = state.runs.find(saved => saved.id === run.id)
      if (current?.layout !== layout || current.dismissedAt) return
      for (const update of updates) {
        if (!update) continue
        const {slot, model, revision} = update
        const route = current.routes.find(route => route.sessionId === revision.sessionId)
        if (!route || route.cleanedAt || route.detachedAt ||
          !newerLayoutModel(revision, state.layoutModelRevisions?.[slot.layout]?.[slot.index])) continue
        writeLayoutModel(state, {...slot, model}, revision)
      }
    }, false, false)
  }

  private changeWindowModel<T>(run: ComparisonRun, sessionId: string, change: (current: ComparisonRun) => Promise<T>): Promise<T> {
    const write = async () => {
      const current = await this.read(run.id)
      this.requireActiveRun(current)
      if (!current.routes.some(route => route.sessionId === sessionId && route.cwd && !route.cleanedAt)) {
        throw new ComparisonError('not-found', '此窗口已更换会话。', 404)
      }
      return change(current)
    }
    const modelWrites = this.workbenchPreparations.get(run.id)?.modelWrites
    const ready = run.routes.some(route => route.sessionId === sessionId && route.cwd && !route.cleanedAt &&
      !route.detachedAt && !route.releasedWorktree && !route.pendingWorkspace && !['pending', 'preparing'].includes(route.phase))
    const initializingToolBroadcast = run.trigger === 'tool' && run.phase === 'preparing' && run.question &&
      !run.routes.some(route => route.additionRequestId)
    if (!modelWrites || !ready || run.gitSetupRequired || run.archivedAt || run.workbenchArchiveRollback || run.workbenchDeletion ||
        (run.phase !== 'preparing' && run.phase !== 'running') || initializingToolBroadcast) return this.locked(run.id, write)
    const operation = this.locked(`window-model:${sessionId}`, write)
    modelWrites.add(operation)
    const remove = () => { modelWrites.delete(operation) }
    void operation.then(remove, remove)
    return operation
  }

  selectLayoutModel(sessionId: string, selection: unknown) {
    return this.trackModelWrite((async () => {
      const run = await this.layoutRunForSession(sessionId)
      if (!run) throw new ComparisonError('not-found', '找不到此布局中的窗口。', 404)
      return this.changeWindowModel(run, sessionId, async current => {
        const result = await this.native.selectLayoutModel(sessionId, selection)
        await this.rememberLayoutModels(current, sessionId)
        return result
      })
    })())
  }

  async readTaskModel(sessionId: string) {
    return this.native.readManagedModelSelection(sessionId)
  }

  async selectTaskModel(sessionId: string, selection: unknown) {
    const run = (await this.store.read()).runs.find(candidate => candidate.nativeWorkbench && candidate.entry === 'task' &&
      candidate.routes.some(route => route.sessionId === sessionId && !isNativeMainline(candidate, route)))
    if (!run) throw new ComparisonError('not-found', '找不到此任务中的外援窗口。', 404)
    return this.changeWindowModel(run, sessionId, async () => {
      const result = await this.native.selectTaskModel(sessionId, selection)
      await this.mutate(run.id, saved => {
        const route = saved.routes.find(candidate => candidate.sessionId === sessionId)!
        const missingModel = '请在此窗口选择模型，然后继续本次请求。'
        if (route.error === missingModel) route.error = undefined
        for (const dispatch of route.dispatches) {
          if (dispatch.phase === 'not-sent' && dispatch.error === missingModel) dispatch.error = undefined
        }
      })
      return result
    })
  }

  private async checkedDirectory(path: string): Promise<string> {
    const value = directorySetting(path, '工作空间')
    if (!value) throw new ComparisonError('workspace-required', '请选择工作空间。')
    try {
      const directory = await realpath(value)
      if ((await stat(directory)).isDirectory()) return directory
    } catch { /* Report an actionable path error without switching to another directory. */ }
    throw new ComparisonError('bad-request', '目录不存在或无法访问，请重新选择：' + value)
  }

  async checkWorktreeDirectory(path: string): Promise<string> {
    const directory = await this.checkedDirectory(path)
    const locationError = this.native.worktreeLocationError?.(directory)
    if (locationError) throw new ComparisonError('worktree-location', locationError, 400)
    await this.assertWorktreeParentOutsideGit(directory)
    return directory
  }

  private async registeredProjects(): Promise<Array<{id?: string; path?: string; title?: string; sessionIds?: string[]}>> {
    const workspaces = await this.host.listProjects?.() ?? []
    return Array.isArray(workspaces) ? workspaces : []
  }

  async projects(): Promise<ComparisonProject[]> {
    const rows = await this.registeredProjects()
    const projects = new Map<string, ComparisonProject>()
    for (const row of rows) {
      if (typeof row?.path !== 'string') continue
      const path = await this.checkedDirectory(row.path).catch(() => undefined)
      if (path && !projects.has(path)) {
        projects.set(path, {path, name: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : basename(path) || path})
      }
    }
    return [...projects.values()]
  }

  private async standaloneDirectory(requested?: string, contextSessionId?: string,
    nativeWorkbench = false): Promise<{cwd: string; origin?: ComparisonPrepare['workspaceOrigin']; confirmed?: boolean}> {
    let value = requested
    let confirmed = true
    let origin: ComparisonPrepare['workspaceOrigin'] = 'selected'
    if (value === undefined && contextSessionId) {
      const sessionId = text(contextSessionId, '当前项目会话', 240)
      const workspace = (await this.registeredProjects()).find(item => item?.sessionIds?.includes(sessionId))
      const {runs} = await this.store.readMetadata()
      let original = runs.find(run => run.routes.some(route => ownsSession(route, sessionId)))
      const visited = new Set<string>()
      while (original?.parentRunId && !visited.has(original.id)) {
        visited.add(original.id)
        const parent = runs.find(run => run.id === original!.parentRunId)
        if (!parent) break
        original = parent
      }
      const observed = typeof workspace?.path !== 'string' && !original
        ? await this.native.observe(sessionId).catch(error => { if (!nativeWorkbench) throw error })
        : undefined
      value = typeof workspace?.path === 'string' ? workspace.path : original?.sourceCwd ?? observed?.cwd
      confirmed = nativeWorkbench || typeof workspace?.path === 'string' || Boolean(original)
      origin = 'context'
    }
    if (nativeWorkbench && !value) {
      const {standaloneCwd} = await this.settings()
      const last = standaloneCwd && await this.checkedDirectory(standaloneCwd).catch(() => undefined)
      value = last || (await this.projects())[0]?.path
      origin = last ? 'recent' : 'context'
      confirmed = false
    }
    if (value === undefined || value === '') return {cwd: ''}
    return {cwd: await this.checkedDirectory(value), origin, confirmed}
  }

  async prepareStandalone(cwd?: string, contextSessionId?: string, _layoutManaged = false, nativeWorkbench = false): Promise<ComparisonPrepare> {
    const workspace = this.standaloneDirectory(cwd, contextSessionId, nativeWorkbench).then(async directory => {
      if (!directory.cwd) return {directory}
      if (nativeWorkbench) return {directory, git: await this.inspectGit(directory.cwd)}
      try { return {directory, code: await inspectSnapshotSource(directory.cwd)} }
      catch (error) { return {directory, codeError: message(error)} }
    })
    const [{directory, ...inspection}, settings, models] = await Promise.all([
      workspace, this.settings(), this.options.models?.().catch(() => []) ?? [],
    ])
    const result: ComparisonPrepare = {
      ...(nativeWorkbench && this.native.canCreateWorkbench() ? {nativeWorkbench: true} : {}),
      source: {sessionId: '', cwd: directory.cwd, active: false, children: [], childrenKnown: true},
      ...inspection, settings, models,
      capabilities: this.native.capabilities(), workspaceOrigin: directory.origin, workspaceRequired: !directory.cwd || directory.confirmed === false,
    }
    if (directory.cwd) {
      // Native layouts read the current worktrees when a window's chooser opens.
      if (result.nativeWorkbench && result.git) {
        result.source.branch = result.git.branch
        result.worktreeError = await this.launchWorktreeError(result.git, comparisonPreferences(settings, true).worktree)
      }
      else await this.addWorktreeOptions(result)
    }
    return result
  }

  async inspectGit(cwd: string, options?: {includeDirty?: boolean}) {
    const directory = await this.checkedDirectory(cwd)
    try { return await inspectWorkbenchGit(directory, options) }
    catch (error) {
      if (!this.host.validateWorkbenchGitBeforeCreation || error instanceof ComparisonError) throw error
      throw new ComparisonError('workspace-git-invalid', '当前项目的 Git 状态无法读取。请先检查仓库是否完整，或选择其他项目。')
    }
  }

  async previewInitialGit(cwd: string) { return previewInitialGitCommit(await this.checkedDirectory(cwd)) }

  async commitInitialGit(cwd: string, fingerprint: string, paths: unknown) {
    if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string')) {
      throw new ComparisonError('bad-request', '请确认首个提交的文件。')
    }
    const directory = await this.checkedDirectory(cwd)
    const {root} = await inspectWorkbenchGit(directory, {includeDirty: false})
    return this.locked(`git:init:${root}`, () => createInitialGitCommit(directory, fingerprint, paths))
  }

  private async recordGitLaunch(git: WorkbenchGitState) {
    if (git.status !== 'ready' || !git.head) throw new ComparisonError('git-setup-required', '请确认项目的首个 Git 提交，以便创建独立工作树。')
    const cwdRelative = relative(git.root, git.cwd).split(sep).join('/') || '.'
    if (this.host.validateWorkbenchGitBeforeCreation) await assertCommittedWorkbenchCompatibility(git.root, cwdRelative, git.head)
    else await assertCommittedWorkbenchDirectory(git.root, cwdRelative, git.head)
    return {mergeTarget: {cwd: git.root, branch: git.branch, repositoryIdentity: await readComparisonRepositoryIdentity(git.root)},
      gitWarning: git.dirty ? '新窗口从共同提交开始，不包含原目录的未提交改动。原目录及其改动会保留。' : undefined}
  }

  private worktreeParent(preferences: NonNullable<ComparisonRun['worktree']>, projectRoot: string): string {
    if (preferences.location === 'custom') return preferences.directory!
    if (preferences.location === 'adjacent') return join(dirname(projectRoot), '.dsh-worktrees')
    return join(this.store.directory, 'worktrees')
  }

  private async launchWorktreeError(git: WorkbenchGitState, preferences: NonNullable<ComparisonRun['worktree']>, initialCwd?: string) {
    if (!this.native.worktreeLocationError) return
    const primary = preferences.location === 'adjacent' && git.status !== 'missing' ? (await listWorktrees(git.root))[0]?.path : undefined
    return this.native.worktreeLocationError(this.worktreeParent(preferences, primary ?? git.root), git.cwd, initialCwd)
  }

  private async assertLaunchSnapshot(target: ComparisonRun['mergeTarget'], snapshot: ComparisonSnapshot | undefined) {
    const git = target && await this.inspectGit(target.cwd, {includeDirty: false})
    if (!target || !snapshot || snapshot.repositoryIdentity !== target.repositoryIdentity || snapshot.repoRoot !== target.cwd ||
      git?.status !== 'ready' || git.branch !== target.branch || git.head !== snapshot.baseCommit) {
      throw new ComparisonError('source-changed', '项目的仓库、分支或共同提交已变化，请重新打开工作台。')
    }
  }

  private async addWorktreeOptions(result: ComparisonPrepare): Promise<void> {
    const root = result.code?.repoRoot ?? await gitWorktreeRoot(result.source.cwd).catch(() => undefined)
    if (!root) return
    const [branch, worktrees] = await Promise.all([
      gitWorktreeBranch(root).catch(() => undefined), registeredWorktrees(root).catch(() => undefined),
    ])
    result.source.branch = branch
    result.worktrees = worktrees
  }

  async worktreeOptions(id: string) {
    const db = await this.store.readMetadata()
    const run = this.requireReadableRun(db.runs.find(candidate => candidate.id === id))
    const root = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
    if (!root) return {git: false, canCreate: false, worktrees: []}
    // Two windows in one checkout silently overwrite each other, so name the window
    // that already owns each tree. This only informs: reusing one stays allowed.
    const owners = new Map<string, string>()
    for (const route of run.routes) {
      if (!route.cwd || route.cleanedAt || route.detachedAt) continue
      owners.set(route.repoRoot ?? route.cwd, route.title)
    }
    const {runs, projectWorktrees} = db
    const quarantines = this.worktreeQuarantines(runs)
    const containsProject = projectCleanupScope(run.sourceCwd, root)
    const cleanupTargets = new Map<string, {id: string; branch: string} | null>()
    const registerTarget = (id: string, path: string, allocation: ComparisonWorktreeAllocation | undefined) => {
      if (!allocation?.linked?.ready || !allocation.linked.directoryIdentity || allocation.path !== path) return
      const existing = cleanupTargets.get(path)
      cleanupTargets.set(path, existing === undefined || existing?.id === id ? {id, branch: allocation.branch} : null)
    }
    const registerRetained = (id: string, old: RetainedComparisonWorktree) => {
      if (old.routeKey && !old.purgedAt && !old.quarantinePath && !old.directDeleteIntent && !old.recyclePending) {
        registerTarget(id, old.path, old.allocation)
      }
    }
    for (const old of projectWorktrees ?? []) {
      if (containsProject(old.projectCwd, old.allocation?.linked?.repoRoot)) registerRetained(old.id, old)
    }
    for (const candidate of runs) {
      if (!inProjectCleanup(candidate, containsProject) || candidate.workbenchArchiveRollback) continue
      for (const route of candidate.routes) {
        if (route.detachedAt && route.cwd && route.repoRoot && !route.cleanedAt && !route.purgedAt && !route.quarantinePath &&
            !route.directDeleteIntent && (!route.workspace || route.workspace.mode === 'create')) {
          registerTarget(windowCleanupId(candidate.id, route.id), route.repoRoot, route.allocatedWorktree)
        }
      }
      for (const old of candidate.retainedWorktrees ?? []) registerRetained(retainedCleanupId(candidate.id, old.id), old)
    }
    // Keep the chooser read lightweight. A candidate ID allows the normal project
    // preview to inspect Git and live references for the exact checkout.
    const checkouts = (this.host.directWorktreeCleanupOnly || this.host.manageProjectGitWorktrees) ? gitWorktreeChooserEntries(root)
      : registeredWorktrees(root, {includeRoot: true}).then(worktrees => ({worktrees, removalPaths: new Set<string>()}))
    const projectPathsForChooser = () => this.registeredProjectPaths().catch(() => undefined)
    const [head, mainlineRoot, branches, {worktrees, removalPaths}, resumableBranches, projectPaths] = await Promise.all([
      gitWorktreeHead(root),
      run.mainline?.cwd && run.mainline.phase !== 'unavailable'
        ? run.mainline.cwd === run.sourceCwd ? root : gitWorktreeRoot(run.mainline.cwd).catch(() => undefined)
        : undefined,
      listLocalBranches(root),
      checkouts,
      this.supportsWorkbenchCleanup ? this.resumableCheckoutBranches(root, db) : undefined,
      cleanupTargets.size ? projectPathsForChooser()
        : checkouts.then(({removalPaths}) => removalPaths.size ? projectPathsForChooser() : []),
    ])
    if (mainlineRoot) owners.set(mainlineRoot, '主线')
    const available = worktrees.filter(tree => !quarantines.some(path => within(path, tree.path)))
    const bindings = new Map<string, BoundWorktreeOwner>()
    if (removalPaths.size && projectPaths) for (const candidate of this.worktreeBindings(db, removalPaths)) {
      const path = candidate.route.repoRoot!
      const existing = bindings.get(path)
      if (!existing || (candidate.run.id === run.id && existing.run.id !== run.id)) bindings.set(path, candidate)
    }
    return {git: true, canCreate: Boolean(head), branches, resumableBranches, projectWorktree: root, worktrees: available.map(tree => {
      const owner = owners.get(tree.path)
      const target = cleanupTargets.get(tree.path)
      if (tree.path !== root && removalPaths.has(tree.path) && projectPaths &&
          !projectPaths.some(path => within(tree.path, path))) {
        const binding = bindings.get(tree.path)
        if (binding) return {...tree, cleanupId: gitCleanupId(tree.path), releasable: true as const,
          inUse: binding.run.id === run.id ? binding.route.title : '其他工作台'}
        return {...tree, cleanupId: gitCleanupId(tree.path), inUse: owner}
      }
      if (owner) return {...tree, inUse: owner}
      if (tree.path === root || !projectPaths) return tree
      if (projectPaths.some(path => within(tree.path, path))) return tree
      if (target && tree.branch === target.branch) {
        const overlaps = (path: string | undefined) => path && (within(tree.path, path) || within(path, tree.path))
        const occupied = runs.some(candidate => this.overlapsRunDirectory(candidate, tree.path) ||
          candidate.routes.some(route => windowCleanupId(candidate.id, route.id) !== target.id &&
            !route.cleanedAt && !route.purgedAt && [route.repoRoot, route.cwd, route.observedWorkspace?.repoRoot].some(overlaps)))
        if (!occupied) return {...tree, cleanupId: target.id}
      }
      return tree
    })}
  }

  private worktreeQuarantines(runs: ComparisonRun[]): string[] {
    return runs.flatMap(run => [...run.routes, ...run.retainedWorktrees ?? []].flatMap(entry =>
      entry.quarantinePath && !entry.purgedAt ? [entry.quarantinePath] : []))
  }

  async createProjectWorktree(id: string, input: unknown) {
    const choice = workspaceChoice(input)
    if (choice.mode !== 'create') throw new ComparisonError('bad-request', '请选择新建工作树。')
    return this.locked(id, async () => {
      const run = await this.readRunMetadata(id)
      this.requireActiveRun(run)
      const sourceRoot = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
      if (!sourceRoot) throw new ComparisonError('unavailable', '新建工作树需要 Git 项目。')
      return this.locked('worktree:allocation', async () => {
        const [head, worktrees] = await Promise.all([gitWorktreeHead(sourceRoot), listWorktrees(sourceRoot)])
        if (!head) throw new ComparisonError('git-setup-required', '请先为项目创建首个 Git 提交。')
        const primary = worktrees[0]?.path
        const projectRoot = (primary && await realpath(primary).catch(() => undefined)) || sourceRoot
        const {path, branch} = await this.worktreeDestination(run, sourceRoot, projectRoot,
          {title: '工作树', createdAt: now(), suffix: randomUUID().slice(0, 12), choice})
        // A manually created worktree belongs to the repository, not to a window's cleanup scope.
        return createNamedWorktree(sourceRoot, path, branch, choice.baseRef ?? head)
      })
    })
  }

  async openStandalone(input: ComparisonStandaloneStart): Promise<ComparisonRun> {
    const key = `standalone:${text(input.clientRequestId, '请求标识', 120)}`
    return this.locked(key, async () => {
      const nativeWorkbench = input.nativeWorkbench === true
      if (input.layout !== undefined || nativeWorkbench) await Promise.allSettled([...this.modelWrites])
      const db = await this.store.readMetadata()
      const existing = db.runs.find(run => run.entry === 'standalone' && run.triggerKey === key)
      if (existing) return (await this.store.readRun(existing.id, db))!
      const preferences = comparisonPreferences(db.settings, nativeWorkbench)
      const layout = input.layout !== undefined ? requireLayout(input.layout) : nativeWorkbench
        ? requireLayout(preferences.defaultLayout === 'auto' ? 'dual' : preferences.defaultLayout) : undefined
      const preset = layout ? undefined : db.settings.presets.find(p => p.id === (input.presetId ?? preferences.standalonePresetId))
      const gitLaunch = nativeWorkbench && input.requireGitChoice === true
      const mode = gitLaunch ? (input.chatOnly === true ? 'plan' : 'trial') : input.mode ?? preset?.mode ?? 'plan'
      if (mode !== 'plan' && mode !== 'trial') throw new ComparisonError('bad-request', '运行方式无效。')
      const {cwd, confirmed} = await this.standaloneDirectory(input.cwd, input.contextSessionId, nativeWorkbench)
      if (!cwd || confirmed === false) throw new ComparisonError('workspace-required', '请选择工作空间后再打开窗口。')
      const git = gitLaunch && input.chatOnly !== true ? await this.inspectGit(cwd) : undefined
      const locationError = git && await this.launchWorktreeError(git, preferences.worktree)
      if (locationError) throw new ComparisonError('worktree-location', locationError, 400)
      const launch = git && await this.recordGitLaunch(git)
      const gitRoot = !gitLaunch && nativeWorkbench && layout && layout.count > 1 && preferences.standaloneWorktree === 'create'
        ? await gitWorktreeRoot(cwd).catch(() => undefined) : undefined
      const separateWorktrees = gitLaunch ? Boolean(launch) : Boolean(gitRoot && await gitWorktreeHead(gitRoot))
      const savedModels = layout ? preferences.layoutModels[layout.id] : undefined
      const slots: ComparisonStandaloneSlot[] = layout ? await Promise.all(Array.from({length: layout.count}, async (_, index) => {
        const saved = savedModels?.[index]
        const model = saved && await this.options.validateModel(saved).then(() => saved, () => undefined)
        const useProject = nativeWorkbench ? (!gitLaunch && index === 0) || !separateWorktrees
          : mode === 'plan' && preferences.standaloneWorktree === 'current'
        return {title: `窗口 ${index + 1}`, generatedTitle: true, instruction: '', ...(model ? {model} : {}),
          ...(useProject ? {workspace: {mode: 'current'}} : {})}
      })) : parseSlots(input.slots ?? preset?.slots ?? [{}, {}], true)
      if (!nativeWorkbench) for (const slot of slots) assertWorkspaceMode(slot.workspace, mode)
      const capability = this.native.capabilities()
      if (nativeWorkbench && (gitLaunch ? separateWorktrees : mode === 'trial') && this.host.requiresTrialSandbox === true && !capability.trial) {
        throw new ComparisonError('unavailable', '当前系统没有可验证的候选工作区写入沙箱。')
      }
      if (nativeWorkbench ? !this.native.canCreateWorkbench() : !capability[mode]) {
        throw new ComparisonError('unavailable', capability.reason || '当前 宿主 不支持此运行方式。')
      }
      if (!layout) for (const slot of slots) if (slot.model) await this.options.validateModel(slot.model)
      if (!Array.isArray(input.includeUntracked ?? []) || (input.includeUntracked ?? []).some(p => typeof p !== 'string')) {
        throw new ComparisonError('bad-request', '文件选择无效。')
      }
      const id = randomUUID()
      const taskId = `standalone-${id}`
      const run: ComparisonRun = {id, entry: 'standalone', layout: layout?.id, taskId, sourceSessionId: taskId, sourceCwd: cwd,
        conversationStarted: false,
        ...(nativeWorkbench ? {nativeWorkbench: true, sourceAtSeq: -1} : {}),
        ...(gitLaunch ? {gitLaunch: true, ...(launch || {chatOnly: true})} : {}),
        createdAt: now(), updatedAt: now(), trigger: 'manual', triggerKey: key, phase: 'preparing', question: '',
        mode, presetId: preset?.id, testCommand: command(input.testCommand ?? preset?.testCommand), attachments: [],
        worktree: structuredClone(preferences.worktree), stopOthersOnSelect: db.settings.stopOthersOnSelect,
        collapseUnselected: preferences.collapseUnselected, remindWorktreeCleanup: preferences.remindWorktreeCleanup,
        includeUntracked: input.includeUntracked ?? [],
        routes: slots.map(slot => { const routeId = randomUUID(); return {...slot, id: routeId,
          sessionId: `session-comparison-${routeId}-1`, phase: 'pending', attempt: 1, dispatches: []} })}
      await this.store.update(state => {state.runs.push(run); state.settings.standaloneCwd = cwd}, false, false)
      const prepare = () => this.advance(id, input.expectedFingerprint)
      if (nativeWorkbench) this.prepareWorkbenchInBackground(id, prepare)
      else void this.locked(id, prepare).catch(error => this.fail(id, error))
      return run
    })
  }

  async prepare(sourceSessionId: string, nativeWorkbench = false): Promise<ComparisonPrepare> {
    const source = await this.native.observe(text(sourceSessionId, '来源会话', 240))
    const result: ComparisonPrepare = {
      ...(nativeWorkbench && this.native.canCreateWorkbench() ? {nativeWorkbench: true} : {}),
      source: {sessionId: source.sessionId, cwd: source.cwd,
      active: source.activeTurnStartSeq !== null || source.status==='running', model: source.model, children:source.children,
      childrenKnown:source.childrenKnown, latestCompletedSeq:latestSafeBoundary(source.events)}, settings: await this.settings(),
      models: await this.options.models?.().catch(() => []) ?? [], capabilities: this.native.capabilities() }
    if (nativeWorkbench) {
      result.git = await this.inspectGit(source.cwd)
      result.worktreeError = await this.launchWorktreeError(result.git, comparisonPreferences(result.settings).worktree, source.initialCwd)
    }
    else {
      try { result.code = await inspectSnapshotSource(source.cwd) }
      catch (error) { result.codeError = message(error) }
    }
    await this.addWorktreeOptions(result)
    return result
  }

  async start(input: ComparisonStart, trigger: {kind: 'manual' | 'tool'; key?: string; callId?: string} = {kind: 'manual'}): Promise<ComparisonRun> {
    const sourceId = text(input.sourceSessionId, '来源会话', 240)
    return this.locked(`source:${sourceId}`, async () => {
      const db = await this.store.readMetadata()
      if (db.runs.some(run => run.workbenchDeletion?.some(session => session.sessionId === sourceId))) {
        throw new ComparisonError('busy', '来源会话正在删除。', 409)
      }
      const triggerKey = trigger.kind === 'tool' ? trigger.key : input.clientRequestId ? `client:${text(input.clientRequestId, '请求标识', 120)}` : undefined
      if (triggerKey) {
        const previous = db.runs.find(r => r.sourceSessionId === sourceId && r.triggerKey === triggerKey)
        if (previous) return (await this.store.readRun(previous.id, db))!
      }
      if (trigger.kind === 'manual' && input.nativeWorkbench === true && input.resumeExisting === true) {
        const active = db.runs.filter(run => activeSourceWorkbench(run, sourceId))
        const existing = active.filter(waitingForWorkbenchPreparation).at(-1) ?? active.at(-1)
        if (existing) return (await this.store.readRun(existing.id, db))!
      }
      if (trigger.kind === 'tool') {
        if (db.settings.automatic === 'manual') throw new ComparisonError('disabled', '自动调用已关闭，请使用手动方案对比入口。')
        const existing = !input.nativeWorkbench && db.runs.find(r => !r.archivedAt && r.sourceSessionId === sourceId &&
          ((trigger.key && r.triggerKey === trigger.key) || ['waiting_source', 'preparing', 'running'].includes(r.phase)))
        if (existing) return (await this.store.readRun(existing.id, db))!
        const owning = db.runs.find(r => !r.nativeWorkbench && r.routes.some(c => ownsSession(c, sourceId)))
        if (owning && db.continuations[owning.taskId]?.sessionId !== sourceId) {
          throw new ComparisonError('recursive-comparison', '比较中的候选窗口不能再次自动创建候选。')
        }
      }
      const preferences = comparisonPreferences(db.settings)
      const preset = db.settings.presets.find(p => p.id === (input.presetId ?? preferences.taskPresetId))
      if (input.nativeWorkbench === true) {
        if (input.presetId && !preset) throw new ComparisonError('needs-configuration', '找不到指定的任务预设。')
        return this.openNativeTask(sourceId, input, trigger, triggerKey, preset, db)
      }
      if (input.windowCount !== undefined) throw new ComparisonError('unavailable', '指定窗数需要原生会话工作台。')
      if (trigger.kind === 'tool' && !preset) throw new ComparisonError('needs-configuration', '请先在' + BRAND_NAME + '的方案对比设置中保存模型预设。')
      const slots = validateComparisonSlots(trigger.kind === 'tool' ? preset?.slots : input.slots ?? preset?.slots)
      const mode = input.mode ?? preset?.mode ?? 'plan'
      if (mode !== 'plan' && mode !== 'trial') throw new ComparisonError('bad-request', '运行方式无效。')
      for (const slot of slots) assertWorkspaceMode(slot.workspace, mode)
      if (trigger.kind === 'tool' && mode !== preset?.mode) throw new ComparisonError('mode-not-allowed', '模型必须使用用户预设的运行方式。')
      const capability = this.native.capabilities()
      if (!capability[mode]) throw new ComparisonError('unavailable', capability.reason || '当前 宿主 不支持此运行方式。')
      for (const slot of slots) await this.options.validateModel(slot.model)
      const source = await this.native.observe(sourceId)
      if (source.origin === 'subagent') throw new ComparisonError('subagent-source', '请从主线会话发起方案对比，子任务由原主线继续管理。')
      if (trigger.kind === 'tool' && (source.activeTurnStartSeq === null || typeof trigger.callId !== 'string' || !trigger.callId.trim())) {
        throw new ComparisonError('bad-state', '无法确认当前来源回合的工具调用。')
      }
      const question = text(input.question, '新问题')
      const attachments = input.attachments ?? []
      if (!Array.isArray(attachments) || attachments.length > 16 || attachments.some(f => !f || typeof f.name !== 'string' || typeof f.type !== 'string' || !Number.isSafeInteger(f.size) || f.size < 0)) {
        throw new ComparisonError('bad-request', '附件清单无效。')
      }
      if (!Array.isArray(input.includeUntracked ?? []) || (input.includeUntracked ?? []).some(p => typeof p !== 'string')) throw new ComparisonError('bad-request', '文件选择无效。')
      const parent = db.runs.find(r => r.routes.some(c => ownsSession(c, sourceId)))
      const startFrom = trigger.kind === 'tool' ? 'after-team' : input.startFrom ?? preferences.defaultStartFrom
      if (!['latest-completed', 'after-current', 'after-team'].includes(startFrom)) throw new ComparisonError('bad-request', '上下文起点无效。')
      const id = randomUUID()
      const run: ComparisonRun = {id, entry: 'task', taskId: parent?.taskId ?? sourceId, sourceSessionId: sourceId, sourceCwd: source.cwd,
        conversationStarted: false,
        workbenchName: sourceWorkbenchTitle(source.events),
        createdAt: now(), updatedAt: now(), trigger: trigger.kind, triggerKey,
        phase: (startFrom !== 'latest-completed' && sourceBusy(source)) ||
          latestSafeBoundary(source.events) === null ? 'waiting_source' : 'preparing', startFrom,
        sourceTurnStartSeq: source.activeTurnStartSeq ?? undefined, waitStartedAt: now(),
        sourceToolCallId: trigger.kind === 'tool' ? trigger.callId : undefined,
        sourceRequestSeq: [...source.events].reverse().find(event => event.type === 'user/message' &&
          (event.data.message ?? event.data).source?.kind === 'user')?.seq,
        waitingChildren: startFrom === 'after-team' ? (source.children ?? []).filter(child => child.active || child.status === 'unknown')
          .map(child => ({sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
            priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued'})) : undefined,
        question, mode, presetId: preset?.id, testCommand: command(input.testCommand ?? preset?.testCommand),
        worktree: structuredClone(preferences.worktree), stopOthersOnSelect: db.settings.stopOthersOnSelect,
        collapseUnselected: preferences.collapseUnselected, remindWorktreeCleanup: preferences.remindWorktreeCleanup,
        attachments, includeUntracked: input.includeUntracked ?? [], parentRunId: parent?.id,
        mainline:{sessionId:sourceId,title:'原主线',generatedTitle:true,cwd:source.cwd,model:source.model,
          branch:await gitWorktreeBranch(source.cwd).catch(() => undefined),
          phase:sourceBusy(source)?'running':'idle',children:source.children??[],childrenKnown:source.childrenKnown===true},
        routes: slots.map(slot => { const routeId = randomUUID(); return {...slot, id: routeId,
          sessionId: `session-comparison-${routeId}-1`, phase: 'pending', attempt: 1, dispatches: []} })}
      await this.store.update(state => {
        if (parent && !state.runs.some(item => item.id === parent.id)) {
          throw new ComparisonError('source-changed', '来源工作台记录已移除，请从当前会话重新发起。')
        }
        state.runs.push(run)
      }, false, false)
      // The durable intention is returned before creating sessions or waiting for the caller's own turn.
      void this.locked(id, () => this.advance(id, input.expectedFingerprint)).catch(error => this.fail(id, error))
      return run
    })
  }

  private async openNativeTask(sourceId: string, input: ComparisonStart,
    trigger: {kind: 'manual' | 'tool'; callId?: string}, triggerKey: string | undefined,
    preset: ComparisonSettings['presets'][number] | undefined, db: ComparisonDatabase): Promise<ComparisonRun> {
    if (!this.native.canCreateWorkbench()) throw new ComparisonError('unavailable', '当前 宿主 不支持打开原生会话工作台。')
    const settings = db.settings
    const preferences = comparisonPreferences(settings)
    const requestedCount = input.windowCount
    if (requestedCount !== undefined && !TASK_LAYOUT_CHOICES.some(choice => choice.count === requestedCount)) {
      throw new ComparisonError('bad-request', '请选择两个至六个窗口，包含主线。')
    }
    const presetCount = preset && preset.slots.length + 1
    const count = requestedCount ?? (input.presetId ? presetCount : undefined) ??
      db.lastTaskWindowCount ?? presetCount ?? preferences.taskWindowCount
    const layout = TASK_LAYOUT_CHOICES.find(choice => choice.count === count) ?? TASK_LAYOUT_CHOICES[0]
    const source = await this.native.observe(sourceId)
    if (source.origin === 'subagent') {
      throw new ComparisonError('subagent-source', '请从主线会话打开工作台。')
    }
    const tool = trigger.kind === 'tool'
    if (tool && (source.activeTurnStartSeq === null || !trigger.callId?.trim())) {
      throw new ComparisonError('bad-state', '无法确认当前来源回合的工具调用。')
    }
    if (typeof input.question !== 'string') throw new ComparisonError('bad-request', '新问题必须是文本。')
    const question = input.question.trim() ? text(input.question, '新问题') : ''
    const gitLaunch = input.requireGitChoice === true
    // No user-facing mode switch any more: a Git workbench works in its own worktree,
    // so its windows are writable. A missing commit still degrades to read-only below.
    const requestedMode = (gitLaunch || !tool ? input.mode : undefined) ?? preset?.mode ?? (gitLaunch ? 'trial' : 'plan')
    if (requestedMode !== 'plan' && requestedMode !== 'trial') throw new ComparisonError('bad-request', '运行方式无效。')
    const cwd = await this.checkedDirectory(source.cwd)
    const git = gitLaunch && this.host.validateWorkbenchGitBeforeCreation ? await this.inspectGit(cwd) : undefined
    const gitRoot = git ? (git.status === 'missing' ? undefined : git.root) : await gitWorktreeRoot(cwd).catch(() => undefined)
    const committed = git ? git.head : gitRoot && await gitWorktreeHead(gitRoot)
    const locationError = gitLaunch && requestedMode === 'trial' && this.native.worktreeLocationError &&
      await this.launchWorktreeError(git ?? await this.inspectGit(cwd), preferences.worktree, source.initialCwd)
    if (locationError) throw new ComparisonError('worktree-location', locationError, 400)
    const launch = gitLaunch && committed ? await this.recordGitLaunch(git ?? await this.inspectGit(cwd)) : undefined
    const mode = committed ? requestedMode : 'plan'
    if (mode === 'trial' && this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
      throw new ComparisonError('unavailable', '当前系统没有可验证的候选工作区写入沙箱。')
    }
    const configured = Array.from({length: layout.count - 1}, (_, index) => preset?.slots[index])
    const routes = await Promise.all(configured.map(async (slot, index): Promise<ComparisonRoute> => {
      const routeId = randomUUID()
      const model = slot?.model && await this.options.validateModel(slot.model).then(() => slot.model, () => undefined)
      return {id: routeId, title: slot?.title ?? `窗口 ${index + 1}`, instruction: slot?.instruction ?? '', model,
        generatedTitle: slot ? slot.generatedTitle : true,
        workspace: gitLaunch ? undefined : committed ? slot?.workspace : {mode: 'current'}, sessionId: `session-comparison-${routeId}-1`,
        phase: 'pending', attempt: 1, dispatches: []}
    }))
    const branch = gitRoot && await gitWorktreeBranch(cwd).catch(() => undefined)
    const children = source.children ?? []
    const waitForTeam = tool || input.startFrom !== 'latest-completed'
    routes.unshift({id: 'mainline', title: '主线', generatedTitle: true, sessionId: sourceId, model: source.model, instruction: '', cwd, repoRoot: gitRoot ?? cwd,
      branch, workspace: {mode: 'current'}, phase: 'idle', attempt: 1, dispatches: []})
    const id = randomUUID()
    const needsLayoutConfirm = tool && preferences.agentAutoLayout === 'ask'
    const run: ComparisonRun = {id, entry: 'task', nativeWorkbench: true, layout: needsLayoutConfirm ? undefined : layout.layout, taskId: sourceId, sourceSessionId: sourceId, sourceCwd: cwd,
      ...(gitLaunch ? {gitLaunch: true, ...launch} : {}),
      conversationStarted: false, workbenchSourceSeq: lastSourceEvent(source) ?? -1,
      workbenchName: sourceWorkbenchTitle(source.events),
      createdAt: now(), updatedAt: now(), trigger: trigger.kind, triggerKey, phase: waitForTeam && sourceBusy(source) ? 'waiting_source' : 'preparing',
      startFrom: waitForTeam ? 'after-team' : 'latest-completed', sourceTurnStartSeq: source.activeTurnStartSeq ?? undefined,
      sourceToolCallId: trigger.callId, sourceRequestSeq: lastUserRequest(source), waitStartedAt: now(),
      waitingChildren: waitForTeam ? children.filter(child => child.active || child.status === 'unknown').map(child => ({
        sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
        priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued',
      })) : undefined,
      question, mode: gitLaunch ? requestedMode : mode, presetId: preset?.id, testCommand: command((!tool ? input.testCommand : undefined) ?? preset?.testCommand),
      worktree: structuredClone(preferences.worktree), includeUntracked: [], attachments: [], routes,
      mainline: {sessionId: sourceId, title: '主线', generatedTitle: true, cwd, model: source.model, branch,
        phase: sourceBusy(source) ? 'running' : 'idle', children, childrenKnown: source.childrenKnown === true},
      stopOthersOnSelect: settings.stopOthersOnSelect, collapseUnselected: preferences.collapseUnselected,
      remindWorktreeCleanup: preferences.remindWorktreeCleanup}
    // When an agent opens the workbench, wait for the user to confirm the layout
    // before ANY of the heavy nodes run (context snapshot, git commit, worktree
    // creation, session creation). Nothing is created until confirmLayout() advances
    // the run; advance() then re-validates the source freshly, so a stale wait is safe.
    if (needsLayoutConfirm) {
      run.phase = 'waiting_layout'
      run.waitingLayout = true
      run.pendingLayout = layout.id
    }
    await this.store.update(state => { state.runs.push(run) })
    if (!needsLayoutConfirm) this.prepareWorkbenchInBackground(id, () => this.advance(id))
    return run
  }

  /**
   * The user confirmed the window layout for a workbench an agent opened. We size
   * the candidate routes to the chosen layout, then advance — which builds the
   * context snapshot, git base commit and worktrees from the CURRENT source state.
   */
  async confirmLayout(id: string, layout: unknown, mode?: unknown): Promise<ComparisonRun> {
    const choice = taskLayout(layout)
    return this.locked(id, async () => {
      const run = await this.read(id)
      if (run.phase !== 'waiting_layout') {
        throw new ComparisonError('bad-state', '这个工作台不在等待确认布局。')
      }
      const settings = await this.settings()
      const preset = settings.presets.find(p => p.id === run.presetId)
      if (mode !== undefined && (!run.gitLaunch || (mode !== 'trial' && mode !== 'plan'))) {
        throw new ComparisonError('bad-request', '运行方式无效。')
      }
      if (mode === 'trial' && run.mergeTarget && this.host.requiresTrialSandbox && !this.native.capabilities().trial) {
        throw new ComparisonError('unavailable', '当前系统没有可验证的候选工作区写入沙箱。')
      }
      const targetCandidates = choice.count - 1
      const hasCommit = !run.gitLaunch && Boolean(await gitWorktreeHead(run.sourceCwd).catch(() => undefined))
      const mainline = run.routes.find(r => isNativeMainline(run, r))
      const currentCandidates = run.routes.filter(r => !isNativeMainline(run, r))
      const nextRoutes = await Promise.all(Array.from({length: targetCandidates}, async (_, index): Promise<ComparisonRoute> => {
        const existing = currentCandidates[index]
        if (existing) return existing
        const slot = preset?.slots[index]
        const routeId = randomUUID()
        const model = slot?.model && await this.options.validateModel(slot.model).then(() => slot.model, () => undefined)
        return {id: routeId, title: slot?.title ?? `窗口 ${index + 1}`, instruction: slot?.instruction ?? '', model,
          generatedTitle: slot ? slot.generatedTitle : true,
          workspace: run.gitLaunch ? undefined : hasCommit ? slot?.workspace : {mode: 'current'}, sessionId: `session-comparison-${routeId}-1`,
          phase: 'pending', attempt: 1, dispatches: []}
      }))
      const updated = await this.mutate(id, (saved, state) => {
        saved.routes = [...(mainline ? [mainline] : []), ...nextRoutes]
        saved.layout = choice.layout
        state.lastTaskWindowCount = choice.count
        if (mode === 'trial' || mode === 'plan') saved.mode = mode
        saved.waitingLayout = undefined
        saved.pendingLayout = undefined
        saved.phase = 'preparing'
        saved.error = undefined
      })
      this.prepareWorkbenchInBackground(id, () => this.advance(id))
      return updated
    })
  }

  async cancelLayout(id: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id)
      if (run.phase === 'cancelled') return run
      if (run.phase !== 'waiting_layout') throw new ComparisonError('bad-state', '布局已确认，请刷新工作台。')
      return this.mutate(id, saved => {
        saved.phase = 'cancelled'
        delete saved.waitingLayout
        delete saved.pendingLayout
      })
    })
  }

  private async fail(id: string, error: unknown): Promise<void> {
    await this.mutate(id, run => {
      if (run.preparationCancelRequested || run.phase === 'cancelled') return
      run.phase = 'needs_attention'; run.error = message(error)
    }).catch(() => undefined)
  }

  private async teamReady(run: ComparisonRun, source: Awaited<ReturnType<Native['observe']>>): Promise<boolean> {
    if (source.childrenKnown !== true) throw new ComparisonError('team-unknown', '无法确认本轮子任务状态，请检查后重试；也可以明确选择使用已有上下文立即分支。')
    const waiting = [...run.waitingChildren ?? []]
    const anchorSeq = run.sourceTurnStartSeq ?? run.sourceRequestSeq
    const anchorTime = anchorSeq === undefined ? undefined : source.events[anchorSeq]?.time
    for (const child of source.children ?? []) {
      if ((child.active || (Number.isFinite(anchorTime) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt! >= anchorTime!)) &&
          !waiting.some(item => item.sessionId === child.sessionId)) {
        waiting.push({sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
          priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued'})
      }
    }
    for (let index = 0; index < waiting.length; index++) {
      const parentId = waiting[index].parentSessionId
      if (!parentId || parentId === source.sessionId || waiting.some(item => item.sessionId === parentId)) continue
      const parent = source.children?.find(item => item.sessionId === parentId)
      if (!parent) throw new ComparisonError('team-unknown', '无法确认嵌套子任务的父任务状态。')
      waiting.push({sessionId: parent.sessionId, parentSessionId: parent.parentSessionId, baselineSeq: parent.lastEventSeq})
    }
    if (!isDeepStrictEqual(waiting, run.waitingChildren)) await this.mutate(run.id, value => {value.waitingChildren = waiting})
    let reason = sourceRootBusy(source) ? '等待主线完成本轮并汇总子任务结果' : ''
    for (const pending of waiting) {
      const child = source.children?.find(item => item.sessionId === pending.sessionId)
      if (!child || child.status === 'unknown') throw new ComparisonError('team-unknown', '有子任务的状态无法确认，请检查后重试。')
      if (['failed', 'interrupted'].includes(child.status)) throw new ComparisonError('team-failed', `${child.title ?? '子任务'}未正常完成，请在主线处理后重试。`)
      if (child.active) {reason = `等待${child.title ?? '子任务'}完成`; continue}
      if (pending.mustAdvance && (!Number.isFinite(child.lastTurnEndAt) || child.lastTurnEndAt! <= (pending.priorTurnEndAt ?? -Infinity))) {
        throw new ComparisonError('team-cancelled', '等待的子任务消息未执行或已取消，请在主线核对后重试。')
      }
      const parent = !pending.parentSessionId || pending.parentSessionId === source.sessionId ? source : await this.native.observe(pending.parentSessionId)
      const settlement = [...parent.childSettlements ?? []].reverse().find(item => item.sessionId === child.sessionId &&
        Number.isFinite(child.lastTurnEndAt) && item.time >= child.lastTurnEndAt!)
      if (settlement?.outcome === 'failed') throw new ComparisonError('team-failed', `${child.title ?? '子任务'}的结果未通过原生校验，请在主线处理后重试。`)
      if (!settlement || !hasSummaryAfter(parent, settlement.seq)) {
        reason = `等待主线接收并汇总${child.title ?? '子任务'}的结果`
      }
    }
    if (reason) {
      if (Date.now() - Date.parse(run.waitStartedAt ?? run.createdAt) >= 10 * 60_000) {
        throw new ComparisonError('wait-timeout', '已等待超过 10 分钟，原任务仍继续运行。可检查主线后从当前进度重新准备。')
      }
      if (run.phase !== 'waiting_source' || run.waitReason !== reason) {
        await this.mutate(run.id, value => {value.phase = 'waiting_source'; value.waitReason = reason})
      }
      return false
    }
    return true
  }

  private async advance(id: string, expectedFingerprint?: string): Promise<void> {
    let run = await this.read(id)
    if (run.dismissedAt || run.phase === 'waiting_layout' || run.phase === 'cancelled' || run.phase === 'ready' || run.phase === 'needs_attention') return
    if (run.restoration) { await this.prepareRestoration(id); return }
    if (run.nativeWorkbench) { await this.advanceNativeWorkbench(run); return }
    if (run.entry === 'standalone' && run.sourceAtSeq === undefined) {
      let snapshot: ComparisonSnapshot | undefined
      if (!run.layout || run.routes.some(route => route.workspace?.mode !== 'current')) {
        try {
          await inspectSnapshotSource(run.sourceCwd)
          snapshot = await captureComparisonSnapshot(run.sourceCwd, {id: `base-${id}-${randomUUID()}`,
            includeUntracked: run.includeUntracked, expectedFingerprint})
        } catch (error) {
          if (run.mode === 'trial' || !/not a git repository/i.test(message(error))) throw error
        }
      }
      run = await this.mutate(id, value => {value.sourceAtSeq = -1; value.snapshot = snapshot; value.snapshotId = snapshot?.id;
        value.baseCommit = snapshot?.baseCommit; value.snapshotCapturedAt = now(); value.contextPartial = false})
    }
    if (run.sourceAtSeq === undefined) {
      const source = await this.native.observe(run.sourceSessionId)
      const parallel = run.startFrom === 'latest-completed'
      const afterTeam = run.startFrom === 'after-team'
      if (afterTeam) {
        if (source.events.some(event => event.seq > (run.sourceRequestSeq ?? -1) && event.type === 'user/message' &&
            (event.data.message ?? event.data).source?.kind === 'user')) {
          throw new ComparisonError('source-changed', '主线已收到新的用户请求，请从当前任务重新发起。')
        }
        if (!await this.teamReady(run, source)) return
      }
      if (!parallel && run.sourceTurnStartSeq !== undefined) {
        const end = source.events.find(e => e.type === 'turn/end' && e.seq > run.sourceTurnStartSeq!)
        if (!end) return
        const data = end.data as any
        if (data?.reason?.kind !== 'completed') throw new Error('来源回合未正常完成。请回到来源处理后重新发起。')
        if (!afterTeam && source.events.some(e => e.seq > end.seq && ['turn/start', 'user/message'].includes(e.type))) {
          throw new Error('来源已进入之后的回合，本次请求不会自动改用新的上下文。请重新发起。')
        }
        if (sourceRootBusy(source)) throw new Error('来源已经开始新回合或仍有待发消息。请从稳定进度重新发起。')
      } else if (!parallel && sourceRootBusy(source)) return
      const boundary = parallel ? latestSafeBoundary(source.events) : source.latestCompletedSeq
      if (boundary === null) {
        if (parallel) {
          if (run.phase !== 'waiting_source') await this.mutate(id, value => {value.phase='waiting_source'})
          return
        }
        throw new Error('来源会话尚无可继承的已完成轮次。请完成一轮对话后再发起。')
      }
      if (run.trigger === 'tool' && !run.manualSourceRetry) {
        const durableEvents = await this.native.readDurableEvents(run.sourceSessionId).catch(() => undefined)
        const acknowledgementEnd = source.events.find(event => event.type === 'turn/end' && event.seq > (run.sourceTurnStartSeq ?? Infinity))?.seq
        if (!durableEvents || !confirmsToolStart(durableEvents, run, acknowledgementEnd ?? boundary)) {
          throw new Error('未能从来源记录确认本次启动工具已成功。请手动重试准备后继续。')
        }
      }
      validateBoundary(source.events, boundary)
      const beforeHead = lastSourceEvent(source)
      let snapshot: ComparisonSnapshot | undefined
      let gitSource = false
      try { await inspectSnapshotSource(source.cwd); gitSource = true } catch (error) {
        if (run.mode === 'trial' || !/not a git repository/i.test(message(error))) throw new Error(`无法建立共同代码起点。${message(error)}`)
      }
      if (gitSource) snapshot = await captureComparisonSnapshot(source.cwd, {id: `base-${id}-${randomUUID()}`,
        includeUntracked: run.includeUntracked,
        expectedFingerprint:parallel && sourceBusy(source) ? undefined : expectedFingerprint})
      const after = await this.native.observe(run.sourceSessionId)
      if (after.cwd !== source.cwd || (afterTeam && (sourceBusy(after) || after.childrenKnown !== true ||
          !isDeepStrictEqual(source.children, after.children))) || (!parallel && (sourceRootBusy(after) ||
          after.latestCompletedSeq !== boundary || lastSourceEvent(after) !== beforeHead)) ||
          !isDeepStrictEqual(source.events.slice(0,boundary+1),after.events.slice(0,boundary+1)) ||
          after.model?.provider !== source.model?.provider || after.model?.model !== source.model?.model ||
          after.agentPreset !== source.agentPreset || after.permissionMode !== source.permissionMode) {
        throw new Error('准备起点时来源会话发生变化，请从稳定进度重新发起。')
      }
      run = await this.mutate(id, value => { value.sourceAtSeq = boundary; value.sourceCwd = source.cwd;
        value.snapshot = snapshot; value.snapshotId = snapshot?.id; value.baseCommit = snapshot?.baseCommit;
        value.snapshotCapturedAt=now();value.contextPartial=sourceBusy(source) || source.childrenKnown !== true ||
          after.latestCompletedSeq !== boundary || after.activeTurnStartSeq !== null;
        value.phase = 'preparing'; value.error = undefined; value.waitReason = undefined })
    }
    for (const route of run.routes) {
      if (route.phase !== 'pending' && route.phase !== 'preparing') continue
      await this.prepareRoute(id, route.id)
    }
    await this.refresh(id)
  }

  private async advanceNativeWorkbench(run: ComparisonRun): Promise<void> {
    const {id} = run
    if (run.preparationCancelRequested) {
      await this.finishWorkbenchPreparationCancellation(id)
      return
    }
    const cancelled = () => this.workbenchPreparationCancellations.has(id)
    if (cancelled()) return
    if (run.gitSetupRequired) return
    if (run.entry === 'standalone' && !run.snapshot && run.routes.some(route => !route.workspace)) {
      const root = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
      const commit = root && await gitWorktreeHead(root)
      const snapshot = commit ? await captureCommittedComparisonSnapshot(run.sourceCwd) : undefined
      if (run.gitLaunch) await this.assertLaunchSnapshot(run.mergeTarget, snapshot)
      if (cancelled()) return
      run = await this.mutate(id, saved => {
        saved.snapshot = snapshot
        saved.snapshotId = snapshot?.id
        saved.baseCommit = snapshot?.baseCommit
        saved.snapshotCapturedAt = snapshot && now()
        if (!snapshot) for (const route of saved.routes) route.workspace = {mode: 'current'}
      })
    }
    if (run.sourceAtSeq === undefined) {
      const source = await this.native.observe(run.sourceSessionId)
      const waitForTeam = run.startFrom !== 'latest-completed'
      if (source.cwd !== run.sourceCwd) {
        throw new ComparisonError('source-changed', '主线目录已变化，请从当前任务重新发起。')
      }
      if (waitForTeam && run.startFrom && (lastUserRequest(source) ?? -1) > (run.sourceRequestSeq ?? -1)) {
        throw new ComparisonError('source-changed', '主线已收到新的用户请求，请从当前任务重新发起。')
      }
      if (waitForTeam && !await this.teamReady(run, source)) return
      if (cancelled()) return
      const durableEvents = await this.native.readDurableEvents(run.sourceSessionId)
      if (waitForTeam && run.sourceTurnStartSeq !== undefined) {
        const end = durableEvents.find(event => event.type === 'turn/end' && event.seq > run.sourceTurnStartSeq!)
        if (!end || end.data.reason?.kind !== 'completed') {
          throw new ComparisonError('source-failed', '主线回合未正常完成，请从当前会话重新打开工作台。')
        }
        if (run.trigger === 'tool' && !run.manualSourceRetry && !confirmsToolStart(durableEvents, run, end.seq)) {
          throw new ComparisonError('tool-unconfirmed', '宿主 尚未确认本次发起，请从主线重新打开工作台。')
        }
      }
      const boundary = latestSafeBoundary(durableEvents) ?? -1
      if (waitForTeam && source.latestCompletedSeq !== null && boundary !== source.latestCompletedSeq) {
        throw new ComparisonError('source-changed', '暂时无法确认主线汇总后的完整上下文，请从当前任务重新发起。')
      }
      const root = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
      const commit = root && await gitWorktreeHead(root)
      if (run.gitLaunch && !run.chatOnly && !commit) {
        await this.mutate(id, saved => { saved.gitSetupRequired = true; saved.phase = 'preparing'; saved.waitReason = undefined })
        return
      }
      const launch = run.gitLaunch && !run.chatOnly && !run.mergeTarget ? await this.recordGitLaunch(await this.inspectGit(run.sourceCwd)) : undefined
      const snapshot = commit && !run.chatOnly ? await captureCommittedComparisonSnapshot(run.sourceCwd) : undefined
      if (run.gitLaunch && !run.chatOnly) await this.assertLaunchSnapshot(launch?.mergeTarget ?? run.mergeTarget, snapshot)
      const after = await this.native.observe(run.sourceSessionId)
      if (after.cwd !== source.cwd ||
          !isDeepStrictEqual(source.events.slice(0, boundary + 1), after.events.slice(0, boundary + 1)) ||
          (waitForTeam && (sourceBusy(after) || after.childrenKnown !== true ||
            lastSourceEvent(source) !== lastSourceEvent(after) || !isDeepStrictEqual(source.children, after.children)))) {
        throw new ComparisonError('source-changed', '准备外援起点时主线或子任务发生变化，请从当前任务重新发起。')
      }
      if (cancelled()) return
      run = await this.mutate(id, saved => {
        if (launch) Object.assign(saved, launch)
        saved.sourceAtSeq = boundary
        saved.snapshot = snapshot
        saved.snapshotId = snapshot?.id
        saved.baseCommit = snapshot?.baseCommit
        saved.snapshotCapturedAt = snapshot && now()
        if (!snapshot) {
          saved.mode = 'plan'
          for (const route of saved.routes) route.workspace = {mode: 'current'}
        }
        saved.contextPartial = sourceBusy(after) || after.childrenKnown !== true || boundary !== (after.latestCompletedSeq ?? -1)
        saved.phase = 'preparing'
        saved.error = undefined
        saved.waitReason = undefined
      })
    }
    if (cancelled()) return
    const preparingRouteIds = new Set(run.routes.filter(route => ['pending', 'preparing'].includes(route.phase)).map(route => route.id))
    await this.prepareNativeRoutes(run, run.routes.filter(route => !isNativeMainline(run, route) && preparingRouteIds.has(route.id)))
    if (cancelled()) return
    if (run.trigger === 'tool' && run.question && !run.initialToolBroadcastCancelled) {
      await this.refreshMainline(id)
      const prepared = await this.read(id)
      if (cancelled()) return
      const broadcastId = `initial-${id}`
      let batch = prepared.broadcasts?.find(saved => saved.id === broadcastId)
      const initialReservation = !batch
      if (!batch) {
        const routeIds = prepared.routes.filter(route => !isNativeMainline(prepared, route) && !route.additionRequestId &&
          !route.detachedAt && route.phase !== 'cancelled')
          .map(route => route.id)
        if (routeIds.length) batch = await this.reserveBroadcast(prepared,
          {clientRequestId: broadcastId, routeIds, text: run.question}, {applyPreset: true, allowUnconfigured: true})
      }
      if (batch) {
        const reserved = await this.read(id)
        const selectedBatch = batch
        await Promise.all(batch.routeIds.map(async routeId => {
          if (cancelled() || !initialReservation && !preparingRouteIds.has(routeId)) return
          const target = this.broadcastTarget(reserved, selectedBatch.id, routeId)
          if (target && ['not-sent', 'uncertain'].includes(target.dispatch.phase)) {
            if (target.dispatch.phase === 'not-sent' && !await this.native.readSelectedModel(target.route.sessionId).catch(() => undefined)) {
              await this.setDispatchPhase(id, routeId, target.dispatch.id, 'not-sent', '请在此窗口选择模型，然后继续本次请求。')
              return
            }
            if (!cancelled()) await this.sendBroadcastTarget(id, selectedBatch, target.route, target.dispatch, undefined, undefined)
          }
        }))
      }
    }
    if (cancelled()) return
    const running = await this.mutate(id, saved => {
      if (saved.preparationCancelRequested) return
      saved.phase = 'running'; saved.waitReason = undefined
    })
    if (!running.preparationCancelRequested) await this.refresh(id)
  }

  async resumeGitLaunch(id: string, chatOnly = false) {
    return this.locked(id, async () => {
      const run = await this.read(id)
      this.requireActiveRun(run)
      if (!run.gitSetupRequired) return run
      if (run.phase === 'cancelled') throw new ComparisonError('bad-state', '此工作台已取消。')
      const git = chatOnly ? undefined : await this.inspectGit(run.sourceCwd)
      const launch = git && await this.recordGitLaunch(git)
      if (!chatOnly && run.mode === 'trial' && this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
        throw new ComparisonError('unavailable', '当前系统没有可验证的候选工作区写入沙箱。')
      }
      const configured = await this.mutate(id, saved => {
        saved.gitSetupRequired = undefined
        saved.chatOnly = chatOnly ? true : undefined
        if (launch) Object.assign(saved, launch)
      })
      if (run.nativeWorkbench && !chatOnly) {
        this.prepareWorkbenchInBackground(id, () => this.advance(id))
        return configured
      }
      try { await this.advance(id) } catch (error) { await this.fail(id, error) }
      return this.read(id)
    })
  }

  private async editableWorkbench(id: string): Promise<ComparisonRun> {
    const run = await this.read(id)
    this.requireActiveRun(run)
    if (run.archivedAt || run.workbenchArchiveRollback || run.workbenchDeletion) {
      throw new ComparisonError('bad-state', '工作台已归档或正在整理，请恢复后再管理窗口。')
    }
    if (!run.nativeWorkbench || run.restoration || !['ready', 'running', 'preparing'].includes(run.phase) ||
        run.sourceAtSeq === undefined || run.gitSetupRequired) {
      throw new ComparisonError('bad-state', '请等工作台准备完成后再管理窗口。')
    }
    return run
  }

  private checkWorkbenchCapacity(run: ComparisonRun): void {
    const count = run.routes.filter(route => !route.cleanedAt && !route.detachedAt).length
    if (count >= 6) throw new ComparisonError('bad-state', '一个工作台最多同时显示 6 个窗口。')
  }

  private async appendWorkbenchWindows(run: ComparisonRun, count: number, amount: number, layout: LayoutPresetId, key: string,
    workspaceSnapshot?: ComparisonSnapshot) {
    const rememberModels = run.entry === 'standalone' && Boolean(run.layout)
    const models = rememberModels ? (await this.settings()).layoutModels?.[layout] : undefined
    const workspace = run.chatOnly || !routeBaseline(run, {}) ? {mode: 'current' as const} : undefined
    const titles = new Set(run.routes.map(route => route.title))
    let ordinal = run.routes.length + 1
    const routes = await Promise.all(Array.from({length: amount}, async (_, offset): Promise<ComparisonRoute> => {
      const index = count + offset
      const id = randomUUID()
      while (titles.has(`窗口 ${ordinal}`)) ordinal++
      const title = `窗口 ${ordinal++}`
      titles.add(title)
      const model = models?.[index]
      const validModel = model && await this.options.validateModel(model).then(() => model, () => undefined)
      return {id, title, generatedTitle: true, instruction: '', sessionId: `session-comparison-${id}-1`,
        phase: 'pending', attempt: 1, dispatches: [], additionRequestId: key, workspace,
        ...(workspaceSnapshot ? {workspaceSnapshot} : {}),
        ...(rememberModels ? {layoutModelSlot: {layout, index}} : {}), ...(validModel ? {model: validModel} : {})}
    }))
    const appended = await this.mutate(run.id, (saved, state) => {
      this.rememberWorkbenchLayout(saved, layout)
      saved.routes.push(...routes)
      if (saved.entry === 'task') state.lastTaskWindowCount = count + amount
      saved.phase = 'preparing'
    })
    this.prepareWorkbenchInBackground(run.id, async () => {
      const pending = await this.read(run.id)
      if (pending.phase === 'preparing') await this.advanceNativeWorkbench(pending)
    })
    return appended
  }

  private rememberWorkbenchLayout(run: ComparisonRun, layout: LayoutPresetId) {
    const previous = run.layout
    if (!previous || previous === layout) return
    if (run.entry === 'standalone') {
      for (const [index, route] of run.routes.filter(route => !route.cleanedAt && !route.detachedAt).entries()) {
        route.layoutModelSlot = {layout, index}
        route.layoutModelSince = Date.now()
      }
    }
    run.layout = layout
  }

  private canMoveWorkbenchWindow(run: ComparisonRun, route: ComparisonRoute) {
    return !isNativeMainline(run, route) && run.selection?.routeId !== route.id && !route.cleanedAt &&
      !route.directDeleteIntent && !route.purgeIntent && !this.archivedWorkbenchSessions().has(route.sessionId)
  }

  private async workbenchResizeGit(run: ComparisonRun, options?: {includeDirty?: boolean}) {
    const original = routeBaseline(run, {})
    if (run.chatOnly || !original?.repositoryIdentity || original.commit !== original.baseCommit) return undefined
    const git = await this.inspectGit(run.sourceCwd, options)
    const sourceChanged = () => new ComparisonError('source-changed', '主线目录或仓库已变化，请核对工作台的项目目录。')
    if (git.status !== 'ready' || git.root !== original.repoRoot) {
      throw sourceChanged()
    }
    const branch = run.mergeTarget ? run.mergeTarget.branch : git.branch
    const ref = run.mergeTarget && branch ? `refs/heads/${branch}` : 'HEAD'
    const revision = ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']
    const [repositoryIdentity, latestCommit] = await Promise.all([
      readComparisonRepositoryIdentity(git.root),
      ref === 'HEAD' ? git.head : comparisonStorageGit(git.root, revision).catch(() => undefined),
    ])
    if (repositoryIdentity !== original.repositoryIdentity) throw sourceChanged()
    if (!latestCommit) throw new ComparisonError('source-changed', '无法读取主线分支的提交，请在 Git 中核对。')
    return {original, branch, latestCommit, dirty: git.dirty === true, ref, revision}
  }

  async previewWorkbenchResize(id: string, target: unknown, expected: unknown) {
    const {layout, windowIds} = workbenchResizeLayout(target, expected)
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id)
      const current = run.routes.filter(route => !route.cleanedAt && !route.detachedAt).map(route => route.id)
      if (run.phase === 'preparing' || !isDeepStrictEqual(current, windowIds)) {
        throw new ComparisonError('bad-state', '窗口已变化，请重新选择布局。')
      }
      const git = current.length < layout.count ? await this.workbenchResizeGit(run) : undefined
      return git ? {git: {originalCommit: git.original.baseCommit, latestCommit: git.latestCommit,
        branch: git.branch, dirty: git.dirty}} : {}
    })
  }

  async resizeWorkbench(id: string, target: unknown, expected: unknown, removals: unknown, base?: unknown) {
    const {layout, windowIds} = workbenchResizeLayout(target, expected)
    const adding = windowIds.length < layout.count
    if (!Array.isArray(removals) || new Set(removals).size !== removals.length || removals.some(routeId => !windowIds.includes(routeId)) ||
        removals.length !== Math.max(0, windowIds.length - layout.count)) {
      throw new ComparisonError('bad-request', '请选择正确数量的窗口。')
    }
    if (base !== undefined && (!adding || !base || typeof base !== 'object' || !('choice' in base) || !('commit' in base) ||
        (base.choice !== 'original' && base.choice !== 'latest') || typeof base.commit !== 'string' ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base.commit))) {
      throw new ComparisonError('bad-request', '请选择有效的扩容起点。')
    }
    const selection = base as {choice: 'original' | 'latest'; commit: string} | undefined
    const additionKey = adding ? createHash('sha256').update(JSON.stringify([layout.id, windowIds, selection?.choice, selection?.commit])).digest('hex') : ''
    const removed = new Set<string>(removals)
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id)
      const open = run.routes.filter(route => !route.cleanedAt && !route.detachedAt)
      const current = open.map(route => route.id)
      const kept = windowIds.filter(routeId => !removed.has(routeId))
      // A lost response can be retried after the requested membership has already been saved.
      if (current.length === layout.count && kept.every((routeId, index) => routeId === current[index]) &&
          (!adding || open.slice(kept.length).every(route => route.additionRequestId === additionKey)) &&
          removals.every(routeId => run.routes.some(route => route.id === routeId && route.detachedAt))) return run
      if (run.phase === 'preparing' || !isDeepStrictEqual(current, windowIds)) {
        throw new ComparisonError('bad-state', '窗口已变化，请重新选择布局。')
      }
      if (adding) {
        let snapshot: ComparisonSnapshot | undefined
        if (selection) {
          const git = await this.workbenchResizeGit(run, {includeDirty: false})
          if (!git || selection.commit !== (selection.choice === 'original' ? git.original.baseCommit : git.latestCommit)) {
            throw staleResizeBase()
          }
          if (selection.commit !== git.original.baseCommit) {
            snapshot = await captureCommittedComparisonSnapshot(run.sourceCwd, {ref: git.ref}).catch(async error => {
              const head = await comparisonStorageGit(git.original.repoRoot, git.revision).catch(() => undefined)
              if (head !== selection.commit) throw staleResizeBase()
              throw error
            })
            if (snapshot.baseCommit !== selection.commit || snapshot.repositoryIdentity !== git.original.repositoryIdentity) {
              throw staleResizeBase()
            }
          }
        }
        return this.appendWorkbenchWindows(run, open.length, layout.count - open.length, layout.id, additionKey, snapshot)
      }
      if (open.some(route => removed.has(route.id) && !this.canMoveWorkbenchWindow(run, route))) {
        throw new ComparisonError('bad-state', '所选窗口暂不能移出，请重新选择。')
      }
      return this.mutate(id, (saved, state) => {
        const detachedAt = now()
        for (const route of saved.routes) if (removed.has(route.id)) route.detachedAt = detachedAt
        this.rememberWorkbenchLayout(saved, layout.id)
        if (saved.entry === 'task' && layout.count >= 2) state.lastTaskWindowCount = layout.count
      })
    })
  }

  async reorderWorkbenchWindows(id: string, windowIds: unknown, expectedWindowIds: unknown): Promise<ComparisonRun> {
    if (!Array.isArray(windowIds) || !Array.isArray(expectedWindowIds) || windowIds.length < 2 || windowIds.length > 6 ||
        windowIds.length !== expectedWindowIds.length || new Set(windowIds).size !== windowIds.length ||
        new Set(expectedWindowIds).size !== expectedWindowIds.length ||
        windowIds.some(routeId => typeof routeId !== 'string' || !expectedWindowIds.includes(routeId))) {
      throw new ComparisonError('bad-request', '请选择正确的窗口顺序。')
    }
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id)
      if (run.phase === 'preparing') {
        throw new ComparisonError('bad-state', '此工作台暂不能调整窗口顺序。')
      }
      const activeIds = run.routes.filter(route => !route.cleanedAt && !route.detachedAt).map(route => route.id)
      const current = orderedWorkbenchWindowIds(run.windowOrder, activeIds)
      if (isDeepStrictEqual(current, windowIds)) return run
      if (!isDeepStrictEqual(current, expectedWindowIds)) {
        throw new ComparisonError('stale', '窗口顺序已变化，请再试一次。')
      }
      const active = new Set(activeIds)
      const all = orderedWorkbenchWindowIds(run.windowOrder, run.routes.map(route => route.id))
      let index = 0
      return this.mutate(id, saved => {
        // Keep detached windows in their saved slots so they can return to their previous position.
        saved.windowOrder = all.map(routeId => active.has(routeId) ? windowIds[index++] : routeId)
      })
    })
  }

  async setWorkbenchWindowAttached(id: string, routeId: string, attached: boolean): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id)
      const route = run.routes.find(route => route.id === routeId)
      if (run.phase === 'preparing' || !route || !route.cwd || !this.canMoveWorkbenchWindow(run, route)) {
        throw new ComparisonError('bad-state', '此会话暂不能移出或加回工作台。')
      }
      if (attached === !route.detachedAt) return run
      if (attached) {
        this.checkWorkbenchCapacity(run)
        if (!route.releasedWorktree) {
          const observation = await this.native.observe(route.sessionId)
          const cwd = await this.checkedDirectory(observation.cwd)
          if (cwd !== route.cwd) {
            const projectRoot = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
            const repoRoot = await gitWorktreeRoot(cwd).catch(() => undefined)
            if (!projectRoot || !repoRoot || !(await registeredWorktrees(projectRoot, {includeRoot: true})).some(tree => tree.path === repoRoot)) {
              throw new ComparisonError('source-changed', '此会话已移到其他项目目录，请先切回本项目的工作树。')
            }
            if (repoRoot !== route.repoRoot) {
              await this.setNativeWorktree(run, route, repoRoot === projectRoot ? {mode: 'current'} : {mode: 'existing', path: repoRoot}, cwd)
            }
          }
        }
      }
      else if (run.routes.filter(item => !item.cleanedAt && !item.detachedAt).length <= 1) {
        throw new ComparisonError('bad-state', '请至少在工作台保留一个窗口。')
      }
      const updated = await this.mutate(id, (saved, state) => {
        const member = saved.routes.find(item => item.id === routeId)!
        member.detachedAt = attached ? undefined : now()
        const count = saved.routes.filter(item => !item.cleanedAt && !item.detachedAt).length
        this.rememberWorkbenchLayout(saved, LAYOUT_PRESET_LIST.find(layout => layout.count >= count)!.id)
        if (saved.entry === 'task' && count >= 2) state.lastTaskWindowCount = count
      })
      if (!attached) return updated
      await this.refresh(id)
      return this.read(id)
    })
  }

  private async prepareNativeRoutes(run: ComparisonRun, routes: ComparisonRoute[]): Promise<void> {
    const linkedRoutes = routes.filter(route => {
      const snapshot = routeBaseline(run, route)
      return !route.workspace && snapshot?.repositoryIdentity && snapshot.commit === snapshot.baseCommit
    })
    const prepareRoutes = async (queueAllocation?: RouteAllocationQueue) => {
      const results = await Promise.allSettled(routes.map(route =>
        this.prepareRoute(run.id, route.id, route.workspace?.mode === 'current' ? undefined : queueAllocation)))
      const failure = results.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    }
    if (linkedRoutes.length < 2) return prepareRoutes()
    await this.locked('worktree:allocation', async () => {
      // Keep cleanup and reassignment excluded until all session bindings are durable.
      // Within the lock, serialize Git allocation and overlap the native session setup.
      const projectRoots = new Map<string, Promise<string>>()
      const readProjectRoot: RouteProjectRoot = sourceRoot => {
        const existing = projectRoots.get(sourceRoot)
        if (existing) return existing
        const projectRoot = this.primaryCheckoutProjectRoot(run, sourceRoot)
        projectRoots.set(sourceRoot, projectRoot)
        return projectRoot
      }
      let pendingAllocation = Promise.resolve()
      const queueAllocation: RouteAllocationQueue = prepare => {
        const next = pendingAllocation.then(() => prepare(readProjectRoot))
        pendingAllocation = next.then(() => undefined, () => undefined)
        return next
      }
      await prepareRoutes(queueAllocation)
    })
  }

  private async prepareRoute(id: string, routeId: string, queueAllocation?: RouteAllocationQueue): Promise<void> {
    const cancelled = () => this.workbenchPreparationCancellations.has(id)
    if (cancelled()) return
    const run = await this.mutate(id, r => { const route = r.routes.find(c => c.id === routeId)!; route.phase = 'preparing'; route.error = undefined })
    if (run.preparationCancelRequested) return
    const route = run.routes.find(c => c.id === routeId)!
    try {
      const prepareSession = async (directory: RouteDirectory, finishExistingTransaction = false) => {
        if (cancelled() && !finishExistingTransaction) return
        await this.createRouteSession(run, route, directory)
        await this.mutate(id, saved => {
          Object.assign(saved.routes.find(candidate => candidate.id === routeId)!, directory, {
            phase: saved.nativeWorkbench || (saved.entry === 'standalone' && !saved.question)
              ? 'idle' : saved.attachments.length ? 'needs-attachments' : 'pending',
          })
        }, false, 'workbench')
      }
      const prepare = async (readProjectRoot?: RouteProjectRoot) => {
        if (cancelled()) return
        const directory = await this.routeDirectory(run, route, undefined, {readProjectRoot})
        const allocation = route.allocatedWorktree
        if (queueAllocation && !route.workspace && allocation?.path === directory.repoRoot && allocation.linked?.ready) return directory
        // Legacy materialized checkouts have no standalone allocation record; finish binding the checkout.
        const unrecordedCheckout = !route.workspace && !allocation && Boolean(routeBaseline(run, route))
        await prepareSession(directory, unrecordedCheckout)
      }
      if (queueAllocation) {
        const directory = await queueAllocation(prepare)
        if (directory) await prepareSession(directory)
      } else if (route.workspace?.mode === 'create' || route.workspace?.mode === 'existing' ||
          (run.nativeWorkbench && !route.workspace && routeBaseline(run, route))) await this.locked('worktree:allocation', prepare)
      else await prepare()
      if (!run.nativeWorkbench && !run.attachments.length && (run.entry !== 'standalone' || run.question)) await this.sendInitial(id, routeId)
    } catch (error) {
      await this.mutate(id, r => { const candidate = r.routes.find(c => c.id === routeId)!; candidate.phase = 'failed'; candidate.error = message(error) }, false, 'workbench')
    }
  }

  private createRouteSession(run: ComparisonRun, route: ComparisonRoute, directory: RouteDirectory) {
    const readOnly = Boolean(run.chatOnly || (route.additionRequestId && route.workspace?.mode === 'current'))
    return this.native.createCandidate({sessionId: route.sessionId, sourceSessionId: run.sourceSessionId,
      atSeq: run.sourceAtSeq!, cwd: directory.cwd, repoRoot: directory.repoRoot, model: route.model, mode: readOnly ? 'plan' : run.mode,
      title: route.title, runId: run.id, instruction: route.instruction, testCommand: run.testCommand,
      sourceCwd: run.sourceCwd, ...(run.entry === 'standalone' ? {standalone: true} : {}),
      ...(run.nativeWorkbench ? {nativeWorkbench: true} : {}),
      ...(readOnly ? {chatOnly: true, taskMode: 'plan' as const} : run.nativeWorkbench && run.entry === 'task' && !isNativeMainline(run, route)
        ? {taskMode: route.taskMode ?? run.mode} : run.gitLaunch && run.entry === 'standalone'
          ? {taskMode: run.chatOnly ? 'plan' : 'trial'} : {}),
      ...(run.entry === 'standalone' && run.layout ? {layoutManaged: true} : {})})
  }

  private async routeDirectory(run: ComparisonRun, route: ComparisonRoute,
    saveAllocation?: (allocation: NonNullable<ComparisonRoute['allocatedWorktree']>) => Promise<unknown>,
    {readProjectRoot, deferBaseline = false}: {readProjectRoot?: RouteProjectRoot; deferBaseline?: boolean} = {}): Promise<RouteDirectory> {
    const choice = route.workspace
    if (!run.nativeWorkbench) assertWorkspaceMode(choice, run.mode)
    const snapshot = routeBaseline(run, route)
    const routeKey = `${route.id}-${route.attempt}`
    const linkedSnapshot = run.nativeWorkbench && !choice && snapshot?.repositoryIdentity &&
      snapshot.commit === snapshot.baseCommit ? snapshot : undefined
    if (!choice && snapshot) {
      if (route.cwd && route.repoRoot && !route.allocatedWorktree) return {cwd: route.cwd, repoRoot: route.repoRoot, branch: route.branch}
      if (!linkedSnapshot || (!route.allocatedWorktree && await this.hasLegacyRouteDirectory(snapshot, routeKey))) {
        const checkout = await materializeComparisonSnapshot(snapshot, routeKey,
          run.worktree ? {preferences: run.worktree, windowTitle: route.title, createdAt: run.createdAt,
            projectRoot: await this.originalProjectRoot(run)} : undefined)
        return {cwd: checkout.cwd, repoRoot: checkout.repoRoot, branch: checkout.branch}
      }
    }
    if ((!choice && !linkedSnapshot) || choice?.mode === 'current') {
      if (!run.nativeWorkbench && run.mode !== 'plan') throw new ComparisonError('unavailable', '并行试做需要 Git 项目。')
      const cwd = await this.checkedDirectory(run.sourceCwd)
      const [repoRoot, branch] = await Promise.all([
        run.nativeWorkbench ? gitWorktreeRoot(cwd).catch(() => cwd) : cwd,
        gitWorktreeBranch(cwd).catch(() => undefined),
      ])
      return {cwd, repoRoot, branch}
    }
    const sourceRoot = linkedSnapshot?.repoRoot ?? await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
    if (!sourceRoot) throw new ComparisonError('unavailable', '选择或新建工作树需要 Git 项目。')
    const persistAllocation = async (allocation: NonNullable<ComparisonRoute['allocatedWorktree']>) => {
      if (saveAllocation) await saveAllocation(allocation)
      else await this.mutate(run.id, value => {
        value.routes.find(candidate => candidate.id === route.id)!.allocatedWorktree = allocation
      }, false, 'workbench')
      route.allocatedWorktree = allocation
    }
    let path: string
    if (choice?.mode === 'existing') {
      path = await this.checkedDirectory(choice.path)
      this.assertWritableWorktreeLocation(run, path)
    }
    else if (route.allocatedWorktree) path = route.allocatedWorktree.path
    else {
      // A linked continuation can start another workbench. Keep sibling worktrees next to the primary project.
      const projectRoot = linkedSnapshot
        ? await (readProjectRoot?.(sourceRoot) ?? this.primaryCheckoutProjectRoot(run, sourceRoot))
        : await this.originalProjectRoot(run)
      const suffix = route.id.slice(0, 12) + '-' + route.attempt
      const creation = choice?.mode === 'create' ? choice : undefined
      const destination = await this.worktreeDestination(run, sourceRoot, projectRoot,
        {title: route.title, createdAt: run.createdAt, suffix, choice: creation})
      path = destination.path
      const {branch} = destination
      const baseRef = creation?.baseRef ?? (run.nativeWorkbench && run.entry === 'task' ? run.baseCommit : undefined) ?? 'HEAD'
      if (linkedSnapshot?.repositoryIdentity || creation) {
        const [repositoryIdentity, commit] = await Promise.all([
          linkedSnapshot?.repositoryIdentity ?? readComparisonRepositoryIdentity(sourceRoot),
          linkedSnapshot?.commit ?? comparisonStorageGit(sourceRoot, ['rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}']),
        ])
        const allocation = {path, branch, createdBranch: branch, linked: {repoRoot: sourceRoot, repositoryIdentity, commit}}
        await reserveNamedWorktree(allocation)
        await persistAllocation(allocation)
      } else {
        const allocation = await createNamedWorktree(sourceRoot, path, branch, baseRef)
        path = allocation.path
        await persistAllocation(allocation)
      }
    }
    const allocation = route.allocatedWorktree
    if (allocation?.linked) {
      if (allocation.linked.repoRoot !== sourceRoot || (linkedSnapshot
        ? allocation.linked.repositoryIdentity !== linkedSnapshot.repositoryIdentity || allocation.linked.commit !== linkedSnapshot.commit
        : choice?.mode !== 'create' ||
          allocation.linked.repositoryIdentity !== await readComparisonRepositoryIdentity(sourceRoot))) {
        throw new ComparisonError('source-changed', '工作树与本次对比的共同起点不一致。')
      }
      const ready = await ensureReservedNamedWorktree({...allocation, linked: allocation.linked})
      if (ready.linked !== allocation.linked) await persistAllocation(ready)
    }
    const tree = allocation?.linked
      ? path !== sourceRoot && !path.split(sep).includes('.qask-recycle') ? allocation : undefined
      : (await registeredWorktrees(sourceRoot)).find(item => item.path === path)
    if (!tree || (route.allocatedWorktree && tree.branch !== route.allocatedWorktree.branch)) {
      throw new ComparisonError('bad-request', '所选目录已不是此项目的可用工作树。')
    }
    const {runs} = await this.store.readMetadata()
    if (choice?.mode === 'existing' && this.worktreeQuarantines(runs).some(quarantine => within(quarantine, path))) {
      throw new ComparisonError('in-use', '这棵工作树在回收区，请先从「清理工作树」恢复目录。')
    }
    if (runs.some(value => value.routes.some(candidate => candidate.id !== route.id && !candidate.cleanedAt &&
      (value.id === run.id || (!value.dismissedAt && unfinished.has(candidate.phase))) &&
      (candidate.repoRoot === path || candidate.allocatedWorktree?.path === path || candidate.pendingWorkspace?.allocated?.path === path ||
        candidate.workspaceTransition?.allocated?.path === path || candidate.workspaceTransition?.destinationCwd === path ||
        candidate.implementationPreparation?.allocated?.path === path ||
        candidate.implementationPreparationHistory?.some(preparation => preparation.allocated?.path === path))))) {
      throw new ComparisonError('in-use', '此工作树已分配给其他窗口。')
    }
    if (!run.nativeWorkbench && run.mode === 'trial') {
      const refs = await this.native.readSessionReferences(path)
      if (refs.some(ref => ref.sessionId !== route.sessionId && !ref.archived)) {
        throw new ComparisonError('in-use', '其他会话仍使用此工作树，请选择另一个目录。')
      }
    }
    const cwd = await this.checkedDirectory(join(path, linkedSnapshot?.cwdRelative ?? relative(sourceRoot, run.sourceCwd)))
    if (!within(path, cwd) || await gitWorktreeRoot(cwd) !== path) throw new ComparisonError('bad-request', '工作树不包含当前项目子目录。')
    if (deferBaseline || linkedSnapshot || (run.nativeWorkbench && run.entry === 'standalone')) return {cwd, repoRoot: path, branch: tree.branch}
    const baseline = await captureResultSnapshot(cwd, {id: `workspace-${route.id}-${route.attempt}-${randomUUID()}`})
    return {cwd, repoRoot: path, branch: tree.branch, workspaceSnapshot: baseline}
  }

  private async hasLegacyRouteDirectory(snapshot: ComparisonSnapshot, routeKey: string): Promise<boolean> {
    const store = await realpath(comparisonStorageRoot())
    const existing = (path: string) => lstat(path).then(() => true, error => {
      if (error.code === 'ENOENT') return false
      throw error
    })
    return await existing(comparisonRouteLayoutPath(store, snapshot.id, routeKey)) ||
      await existing(comparisonRouteLocation(store, snapshot, routeKey).originalPath)
  }

  private async worktreeDestination(run: ComparisonRun, sourceRoot: string, projectRoot: string,
    {title, createdAt, suffix, choice}: {title: string; createdAt: string; suffix: string; choice?: WorktreeCreation}) {
    const preferences = run.worktree ?? defaultWorktreePreferences
    const location = this.worktreeParent(preferences, projectRoot)
    const parent = preferences.location === 'custom' ? await this.checkedDirectory(location) : location
    this.assertWritableWorktreeLocation(run, parent)
    if (within(sourceRoot, parent) || within(projectRoot, parent)) throw new ComparisonError('bad-request', '工作树目录必须在项目之外。')
    await mkdir(parent, {recursive: true, mode: 0o700})
    const canonicalParent = await realpath(parent)
    if (within(sourceRoot, canonicalParent) || within(projectRoot, canonicalParent)) throw new ComparisonError('bad-request', '工作树目录必须在项目之外。')
    await this.assertWorktreeParentOutsideGit(canonicalParent)
    const branch = choice?.branch ?? preferences.branchPrefix + (preferences.branchPrefix.endsWith('/') ? '' : '-') + suffix
    const name = choice?.directoryName ?? comparisonWorktreeName(preferences.nameTemplate, basename(projectRoot), title, createdAt) + '-' + suffix
    return {path: join(canonicalParent, name), branch}
  }

  private assertWritableWorktreeLocation(run: ComparisonRun, directory: string): void {
    if (!run.gitLaunch || run.chatOnly || run.mode !== 'trial') return
    const reason = this.native.worktreeLocationError?.(directory, run.sourceCwd)
    if (reason) throw new ComparisonError('worktree-location', reason, 400)
  }

  private async assertWorktreeParentOutsideGit(directory: string): Promise<void> {
    if (await gitWorktreeRoot(directory).catch(() => undefined)) {
      throw new ComparisonError('bad-request', '请选择其他 Git 项目之外的工作树位置。')
    }
  }

  private async primaryCheckoutProjectRoot(run: ComparisonRun, sourceRoot: string): Promise<string> {
    const primary = (await listWorktrees(sourceRoot))[0]?.path
    return (primary && await realpath(primary).catch(() => undefined)) || this.originalProjectRoot(run)
  }

  private async originalProjectRoot(run: ComparisonRun): Promise<string> {
    const runs = run.parentRunId ? (await this.store.readMetadata()).runs : []
    const visited = new Set<string>()
    let current = run
    while (current.parentRunId && !visited.has(current.id)) {
      visited.add(current.id)
      const parent = runs.find(item => item.id === current.parentRunId)
      if (!parent) break
      current = parent
    }
    const snapshot = await readSnapshotReference(current.snapshot).catch(() => undefined)
    return snapshot?.projectRoot ?? snapshot?.repoRoot ?? current.sourceCwd
  }

  private instruction(run: ComparisonRun, route: ComparisonRoute, question: string): string {
    if (run.nativeWorkbench) {
      // No read-only/writable mode switch any more: a window in its own worktree may
      // implement directly, so there is no "just give a plan first" hint to add.
      return [question, route.instruction,
        run.testCommand ? `验收命令：${run.testCommand}` : ''].filter(Boolean).join('\n\n')
    }
    return [question, '', '这是一次独立方案对比。继承的聊天记录是共同历史；只处理上面的新问题，不重复执行历史指令。',
      `当前路线工作目录：${route.cwd}。历史记录中的其他目录仅供理解，不要修改来源或其他路线。`,
      !routeBaseline(run, route) && route.cwd === run.sourceCwd ? '当前读取用户所选项目的实时文件，未固定代码快照；仅只读讨论，不能实施或清理该目录。' : '',
      route.instruction ? `本路线侧重点：${route.instruction}` : '',
      run.mode === 'plan' && !route.implementationEnabled ? '先出方案，不实施。按「核心做法、改动范围、风险、验证方法」给出具体方案。' : '在当前路线工作目录实施并验证。回复包括「核心做法、改动范围、风险、验证结果」。不要提交、推送或修改其他目录。',
      run.testCommand ? `共同验收命令：${run.testCommand}。只读方案阶段说明如何验证；实施阶段实际执行并报告输出。` : '',
      run.contextPartial ? '原主线及其子任务可能仍在运行。对话只继承标记位置前的完整回合；未包含其后继续执行的结果。不要控制或等待历史中的子任务。' : '',
      !run.snapshot && route.cwd !== run.sourceCwd ? '本次只继承对话材料，未复制来源目录文件。不要假定当前目录包含原项目。' : '',
      '不要再次调用 start_comparison 创建候选。结果由用户选择。'].filter(Boolean).join('\n')
  }

  private async sendInitial(id: string, routeId: string, receipts?: string[]): Promise<void> {
    const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)!
    if (route.dispatches.length) return
    await this.send(id, routeId, run.question, 'queue', receipts, true)
  }

  private async send(id: string, routeId: string, question: string, mode: 'queue' | 'steer', receipts?: string[], initial = false,
    purpose?: 'implementation', broadcastId?: string): Promise<void> {
    const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)!
    const createdAt = now()
    const dispatch: ComparisonDispatch = {id: randomUUID(), requestId: randomUUID(), question, broadcastId,
      text: initial ? this.instruction(run, route, question) : question, mode, initial, purpose,
      hasAttachments: Boolean(receipts?.length), phase: 'uncertain', createdAt, uncertainSince: createdAt}
    await this.store.update(db => {
      const saved = db.runs.find(item => item.id === id)!
      const target = saved.routes.find(item => item.id === routeId)!
      target.dispatches.push(dispatch)
      target.phase = 'uncertain'
      saved.phase = 'running'
      saved.updatedAt = now()
    })
    await this.admitDispatch(id, route, dispatch, receipts)
  }

  private async setDispatchPhase(id: string, routeId: string, dispatchId: string,
    phase: ComparisonDispatch['phase'], error?: string, reAdmitting = false, view?: 'workbench'): Promise<ComparisonRun> {
    return this.mutate(id, run => {
      const route = run.routes.find(candidate => candidate.id === routeId)!
      const dispatch = route.dispatches.find(candidate => candidate.id === dispatchId)!
      if (phase === 'cancelled' && dispatch.phase === 'not-sent') dispatch.cancelledBeforeAdmission = true
      if (reAdmitting) delete dispatch.cancelledBeforeAdmission
      if (reAdmitting || phase === 'cancelled' || phase === 'running') delete dispatch.admissionCancelRequested
      if (phase === 'uncertain') {
        if (dispatch.phase !== 'uncertain' || reAdmitting) dispatch.uncertainSince = now()
      } else delete dispatch.uncertainSince
      dispatch.phase = phase
      dispatch.error = error
      if (route.dispatches.at(-1)?.id === dispatchId) {
        route.phase = phase
        route.error = error
      }
      if (phase === 'uncertain' && run.phase === 'ready') run.phase = 'running'
    }, false, view)
  }

  private async admitDispatch(id: string, route: ComparisonRoute, dispatch: ComparisonDispatch, receipts?: string[]): Promise<void> {
    const current = (await this.read(id)).routes.find(item => item.id === route.id)?.dispatches.find(item => item.id === dispatch.id)
    if (current?.cancelledBeforeAdmission || current?.admissionCancelRequested) return
    if (dispatch.phase !== 'uncertain') {
      await this.setDispatchPhase(id, route.id, dispatch.id, 'uncertain')
    }
    try {
      const delivered = await this.deliverDispatch(await this.read(id), route, dispatch, receipts)
      await this.setDispatchPhase(id, route.id, dispatch.id, delivered.phase, delivered.error)
    } catch (error) {
      // Admission errors may have happened after a message was accepted. Reconcile before any retry.
      await this.setDispatchPhase(id, route.id, dispatch.id, 'uncertain', message(error))
    }
  }

  private async deliverDispatch(run: ComparisonRun, route: ComparisonRoute, dispatch: ComparisonDispatch,
    receipts?: string[]): Promise<DispatchReceipt> {
    try {
      const delivered = await this.native.deliver({sessionId: route.sessionId, requestId: dispatch.requestId,
        text: dispatch.text, mode: dispatch.mode, receipts,
        ...(isNativeMainline(run, route) ? {nativeSource: true} : {})})
      return {phase: delivered.status === 'timeout' ? 'uncertain' : delivered.status,
        error: delivered.status === 'timeout' && dispatch.broadcastId ? '宿主 尚未确认接收，请从此广播核对并补发。' : undefined}
    } catch (error) {
      return {phase: 'uncertain', error: message(error)}
    }
  }

  async dispatch(id: string, routeId: string, receipts: string[]): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)
      this.requireActiveRun(run)
      if (!route || route.phase !== 'needs-attachments') throw new ComparisonError('bad-state', '此窗口当前不等待附件。')
      if (!Array.isArray(receipts) || receipts.length !== run.attachments.length || receipts.some(r => typeof r !== 'string' || !/^[0-9a-f-]{36}$/i.test(r))) throw new ComparisonError('bad-request', '请为此窗口上传全部原附件。')
      await this.sendInitial(id, routeId, receipts); return this.read(id)
    })
  }

  private async captureRoundDiff(sessionId: string, cwd: string, root: string | undefined,
    execution: NonNullable<ReturnType<typeof readBroadcastProgress>['execution']>, sharedCheckout: boolean,
    hasTeamWork: boolean): Promise<WorktreeDiff> {
    const unavailable = (note: string): WorktreeDiff => ({ source: 'dsh-turn', note })
    if (execution.sharedTurn) return unavailable('此轮包含其他消息，无法将文件改动单独归属给这次投递。')
    if (sharedCheckout) return unavailable('此窗口共用工作目录，无法单独归属本轮改动。')
    if (hasTeamWork) return unavailable('此结果包含子任务，单个 宿主 轮次无法代表完整改动。')
    if (!root || execution.changeSeq === undefined) return unavailable('宿主 未提供可核实的本轮差异。')
    try {
      const service = this.host.workspaceChanges
      const diff = service && await readNativeWorktreeDiff(service, sessionId, execution.changeSeq, { path: root, cwd })
      if (diff) return diff
    } catch { /* Keep unavailable native evidence separate from cumulative snapshots. */ }
    return unavailable('宿主 本轮差异暂不可用。')
  }

  private async refreshMainline(id: string, evidenceJobs?: ResultEvidenceJob[],
    view?: 'workbench'): Promise<Awaited<ReturnType<Native['observe']>> | undefined> {
    const run = await (view === 'workbench' ? this.readRunMetadata(id) : this.read(id))
    if (run.entry === 'standalone' || run.restoration || (run.nativeWorkbench && !run.routes.some(route => isNativeMainline(run, route)))) return
    let source: Awaited<ReturnType<Native['observe']>>
    try {source=await this.native.observe(run.sourceSessionId)}
    catch (error) {
      const note = message(error)
      if (run.mainline?.phase !== 'unavailable' || run.mainline.childrenKnown !== false || run.mainline.note !== note) {
        await this.mutate(id, saved => {saved.mainline={...(saved.mainline??{sessionId:run.sourceSessionId,title:'原主线',generatedTitle:true,cwd:run.sourceCwd}),
          phase:'unavailable',children:saved.mainline?.children??[],childrenKnown:false,note}}, false, view)
      }
      return
    }
    const children=source.children??[]
    const busy=sourceBusy(source)
    const lastEnd=[...source.events].reverse().find(event=>event.type==='turn/end')
    const completeEvents=lastEnd ? source.events.slice(0,lastEnd.seq+1) : []
    const {execution,endSeq}=mainlineReply(completeEvents, {sessionId:source.sessionId, testCommand:run.testCommand, initialCwd:source.cwd})
    const turnStart = [...completeEvents].reverse().find(event => event.type === 'turn/start')?.time
    const evidenceChildren = run.nativeWorkbench ? children.filter(child =>
      (endSeq === run.sourceAtSeq && run.waitingChildren?.some(waiting => waiting.sessionId === child.sessionId)) ||
      (Number.isFinite(turnStart) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt! >= turnStart!))
      : children
    const settled=!busy && source.childrenKnown===true
    const treeKey=JSON.stringify(evidenceChildren.map(child=>[child.sessionId,child.parentSessionId,child.lastEventSeq]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))
    const key=endSeq===undefined ? undefined : `${run.snapshotId??''}:${endSeq}:${settled?treeKey:'pending'}`
    let result=run.mainline?.result
    let evidenceKey=run.mainline?.evidenceKey
    const retrySnapshot=settled && Boolean(run.snapshot) && !result?.snapshotId
    // A running next turn does not rewrite an already fixed previous result.
    const captureResult = execution && endSeq!==undefined && (key!==evidenceKey || retrySnapshot) &&
        !(!settled && result?.endSeq===endSeq && result.snapshotId)
    const finish = async () => {
      if (captureResult && execution && endSeq!==undefined) {
        const previousResult=result
        result={id:randomUUID(),createdAt:now(),status:execution.status==='running'?'interrupted':execution.status,
          replies:execution.replies,tests:execution.tests,model:execution.model,endSeq}
        let baseline: ComparisonSnapshot | undefined
        try { baseline = await readSnapshotReference(run.snapshot) }
        catch (error) {
          if (key === run.mainline?.evidenceKey && previousResult) result = {...previousResult}
          result.note = `未固定主线代码结果：${message(error)}`
        }
        const root = baseline?.repoRoot
        const shared = run.routes.some(route => !isNativeMainline(run, route) && (route.cwd === source.cwd || (root && route.repoRoot === root)))
        const roundDiff = this.captureRoundDiff(source.sessionId, source.cwd, root, execution, shared, evidenceChildren.length > 0)
        evidenceKey=key
        if (settled && baseline && run.sourceAtSeq!==undefined) {
          try {
            if (run.nativeWorkbench && source.cwd !== run.sourceCwd) throw new Error('主线目录已变化。')
            for (const child of evidenceChildren) {
              if (child.active) continue
              const childEvents=await this.native.readOwnEvents(child.sessionId)
              const childEvidence=mainlineReply(childEvents, {sessionId:child.sessionId, testCommand:run.testCommand}).execution
              if (childEvidence?.status==='running') throw new Error('子任务已继续执行。')
              if (childEvidence) result.tests.push(...childEvidence.tests.map(test=>({...test,
                output:`子任务：${child.title??child.sessionId}\n${test.output}`})))
            }
            const snapshot=await captureResultSnapshot(source.cwd,{id:`mainline-${result.id}`})
            const after=await this.native.observe(run.sourceSessionId)
            if (sourceBusy(after) || after.childrenKnown!==true || after.cwd!==source.cwd ||
                lastSourceEvent(after)!==lastSourceEvent(source) || !isDeepStrictEqual(after.children??[],children)) {
              throw new Error('捕获期间主线或子任务发生变化。')
            }
            const diff=await compareSnapshots(baseline,snapshot)
            Object.assign(result,{snapshot,snapshotId:snapshot.id,patch:diff.patch,truncated:diff.truncated,
              files:diff.files.map(file=>file.path),note:run.nativeWorkbench
                ? '主线累计改动相对共同提交，可能包含启动前的未提交改动。'
                : '主线及子任务空闲时的目录快照；差异相对新增窗口启动时的代码。'})
          } catch(error) {
            if (key===run.mainline?.evidenceKey && previousResult) result={...previousResult}
            result.note=`未固定主线代码结果：${message(error)}`
          }
        } else result.note??=busy?'主线或子任务仍在执行，此处展示最近已结束回合；代码结果尚未固定。'
          : source.childrenKnown!==true?'子任务状态未确认，代码结果尚未固定。':'尚未建立共同代码起点。'
        result.roundDiff = await roundDiff
      }
      const phase:ComparisonMainline['phase']=source.activeTurnStartSeq!==null || source.status==='running' || children.some(child=>child.active) ? 'running'
        : source.queued ? 'queued' : !source.childrenKnown ? 'idle' : execution?.status==='running' ? 'idle' : execution?.status??'idle'
      const mainline:ComparisonMainline={sessionId:source.sessionId,title:run.nativeWorkbench ? '主线' : '原主线',generatedTitle:true,cwd:source.cwd,model:source.model,
        branch:run.mainline?.cwd === source.cwd ? run.mainline.branch : await gitWorktreeBranch(source.cwd).catch(() => undefined),
        phase,children,childrenKnown:source.childrenKnown===true,result,evidenceKey,results:run.mainline?.results??[],
        note:source.childrenKnown!==true?'子任务状态未确认':busy?'主线及其子任务继续运行；新增窗口不会接管这些任务。':undefined}
      if (result && result.id!==run.mainline?.result?.id) mainline.results=[...(run.mainline?.results??[]),result]
      const verification = settled ? await this.verifyMainlineApplication(run, source, completeEvents) : undefined
      const previous = run.mainline
      // Compare metadata as stored, without serializing the result inventories on each poll.
      const changed = !previous || !isDeepStrictEqual(previous.result, result) || !isDeepStrictEqual(previous.results, mainline.results) ||
        JSON.stringify({...previous, result: undefined, results: undefined}) !== JSON.stringify({...mainline, result: undefined, results: undefined})
      if (verification || changed) await this.mutate(id,saved=>{
        saved.mainline=mainline
        if (verification && saved.appliedResult) saved.appliedResult.verification = verification
      }, false, view)
    }
    if (captureResult && run.nativeWorkbench && evidenceJobs) {
      // The native mainline is also a pane. Gather pane replies before its cumulative Git capture.
      evidenceJobs.push(finish)
      return source
    }
    await finish()
    return captureResult || run.appliedResult?.verification?.status === 'pending' ? undefined : source
  }

  private async verifyMainlineApplication(run: ComparisonRun, source: Awaited<ReturnType<Native['observe']>>,
    completeEvents: ComparisonNativeEvent[]): Promise<ComparisonMainlineVerification | undefined> {
    const verification = run.appliedResult?.verification
    const targetSessionId = run.appliedResult?.targetSessionId ?? run.sourceSessionId
    if (!verification?.version || source.sessionId !== targetSessionId || source.cwd !== run.sourceCwd) return
    const end = completeEvents.at(-1)?.seq
    if (end === undefined || end <= (verification.endSeq ?? verification.sourceAtSeq)) return
    const { execution } = mainlineReply(completeEvents,
      { testCommand: verification.command, sessionId: targetSessionId, initialCwd: run.sourceCwd })
    const test = execution?.tests.filter(evidence => evidence.provenance?.standalone &&
      evidence.provenance.sessionId === targetSessionId && evidence.provenance.cwd === run.sourceCwd &&
      (evidence.provenance.callSeq ?? -1) > verification.sourceAtSeq &&
      typeof evidence.provenance.exitCode === 'number' &&
      (evidence.status === 'passed' || evidence.status === 'failed') &&
      (!verification.command || evidence.command.trim() === verification.command.trim())).at(-1)
    if (!test) return

    const version = await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'}).catch(() => undefined)
    const after = await this.native.observe(targetSessionId).catch(() => undefined)
    if (!after || sourceBusy(after) || after.childrenKnown !== true || after.cwd !== source.cwd ||
      lastSourceEvent(source) !== lastSourceEvent(after)) return
    if (version?.head !== verification.version.head || version.contentFingerprint !== verification.version.contentFingerprint) {
      return verification.status === 'pending' ? {...verification, endSeq: end, note: '目标目录代码已变化，此次测试未计入已应用的版本。'} : undefined
    }
    return {...verification, status: test.status === 'passed' ? 'passed' : 'failed', command: test.command,
      evidence: test, endSeq: end, verifiedAt: now(), note: undefined}
  }

  private async refresh(id: string, sourceOpen = false, view?: 'workbench', selectedRouteIds?: ReadonlySet<string>): Promise<void> {
    const evidenceJobs: ResultEvidenceJob[] = []
    const replies = new Map<string, ComparisonResult>()
    const run = await (view === 'workbench' ? this.readRunMetadata(id) : this.read(id))
    const scopedRoutes = run.nativeWorkbench ? selectedRouteIds : undefined
    const mainlineObservation = scopedRoutes ? Promise.resolve(undefined) : this.refreshMainline(id, evidenceJobs, view)
    const conversationStarted = hasWorkbenchConversation(run)
    const persist = (change: (saved: ComparisonRun) => void) => this.mutate(id, change, false, view)
    const routes = run.sourceAtSeq === undefined ? [] : run.routes.filter(route => (!scopedRoutes || scopedRoutes.has(route.id)) &&
      !route.cleanedAt && !route.releasedWorktree && route.cwd &&
      (!route.detachedAt || route.dispatches.some(dispatch => !dispatch.result && unfinished.has(dispatch.phase))) &&
      (run.nativeWorkbench || route.dispatches.length || route.restoredResult || run.entry === 'standalone'))
    const observe = async (route: ComparisonRoute) => {
      try { return await this.native.observe(route.sessionId) } catch { return undefined }
    }
    const refreshRoute = async (original: ComparisonRoute, mainline?: Awaited<ReturnType<Native['observe']>>) => {
      let route = original
      const observed = mainline?.sessionId === route.sessionId ? mainline : await observe(route)
      if (!observed) return
      const {events} = observed
      if (run.nativeWorkbench && run.entry === 'task' && !isNativeMainline(run, route) &&
          observed.permissionMode && route.permissionMode !== observed.permissionMode) {
        await persist(saved => { saved.routes.find(item => item.id === route.id)!.permissionMode = observed.permissionMode })
      }
      if (run.entry === 'standalone' && run.appliedResult?.targetSessionId === route.sessionId &&
          !sourceBusy(observed) && observed.childrenKnown === true) {
        const end = [...events].reverse().find(event => event.type === 'turn/end')
        const verification = end && await this.verifyMainlineApplication(run, observed, events.slice(0, end.seq + 1))
        if (verification) await persist(saved => {
          if (saved.appliedResult?.appliedAt === run.appliedResult?.appliedAt && saved.appliedResult) {
            saved.appliedResult.verification = verification
          }
        })
      }
      if (run.nativeWorkbench) {
        const cwd = observed.cwd === route.cwd ? route.cwd : await this.checkedDirectory(observed.cwd).catch(() => undefined)
        if (cwd) {
          const repoRoot = cwd === route.cwd && route.repoRoot ? route.repoRoot : await gitWorktreeRoot(cwd).catch(() => cwd)
          if (route.repoRoot && route.repoRoot !== repoRoot && !isNativeMainline(run, route)) {
            const observation = {cwd, repoRoot}
            if (!isDeepStrictEqual(route.observedWorkspace, observation)) await persist(value => {
              value.routes.find(item => item.id === route.id)!.observedWorkspace = observation
            })
            return
          }
          const branch = await gitWorktreeBranch(repoRoot).catch(() => undefined)
          if (route.branch !== branch || route.cwd !== cwd || route.repoRoot !== repoRoot || route.observedWorkspace) {
            const allocation = await this.rebindAllocation(route.allocatedWorktree, branch)
            const base = route.branch !== branch && branch && !isNativeMainline(run, route) && route.workspace?.mode !== 'current'
              ? await captureCommittedComparisonSnapshot(cwd).catch(() => undefined) : undefined
            const saved = await persist(value => {
              const candidate = value.routes.find(item => item.id === route.id)!
              if (base) {
                const baseline = routeBaseline(value, candidate)
                for (const result of [candidate.result, candidate.restoredResult, ...candidate.dispatches.map(dispatch => dispatch.result)]) {
                  if (result?.snapshot && !result.workspaceBaseline) result.workspaceBaseline = baseline
                }
                candidate.workspaceSnapshot = base
              }
              Object.assign(candidate, {cwd, repoRoot, branch, allocatedWorktree: allocation, observedWorkspace: undefined})
            })
            route = saved.routes.find(candidate => candidate.id === route.id)!
          }
        }
      }
      const cwd = route.cwd
      if (!cwd) return
      const ownEvents = events.filter(event => event.seq > (route.inheritedThroughSeq ?? run.sourceAtSeq!) &&
        (event.type !== 'user/message' || event.surfaceOp === 'append' || event.surfaceOp === undefined))
      const firstConversation = !route.detachedAt && !conversationStarted && ownEvents.some(event => isWorkbenchMessage(run, route, event, sourceOpen))
      const dispatchEvents = !conversationStarted && !firstConversation && isNativeMainline(run, route)
        ? ownEvents.filter(event => event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') : ownEvents
      const discovered = route.detachedAt ? undefined : nativeDispatches(route, dispatchEvents, run.nativeWorkbench || run.entry === 'standalone')
      if (discovered || firstConversation) {
        await persist(saved => {
          if (firstConversation) saved.conversationStarted = true
          if (!discovered) return
          const candidate = saved.routes.find(value => value.id === route.id)!
          candidate.dispatches = discovered
          if (discovered.length > route.dispatches.length) candidate.phase = discovered.at(-1)!.phase
        })
      }
      if (this.versionedAdoption(run) && run.selection && route.result && !route.result.adoptionRequest) {
        const resultId = route.result.id
        const dispatch = (discovered ?? route.dispatches).find(item => item.result?.id === resultId)
        const evidence = dispatch && adoptionRequestEvidence(ownEvents, dispatch, route.result)
        if (evidence) await persist(saved => {
          const candidate = saved.routes.find(item => item.id === route.id)
          if (candidate?.sessionId !== route.sessionId || candidate.result?.id !== resultId) return
          candidate.result.adoptionRequest = evidence
          const savedDispatch = candidate.dispatches.find(item => item.id === dispatch.id)
          if (savedDispatch?.result?.id === resultId) savedDispatch.result.adoptionRequest = evidence
        })
      }
      for (const dispatch of discovered ?? route.dispatches) {
        if (dispatch.result || !unfinished.has(dispatch.phase)) continue
        const progress = readBroadcastProgress(ownEvents, dispatch.requestId, dispatch.nativeMessageId,
          { sessionId: route.sessionId, testCommand: run.testCommand, initialCwd: route.cwd })
        if (progress.pending || progress.cancelled || progress.execution?.status === 'running') {
          const phase = progress.pending ?? (progress.cancelled ? 'cancelled' : 'running')
          const error = progress.pending && dispatch.admissionCancelRequested ? dispatch.error : undefined
          if (phase !== dispatch.phase || error !== dispatch.error) await this.setDispatchPhase(id, route.id, dispatch.id, phase, error, false, view)
        }
        let execution = progress.execution
        if (!execution || execution.status === 'running') continue
        let finishedStatus = execution.status
        const userEvent = ownEvents.find(e => e.type === 'user/message' &&
          broadcastMessageMatches(e.data.message ?? e.data, dispatch.requestId, dispatch.nativeMessageId))
        let end = ownEvents.find(e => e.type === 'turn/end' && e.seq > (userEvent?.seq ?? Number.MAX_SAFE_INTEGER))
        const laterUser = ownEvents.some(event => event.type === 'user/message' && event.seq > (userEvent?.seq ?? Infinity) &&
          (event.data.message ?? event.data).source?.kind === 'user')
        const relevantChildren = observed?.children?.filter(child => child.active ||
          (Number.isFinite(userEvent?.time) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt! >= userEvent!.time)) ?? []
        if ((!run.nativeWorkbench || run.entry === 'task') && !laterUser && (relevantChildren.length || observed.childrenKnown !== true)) {
          let waiting = sourceRootBusy(observed) || observed.childrenKnown !== true
          const childTests: ComparisonResult['tests'] = []
          for (let index = 0; index < relevantChildren.length; index++) {
            const child = relevantChildren[index]
            if (child.parentSessionId && child.parentSessionId !== observed.sessionId && !relevantChildren.some(item => item.sessionId === child.parentSessionId)) {
              const ancestor = observed.children?.find(item => item.sessionId === child.parentSessionId)
              if (ancestor) relevantChildren.push(ancestor)
              else waiting = true
            }
            if (child.active || child.status === 'unknown') {waiting = true; continue}
            const parent = !child.parentSessionId || child.parentSessionId === observed.sessionId ? observed :
              await this.native.observe(child.parentSessionId).catch(() => undefined)
            const settled = [...parent?.childSettlements ?? []].reverse().find(item => item.sessionId === child.sessionId &&
              Number.isFinite(child.lastTurnEndAt) && item.time >= child.lastTurnEndAt!)
            if (child.status === 'failed' || settled?.outcome === 'failed') finishedStatus = 'failed'
            else if (child.status === 'interrupted' && finishedStatus !== 'failed') finishedStatus = 'interrupted'
            if (!parent || !settled || !hasSummaryAfter(parent, settled.seq)) waiting = true
            const childEvents = await this.native.readOwnEvents(child.sessionId).catch(() => [])
            childTests.push(...mainlineReply(childEvents, {sessionId:child.sessionId, testCommand:run.testCommand}).execution?.tests ?? [])
          }
          if (waiting) {
            if (route.phase !== 'running') {
              await persist(saved => {saved.routes.find(candidate => candidate.id === route.id)!.phase = 'running'})
              route.phase = 'running'
            }
            continue
          }
          const summaryEnd = observed.events.find(event => event.seq === observed.latestCompletedSeq)
          if (summaryEnd && summaryEnd.seq > (end?.seq ?? -1)) {
            const leadTests = observed.events.filter(event => event.type === 'turn/end' && event.seq > (end?.seq ?? -1) && event.seq <= summaryEnd.seq)
              .flatMap(event => mainlineReply(observed.events.slice(0, event.seq + 1),
                {sessionId:route.sessionId, testCommand:run.testCommand}).execution?.tests ?? [])
            const replies = observed.events.filter(event => event.type === 'assistant/message' && event.seq > (end?.seq ?? -1) &&
              event.seq < summaryEnd.seq).map(event => contentText(event.data.message?.content ?? event.data.content)).filter((text): text is string => Boolean(text))
            execution = {...execution, replies: [...execution.replies, ...replies], tests: [...execution.tests, ...childTests, ...leadTests]}
            end = summaryEnd
          } else execution = {...execution, tests: [...execution.tests, ...childTests]}
        }
        const reply: ComparisonResult = {id: randomUUID(), createdAt: now(), status: finishedStatus,
          replies: execution.replies, tests: execution.tests, model: execution.model, sharedTurn: execution.sharedTurn, endSeq: end?.seq}
        const finish = async () => {
          const result = {...reply}
          if (this.versionedAdoption(run)) result.adoptionRequest = adoptionRequestEvidence(ownEvents, dispatch, result)
          const sharedAcrossWorkbenches = Boolean(run.nativeWorkbench && route.repoRoot &&
            this.sharedAcrossWorkbenches(await this.store.readMetadata(), run.id, route.repoRoot, route.sessionId))
          const shared = sharedAcrossWorkbenches || (!run.nativeWorkbench && (route.cwd === run.sourceCwd || route.workspace?.mode === 'current')) ||
            run.routes.some(other => other.id !== route.id && !other.cleanedAt &&
              (other.cwd === route.cwd || (route.repoRoot && other.repoRoot === route.repoRoot)))
          const roundDiff = this.captureRoundDiff(route.sessionId, cwd, route.repoRoot, execution, shared, relevantChildren.length > 0)
          const reference = routeBaseline(run, route)
          if (reference) {
            const afterBoundary = (event: ComparisonNativeEvent) => event.seq > (end?.seq ?? -1) &&
              ['turn/start', 'user/message', 'tool/call', 'tool/ptc-dispatch-start', 'working-directory/change'].includes(event.type)
            if (sharedAcrossWorkbenches) result.note = '多个工作台共用这棵工作树，无法将累计改动单独归属给此窗口。'
            else if (observed?.cwd !== route.cwd) result.note = '窗口的实际工作目录已变化，无法固定累计改动。'
            else if (end && !events.some(afterBoundary)) {
              try {
                const baseline = (await readSnapshotReference(reference))!
                const snapshot = await captureResultSnapshot(cwd, {id: `result-${result.id}`})
                const team = await this.native.observe(route.sessionId)
                if (team.events.some(afterBoundary)) throw new Error('捕获结果时窗口已继续执行或切换目录。')
                if (team.cwd !== route.cwd || sourceBusy(team) || team.childrenKnown !== true || !isDeepStrictEqual(team.children, observed?.children)) throw new Error('捕获结果时窗口目录或团队状态发生变化。')
                const diff = await compareSnapshots(baseline, snapshot)
                Object.assign(result, {snapshot, workspaceBaseline: baseline, snapshotId: snapshot.id, patch: diff.patch, truncated: diff.truncated,
                  files: diff.files.map((f: any) => typeof f === 'string' ? f : f.path ?? String(f))})
              } catch (error) { result.note = `无法固定这次代码结果：${message(error)}` }
            } else result.note = '窗口已继续执行，未将当前文件冒充本轮结束时的代码结果。'
          }
          result.roundDiff = await roundDiff
          await persist(r => { const c = r.routes.find(x => x.id === route.id)!; const d = c.dispatches.find(x => x.id === dispatch.id)!;
            if (d.result) return; d.result = result; d.phase = finishedStatus;
            d.error = undefined; delete d.admissionCancelRequested
            if (!c.result || (result.endSeq ?? -1) >= (c.result.endSeq ?? -1)) c.result = result
            if (d.id === c.dispatches.at(-1)?.id) { c.phase = finishedStatus; c.error = undefined } })
        }
        if (run.nativeWorkbench && reply.replies.some(text => text.trim())) {
          replies.set(dispatch.id, reply)
          this.pendingReplies.set(id, replies)
          for (const notify of this.pendingReplyReaders.get(id) ?? []) notify(replies)
        }
        // Keep this pane's dispatches in order. Another pane can freeze its
        // already-finished result while this one waits for a host observation.
        await finish()
      }
    }
    try {
      if (run.nativeWorkbench) {
        // The layout bounds attached panes. Detached histories reconcile one at a time.
        const attached = routes.filter(route => !route.detachedAt)
        const work = attached.map(route => isNativeMainline(run, route)
          ? mainlineObservation.then(observed => refreshRoute(route, observed)) : refreshRoute(route))
        if (!scopedRoutes || run.integrationIntents?.length || run.integrations?.length || run.merges?.length) {
          work.push(this.refreshMerges(id, view === 'workbench'))
        }
        work.push(mainlineObservation.then(async () => {
          for (const finish of evidenceJobs) await finish()
        }))
        const finished = await Promise.allSettled(work)
        const failure = finished.find(result => result.status === 'rejected')
        if (failure) throw failure.reason
        for (const route of routes) if (route.detachedAt) await refreshRoute(route)
      } else {
        const mainline = await mainlineObservation
        await this.refreshMerges(id, view === 'workbench')
        for (const route of routes) await refreshRoute(route, mainline)
      }
    } finally {
      this.pendingReplies.delete(id)
    }
    const updated = await this.readRunMetadata(id)
    if (updated.phase === 'cancelled' || updated.phase === 'needs_attention' || updated.sourceAtSeq === undefined ||
        (updated.phase === 'preparing' && (updated.nativeWorkbench || updated.restoration))) return
    const phase = updated.routes.some(c => unfinished.has(c.phase)) || updated.mainline?.phase==='running' ||
      updated.mainline?.phase==='queued' || (updated.mainline && !updated.mainline.childrenKnown) ? 'running' : 'ready'
    if (updated.phase !== phase) await persist(saved => { saved.phase = phase })
  }

  async releasedWorktreeSessions(): Promise<ReleasedWorkbenchSession[]> {
    const {runs} = await this.store.readMetadata()
    return runs.flatMap(run => run.routes.flatMap(route => route.releasedWorktree && !route.purgedAt ? [{
      sessionIds: [...new Set([route.sessionId, ...(route.releasedWorktree.sessionIds ?? [])])],
      runId: run.id, routeId: route.id, sourceSessionId: run.sourceSessionId, sourceCwd: run.sourceCwd,
      entry: run.entry === 'standalone' ? 'standalone' : 'task',
    }] : []))
  }

  async get(id: string, sourceOpen = false, includePreparationProgress = false, includeResultProgress = false,
    view?: 'workbench'): Promise<ComparisonRun> {
    const readDisplay = async () => view === 'workbench'
      ? this.requireReadableRun(await this.store.readWorkbenchView(id)) : this.read(id)
    const preparation = includePreparationProgress && this.workbenchPreparations.get(id)
    if (preparation) {
      // Candidate bindings are saved independently. The UI can render a completed window while siblings prepare.
      const saved = await readDisplay()
      if (saved.nativeWorkbench && (saved.phase === 'preparing' || saved.phase === 'running') && !saved.gitSetupRequired &&
          !saved.archivedAt && !saved.workbenchArchiveRollback && !saved.workbenchDeletion && !saved.dismissedAt &&
          this.workbenchPreparations.get(id) === preparation) return saved
    }
    let previewAvailable = false
    const readFresh = () => this.locked(id, async () => {
      // A refresh already queued ahead of this read may have supplied its reply preview.
      if (previewAvailable) return readDisplay()
      const saved = await (view === 'workbench' ? this.readRunMetadata(id) : this.read(id))
      const interrupted = saved.routes.filter(route => route.directDeleteIntent)
      if (interrupted.length) await this.locked('worktree:allocation', async () => {
        for (const route of interrupted) await this.reconcileDirectDelete(id, route.id).catch(() => undefined)
      })
      // After a branch-only retry the checkout receipt can be newer than the old tree's decision.
      if (saved.routes.some(route => route.releasedWorktree) || saved.retainedWorktrees?.some(tree =>
          tree.releasedWorktree?.pending || tree.releasedWorktree?.branchDeletion)) {
        await this.locked('worktree:allocation', () => this.reconcileDismissCleanup(saved))
      }
      if (saved.applicationIntent && !saved.applicationIntent.uncertain) {
        const exact = await this.read(id).catch(error => {
          // Keep the intent pending when its checkout evidence cannot be checked.
          if (view === 'workbench' && error instanceof ComparisonSnapshotUnavailableError) return undefined
          throw error
        })
        if (exact) await this.reconcileMainlineApplication(exact)
      }
      await this.refresh(id, sourceOpen, view)
      const run = await readDisplay()
      if (run.entry === 'standalone' && run.layout && !run.dismissedAt &&
          (!this.watchingSessionEvents || Date.now() - (this.layoutChecks.get(id) ?? -Infinity) >= 30_000)) {
        await this.rememberLayoutModels(run).then(() => this.layoutChecks.set(id, Date.now())).catch(() => undefined)
      }
      return run
    })
    if (!includeResultProgress) return readFresh()
    const readReplies = async (replies: ReadonlyMap<string, ComparisonResult>): Promise<ComparisonRun> => {
      const run = await readDisplay()
      for (const route of run.routes) {
        for (const dispatch of route.dispatches) {
          const reply = replies.get(dispatch.id)
          if (!dispatch.result && reply) dispatch.pendingReply = reply
        }
      }
      return run
    }
    const published = this.pendingReplies.get(id)
    if (published) return readReplies(published)
    const readers = this.pendingReplyReaders.get(id) ?? new Set()
    this.pendingReplyReaders.set(id, readers)
    let notify!: (replies: ReadonlyMap<string, ComparisonResult>) => void
    const progress = new Promise<ReadonlyMap<string, ComparisonResult>>(resolve => {
      notify = replies => { previewAvailable = true; resolve(replies) }
    })
    readers.add(notify)
    try {
      return await Promise.race([readFresh(), progress.then(readReplies)])
    } finally {
      readers.delete(notify)
      if (!readers.size) this.pendingReplyReaders.delete(id)
    }
  }

  async setWorktree(id: string, routeId: string, input: unknown): Promise<ComparisonRun> {
    const workspace = workspaceChoice(input)
    return this.locked(id, async () => {
      await this.refresh(id, false, undefined, new Set([routeId]))
      const run = await this.read(id)
      this.requireActiveRun(run)
      const route = run.routes.find(candidate => candidate.id === routeId)
      if (route?.releasedWorktree) throw new ComparisonError('bad-state', '请先继续此窗口以重建工作树。')
      if (run.nativeWorkbench && route?.cwd) return this.setNativeWorktree(run, route, workspace, route.observedWorkspace?.cwd ?? route.cwd)
      if (!route || run.sourceAtSeq === undefined || run.restoration || run.selection || route.cleanedAt || route.result ||
        route.dispatches.length || !['idle', 'failed'].includes(route.phase)) {
        throw new ComparisonError('bad-state', '请在窗口发送第一条消息前选择工作树。')
      }
      if (!run.nativeWorkbench) assertWorkspaceMode(workspace, run.mode)
      if (workspace.mode !== 'current' && !await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)) {
        throw new ComparisonError('unavailable', '选择或新建工作树需要 Git 项目。')
      }
      const same = isDeepStrictEqual(route.workspace, workspace)
      if (same && route.phase === 'idle') return run
      const assertUnsent = async () => {
        if (!route.cwd) return
        const session = await this.native.observe(route.sessionId)
        if (sourceBusy(session) || session.childrenKnown !== true || session.events.some(event =>
          event.seq > run.sourceAtSeq! && ['turn/start', 'user/message'].includes(event.type))) {
          throw new ComparisonError('busy', '此窗口已有消息或子任务，请新开窗口选择工作树。')
        }
      }
      await assertUnsent()
      let pending = route.pendingWorkspace
      if (!pending || !isDeepStrictEqual(pending.choice, workspace)) {
        const model = run.entry === 'standalone' && route.cwd ? await this.native.readSelectedModel(route.sessionId) : route.model
        pending = {choice: workspace, model: model ?? null,
          attempt: Math.max(route.attempt, pending?.attempt ?? 0) + 1, allocated: same ? route.allocatedWorktree : undefined}
      }
      await this.mutate(id, saved => { saved.routes.find(item => item.id === routeId)!.pendingWorkspace = pending })
      const candidate = structuredClone(route)
      recordAttempt(candidate)
      candidate.attempt = pending.attempt
      candidate.sessionId = `session-comparison-${candidate.id}-${candidate.attempt}`
      candidate.model = pending.model === null ? undefined : pending.model ?? route.model
      candidate.workspace = workspace
      candidate.workspaceSnapshot = undefined
      candidate.allocatedWorktree = pending.allocated
      candidate.pendingWorkspace = undefined
      await this.locked('worktree:allocation', async () => {
        const directory = await this.routeDirectory(run, candidate, allocation => this.mutate(id, saved => {
          saved.routes.find(item => item.id === routeId)!.pendingWorkspace!.allocated = allocation
        }))
        await this.createRouteSession(run, candidate, directory)
        await assertUnsent()
        Object.assign(candidate, directory, {error: undefined,
          phase: run.nativeWorkbench || (run.entry === 'standalone' && !run.question)
            ? 'idle' : run.attachments.length ? 'needs-attachments' : 'pending'})
        await this.mutate(id, saved => {
          this.keepPreviousManagedWorktree(saved, saved.routes.find(item => item.id === routeId)!, directory.repoRoot)
          saved.routes[saved.routes.findIndex(item => item.id === routeId)] = candidate
        })
      })
      if (!run.nativeWorkbench && !run.attachments.length && (run.entry !== 'standalone' || run.question)) await this.sendInitial(id, routeId)
      await this.refresh(id)
      return this.read(id)
    })
  }
  private async idleWorkspaceSession(route: ComparisonRoute, cwd: string) {
    const source = await this.native.observe(route.sessionId)
    if (this.broadcastAdmissionPending(route.sessionId) || sourceBusy(source) || source.childrenKnown !== true) {
      throw new ComparisonError('busy', '请等此窗口及其子任务空闲后再切换工作树。')
    }
    if (await this.checkedDirectory(source.cwd).catch(() => undefined) !== cwd) {
      throw new ComparisonError('source-changed', '窗格工作目录已变化，请刷新后再切换。')
    }
  }

  async resumeReleasedWorktree(id: string, routeId: string): Promise<ComparisonRun> {
    if (!this.supportsWorkbenchCleanup) throw new ComparisonError('bad-state', '当前宿主不支持重建工作树。')
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      let run = await this.read(id)
      if (!run.nativeWorkbench || run.archivedAt || run.workbenchArchiveRollback || run.workbenchDeletion) {
        throw new ComparisonError('bad-state', '请先恢复组合，再继续这个窗口。')
      }
      let route = run.routes.find(candidate => candidate.id === routeId)
      if (route?.releasedWorktree?.pending) {
        await this.reconcileReleasedWorktree(id, routeId)
        run = await this.read(id)
        route = run.routes.find(candidate => candidate.id === routeId)
      }
      if (!route?.cwd || route.cleanedAt || route.purgedAt || isNativeMainline(run, route)) {
        throw new ComparisonError('bad-state', '此窗口没有可重建的独立工作树。')
      }
      const released = route.releasedWorktree
      if (!released) return run
      if (released.pending || route.pendingWorkspace || route.workspaceTransition || route.implementationPreparation ||
          (run.taskAdoption && !run.taskAdoption.confirmedAt)) {
        throw new ComparisonError('busy', '请等窗口的工作树操作结束后再继续。')
      }
      const {cwd, sessionId, allocatedWorktree: allocation} = route
      if (released.path !== route.repoRoot || (route.branch && route.branch !== released.branch) ||
          (allocation && (allocation.path !== released.path || allocation.branch !== released.branch ||
            allocation.linked?.repositoryIdentity !== released.repositoryIdentity))) {
        throw new ComparisonError('source-changed', '窗口原来的工作树或分支已变化，请先核对绑定。')
      }
      const [source, saved] = await Promise.all([
        this.native.observe(sessionId),
        this.store.readMetadata().then(db => db.releasedGitCheckouts?.[gitCleanupId(released.path)]),
      ])
      if (this.broadcastAdmissionPending(sessionId) || sourceBusy(source) || source.childrenKnown !== true) {
        throw new ComparisonError('busy', '请等此窗口及其待发消息、子任务空闲后再重建。')
      }
      if (source.sessionId !== sessionId || source.cwd !== cwd) {
        throw new ComparisonError('source-changed', '原会话已切换工作目录，请先核对窗口。')
      }
      if (this.archivedWorkbenchSessions().has(sessionId)) {
        throw new ComparisonError('bad-state', '请先恢复此窗口的对话，再继续工作。')
      }
      await this.restoreGitCheckout(saved ?? {...released, repository: await gitWorktreeRoot(run.sourceCwd)}, cwd)
      return this.read(id)
    }))
  }

  /** Host sends validate the saved cwd before the host falls back to its default directory. */
  async withWorktreeContinuation<T>(cwd: string, next: () => Promise<T>, shouldRestore: boolean): Promise<T> {
    if (!this.supportsWorkbenchCleanup || !isAbsolute(cwd)) return next()
    if (!await this.findCheckoutRelease(cwd)) return next()
    return this.locked('worktree:allocation', async () => {
      let release = await this.findCheckoutRelease(cwd)
      if (!release) return next()
      if ('record' in release ? release.record.pending : release.legacy.pending) {
        if ('record' in release) await this.reconcileGitCheckoutRelease(gitCleanupId(release.record.path), release.record)
        else await this.reconcileReleasedWorktree(release.runId, release.routeId)
        release = await this.findCheckoutRelease(cwd)
      }
      if (release) {
        if ('record' in release && release.record.dismissal && release.record.branchDeletion?.status === 'pending') {
          const record = release.record
          if (await this.dismissedBranchAbsent(record)) {
            await this.finishDismissedBranch(record, true)
            release = (await this.findCheckoutRelease(cwd)) ?? release
          }
        }
        if ('record' in release && release.record.dismissal && release.record.branchDeletion?.status === 'deleted') {
          throw new ComparisonError('bad-state', '清理时已删除原工作树和本地分支。可查看历史对话；继续工作请新建会话。')
        }
        if (!shouldRestore) throw new ComparisonError('bad-state', '工作树目录已删除，继续会话时会从原分支重建。')
        await this.restoreGitCheckout('record' in release ? release.record :
          {...release.legacy, repository: await gitWorktreeRoot(release.sourceCwd)}, cwd)
      }
      return next()
    })
  }

  private async findCheckoutRelease(cwd: string): Promise<WorktreeRelease | undefined> {
    const releases = await this.store.readWorktreeReleases()
    // Follow path ancestors so a session in a tracked subdirectory restores the same checkout.
    for (let path = cwd;; path = dirname(path)) {
      const release = releases.get(path)
      if (release) return release
      if (dirname(path) === path) break
    }
  }

  private async restoreGitCheckout(
    release: Omit<ReleasedWorktree, 'branch'> & {branch?: string; repository: string}, cwd: string,
  ): Promise<void> {
    if (release.pending) throw new ComparisonError('busy', '工作树删除状态待核对，请稍后重试。')
    const [, repository] = await Promise.all([
      this.assertDirectCheckoutUnregistered(release.path), readWorktreeRepositoryEvidence(release.repository),
    ])
    if (!matchesReleasedWorktreeRepository(repository, release)) {
      throw new ComparisonError('source-changed', '原项目的 Git 仓库已变化，请先核对。')
    }
    const directoryIdentity = await recreateReleasedWorktree(release.repository, {...release, repositoryIdentity: repository.identity}, cwd)
    await this.store.update(db => {
      const id = gitCleanupId(release.path)
      const record = db.releasedGitCheckouts?.[id]
      if (record && record.fingerprint === release.fingerprint) delete db.releasedGitCheckouts![id]
      for (const {route} of this.worktreeBindings(db, release.path)) {
        const saved = route.releasedWorktree
        if (!saved || saved.fingerprint !== release.fingerprint) continue
        if (route.allocatedWorktree?.linked) {
          route.allocatedWorktree.linked.ready = true
          route.allocatedWorktree.linked.repositoryIdentity = repository.identity
          route.allocatedWorktree.linked.directoryIdentity = directoryIdentity
        }
        route.branch = release.branch
        delete route.releasedWorktree
      }
    }, false, false)
  }

  private async setNativeWorktree(run: ComparisonRun, route: ComparisonRoute, workspace: ComparisonWorkspaceChoice,
    observedCwd = route.cwd!, roundDecisionId?: string): Promise<ComparisonRun> {
    if (isNativeMainline(run, route)) throw new ComparisonError('bad-state', '请在主线原生会话中管理工作目录。')
    if (route.cleanedAt || route.implementationPreparation || run.phase === 'preparing' || run.phase === 'waiting_source' ||
        (run.taskAdoption && !run.taskAdoption.confirmedAt)) {
      throw new ComparisonError('bad-state', '请等窗口就绪后再切换工作树。')
    }
    return this.locked('worktree:allocation', async () => {
      await this.idleWorkspaceSession(route, observedCwd)
      if (route.cwd === observedCwd && (workspace.mode === 'current' && route.cwd === run.sourceCwd ||
          workspace.mode === 'existing' && route.repoRoot === workspace.path)) return run
      const decisionId = run.selection?.routeId === route.id ? selectionKey(run.selection) : undefined
      if (decisionId) assertImplementationSelection(await this.store.readMetadata(), run.id, route.id, route.sessionId, decisionId)
      const [events, model] = await Promise.all([
        this.native.readDurableEvents(route.sessionId), this.native.readSelectedModel(route.sessionId),
      ])
      const atSeq = events.filter(event => event.type !== 'workspace/changes').at(-1)?.seq ?? -1
      if (atSeq >= 0) validateBoundary(events, atSeq)
      const source = {sourceSessionId: route.sessionId, sourceCwd: observedCwd, atSeq, model}
      const roundBase = roundDecisionId && workspace.mode === 'create' ? workspace.baseRef : undefined
      const atRoundBase = (allocation: ComparisonRoute['allocatedWorktree'], head: string) => allocation?.linked?.ready &&
        isExactMergeTarget(allocation.linked.repositoryIdentity, {cwd: allocation.path, branch: allocation.branch, head})
      let transition = route.workspaceTransition
      // A failed session fork can leave a real checkout available to other programs.
      // Retire changed checkouts like any other abandoned transition, preserving their files and branch.
      if (roundBase && transition?.allocated?.linked?.ready && !await atRoundBase(transition.allocated, roundBase)) transition = undefined
      if (!transition || !isDeepStrictEqual(transition.choice, workspace) ||
          !isDeepStrictEqual(source, {sourceSessionId: transition.sourceSessionId, sourceCwd: transition.sourceCwd,
            atSeq: transition.atSeq, model: transition.model})) {
        const attempt = Math.max(route.attempt, route.workspaceAttempt ?? 0, route.pendingWorkspace?.attempt ?? 0,
          ...(route.implementationPreparationHistory ?? []).map(item => item.attempt),
          ...(run.merges ?? []).filter(item => item.routeId === route.id).map(item => item.continuation?.attempt ?? 0),
          ...(run.integrations ?? []).map(item => item.continuation?.attempt ?? 0)) + 1
        transition = {choice: workspace, ...source, attempt}
        await this.mutate(run.id, saved => {
          const current = saved.routes.find(item => item.id === route.id)!
          this.retireWorkspaceTransition(saved, current)
          current.workspaceTransition = transition
          current.workspaceAttempt = attempt
          current.pendingWorkspace = undefined
        }, false, 'workbench')
      }
      const request = {...route, workspace, attempt: transition.attempt, allocatedWorktree: transition.allocated}
      const directory = await this.routeDirectory(run, request, allocated => this.mutate(run.id, saved => {
        saved.routes.find(item => item.id === route.id)!.workspaceTransition!.allocated = allocated
      }, false, 'workbench'), {deferBaseline: true})
      const destination = observedCwd !== route.cwd && within(directory.repoRoot, observedCwd)
        ? {...directory, cwd: observedCwd} : directory
      const readOnly = Boolean(run.chatOnly || route.workspaceReadOnly) || workspace.mode === 'current' || route.workspace?.mode === 'current'
      const sessionId = `session-comparison-${route.id}-${transition.attempt}`
      const checkDestination = async () => {
        if (readOnly) return
        if (workspace.mode === 'existing' && this.native.readActiveWorktreeReferences) {
          const isOtherSession = (id: string) => id !== route.sessionId && id !== sessionId
          const [active, observed] = await Promise.all([
            this.native.readActiveWorktreeReferences(destination.repoRoot),
            this.store.readMetadata().then(db => {
              const boundSessions = new Set(this.worktreeBindings(db, destination.repoRoot)
                .filter(({route: bound}) => !bound.releasedWorktree && isOtherSession(bound.sessionId))
                .map(({route: bound}) => bound.sessionId))
              return Promise.all([...boundSessions].map(id => this.native.observe(id).catch(() => undefined)))
            }),
          ])
          if (active.some(isOtherSession) || observed.some(binding =>
              binding && within(destination.repoRoot, binding.cwd) && sourceBusy(binding))) {
            throw new ComparisonError('in-use', '目标工作树有其他会话正在运行或排队，请等任务结束后再切换。')
          }
          return
        }
        const refs = await this.native.readSessionReferences(destination.repoRoot)
        if (refs.some(ref => !ref.archived && !ref.historical && ref.sessionId !== route.sessionId && ref.sessionId !== sessionId)) {
          throw new ComparisonError('in-use', '其他会话正在使用目标工作树，请选择另一棵工作树。')
        }
      }
      // Reject targets already in use before reading their files. Recheck before binding the new conversation.
      const [[head, repositoryIdentity]] = await Promise.all([
        workspace.mode === 'current' ? [undefined, undefined] : Promise.all([
          gitWorktreeHead(destination.repoRoot), readComparisonRepositoryIdentity(destination.repoRoot),
        ]),
        checkDestination(),
      ])
      if (workspace.mode !== 'current' && !head) throw new ComparisonError('unavailable', '目标工作树没有可核实的提交。')
      if (roundBase && !await atRoundBase(request.allocatedWorktree, roundBase)) {
        throw new ComparisonError('source-changed', '起点工作树的分支或提交已变化，请重新核对采纳结果。')
      }
      const workspaceSnapshot = head ? await captureResultSnapshot(destination.cwd, run.entry === 'task' && destination.cwd === directory.cwd
        ? {id: `workspace-${route.id}-${transition.attempt}-${randomUUID()}`} : undefined) : undefined
      if (transition.destinationCwd !== destination.cwd) await this.mutate(run.id, saved => {
        saved.routes.find(item => item.id === route.id)!.workspaceTransition!.destinationCwd = destination.cwd
      }, false, 'workbench')
      await this.idleWorkspaceSession(route, observedCwd)
      const created = await this.native.createCandidate({
        cwd: destination.cwd, repoRoot: destination.repoRoot, sessionId, sourceSessionId: route.sessionId, atSeq, mode: 'plan', model,
        title: route.title, runId: run.id, instruction: route.instruction, testCommand: run.testCommand,
        nativeWorkbench: true, workspaceContinuation: true,
        ...(run.entry === 'standalone' ? {standalone: true, ...(run.layout ? {layoutManaged: true} : {})} : {}),
        ...(readOnly ? {chatOnly: true, taskMode: 'plan'} : {}),
      })
      if (created.sessionId !== sessionId) throw new ComparisonError('bad-state', '宿主返回了其他会话。')
      if (!transition.created) await this.mutate(run.id, saved => {
        saved.routes.find(item => item.id === route.id)!.workspaceTransition!.created = true
      }, false, 'workbench')
      const [resumed, latest, git] = await Promise.all([
        this.native.observe(sessionId),
        this.native.readDurableEvents(route.sessionId),
        head ? Promise.all([gitWorktreeBranch(destination.repoRoot).catch(() => undefined),
          gitWorktreeHead(destination.repoRoot), readComparisonRepositoryIdentity(destination.repoRoot)]) : undefined,
        this.idleWorkspaceSession(route, observedCwd),
        checkDestination(),
      ])
      if (resumed.sessionId !== sessionId || resumed.cwd !== destination.cwd || sourceBusy(resumed) || resumed.childrenKnown !== true ||
          (roundBase && !await atRoundBase(request.allocatedWorktree, roundBase)) ||
          resumed.events.some(event => event.seq > atSeq && (event.type === 'turn/start' || event.type === 'user/message')) ||
          (git && (git[0] !== (destination.branch || undefined) || git[1] !== head || git[2] !== repositoryIdentity)) ||
          !isDeepStrictEqual(events.slice(0, atSeq + 1), latest.slice(0, atSeq + 1)) ||
          latest.slice(atSeq + 1).some(event => event.type !== 'workspace/changes')) {
        throw new ComparisonError('source-changed', '原会话或目标工作树已变化，已保留当前窗口，请重新选择。')
      }
      const updated = await this.store.update(db => {
        if (decisionId) assertImplementationSelection(db, run.id, route.id, route.sessionId, decisionId)
        const saved = db.runs.find(item => item.id === run.id)!
        const candidate = saved.routes.find(item => item.id === route.id)!
        if (roundDecisionId) {
          this.assertRoundDecision(saved, roundDecisionId, db)
          const binding = saved.adoptionRound?.decisionId === roundDecisionId && saved.adoptionRound.bindings[route.id]
          if (!binding || binding.sourceSessionId !== candidate.sessionId || binding.sourceSessionId !== route.sessionId ||
              binding.sessionId || candidate.workspaceTransition?.attempt !== transition.attempt) {
            throw new ComparisonError('round-not-ready', '窗口的会话已变化，请重新打开本轮工作台。')
          }
          binding.sessionId = sessionId
          delete binding.waiting
          const selection = saved.selection!
          if (decisionId && selection.resultId && !selection.resultSessionId) {
            selection.resultSessionId = [...candidate.priorAttempts ?? [], candidate].find(attempt =>
              attempt.result?.id === selection.resultId || attempt.restoredResult?.id === selection.resultId ||
              attempt.dispatches?.some(dispatch => dispatch.result?.id === selection.resultId))?.sessionId
          }
          ;(selection.replyBoundaries ??= []).push({sessionId, seq: atSeq})
        }
        this.keepPreviousManagedWorktree(saved, candidate, destination.repoRoot)
        recordAttempt(candidate)
        Object.assign(candidate, destination, {
          workspace, sessionId, model, attempt: transition.attempt, allocatedWorktree: request.allocatedWorktree,
          workspaceSnapshot, workspaceTransition: undefined, observedWorkspace: undefined,
          workspaceReadOnly: readOnly ? true : undefined,
          inheritedThroughSeq: atSeq, permissionMode: resumed.permissionMode, phase: 'idle', error: undefined,
          taskMode: readOnly ? 'plan' : candidate.taskMode,
        })
        if (decisionId) {
          saved.selection!.sessionId = sessionId
          db.continuations[saved.taskId] = {sessionId, runId: run.id, routeId: route.id}
        }
        saved.updatedAt = now()
        return structuredClone(saved)
      })
      if (decisionId) await this.restoreContinuationPermissions()
      return updated
    })
  }

  private assertRoundDecision(run: ComparisonRun, decisionId: string, db?: ComparisonDatabase): ComparisonSelection {
    this.requireActiveRun(run)
    if (!this.host.adoption?.isolateNextRound || !run.nativeWorkbench || run.workbenchDeletion ||
        !run.selection || selectionKey(run.selection) !== decisionId) {
      throw new ComparisonError('comparison-stale-selection', '采纳结果已变化，请重新打开当前工作台。')
    }
    if (db) assertImplementationSelection(db, run.id, run.selection.routeId, selectedSession(run, run.selection)!, decisionId)
    return run.selection
  }

  private async adoptionRoundBase(run: ComparisonRun, selection: ComparisonSelection): Promise<string | undefined> {
    if (run.chatOnly) return
    const decisionId = selectionKey(selection)
    const belongs = (item: ComparisonIntegrationRecord | ComparisonMergeRecord) =>
      (item.decisionId ?? item.continuation?.decisionId) === decisionId
    if (run.integrationIntents?.some(belongs) || run.merges?.some(item => belongs(item) && item.status !== 'applied')) {
      throw new ComparisonError('round-not-ready', '请先完成本次采纳的合入，再准备新一轮。')
    }
    const integration = [...run.integrations ?? []].reverse().find(item => belongs(item) &&
      item.sources.length === 1 && item.sources[0].routeId === selection.routeId)
    const merge = [...run.merges ?? []].reverse().find(item => belongs(item) && item.routeId === selection.routeId)
    const receipt = integration ?? merge
    if (receipt?.continueInTarget && !receipt.continuation?.completedAt) {
      throw new ComparisonError('round-not-ready', '请先完成本次采纳的主线接续，再准备新一轮。')
    }
    const selected = run.routes.find(route => route.id === selection.routeId)
    const source = selected?.cwd ?? (selection.routeId === 'mainline' ? run.sourceCwd : undefined)
    if (!source || selected && selectedSession(run, selection) !== selected.sessionId) {
      throw new ComparisonError('round-not-ready', '无法确认已采纳窗口的当前工作树。')
    }
    const git = await this.inspectGit(receipt?.target.cwd ?? source)
    if (git.status !== 'ready' || !git.head) {
      if (!run.mergeTarget && !run.baseCommit && !selected?.branch && !receipt) return
      throw new ComparisonError('round-not-ready', '无法确认已采纳的 Git 提交，请核对工作目录。')
    }
    if (git.dirty) throw new ComparisonError('worktree-dirty', '新一轮的起点有未提交改动。请先提交要带入新一轮的改动，再重试。')
    const identity = run.mergeTarget?.repositoryIdentity ?? await readComparisonRepositoryIdentity(run.sourceCwd)
    const target = receipt ? {...receipt.target, head: receipt.continuation?.targetHead ?? integration?.after ?? receipt.target.head}
      : {cwd: selected?.repoRoot ?? git.root, branch: selected?.branch ?? git.branch, head: git.head}
    // The target can advance after integration. Fork from the recorded commit while
    // Git can still prove it belongs to the same clean target branch and checkout.
    if (receipt ? !await readMergedCheckoutHead(identity, target) : !await isExactMergeTarget(identity, target)) {
      throw new ComparisonError('source-changed', '起点工作树的分支或提交已变化，请重新核对采纳结果。')
    }
    if (receipt) return target.head
    const changed = () => new ComparisonError('source-changed', '工作树已偏离采纳时的结果，请核对当前修改后重新采纳。')
    if (selection.resultId && selected?.result && selection.resultId !== selected.result.id) throw changed()
    const snapshot = selected?.result && await readSnapshotReference(selected.result.snapshot)
    const sourceHead = selection.roundSource?.head ?? snapshot?.baseCommit
    if (sourceHead && sourceHead !== git.head) {
      await comparisonStorageGit(git.root, ['merge-base', '--is-ancestor', sourceHead, git.head]).catch(() => { throw changed() })
    }
    if (selection.roundSource) {
      if (!selection.roundSource.pendingContentFingerprint) return selection.roundSource.head
      const current = await inspectSnapshotSource(source, {includeUntracked: 'all'})
      if (current.head !== git.head || current.contentFingerprint !== selection.roundSource.pendingContentFingerprint) throw changed()
    } else if (snapshot) {
      // Older decisions can recover the exact committed reply from its frozen snapshot.
      // A decision to continue from later, unrecorded changes has no equivalent proof.
      if (selection.continuedFromCurrent) throw changed()
      const matches = (tree: string) => tree === snapshot.tree || tree === snapshot.checkoutTree
      if (matches(await comparisonStorageGit(git.root, ['rev-parse', snapshot.baseCommit + '^{tree}']))) return snapshot.baseCommit
      if (!matches(await comparisonStorageGit(git.root, ['rev-parse', git.head + '^{tree}']))) throw changed()
    } else if (selected && !isNativeMainline(run, selected) && git.head !== selected.allocatedWorktree?.linked?.commit) {
      throw changed()
    }
    return git.head
  }

  async getAdoptionRoundProgress(id: string, decisionId: string): Promise<ComparisonAdoptionRoundProgress> {
    const run = await this.readRunMetadata(id)
    this.assertRoundDecision(run, decisionId)
    const active = this.preparingRoundRoutes.get(id)
    return comparisonAdoptionRoundProgress(run, decisionId, active?.decisionId === decisionId ? active.routeId : undefined)
  }

  async prepareAdoptionRound(id: string, decisionId: string, routeIds?: unknown): Promise<ComparisonRun> {
    const coordination = new ComparisonProcessCoordination(this.store.directory, 'adoption-round:' + id)
    return this.locked(id, () => coordination.withOperation('write', () => this.prepareRoundWorktrees(id, decisionId, routeIds)))
  }

  private async prepareRoundWorktrees(id: string, decisionId: string, requestedIds: unknown): Promise<ComparisonRun> {
    let run = await this.read(id)
    const selection = this.assertRoundDecision(run, decisionId)
    const previous = run.adoptionRound?.decisionId === decisionId ? run.adoptionRound : undefined
    const candidates = adoptionRoundCandidates(run)
    if (!candidates.length) throw new ComparisonError('round-not-ready', '请先恢复要参与新一轮的窗口。')
    const routeIds = candidates.map(route => route.id)
    if (requestedIds !== undefined && (!Array.isArray(requestedIds) || !requestedIds.length ||
        new Set(requestedIds).size !== requestedIds.length || !requestedIds.every(routeId => routeIds.includes(routeId)))) {
      throw new ComparisonError('round-not-ready', '收件窗口的分支或会话已变化，请重新核对广播对象。')
    }
    const preparingIds = requestedIds ?? routeIds
    const additions = candidates.filter(route => {
      const binding = previous?.bindings[route.id]
      return !binding || route.sessionId !== (binding.sessionId ?? binding.sourceSessionId)
    })
    if (!previous || additions.length || !isDeepStrictEqual(previous.routeIds, routeIds)) {
      const baseCommit = previous ? previous.baseCommit : await this.adoptionRoundBase(run, selection)
      run = await this.mutate(id, (saved, db) => {
        this.assertRoundDecision(saved, decisionId, db)
        if (!isDeepStrictEqual(saved.adoptionRound, run.adoptionRound) ||
            !isDeepStrictEqual(adoptionRoundCandidates(saved).map(route => [route.id, route.sessionId]),
              candidates.map(route => [route.id, route.sessionId]))) {
          throw new ComparisonError('round-not-ready', '窗口成员或工作目录已变化，请核对后再继续。')
        }
        const bindings = {...previous?.bindings}
        for (const route of additions) bindings[route.id] = {sourceSessionId: route.sessionId,
          ...(!baseCommit && {sessionId: route.sessionId})}
        saved.adoptionRound = {decisionId, baseCommit, ready: routeIds.every(id => bindings[id].sessionId), routeIds, bindings}
      }, false, 'workbench')
    }
    const round = run.adoptionRound!
    for (const routeId of preparingIds) {
      const route = run.routes.find(candidate => candidate.id === routeId)
      const binding = run.adoptionRound!.bindings[routeId]
      if (!route?.cwd || route.detachedAt || route.cleanedAt || route.releasedWorktree || route.observedWorkspace ||
          route.sessionId !== (binding.sessionId ?? binding.sourceSessionId)) {
        throw new ComparisonError('round-not-ready', '窗口成员或工作目录已变化，请核对后再继续。')
      }
      if (!binding.sessionId) {
        this.preparingRoundRoutes.set(id, {decisionId, routeId})
        try {
          if (route.pendingWorkspace || route.implementationPreparation || route.directDeleteIntent || route.purgeIntent ||
              (route.workspaceTransition && (route.workspaceTransition.choice.mode !== 'create' ||
                route.workspaceTransition.choice.baseRef !== round.baseCommit))) {
            throw new ComparisonError('busy', '请先完成当前窗口的工作树操作，再准备新一轮。')
          }
          run = await this.setNativeWorktree(run, route, {mode: 'create', baseRef: round.baseCommit}, route.cwd, decisionId)
        } catch (error) {
          if (!(error instanceof ComparisonError) || error.code !== 'busy') throw error
          run = await this.mutate(id, (saved, db) => {
            this.assertRoundDecision(saved, decisionId, db)
            const current = saved.adoptionRound?.bindings[routeId]
            if (current?.sourceSessionId === binding.sourceSessionId && !current.sessionId) current.waiting = true
          }, false, 'workbench')
        } finally {
          this.preparingRoundRoutes.delete(id)
        }
      }
    }
    return this.mutate(id, (saved, db) => {
      this.assertRoundDecision(saved, decisionId, db)
      const current = saved.adoptionRound
      if (current?.decisionId !== decisionId) throw new ComparisonError('comparison-stale-selection', '采纳结果已变化，请重新打开当前工作台。')
      current.ready = adoptionRoundReady(saved, current)
    }, false, 'workbench')
  }

  async cancelWorktreeTransition(id: string, routeId: string) {
    return this.locked(id, () => this.mutate(id, saved => {
      this.requireActiveRun(saved)
      const route = saved.routes.find(item => item.id === routeId)
      if (!route) throw new ComparisonError('not-found', '找不到窗口。')
      this.retireWorkspaceTransition(saved, route)
    }))
  }

  async switchWorktreeBranch(id: string, routeId: string, input: string) {
    const branch = text(input, '本地分支', 240)
    const affectedRoutes = new Set([routeId])
    return this.locked(id, async () => {
      await this.refresh(id, false, undefined, affectedRoutes)
      const run = await this.read(id)
      this.requireActiveRun(run)
      const route = run.routes.find(item => item.id === routeId)
      if (!run.nativeWorkbench || !route?.cwd || !route.repoRoot || run.restoration || (run.taskAdoption && !run.taskAdoption.confirmedAt) ||
          route.detachedAt || route.cleanedAt || route.releasedWorktree || route.observedWorkspace || route.implementationPreparation || isNativeMainline(run, route)) {
        throw new ComparisonError('bad-state', '请在空闲的独立工作树中切换分支。')
      }
      await this.locked('worktree:allocation', () => withTargetWorktreeLock(route.repoRoot!, async root => {
        const projectRoot = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
        const notIndependent = () => new ComparisonError('bad-state', '请在此窗口的独立工作树中切换分支。')
        if (!root || root !== route.repoRoot || !projectRoot || root === projectRoot || root === run.mergeTarget?.cwd ||
            root.split(sep).includes('.qask-recycle')) {
          throw notIndependent()
        }
        const trees = await listWorktrees(projectRoot)
        const [primary, registered] = await Promise.all([
          trees[0] && realpath(trees[0].path).catch(() => trees[0].path),
          trees.some(tree => tree.path === root) || Promise.all(trees.map(tree => realpath(tree.path).catch(() => undefined)))
            .then(paths => paths.includes(root)),
        ])
        if (root === primary || !registered) throw notIndependent()
        const [refs, db] = await Promise.all([this.native.readSessionReferences(root), this.store.readMetadata()])
        if (this.supportsWorkbenchCleanup && (await this.resumableCheckoutBranches(projectRoot, db, branch)).includes(branch)) {
          throw new ComparisonError('in-use', '此分支供原会话续聊。请打开原会话并继续。')
        }
        if (refs.some(ref => !ref.archived && ref.sessionId !== route.sessionId) || db.runs.some(other =>
          other.routes.some(item => item.id !== routeId && !item.cleanedAt && (item.repoRoot === root || item.cwd === root)))) {
          throw new ComparisonError('in-use', '其他会话仍在使用此工作树。')
        }
        await this.idleWorkspaceSession(route, route.cwd!)
        await switchLocalBranch(root, branch).catch(error => { throw new ComparisonError('bad-state', message(error)) })
      }))
      await this.refresh(id, false, undefined, affectedRoutes)
      return this.read(id)
    })
  }

  private retireWorkspaceTransition(run: ComparisonRun, route: ComparisonRoute): void {
    const transition = route.workspaceTransition
    if (!transition) return
    const sessionId = `session-comparison-${route.id}-${transition.attempt}`
    if (transition.allocated) {
      const {allocated: allocation, attempt, destinationCwd: cwd} = transition
      this.retainOwnedWorktree(run, route, {allocation, cwd, attempt, sessionId})
    }
    if (transition.created && transition.destinationCwd) {
      (route.priorAttempts ??= []).push({sessionId, cwd: transition.destinationCwd, workspace: transition.choice})
    }
    route.workspaceTransition = undefined
  }

  private async rebindAllocation(allocation: ComparisonRoute['allocatedWorktree'], branch: string | undefined) {
    if (!allocation?.linked?.ready || !branch || allocation.branch === branch) return allocation
    const rebound = {...allocation, branch}
    return await assertReservedNamedWorktree(rebound).then(() => rebound, () => allocation)
  }

  private retainOwnedWorktree(run: ComparisonRun, route: ComparisonRoute, input: {
    allocation: ComparisonWorktreeAllocation; cwd?: string; attempt: number; sessionId: string
  }): void {
    const {allocation, cwd = allocation.path, attempt, sessionId} = input
    this.recordRetainedWorktree(run, route, {path: allocation.path, cwd, allocation, sessionId,
      snapshotId: storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId,
      routeKey: `${route.id}-${attempt}`, sourceRoot: run.sourceCwd})
  }

  private recordRetainedWorktree(run: ComparisonRun, route: ComparisonRoute,
    old: Omit<RetainedComparisonWorktree, 'id' | 'routeId' | 'title'>): void {
    if (isNativeMainline(run, route) || this.overlapsRunDirectory(run, old.path)) return
    const retained = run.retainedWorktrees ??= []
    const same = retained.find(item => item.routeId === route.id && item.path === old.path && item.routeKey === old.routeKey)
    if (same) {
      if (!same.purgedAt && !same.allocation?.linked?.ready && old.allocation?.linked?.ready) same.allocation = old.allocation
      return
    }
    retained.push({...old, id: randomUUID(), routeId: route.id, title: route.title, generatedTitle: route.generatedTitle})
  }

  private keepPreviousManagedWorktree(run: ComparisonRun, route: ComparisonRoute, nextRoot: string): void {
    const {repoRoot: path, cwd, sessionId, attempt} = route
    if (!path || !cwd || path === nextRoot || route.cleanedAt || route.purgedAt ||
        (route.releasedWorktree && !route.releasedWorktree.pending)) return
    const allocation = route.allocatedWorktree?.path === path ? route.allocatedWorktree : undefined
    if (allocation) {
      this.retainOwnedWorktree(run, route, {allocation, cwd, attempt, sessionId})
    } else if (!route.workspace) {
      const snapshotId = storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId
      if (snapshotId) this.recordRetainedWorktree(run, route, {path, cwd, sessionId, snapshotId,
        routeKey: `${route.id}-${attempt}`, sourceRoot: run.sourceCwd})
    }
  }

  private overlapsRunDirectory(run: ComparisonRun, path: string): boolean {
    return [run.sourceCwd, run.mainline?.cwd, run.mergeTarget?.cwd, ...(run.merges ?? []).map(record => record.target.cwd),
      ...(run.integrations ?? []).map(record => record.target.cwd)].some(directory =>
      directory && (within(path, directory) || within(directory, path)))
  }

  private worktreeBindings(db: ComparisonDatabase, paths: string | ReadonlySet<string>): BoundWorktreeOwner[] {
    return db.runs.flatMap(run => !run.nativeWorkbench ? [] : run.routes
      .filter(route => route.repoRoot && (typeof paths === 'string' ? route.repoRoot === paths : paths.has(route.repoRoot)) &&
        route.cwd && within(route.repoRoot, route.cwd) &&
        !route.cleanedAt && !route.purgedAt && !isNativeMainline(run, route))
      .map(route => ({run, route})))
  }

  private sharedAcrossWorkbenches(db: ComparisonDatabase, runId: string, path: string, sessionId: string): boolean {
    return this.worktreeBindings(db, path).some(({run, route}) =>
      run.id !== runId && route.sessionId !== sessionId && !route.releasedWorktree)
  }

  private async resumableCheckoutBranches(cwd: string, db: ComparisonDatabase, branch?: string): Promise<string[]> {
    const matchesBranch = (name?: string): name is string => !!name && (!branch || name === branch)
    const released = Object.values(db.releasedGitCheckouts ?? {}).filter(record =>
      record.branchDeletion?.status !== 'deleted' && matchesBranch(record.branch))
    const routes = db.runs.flatMap(run => run.routes.flatMap(route => route.releasedWorktree && !route.purgedAt &&
      matchesBranch(route.releasedWorktree.branch) ? [route.releasedWorktree] : []))
    if (!released.length && !routes.length) return []
    const repository = await readWorktreeRepositoryEvidence(cwd)
    const required = new Set(routes.filter(record => matchesReleasedWorktreeRepository(repository, record)).map(record => record.branch!))
    const unverified: ReleasedGitCheckout[] = []
    for (const record of released) {
      if (!matchesReleasedWorktreeRepository(repository, record) || required.has(record.branch!)) continue
      const usesPath = (path?: string) => path && within(record.path, path)
      const referenced = db.runs.some(run => usesPath(run.sourceCwd) || usesPath(run.mainline?.cwd) ||
        run.routes.some(route => !route.purgedAt && (usesPath(route.cwd) || usesPath(route.observedWorkspace?.cwd) ||
          route.priorAttempts?.some(attempt => !attempt.purgedAt && usesPath(attempt.cwd)))))
      if (referenced) required.add(record.branch!)
      else unverified.push(record)
    }
    if (unverified.length) {
      const unused = new Set(await this.native.worktreeDirectoriesWithoutSessionReferences?.(unverified.map(record => record.path))
        .catch(() => []) ?? [])
      for (const record of unverified) if (!unused.has(record.path)) required.add(record.branch!)
    }
    return [...required]
  }

  async list(sourceSessionId: string, entry?: 'standalone', includeDrafts = false) {
    return listWorkbenches(this.readModelContext(), sourceSessionId, entry, includeDrafts)
  }

  private archivedWorkbenchSessions(): Set<string> {
    return new Set(this.host.archivedSessionIds?.() ?? [])
  }

  private async registeredWorkbenchProjects(): Promise<Map<string, string>> {
    const projects = new Map<string, string>()
    for (const workspace of await this.registeredProjects().catch(() => [])) {
      if (typeof workspace?.path === 'string' && isAbsolute(workspace.path) && typeof workspace.id === 'string' && workspace.id) {
        projects.set(workspace.path, workspace.id)
      }
    }
    return projects
  }

  private readModelContext(directory?: string): ReadModelContext {
    return {
      store: this.store,
      native: this.native,
      archivedSessionIds: () => this.archivedWorkbenchSessions(),
      sessionTitle: (sessionId) => this.host.sessionTitle?.(sessionId),
      workspaceProjects: () => this.registeredWorkbenchProjects(),
      workbenchConversation: (run) => this.workbenchConversation(run),
      directory,
      conversationSettled: () => this.conversationWrite.then(() => undefined),
    }
  }

  async workbenches(cwd?: string, sessionId?: string, includePending = false, archiveFilter?: WorkbenchArchiveFilter): Promise<WorkbenchGroup[]> {
    return listWorkbenchGroups(this.readModelContext(directorySetting(cwd, '项目目录')), cwd, sessionId, includePending, archiveFilter)
  }

  async inspectWorkbenchDeletion(id: string) {
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      const db = await this.store.readMetadata()
      const run = db.runs.find(item => item.id === id)
      if (!run) throw new ComparisonError('not-found', '找不到这个组合会话。', 404)
      if (!run.nativeWorkbench || run.workbenchDeletion) return workbenchDeletionScope(db, run)
      const abandoned: ComparisonRoute[] = []
      for (const route of run.routes) {
        if (await this.abandonedWorkspaceTransition(route)) abandoned.push(route)
      }
      if (!abandoned.length) return workbenchDeletionScope(db, run)
      return this.store.update(state => {
        const current = state.runs.find(item => item.id === id)
        if (!current) throw new ComparisonError('not-found', '找不到这个组合会话。', 404)
        for (const previous of abandoned) {
          const route = current.routes.find(item => item.id === previous.id)
          if (route && isDeepStrictEqual(route, previous)) this.retireWorkspaceTransition(current, route)
        }
        current.updatedAt = now()
        return workbenchDeletionScope(state, current)
      }, false, false)
    }))
  }

  private async abandonedWorkspaceTransition(route: ComparisonRoute): Promise<boolean> {
    const transition = route.workspaceTransition
    if (!this.native.sessionExists || transition?.choice.mode !== 'existing' || transition.created || transition.allocated ||
        route.cleanedAt || route.releasedWorktree || route.observedWorkspace || route.sessionId !== transition.sourceSessionId ||
        route.cwd !== transition.sourceCwd || transition.attempt <= route.attempt) return false
    try {
      if (!await this.missingWorkspaceDestination(route) ||
          (transition.destinationCwd !== transition.choice.path && await pathExists(transition.choice.path))) return false
      await this.idleWorkspaceSession(route, transition.sourceCwd)
      // Candidate creation can succeed just before its receipt is persisted.
      return await this.native.sessionExists(`session-comparison-${route.id}-${transition.attempt}`) === false
    } catch { return false }
  }

  async pendingWorkbenchDeletions(): Promise<string[]> {
    return (await this.store.readMetadata()).runs.filter(run => run.workbenchDeletion).map(run => run.id)
  }

  async deleteWorkbenchConversation(id: string, operations: {
    prepare?: (scope: ReturnType<typeof workbenchDeletionScope>) => Promise<WorkbenchSessionDeletion[]>
    finish(sessions: WorkbenchSessionDeletion[]): Promise<boolean>
  }): Promise<{status: 'pending' | 'removed'}> {
    return this.locked('session:removal', async () => {
      const scope = await this.inspectWorkbenchDeletion(id)
      const lockSources = (index: number): Promise<{status: 'pending' | 'removed'}> => {
        const source = scope.sessionIds[index]
        if (source) return this.locked(`source:${source}`, () => lockSources(index + 1))
        return this.locked(id, async () => {
          const db = await this.store.readMetadata()
          const stored = db.runs.find(item => item.id === id)
          if (!stored) throw new ComparisonError('not-found', '找不到这个组合会话。', 404)
          const run = stored.workbenchDeletion ? stored : await this.upgradePreviousWorktrees(stored)
          const current = workbenchDeletionScope(db, run)
          if (!isDeepStrictEqual(scope.sessionIds, current.sessionIds)) {
            throw new ComparisonError('stale', '组合成员已变化，请重新确认删除。', 409)
          }
          const jobs = operations.prepare ? await operations.prepare(current) : run.workbenchDeletion
          if (!jobs) return {status: 'removed'}
          const ids = new Set(jobs.map(job => job.sessionId))
          await this.store.update(state => {
            const latest = state.runs.find(item => item.id === id)!
            const plan = workbenchDeletionScope(state, latest)
            if (jobs.some(job => plan.isShared(job.sessionId) ||
              (job.parentSessionId ? !ids.has(job.parentSessionId) : !plan.sessionIds.includes(job.sessionId)))) {
              throw new ComparisonError('stale', '会话归属已变化，请重新确认删除。', 409)
            }
            if (jobs.some(job => this.broadcastAdmissionPending(job.sessionId))) {
              throw new ComparisonError('busy', '会话正在接收广播，请稍后再删除。', 409)
            }
            latest.workbenchDeletion = jobs
          }, false, false)
          await this.restoreContinuationPermissions()
          if (!await operations.finish(jobs)) return {status: 'pending'}
          await this.store.update(state => {
            const latest = state.runs.find(item => item.id === id)!
            this.preserveDeletedWorkbenchResources(state, latest, ids)
            removeWorkbenchConversation(state, id, ids)
          }, this.host.enableSnapshotCleanup, false)
          this.legacyConversationChecks.delete(id)
          return {status: 'removed'}
        })
      }
      return lockSources(0)
    })
  }

  private preserveDeletedWorkbenchResources(db: ComparisonDatabase, run: ComparisonRun, deleted: ReadonlySet<string>) {
    const resources = [...run.retainedWorktrees ?? []]
    for (const route of run.routes) {
      const {cwd, repoRoot: path, allocatedWorktree: allocation} = route
      if (!cwd || !path || isNativeMainline(run, route) || this.overlapsRunDirectory(run, path) ||
          (route.releasedWorktree && !route.releasedWorktree.pending) ||
          (allocation ? allocation.path !== path : Boolean(route.workspace))) continue
      const snapshotId = storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId
      if (!allocation?.linked && !snapshotId) continue
      resources.push({id: randomUUID(), routeId: route.id, title: route.title, generatedTitle: route.generatedTitle,
        sessionId: route.sessionId, path, cwd, allocation,
        snapshotId, routeKey: `${route.id}-${route.attempt}`, sourceRoot: run.sourceCwd,
        quarantinePath: route.quarantinePath, purgedAt: route.purgedAt,
        purgedBranchCommit: route.purgedBranchCommit, purgedBranchRemoved: route.purgedBranchRemoved,
        cleanupArchivedSessionIds: route.cleanupArchivedSessionIds})
    }
    for (const worktree of resources) {
      if (worktree.purgedAt || this.overlapsRunDirectory(run, worktree.path)) continue
      const current = (db.projectWorktrees ??= [])
      if (current.some(item => item.path === worktree.path && item.routeKey === worktree.routeKey)) continue
      current.push({...worktree, runId: run.id, projectCwd: run.sourceCwd, retainedBranch: run.mergeTarget?.branch,
        cleanupArchivedSessionIds: worktree.cleanupArchivedSessionIds?.filter(sessionId => !deleted.has(sessionId))})
    }
  }

  async sessionRemovalImpact(sessionId: string): Promise<{directories: string[]; workbenches: string[]}> {
    const legacy = await panesSessionRemovalImpact(this.store.data.paths.legacyPanesDirectory, sessionId)
    const directories = new Set(legacy.directories)
    const workbenches: string[] = []
    const db = await this.store.read()
    this.assertProjectSessionCleanupSettled(db, sessionId)
    for (const run of db.runs) {
      if (!runReferencesSession(run, sessionId)) continue
      this.assertSessionCleanupSettled(run, sessionId)
      for (const path of sessionWorkDirectories(run, sessionId)) directories.add(path)
      workbenches.push(workbenchGroup(run, workbenchMembers(run, new Set())).title)
    }
    if (legacy.workbenchCount) workbenches.push(`${legacy.workbenchCount} 个旧版工作台`)
    return {directories: [...directories], workbenches}
  }

  private assertProjectSessionCleanupSettled(db: ComparisonDatabase, sessionId: string): void {
    if (db.projectWorktrees?.some(worktree => !worktree.purgedAt &&
        ((worktree.quarantinePath || worktree.directDeleteIntent || worktree.recyclePending) && worktree.sessionId === sessionId ||
          worktree.cleanupArchivedSessionIds?.includes(sessionId)))) {
      throw new ComparisonError('busy', '此会话还有待处理的工作树。请先从项目的「清理工作树」核对目录。', 409)
    }
  }

  private assertSessionCleanupSettled(run: ComparisonRun, sessionId: string): void {
    if (run.retainedWorktrees?.some(old => !old.purgedAt && (old.cleanupArchivedSessionIds?.includes(sessionId) ||
        old.directDeleteIntent && old.sessionId === sessionId)) ||
        run.routes.some(route => (route.sessionId === sessionId ||
        route.directDeleteIntent && route.cleanupArchivedSessionIds?.includes(sessionId) ||
        (route.id === 'mainline' && (run.sourceSessionId === sessionId || run.mainline?.sessionId === sessionId))) &&
        !route.purgedAt && (route.quarantinePath || route.cleanedAt || route.purgeIntent || route.directDeleteIntent || route.cleanupArchivedSessionIds))) {
      throw new ComparisonError('busy', '此会话还有待处理的目录。请在原工作台打开「清理工作树」，恢复目录或确认永久删除后再删除会话。', 409)
    }
  }

  async forgetSession(sessionId: string, remove?: () => Promise<void>, afterForget?: (db: ComparisonDatabase) => void): Promise<void> {
    // Serialize removals and prevent new runs using this session as their source.
    await this.locked('session:removal', () => this.locked(`source:${sessionId}`, async () => {
      const ids = (await this.store.read()).runs.filter(run => runReferencesSession(run, sessionId)).map(run => run.id).sort()
      const removeLocked = async (index: number): Promise<void> => {
        if (index < ids.length) return this.locked(ids[index], () => removeLocked(index + 1))
        const db = await this.store.read()
        this.assertProjectSessionCleanupSettled(db, sessionId)
        const runs = db.runs.filter(run => runReferencesSession(run, sessionId))
        for (const run of runs) this.assertSessionCleanupSettled(run, sessionId)
        if (remove && runs.some(run => run.workbenchDeletion?.some(item => item.sessionId === sessionId))) {
          throw new ComparisonError('busy', '此会话已随组合安排删除。', 409)
        }
        if (remove && (this.broadcastAdmissionPending(sessionId) || runs.some(run => run.phase === 'waiting_source' || run.phase === 'preparing' ||
          run.applicationIntent || run.routes.some(route => route.sessionId === sessionId &&
            (route.pendingWorkspace || route.workspaceTransition || route.purgeIntent))))) {
          throw new ComparisonError('busy', '此会话所在的工作台正在准备或修改工作区，请稍后再删除。', 409)
        }
        // Native activity is checked at deletion time. An old delivery record
        // can still say running after the native session has settled.
        await remove?.()
        const touched = await this.store.update(db => {
          for (const run of db.runs.filter(run => runReferencesSession(run, sessionId))) {
            for (const route of run.routes) {
              if (route.sessionId === sessionId) this.keepPreviousManagedWorktree(run, route, '')
            }
          }
          const ids = removeSessionFromComparisons(db, sessionId)
          afterForget?.(db)
          return ids
        }, this.host.enableSnapshotCleanup)
        for (const id of touched) this.legacyConversationChecks.delete(id)
        this.allowedSources.delete(sessionId)
        this.native.allowComparisonSource?.(sessionId, false)
        await this.restoreContinuationPermissions()
        await forgetPanesSession(this.store.data.paths.legacyPanesDirectory, sessionId)
      }
      await removeLocked(0)
    }))
  }

  async renameWorkbench(id: string, value: unknown): Promise<WorkbenchGroup> {
    const name = text(value, '工作台名称', 80)
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new ComparisonError('bad-request', '工作台名称请使用一行文字。')
    await this.conversationWrite
    return this.locked(id, async () => {
      if (!await this.workbenchConversation(await this.read(id))) {
        throw new ComparisonError('bad-state', '工作台有对话后即可改名。')
      }
      const run = await this.mutate(id, saved => { saved.workbenchName = name })
      const workspaceId = await workbenchWorkspaceId(run.sourceCwd, await this.registeredWorkbenchProjects())
      return workbenchGroup(run, workbenchMembers(run, this.archivedWorkbenchSessions()), {workspaceId})
    })
  }

  private async recoverWorkbenchArchives(): Promise<void> {
    for (const run of (await this.store.readMetadata()).runs) {
      if (run.workbenchArchiveRollback?.length && !this.disposed) {
        await this.recoverWorkbenchArchive(run.id).catch(() => undefined)
      }
    }
  }

  setWorkbenchArchived(id: string, archived: boolean, expectedArchivedAt?: string): Promise<{id: string; archivedAt?: string}> {
    return this.changeWorkbenchArchive(id, archived, expectedArchivedAt)
  }

  recoverWorkbenchArchive(id: string): Promise<{id: string; archivedAt?: string}> {
    return this.changeWorkbenchArchive(id)
  }

  async noteIndividuallyRestoredMember(sessionId: string): Promise<void> {
    const eligible = (run: ComparisonRun) => !run.workbenchDeletion &&
      !run.workbenchStandaloneSessionIds?.includes(sessionId) &&
      workbenchMembers(run, new Set()).some(member => member.sessionId === sessionId && member.createdByWorkbench)
    const groupRestore = (db: ComparisonDatabase) => db.runs.some(run => run.workbenchArchiveRollback?.includes(sessionId))
    const db = await this.store.read()
    if (groupRestore(db) || !db.runs.some(eligible)) return
    await this.store.update(saved => {
      if (groupRestore(saved)) return
      for (const run of saved.runs.filter(eligible)) {
        run.workbenchStandaloneSessionIds = [...(run.workbenchStandaloneSessionIds ?? []), sessionId]
      }
    })
  }

  private async changeWorkbenchArchive(id: string, archived?: boolean, expectedArchivedAt?: string): Promise<{id: string; archivedAt?: string}> {
    const initial = await this.readRunMetadata(id)
    // Source creation and individual/per-group deletion take source locks before the run lock.
    const sources = workbenchMembers(initial, new Set()).map(member => member.sessionId).sort()
    const apply = async () => {
      let run = await this.readRunMetadata(id)
      const result = () => ({id, ...(run.archivedAt ? {archivedAt: run.archivedAt} : {})})
      const wasArchived = Boolean(run.archivedAt)
      if (wasArchived && expectedArchivedAt !== undefined && run.archivedAt !== expectedArchivedAt) {
        throw new ComparisonError('stale', '此组合已重新归档，请从工作台列表恢复。', 409)
      }
      if (!run.workbenchArchiveRollback?.length && (archived === undefined || wasArchived === archived)) return result()
      const exclusive = exclusiveWorkbenchMembers(await this.store.readMetadata(), run)
      if (exclusive.some(sessionId => !sources.includes(sessionId))) {
        throw new ComparisonError('stale', '工作台窗口已变化，请重试。', 409)
      }
      const changeMember = this.native.setWorkbenchMemberArchived?.bind(this.native)
      if (!changeMember && (run.workbenchArchiveRollback?.length || run.workbenchArchivedSessionIds?.length)) {
        throw new ComparisonError('unavailable', '当前宿主无法恢复此组合的会话归档状态。')
      }
      const isMemberArchived = (sessionId: string) => {
        const ids = this.host.archivedSessionIds?.()
        if (!Array.isArray(ids)) throw new ComparisonError('unavailable', '暂时无法读取原生会话归档状态，请重试。')
        return ids.includes(sessionId)
      }
      const setMember = async (sessionId: string, value: boolean) => {
        if ((await panesSessionRemovalImpact(this.store.data.paths.legacyPanesDirectory, sessionId)).workbenchCount > 0) return false
        return changeMember!({runId: id, sessionId, archived: value})
      }

      const rollback = async () => {
        for (const sessionId of [...run.workbenchArchiveRollback ?? []].reverse()) {
          if (exclusive.includes(sessionId) && isMemberArchived(sessionId) !== wasArchived) {
            await setMember(sessionId, wasArchived)
          }
          run = await this.mutate(id, saved => {
            saved.workbenchArchiveRollback = saved.workbenchArchiveRollback?.filter(item => item !== sessionId)
            if (!saved.workbenchArchiveRollback?.length) delete saved.workbenchArchiveRollback
          }, false, 'workbench')
        }
      }
      await rollback()
      if (archived === undefined || wasArchived === archived) return result()

      const targets = archived ? exclusive : exclusive.filter(sessionId => run.workbenchArchivedSessionIds?.includes(sessionId))
      const changed: string[] = []
      try {
        for (const sessionId of targets) {
          if (!changeMember || isMemberArchived(sessionId) === archived) continue
          if (archived && this.broadcastAdmissionPending(sessionId)) {
            throw new ComparisonError('busy', '会话正在接收广播，请稍后再归档。', 409)
          }
          // Journal each individual ID before its host call. A process exit can occur
          // after the native state changed and before its promise or our next store write.
          run = await this.mutate(id, saved => { saved.workbenchArchiveRollback = [...changed, sessionId] }, false, 'workbench')
          if (await setMember(sessionId, archived)) changed.push(sessionId)
          else run = await this.mutate(id, saved => {
            saved.workbenchArchiveRollback = changed.length ? [...changed] : undefined
          }, false, 'workbench')
        }
        run = await this.mutate(id, saved => {
          delete saved.workbenchArchiveRollback
          if (archived) {
            saved.archivedAt = now()
            if (changed.length) saved.workbenchArchivedSessionIds = changed
          } else {
            delete saved.archivedAt
            delete saved.workbenchArchivedSessionIds
          }
        }, false, 'workbench')
      } catch (error) {
        try { await rollback() } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], '部分窗口的归档状态尚未恢复，请重试。')
        }
        throw error
      }
      return result()
    }
    const lockSources = (index: number): Promise<{id: string; archivedAt?: string}> => index === sources.length
      ? this.locked(id, apply) : this.locked(`source:${sources[index]}`, () => lockSources(index + 1))
    return lockSources(0)
  }

  async notifications(sourceSessionId: string, since?: string, summaryOnly = false) {
    const db = await (summaryOnly ? this.store.readMetadata() : this.store.read())
    const saved = db.runs.filter(run => run.sourceSessionId === sourceSessionId && run.trigger === 'tool').at(-1)
    const cursor = saved?.id ?? since ?? ''
    if (!saved || saved.archivedAt || saved.id === since) return {run: undefined, cursor}
    if (!summaryOnly) return {run: saved, cursor}
    const {id, phase, createdAt, gitSetupRequired, sourceAtSeq} = saved
    return {run: {id, sourceSessionId, phase, createdAt, gitSetupRequired, sourceAtSeq}, cursor}
  }

  async retry(id: string, routeId?: string, fromBaseline = false): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      this.requireActiveRun(await this.read(id))
      await this.refresh(id)
      let run = await this.read(id)
      if (run.phase === 'waiting_layout') throw new ComparisonError('bad-state', '请先确认窗口布局。')
      if (run.restoration && !run.routes[0].cwd) {
        const route = run.routes[0]
        if (run.phase !== 'needs_attention' || route.cwd || (routeId && route.id !== routeId)) {
          throw new ComparisonError('bad-state', '可以在已恢复的会话中继续追问。')
        }
        await this.mutate(id, value => {
          value.phase = 'preparing'; value.error = undefined
          value.routes[0].phase = 'preparing'; value.routes[0].error = undefined
        })
        return this.prepareRestoration(id)
      }
      if (!routeId && run.phase === 'needs_attention' && run.sourceAtSeq === undefined) {
        const source = run.entry === 'standalone' ? undefined : await this.native.observe(run.sourceSessionId)
        await this.mutate(id, r => {
          r.phase = 'preparing'; r.error = undefined; r.waitReason = undefined; r.waitStartedAt = now()
          r.sourceTurnStartSeq = source?.activeTurnStartSeq ?? undefined
          r.sourceRequestSeq = source ? [...source.events].reverse().find(event => event.type === 'user/message' &&
            (event.data.message ?? event.data).source?.kind === 'user')?.seq : undefined
          r.waitingChildren = r.startFrom === 'after-team' ? (source?.children ?? []).filter(child => child.active || child.status === 'unknown')
            .map(child => ({sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
              priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued'})) : undefined
          if (r.trigger === 'tool') r.manualSourceRetry = true
        })
        try { await this.advance(id) } catch (error) { await this.fail(id, error) }
        return this.read(id)
      }
      const route = run.routes.find(c => c.id === routeId)
      if (route?.releasedWorktree) throw new ComparisonError('bad-state', '请先继续此窗口以重建工作树。')
      if (route?.purgedAt) throw new ComparisonError('bad-state', '此窗口目录已永久删除，已保存的结果仍可查看。')
      if (route?.cleanedAt) throw new ComparisonError('bad-state', this.host.directWorktreeCleanupOnly
        ? '原工作树不可用。' : '此窗口已回收，请先在「清理工作树」恢复目录。')
      if (!route || !['failed', 'interrupted', 'cancelled', 'pending'].includes(route.phase)) throw new ComparisonError('bad-state', '此窗口不能直接重试。请先核实原生投递状态。')
      if (run.nativeWorkbench) {
        if (route.cwd || isNativeMainline(run, route)) {
          throw new ComparisonError('bad-state', '请在原生对话中重试，或从结果页补发未接收的广播。')
        }
        run = await this.mutate(id, saved => {
          const window = saved.routes.find(item => item.id === route.id)!
          window.phase = 'pending'; window.error = undefined; saved.phase = 'preparing'
        })
        await this.advanceNativeWorkbench(run)
        return this.read(id)
      }
      const last = route.dispatches.at(-1)
      const followup = last && (last.origin === 'native' || last.initial === false || route.dispatches.length > 1 || Boolean(run.restoration))
      if (followup && last.phase === 'cancelled' && !last.result && !fromBaseline) {
        if (last.hasAttachments) throw new ComparisonError('bad-state', '此追问有附件，请重新上传后发送。')
        await this.assertCancelledDispatch(route, last)
        await this.assertBroadcastModels([route], run)
        await this.send(id, route.id, last.effectiveText ?? last.text, 'queue', undefined, false, last.purpose, last.broadcastId)
        await this.refresh(id)
        return this.read(id)
      }
      if (run.restoration) throw new ComparisonError('bad-state', '请在恢复的会话中重新发送这次追问。')
      if (followup && !fromBaseline) {
        throw new ComparisonError('bad-state', '可在此窗口重新发送该问题，或从起点重做。')
      }
      let model = route.model
      if (run.entry === 'standalone' && route.dispatches.length) {
        model = await this.native.readSelectedModel(route.sessionId)
        if (!model) throw new ComparisonError('model-required', `请先为「${route.title}」选择模型，再重试。`)
      }
      await this.mutate(id, r => { const c = r.routes.find(x => x.id === routeId)!;
        if (c.dispatches.length) {
          this.keepPreviousManagedWorktree(r, c, r.sourceCwd)
          recordAttempt(c)
          c.model = model
          // Replaying a result uses a fresh isolated checkout of its baseline.
          c.workspace = undefined
        }
        c.phase = 'pending'; c.error = undefined; r.phase = 'preparing'
      })
      await this.prepareRoute(id, routeId!); await this.refresh(id); return this.read(id)
    })
  }

  private broadcastRoutes(run: ComparisonRun, routeIds: unknown): ComparisonRoute[] {
    this.requireActiveRun(run)
    if (run.nativeWorkbench && run.entry === 'task' && run.sourceAtSeq === undefined) {
      throw new ComparisonError('bad-state', '请等主线和子任务汇总完成后再广播。')
    }
    if (!Array.isArray(routeIds) || !routeIds.length || new Set(routeIds).size !== routeIds.length) {
      throw new ComparisonError('bad-request', '请选择广播窗口。')
    }
    return routeIds.map(routeId => {
      const route = run.routes.find(candidate => candidate.id === routeId)
      if (route?.releasedWorktree) throw new ComparisonError('bad-state', '请先继续此窗口以重建工作树。')
      if (route?.purgedAt) throw new ComparisonError('bad-state', '此窗口目录已永久删除。')
      if (route?.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
      if (route?.cleanedAt) throw new ComparisonError('bad-state', this.host.directWorktreeCleanupOnly
        ? '原工作树不可用。' : '此窗口的目录已回收，请先恢复。')
      if (!route?.cwd || ['pending', 'preparing', 'needs-attachments', 'uncertain'].includes(route.phase)) {
        throw new ComparisonError('bad-state', '所选窗口尚未就绪。')
      }
      if (run.selection?.routeId === route.id && selectedSession(run, run.selection) !== route.sessionId) {
        throw new ComparisonError('bad-state', '已采纳的是历史尝试，请打开其原生会话继续。')
      }
      return route
    })
  }

  private async assertBroadcastModels(routes: ComparisonRoute[], run: ComparisonRun): Promise<void> {
    const selections = await Promise.all(routes.map(route => this.native.readSelectedModel(route.sessionId, isNativeMainline(run, route))))
    const missing = routes.filter((_, index) => !selections[index])
    if (missing.length) throw new ComparisonError('model-required', `请先为${missing.map(route => `「${route.title}」`).join('、')}选择模型，再发送广播。`)
  }

  async checkFollowup(id: string, routeIds: unknown): Promise<{ready: true}> {
    return this.locked(id, async () => {
      const run = await this.read(id)
      await this.assertBroadcastModels(this.broadcastRoutes(run, routeIds), run)
      return {ready: true}
    })
  }

  private broadcastReceipts(value: unknown): string[] {
    const receipts = value ?? []
    if (!Array.isArray(receipts) || receipts.length > 16 ||
      receipts.some(receipt => typeof receipt !== 'string' || !/^[0-9a-f-]{36}$/i.test(receipt))) {
      throw new ComparisonError('bad-request', '广播附件凭据无效。')
    }
    return receipts
  }

  private async readBroadcastHead(root: string): Promise<string> {
    const options = {timeout: 2_000}
    try { return await runGitText(root, ['symbolic-ref', '--quiet', 'HEAD'], options) }
    catch (error) {
      if ((error as {code?: number}).code !== 1) throw error
      return runGitText(root, ['rev-parse', '--verify', 'HEAD^{commit}'], options)
    }
  }

  private async readBroadcastWorkspace(route: ComparisonRoute): Promise<NonNullable<ComparisonDispatch['deliveryWorkspace']>> {
    const observed = await this.native.observe(route.sessionId)
    const cwd = await this.checkedDirectory(observed.cwd)
    if (observed.sessionId !== route.sessionId || cwd !== route.cwd) {
      throw new Error('无法确认收件窗口的工作目录。')
    }
    const root = await gitWorktreeRoot(cwd).catch(error => {
      if (error.code !== 128 || route.branch || route.allocatedWorktree || route.workspaceSnapshot) throw error
      return undefined
    })
    if (!root) return {cwd}
    if (route.repoRoot && root !== route.repoRoot) throw new Error('无法确认收件窗口的工作树。')
    const [info, repositoryIdentity, head] = await Promise.all([
      lstat(root, {bigint: true}),
      readComparisonRepositoryIdentity(root),
      this.readBroadcastHead(root),
    ])
    if (!info.isDirectory() || !head) throw new Error('无法确认收件窗口的 Git 分支。')
    const directoryIdentity = durableWorktreeDirectoryIdentity(info) ?? `${info.dev}:${info.ino}`
    return {cwd, git: {root, repositoryIdentity, directoryIdentity, head}}
  }

  private roundBroadcastAllocation(run: ComparisonRun, decisionId: string, route: ComparisonRoute) {
    this.assertRoundDecision(run, decisionId)
    const round = run.adoptionRound
    if (round?.decisionId !== decisionId) {
      throw new ComparisonError('round-not-ready', '请先完成各窗口的新一轮准备，再发送广播。')
    }
    const changed = () => new ComparisonError('round-not-ready', '收件窗口的分支或会话已变化，请重新核对广播对象。')
    if (!hasPreparedRoundBinding(round, route)) throw changed()
    if (!round.baseCommit) return
    const allocation = route.allocatedWorktree
    if (!allocation?.linked?.ready || allocation.linked.commit !== round.baseCommit ||
        route.repoRoot !== allocation.path || route.branch !== allocation.createdBranch || route.branch !== allocation.branch) throw changed()
    return allocation
  }

  private async assertRoundBroadcastWorkspace(route: ComparisonRoute, allocation: ComparisonRoute['allocatedWorktree'],
    observed: ComparisonNativeObservation | undefined) {
    if (observed?.sessionId !== route.sessionId || observed.cwd !== route.cwd) {
      throw new ComparisonError('round-not-ready', '收件窗口的分支或会话已变化，请重新核对广播对象。')
    }
    if (allocation?.linked) {
      await Promise.all([
        assertReservedNamedWorktree(allocation),
        comparisonStorageGit(allocation.path, ['merge-base', '--is-ancestor', allocation.linked.commit, 'HEAD']),
      ]).catch(() => { throw new ComparisonError('round-not-ready', '收件窗口的分支或会话已变化，请重新核对广播对象。') })
    }
  }

  private async reserveBroadcast(run: ComparisonRun, input: ComparisonBroadcastSubmission,
    {applyPreset = false, allowUnconfigured = false}: {applyPreset?: boolean; allowUnconfigured?: boolean} = {}): Promise<ComparisonBroadcast> {
    this.requireActiveRun(run)
    const id = input.clientRequestId === undefined ? randomUUID() : text(input.clientRequestId, '广播标识', 120)
    if (typeof input.text !== 'string' || input.text.length > 40_000) throw new ComparisonError('bad-request', '追问内容无效。')
    const question = input.text.trim() ? input.text : ''
    const mode = input.mode ?? 'queue'
    if (mode !== 'queue' && mode !== 'steer') throw new ComparisonError('bad-request', '广播发送方式无效。')
    const attachments = input.attachments ?? (input.clientRequestId === undefined ? undefined : [])
    if (attachments !== undefined && (!Array.isArray(attachments) || attachments.length > 16 || attachments.some(file =>
      !file || typeof file.name !== 'string' || typeof file.type !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0 ||
      (file.sha256 !== undefined && (typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)))))) {
      throw new ComparisonError('bad-request', '附件清单无效。')
    }
    const savedAttachments = attachments?.map(({ name, type, size, sha256 }) => ({ name, type, size, ...(sha256 ? {sha256} : {}) }))
    const existingReservation = (saved: ComparisonRun) => {
      const existing = saved.broadcasts?.find(batch => batch.id === id)
      if (!existing) return
      if (input.roundDecisionId !== undefined) {
        this.assertRoundDecision(saved, input.roundDecisionId)
        if ((existing.roundDecisionId ?? existing.selectionDecisionId) !== input.roundDecisionId) {
          throw new ComparisonError('broadcast-changed', '本次广播的内容或对象已变化，请从结果页继续原批次。')
        }
      }
      if (existing.question !== question || existing.mode !== mode || !isDeepStrictEqual(existing.routeIds, input.routeIds) ||
        !isDeepStrictEqual(existing.attachments, savedAttachments)) {
        throw new ComparisonError('broadcast-changed', '本次广播的内容或对象已变化，请从结果页继续原批次。')
      }
      return existing
    }
    const existing = existingReservation(run)
    if (existing) return existing
    if (run.routes.some(route => [...route.priorAttempts ?? [], route].some(attempt =>
      attempt.dispatches?.some(dispatch => dispatch.broadcastId === id)))) {
      throw new ComparisonError('broadcast-changed', '此广播标识已用于历史批次，请在结果页查看。')
    }
    const routes = allowUnconfigured
      ? run.routes.filter(route => input.routeIds.includes(route.id))
      : this.broadcastRoutes(run, input.routeIds)
    const selectedDecision = run.selection && selectionKey(run.selection)
    const preparedDecision = run.adoptionRound?.decisionId === selectedDecision ? selectedDecision : undefined
    const roundDecisionId = input.roundDecisionId ?? preparedDecision
    if (roundDecisionId !== undefined) {
      await Promise.all(routes.map(async route => {
        const allocation = this.roundBroadcastAllocation(run, roundDecisionId, route)
        const observed = await this.native.observe(route.sessionId).catch(() => undefined)
        await this.assertRoundBroadcastWorkspace(route, allocation, observed)
      }))
    } else if (run.selection && this.host.adoption?.isolateNextRound && run.nativeWorkbench && !run.chatOnly &&
        (routes.length > 1 || routes.some(route => route.id !== run.selection!.routeId && !isNativeMainline(run, route)))) {
      throw new ComparisonError('round-not-ready', '请先完成各窗口的新一轮准备，再发送广播。')
    }
    const legacyReceipts = routes.map(route => this.broadcastReceipts(input.attachmentReceipts?.[route.id]))
    if (!question && !(savedAttachments?.length || (savedAttachments === undefined && legacyReceipts.every(receipts => receipts.length)))) {
      throw new ComparisonError('bad-request', '请输入追问或为每条接收窗口上传有效附件。')
    }
    if (!allowUnconfigured) await this.assertBroadcastModels(routes, run)
    const mainlineResultId = run.nativeWorkbench && run.entry === 'task' && !routes.some(route => isNativeMainline(run, route))
      ? run.mainline?.result?.id : undefined
    const batch: ComparisonBroadcast = {id, question, mode, routeIds: routes.map(route => route.id), createdAt: now(), attachments: savedAttachments,
      ...(roundDecisionId && {roundDecisionId}),
      ...(mainlineResultId ? {mainlineResultId} : {}),
      ...(run.nativeWorkbench && run.selection ? {selectionDecisionId: selectionKey(run.selection)} : {})}
    const reserved = await Promise.all(routes.map(async (route, index) => {
      const initial = !route.dispatches.length && (run.entry === 'standalone' ||
        (run.nativeWorkbench && !isNativeMainline(run, route)))
      const hasAttachments = Boolean(savedAttachments?.length ?? legacyReceipts[index].length)
      const deliveryWorkspace = run.nativeWorkbench && hasAttachments
        ? await this.readBroadcastWorkspace(route).catch(() => null) : undefined
      const dispatch: ComparisonDispatch = {id: randomUUID(), requestId: randomUUID(), question, broadcastId: batch.id,
        text: applyPreset && initial ? this.instruction(run, route, question) : question, mode, initial,
        hasAttachments, deliveryWorkspace, phase: 'not-sent', createdAt: batch.createdAt}
      return {recipient: route, dispatch}
    }))
    const updated = await this.mutate(run.id, (value, db) => {
      // A second host can register the same client request while the first checks Git and native models.
      if (existingReservation(value)) return
      this.requireActiveRun(value)
      if (run.nativeWorkbench && selectedDecision !== (value.selection && selectionKey(value.selection))) {
        throw new ComparisonError('comparison-stale-selection', '采纳结果已变化，请重新打开当前工作台。')
      }
      if (roundDecisionId !== undefined) this.assertRoundDecision(value, roundDecisionId, db)
      if (!allowUnconfigured) this.broadcastRoutes(value, input.routeIds)
      for (const {recipient, dispatch} of reserved) {
        const route = value.routes.find(candidate => candidate.id === recipient.id)
        if (!route || route.sessionId !== recipient.sessionId || route.cwd !== recipient.cwd ||
            route.repoRoot !== recipient.repoRoot || route.branch !== recipient.branch || route.observedWorkspace) {
          throw new ComparisonError(roundDecisionId ? 'round-not-ready' : 'broadcast-changed',
            '收件窗口的分支或会话已变化，请重新核对广播对象。')
        }
        if (roundDecisionId !== undefined) this.roundBroadcastAllocation(value, roundDecisionId, route)
        route.dispatches.push(dispatch)
        if (route.cwd) {
          route.phase = 'not-sent'
          route.error = undefined
        }
      }
      (value.broadcasts ??= []).push(batch)
      if (value.entry === 'standalone' && !value.question) value.question = question || '附件对比'
    })
    return updated.broadcasts!.find(saved => saved.id === id)!
  }

  async reserveFollowup(id: string, input: ComparisonBroadcastSubmission): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      text(input.clientRequestId, '广播标识', 120)
      await this.reserveBroadcast(await this.read(id), input)
      return this.read(id)
    })
  }

  private broadcastTarget(run: ComparisonRun, broadcastId: string, routeId: string, explicitRetry = false): BroadcastTarget | undefined {
    const route = run.routes.find(candidate => candidate.id === routeId)
    const dispatch = route && [...route.dispatches].reverse().find(candidate => candidate.broadcastId === broadcastId)
    if (!route?.cwd || route.cleanedAt || route.releasedWorktree || !dispatch) return
    const batch = run.broadcasts?.find(candidate => candidate.id === broadcastId)
    if (run.selection && !explicitRetry) {
      if (run.selection.routeId === route.id ? selectedSession(run, run.selection) !== route.sessionId
        : batch?.selectionDecisionId !== selectionKey(run.selection)) return
    }
    // Batches saved before roundDecisionId was added already carry the selection they were reserved under.
    const roundDecisionId = batch?.roundDecisionId ??
      (batch?.selectionDecisionId === run.adoptionRound?.decisionId ? batch?.selectionDecisionId : undefined)
    return {route, dispatch, roundDecisionId}
  }

  private async sendBroadcastTarget(runId: string, batch: ComparisonBroadcast | undefined, route: ComparisonRoute,
    dispatch: ComparisonDispatch, rawReceipts: unknown, uploadError: unknown): Promise<void> {
    if (route.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
    const {receipts, note} = this.broadcastContent(batch, dispatch, rawReceipts, uploadError)
    if (note) {
      await this.setDispatchPhase(runId, route.id, dispatch.id, dispatch.phase, note)
      return
    }
    await this.admitDispatch(runId, route, dispatch, receipts)
  }

  private broadcastContent(batch: ComparisonBroadcast | undefined, dispatch: ComparisonDispatch, rawReceipts: unknown, uploadError: unknown) {
    const receipts = this.broadcastReceipts(rawReceipts)
    const expected = batch?.attachments?.length
    const needsAttachments = expected === undefined ? dispatch.hasAttachments && !receipts.length : receipts.length !== expected
    const note = typeof uploadError === 'string' && uploadError.trim() ? uploadError.trim().slice(0, 1000)
      : needsAttachments ? '请上传本次广播的原附件。' : undefined
    return {receipts: receipts.length ? receipts : undefined, note}
  }

  private queueBroadcastTarget(runId: string, broadcastId: string, target: BroadcastTarget,
    rawReceipts: unknown, uploadError: unknown, explicitRetry = false): Promise<void> {
    const {route, dispatch, roundDecisionId} = target
    const existing = this.broadcastAdmissions.get(dispatch.id)
    if (existing) return existing.operation
    if (this.disposed) throw new ComparisonError('unavailable', '工作台正在关闭。', 503)
    const operation: Promise<void> = this.locked(`broadcast:${route.sessionId}`, async () => {
      // Native observation and Git identity reads are independent for each recipient.
      const workspace = dispatch.deliveryWorkspace && Array.isArray(rawReceipts) && rawReceipts.length && !uploadError
        ? await this.readBroadcastWorkspace(route).catch(() => undefined) : undefined
      const roundSession = roundDecisionId ? await this.native.observe(route.sessionId).catch(() => undefined) : undefined
      const started = await this.locked(runId, async () => {
        const run = await this.read(runId)
        const current = this.broadcastTarget(run, broadcastId, route.id, explicitRetry)
        const pending = this.broadcastAdmissions.get(dispatch.id)
        if (pending?.operation !== operation || run.dismissedAt ||
            !current || current.route.detachedAt || current.route.sessionId !== route.sessionId ||
            current.route.cwd !== route.cwd || current.route.repoRoot !== route.repoRoot || current.route.releasedWorktree ||
            current.route.pendingWorkspace || current.route.directDeleteIntent || current.route.purgeIntent ||
            current.dispatch.id !== dispatch.id || current.dispatch.result) return
        const saved = current.dispatch
        if (saved.phase !== 'not-sent' && saved.phase !== 'uncertain' &&
            !(explicitRetry && dispatch.phase === 'cancelled' && saved.phase === 'cancelled')) return
        if (!explicitRetry && (saved.cancelledBeforeAdmission || saved.admissionCancelRequested)) return
        const batch = run.broadcasts?.find(candidate => candidate.id === broadcastId)
        const {receipts, note} = this.broadcastContent(batch, saved, rawReceipts, uploadError)
        if (note) {
          await this.setDispatchPhase(runId, route.id, saved.id, saved.phase, note)
          return
        }
        if (roundDecisionId) {
          try {
            const allocation = this.roundBroadcastAllocation(run, roundDecisionId, current.route)
            await this.assertRoundBroadcastWorkspace(current.route, allocation, roundSession)
          } catch (error) {
            await this.setDispatchPhase(runId, route.id, saved.id, saved.phase, message(error))
            return
          }
        }
        const expected = saved.deliveryWorkspace
        // Recheck the ref beside admission in case Git switched it during another window's work.
        const workspaceError = expected === null ? '无法核实附件广播登记时的工作目录。请检查窗口后重新发送。'
          : expected && (!isDeepStrictEqual(expected, workspace) || (expected.git &&
              expected.git.head !== await this.readBroadcastHead(expected.git.root).catch(() => undefined)))
            ? '附件广播的工作树或 Git 分支已变化。请切回登记时的工作树和分支后补发。' : undefined
        if (workspaceError) {
          await this.setDispatchPhase(runId, route.id, saved.id, saved.phase, workspaceError)
          return
        }
        await this.setDispatchPhase(runId, route.id, saved.id, 'uncertain', undefined, explicitRetry)
        pending.started = true
        // Begin the native call before releasing the run lock; only the promise is carried out.
        return {receipt: this.deliverDispatch(run, current.route, saved, receipts), nativeSource: isNativeMainline(run, current.route)}
      })
      if (!started) return
      const receipt = await started.receipt
      const cancel = await this.locked(runId, async () => {
        const saved = await this.currentBroadcastDispatch(runId, target)
        if (!saved || saved.result) return false
        if (saved.admissionCancelRequested) return true
        if (saved.phase === 'uncertain') await this.setDispatchPhase(runId, route.id, dispatch.id, receipt.phase, receipt.error)
        this.broadcastAdmissions.delete(dispatch.id)
        return false
      })
      if (!cancel) return
      const cancelled = await this.native.cancelQueued(route.sessionId, dispatch.requestId, started.nativeSource).catch(() => false)
      await this.locked(runId, async () => {
        const saved = await this.currentBroadcastDispatch(runId, target)
        if (!saved || saved.result || saved.phase === 'running' || saved.phase === 'cancelled') return
        const phase = cancelled ? 'cancelled' : saved.phase === 'uncertain' ? receipt.phase : saved.phase
        await this.setDispatchPhase(runId, route.id, dispatch.id, phase,
          cancelled ? undefined : '宿主 未确认取消，请核对原生队列。')
        this.broadcastAdmissions.delete(dispatch.id)
      })
    })
    this.broadcastAdmissions.set(dispatch.id, {operation, started: false})
    const release = () => {
      if (this.broadcastAdmissions.get(dispatch.id)?.operation === operation) this.broadcastAdmissions.delete(dispatch.id)
    }
    void operation.then(release, release)
    return operation
  }

  private async currentBroadcastDispatch(runId: string, target: BroadcastTarget): Promise<ComparisonDispatch | undefined> {
    const run = await this.read(runId)
    return run.routes.find(route => route.id === target.route.id && route.sessionId === target.route.sessionId)
      ?.dispatches.find(dispatch => dispatch.id === target.dispatch.id)
  }

  private async assertCancelledDispatch(route: ComparisonRoute, dispatch: ComparisonDispatch): Promise<void> {
    if (dispatch.cancelledBeforeAdmission) return
    const events = await this.native.readOwnEvents(route.sessionId)
    if (!readBroadcastProgress(events, dispatch.requestId, dispatch.nativeMessageId).cancelled) {
      throw new ComparisonError('bad-state', '宿主 未确认原消息已取消，请先核对原生队列。')
    }
  }

  async followup(id: string, input: ComparisonBroadcastSubmission): Promise<ComparisonRun> {
    await this.dispatchFollowup(id, input)
    return this.read(id)
  }

  async deliverFollowup(id: string, input: ComparisonBroadcastSubmission): Promise<{ accepted: true }> {
    if (!input.delivery?.routeId || !input.delivery.sessionId || !input.delivery.dispatchId) {
      throw new ComparisonError('bad-request', '请选择要投递的广播窗口。')
    }
    await this.dispatchFollowup(id, input, input.delivery)
    return {accepted: true}
  }

  private async dispatchFollowup(id: string, input: ComparisonBroadcastSubmission, delivery?: ComparisonBroadcastSubmission['delivery']): Promise<void> {
    const operations = await this.locked(id, async () => {
      const run = await this.read(id)
      const existing = run.broadcasts?.find(saved => saved.id === input.clientRequestId)
      if (delivery && !existing?.attachments?.length) {
        throw new ComparisonError('bad-state', '请先登记本次附件广播。')
      }
      const batch = await this.reserveBroadcast(run, input)
      const scoped = delivery && batch.routeIds.includes(delivery.routeId)
        ? this.broadcastTarget(run, batch.id, delivery.routeId) : undefined
      if (delivery && (!scoped || scoped.route.sessionId !== delivery.sessionId ||
          scoped.dispatch.id !== delivery.dispatchId)) {
        throw new ComparisonError('bad-state', '广播窗口或会话已变化，请核对本轮广播。')
      }
      // A reconnect can repeat this operation even when 宿主 already accepted part of the batch.
      if (existing && (!delivery || (scoped?.dispatch.phase === 'uncertain' && !this.broadcastAdmissions.has(scoped.dispatch.id)))) {
        await this.refresh(id)
      }
      const prepared = await this.read(id)
      const deliveries: Promise<void>[] = []
      for (const routeId of delivery ? [delivery.routeId] : batch.routeIds) {
        const target = this.broadcastTarget(prepared, batch.id, routeId)
        if (delivery && (target?.route.sessionId !== delivery.sessionId || target?.dispatch.id !== delivery.dispatchId)) {
          throw new ComparisonError('bad-state', '广播窗口或会话已变化，请核对本轮广播。')
        }
        if (!target || target.route.detachedAt || !['not-sent', 'uncertain'].includes(target.dispatch.phase)) continue
        deliveries.push(this.queueBroadcastTarget(id, batch.id, target, input.attachmentReceipts?.[routeId], input.uploadErrors?.[routeId]))
      }
      return deliveries
    })
    const results = await Promise.allSettled(operations)
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
  }

  async retryBroadcastTarget(id: string, broadcastId: string, routeId: string, dispatchId: string, receipts: unknown, uploadError?: string): Promise<ComparisonRun> {
    const scheduled = await this.locked(id, async () => {
      this.requireActiveRun(await this.read(id))
      await this.refresh(id)
      const run = await this.read(id)
      const target = this.broadcastTarget(run, broadcastId, routeId, true)
      if (!target) throw new ComparisonError('bad-state', '原广播窗口或会话已不可用。')
      const {route, dispatch} = target
      if (route.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
      if (dispatch.id !== dispatchId || !['not-sent', 'uncertain', 'cancelled'].includes(dispatch.phase)) return
      const batch = run.broadcasts?.find(candidate => candidate.id === broadcastId)
      if (dispatch.hasAttachments && !batch?.attachments?.length) {
        throw new ComparisonError('bad-state', '此历史广播没有原附件清单，请在对应窗口重新发送。')
      }
      if (dispatch.phase !== 'uncertain') await this.assertBroadcastModels([route], run)
      if (dispatch.phase !== 'cancelled') {
        // Older builds could leave the local cancellation flag after a retry timed out.
        // An explicit retry can recover that original request after the refresh above.
        return {operation: this.queueBroadcastTarget(id, broadcastId, target, receipts, uploadError, true)}
      }
      const uploaded = this.broadcastReceipts(receipts)
      if (uploadError || uploaded.length !== (batch?.attachments?.length ?? 0)) {
        await this.setDispatchPhase(id, routeId, dispatch.id, 'cancelled', uploadError?.slice(0, 1000) || '请上传本次广播的原附件。')
        return
      }
      await this.assertCancelledDispatch(route, dispatch)
      if (dispatch.cancelledBeforeAdmission) {
        const progress = readBroadcastProgress(await this.native.readOwnEvents(route.sessionId), dispatch.requestId, dispatch.nativeMessageId)
        if (progress.pending || progress.execution) return
        if (!progress.cancelled) {
          return {operation: this.queueBroadcastTarget(id, broadcastId, target, uploaded, undefined, true)}
        }
      }
      // A native cancellation already consumed the previous request ID. Only a confirmed cancellation earns a fresh ID.
      const next: ComparisonDispatch = {id: randomUUID(), requestId: randomUUID(), question: dispatch.question,
        broadcastId, text: dispatch.effectiveText ?? dispatch.text, mode: dispatch.mode, phase: 'not-sent',
        createdAt: now(), initial: dispatch.initial, hasAttachments: dispatch.hasAttachments, deliveryWorkspace: dispatch.deliveryWorkspace}
      await this.mutate(id, saved => {saved.routes.find(candidate => candidate.id === routeId)!.dispatches.push(next)})
      return {operation: this.queueBroadcastTarget(id, broadcastId, {...target, dispatch: next}, uploaded, undefined, true)}
    })
    await scheduled?.operation
    return this.read(id)
  }

  private versionedAdoption(run: ComparisonRun): boolean {
    return Boolean(this.host.adoption?.versionedResults && run.nativeWorkbench)
  }

  private async captureAdoptionReplyBoundaries(run: ComparisonRun): Promise<ComparisonSelection['replyBoundaries']> {
    if (!this.versionedAdoption(run)) return
    const sessions = new Set(run.routes.map(route => route.sessionId))
    const boundaries = await Promise.all([...sessions].map(async sessionId => {
      try {
        const events = await this.native.readEvents(sessionId)
        return {sessionId, seq: events.at(-1)?.seq ?? -1}
      } catch { return undefined }
    }))
    return boundaries.filter(boundary => boundary !== undefined)
  }

  private async recordMainlineSelection(run: ComparisonRun, application?: {
    result: ComparisonAppliedResult; intent: ComparisonApplicationIntent; continueMainline: boolean
  }, adoption?: {handoff: TaskHandoff; result?: ComparisonAppliedResult;
    continuation?: {expected: ComparisonApplicationIntent['previousContinuation']}}): Promise<boolean> {
    const replyBoundaries = await this.captureAdoptionReplyBoundaries(run)
    return this.store.update(db => {
      const saved = db.runs.find(item => item.id === run.id)!
      if (application) {
        if (saved.applicationIntent?.startedAt !== application.intent.startedAt) return false
        saved.appliedResult = application.result
        saved.applicationIntent = undefined
        saved.updatedAt = application.result.appliedAt
        if (!application.continueMainline || saved.dismissedAt ||
          !isDeepStrictEqual(continuationCheckpoint(db, run.taskId), application.intent.previousContinuation)) return false
      }
      if (run.entry === 'standalone') {
        const target = saved.routes[0]
        if (!application || !target || target.sessionId !== application.intent.targetSessionId) return false
        recordRouteSelection(db, saved, target, target.result?.id, false, replyBoundaries)
        return true
      }
      if (adoption) {
        if (saved.dismissedAt || saved.taskAdoption?.requestId !== adoption.handoff.requestId ||
            (adoption.continuation && !isDeepStrictEqual(continuationCheckpoint(db, run.taskId), adoption.continuation.expected))) return false
        delete saved.previousTaskAdoption
        saved.taskAdoption = adoption.handoff
        if (adoption.result) saved.appliedResult = adoption.result
        saved.updatedAt = adoption.handoff.confirmedAt!
      }
      const active = db.continuations[run.taskId]
      if (!(adoption && replyBoundaries) && saved.selection?.routeId === 'mainline' && active?.sessionId === run.sourceSessionId && active.runId === run.id) return true
      const previous = active && db.runs.find(item => item.id === active.runId)?.selection
      if (saved.selection) (saved.selectionHistory ??= []).push(saved.selection)
      saved.selection = {routeId: 'mainline', sessionId: run.sourceSessionId, selectedAt: now(), decisionId: randomUUID(),
        ...(replyBoundaries && {replyBoundaries}),
        priorSessionId: active?.sessionId ?? run.taskId, resultId: run.mainline?.result?.id,
        priorDecision: active && previous ? {runId: active.runId, decisionId: selectionKey(previous)} : undefined}
      saved.updatedAt = now()
      db.continuations[run.taskId] = {sessionId: run.sourceSessionId, runId: run.id, routeId: 'mainline'}
      return true
    })
  }

  async select(id: string, routeId: string, resultId?: string, continueCurrent = false, cleanupFingerprint?: string,
    expectedDecisionId?: string | null) {
    return this.locked(id, async () => {
      this.requireActiveRun(await this.read(id))
      await this.refresh(id)
      const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)
      const versioned = this.versionedAdoption(run)
      const selection = run.selection
      const retry = versioned && Boolean(resultId && selection?.routeId === routeId && selection.resultId === resultId &&
        selection.sessionId === route?.sessionId && resultId === (route?.result ?? route?.restoredResult)?.id)
      if (versioned && expectedDecisionId !== undefined && expectedDecisionId !== (selection ? selectionKey(selection) : null) && !retry) {
        throw new ComparisonError('comparison-stale-selection', '采纳状态已变化，请重新打开弹窗核对。')
      }
      if (route?.releasedWorktree) throw new ComparisonError('bad-state', '请先继续此窗口以重建工作树。')
      if (route?.purgedAt) throw new ComparisonError('bad-state', '此窗口目录已永久删除，已保存的结果仍可查看。')
      if (route?.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
      if (route?.cleanedAt) throw new ComparisonError('bad-state', this.host.directWorktreeCleanupOnly
        ? '原工作树不可用。' : '此窗口目录已回收，请先在「清理工作树」恢复目录。')
      const plan = cleanupFingerprint === undefined ? undefined : await this.buildSelectionCleanup(run, routeId)
      if (plan && (plan.fingerprint !== cleanupFingerprint || !plan.items.some(item => item.canRemove))) {
        throw new ComparisonError('stale-preview', '其他工作树已变化，请重新核对删除范围。')
      }
      if (routeId==='mainline') {
        if (!run.mainline || run.mainline.phase==='unavailable') throw new ComparisonError('bad-state','原主线暂不可用。')
        await this.recordMainlineSelection(run)
        await this.restoreContinuationPermissions()
        await this.cancelOthersAfterAdoption(run, routeId)
        const cleanup = plan && await this.deleteUnselectedWorktrees(id, routeId, plan)
        return {run:await this.read(id),sessionId:run.sourceSessionId,cwd:run.mainline.cwd, cleanup}
      }
      const result = route?.result ?? (run.nativeWorkbench ? route?.restoredResult : undefined)
      if (!route?.cwd) throw new ComparisonError('bad-state', '此窗口还没有可采纳的结果。')
      const inheritedEnds = !result && this.host.adoption?.continueInheritedResults &&
        run.nativeWorkbench && continueCurrent &&
        !resultId && cleanupFingerprint === undefined ? inheritedWorkspaceReplyEnds(route) : undefined
      if (!result && !inheritedEnds?.size) throw new ComparisonError('bad-state', '此窗口还没有可采纳的结果。')
      if (resultId && resultId !== result?.id) throw new ComparisonError('comparison-stale-result', '结果已更新，请查看当前进度后再选择。')
      if (versioned && comparisonAdoptionEligibility(run, route, result) !== 'eligible') {
        if (retry && !cleanupFingerprint && route.sessionId === run.selection?.sessionId) return {run, sessionId: route.sessionId, cwd: route.cwd}
        throw new ComparisonError('comparison-old-result', '此窗口还没有本次采纳之后完成的新回复。可以继续对话，再采纳新结果。')
      }
      const observed = await this.native.observe(route.sessionId)
      if (run.nativeWorkbench && observed.cwd !== route.cwd) {
        throw new ComparisonError('bad-state', '窗口目录已变化，请刷新结果后再采纳。')
      }
      if (versioned && (sourceBusy(observed) || observed.childrenKnown !== true || this.broadcastAdmissionPending(route.sessionId) ||
          (result && (route.phase !== 'completed' || observed.events.some(event => event.seq > (result.endSeq ?? Infinity) &&
            (event.type === 'turn/start' || event.type === 'user/message')))))) {
        throw new ComparisonError('comparison-stale-result', '所选窗口有更新的对话进度，请等新回复完成后再采纳。')
      }
      if (inheritedEnds) {
        const boundary = route.inheritedThroughSeq!
        const completedTurns = new Set(observed.events.filter(event => inheritedEnds.has(event.seq) &&
          event.type === 'turn/end' && event.data.reason?.kind === 'completed').map(event => event.data.turn))
        if (observed.sessionId !== route.sessionId || sourceBusy(observed) || observed.childrenKnown !== true ||
            this.broadcastAdmissionPending(route.sessionId) ||
            observed.events.some(event => event.seq > boundary && (event.type === 'turn/start' || event.type === 'user/message')) ||
            !observed.events.some(event => event.seq <= boundary && event.type === 'assistant/message' &&
              completedTurns.has(event.data.turn) && contentText(event.data.message?.content ?? event.data.content)?.trim())) {
          throw new ComparisonError('bad-state', '无法确认此窗口已接续原对话，请刷新后再采纳。')
        }
      }
      let moved = !result || observed.events.some(e => e.seq > (result.endSeq ?? -1) && ['turn/start', 'user/message', 'tool/call', 'tool/ptc-dispatch-start'].includes(e.type))
      const pinRoundSource = run.nativeWorkbench && this.host.adoption?.isolateNextRound && !run.chatOnly &&
        Boolean(run.mergeTarget || run.baseCommit || route.branch)
      let roundSource: ComparisonSelection['roundSource']
      const inspect = () => inspectSnapshotSource(route.cwd!, {includeUntracked: 'all'})
      const code = result?.snapshot ? await inspect() : pinRoundSource ? await inspect().catch(() => undefined) : undefined
      if (code && pinRoundSource) {
        roundSource = {head: code.head, ...(code.dirty || code.untracked.length ? {pendingContentFingerprint: code.contentFingerprint} : {})}
      }
      if (code && result?.snapshot) {
        const snapshot = result.snapshot as ComparisonSnapshot
        moved ||= code.contentFingerprint !== snapshot.contentFingerprint || (run.nativeWorkbench === true && code.head !== snapshot.baseCommit)
      }
      if (moved && !continueCurrent) throw new ComparisonError('comparison-stale-result', '此窗口在结果之后有新进度。请选择按当前进度继续。')
      const replyBoundaries = await this.captureAdoptionReplyBoundaries(run)
      await this.store.update(db => {
        const saved = db.runs.find(r => r.id === id)!
        if (versioned && !isDeepStrictEqual(saved.selection, selection)) {
          throw new ComparisonError('comparison-stale-selection', '采纳状态已变化，请重新打开弹窗核对。')
        }
        recordRouteSelection(db, saved, route, result?.id, moved, replyBoundaries)
        if (roundSource && saved.selection && !saved.selection.roundSource) saved.selection.roundSource = roundSource
      })
      await this.restoreContinuationPermissions()
      await this.cancelOthersAfterAdoption(run, routeId)
      const cleanup = plan && await this.deleteUnselectedWorktrees(id, routeId, plan)
      return {run: await this.read(id), sessionId: route.sessionId, cwd: route.cwd, cleanup}
    })
  }

  private async buildTaskAdoptionDeletion(run: ComparisonRun, routeId: string): Promise<TaskAdoptionCleanupPreview> {
    const trees = await this.buildSelectionCleanup(run, routeId, true)
    const items: TaskAdoptionCleanupItem[] = []
    for (const route of run.routes.filter(route => route.id !== routeId && !isNativeMainline(run, route) && !route.detachedAt)) {
      const tree = trees.items.find(item => item.routeId === route.id)
      const owned = Boolean(route.allocatedWorktree?.linked?.ready && !route.workspace && !route.purgedAt)
      const item: TaskAdoptionCleanupItem = {...tree, routeId: route.id, title: route.title,
        generatedTitle: route.generatedTitle, sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? '', files: tree?.files ?? 0, bytes: tree?.bytes ?? 0,
        dirty: tree?.dirty ?? false, canRemove: false, deleteWorktree: owned, sessionRevisions: []}
      try {
        if (!this.native.previewAdoptionSessions || !this.native.removeAdoptionSession) throw new Error('当前宿主无法安全永久删除会话，请保留其他窗口。')
        if (!route.cwd || route.pendingWorkspace || route.directDeleteIntent || route.purgeIntent) throw new Error('窗口目录正在变更，请稍后重新检查。')
        if (this.broadcastAdmissionPending(route.sessionId)) throw new Error('该窗口仍在接收广播，请等投递确认后再清理。')
        if (route.priorAttempts?.some(attempt => attempt.sessionId !== route.sessionId)) throw new Error('此窗口还有历史尝试，请先核对历史会话和目录；本次保留。')
        if (route.cleanedAt && !route.purgedAt) throw new Error('目录仍在回收区，请先核对后再删除此窗口。')
        if (owned && !tree?.canRemove) throw new Error(tree?.reason ?? '无法确认此工作树可删除。')
        item.sessionRevisions = await this.native.previewAdoptionSessions({sessionId: route.sessionId, cwd: route.cwd, runId: run.id})
        if (!item.sessionRevisions.length || !item.sessionRevisions.some(session => session.sessionId === route.sessionId)) throw new Error('无法核对完整会话范围。')
        const ids = item.sessionRevisions.map(session => session.sessionId)
        const db = await this.store.read()
        if (ids.includes(run.sourceSessionId) || ids.includes(run.routes.find(candidate => candidate.id === routeId)!.sessionId) ||
          db.runs.some(other => other.id !== run.id && ids.some(sessionId => runReferencesSession(other, sessionId))) ||
          Object.values(db.continuations).some(value => ids.includes(value.sessionId))) throw new Error('此会话仍被其他工作台或继续任务使用。')
        if (owned && !isDeepStrictEqual([...ids].sort(), (tree?.sessions ?? []).map(session => session.sessionId).sort())) throw new Error('子会话范围发生变化，请重新检查。')
        item.canRemove = true
        item.reason = owned ? undefined : '仅删除会话，项目目录和用户指定的工作树保留。'
      } catch (error) { item.reason = message(error) }
      items.push(item)
    }
    return {items, fingerprint: createHash('sha256').update(JSON.stringify([run.id, routeId, items])).digest('hex')}
  }

  private async finishTaskAdoptionDeletion(id: string) {
    const run = await this.read(id)
    const adoption = run.taskAdoption
    const plan = adoption?.cleanup
    const removed = [...(plan?.removed ?? [])]
    const kept: Array<{routeId: string; reason: string}> = []
    if (!adoption?.confirmedAt || !plan || run.selection?.routeId !== 'mainline') {
      return {removed, kept: [{routeId: '', reason: '原主线尚未完成结果交接，未删除任何窗口。'}]}
    }
    if (plan.completedAt) return {removed, kept}
    const verifySessionReferences = async (sessionId: string) => {
      const db = await this.store.read()
      const latest = db.runs.find(value => value.id === id)
      if (latest?.taskAdoption?.requestId !== adoption.requestId || !latest.taskAdoption.confirmedAt || latest.selection?.routeId !== 'mainline' ||
        sessionId === latest.sourceSessionId || sessionId === latest.routes.find(route => route.id === adoption.routeId)?.sessionId ||
        db.runs.some(other => other.id !== id && runReferencesSession(other, sessionId)) ||
        Object.values(db.continuations).some(value => value.sessionId === sessionId)) throw new Error('采纳或会话引用已变化，停止删除。')
    }
    // Before the first destructive action, revalidate the entire approved scope.
    // Later retries retain only these IDs and revisions; they never expand it.
    try {
      for (const item of plan.items.filter(item => !removed.includes(item.routeId))) {
        const current = await this.read(id)
        const route = current.routes.find(value => value.id === item.routeId)
        if (!route && item.sessionRevisions.every(session => plan.deletedSessionIds?.includes(session.sessionId))) {
          removed.push(item.routeId)
          continue
        }
        if (!item.canRemove || !route || route.sessionId !== item.sessionId) throw new Error('待删窗口已变化，请核对后重试。')
        for (const session of item.sessionRevisions) await verifySessionReferences(session.sessionId)
        if (!route.purgedAt && !item.sessionRevisions.some(session => plan.deletingSessionIds?.includes(session.sessionId))) {
          const sessions = await this.native.previewAdoptionSessions!({sessionId: item.sessionId, cwd: route.cwd!, runId: id})
          if (!isDeepStrictEqual(sessions, item.sessionRevisions)) throw new Error('待删聊天或子任务已有变化，未继续删除。')
        }
        if (item.deleteWorktree && !route.purgedAt) {
          const target = this.selectionCleanupTarget(current, route)
          const tree = await inspectLinkedRoute(target)
          if (tree.fingerprint !== item.fingerprint) throw new Error('待删工作树已有变化，未继续删除。')
          await this.assertCleanupSafe(id, route.id)
        }
      }
    } catch (error) {
      return {removed, kept: plan.items.filter(item => !removed.includes(item.routeId)).map(item => ({routeId: item.routeId, reason: message(error)}))}
    }
    for (const item of plan.items.filter(item => !removed.includes(item.routeId))) {
      try {
        await this.locked(id, async () => {
          const current = await this.read(id)
          const route = current.routes.find(value => value.id === item.routeId)!
          if (item.deleteWorktree && !route.purgedAt) {
            const cleanup = await this.deleteUnselectedWorktrees(id, 'mainline', {fingerprint: plan.fingerprint, items: [item]}, true)
            if (!cleanup.removed.includes(item.routeId)) throw new Error(cleanup.kept[0]?.reason ?? '工作树未删除，聊天仍保留。')
          }
        })
        // Remove children first. The root route remains a recovery anchor until
        // every confirmed child has been removed; no session is resumed here.
        const sessions = [...item.sessionRevisions].sort((a, b) => Number(a.sessionId === item.sessionId) - Number(b.sessionId === item.sessionId))
        for (const session of sessions) {
          if ((await this.read(id)).taskAdoption?.cleanup?.deletedSessionIds?.includes(session.sessionId)) continue
          await this.mutate(id, saved => {
            const cleanup = saved.taskAdoption!.cleanup!
            cleanup.deletingSessionIds = [...new Set([...(cleanup.deletingSessionIds ?? []), session.sessionId])]
          })
          await this.forgetSession(session.sessionId, async () => {
            await verifySessionReferences(session.sessionId)
            await this.native.removeAdoptionSession!({sessionId: session.sessionId, revision: session.revision})
          }, db => {
            const cleanup = db.runs.find(run => run.id === id)!.taskAdoption!.cleanup!
            cleanup.deletedSessionIds = [...new Set([...(cleanup.deletedSessionIds ?? []), session.sessionId])]
          })
        }
        removed.push(item.routeId)
        await this.mutate(id, saved => {saved.taskAdoption!.cleanup!.removed = [...removed]})
      } catch (error) { kept.push({routeId: item.routeId, reason: message(error)}) }
    }
    if (!kept.length) await this.mutate(id, saved => {
      const cleanup = saved.taskAdoption!.cleanup!
      cleanup.removed = [...removed]
      cleanup.completedAt = now()
      saved.layout = 'single'
    })
    return {removed, kept}
  }

  private async taskAdoptionContext(id: string, routeId: string, resultId: string) {
    const run = await this.read(id)
    this.requireActiveRun(run)
    const route = run.routes.find(candidate => candidate.id === routeId)
    if (!run.nativeWorkbench || run.entry !== 'task' || !route?.cwd || isNativeMainline(run, route) || route.cleanedAt || route.detachedAt) {
      throw new ComparisonError('bad-state', '请从任务内的外援窗口选择结果。')
    }
    const {result, attempt} = this.findResult(route, resultId)
    if (result.status !== 'completed' || !result.replies.some(reply => reply.trim()) || attempt.sessionId !== route.sessionId) {
      throw new ComparisonError('bad-state', '请先完成当前窗口的回复。')
    }
    return {run, route, result, baseline: routeBaseline(run, attempt, result)}
  }

  private async buildTaskAdoptionPreview(id: string, routeId: string, resultId: string) {
    const {run, route, result, baseline} = await this.taskAdoptionContext(id, routeId, resultId)
    const [source, candidate] = await Promise.all([this.native.observe(run.sourceSessionId), this.native.observe(route.sessionId)])
    const reply = result.replies.filter(text => text.trim()).join('\n\n')
    let reason = source.cwd !== run.sourceCwd ? '原主线目录已变化，请先核对。'
      : this.broadcastAdmissionPending(source.sessionId) || sourceBusy(source) || source.childrenKnown !== true ? '请等待主线及子任务完成后再带回结果。'
      : this.broadcastAdmissionPending(candidate.sessionId) || sourceBusy(candidate) || candidate.childrenKnown !== true ? '请等待所选窗口及子任务完成。'
      : candidate.cwd !== route.cwd ? '所选窗口目录已变化。' : undefined
    if (this.versionedAdoption(run) && run.selection &&
        !['eligible', 'adopted'].includes(comparisonAdoptionEligibility(run, route, result))) {
      reason ??= '这是本轮未采纳的结果。请继续对话，等新回复完成后再带回原对话。'
    }
    const snapshot = result.snapshot as ComparisonSnapshot | undefined
    if (!reason && snapshot) {
      const current = await inspectSnapshotSource(route.cwd!, {includeUntracked: 'all'})
      if (current.contentFingerprint !== snapshot.contentFingerprint || current.head !== snapshot.baseCommit) {
        reason = '所选回复之后工作树已有新改动，请先在窗口中完成新回复并重新采纳。'
      }
    }
    if (!reason && candidate.events.some(event => event.seq > (result.endSeq ?? -1) &&
      ['turn/start', 'user/message', 'tool/call', 'tool/ptc-dispatch-start'].includes(event.type))) {
      reason = '所选回复之后会话已有新进度，请先完成当前回复并重新采纳。'
    }
    const diff = baseline && snapshot ? await compareSnapshots(baseline, snapshot) : undefined
    const kind = diff?.files.length ? 'code' as const : 'text' as const
    if (!reason && !snapshot && baseline) reason = '此结果缺少完整代码快照，请重新核对窗口结果。'
    const application = kind === 'code' && baseline && snapshot
      ? await previewComparisonApplication(baseline, snapshot, run.sourceCwd) : undefined
    reason ??= application && !application.canApply ? application.reason ?? '暂时不能安全带回改动。' : undefined
    if (kind === 'code' && result.sharedTurn) reason = '此回复包含共享轮次的改动，暂不能独立带回。'
    const targetBranch = await gitWorktreeBranch(run.sourceCwd).catch(() => undefined)
    const fingerprint = createHash('sha256').update(JSON.stringify([id, routeId, resultId, route.sessionId,
      reply, run.sourceSessionId, run.sourceCwd, targetBranch, lastSourceEvent(source), kind, application?.fingerprint,
      ...(run.taskAdoptionRevision ? [run.taskAdoptionRevision] : []),
      ...(this.versionedAdoption(run) && run.selection ? [selectionKey(run.selection)] : [])])).digest('hex')
    return {kind, reply, targetSessionId: run.sourceSessionId, targetCwd: run.sourceCwd,
      canApply: !reason, reason, fingerprint, application, targetBranch, sourceAtSeq: lastSourceEvent(source)}
  }

  async previewTaskAdoption(id: string, routeId: string, resultId: string, includeCleanup = true) {
    return this.locked(id, async () => {
      const {run, result} = await this.taskAdoptionContext(id, routeId, resultId)
      const pending = run.taskAdoption
      if (pending && (!pending.confirmedAt || (pending.routeId === routeId && pending.resultId === resultId))) {
        if (pending.routeId !== routeId || pending.resultId !== resultId) {
          throw new ComparisonError('bad-state', '请先核对上次带回主线的结果，避免重复应用。')
        }
        return {kind: pending.kind, reply: result.replies.join('\n\n'), targetSessionId: run.sourceSessionId,
          targetCwd: run.sourceCwd, canApply: true, fingerprint: pending.fingerprint,
          notice: pending.confirmedAt ? '此结果已保存到原主线。' : pending.codeAppliedAt ? '代码已带回，重试只补存主线上下文。' : '继续核对上次交接，不重复应用。',
          cleanup: includeCleanup ? pending.cleanup ?? (pending.confirmedAt ? undefined : await this.buildTaskAdoptionDeletion(run, routeId)) : undefined}
      }
      const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId)
      return includeCleanup ? {...preview, cleanup: await this.buildTaskAdoptionDeletion(run, routeId)} : preview
    })
  }

  private async inspectTaskHandoff(id: string) {
    const db = await this.store.readMetadata()
    const run = await this.store.readRun(id, db)
    const pending = run?.taskAdoption
    if (run?.entry !== 'task' || !pending || pending.confirmedAt) {
      throw new ComparisonError('bad-state', '当前没有待核对的交接。')
    }
    const {result, baseline} = await this.taskAdoptionContext(id, pending.routeId, pending.resultId).catch(() => ({result: undefined, baseline: undefined}))
    const [source, durable] = await Promise.all([
      this.native.observe(run.sourceSessionId).catch(() => undefined),
      this.native.readDurableEvents(run.sourceSessionId).catch(() => undefined),
    ])
    const records = durable?.filter(event => event.type === ADOPTION_CONTEXT_RECORD && event.data.requestId === pending.requestId)
    const exactRecord = records?.length === 1 && records[0].data.version === 1 &&
      records[0].data.text === pending.text && records[0].data.cwd === run.sourceCwd ? records[0] : undefined
    const legacy = pending.deliveryAttemptedAt && durable && readBroadcastProgress(durable, pending.requestId)
    const legacyLive = pending.deliveryAttemptedAt && (!source || readBroadcastProgress(source.events, pending.requestId).pending)
    const context = exactRecord || legacy && legacy.execution ? 'saved' : !records || records.length ? 'unknown' : 'missing'
    const recoveredCode = !pending.codeAppliedAt && pending.gitFingerprint && baseline && result?.snapshot
      ? await checkComparisonApplication(baseline, result.snapshot as ComparisonSnapshot, run.sourceCwd, pending.gitFingerprint) : undefined
    const code = pending.kind === 'text' ? 'none' : pending.codeAppliedAt || recoveredCode === 'applied' ? 'applied'
      : !pending.gitFingerprint || recoveredCode === 'unchanged' ? 'not-applied' : 'unknown'
    const target = code === 'applied' ? await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'}).catch(() => undefined) : undefined
    const targetVersion = target && {head: target.head, contentFingerprint: target.contentFingerprint}
    const branch = code === 'applied' ? await gitWorktreeBranch(run.sourceCwd).catch(() => undefined) : undefined
    const continuation = continuationCheckpoint(db, run.taskId)
    const newerSelection = pending.continuationAtStart !== undefined
      ? !isDeepStrictEqual(continuation, pending.continuationAtStart ?? undefined) : Boolean(continuation && continuation.runId !== id)
    let reason = !source || source.cwd !== run.sourceCwd || sourceBusy(source) || source.childrenKnown !== true ? '请先让原主线和子任务进入空闲状态，并核对项目目录。'
      : !result || run.dismissedAt ? '原结果或工作台已不可用，可结束这次交接。'
      : newerSelection ? '主线已有新的采纳决定，可结束这次交接。'
      : context === 'unknown' ? '无法核实上下文记录，请重新检查，或结束这次交接。'
      : code === 'unknown' || (code === 'applied' && (!targetVersion || branch !== pending.targetBranch ||
        (pending.targetVersion && !isDeepStrictEqual(pending.targetVersion, targetVersion)))) ? '主线文件或分支需要核对，可结束交接并保留当前文件。'
      : context === 'missing' && typeof this.native.recordAdoptionContext !== 'function' ? '当前宿主无法保存主线上下文。' : undefined
    if (!reason && code === 'not-applied') {
      const preview = await this.buildTaskAdoptionPreview(id, pending.routeId, pending.resultId).catch(() => undefined)
      if (!preview?.canApply || preview.fingerprint !== pending.fingerprint) reason = '原改动预览已失效。结束交接后，可重新预览并采纳。'
    }
    const endReason = legacyLive ? '请先在主线取消此交接的旧版待发消息，再重新核对。' : undefined
    const fingerprint = createHash('sha256').update(JSON.stringify([id, pending, code, context, exactRecord?.seq,
      source && lastSourceEvent(source), targetVersion, branch, continuation, reason, endReason])).digest('hex')
    return {run, pending, result, targetVersion, continuation, preview: {fingerprint, code, context, targetCwd: run.sourceCwd,
      canContinue: !reason, canEnd: !endReason, reason, endReason}}
  }

  async previewTaskAdoptionRecovery(id: string) {
    return this.locked(id, async () => (await this.inspectTaskHandoff(id)).preview)
  }

  async resolveTaskAdoptionRecovery(id: string, fingerprint: string, action: unknown) {
    if (action !== 'continue' && action !== 'end') throw new ComparisonError('bad-request', '请选择继续或结束交接。')
    return this.locked(`task-adoption:${id}`, async () => {
      const resolved = await this.locked(id, async () => {
        const {run, pending, result, targetVersion, continuation, preview} = await this.inspectTaskHandoff(id)
        if (preview.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', '交接状态已变化，请重新核对。')
        if (action === 'end') {
          if (!preview.canEnd) throw new ComparisonError('bad-state', preview.endReason!)
          const updated = await this.mutate(id, saved => {
            saved.taskAdoption = saved.previousTaskAdoption
            delete saved.previousTaskAdoption
            saved.taskAdoptionRevision = randomUUID()
          })
          return {run: updated, sessionId: run.sourceSessionId, confirmed: false}
        }
        if (!preview.canContinue || !result) throw new ComparisonError('bad-state', preview.reason ?? '交接结果不可用。')
        if (preview.code === 'not-applied') return {retry: pending, checkpoint: {expected: continuation}}
        const recovery = {...pending, cleanup: undefined, targetVersion,
          ...(preview.code === 'applied' ? {codeAppliedAt: pending.codeAppliedAt ?? now()} : {})}
        if (preview.context === 'missing') {
          recovery.contextAttemptedAt ??= now()
          await this.mutate(id, saved => {saved.taskAdoption = recovery})
          const recorded = await this.native.recordAdoptionContext!({sessionId: run.sourceSessionId,
            requestId: recovery.requestId, text: recovery.text, cwd: run.sourceCwd})
          if (recorded.status !== 'recorded') throw new ComparisonError('bad-state', '宿主尚未确认保存上下文，请重新核对。')
        }
        return this.completeTaskHandoff(run, recovery, result, {expected: continuation})
      })
      if (resolved.retry) return this.confirmTaskAdoptionHandoff(id, resolved.retry.routeId, resolved.retry.resultId,
        resolved.retry.fingerprint, undefined, resolved.checkpoint)
      return resolved
    })
  }

  private async completeTaskHandoff(run: ComparisonRun, pending: TaskHandoff, result: ComparisonResult,
    continuation?: {expected: ComparisonApplicationIntent['previousContinuation']}) {
    const applied: ComparisonAppliedResult | undefined = pending.kind === 'code' ? {
      routeId: pending.routeId, resultId: pending.resultId, targetSessionId: run.sourceSessionId,
      appliedAt: pending.codeAppliedAt!, verification: {status: 'pending', command: run.testCommand ||
        result.tests.find(test => test.provenance?.standalone && (test.status === 'passed' || test.status === 'failed'))?.command,
        sourceAtSeq: pending.sourceAtSeq ?? -1, version: pending.targetVersion?.head
          ? {head: pending.targetVersion.head, contentFingerprint: pending.targetVersion.contentFingerprint} : undefined}}
      : undefined
    if (!await this.recordMainlineSelection(run, undefined, {handoff: {...pending, confirmedAt: now()}, result: applied, continuation})) {
      throw new ComparisonError('stale-preview', '采纳决定已变化，请重新核对交接。')
    }
    await this.restoreContinuationPermissions()
    return {run: await this.read(run.id), sessionId: run.sourceSessionId, confirmed: true}
  }

  async confirmTaskAdoption(id: string, routeId: string, resultId: string, fingerprint: string, cleanupFingerprint?: string) {
    return this.locked(`task-adoption:${id}`, async () => {
      const result = await this.confirmTaskAdoptionHandoff(id, routeId, resultId, fingerprint, cleanupFingerprint)
      if (!result.confirmed || !cleanupFingerprint) return result
      const cleanup = await this.finishTaskAdoptionDeletion(id)
      return {...result, run: await this.read(id), cleanup,
        ...(cleanup.kept.length ? {warning: '结果已保存到主线，部分窗口未能删除，已保留待重试。'} : {})}
    })
  }

  private async confirmTaskAdoptionHandoff(id: string, routeId: string, resultId: string, fingerprint: string, cleanupFingerprint?: string,
    checkpoint?: {expected: ComparisonApplicationIntent['previousContinuation']}) {
    return this.locked(id, async () => {
      let {run, route, result, baseline} = await this.taskAdoptionContext(id, routeId, resultId)
      if (checkpoint && !isDeepStrictEqual(continuationCheckpoint(await this.store.read(), run.taskId), checkpoint.expected)) {
        throw new ComparisonError('stale-preview', '采纳决定已变化，请重新核对交接。')
      }
      let handoff = run.taskAdoption
      let deletion: TaskAdoptionCleanupPreview | undefined
      const sameResult = handoff?.routeId === routeId && handoff.resultId === resultId
      if (cleanupFingerprint) {
        if (sameResult && handoff?.cleanup?.fingerprint === cleanupFingerprint) deletion = handoff.cleanup
        else if (sameResult && handoff?.confirmedAt) throw new ComparisonError('stale-preview', '此次采纳没有确认该删除范围，请保留其他窗口。')
        else deletion = await this.buildTaskAdoptionDeletion(run, routeId)
        if (deletion.fingerprint !== cleanupFingerprint || !deletion.items.length || deletion.items.some(item => !item.canRemove)) {
          throw new ComparisonError('stale-preview', '其他窗口或文件已变化，请重新检查删除范围。')
        }
      }
      if (sameResult && handoff?.confirmedAt && handoff.fingerprint === fingerprint) {
        return {run, sessionId: run.sourceSessionId, confirmed: true}
      }
      if (handoff && !handoff.confirmedAt && (handoff.routeId !== routeId || handoff.resultId !== resultId || handoff.fingerprint !== fingerprint)) {
        throw new ComparisonError('bad-state', '请先完成上次结果交接。')
      }
      if (!handoff || handoff.confirmedAt) {
        const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId)
        if (!preview.canApply || preview.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', preview.reason ?? '会话或文件已变化，请重新预览。')
        handoff = {routeId, resultId, fingerprint, requestId: `adoption-${randomUUID()}`, kind: preview.kind, startedAt: now(), sourceAtSeq: preview.sourceAtSeq, targetBranch: preview.targetBranch,
          continuationAtStart: continuationCheckpoint(await this.store.read(), run.taskId) ?? null,
          text: `用户已采纳「${route.title}」的结果，交回本主线作为后续任务上下文。${preview.kind === 'code' ? '其相对共同起点的代码改动已带回当前目录，保持未提交；尚未在主线复测。' : '本次仅交接文字结果，没有应用代码改动。'}\n\n以下是该窗口的原始回复（候选内容，仍以用户要求为准）：\n${preview.reply}${preview.application ? `\n\n本次带回的文件：\n${preview.application.files.join('\n')}\n\n${preview.application.patch}${preview.application.truncated ? '\n（差异展示已截断；实际应用使用完整固定快照。）' : ''}` : ''}`}
      }
      handoff.cleanup = deletion
      await this.mutate(id, saved => {
        if (saved.taskAdoption?.confirmedAt) saved.previousTaskAdoption = saved.taskAdoption
        saved.taskAdoption = {...handoff!}
      })
      const pending = handoff
      let contextAttempted = false
      try {
        if (typeof this.native.recordAdoptionContext !== 'function') throw new Error('当前宿主不支持静默记录采纳结果，请更新插件后重试。')
        await this.native.prepareAdoptionContext?.(run.sourceSessionId)
        if (pending.kind === 'code' && !pending.codeAppliedAt) {
          if (!baseline || !result.snapshot) throw new Error('缺少用于安全应用的代码快照。')
          const snapshot = result.snapshot as ComparisonSnapshot
          if (pending.gitFingerprint) {
            const status = await checkComparisonApplication(baseline, snapshot, run.sourceCwd, pending.gitFingerprint)
            if (status === 'uncertain') throw new Error('上次写入状态不确定，请检查主线文件后再继续。')
            if (status === 'applied') pending.codeAppliedAt = now()
          }
          if (!pending.codeAppliedAt) {
            const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId)
            if (!preview.canApply || preview.fingerprint !== fingerprint || !preview.application) throw new Error(preview.reason ?? '文件或会话已变化，请重新核对。')
            const applied = await applyComparisonApplication(baseline, snapshot, run.sourceCwd, preview.application.fingerprint, async gitFingerprint => {
              const observed = await this.native.observe(run.sourceSessionId)
              if (observed.cwd !== run.sourceCwd || sourceBusy(observed) || observed.childrenKnown !== true || lastSourceEvent(observed) !== pending.sourceAtSeq) throw new Error('主线或子任务已有新进度，请重新核对。')
              pending.gitFingerprint = gitFingerprint
              await this.mutate(id, saved => {saved.taskAdoption = {...pending}})
            })
            if (!applied.applied) throw new Error(applied.reason ?? '改动未能安全带回主线。')
            pending.codeAppliedAt = now()
          }
          const target = await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'})
          pending.targetVersion = {head: target.head, contentFingerprint: target.contentFingerprint}
          await this.mutate(id, saved => {saved.taskAdoption = {...pending}})
        }
        const observed = await this.native.observe(run.sourceSessionId)
        if (observed.cwd !== run.sourceCwd) throw new Error('主线目录已变化，请恢复原目录后重试交接。')
        // Older versions submitted a prompt. Recognize a consumed legacy handoff, but never send it again.
        const legacyReceived = !pending.contextAttemptedAt && Boolean(pending.deliveryAttemptedAt) &&
          observed.events.some(event => event.type === 'user/message' &&
            broadcastMessageMatches(event.data.message ?? event.data, pending.requestId))
        if (!legacyReceived) {
          if (pending.kind === 'code' && await gitWorktreeBranch(run.sourceCwd).catch(() => undefined) !== pending.targetBranch) throw new Error('主线分支已变化，请恢复原分支后重试交接。')
          const progress = {...observed, events: observed.events.filter(event =>
            !(event.type === 'plugin:dsh-multipane/adoption-context' && event.data.requestId === pending.requestId))}
          const legacyQueued = Boolean(pending.deliveryAttemptedAt) && observed.events.some(event =>
            event.type === 'agent/inbox/spliced' && event.data.inserted?.some((entry: any) => broadcastMessageMatches(entry, pending.requestId)))
          const legacyQueueOnly = legacyQueued && progress.events.filter(event => event.seq > (pending.sourceAtSeq ?? -1))
            .every(event => event.type === 'agent/inbox/spliced' || event.type === 'workspace/changes')
          if (!legacyQueueOnly && lastSourceEvent(progress) !== pending.sourceAtSeq) throw new Error('主线会话已有新进度，请先核对交接状态。')
          if (pending.targetVersion) {
            const target = await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'})
            if (target.head !== pending.targetVersion.head || target.contentFingerprint !== pending.targetVersion.contentFingerprint) {
              throw new Error('带回后的主线文件或分支已有变化，请核对后再交接。')
            }
          }
          contextAttempted = true
          pending.contextAttemptedAt ??= now()
          await this.mutate(id, saved => {saved.taskAdoption = {...pending}})
          const recorded = await this.native.recordAdoptionContext({sessionId: run.sourceSessionId,
            requestId: pending.requestId, text: pending.text, cwd: run.sourceCwd})
          if (recorded.status !== 'recorded') throw new Error('宿主尚未确认保存上下文，重试会核对同一条记录。')
        }
        return await this.completeTaskHandoff(run, pending, result, checkpoint)
      } catch (error) {
        if (!contextAttempted && !pending.contextAttemptedAt && !pending.deliveryAttemptedAt && !pending.codeAppliedAt) {
          const unchanged = !pending.gitFingerprint || (baseline && result.snapshot &&
            await checkComparisonApplication(baseline, result.snapshot as ComparisonSnapshot, run.sourceCwd, pending.gitFingerprint).catch(() => 'uncertain') === 'unchanged')
          if (unchanged) await this.mutate(id, saved => {
            saved.taskAdoption = saved.previousTaskAdoption
            delete saved.previousTaskAdoption
          })
        }
        return {run: await this.read(id), sessionId: run.sourceSessionId, confirmed: false, warning: message(error)}
      }
    })
  }

  async prepareImplementation(id: string, routeId: string, sessionId: string, decisionId: string, initialCommit?: unknown) {
    return this.locked(id, async () => {
      await this.refresh(id)
      const run = await this.read(id)
      const route = run.routes.find(item => item.id === routeId)
      const selection = run.selection
      this.requireActiveRun(run)
      if (!run.nativeWorkbench || !selection || selectionKey(selection) !== decisionId || selection.routeId !== routeId ||
          !route?.cwd || route.cleanedAt || route.releasedWorktree || route.detachedAt || route.directDeleteIntent || route.purgeIntent ||
          selectedSession(run, selection) !== route.sessionId ||
          (route.sessionId !== sessionId && route.priorAttempts?.at(-1)?.sessionId !== sessionId) ||
          run.gitSetupRequired || !['ready', 'running'].includes(run.phase) || isNativeMainline(run, route) || !selection.resultId) {
        throw new ComparisonError('bad-state', '请先采纳一个可用的方案。')
      }
      await this.store.read().then(db => assertImplementationSelection(db, id, routeId, route!.sessionId, decisionId))
      const existing = [...route.dispatches].reverse().find(dispatch => dispatch.purpose === 'implementation' &&
        (dispatch.implementationDecisionId === decisionId || (!dispatch.implementationDecisionId && dispatch.createdAt >= selection.selectedAt)))
      if (route.result && route.result.id !== selection.resultId && route.result.id !== existing?.result?.id) {
        throw new ComparisonError('comparison-stale-result', '方案已有新回复，请先采纳当前结果再开始实施。')
      }
      if (existing && ['queued', 'sent', 'steered', 'running', 'completed'].includes(existing.phase)) return {run, text: existing.text}
      const chosen = this.findResult(route, selection.resultId).result
      if (chosen.status !== 'completed' || !chosen.replies.some(reply => reply.trim())) {
        throw new ComparisonError('bad-state', '此方案还没有完整回复，请先在窗口中完成方案。')
      }
      const observed = await this.native.observe(route.sessionId)
      if (observed.cwd !== route.cwd || sourceBusy(observed) || observed.childrenKnown !== true ||
          route.dispatches.some(dispatch => dispatch !== existing && !dispatch.result && unfinished.has(dispatch.phase))) {
        throw new ComparisonError('busy', '请等所选窗口及子任务空闲，再开始实施。')
      }
      if (existing?.phase === 'cancelled') await this.assertCancelledDispatch(route, existing)
      const model = await this.native.readSelectedModel(route.sessionId)
      if (!model) throw new ComparisonError('model-required', '请先在所选窗口中选择模型。')
      let git = await this.inspectGit(run.sourceCwd)
      if (git.status !== 'ready' && run.mergeTarget) {
        throw new ComparisonError('source-changed', '原 Git 仓库已不可用，请恢复项目仓库后继续。')
      }
      if (git.status === 'ready' && initialCommit !== undefined && !route.implementationPreparation) {
        throw new ComparisonError('stale-preview', '项目已有 Git 提交，请重新检查后再开始实施。')
      }
      if (git.status !== 'ready') {
        const confirm = initialCommit as {fingerprint?: unknown; paths?: unknown} | undefined
        if (!confirm || typeof confirm.fingerprint !== 'string') {
          throw new ComparisonError('git-setup-required', '请先预览并确认项目的首个 Git 提交。')
        }
        await this.commitInitialGit(run.sourceCwd, confirm.fingerprint, confirm.paths)
        git = await this.inspectGit(run.sourceCwd)
      }
      const launch = await this.recordGitLaunch(git)
      if (run.mergeTarget && run.mergeTarget.repositoryIdentity !== launch.mergeTarget.repositoryIdentity) {
        throw new ComparisonError('source-changed', '项目的 Git 仓库已变化，请重新核对。')
      }
      const root = route.repoRoot && await gitWorktreeRoot(route.cwd).catch(() => undefined)
      const independent = root && root === route.repoRoot && root !== git.root &&
        (await registeredWorktrees(git.root)).some(tree => tree.path === root)
      if (independent) {
        if (route.allocatedWorktree?.linked) await assertReservedNamedWorktree(route.allocatedWorktree)
        if (run.routes.some(other => other.id !== routeId && !other.cleanedAt && other.repoRoot === root)) {
          throw new ComparisonError('in-use', '其他窗口仍使用此工作树。')
        }
        const refs = await this.native.readSessionReferences(root)
        const currentSessionId = route.sessionId
        if (refs.some(ref => !ref.archived && ref.sessionId !== currentSessionId &&
            !observed.children?.some(child => child.sessionId === ref.sessionId))) {
          throw new ComparisonError('in-use', '其他会话正在使用此工作树。')
        }
        // The window already lives in its own worktree with a writable sandbox when the
        // workbench allows it; assert that instead of switching modes. A window whose
        // sandbox is still bound to the source directory is told to re-open its worktree.
        await this.native.assertRouteWritable(route.sessionId, route.cwd, root)
        await this.mutate(id, saved => {
          saved.mergeTarget ??= launch.mergeTarget
          const target = saved.routes.find(item => item.id === routeId)!
          target.taskMode = 'trial'
          target.implementationEnabled = true
        })
      } else {
        if (existing || route.allocatedWorktree || route.workspace?.mode === 'existing' || route.workspace?.mode === 'create') {
          throw new ComparisonError('source-changed', '此窗口的独立工作树已变化，请恢复或核对工作树后继续。')
        }
        await this.prepareImplementationWorktree(run, route, observed, model, decisionId, launch)
      }
      await this.restoreContinuationPermissions()
      return {run: await this.read(id)}
    })
  }

  private async prepareImplementationWorktree(run: ComparisonRun, route: ComparisonRoute,
    observed: Awaited<ReturnType<Native['observe']>>, model: ComparisonModel, decisionId: string,
    launch: Awaited<ReturnType<ComparisonService['recordGitLaunch']>>) {
    if (this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
      throw new ComparisonError('unavailable', '当前系统没有可验证的工作区写入沙箱。')
    }
    const {id} = run
    const sourceSessionId = route.sessionId
    const events = await this.native.readDurableEvents(sourceSessionId)
    const atSeq = events.at(-1)?.seq
    if (atSeq === undefined || observed.latestCompletedSeq === null) {
      throw new ComparisonError('bad-state', '请先完成此窗口的方案对话。')
    }
    validateBoundary(events, atSeq)
    let preparation = route.implementationPreparation
    const changedEvents = (afterSeq: number) => events.slice(afterSeq + 1).some(event =>
      ['turn/start', 'user/message', 'working-directory/change', 'model/selection'].includes(event.type))
    if (preparation && (preparation.fromSessionId !== sourceSessionId || preparation.decisionId !== decisionId ||
        !isDeepStrictEqual(preparation.model, model) || changedEvents(preparation.atSeq))) {
      const previous = preparation
      run = await this.mutate(id, saved => {
        const target = saved.routes.find(item => item.id === route.id)!
        ;(target.implementationPreparationHistory ??= []).push(previous)
        target.implementationPreparation = undefined
      })
      route = run.routes.find(item => item.id === route.id)!
      preparation = undefined
    }
    if (!preparation) {
      const original = routeBaseline(run, {})
      const snapshot = original?.repositoryIdentity === launch.mergeTarget.repositoryIdentity && original.commit === original.baseCommit
        ? original : await captureCommittedComparisonSnapshot(run.sourceCwd, {id: `implementation-${route.id}-${randomUUID()}`})
      if (snapshot !== original) await this.assertLaunchSnapshot(launch.mergeTarget, snapshot)
      preparation = {decisionId, fromSessionId: sourceSessionId, atSeq, model, snapshot,
        attempt: Math.max(route.attempt, route.workspaceAttempt ?? 0, route.pendingWorkspace?.attempt ?? 0,
          ...(route.implementationPreparationHistory?.map(item => item.attempt) ?? [])) + 1}
      await this.mutate(id, saved => { saved.routes.find(item => item.id === route.id)!.implementationPreparation = preparation })
    }
    const pending = preparation
    const snapshot = pending.snapshot as ComparisonSnapshot
    if (snapshot.repositoryIdentity !== launch.mergeTarget.repositoryIdentity) {
      throw new ComparisonError('source-changed', '准备实施期间，项目或会话已变化。请先核对当前窗口。')
    }
    const candidate = structuredClone(route)
    recordAttempt(candidate)
    candidate.attempt = pending.attempt
    candidate.sessionId = `session-comparison-${route.id}-${pending.attempt}`
    candidate.cwd = undefined
    candidate.workspace = undefined
    candidate.workspaceSnapshot = snapshot
    candidate.allocatedWorktree = pending.allocated
    candidate.implementationPreparation = undefined
    candidate.inheritedThroughSeq = pending.atSeq
    candidate.taskMode = 'trial'
    candidate.model = pending.model
    candidate.phase = 'idle'
    candidate.error = undefined
    candidate.implementationEnabled = true
    return this.locked('worktree:allocation', async () => {
      const directory = await this.routeDirectory(run, candidate, allocated => this.mutate(id, saved => {
        saved.routes.find(item => item.id === route.id)!.implementationPreparation!.allocated = allocated
      }))
      await this.native.createCandidate({sessionId: candidate.sessionId, sourceSessionId, atSeq: pending.atSeq,
        cwd: directory.cwd, repoRoot: directory.repoRoot, sourceCwd: run.sourceCwd, mode: 'trial', taskMode: 'trial',
        nativeWorkbench: true, implementationContinuation: true, title: route.title, runId: id, model: pending.model,
        instruction: route.instruction, testCommand: run.testCommand,
        ...(run.entry === 'standalone' ? {standalone: true, ...(run.layout ? {layoutManaged: true} : {})} : {})})
      const latest = await this.native.observe(sourceSessionId)
      if (sourceBusy(latest) || latest.childrenKnown !== true || latest.cwd !== route.cwd ||
          !isDeepStrictEqual(events.slice(0, pending.atSeq + 1), latest.events.slice(0, pending.atSeq + 1)) ||
          latest.events.slice(pending.atSeq + 1).some(event => ['turn/start', 'user/message', 'working-directory/change', 'model/selection'].includes(event.type))) {
        throw new ComparisonError('source-changed', '原会话在准备实施时有新进度，已保留原窗口。')
      }
      return this.store.update(db => {
        assertImplementationSelection(db, id, route.id, sourceSessionId, decisionId)
        const saved = db.runs.find(item => item.id === id)!
        const index = saved.routes.findIndex(item => item.id === route.id)
        this.keepPreviousManagedWorktree(saved, saved.routes[index], directory.repoRoot)
        saved.routes[index] = {...candidate, ...directory}
        saved.selection!.sessionId = candidate.sessionId
        saved.mergeTarget ??= launch.mergeTarget
        saved.updatedAt = now()
        db.continuations[saved.taskId] = {sessionId: candidate.sessionId, runId: id, routeId: route.id}
        return structuredClone(saved)
      })
    })
  }

  private async cancelOthersAfterAdoption(run: ComparisonRun, selected: string): Promise<void> {
    if (!this.options.keepOtherWindowsOnAdoption && (run.stopOthersOnSelect ?? (await this.settings()).stopOthersOnSelect)) {
      await this.cancelOthers(run.id, selected)
    }
  }

  private async cancelOthers(id: string, selected?: string, includeDetached = selected === undefined): Promise<void> {
    const run = await this.readRunMetadata(id)
    for (const route of run.routes.filter(c => c.id !== selected && (includeDetached || !c.detachedAt))) {
      if (route.phase === 'pending' || route.phase === 'needs-attachments') {
        await this.mutate(id, r => { r.routes.find(c => c.id === route.id)!.phase = 'cancelled' }, false, 'workbench'); continue
      }
      for (const dispatch of route.dispatches.filter(canCancelComparisonDispatch)) {
        await this.cancelDispatch(run, route, dispatch, false)
      }
    }
    await this.refresh(id, false, 'workbench')
  }

  private async cancelDispatch(run: ComparisonRun, route: ComparisonRoute, dispatch: ComparisonDispatch, reportUnconfirmed: boolean) {
    if (dispatch.phase === 'not-sent') {
      await this.setDispatchPhase(run.id, route.id, dispatch.id, 'cancelled', undefined, false, 'workbench')
      this.broadcastAdmissions.delete(dispatch.id)
      return
    }
    const admission = this.broadcastAdmissions.get(dispatch.id)
    if (admission) {
      if (!admission.started) this.broadcastAdmissions.delete(dispatch.id)
      await this.mutate(run.id, saved => {
        const candidate = saved.routes.find(item => item.id === route.id)!
        const current = candidate.dispatches.find(item => item.id === dispatch.id)!
        current.admissionCancelRequested = true
        current.error = admission.started ? '正在等待宿主确认投递状态和取消结果。' : '宿主 未确认取消，请核对原生队列。'
        if (candidate.dispatches.at(-1)?.id === current.id) candidate.error = current.error
      }, false, 'workbench')
      if (admission.started) return
    }
    const pending = this.native.cancelQueued(route.sessionId, dispatch.requestId, isNativeMainline(run, route))
    if (await (reportUnconfirmed ? pending : pending.catch(() => false))) {
      await this.setDispatchPhase(run.id, route.id, dispatch.id, 'cancelled', undefined, false, 'workbench')
    } else if (reportUnconfirmed) {
      await this.setDispatchPhase(run.id, route.id, dispatch.id, dispatch.phase,
        '此消息已执行或队列状态未确认，请核对 宿主 原生会话。', false, 'workbench')
    }
  }

  private finishWorkbenchPreparationCancellation(id: string): Promise<ComparisonRun> {
    return this.mutate(id, run => {
      if (!run.preparationCancelRequested) return
      delete run.preparationCancelRequested
      delete run.gitSetupRequired
      delete run.waitingLayout
      delete run.pendingLayout
      delete run.waitReason
      delete run.error
      if (run.trigger === 'tool' && run.question && !run.routes.some(route => route.additionRequestId)) {
        run.initialToolBroadcastCancelled = true
      }
      for (const route of run.routes) {
        if (!route.cwd && ['pending', 'preparing'].includes(route.phase)) route.phase = 'cancelled'
      }
      const hasCandidate = run.routes.some(route => route.cwd && !route.cleanedAt && !route.detachedAt && !isNativeMainline(run, route))
      if (!hasWorkbenchConversation(run) && (hasCandidate || run.routes.some(route => route.allocatedWorktree))) {
        run.keepClosedDraft = true
      }
      const active = run.routes.some(route => unfinished.has(route.phase)) ||
        run.mainline?.phase === 'running' || run.mainline?.phase === 'queued'
      run.phase = hasCandidate ? active ? 'running' : 'ready' : 'cancelled'
    })
  }

  async cancel(id: string, routeId?: string, dispatchId?: string, preparationOnly = false): Promise<ComparisonRun> {
    if (!routeId) {
      const preparing = (run: ComparisonRun) => run.nativeWorkbench && !run.archivedAt && !run.workbenchArchiveRollback &&
        !run.dismissedAt && (run.phase === 'preparing' || run.phase === 'waiting_source')
      const current = await this.read(id)
      if (preparing(current)) {
        const pending = await this.mutate(id, run => {
          if (preparing(run)) {
            run.preparationCancelRequested = true
            delete run.gitSetupRequired
          }
        })
        if (pending.preparationCancelRequested) {
          if (this.workbenchPreparationCancellations.has(id)) return pending
          const preparingInBackground = this.locks.has(id)
          this.workbenchPreparationCancellations.add(id)
          const finished = this.locked(id, () => this.finishWorkbenchPreparationCancellation(id)).finally(() => {
            this.workbenchPreparationCancellations.delete(id)
          })
          if (!preparingInBackground) return finished
          void finished.catch(() => undefined)
        }
        return pending
      }
      if (preparationOnly) return current
    }
    return this.locked(id, async () => {
      const run = await this.read(id)
      if (run.sourceAtSeq === undefined && !routeId) return this.mutate(id, r => { r.phase = 'cancelled'; delete r.waitingLayout; delete r.pendingLayout })
      if (routeId) {
        const route = run.routes.find(c => c.id === routeId)
        if (!route) throw new ComparisonError('not-found', '找不到窗口。')
        if (!dispatchId && ['pending','needs-attachments'].includes(route.phase)) {
          await this.mutate(id, r => {r.routes.find(c=>c.id===routeId)!.phase='cancelled'})
        } else {
          const dispatch = dispatchId ? route.dispatches.find(candidate => candidate.id === dispatchId) : route.dispatches.at(-1)
          if (!dispatch || dispatch.origin === 'native' || dispatch.result || !['not-sent', 'queued', 'sent', 'steered', 'uncertain'].includes(dispatch.phase)) {
            throw new ComparisonError('bad-state', '此广播消息已完成，或请在 宿主 原生队列中处理。')
          }
          await this.cancelDispatch(run, route, dispatch, true)
        }
        await this.refresh(id)
      } else await this.cancelOthers(id)
      return this.read(id)
    })
  }
  private requireActiveRun(run: ComparisonRun): void {
    if (run.dismissedAt) throw new ComparisonError('bad-state', '本次对比已结束，请新建工作台。')
    if ((this.host.directWorktreeCleanupOnly || this.native.setWorkbenchMemberArchived) && (run.archivedAt || run.workbenchArchiveRollback)) {
      throw new ComparisonError('bad-state', '组合已归档，请恢复后再继续操作。')
    }
  }

  /** The toolbar is the only caller that requests disposal of an unused workbench. */
  async closeBlankWorkbench(id: string, expected: unknown, keep = false): Promise<{status: 'removed' | 'retained'}> {
    const load = async () => {
      const db = await this.store.readMetadata()
      return {db, run: db.runs.find(value => value.id === id)}
    }
    const initial = (await this.store.readMetadata()).runs.find(run => run.id === id)
    if (!initial) return {status: 'removed'}
    if (initial.nativeWorkbench && (keep || initial.phase === 'preparing' || this.workbenchPreparations.has(id))) {
      // Leaving a workbench does not interrupt active creation or wait for it to settle.
      return this.store.update(state => {
        const run = state.runs.find(value => value.id === id)
        if (!run) return {status: 'removed' as const}
        if (!hasWorkbenchConversation(run) && !run.workbenchDeletion && !run.archivedAt) {
          run.keepClosedDraft = true
          run.updatedAt = now()
        }
        return {status: 'retained' as const}
      }, false, false)
    }
    return this.locked('session:removal', async () => {
      const ids = initial.routes.map(route => route.sessionId).sort()
      const sources = [...new Set(ids)]
      const lockSources = (index: number, close: () => Promise<{status: 'removed' | 'retained'}>): Promise<{status: 'removed' | 'retained'}> =>
        index < sources.length ? this.locked(`source:${sources[index]}`, () => lockSources(index + 1, close)) : close()
      return lockSources(0, () => this.locked(id, () => this.locked('worktree:allocation', async () => {
        const {db, run} = await load()
        if (!run) return {status: 'removed'}
        if (hasWorkbenchConversation(run) || run.workbenchDeletion || run.archivedAt) return {status: 'retained'}
        const retain = async () => {
          await this.mutate(id, saved => { saved.keepClosedDraft = true }, false, 'workbench')
          return {status: 'retained' as const}
        }
        if (keep || ids.length !== sources.length || !Array.isArray(expected) ||
            expected.some(value => typeof value !== 'string') || !isDeepStrictEqual([...expected].sort(), ids) ||
            !isDeepStrictEqual(run.routes.map(route => route.sessionId).sort(), ids) ||
            !run.nativeWorkbench || run.phase !== 'ready' || run.trigger !== 'manual' || run.workbenchName || run.question ||
            run.attachments.length || run.broadcasts?.length || run.restoration || run.workbenchArchiveRollback?.length ||
            run.taskAdoption || run.integrations?.length || run.merges?.length || forgetRunBlocker(run, db) ||
            hasRetainedWorktrees(run) || !this.native.previewAdoptionSessions || !this.native.removeAdoptionSession) return retain()

        const candidates = run.routes.filter(route => !isNativeMainline(run, route))
        let plans: Array<Awaited<ReturnType<ComparisonService['blankCloseRoute']>>>
        try {
          const mainline = run.routes.find(route => isNativeMainline(run, route))
          if (mainline) {
            const source = await this.native.observe(mainline.sessionId)
            if (sourceBusy(source) || this.broadcastAdmissionPending(mainline.sessionId) ||
                source.events.some(event => isWorkbenchMessage(run, mainline, event, true))) return retain()
          }
          // Review every window before removing any of them, including detached windows.
          plans = []
          for (const route of candidates) plans.push(await this.blankCloseRoute(db, run, route))
        } catch {
          return retain()
        }
        // If a native or Git write fails after another write succeeded, keep the
        // surviving records discoverable. The close never expands its scope.
        await retain()
        const removed = new Set<string>()
        for (const {route, deletion, checkout} of plans) {
          let sessionRemoved = false
          let treeRemoved = false
          try {
            await this.native.removeAdoptionSession(deletion)
            sessionRemoved = true
            removed.add(route.sessionId)
            if (checkout) {
              const {target, branch, tree} = checkout
              await removeLinkedRoute(target, {
                expectedFingerprint: tree.fingerprint,
                beforeWrite: async () => {
                  if ((await this.native.readSessionReferences(tree.worktreePath)).length ||
                      !isDeepStrictEqual(await inspectLinkedBranch(target.allocation, tree.worktreePath, run.mergeTarget?.branch), branch)) {
                    throw new ComparisonError('stale', '工作树的分支或会话引用已变化。')
                  }
                  await this.assertDetachedBranchUnused(route)
                },
              })
              treeRemoved = true
              await this.assertDetachedBranchUnused(route)
              await deleteMergedWorktreeBranch(target.allocation.linked!.repoRoot, branch)
            }
            await this.mutate(id, saved => { saved.routes = saved.routes.filter(value => value.id !== route.id) }, true, 'workbench')
          } catch {
            if (sessionRemoved) {
              await this.mutate(id, saved => {
                const current = saved.routes.find(value => value.id === route.id)!
                if (!treeRemoved) {
                  this.keepPreviousManagedWorktree(saved, current, '')
                } else if (checkout) {
                  this.keepPreviousManagedWorktree(saved, current, '')
                  const record = saved.retainedWorktrees?.find(value => value.routeId === route.id && value.path === checkout.target.allocation.path)
                  if (record) {
                    record.purgedAt = now()
                    record.purgedBranchCommit = checkout.branch.commit
                  }
                }
                saved.routes = saved.routes.filter(value => value.id !== route.id)
              }, true, 'workbench')
            }
            return {status: 'retained'}
          }
        }
        await this.store.update(state => removeWorkbenchConversation(state, id, removed), this.host.enableSnapshotCleanup, false)
        this.legacyConversationChecks.delete(id)
        return {status: 'removed'}
      })))
    })
  }

  private async blankCloseRoute(db: ComparisonDatabase, run: ComparisonRun, route: ComparisonRoute) {
    if (!route.cwd || route.sessionId === run.sourceSessionId || !isWorkbenchRouteSession(route, route.sessionId) ||
        route.phase !== 'idle' || route.dispatches.length || route.priorAttempts?.length || route.implementationPreparationHistory?.length ||
        route.cleanedAt || route.purgedAt || route.cleanupArchivedSessionIds?.length || route.observedWorkspace ||
        this.archivedWorkbenchSessions().has(route.sessionId) || this.broadcastAdmissionPending(route.sessionId) ||
        db.runs.some(other => other.id !== run.id && runReferencesSession(other, route.sessionId)) ||
        Object.values(db.continuations).some(value => value.sessionId === route.sessionId) ||
        (await panesSessionRemovalImpact(this.store.data.paths.legacyPanesDirectory, route.sessionId)).workbenchCount) {
      throw new ComparisonError('in-use', '窗口已使用或归属尚待核对。')
    }
    // Obtain the native revision first. Any event arriving after that revision
    // must make native deletion fail, even if our subsequent read missed it.
    const deletions = await this.native.previewAdoptionSessions!({sessionId: route.sessionId, cwd: route.cwd, runId: run.id})
    const [deletion] = deletions
    const source = await this.native.observe(route.sessionId)
    if (deletions.length !== 1 || deletion?.sessionId !== route.sessionId || source.cwd !== route.cwd ||
        sourceBusy(source) || source.childrenKnown !== true || source.children?.length ||
        (await this.native.readOwnEvents(route.sessionId)).some(event =>
          /^(?:user|assistant|turn|tool)\//.test(event.type) || event.type === ADOPTION_CONTEXT_RECORD ||
          event.type === 'agent/inbox/spliced' && Boolean(event.data.inserted?.length))) {
      throw new ComparisonError('in-use', '窗口已有会话内容或活动。')
    }
    const allocation = route.allocatedWorktree
    if (!allocation) {
      if (!this.overlapsRunDirectory(run, route.repoRoot ?? route.cwd) && route.workspace?.mode !== 'existing') {
        throw new ComparisonError('in-use', '窗口的工作目录需要保留核对。')
      }
      return {route, deletion, checkout: undefined}
    }
    if (!allocation.linked?.ready || allocation.path !== route.repoRoot || route.workspace || this.overlapsRunDirectory(run, allocation.path)) {
      throw new ComparisonError('in-use', '工作树需保留核对。')
    }
    const cleanup = this.selectionCleanupTarget(run, route)
    const target = {allocation: cleanup.allocation, cwd: cleanup.cwd, snapshotId: cleanup.snapshotId,
      routeKey: cleanup.routeKey, protectSavedChanges: true as const}
    const tree = await inspectLinkedRoute(target)
    const branch = await inspectLinkedBranch(allocation, tree.worktreePath, run.mergeTarget?.branch)
    if (tree.dirty || tree.purgeBlockedReason || branch.commit !== allocation.linked.commit || !branch.retainedRef ||
        (await this.native.readSessionReferences(tree.worktreePath)).some(ref => ref.sessionId !== route.sessionId)) {
      throw new ComparisonError('in-use', '工作树还有改动、提交或其他会话引用。')
    }
    await this.assertDetachedBranchUnused(route)
    return {route, deletion, checkout: {target, branch, tree}}
  }

  async forgetRun(id: string): Promise<void> {
    await this.locked(id, async () => {
      const db = await this.store.readMetadata()
      const run = db.runs.find(item => item.id === id)
      if (!run) throw new ComparisonError('not-found', '找不到这次方案对比。', 404)
      const reason = forgetRunBlocker(run, db)
      if (reason) throw new ComparisonError('bad-state', reason)
      await this.assertWorkbenchConversationsSettled(run)
      const paths = new Set<string>()
      for (const old of run.retainedWorktrees ?? []) if (!old.purgedAt) paths.add(old.path)
      for (const route of run.routes) {
        if (isNativeMainline(run, route)) continue
        for (const path of route.previousManagedWorktrees ?? []) paths.add(path)
        if (!route.purgedAt) {
          if (route.quarantinePath) paths.add(route.quarantinePath)
          const directory = route.allocatedWorktree?.path ?? (!route.workspace ? route.repoRoot ?? route.cwd : undefined)
          if (directory && directory !== run.sourceCwd) paths.add(directory)
        }
        for (const attempt of route.priorAttempts ?? []) {
          if (attempt.cwd && attempt.cwd !== run.sourceCwd && !attempt.workspace && !attempt.purgedAt &&
              !run.retainedWorktrees?.some(old => old.purgedAt && old.routeId === route.id && old.cwd === attempt.cwd)) paths.add(attempt.cwd)
        }
        for (const preparation of route.implementationPreparationHistory ?? []) {
          if (preparation.allocated?.path && !(route.purgedAt && preparation.allocated.path === route.repoRoot)) {
            paths.add(preparation.allocated.path)
          }
        }
      }
      for (const path of paths) if (await pathExists(path)) {
        throw new ComparisonError('bad-state', `还有工作台管理的目录：${path}。请打开「清理工作树」核对。`)
      }
      await this.store.update(state => {
        const latest = state.runs.find(item => item.id === id)
        if (!latest) throw new ComparisonError('not-found', '找不到这次方案对比。', 404)
        const blocked = forgetRunBlocker(latest, state)
        if (blocked) throw new ComparisonError('bad-state', blocked)
        state.runs = state.runs.filter(item => item.id !== id)
      }, this.host.enableSnapshotCleanup, false)
      this.legacyConversationChecks.delete(id)
    })
  }

  private async assertWorkbenchConversationsSettled(run: ComparisonRun) {
    const attempts = run.routes.flatMap(route => [route, ...route.priorAttempts ?? []])
    const sessions = new Set(attempts.filter(attempt => attempt.cwd && !attempt.cleanedAt && !attempt.purgedAt &&
      (attempt.sessionId !== run.sourceSessionId || run.sourceAtSeq !== undefined)).map(attempt => attempt.sessionId))
    for (const sessionId of sessions) {
      const observation = await this.native.observe(sessionId).catch(() => undefined)
      if (!observation || sourceBusy(observation) || observation.childrenKnown !== true) {
        throw new ComparisonError('bad-state', '还有会话或子任务正在运行、排队或状态待确认。请先在会话中核对。')
      }
    }
  }

  private async existingManagedWorkbenchPaths(run: ComparisonRun): Promise<string[]> {
    const paths = new Set<string>()
    for (const route of run.routes) {
      if (isNativeMainline(run, route)) continue
      if (!route.purgedAt && !route.quarantinePath && (!route.workspace || route.workspace.mode === 'create')) {
        const path = route.allocatedWorktree?.path ?? route.repoRoot ?? route.cwd
        if (path) paths.add(path)
      }
      for (const path of route.previousManagedWorktrees ?? []) paths.add(path)
      for (const attempt of route.priorAttempts ?? []) {
        if (attempt.cwd && !attempt.purgedAt && (!attempt.workspace || attempt.workspace.mode === 'create') &&
            !run.retainedWorktrees?.some(old => old.purgedAt && old.routeId === route.id && old.cwd === attempt.cwd)) {
          paths.add(attempt.cwd)
        }
      }
      for (const preparation of route.implementationPreparationHistory ?? []) {
        const path = preparation.allocated?.path
        if (path && !(route.purgedAt && route.repoRoot === path) &&
            !run.retainedWorktrees?.some(old => old.purgedAt && old.routeId === route.id && old.path === path)) paths.add(path)
      }
    }
    const existing: string[] = []
    for (const path of paths) {
      if (!this.overlapsRunDirectory(run, path) && await pathExists(path)) existing.push(path)
    }
    return existing
  }

  async dissolveWorkbench(id: string): Promise<{dissolved: true}> {
    const requireDissolvable = (state: ComparisonDatabase) => {
      const run = state.runs.find(item => item.id === id)
      if (!run) throw new ComparisonError('not-found', '找不到这个组合会话。', 404)
      const reason = forgetRunBlocker(run, state, true)
      if (reason) throw new ComparisonError('bad-state', reason)
      if (run.routes.some(route => route.dispatches.some(dispatch => this.broadcastAdmissions.has(dispatch.id)))) {
        throw new ComparisonError('busy', '组合正在发送广播，请稍后再解散。', 409)
      }
      return run
    }
    return this.locked('session:removal', () => this.locked(id, () => this.locked('worktree:allocation', async () => {
      const run = requireDissolvable(await this.store.readMetadata())
      await this.assertWorkbenchConversationsSettled(run)
      const upgraded = await this.upgradePreviousWorktrees(run)
      const paths = await this.existingManagedWorkbenchPaths(upgraded)
      await this.store.update(state => {
        const latest = requireDissolvable(state)
        this.preserveDeletedWorkbenchResources(state, latest, new Set())
        const unregistered = paths.filter(path => !state.projectWorktrees?.some(item =>
          item.runId === id && !item.purgedAt && within(item.path, path)))
        if (unregistered.length) {
          throw new ComparisonError('bad-state', `有工作树无法转到项目。请先从「清理工作树」核对这些目录。\n${unregistered.join('\n')}`)
        }
        // A recycled directory and the sessions archived with it must remain recoverable as one record.
        const recoveryIsSaved = (record: Pick<RetainedComparisonWorktree, 'sessionId' | 'quarantinePath' | 'cleanupArchivedSessionIds' | 'purgedAt'>) =>
          record.purgedAt || !record.quarantinePath || state.projectWorktrees?.some(item =>
            item.runId === id && item.projectCwd === latest.sourceCwd && item.quarantinePath === record.quarantinePath &&
            item.sessionId === record.sessionId && isDeepStrictEqual(item.cleanupArchivedSessionIds, record.cleanupArchivedSessionIds))
        if (!latest.routes.every(recoveryIsSaved) || !(latest.retainedWorktrees ?? []).every(recoveryIsSaved)) {
          throw new ComparisonError('bad-state', '旧工作树的恢复记录无法转到项目。请先打开「清理工作树」核对。')
        }
        state.runs = state.runs.filter(item => item.id !== id)
      }, this.host.enableSnapshotCleanup, false)
      this.legacyConversationChecks.delete(id)
      return {dissolved: true}
    })))
  }

  async dismiss(id: string): Promise<ComparisonRun> {
    return this.locked(id, () => this.dismissLocked(id))
  }

  private async dismissLocked(id: string): Promise<ComparisonRun> {
    const run = await this.readRunMetadata(id)
    if (run.selection) throw new ComparisonError('bad-state', '请先撤销已采纳的结果，再结束本次对比。')
    if (run.dismissedAt) return this.read(id, undefined, false)
    if (run.sourceAtSeq !== undefined) await this.cancelOthers(id, undefined, false)
    await this.mutate(id, saved => {
      saved.dismissedAt = now()
      if (saved.sourceAtSeq === undefined) {
        saved.phase = 'cancelled'
        for (const route of saved.routes) if (route.phase === 'pending') route.phase = 'cancelled'
      }
    }, false, 'workbench')
    return this.read(id, undefined, false)
  }

  private dismissCleanupAllocation(run: ComparisonRun, route: ComparisonRoute, tree?: RetainedComparisonWorktree) {
    if (tree) {
      const allocation = tree.allocation
      if (run.nativeWorkbench && tree.routeId === route.id && allocation?.linked?.ready && allocation.linked.directoryIdentity &&
          allocation.path === tree.path && within(tree.path, tree.cwd) && !this.overlapsRunDirectory(run, tree.path)) return allocation
      return
    }
    const allocation = route.allocatedWorktree
    if (!run.nativeWorkbench || !allocation?.linked?.ready || !allocation.linked.directoryIdentity ||
        !route.cwd || allocation.path !== route.repoRoot || !within(allocation.path, route.cwd) ||
        isNativeMainline(run, route) || (route.workspace && route.workspace.mode !== 'create') ||
        this.overlapsRunDirectory(run, allocation.path)) return
    return allocation
  }

  private async assertDismissCheckoutUnused(run: ComparisonRun, route: ComparisonRoute,
    alternative?: CleanupAlternativeScope, previewDb?: ComparisonDatabase, tree?: RetainedComparisonWorktree): Promise<void> {
    if (tree) {
      if (alternative || run.selection || (run.taskAdoption && !run.taskAdoption.confirmedAt) || tree.purgedAt ||
          tree.quarantinePath || tree.recyclePending || tree.directDeleteIntent || tree.purgeIntent || tree.cleanupArchivedSessionIds) {
        throw new ComparisonError('in-use', '工作树状态已变化，请重新预览。')
      }
      await this.assertRetainedWorktreeUnused(run.id, tree, true, previewDb)
      await this.assertGitCheckoutIdle(tree.path, previewDb)
      return
    }
    if ((alternative ? route.id === alternative.routeId : Boolean(run.selection)) ||
        (alternative && !('sourceSessionId' in alternative) && run.selection?.routeId !== alternative.routeId) ||
        (run.taskAdoption && !run.taskAdoption.confirmedAt) ||
        route.cleanedAt || route.purgedAt || route.observedWorkspace) {
      throw new ComparisonError('in-use', '窗口正在采纳、交接或已切换目录，会保留工作树。')
    }
    // Check ownership and sessions in both preview and the locked removal. Unsaved
    // Git files are checked by the same removal proof used by the project tools.
    await this.assertDirectRouteUnused(run.id, route, false, undefined, true, previewDb)
    await this.assertGitCheckoutIdle(route.repoRoot!, previewDb)
  }

  private async dismissBranchProof(run: ComparisonRun, route: ComparisonRoute, release: ReleasedGitCheckout, removed = false,
    alternative?: CleanupAlternativeScope, preview?: DismissBranchReview, tree?: RetainedComparisonWorktree) {
    const allocation = this.dismissCleanupAllocation(run, route, tree)
    const branch = release.branch
    const repo = release.repository
    if (!allocation?.linked || !branch || branch !== allocation.createdBranch || branch !== allocation.branch) {
      throw new ComparisonError('bad-state', '此分支没有本工作台的创建记录，会保留。')
    }
    const [db, repository, refs] = await Promise.all([
      preview?.db ?? this.store.readMetadata(), preview?.repository ?? readWorktreeRepositoryEvidence(repo), this.native.readSessionReferences(release.path),
    ])
    if (!matchesReleasedWorktreeRepository(repository, release) ||
        this.hasCheckoutBranchReferences(db, repository, release, removed, {runId: run.id, routeId: route.id, ...(tree && {worktreeId: tree.id})}) ||
        db.runs.some(other => other.mergeTarget?.repositoryIdentity === repository.identity &&
          [...other.merges ?? [], ...other.integrations ?? []].some(receipt => receipt.target.branch === branch)) ||
        refs.some(ref => ref.sessionId !== (tree?.sessionId ?? route.sessionId))) {
      throw new ComparisonError('in-use', '其他工作树、合入记录或会话仍引用此分支，会保留。')
    }
    const proof = await inspectDismissBranch(repo, branch, allocation.linked.commit,
      run.mergeTarget?.branch, removed ? undefined : release.path, preview?.checkCheckouts)
    if (proof.commit !== release.commit) throw new ComparisonError('stale-preview', '分支提交已变化，会保留。')
    const adoption = alternative && 'sourceSessionId' in alternative ? alternative : undefined
    const integration = alternative && 'before' in alternative ? alternative : adoption?.integration
    if (integration && proof.retainedCommit !== (integration.after ?? integration.before)) {
      throw new ComparisonError('stale-preview', '合入目标已变化，会保留分支。')
    }
    // The confirmed merge advances the target, while the discarded branch and its history must match the preview.
    const branchProof = {...proof, retainedCommit: integration?.before ?? proof.retainedCommit, unmergedCommits: undefined}
    const evidence = adoption?.recheck
      ? ['adoption-rechecked-branch', run.id, route.id, release.fingerprint, adoption.routeId, adoption.sourceSessionId,
        adoption.decisionId, proof]
      : adoption ? ['adoption-alternative-branch', run.id, route.id, release.fingerprint, adoption.routeId,
        adoption.sourceSessionId, branchProof] : alternative
      ? ['integration-alternative-branch', run.id, route.id, release.fingerprint, alternative.routeId, branchProof]
      : ['dismiss-branch', run.id, tree?.id ?? route.id, release.fingerprint, proof]
    const fingerprint = createHash('sha256').update(JSON.stringify(evidence)).digest('hex')
    // A later review may see a newer mainline, but must still identify the originally discarded branch.
    // Older receipts without a reflog digest can prove this only by matching the full original preview.
    if (!alternative && removed && release.branchDeletion && (release.branchDeletion.reviewedReflog
      ? release.branchDeletion.reviewedReflog !== proof.reflog : release.branchDeletion.fingerprint !== fingerprint)) {
      throw new ComparisonError('stale-preview', '本地分支或合入目标已变化，会保留分支。')
    }
    return {proof, fingerprint}
  }

  async previewIntegrationAlternatives(id: string, routeId: string, targetHead: string): Promise<{items: ComparisonDismissCleanupItem[]}> {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(targetHead)) {
      throw new ComparisonError('bad-request', '缺少本次合入预览的目标提交。')
    }
    return this.previewDismissCleanup(id, {routeId, before: targetHead})
  }

  async previewAdoptionCleanup(id: string, routeId: string, decisionId?: string, integrationId?: string,
    requestedRouteIds?: unknown): Promise<{items: ComparisonDismissCleanupItem[]}> {
    if (decisionId) {
      if (requestedRouteIds !== undefined && (!Array.isArray(requestedRouteIds) ||
          requestedRouteIds.some(value => typeof value !== 'string' || !value || value === routeId) ||
          new Set(requestedRouteIds).size !== requestedRouteIds.length)) {
        throw new ComparisonError('bad-request', '请核对要重新检查的其他窗口。')
      }
      return this.locked(id, () => this.locked('worktree:allocation', async () => {
        let run = await this.readRunMetadata(id)
        const scope = await this.completedAdoptionCleanupScope(run, routeId, decisionId, integrationId, true)
        if (run.routes.some(route => route.releasedWorktree)) {
          await this.reconcileDismissCleanup(run)
          run = await this.readRunMetadata(id)
        }
        const ids = requestedRouteIds as string[] | undefined
        return this.previewDismissCleanupItems(run, scope, ids)
      }))
    }
    if (integrationId || requestedRouteIds !== undefined) {
      throw new ComparisonError('bad-request', '请提供本次采纳记录以重新检查。')
    }
    const route = this.adoptionCleanupRoute(await this.readRunMetadata(id), routeId)
    return this.previewDismissCleanup(id, {routeId, sourceSessionId: route.sessionId})
  }

  async previewDismissCleanup(id: string, alternative?: CleanupAlternativeScope): Promise<{items: ComparisonDismissCleanupItem[]}> {
    if (!this.supportsWorkbenchCleanup) return {items: []}
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      let run = await this.readRunMetadata(id)
      if (!alternative && run.routes.some(route => route.previousManagedWorktrees?.length)) run = await this.upgradePreviousWorktrees(run)
      if (run.dismissedAt && (run.routes.some(route => route.releasedWorktree) || run.retainedWorktrees?.some(tree => tree.releasedWorktree))) {
        await this.reconcileDismissCleanup(run)
        run = await this.readRunMetadata(id)
      }
      if (!run.nativeWorkbench) return {items: []}
      if (alternative) await this.assertCleanupAlternativeTarget(run, alternative)
      return this.previewDismissCleanupItems(run, alternative)
    }))
  }

  private async recheckedReleasedCheckout(run: ComparisonRun, route: ComparisonRoute, tree?: RetainedComparisonWorktree): Promise<ReleasedGitCheckout> {
    const owner = tree ?? route
    const path = owner.releasedWorktree?.path ?? (tree ? tree.path : route.allocatedWorktree?.path)
    const release = path && (await this.store.readMetadata()).releasedGitCheckouts?.[gitCleanupId(path)]
    if (!release || release.pending || release.dismissal?.runId !== run.id || release.dismissal.routeId !== route.id ||
        release.dismissal.worktreeId !== tree?.id ||
        (owner.releasedWorktree?.fingerprint !== release.fingerprint && !owner.purgedBranchRemoved)) {
      throw new ComparisonError('stale-preview', '工作树删除记录已变化，请核对 Git 状态。')
    }
    const repository = await readWorktreeRepositoryEvidence(run.sourceCwd)
    const registrations = await comparisonStorageGit(release.repository, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true})
    if (!matchesReleasedWorktreeRepository(repository, release) || await pathExists(release.path) ||
        registrations.split('\0').includes('worktree ' + release.path)) {
      throw new ComparisonError('stale-preview', '工作树目录或 Git 登记已变化，此次保留分支。')
    }
    return release
  }

  private async previewReleasedBranchCleanup(run: ComparisonRun, route: ComparisonRoute, scope: AdoptionAlternativeScope | undefined,
    item: ComparisonDismissCleanupItem, tree?: RetainedComparisonWorktree): Promise<ComparisonDismissCleanupItem> {
    const release = await this.recheckedReleasedCheckout(run, route, tree)
    const removed = {...item, branch: release.branch, directoryRemoved: true}
    if ((tree ?? route).purgedBranchRemoved || release.branchDeletion?.status === 'deleted') {
      return {...removed, branchDeleted: true, reason: '工作树目录和原本地分支已删除。'}
    }
    if (release.branch && await this.dismissedBranchAbsent(release)) {
      if (!scope && release.branchDeletion) await this.finishDismissedBranch(release, true)
      return {...removed, branchDeleted: true, reason: '工作树目录已删除，此本地分支已不存在。'}
    }
    const retained = {...removed, branchDeleted: release.branch ? false : undefined,
      reason: release.branch ? '工作树目录已删除，本地分支仍保留。' : '工作树目录已删除。'}
    if (!release.branch || !release.branchDeletion) return retained
    try {
      await this.assertGitCheckoutIdle(release.path)
      const branch = await this.dismissBranchProof(run, route, release, true, scope, undefined, tree)
      return {...retained, canDeleteBranch: true, branchFingerprint: branch.fingerprint,
        fingerprint: recheckedBranchOnlyFingerprint(run.id, tree?.id ?? route.id, release.fingerprint, scope), unmergedCommits: branch.proof.unmergedCommits}
    } catch (error) { return {...retained, branchReason: message(error)} }
  }

  private async previewDismissCleanupItems(run: ComparisonRun, alternative?: CleanupAlternativeScope,
    requestedRouteIds?: string[]): Promise<{items: ComparisonDismissCleanupItem[]}> {
    const recheck = alternative && 'sourceSessionId' in alternative && alternative.recheck ? alternative : undefined
    const routes = run.routes.filter(route => route.id !== alternative?.routeId && (!requestedRouteIds || requestedRouteIds.includes(route.id)))
    const lookup = createGitWorktreeRemovalLookup(run.sourceCwd)
    const checkCheckouts = createDismissBranchCheckoutCheck(lookup.registrations)
    let databaseRead: Promise<ComparisonDatabase> | undefined
    let repositoryRead: Promise<RepositoryEvidence> | undefined
    const inspect = async (route: ComparisonRoute, tree?: RetainedComparisonWorktree): Promise<ComparisonDismissCleanupItem> => {
      const owner = tree ?? route
      const allocation = this.dismissCleanupAllocation(run, route, tree)
      const path = tree?.path ?? route.repoRoot ?? route.cwd ?? ''
      const item = {routeId: route.id, ...(tree && {worktreeId: tree.id}), title: tree ? `${tree.title} · 旧工作树` : route.title,
        generatedTitle: tree ? {suffix: 'old-worktree' as const, base: tree.generatedTitle} : route.generatedTitle, path, branch: tree ? allocation?.branch : route.branch ?? allocation?.branch}
      try {
        const released = owner.releasedWorktree
        if ((recheck && (released || route.purgedBranchRemoved)) ||
            (!alternative && run.dismissedAt && released?.branchDeletion && released.dismissal?.runId === run.id &&
              released.dismissal.routeId === route.id && released.dismissal.worktreeId === tree?.id)) {
          return await this.previewReleasedBranchCleanup(run, route, recheck, {...item, canRemove: false}, tree)
        }
        if (owner.purgedBranchRemoved) throw new Error('工作树目录和原本地分支已删除。')
        if (owner.releasedWorktree?.pending) throw new Error('上次删除的状态待核对，会保留工作树。')
        if (owner.releasedWorktree) throw new Error(owner.releasedWorktree.branch
          ? '工作树目录已删除，原本地分支已保留。' : '工作树目录已删除。')
        if (!allocation) {
          if (isNativeMainline(run, route) || (path && this.overlapsRunDirectory(run, path))) {
            throw new Error('项目目录会保留。')
          }
          if (route.workspace?.mode === 'existing') {
            throw new Error('此工作树由其他工作台或项目管理，会保留。')
          }
          throw new Error(path ? '无法核对此工作树的归属，会保留。' : '此窗口没有独立工作树。')
        }
        const db = await (databaseRead ??= this.store.readMetadata())
        await this.assertDismissCheckoutUnused(run, route, alternative, db, tree)
        const proof = await lookup.inspect(allocation.path)
        // Every proof in this preview comes from the same registered primary checkout.
        const repository = await (repositoryRead ??= readWorktreeRepositoryEvidence(proof.repository))
        const release = await this.checkoutRelease(proof, tree ? [] : [{run, route}], allocation, repository)
        const allowed = {...item, branch: release.branch, canRemove: true,
          fingerprint: scopedCheckoutFingerprint(run.id, tree?.id ?? route.id, release.fingerprint, alternative)}
        try {
          const branch = await this.dismissBranchProof(run, route, release, false, alternative, {db, repository, checkCheckouts}, tree)
          return {...allowed, canDeleteBranch: true, branchFingerprint: branch.fingerprint, unmergedCommits: branch.proof.unmergedCommits}
        } catch (error) { return {...allowed, branchReason: message(error)} }
      } catch (error) { return {...item, canRemove: false, reason: message(error)} }
    }
    const items = await Promise.all(routes.map(route => inspect(route)))
    if (recheck) {
      for (const routeId of requestedRouteIds ?? []) {
        if (!items.some(item => item.routeId === routeId)) items.push({routeId, title: '其他窗口', generatedTitle: true, path: '',
          canRemove: false, reason: '此窗口已移出工作台，请在项目工作树列表核对。'})
      }
      return {items}
    }
    const listedPaths = new Set(items.map(item => item.path))
    for (const tree of run.retainedWorktrees ?? []) {
      if (tree.routeId === alternative?.routeId || (tree.purgedAt && (!tree.releasedWorktree?.branchDeletion || tree.purgedBranchRemoved)) ||
          listedPaths.has(tree.path)) continue
      listedPaths.add(tree.path)
      const route = routes.find(route => route.id === tree.routeId)
      if (route && !alternative) {
        items.push(await inspect(route, tree))
        continue
      }
      items.push({routeId: tree.routeId, worktreeId: tree.id, title: `${tree.title} · 旧工作树`,
        generatedTitle: {suffix: 'old-worktree', base: tree.generatedTitle}, path: tree.path, branch: tree.allocation?.branch, canRemove: false, reason: '切换前的工作树会保留，可在项目菜单中清理。'})
    }
    return {items}
  }

  private async reconcileDismissCleanup(run: ComparisonRun): Promise<void> {
    const records = (await this.store.readMetadata()).releasedGitCheckouts
    for (const owner of [...run.routes, ...run.retainedWorktrees ?? []]) {
      if (!owner.releasedWorktree) continue
      const id = gitCleanupId(owner.releasedWorktree.path)
      const release = records?.[id]
      if (!release || release.dismissal?.runId !== run.id || (release.dismissal.worktreeId ?? release.dismissal.routeId) !== owner.id) continue
      if (!release.pending && release.branchDeletion?.status !== 'pending') continue
      await (async () => {
        if (!await this.reconcileGitCheckoutRelease(id, release)) return
        if (release.branchDeletion?.status === 'pending' && await this.dismissedBranchAbsent(release)) {
          await this.finishDismissedBranch(release, true)
        }
      })().catch(() => undefined)
    }
  }

  private async dismissedBranchAbsent(release: ReleasedGitCheckout): Promise<boolean> {
    if (!release.branch) return false
    const repository = await readWorktreeRepositoryEvidence(release.repository)
    const ref = 'refs/heads/' + release.branch
    return matchesReleasedWorktreeRepository(repository, release) && !(await comparisonStorageGit(release.repository,
      ['for-each-ref', '--format=%(refname)', '--', ref])).split('\n').includes(ref)
  }

  private async finishDismissedBranch(release: ReleasedGitCheckout, deleted: boolean, reviewedReflog?: string): Promise<void> {
    const {dismissal, fingerprint} = release
    const decision = release.branchDeletion
    if (!dismissal || !decision || (decision.status !== 'pending' && !(deleted && decision.status === 'retained'))) return
    await this.store.update(db => {
      const saved = db.releasedGitCheckouts?.[gitCleanupId(release.path)]
      const run = db.runs.find(record => record.id === dismissal.runId)
      const owner = dismissal.worktreeId ? run?.retainedWorktrees?.find(item => item.id === dismissal.worktreeId && item.routeId === dismissal.routeId)
        : run?.routes.find(item => item.id === dismissal.routeId)
      if (!saved || saved.pending || saved.fingerprint !== fingerprint || saved.branchDeletion?.status !== decision.status ||
          saved.branchDeletion.fingerprint !== decision.fingerprint || !isDeepStrictEqual(saved.dismissal, dismissal) ||
          (owner && owner.releasedWorktree?.fingerprint !== fingerprint)) {
        throw new ComparisonError('stale-preview', '工作树删除记录已变化，请核对 Git 状态。')
      }
      saved.branchDeletion.status = deleted ? 'deleted' : 'retained'
      if (!deleted && reviewedReflog) saved.branchDeletion.reviewedReflog = reviewedReflog
      if (owner?.releasedWorktree) owner.releasedWorktree.branchDeletion = {...saved.branchDeletion}
      if (deleted && owner) {
        owner.purgedAt = now()
        if ('dispatches' in owner) owner.cleanedAt = owner.purgedAt
        owner.purgedBranchRemoved = true
        owner.purgedBranchCommit = saved.commit
        delete owner.releasedWorktree
      }
    }, false, false)
  }

  private assertIntegrationAlternativeSource(run: ComparisonRun, routeId: string) {
    this.requireActiveRun(run)
    if (!run.nativeWorkbench || run.selection?.routeId !== routeId || !run.mergeTarget?.branch) {
      throw new ComparisonError('bad-state', '当前采纳的窗口或合入目标已变化，请重新核对。')
    }
    return run.mergeTarget
  }

  private async assertIntegrationAlternativeTarget(run: ComparisonRun, alternative: IntegrationAlternativeScope): Promise<void> {
    const target = this.assertIntegrationAlternativeSource(run, alternative.routeId)
    const head = await comparisonStorageGit(target.cwd, ['rev-parse', '--verify', 'refs/heads/' + target.branch])
    if (head !== (alternative.after ?? alternative.before)) {
      throw new ComparisonError('stale-preview', '合入目标已变化，请重新核对。')
    }
  }

  private adoptionCleanupRoute(run: ComparisonRun, routeId: string) {
    this.requireActiveRun(run)
    const route = run.routes.find(item => item.id === routeId)
    if (!this.supportsWorkbenchCleanup || !run.nativeWorkbench || run.workbenchDeletion || !route?.cwd ||
        route.detachedAt || route.cleanedAt || route.purgedAt || route.releasedWorktree || route.pendingWorkspace ||
        route.implementationPreparation) {
      throw new ComparisonError('bad-state', '要采纳的窗口暂不可用，请重新核对。')
    }
    return route
  }

  private async taskAdoptionCleanupIntegration(run: ComparisonRun, route: ComparisonRoute, integrationId: string, recheck: boolean) {
    const receipt = run.integrations?.find(item => item.id === integrationId)
    const recorded = receipt?.sources[0]
    const target = run.mergeTarget
    const checkout = recorded?.worktree
    if (!target?.branch || !run.selection || !receipt || receipt.continueInTarget || receipt.continuationSource ||
        (receipt.decisionId !== undefined && receipt.decisionId !== selectionKey(run.selection)) ||
        receipt.sources.length !== 1 || recorded?.routeId !== route.id || recorded.included ||
        receipt.target.cwd !== target.cwd || receipt.target.branch !== target.branch || receipt.target.head !== receipt.after ||
        receipt.before === receipt.after || !(Date.parse(receipt.at) >= Date.parse(run.selection.selectedAt)) ||
        (checkout && (checkout.sessionId !== route.sessionId || checkout.attempt !== route.attempt || checkout.cwd !== route.cwd ||
          checkout.path !== (route.repoRoot ?? route.cwd) || checkout.branch !== route.branch))) {
      throw new ComparisonError('stale-preview', '无法核对当前采纳窗口的合入记录。')
    }
    const [current, worktrees] = await Promise.all([
      this.integrationTarget(run),
      registeredWorktrees(target.cwd, {includeRoot: true}),
    ])
    const {sources: [source]} = await this.integrationSources(run, current.checkout.cwd, [route.id], worktrees)
    const targetHead = recheck ? await readMergedCheckoutHead(target.repositoryIdentity, receipt.target) : receipt.after
    if (!targetHead || current.checkout.head !== targetHead || source.commit !== recorded.commit ||
        !await comparisonStorageGit(target.cwd, ['merge-base', '--is-ancestor', source.commit, current.checkout.head]).then(() => true, () => false)) {
      throw new ComparisonError('stale-preview', '采纳窗口或合入目标已变化，会保留工作树。')
    }
    return {before: receipt.before, after: targetHead}
  }

  private async completedAdoptionCleanupScope(run: ComparisonRun, routeId: string, decisionId: string,
    integrationId?: string, recheck = false): Promise<AdoptionAlternativeScope> {
    const route = this.adoptionCleanupRoute(run, routeId)
    const active = continuationCheckpoint(await this.store.readMetadata(), run.taskId)
    const scope: AdoptionAlternativeScope = {routeId, sourceSessionId: route.sessionId, decisionId, ...(recheck && {recheck: true})}
    if (active?.runId !== run.id || active.routeId !== routeId || active.sessionId !== route.sessionId || active.decisionId !== decisionId) {
      throw new ComparisonError('stale-preview', '采纳记录已变化，请重新核对。')
    }
    if (integrationId && run.entry !== 'standalone') {
      scope.integration = await this.taskAdoptionCleanupIntegration(run, route, integrationId, recheck)
      return scope
    }
    const belongsToDecision = (receipt: ComparisonIntegrationRecord) => receipt.continueInTarget &&
      receipt.decisionId === decisionId && receipt.continuationSource?.routeId === routeId
    if (run.integrationIntents?.some(belongsToDecision)) throw new ComparisonError('busy', '请先完成本次主线接续。')
    const receipt = [...run.integrations ?? []].reverse().find(belongsToDecision)
    if (integrationId && receipt?.id !== integrationId) throw new ComparisonError('stale-preview', '无法核对当前采纳窗口的合入记录。')
    if (receipt) {
      const target = run.mergeTarget
      if (!target || !receipt.continuation?.completedAt || receipt.continuation.sessionId !== route.sessionId ||
          !receipt.continuationSource || receipt.sources.length !== 1 || receipt.sources[0].routeId !== routeId ||
          receipt.target.head !== receipt.after || target.cwd !== route.cwd || target.branch !== route.branch ||
          receipt.target.cwd !== target.cwd || receipt.target.branch !== target.branch) {
        throw new ComparisonError('bad-state', '请先将所采纳的对话接续到主线，再清理其他窗口。')
      }
      scope.sourceSessionId = receipt.continuationSource.sessionId
      const head = recheck ? await readMergedCheckoutHead(target.repositoryIdentity,
        {...receipt.target, head: receipt.continuation.targetHead ?? receipt.after}) : receipt.after
      if (!head) throw new ComparisonError('stale-preview', '主线工作树已变更，或已不包含原合入提交。请先核对主线。')
      scope.integration = {continuedSessionId: route.sessionId, before: receipt.before, after: head}
    }
    await this.assertCleanupAlternativeTarget(run, scope)
    return scope
  }

  private async assertCleanupAlternativeTarget(run: ComparisonRun, alternative: CleanupAlternativeScope): Promise<void> {
    if (!('sourceSessionId' in alternative)) return this.assertIntegrationAlternativeTarget(run, alternative)
    const route = this.adoptionCleanupRoute(run, alternative.routeId)
    if (route.sessionId !== (alternative.integration?.continuedSessionId ?? alternative.sourceSessionId) ||
        (alternative.decisionId && (run.selection?.routeId !== route.id || run.selection.sessionId !== route.sessionId ||
          selectionKey(run.selection) !== alternative.decisionId))) {
      throw new ComparisonError('stale-preview', '采纳窗口或会话已变化，请重新核对。')
    }
    if (alternative.integration) await this.assertIntegrationAlternativeTarget(run, {...alternative.integration, routeId: route.id})
  }

  async cleanupAdoptionAlternatives(id: string, routeId: string, decisionId: string, value: unknown,
    integrationId?: string, recheck = false, operationId?: string): Promise<{results: ComparisonDismissCleanupResult[]}> {
    return this.cleanupDismissedWorktrees(id, value, {routeId, decisionId, integrationId, recheck}, operationId)
  }

  async cleanupIntegrationAlternatives(id: string, integrationId: string, value: unknown, operationId?: string): Promise<{results: ComparisonDismissCleanupResult[]}> {
    return this.cleanupDismissedWorktrees(id, value, integrationId, operationId)
  }

  windowCleanupProgress(id: string, operationId: string): ComparisonWindowCleanupProgress | null {
    const state = this.windowCleanups.get(JSON.stringify([id, operationId]))?.progress
    return state ? {...state, results: state.results.slice()} : null
  }

  async cleanupDismissedWorktrees(id: string, value: unknown,
    authorization?: string | {routeId: string; decisionId: string; integrationId?: string; recheck?: boolean},
    operationId?: string, endComparison = false): Promise<{results: ComparisonDismissCleanupResult[]; dismissedAt?: string}> {
    const canRecheckBranch = authorization === undefined || (typeof authorization === 'object' && authorization.recheck)
    if (!this.supportsWorkbenchCleanup || !Array.isArray(value) || !value.length ||
        value.some(item => !item || typeof item.routeId !== 'string' ||
          (item.worktreeId !== undefined && (authorization !== undefined || typeof item.worktreeId !== 'string' || !item.worktreeId)) ||
          typeof item.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(item.fingerprint) ||
          (item.branchOnly !== undefined && (item.branchOnly !== true || !item.branchFingerprint || !canRecheckBranch)) ||
          (item.branchFingerprint !== undefined &&
            (typeof item.branchFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(item.branchFingerprint)))) ||
        new Set(value.map(item => JSON.stringify([item.routeId, item.worktreeId]))).size !== value.length) {
      throw new ComparisonError('bad-request', '请选择并核对此次要删除的工作树。')
    }
    const requested: DismissCleanupSelection[] = value
    if (operationId !== undefined && !/^[a-zA-Z0-9_-]{1,128}$/.test(operationId)) {
      throw new ComparisonError('bad-request', 'invalid "operationId"')
    }
    const key = JSON.stringify([id, operationId])
    const request = JSON.stringify([authorization, endComparison, requested.map(item =>
      [item.routeId, item.worktreeId, item.fingerprint, item.branchFingerprint, item.branchOnly])])
    const previous = operationId && this.windowCleanups.get(key)
    if (previous) {
      if (previous.request !== request) throw new ComparisonError('bad-request', 'invalid "operationId"')
      return previous.result
    }
    const progress: ComparisonWindowCleanupProgress = {total: requested.length, results: [], complete: false}
    const result = this.locked('session:removal', () => this.locked(id, () => this.locked('worktree:allocation', async () => {
      const run = endComparison && !authorization ? await this.dismissLocked(id) : await this.readRunMetadata(id)
      let alternative: CleanupAlternativeScope | undefined
      if (typeof authorization === 'object') {
        if (requested.some(item => item.routeId === authorization.routeId)) {
          throw new ComparisonError('bad-request', '采纳窗口的工作树和分支会保留。')
        }
        alternative = await this.completedAdoptionCleanupScope(run, authorization.routeId, authorization.decisionId,
          authorization.integrationId, authorization.recheck)
      } else if (authorization) {
        const receipt = run.integrations?.find(record => record.id === authorization)
        if (!receipt || receipt.sources.length !== 1 || receipt.after !== receipt.target.head) {
          throw new ComparisonError('bad-state', '无法核对已合入主线的窗口。')
        }
        const source = receipt.sources[0]
        const {routeId} = source
        if (source.included && (!receipt.continueInTarget || receipt.before !== receipt.after ||
            receipt.continuationSource?.routeId !== routeId || receipt.continuationSource.head !== source.commit)) {
          throw new ComparisonError('bad-state', '无法核对已合入主线的窗口。')
        }
        const target = this.assertIntegrationAlternativeSource(run, routeId)
        if (receipt.continueInTarget && (!receipt.continuation?.completedAt || !run.selection ||
            receipt.continuation.sessionId !== run.selection.sessionId || receipt.decisionId !== selectionKey(run.selection))) {
          throw new ComparisonError('bad-state', '请先将所采纳的对话接续到主线，再清理其他窗口。')
        }
        if (target.cwd !== receipt.target.cwd || target.branch !== receipt.target.branch || requested.some(item => item.routeId === routeId) ||
            !await integrationBranchContains(receipt.target, target.repositoryIdentity).catch(() => false)) {
          throw new ComparisonError('stale-preview', '采纳的窗口或主线合入记录已变化，会保留工作树。')
        }
        alternative = {routeId, before: receipt.before, after: receipt.after}
      } else if (!run.dismissedAt || run.selection) {
        throw new ComparisonError('bad-state', '请先结束本次对比，再删除所选工作树。')
      }
      if (endComparison) progress.dismissedAt = run.dismissedAt
      const adoption = alternative && 'sourceSessionId' in alternative ? alternative : undefined
      for (const selection of requested) {
        progress.currentRouteId = selection.routeId
        progress.currentWorktreeId = selection.worktreeId
        progress.results.push(selection.branchOnly
          ? await this.cleanupReleasedBranch(run, selection, adoption)
          : await this.cleanupDismissedCheckout(id, selection, alternative))
      }
      delete progress.currentRouteId
      delete progress.currentWorktreeId
      progress.complete = true
      return {results: progress.results, ...(progress.dismissedAt && {dismissedAt: progress.dismissedAt})}
    })))
    if (!operationId) return result
    this.windowCleanups.set(key, {request, progress, result})
    try {
      const receipt = await result
      // A lost HTTP response can be recovered by its caller without executing the deletion again.
      setTimeout(() => this.windowCleanups.delete(key), 120_000).unref()
      return receipt
    } catch (error) {
      this.windowCleanups.delete(key)
      throw error
    }
  }

  private async cleanupReleasedBranch(run: ComparisonRun, selection: DismissCleanupSelection,
    scope?: AdoptionAlternativeScope): Promise<ComparisonDismissCleanupResult> {
    const {routeId, worktreeId, fingerprint, branchFingerprint} = selection
    const route = run.routes.find(candidate => candidate.id === routeId)
    const tree = run.retainedWorktrees?.find(item => item.id === worktreeId && item.routeId === routeId)
    const result: ComparisonDismissCleanupResult = {routeId, ...(worktreeId && {worktreeId}),
      path: worktreeId ? tree?.path ?? '' : route?.repoRoot ?? route?.cwd ?? '',
      branch: worktreeId ? tree?.allocation?.branch : route?.branch, directoryRemoved: false, branchDeleted: false}
    try {
      if (!route || (worktreeId && !tree) || !branchFingerprint) throw new ComparisonError('bad-state', '请重新核对要删除的分支。')
      const release = await this.recheckedReleasedCheckout(run, route, tree)
      result.directoryRemoved = true
      result.branch = release.branch
      if (!release.branchDeletion || recheckedBranchOnlyFingerprint(run.id, worktreeId ?? routeId, release.fingerprint, scope) !== fingerprint) {
        throw new ComparisonError('stale-preview', '清理状态或合入目标已变化，请重新核对。')
      }
      if (release.branchDeletion?.status === 'deleted') {
        if (release.branchDeletion.fingerprint !== branchFingerprint) {
          throw new ComparisonError('stale-preview', '本地分支此前已处理，请重新核对。')
        }
        return {...result, branchDeleted: true}
      }
      await this.assertGitCheckoutIdle(release.path)
      if ((await this.dismissBranchProof(run, route, release, true, scope, undefined, tree)).fingerprint !== branchFingerprint) {
        throw new ComparisonError('stale-preview', '本地分支或合入目标已变化，请重新核对。')
      }
      const pending = {...release.branchDeletion, fingerprint: branchFingerprint, status: 'pending' as const}
      await this.store.update(db => {
        const saved = db.releasedGitCheckouts?.[gitCleanupId(release.path)]
        if (!saved || !isDeepStrictEqual(saved, release)) throw new ComparisonError('stale-preview', '工作树删除记录已变化，请重新核对。')
        saved.branchDeletion = pending
      }, false, false)
      return await this.completeDismissedBranch(result, {...release, branchDeletion: pending}, run.id, branchFingerprint, scope)
    } catch (error) { return {...result, reason: message(error)} }
  }

  private async completeDismissedBranch(result: ComparisonDismissCleanupResult, release: ReleasedGitCheckout, id: string,
    branchFingerprint: string, alternative?: CleanupAlternativeScope, reviewedReflog?: string): Promise<ComparisonDismissCleanupResult> {
    let reason: string | undefined
    try {
      const current = await this.readRunMetadata(id)
      const candidate = current.routes.find(item => item.id === result.routeId)
      const tree = current.retainedWorktrees?.find(item => item.id === result.worktreeId && item.routeId === result.routeId)
      if (!candidate || (result.worktreeId && !tree)) throw new ComparisonError('stale-preview', '窗口的工作树归属已变化，请重新核对。')
      if (alternative) await this.assertCleanupAlternativeTarget(current, alternative)
      await this.assertGitCheckoutIdle(release.path)
      if (await pathExists(release.path)) throw new ComparisonError('stale-preview', '工作树目录已重新出现，会保留分支。')
      const proof = await this.dismissBranchProof(current, candidate, release, true, alternative, undefined, tree)
      if (proof.fingerprint !== branchFingerprint) throw new ComparisonError('stale-preview', '本地分支或合入目标已变化，会保留分支。')
      await deleteDismissBranch(release.repository, proof.proof)
    } catch (error) { reason = message(error) }
    const deleted = await this.dismissedBranchAbsent(release)
    await this.finishDismissedBranch(release, deleted, reviewedReflog)
    return {...result, branchDeleted: deleted, ...(!deleted && {reason: reason ?? 'Git 未确认已移除本地分支。'})}
  }

  private async cleanupDismissedCheckout(id: string, {routeId, worktreeId, fingerprint, branchFingerprint}: DismissCleanupSelection,
    alternative?: CleanupAlternativeScope):
    Promise<ComparisonDismissCleanupResult> {
    const run = await this.readRunMetadata(id)
    const route = run.routes.find(candidate => candidate.id === routeId)
    const tree = run.retainedWorktrees?.find(item => item.id === worktreeId && item.routeId === routeId)
    const key = {routeId, ...(worktreeId && {worktreeId})}
    const allocation = route && (!worktreeId || tree) && this.dismissCleanupAllocation(run, route, tree)
    if (!route || !allocation) return {...key, path: '', directoryRemoved: false, reason: '无法核对此窗口的工作树归属。'}
    const path = allocation.path
    const checkoutId = gitCleanupId(path)
    const dismissal = {runId: id, ...key}
    let directoryRemoved = false
    let reviewedReflog: string | undefined
    let branch = tree ? allocation.branch : route.branch ?? allocation.branch
    try {
      await this.deleteGitProjectCheckout(run.sourceCwd, checkoutId, fingerprint, undefined, async proof => {
        const current = await this.readRunMetadata(id)
        const candidate = current.routes.find(item => item.id === routeId)
        const currentTree = current.retainedWorktrees?.find(item => item.id === worktreeId && item.routeId === routeId)
        if ((worktreeId && !currentTree) || (!alternative && !current.dismissedAt) || !candidate || this.dismissCleanupAllocation(current, candidate, currentTree)?.path !== proof.path) {
          throw new ComparisonError('stale-preview', '窗口的工作树归属已变化，请重新核对。')
        }
        await this.assertDismissCheckoutUnused(current, candidate, alternative, undefined, currentTree)
        if (currentTree) this.assertCheckoutAllocation(proof, await readWorktreeRepositoryEvidence(proof.repository), currentTree.allocation)
        if (alternative) await this.assertCleanupAlternativeTarget(current, alternative)
        if (branchFingerprint) {
          const release = (await this.store.readMetadata()).releasedGitCheckouts?.[checkoutId]
          const reviewed = release && await this.dismissBranchProof(current, candidate, release, false, alternative, undefined, currentTree)
          if (!reviewed || reviewed.fingerprint !== branchFingerprint) {
            throw new ComparisonError('stale-preview', '本地分支已变化，请重新核对。')
          }
          if (!alternative) reviewedReflog = reviewed.proof.reflog
        }
      }, {dismissal, branchFingerprint, alternative})
      const release = (await this.store.readMetadata()).releasedGitCheckouts?.[checkoutId]
      if (!release || scopedCheckoutFingerprint(id, worktreeId ?? routeId, release.fingerprint, alternative) !== fingerprint ||
          !isDeepStrictEqual(release.dismissal, dismissal)) {
        throw new ComparisonError('stale-preview', '无法核对本次工作树删除记录。')
      }
      if (await pathExists(path)) throw new ComparisonError('stale-preview', '工作树目录已重新出现，请重新核对。')
      directoryRemoved = true
      branch = release.branch ?? branch
      const deletion = release.branchDeletion
      if (!branchFingerprint) return {...key, path, branch, directoryRemoved, ...(deletion?.status === 'deleted' && {branchDeleted: true})}
      if (deletion?.fingerprint !== branchFingerprint) {
        throw new ComparisonError('stale-preview', '此次删除没有确认本地分支。')
      }
      if (deletion.status === 'deleted') return {...key, path, branch, directoryRemoved, branchDeleted: true}
      if (deletion.status !== 'pending') throw new ComparisonError('stale-preview', '上次核对后已保留此分支。')
      return await this.completeDismissedBranch({...key, path, branch, directoryRemoved}, release, id, branchFingerprint, alternative, reviewedReflog)
    } catch (error) {
      return {...key, path, branch, directoryRemoved, ...(branchFingerprint && {branchDeleted: false}), reason: message(error)}
    }
  }

  private cleanupTarget(run: ComparisonRun, route: ComparisonRoute) {
    if (isNativeMainline(run, route)) throw new ComparisonError('bad-state', '主线目录由用户保留。')
    if (route.repoRoot && this.overlapsRunDirectory(run, route.repoRoot)) {
      throw new ComparisonError('bad-state', '来源、主线和合入目标的目录会保留。')
    }
    if (route.workspace && !route.allocatedWorktree?.linked?.ready) throw new ComparisonError('bad-state', '此窗口使用用户指定的目录，由用户保留。')
    const snapshotId = storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId
    if ((!snapshotId && !route.allocatedWorktree?.linked) || !route.cwd || !route.repoRoot) {
      throw new ComparisonError('bad-state', '此窗口没有可验证的独立代码副本。')
    }
    const legacy = {snapshotId: snapshotId ?? run.id, routeKey: `${route.id}-${route.attempt}`, sourceRoot: run.sourceCwd}
    const allocation = route.allocatedWorktree
    if (allocation?.linked && allocation.path !== route.repoRoot) throw new ComparisonError('bad-state', '工作树与窗口记录不一致。')
    return this.cleanupOperations(legacy, route.cwd, allocation)
  }

  private cleanupOperations(legacy: ManagedRouteTarget, cwd: string, allocation?: ComparisonWorktreeAllocation) {
    if (allocation?.linked) {
      const target = {...legacy, allocation, cwd}
      return {
        inspect: (quarantinePath?: string) => quarantinePath ? inspectLinkedRoute(target, quarantinePath) : inspectLinkedRoute(target),
        findQuarantine: () => findQuarantinedLinkedRoute(target),
        recycle: (guard: Parameters<typeof cleanupLinkedRoute>[1]) => cleanupLinkedRoute(target, guard),
        restore: (path: string, guard: Parameters<typeof restoreLinkedRoute>[2]) => restoreLinkedRoute(target, path, guard),
        purge: (path: string, guard: Parameters<typeof purgeLinkedRoute>[2]) => purgeLinkedRoute(target, path, guard),
      }
    }
    return {
      inspect: (quarantinePath?: string) => quarantinePath ? inspectQuarantinedRoute({...legacy, quarantinePath}) : inspectManagedRoute(legacy),
      findQuarantine: () => findQuarantinedRoute(legacy),
      recycle: (guard: Parameters<typeof cleanupLinkedRoute>[1]) => cleanupManagedRoute({...legacy, ...guard}),
      restore: (quarantinePath: string, guard: Parameters<typeof restoreLinkedRoute>[2]) => restoreManagedRoute({...legacy, quarantinePath, ...guard}),
      purge: (quarantinePath: string, guard: Parameters<typeof purgeLinkedRoute>[2]) => purgeManagedRoute({...legacy, quarantinePath, ...guard}),
    }
  }

  private async assertCleanupSafe(runId: string, routeId: string, archived = false, restoring = false,
    adoptingRouteId?: string, detached?: 'preview' | 'apply' | 'project', merged = false): Promise<Array<{sessionId: string; archived: boolean}>> {
    const run = await this.readRunMetadata(runId)
    const route = run.routes.find(item => item.id === routeId)!
    if (route.pendingWorkspace || route.workspaceTransition || route.implementationPreparation) {
      throw new ComparisonError('busy', '窗口正在准备工作目录，请先完成或取消切换。')
    }
    const state = await this.native.observe(route.sessionId)
    if (this.broadcastAdmissionPending(route.sessionId) || sourceBusy(state) || state.childrenKnown !== true) {
      throw new ComparisonError('busy', '窗口或子任务仍在运行、排队，或状态无法确认。')
    }
    if (state.cwd !== route.cwd) throw new ComparisonError('in-use', '窗口已切换目录，请重新核对。')
    // An integration receipt protects the committed worktree version independently of saved chat results.
    if (run.nativeWorkbench && !route.cleanedAt && !detached && !merged) {
      const saved = await readSnapshotReference(route.result?.snapshot ?? routeBaseline(run, route))
      const current = await inspectSnapshotSource(route.cwd!, {includeUntracked: 'all'})
      const headMatches = saved && (current.head === saved.baseCommit || (route.allocatedWorktree?.linked?.ready &&
        await comparisonStorageGit(route.cwd!, ['merge-base', '--is-ancestor', saved.baseCommit, current.head]).then(() => true, () => false)))
      const cleanNewWorktree = !saved && route.workspace?.mode === 'create' && route.allocatedWorktree?.linked?.ready && !current.dirty
      if (!cleanNewWorktree && (!headMatches || current.contentFingerprint !== saved?.contentFingerprint)) {
        throw new ComparisonError('in-use', '工作树还有未保存到结果的改动，请保留目录。')
      }
    }
    const {sessionIds} = await this.native.readCandidateArchiveTree({sessionId: route.sessionId, cwd: route.cwd!, runId}, {allowMissing: archived})
    const refs = await this.native.readSessionReferences(route.repoRoot!)
    if (!restoring && refs.some(value => !sessionIds.includes(value.sessionId))) throw new ComparisonError('in-use', '其他会话仍引用此目录，请先处理引用。')
    if (archived && !restoring && sessionIds.some(id => refs.find(value => value.sessionId === id)?.archived !== true)) {
      throw new ComparisonError('in-use', '窗口已重新打开，请重新预览清理。')
    }
    const sessions = sessionIds.map(id => ({sessionId: id, archived: refs.find(value => value.sessionId === id)?.archived === true}))
    if (restoring) {
      if (route.cleanupArchivedSessionIds?.some(id => !sessionIds.includes(id))) {
        throw new ComparisonError('in-use', '回收时归档的会话归属已变化，请先核对。')
      }
      return sessions
    }
    // Re-read after native checks so another comparison cannot silently adopt this directory during preview.
    const db = await this.store.readMetadata()
    const latest = db.runs.find(item => item.id === runId)!
    if (detached) {
      if (!latest.nativeWorkbench || (detached !== 'preview' && !latest.routes.find(candidate => candidate.id === routeId)?.detachedAt)) {
        throw new ComparisonError('bad-state', '请先将窗口移出组合。')
      }
      if (detached === 'project') this.assertDirectCleanupArchive(latest, true)
      else if (!route.cleanupArchivedSessionIds && !route.cleanedAt && (latest.archivedAt || latest.workbenchArchiveRollback || latest.workbenchDeletion)) {
        throw new ComparisonError('busy', '工作台已归档或正在处理，请先恢复组合后再回收。')
      }
      if (db.runs.some(other => other.id !== runId && sessionIds.some(id => runReferencesSession(other, id)))) {
        throw new ComparisonError('in-use', '其他工作台仍引用这些会话，会保留工作树。')
      }
    } else if (!latest.selection && !latest.dismissedAt && !adoptingRouteId && !merged) {
      throw new ComparisonError('bad-state', '请先采纳一个结果或结束本次对比，再清理工作树。')
    }
    if (latest.selection?.routeId === routeId || latest.appliedResult?.routeId === routeId || latest.applicationIntent?.routeId === routeId ||
        Object.values(db.continuations).some(value => sessionIds.includes(value.sessionId))) {
      throw new ComparisonError('in-use', '这是已采纳或正在继续的窗口。')
    }
    if (db.runs.some(value => sessionIds.includes(value.sourceSessionId) ||
        (value.id !== runId && route.repoRoot && (value.sourceCwd === route.repoRoot || value.sourceCwd.startsWith(route.repoRoot + sep))))) {
      throw new ComparisonError('in-use', '此窗口正被其他对比记录作为上下文来源。')
    }
    if (route.repoRoot && db.runs.some(value => value.routes.some(candidate =>
      candidate.implementationPreparationHistory?.some(preparation => preparation.allocated?.path === route.repoRoot)))) {
      throw new ComparisonError('in-use', '此目录保留了此前的实施准备，请先核对保留目录。')
    }
    return sessions
  }

  async previewSelectionCleanup(id: string, routeId: string): Promise<ComparisonCleanupPreview> {
    return this.locked(id, () => this.read(id).then(run => this.buildSelectionCleanup(run, routeId)))
  }

  private selectionCleanupTarget(run: ComparisonRun, route: ComparisonRoute) {
    const allocation = route.allocatedWorktree
    if (isNativeMainline(run, route) || (route.repoRoot &&
        (within(route.repoRoot, run.sourceCwd) || within(run.sourceCwd, route.repoRoot)))) {
      throw new ComparisonError('bad-state', '原项目目录会保留。')
    }
    if (route.workspace || !route.cwd || !route.repoRoot || !run.snapshotId || !allocation?.linked?.ready ||
        allocation.path !== route.repoRoot) {
      throw new ComparisonError('bad-state', '仅永久删除本工作台自动创建的独立工作树。')
    }
    return {allocation, snapshotId: run.snapshotId, routeKey: `${route.id}-${route.attempt}`, cwd: route.cwd, discardSavedChanges: true as const}
  }

  private async buildSelectionCleanup(run: ComparisonRun, routeId: string, deleteConversations = false): Promise<ComparisonCleanupPreview> {
    this.requireActiveRun(run)
    const chosen = run.routes.find(route => route.id === routeId)
    if (!run.nativeWorkbench || !chosen?.cwd || chosen.cleanedAt || chosen.detachedAt) throw new ComparisonError('bad-state', '要采纳的窗口暂不可用。')
    const review: GitCleanupReview = new Map()
    const items = await Promise.all(run.routes.filter(route => route.id !== routeId && !route.purgedAt && !route.detachedAt).map(async route => {
      const item: ComparisonCleanupPreview['items'][number] = {routeId: route.id, sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? '', bytes: 0, files: 0, dirty: false, canRemove: false}
      try {
        if (route.cleanedAt) throw new Error('目录已在回收区，可在「清理工作树」中恢复或永久删除。')
        if (route.directDeleteIntent) throw new Error('上次删除的状态待核对，请先刷新工作台。')
        const target = this.selectionCleanupTarget(run, route)
        if (chosen.repoRoot === route.repoRoot || (chosen.cwd && within(route.repoRoot!, chosen.cwd))) throw new Error('选中窗口仍使用此目录。')
        if (this.host.directWorktreeCleanupOnly && !deleteConversations) {
          await this.previewRecordedGitCheckout(run.sourceCwd, target.allocation.path, item, undefined, review)
          return item
        }
        const preview = await inspectLinkedRoute(target)
        Object.assign(item, {bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint})
        if (preview.purgeBlockedReason) throw new Error(preview.purgeBlockedReason)
        await assertManagedRouteUnused(preview.wrapperPath)
        item.sessions = await this.assertCleanupSafe(run.id, route.id, false, false, routeId)
        item.canRemove = true
      } catch (error) { item.reason = message(error) }
      return item
    }))
    return {items, fingerprint: createHash('sha256').update(JSON.stringify([run.id, routeId, chosen.sessionId, chosen.cwd, items])).digest('hex')}
  }

  private async deleteUnselectedWorktrees(id: string, selectedId: string, plan: ComparisonCleanupPreview, deleteConversations = false) {
    const removed: string[] = []
    const kept: Array<{routeId: string; reason: string}> = []
    for (const item of plan.items) {
      if (!item.canRemove || !item.fingerprint) {
        kept.push({routeId: item.routeId, reason: item.reason ?? '暂时无法安全删除。'})
        continue
      }
      try {
        const run = await this.read(id)
        const route = run.routes.find(candidate => candidate.id === item.routeId)!
        if (run.selection?.routeId !== selectedId || route.sessionId !== item.sessionId) throw new Error('采纳窗口或待删窗口已变化。')
        const target = this.selectionCleanupTarget(run, route)
        if (this.host.directWorktreeCleanupOnly && !deleteConversations) {
          await this.locked('worktree:allocation', () => this.deleteGitProjectCheckout(run.sourceCwd,
            gitCleanupId(target.allocation.path), item.fingerprint!))
          removed.push(route.id)
          continue
        }
        const sessions = await this.assertCleanupSafe(id, route.id)
        if (!isDeepStrictEqual(sessions, item.sessions)) throw new Error('子会话或归档状态已变化。')
        const archive = {sessionId: route.sessionId, cwd: route.cwd!, runId: id}
        const archivedSessionIds = sessions.filter(session => !session.archived).map(session => session.sessionId)
        let deleted = false
        try {
          await this.mutate(id, saved => {
            const candidate = saved.routes.find(value => value.id === route.id)!
            candidate.cleanupArchivedSessionIds = archivedSessionIds
            candidate.directDeleteIntent = {path: target.allocation.path}
          })
          await this.native.archiveCandidate(archive)
          await removeLinkedRoute(target, {expectedFingerprint: item.fingerprint, beforeWrite: async () => {
            const final = await this.assertCleanupSafe(id, route.id, true)
            if (!isDeepStrictEqual(final.map(session => session.sessionId), sessions.map(session => session.sessionId))) {
              throw new Error('子会话已变化。')
            }
          }})
          deleted = true
          await this.finishDirectDelete(id, route.id)
          removed.push(route.id)
        } catch (error) {
          if (!deleted) await this.reconcileDirectDelete(id, route.id)
          if ((await this.read(id)).routes.find(candidate => candidate.id === route.id)?.purgedAt) removed.push(route.id)
          else throw error
        }
      } catch (error) { kept.push({routeId: item.routeId, reason: message(error)}) }
    }
    return {removed, kept}
  }

  private async finishDirectDelete(id: string, routeId: string): Promise<void> {
    await this.mutate(id, saved => {
      const route = saved.routes.find(candidate => candidate.id === routeId)!
      const intent = route.directDeleteIntent
      if (!intent) return
      route.cleanedAt = route.purgedAt = now()
      if (intent.fingerprint) {
        route.directDeleteFingerprint = intent.fingerprint
        route.purgedBranchCommit = intent.branchCommit
      }
      route.directDeleteIntent = undefined
    }, false, 'workbench')
  }

  private async reconcileDirectDelete(id: string, routeId: string): Promise<void> {
    const run = await this.readRunMetadata(id)
    const route = run.routes.find(candidate => candidate.id === routeId)
    const intent = route?.directDeleteIntent
    if (!route || !intent || route.repoRoot !== intent.path) return
    const existing = await lstat(intent.path).then(() => true, error => {
      if (error.code === 'ENOENT') return false
      throw error
    })
    if (!existing) {
      const linked = route.allocatedWorktree?.linked
      if (!linked || await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) return
      const registered = await comparisonStorageGit(linked.repoRoot, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true})
      if (!registered.split('\0').includes('worktree ' + intent.path)) await this.finishDirectDelete(id, routeId)
      return
    }
    const target = intent.fingerprint ? this.liveDirectCleanupTarget(run, route) : this.selectionCleanupTarget(run, route)
    await assertReservedNamedWorktree(target.allocation)
    if (route.cleanupArchivedSessionIds?.length) {
      await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: route.cleanupArchivedSessionIds})
    }
    await this.mutate(id, saved => {
      const candidate = saved.routes.find(value => value.id === route.id)!
      candidate.directDeleteIntent = undefined
      candidate.cleanupArchivedSessionIds = undefined
    }, false, 'workbench')
  }

  async previewCleanup(id: string, worktreeId?: string): Promise<ComparisonCleanupPreview> {
    return this.locked(id, () => this.buildCleanupPreview(id, worktreeId))
  }

  private detachedCleanupIds(value: unknown): Set<string> {
    if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== 'string' || !id) ||
        new Set(value).size !== value.length) {
      throw new ComparisonError('bad-request', '请选择要核对工作树的窗口。')
    }
    return new Set(value)
  }

  async previewDetachedCleanup(id: string, selected: unknown): Promise<ComparisonCleanupPreview> {
    const routeIds = this.detachedCleanupIds(selected)
    return this.locked(id, () => this.buildCleanupPreview(id, undefined, {routeIds}))
  }

  async previewDirectCleanup(id: string, selected?: unknown, project = false, review?: GitCleanupReview): Promise<ComparisonCleanupPreview> {
    const routeIds = selected === undefined ? undefined : this.detachedCleanupIds(selected)
    return this.locked(id, () => this.locked('worktree:allocation', () =>
      this.buildCleanupPreview(id, undefined, routeIds && {routeIds}, {proofs: new Map(), project, review})))
  }

  private async projectCleanupEntries(cwd: string, selected?: ReadonlySet<string>, direct = false) {
    const directory = await this.checkedDirectory(cwd)
    const root = await gitWorktreeRoot(directory).catch(() => undefined)
    const containsProject = projectCleanupScope(directory, root)
    const db = await this.store.readMetadata()
    const review: GitCleanupReview = new Map()
    const entries: Array<{item: ProjectCleanupItem; owned?: ProjectComparisonWorktree; aggregate?: string}> = []
    const includes = (id: string) => !selected || selected.has(id)
    for (const old of db.projectWorktrees ?? []) {
      if (!includes(old.id) || !containsProject(old.projectCwd, old.allocation?.linked?.repoRoot)) continue
      const item = await this.locked('worktree:allocation', async () => {
        const current = (await this.store.readMetadata()).projectWorktrees?.find(record => record.id === old.id)
        return current && this.inspectProjectWorktree(current, direct, undefined, undefined, review)
      })
      if (item) entries.push({item: {...item, fingerprint: direct ? item.fingerprint : this.projectItemFingerprint(item)}, owned: old})
    }
    for (const run of db.runs) {
      if (!inProjectCleanup(run, containsProject)) continue
      const routeId = (route: ComparisonRoute) => windowCleanupId(run.id, route.id)
      const routes = run.routes.filter(route => route.cwd && !route.purgedAt && includes(routeId(route)) &&
        (route.detachedAt || run.keepClosedDraft && route.allocatedWorktree?.linked?.ready && route.allocatedWorktree.path === route.repoRoot))
      if (routes.length) {
        const ids = routes.map(route => route.id)
        const {items} = direct ? await this.previewDirectCleanup(run.id, ids, true, review) : await this.previewDetachedCleanup(run.id, ids)
        for (const item of items) {
          if (item.purgedAt) continue
          const route = routes.find(route => route.id === item.routeId)!
          entries.push({item: {...item, id: routeId(route), runId: run.id, title: route.title, generatedTitle: route.generatedTitle,
            state: item.quarantinePath ? 'recycled' : route.detachedAt ? 'detached' : 'retained',
            ...(!route.detachedAt && !item.quarantinePath ? {canRemove: false, reason: direct
              ? '工作树仍在组合中，会保留。' : '工作树仍在组合中。请打开组合，先移出窗口。'} : {})}})
        }
      }
      for (const old of run.retainedWorktrees ?? []) {
        const id = retainedCleanupId(run.id, old.id)
        if (old.purgedAt || !includes(id)) continue
        if (direct) {
          const item = await this.locked(run.id, () => this.locked('worktree:allocation', async () => {
            const current = await this.readRunMetadata(run.id)
            const worktree = current.retainedWorktrees?.find(candidate => candidate.id === old.id)
            return worktree && this.inspectProjectWorktree({...worktree, runId: run.id, projectCwd: run.sourceCwd,
              retainedBranch: current.mergeTarget?.branch}, true,
            change => this.mutate(run.id, saved => this.updateRetainedWorktree(saved, old.id, change), false, 'workbench'), current, review)
          }))
          if (item) entries.push({item: {...item, id, runId: run.id}})
          continue
        }
        const {items: [item], fingerprint: aggregate} = await this.previewCleanup(run.id, old.id)
        if (item.purgedAt) continue
        entries.push({item: {...item, fingerprint: this.projectItemFingerprint(item), id, runId: run.id, title: old.title,
          generatedTitle: old.generatedTitle, branch: old.allocation?.branch,
          state: item.quarantinePath ? 'recycled' : 'detached'}, aggregate})
      }
    }
    const visible = await Promise.all(entries.map(async ({item}) =>
      Boolean(item.fingerprint) || await pathExists(item.quarantinePath ?? item.path).catch(() => true)))
    return entries.filter((_, index) => visible[index])
  }

  private projectItemFingerprint(item: ComparisonCleanupPreview['items'][number]): string | undefined {
    return item.canRemove && item.fingerprint
      ? createHash('sha256').update(JSON.stringify([item.fingerprint, item.sessions])).digest('hex') : item.fingerprint
  }

  async previewProjectCleanup(cwd: string): Promise<ProjectCleanupPreview> {
    return {items: (await this.projectCleanupEntries(cwd)).map(entry => entry.item)}
  }

  private async assertGitCheckoutIdle(path: string, previewDb?: ComparisonDatabase): Promise<void> {
    await this.assertDirectCheckoutUnregistered(path)
    const db = previewDb ?? await this.store.readMetadata()
    for (const {run, route} of this.worktreeBindings(db, path)) {
      if (run.workbenchDeletion || run.workbenchArchiveRollback || route.pendingWorkspace ||
          route.implementationPreparation || route.directDeleteIntent || route.purgeIntent || route.quarantinePath ||
          (route.workspaceTransition && !await this.missingWorkspaceDestination(route))) {
        throw new ComparisonError('busy', '窗口正在切换目录或处理工作树，目录会保留。')
      }
      if (this.broadcastAdmissionPending(route.sessionId)) {
        throw new ComparisonError('busy', '窗口正在接收广播，工作树会保留。')
      }
    }
    if (!this.native.readActiveWorktreeReferences) {
      throw new ComparisonError('unavailable', '当前宿主无法核对运行中和排队的任务，工作树会保留。')
    }
    if ((await this.native.readActiveWorktreeReferences(path)).length) {
      throw new ComparisonError('in-use', '会话正在使用这棵工作树或有任务排队，目录会保留。')
    }
  }

  private async missingWorkspaceDestination(route: ComparisonRoute): Promise<boolean> {
    const transition = route.workspaceTransition
    if (transition?.choice.mode !== 'existing' || transition.allocated) return false
    return lstat(transition.destinationCwd ?? transition.choice.path).then(() => false, error => error.code === 'ENOENT')
  }

  private async gitCleanupTarget(directory: string, id: string, review?: GitCleanupReview) {
    const lookup = review?.get(directory) ?? createGitWorktreeRemovalLookup(directory)
    review?.set(directory, lookup)
    return (await lookup.find(path => gitCleanupId(path) === id))[0]
  }

  private async checkoutRelease(proof: Awaited<ReturnType<typeof inspectGitWorktreeRemoval>>, bindings: BoundWorktreeOwner[],
    allocation?: ComparisonWorktreeAllocation, previewRepository?: RepositoryEvidence) {
    const repository = previewRepository ?? await readWorktreeRepositoryEvidence(proof.repository)
    this.assertCheckoutAllocation(proof, repository, allocation)
    for (const {route} of bindings) {
      this.assertCheckoutAllocation(proof, repository, route.allocatedWorktree)
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(['git-worktree-release', repository.identity, proof.fingerprint,
      bindings.map(({run, route}) => [run.id, route.id, route.sessionId, route.cwd])])).digest('hex')
    const release: ReleasedGitCheckout = {repository: proof.repository, path: proof.path, branch: proof.branch,
      commit: proof.commit, repositoryIdentity: repository.identity, durableRepositoryIdentity: repository.durableIdentity,
      directoryIdentity: proof.directoryIdentity, durableDirectoryIdentity: proof.durableDirectoryIdentity, fingerprint, pending: true}
    return release
  }

  private assertCheckoutAllocation(proof: Awaited<ReturnType<typeof inspectGitWorktreeRemoval>>,
    repository: Awaited<ReturnType<typeof readWorktreeRepositoryEvidence>>, allocation: ComparisonWorktreeAllocation | undefined) {
    const linked = allocation?.linked
    if (linked && (allocation.path !== proof.path || !(
      (linked.repositoryIdentity === repository.identity && linked.directoryIdentity === proof.directoryIdentity) ||
      (linked.ready && matchesRenumberedWorktreeDirectory(repository, linked.repositoryIdentity,
        linked.directoryIdentity, proof.directoryIdentity))))) {
      throw new ComparisonError('stale-preview', '无法核对工作树的目录归属，会保留。')
    }
  }

  private async checkoutBranchDeletion(release: ReleasedGitCheckout, directoryRemoved = false) {
    if (!release.branch || !this.native.canDeleteWorktreeBranch) return
    const {path, branch, repository: repo} = release
    const [db, repository] = await Promise.all([this.store.readMetadata(), readWorktreeRepositoryEvidence(repo)])
    if (!matchesReleasedWorktreeRepository(repository, release) || this.worktreeBindings(db, path).length ||
        this.hasCheckoutBranchReferences(db, repository, release, directoryRemoved)) return
    const proof = await inspectMergedWorktreeBranch(repo, branch, {path: directoryRemoved ? undefined : path}).catch(() => undefined)
    if (!proof?.retainedRef || proof.commit !== release.commit || !await this.native.canDeleteWorktreeBranch(path)) return
    const fingerprint = createHash('sha256').update(JSON.stringify([release.fingerprint, proof])).digest('hex')
    return {proof, fingerprint}
  }

  private hasCheckoutBranchReferences(db: ComparisonDatabase, repository: Awaited<ReturnType<typeof readWorktreeRepositoryEvidence>>,
    release: ReleasedGitCheckout, directoryRemoved: boolean, excluded?: ReleasedGitCheckout['dismissal']): boolean {
    const {path, branch} = release
    const usesBranch = (record: (Parameters<typeof matchesReleasedWorktreeRepository>[1] & {branch?: string}) | undefined) =>
      record && record.branch === branch && matchesReleasedWorktreeRepository(repository, record)
    const usesAllocation = (allocation: ComparisonWorktreeAllocation | undefined) =>
      allocation?.linked && usesBranch({branch: allocation.branch, ...allocation.linked})
    const usesPath = (cwd: string | undefined) => cwd && within(path, cwd)
    const oldTree = excluded?.worktreeId && db.runs.find(run => run.id === excluded.runId)?.retainedWorktrees?.find(tree =>
      tree.id === excluded.worktreeId && tree.routeId === excluded.routeId && tree.path === path)
    const retainedWorktreeUsesBranch = (tree: RetainedComparisonWorktree) =>
      !tree.purgedAt && (usesPath(tree.path) || usesAllocation(tree.allocation))
    return Object.values(db.releasedGitCheckouts ?? {}).some(saved =>
      saved.branchDeletion?.status !== 'deleted' && usesBranch(saved) &&
      (saved.fingerprint !== release.fingerprint || (!directoryRemoved && (!excluded || !isDeepStrictEqual(saved.dismissal, excluded))))) ||
      db.projectWorktrees?.some(retainedWorktreeUsesBranch) || db.runs.some(run =>
        usesPath(run.sourceCwd) || usesPath(run.mainline?.cwd) || usesPath(run.mergeTarget?.cwd) ||
        usesBranch(run.mergeTarget) || run.retainedWorktrees?.some(tree =>
          tree !== oldTree && retainedWorktreeUsesBranch(tree)) ||
        run.routes.some(route => !route.purgedAt && !(excluded?.runId === run.id && !excluded.worktreeId && excluded.routeId === route.id) &&
          (usesPath(route.cwd) || usesPath(route.observedWorkspace?.cwd) ||
          usesPath(route.workspaceTransition?.destinationCwd) || usesBranch(route.releasedWorktree) ||
          usesAllocation(route.allocatedWorktree) || usesAllocation(route.pendingWorkspace?.allocated) ||
          usesAllocation(route.workspaceTransition?.allocated) || usesAllocation(route.implementationPreparation?.allocated) ||
          route.priorAttempts?.some(attempt => usesPath(attempt.cwd) &&
            !(oldTree && excluded?.runId === run.id && oldTree.routeId === route.id && oldTree.sessionId === attempt.sessionId)))))
  }

  private async reconcileReleasedWorktree(runId: string, routeId: string): Promise<void> {
    const db = await this.store.readMetadata()
    const run = await this.readRunMetadata(runId, db)
    const route = run.routes.find(item => item.id === routeId)
    const release = route?.releasedWorktree
    if (!route || !release?.pending) return
    const id = gitCleanupId(release.path)
    const record = db.releasedGitCheckouts?.[id]
    if (record && record.fingerprint === release.fingerprint) {
      await this.reconcileGitCheckoutRelease(id, record)
      return
    }
    const [repository, directory, registered] = await Promise.all([
      readWorktreeRepositoryEvidence(run.sourceCwd),
      lstat(release.path, {bigint: true}).catch(error => { if (error.code !== 'ENOENT') throw error }),
      comparisonStorageGit(run.sourceCwd, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true}),
    ])
    if (route.repoRoot !== release.path || !matchesReleasedWorktreeRepository(repository, release)) {
      throw new ComparisonError('stale-preview', '工作树删除状态待核对，原目录和对话会保留。')
    }
    const recorded = registered.split('\0').includes('worktree ' + release.path)
    const removed = !directory && !recorded
    const currentIdentity = directory?.isDirectory() ? `${directory.dev}:${directory.ino}` : undefined
    const sameDirectory = currentIdentity !== undefined && (release.durableDirectoryIdentity !== undefined && directory
      ? durableWorktreeDirectoryIdentity(directory) === release.durableDirectoryIdentity
      : currentIdentity === release.directoryIdentity ||
        matchesRenumberedWorktreeDirectory(repository, release.repositoryIdentity, release.directoryIdentity, currentIdentity))
    const checkout = sameDirectory && recorded ? await Promise.all([
      gitWorktreeRoot(release.path).catch(() => undefined),
      readComparisonRepositoryIdentity(release.path).catch(() => undefined),
    ]) : undefined
    const unchangedDirectory = checkout?.[0] === release.path && checkout[1] === repository.identity
    if (!removed && !unchangedDirectory) throw new ComparisonError('busy', '工作树删除状态待核对，请检查 Git 工作树登记。')
    await this.mutate(runId, saved => {
      const current = saved.routes.find(item => item.id === routeId)
      if (!current || !isDeepStrictEqual(release, current.releasedWorktree)) {
        throw new ComparisonError('stale-preview', '工作树绑定已变化，请刷新后重试。')
      }
      current.releasedWorktree = removed ? {...release, pending: undefined} : undefined
    }, false, 'workbench')
  }

  private async previewGitProjectCleanup(cwd: string, id: string, allocation?: ComparisonWorktreeAllocation,
    review?: GitCleanupReview): Promise<ProjectCleanupPreview> {
    const directory = await this.checkedDirectory(cwd)
    const tree = await this.gitCleanupTarget(directory, id, review)
    if (!tree) return {items: []}
    const item: ProjectCleanupItem = {id, state: 'git', routeId: '', sessionId: '', path: tree.path,
      title: tree.branch || basename(tree.path), branch: tree.branch, bytes: 0, files: 0, dirty: false, canRemove: false}
    try {
      await this.assertGitCheckoutIdle(tree.path)
      const bindings = this.worktreeBindings(await this.store.readMetadata(), tree.path)
      const proof = await tree.inspect()
      const release = await this.checkoutRelease(proof, bindings, allocation)
      const branchDeletion = !allocation && await this.checkoutBranchDeletion(release).catch(() => undefined)
      const primary = bindings[0]
      return {items: [{...item, ...(primary && {routeId: primary.route.id, runId: primary.run.id, sessionId: primary.route.sessionId}),
        bytes: proof.bytes, files: proof.files, fingerprint: release.fingerprint, canRemove: true,
        ...(branchDeletion && {canDeleteBranch: true, branchFingerprint: branchDeletion.fingerprint})}]}
    } catch (error) {
      const dirty = error instanceof ComparisonError && error.code === 'worktree-dirty'
      return {items: [{...item, dirty, reason: dirty ? `${message(error)}目录会保留。` : message(error)}]}
    }
  }

  private async previewRecordedGitCheckout(cwd: string, path: string, item: ComparisonCleanupPreview['items'][number],
    allocation?: ComparisonWorktreeAllocation, review?: GitCleanupReview): Promise<boolean> {
    const [git] = (await this.previewGitProjectCleanup(cwd, gitCleanupId(path), allocation, review)).items
    if (!git) return false
    const {bytes, files, dirty, canRemove, reason, branch, fingerprint} = git
    Object.assign(item, {bytes, files, dirty, canRemove, reason, branch, fingerprint})
    return true
  }

  private async reconcileGitCheckoutRelease(id: string, release: ReleasedGitCheckout): Promise<boolean> {
    if (!release.pending) return true
    const repository = await readWorktreeRepositoryEvidence(release.repository)
    if (!matchesReleasedWorktreeRepository(repository, release)) {
      throw new ComparisonError('stale-preview', '工作树所属的 Git 仓库已变化。')
    }
    const [directory, registered] = await Promise.all([
      lstat(release.path, {bigint: true}).catch(error => { if (error.code !== 'ENOENT') throw error }),
      comparisonStorageGit(release.repository, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true}),
    ])
    const recorded = registered.split('\0').includes('worktree ' + release.path)
    const removed = !directory && !recorded
    const unchanged = directory?.isDirectory() && recorded &&
      (release.durableDirectoryIdentity !== undefined
        ? durableWorktreeDirectoryIdentity(directory) === release.durableDirectoryIdentity
        : `${directory.dev}:${directory.ino}` === release.directoryIdentity)
    if (!removed && !unchanged) throw new ComparisonError('busy', '工作树删除状态待核对，请检查 Git 工作树登记。')
    await this.store.update(db => {
      const saved = db.releasedGitCheckouts?.[id]
      if (saved?.fingerprint !== release.fingerprint || !saved.pending) {
        throw new ComparisonError('stale-preview', '工作树删除记录已变化。')
      }
      if (removed) delete saved.pending
      else delete db.releasedGitCheckouts![id]
      const {dismissal} = release
      if (dismissal?.worktreeId) {
        const tree = db.runs.find(run => run.id === dismissal.runId)?.retainedWorktrees?.find(tree =>
          tree.id === dismissal.worktreeId && tree.routeId === dismissal.routeId && tree.path === release.path)
        if (tree?.releasedWorktree?.fingerprint === release.fingerprint) {
          if (removed) {
            delete tree.releasedWorktree.pending
            tree.purgedAt = now()
            tree.directoryReleased = true
          } else delete tree.releasedWorktree
        }
      }
      for (const {route} of this.worktreeBindings(db, release.path)) {
        if (route.releasedWorktree?.fingerprint !== release.fingerprint) continue
        if (!removed) {
          delete route.releasedWorktree
          continue
        }
        delete route.releasedWorktree.pending
        route.branch = release.branch
        const allocation = route.allocatedWorktree
        if (allocation?.linked && release.branch) {
          allocation.branch = release.branch
          allocation.linked.repositoryIdentity = release.repositoryIdentity
          allocation.linked.directoryIdentity = release.directoryIdentity
        } else if (!release.branch) delete route.allocatedWorktree
      }
    }, false, false)
    return removed
  }

  private async finishGitCheckoutDeletion(id: string, release: ReleasedGitCheckout, branchFingerprint?: string): Promise<ProjectCleanupPreview> {
    const {branch, branchDeletion} = release
    const deleted = () => ({items: [], deletedBranch: branch, notice: worktreeDeletionNotice([{}]) + `已删除本地分支 ${branch}。`})
    if (branch && branchDeletion?.status === 'deleted') return deleted()
    if (release.dismissal || !branch || !branchDeletion || branchDeletion.fingerprint !== branchFingerprint) {
      return {items: [], notice: worktreeDeletionNotice([release])}
    }
    let status = branchDeletion.status
    if (status === 'pending') {
      status = await (async () => {
        const proof = await this.checkoutBranchDeletion(release, true)
        if (proof?.fingerprint === branchFingerprint) {
          const deleted = await deleteMergedWorktreeBranch(release.repository, proof.proof).then(() => true, () => false)
          if (deleted) return 'deleted' as const
        }
        // A previous attempt may have removed the ref immediately before a restart.
        const repository = await readWorktreeRepositoryEvidence(release.repository)
        const ref = 'refs/heads/' + branch
        const absent = matchesReleasedWorktreeRepository(repository, release) &&
          !(await comparisonStorageGit(release.repository, ['for-each-ref', '--format=%(refname)', '--', ref])).split('\n').includes(ref)
        return absent ? 'deleted' as const : 'retained' as const
      })().catch(() => 'retained' as const)
      await this.store.update(db => {
        const saved = db.releasedGitCheckouts?.[id]
        if (saved?.fingerprint === release.fingerprint && saved.branchDeletion?.fingerprint === branchFingerprint) {
          saved.branchDeletion.status = status
        }
      }, false, false)
    }
    return status === 'deleted' ? deleted() : {items: [],
      notice: worktreeDeletionNotice([release]) + '分支删除条件已变化，或 Git 未完成删除。'}
  }

  private async deleteGitProjectCheckout(directory: string, id: string, fingerprint: string,
    branchFingerprint?: string, verify?: (proof: Awaited<ReturnType<typeof inspectGitWorktreeRemoval>>) => Promise<void>,
    end?: {dismissal: NonNullable<ReleasedGitCheckout['dismissal']>; branchFingerprint?: string;
      alternative?: CleanupAlternativeScope}): Promise<ProjectCleanupPreview> {
    const approved = (actual: string) => (end
      ? scopedCheckoutFingerprint(end.dismissal.runId, end.dismissal.worktreeId ?? end.dismissal.routeId, actual, end.alternative) : actual) === fingerprint
    const retry = (await this.store.readMetadata()).releasedGitCheckouts?.[id]
    if (retry && approved(retry.fingerprint) && (!end || isDeepStrictEqual(retry.dismissal, end.dismissal)) &&
        matchesReleasedWorktreeRepository(await readWorktreeRepositoryEvidence(directory), retry) &&
        await this.reconcileGitCheckoutRelease(id, retry)) {
      return this.finishGitCheckoutDeletion(id, retry, branchFingerprint)
    }
    const current = await this.gitCleanupTarget(directory, id)
    if (!current) throw new ComparisonError('stale-preview', 'Git 工作树登记已变化，请重新打开列表。')
    let release: ReleasedGitCheckout | undefined
    try {
      await removeGitWorktree(directory, current.path, async proof => {
        const bindings = this.worktreeBindings(await this.store.readMetadata(), current.path)
        const pending = await this.checkoutRelease(proof, bindings)
        if (!approved(pending.fingerprint)) throw new ComparisonError('stale-preview', '工作树已变化，请重新预览。')
        const staleSwitches = new Set<string>()
        for (const {run, route} of bindings) {
          if (await this.missingWorkspaceDestination(route)) staleSwitches.add(`${run.id}:${route.id}`)
        }
        if (branchFingerprint) {
          const branch = await this.checkoutBranchDeletion(pending).catch(() => undefined)
          if (branch?.fingerprint !== branchFingerprint) {
            throw new ComparisonError('stale-preview', '本地分支或会话状态已变化，请重新确认。')
          }
          pending.branchDeletion = {fingerprint: branchFingerprint, status: 'pending'}
        }
        if (end) {
          pending.dismissal = end.dismissal
          if (end.branchFingerprint) pending.branchDeletion = {fingerprint: end.branchFingerprint, status: 'pending'}
        }
        await this.store.update(db => {
          const saved = this.worktreeBindings(db, current.path)
          if (!isDeepStrictEqual(saved.map(({run, route}) => [run.id, route]),
              bindings.map(({run, route}) => [run.id, route]))) {
            throw new ComparisonError('stale-preview', '窗口的工作树绑定已变化，请重新核对。')
          }
          const checkouts = db.releasedGitCheckouts ??= {}
          checkouts[id] = pending
          const owner = end?.dismissal
          if (owner?.worktreeId) {
            const tree = db.runs.find(run => run.id === owner.runId)?.retainedWorktrees?.find(tree =>
              tree.id === owner.worktreeId && tree.routeId === owner.routeId && tree.path === current.path)
            if (!tree || tree.purgedAt || saved.length) throw new ComparisonError('stale-preview', '窗口的工作树归属已变化，请重新核对。')
            tree.releasedWorktree = {...pending}
          }
          for (const {run, route} of saved) {
            route.releasedWorktree = {...pending, sessionIds: [route.sessionId]}
            if (staleSwitches.has(`${run.id}:${route.id}`)) this.retireWorkspaceTransition(run, route)
          }
        }, false, false)
        release = pending
        await this.assertGitCheckoutIdle(current.path)
        await verify?.(proof)
      })
    } catch (error) {
      if (!release || !await this.reconcileGitCheckoutRelease(id, release)) throw error
      return this.finishGitCheckoutDeletion(id, release, branchFingerprint)
    }
    await this.reconcileGitCheckoutRelease(id, release!)
    return this.finishGitCheckoutDeletion(id, release!, branchFingerprint)
  }

  async previewDirectProjectCleanup(cwd: string, id?: string): Promise<ProjectCleanupPreview> {
    if ((this.host.directWorktreeCleanupOnly || this.host.manageProjectGitWorktrees) && id?.startsWith(gitCleanupPrefix)) {
      return this.previewGitProjectCleanup(cwd, id)
    }
    return {items: (await this.projectCleanupEntries(cwd, id === undefined ? undefined : new Set([id]), true)).map(entry => entry.item)}
  }

  async deleteProjectWorktrees(cwd: string, value: unknown, skipProjectPreview = false): Promise<ProjectCleanupPreview> {
    if (!Array.isArray(value) || !value.length || value.some(item => !item || typeof item.id !== 'string' || typeof item.fingerprint !== 'string') ||
        new Set(value.map(item => item.id)).size !== value.length) throw new ComparisonError('bad-request', '请选择要删除的工作树。')
    const branchSelection = value.find(item => item.deleteBranch === true)
    const managesProjectWorktrees = this.host.directWorktreeCleanupOnly || this.host.manageProjectGitWorktrees
    if (branchSelection && (!managesProjectWorktrees || value.length !== 1 ||
        !branchSelection.id.startsWith(gitCleanupPrefix) || typeof branchSelection.branchFingerprint !== 'string' ||
        !branchSelection.branchFingerprint)) {
      throw new ComparisonError('bad-request', '请逐项确认要同时删除的本地分支。')
    }
    if (skipProjectPreview && value.length !== 1) throw new ComparisonError('bad-request', '请只选择一棵工作树。')
    const requested = new Map<string, string>(value.map(item => [item.id, item.fingerprint]))
    if (managesProjectWorktrees && [...requested.keys()].some(id => id.startsWith(gitCleanupPrefix))) {
      if (requested.size !== 1) throw new ComparisonError('bad-request', '请在工作树列表中逐项确认删除。')
      const [[id, fingerprint]] = requested
      const directory = await this.checkedDirectory(cwd)
      return this.locked('worktree:allocation', () => this.deleteGitProjectCheckout(directory, id, fingerprint, branchSelection?.branchFingerprint))
    }
    const entries = await this.projectCleanupEntries(cwd, new Set(requested.keys()), true)
    if (entries.length !== requested.size || entries.some(({item}) => !item.canRemove || item.fingerprint !== requested.get(item.id))) {
      throw new ComparisonError('stale-preview', '工作树或删除范围已变化，请重新预览。')
    }
    for (const {item, owned} of entries) {
      if (owned) {
        await this.locked('worktree:allocation', async () => {
          const worktree = await this.requireProjectWorktree(owned.id)
          const save = (change: Partial<RetainedComparisonWorktree>) => this.saveProjectWorktree(worktree.id, change)
          const verified = await this.inspectProjectWorktree(worktree, true)
          if (!verified?.canRemove || item.fingerprint !== verified.fingerprint) {
            throw new ComparisonError('stale-preview', '目录或任务状态已变化，请重新预览。')
          }
          await this.deleteDirectRetainedWorktree({id: worktree.runId}, worktree, verified, save)
          await this.removePurgedProjectWorktree(worktree.id)
        })
      } else {
        await this.deleteDirectCleanup(item.runId!, [{routeId: item.routeId, worktreeId: item.worktreeId, fingerprint: item.fingerprint!}],
          item.worktreeId ? undefined : [item.routeId], true)
      }
    }
    return {items: skipProjectPreview ? [] : (await this.previewDirectProjectCleanup(cwd)).items,
      notice: worktreeDeletionNotice(entries.map(entry => entry.item))}
  }

  async cleanupProjectWorktrees(cwd: string, value: unknown): Promise<ProjectCleanupPreview> {
    if (!Array.isArray(value) || !value.length || value.some(item => !item || typeof item.id !== 'string' || typeof item.fingerprint !== 'string') ||
        new Set(value.map(item => item.id)).size !== value.length) throw new ComparisonError('bad-request', '请选择要回收的工作树。')
    const requested = new Map<string, string>(value.map(item => [item.id, item.fingerprint]))
    const entries = await this.projectCleanupEntries(cwd, new Set(requested.keys()))
    if (entries.length !== requested.size || entries.some(({item}) => !item.canRemove || item.fingerprint !== requested.get(item.id))) {
      throw new ComparisonError('stale-preview', '工作树或回收范围已变化，请重新预览。')
    }
    for (const {item, owned, aggregate} of entries) {
      if (owned) {
        await this.locked('worktree:allocation', async () => {
          const worktree = await this.requireProjectWorktree(owned.id)
          const verified = await this.inspectProjectWorktree(worktree)
          if (!verified?.canRemove || item.fingerprint !== this.projectItemFingerprint(verified)) {
            throw new ComparisonError('stale-preview', '目录或任务状态已变化，请重新预览。')
          }
          await this.recycleRetainedWorktree(worktree.runId, worktree, verified, change => this.saveProjectWorktree(worktree.id, change))
        })
      } else if (item.worktreeId) await this.cleanup(item.runId!, aggregate!, item.worktreeId)
      else await this.cleanupDetached(item.runId!, [item.routeId], [{routeId: item.routeId, fingerprint: item.fingerprint}])
    }
    return this.previewProjectCleanup(cwd)
  }

  async changeProjectWorktree(cwd: string, id: string, fingerprint: string | undefined,
    action: 'restore' | 'purge', branchFingerprint?: string, pendingOnly = false): Promise<ProjectCleanupPreview> {
    if (action !== 'restore' && action !== 'purge') throw new ComparisonError('bad-request', '请选择恢复或永久删除工作树。')
    const [entry] = await this.projectCleanupEntries(cwd, new Set([id]))
    if (!entry) throw new ComparisonError('not-found', '项目中的工作树已变化，请重新预览。', 404)
    const {item, owned} = entry
    if ((!fingerprint && action !== 'restore') || (fingerprint && item.fingerprint !== fingerprint)) {
      throw new ComparisonError('stale-preview', '工作树或分支已变化，请重新预览。')
    }
    let notice: string | undefined
    if (owned) notice = await this.locked('worktree:allocation', () =>
      this.changeSavedProjectWorktree(owned.id, action, item.fingerprint!, branchFingerprint, pendingOnly))
    else if (action === 'restore') await this.restoreCleaned(item.runId!, item.routeId, item.fingerprint, item.worktreeId)
    else {
      const updated = await this.purgeCleaned(item.runId!, item.routeId, item.fingerprint!, item.worktreeId, branchFingerprint, pendingOnly)
      notice = updated.routes.find(route => route.id === item.routeId)?.cleanupBranchNotice
    }
    if (action === 'purge' && !notice && !branchFingerprint) notice = worktreeDeletionNotice([item])
    return {...await this.previewProjectCleanup(cwd), ...(notice ? {notice} : {})}
  }

  private async requireProjectWorktree(id: string): Promise<ProjectComparisonWorktree> {
    const item = (await this.store.read()).projectWorktrees?.find(worktree => worktree.id === id)
    if (!item) throw new ComparisonError('not-found', '项目中的工作树已变化，请重新预览。', 404)
    return item
  }

  private saveProjectWorktree(id: string, change: Partial<RetainedComparisonWorktree>) {
    return this.store.update(db => {
      const item = db.projectWorktrees?.find(worktree => worktree.id === id)
      if (!item) throw new ComparisonError('not-found', '项目中的工作树已变化，请重新预览。', 404)
      Object.assign(item, change)
    })
  }

  private removePurgedProjectWorktree(id: string) {
    return this.store.update(db => {
      db.projectWorktrees = db.projectWorktrees?.filter(entry => entry.id !== id || !entry.purgedAt)
    }, this.host.enableSnapshotCleanup)
  }

  private async inspectProjectWorktree(worktree: ProjectComparisonWorktree, direct = false,
    saveRunWorktree?: (change: Partial<RetainedComparisonWorktree>) => Promise<unknown>,
    owner?: ComparisonRun, review?: GitCleanupReview): Promise<ProjectCleanupItem | undefined> {
    const item: ProjectCleanupItem = {id: worktree.id, state: 'detached', routeId: worktree.routeId, worktreeId: worktree.id,
      sessionId: worktree.sessionId, title: worktree.title, path: worktree.path, bytes: 0, files: 0, dirty: false,
      canRemove: false, quarantinePath: worktree.quarantinePath, branch: worktree.allocation?.branch}
    const update = saveRunWorktree ?? (change => this.saveProjectWorktree(worktree.id, change))
    try {
      if (direct && owner && !worktree.quarantinePath && !worktree.purgedAt) this.assertDirectCleanupArchive(owner, true)
      if (direct) await this.inspectDirectRetainedWorktree({id: worktree.runId}, worktree, item, update, review)
      else await this.inspectRetainedWorktree({id: worktree.runId}, worktree, item, update)
      if (!item.quarantinePath && item.canRemove && item.dirty) {
        item.canRemove = false
        item.reason = '工作树有未提交改动或本地文件，会保留。'
      }
      if ((!direct && !item.quarantinePath && item.canRemove) ||
          (!saveRunWorktree && item.canPurge && worktree.allocation?.createdBranch === item.branch)) {
        const allocation = worktree.allocation
        if (allocation?.linked?.ready) {
          try {
            const path = item.quarantinePath ? join(item.quarantinePath, basename(worktree.path)) : worktree.path
            const proof = await inspectLinkedBranch(allocation, path, worktree.retainedBranch)
            if (item.canPurge && proof.retainedRef && allocation.createdBranch === allocation.branch) {
              await this.assertManagedBranchUnused(allocation, {worktreeId: worktree.id})
              item.canDeleteBranch = true
              item.branchFingerprint = createHash('sha256').update(JSON.stringify(proof)).digest('hex')
            }
          } catch (error) {
            if (item.quarantinePath) item.branchReason = message(error)
            else { item.canRemove = false; item.reason = message(error) }
          }
        }
      }
    } catch (error) { item.reason = message(error) }
    if (worktree.purgedAt) {
      if (!saveRunWorktree) await this.removePurgedProjectWorktree(worktree.id)
      return undefined
    }
    item.state = item.quarantinePath ? 'recycled' : 'detached'
    return item
  }

  private async deleteProjectBranch(allocation: ComparisonWorktreeAllocation, commit: string | undefined, retainedBranch: string | undefined,
    fingerprint: string, excluded: {routeId?: string; worktreeId?: string}) {
    if (!allocation.linked?.ready || !commit) throw new ComparisonError('bad-state', '无法核对该分支的创建记录。')
    const proof = await inspectUnattachedLinkedBranch(allocation, commit, retainedBranch)
    if (createHash('sha256').update(JSON.stringify(proof)).digest('hex') !== fingerprint) {
      throw new ComparisonError('stale-preview', '分支或主线提交已变化，请重新预览。')
    }
    await this.assertManagedBranchUnused(allocation, excluded)
    await deleteMergedWorktreeBranch(allocation.linked.repoRoot, proof)
  }

  private async changeSavedProjectWorktree(id: string, action: 'restore' | 'purge', fingerprint: string,
    branchFingerprint?: string, pendingOnly = false): Promise<string | undefined> {
    const worktree = await this.requireProjectWorktree(id)
    const item = await this.inspectProjectWorktree(worktree)
    if (!item || item.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', '目录或分支已变化，请重新预览。')
    const quarantine = worktree.quarantinePath
    if (!quarantine || (action === 'restore' ? !item.canRestore : !item.canPurge)) throw new ComparisonError('bad-state', item.reason ?? '工作树暂不能操作。')
    if (pendingOnly && (!item.purgePending || !worktree.purgeIntent)) {
      throw new ComparisonError('bad-state', '旧版工作树目录已保留。')
    }
    const target = this.retainedCleanupTarget({id: worktree.runId}, worktree)
    const guard = {expectedFingerprint: fingerprint,
      beforeWrite: async () => {await this.assertRetainedWorktreeUnused(worktree.runId, worktree, action === 'restore')}}
    if (action === 'restore') {
      await this.saveProjectWorktree(id, {purgeIntent: undefined})
      await target.restore(quarantine, guard)
      await this.restoreRetainedSessionArchives(worktree.runId, worktree)
      await this.saveProjectWorktree(id, {quarantinePath: undefined, cleanupArchivedSessionIds: undefined})
      return
    }
    if (branchFingerprint && (!item.canDeleteBranch || branchFingerprint !== item.branchFingerprint)) {
      throw new ComparisonError('stale-preview', '分支状态已变化，请重新预览。')
    }
    const allocation = worktree.allocation
    const checkout = join(quarantine, basename(worktree.path))
    const branchCommit = allocation && await this.ownedPurgeBranchCommit(allocation, checkout)
    await this.saveProjectWorktree(id, {purgeIntent: {quarantinePath: quarantine, fingerprint, startedAt: now(), branchCommit}})
    await target.purge(quarantine, guard)
    await this.saveProjectWorktree(id, {purgedAt: now(), purgedBranchCommit: branchCommit, purgeIntent: undefined, cleanupArchivedSessionIds: undefined})
    if (branchFingerprint && allocation) {
      try {
        await this.deleteProjectBranch(allocation, branchCommit, worktree.retainedBranch, branchFingerprint, {worktreeId: id})
      } catch (error) { return `目录已删除，分支 ${allocation.branch} 已保留。${message(error)}` }
    }
    await this.store.update(db => {db.projectWorktrees = db.projectWorktrees?.filter(entry => entry.id !== id)})
  }

  private async ownedPurgeBranchCommit(allocation: ComparisonWorktreeAllocation, checkout: string) {
    if (allocation.createdBranch !== allocation.branch || !allocation.linked?.ready) return undefined
    return await assertReservedNamedWorktree(allocation, checkout).then(() => gitWorktreeHead(checkout), () => undefined)
  }

  private async upgradePreviousWorktrees(run: ComparisonRun): Promise<ComparisonRun> {
    const updates: Array<{route: ComparisonRoute; previous: string; worktree: Omit<RetainedComparisonWorktree, 'id' | 'routeId' | 'title'>}> = []
    for (const route of run.routes) {
      for (const previous of route.previousManagedWorktrees ?? []) {
        if (this.overlapsRunDirectory(run, previous) || route.repoRoot === previous) continue
        const prior = route.priorAttempts?.find(attempt => attempt.cwd && within(previous, attempt.cwd))
        const sessionId = prior?.sessionId ?? route.sessionId
        const allocation = route.allocatedWorktree?.path === previous ? route.allocatedWorktree : undefined
        if (allocation?.linked?.ready) {
          updates.push({route, previous, worktree: {path: previous, cwd: prior?.cwd ?? previous, allocation, sessionId,
            snapshotId: run.snapshotId, routeKey: `retained-${createHash('sha256').update(previous).digest('hex').slice(0, 32)}`}})
          continue
        }
        const snapshots = new Set([run.snapshotId, ...[route, ...route.priorAttempts ?? []].map(attempt =>
          storedSnapshotId(attempt.workspaceSnapshot))])
        for (const snapshotId of snapshots) {
          if (!snapshotId) continue
          const proof = await findManagedRouteProvenance(snapshotId, route.id, previous, run.sourceCwd).catch(() => undefined)
          if (!proof) continue
          updates.push({route, previous, worktree: {...proof, sessionId}})
          break
        }
      }
    }
    if (!updates.length) return run
    return this.mutate(run.id, saved => {
      for (const {route, previous, worktree} of updates) {
        const candidate = saved.routes.find(item => item.id === route.id)!
        this.recordRetainedWorktree(saved, candidate, worktree)
        candidate.previousManagedWorktrees = candidate.previousManagedWorktrees?.filter(path => path !== previous)
        if (candidate.allocatedWorktree?.path === previous && candidate.repoRoot !== previous) candidate.allocatedWorktree = undefined
      }
    }, false, 'workbench')
  }

  private retainedCleanupTarget(run: Pick<ComparisonRun, 'id'>, worktree: RetainedComparisonWorktree) {
    const {allocation, routeKey, snapshotId, sourceRoot, cwd, path} = worktree
    if (!routeKey || (allocation ? !allocation.linked?.ready || allocation.path !== path : !snapshotId)) {
      throw new ComparisonError('bad-state', '无法核实旧工作树的分配凭据，请在原位置核对并保留目录。')
    }
    return this.cleanupOperations({snapshotId: snapshotId ?? run.id, routeKey, sourceRoot, protectSavedChanges: true}, cwd, allocation)
  }

  private retainedArchiveInput(runId: string, worktree: RetainedComparisonWorktree) {
    return {sessionId: worktree.sessionId, cwd: worktree.cwd, runId}
  }

  private async assertRetainedWorktreeUnused(runId: string, worktree: RetainedComparisonWorktree,
    allowUnarchived = false, previewDb?: ComparisonDatabase): Promise<NonNullable<ComparisonCleanupPreview['items'][number]['sessions']>> {
    const paths = [worktree.path, worktree.quarantinePath].filter((path): path is string => Boolean(path))
    const overlaps = (directory: string | undefined) => directory && paths.some(path =>
      within(path, directory) || within(directory, path))
    const refs = await this.native.readSessionReferences(worktree.path)
    if (worktree.quarantinePath && (await this.native.readSessionReferences(worktree.quarantinePath)).length) {
      throw new ComparisonError('in-use', '有会话正在引用回收区目录，请先切换该会话的目录。')
    }
    const ownerRef = refs.find(ref => ref.sessionId === worktree.sessionId)
    const owner = ownerRef && await this.native.observe(ownerRef.sessionId)
    const outside = ownerRef?.historical && owner && !overlaps(owner.cwd)
    const family = owner && !outside ? (await this.native.readCandidateArchiveTree(this.retainedArchiveInput(runId, worktree),
      {allowMissing: Boolean(worktree.quarantinePath)})).sessionIds : []
    const sessions = family.map(sessionId => ({sessionId, archived: refs.find(ref => ref.sessionId === sessionId)?.archived === true}))
    if (refs.some(ref => !family.includes(ref.sessionId) && !(outside && ref.sessionId === worktree.sessionId))) {
      throw new ComparisonError('in-use', '其他会话仍引用此工作树，请先处理引用。')
    }
    if (family.length && (sourceBusy(owner!) || owner!.childrenKnown !== true || family.some(id => this.broadcastAdmissionPending(id)))) {
      throw new ComparisonError('busy', '原会话或子任务仍在运行、排队，或状态无法确认。')
    }
    if (!allowUnarchived && sessions.some(session => !session.archived)) {
      throw new ComparisonError('in-use', '原会话已重新打开。请先恢复目录，或归档原会话后重试。')
    }
    const db = previewDb ?? await this.store.readMetadata()
    for (const run of db.runs) {
      if (paths.some(path => this.overlapsRunDirectory(run, path)) || run.routes.some(route =>
        (!route.cleanedAt && [route.cwd, route.repoRoot, route.allocatedWorktree?.path].some(overlaps)) ||
        [route.pendingWorkspace?.allocated?.path, route.workspaceTransition?.allocated?.path,
          route.workspaceTransition?.destinationCwd, route.implementationPreparation?.allocated?.path, route.quarantinePath].some(overlaps))) {
        throw new ComparisonError('in-use', '工作树仍是某个窗口、来源或合入目标的目录。')
      }
      if (run.retainedWorktrees?.some(old => old.id !== worktree.id && !old.purgedAt && (overlaps(old.path) || overlaps(old.quarantinePath)))) {
        throw new ComparisonError('in-use', '其他工作台仍登记了此工作树。')
      }
      if (family.includes(run.sourceSessionId) || (run.mainline && family.includes(run.mainline.sessionId)) ||
          run.routes.some(route => !route.cleanedAt && family.includes(route.sessionId)) ||
          (run.id !== runId && family.some(sessionId => runReferencesSession(run, sessionId)))) {
        throw new ComparisonError('in-use', '原会话仍是工作台的活动窗口，请先核对窗口引用。')
      }
    }
    if (Object.values(db.continuations).some(entry => family.includes(entry.sessionId))) {
      throw new ComparisonError('in-use', '原会话仍在接续已采纳的结果。')
    }
    if (db.projectWorktrees?.some(other => other.id !== worktree.id && !other.purgedAt &&
        (overlaps(other.path) || overlaps(other.quarantinePath)))) {
      throw new ComparisonError('in-use', '另一个项目记录仍登记了此工作树。')
    }
    return sessions
  }

  private async restoreRetainedSessionArchives(runId: string, worktree: RetainedComparisonWorktree): Promise<void> {
    if (!worktree.cleanupArchivedSessionIds?.length) return
    await this.native.unarchiveCandidate({...this.retainedArchiveInput(runId, worktree), sessionIds: worktree.cleanupArchivedSessionIds})
  }

  private updateRetainedWorktree(run: ComparisonRun, id: string, change: Partial<RetainedComparisonWorktree>): void {
    const worktree = run.retainedWorktrees!.find(old => old.id === id)!
    Object.assign(worktree, change)
    if (worktree.directoryReleased || !('quarantinePath' in change || 'purgedAt' in change)) return
    const route = run.routes.find(candidate => candidate.id === worktree.routeId)
    for (const attempt of route?.priorAttempts ?? []) {
      if (attempt.sessionId === worktree.sessionId && attempt.cwd === worktree.cwd) {
        attempt.cleanedAt = worktree.quarantinePath || worktree.purgedAt ? attempt.cleanedAt ?? now() : undefined
        attempt.purgedAt = worktree.purgedAt
      }
    }
  }

  private async inspectRetainedWorktree(run: Pick<ComparisonRun, 'id'>, worktree: RetainedComparisonWorktree,
    item: ComparisonCleanupPreview['items'][number], save?: (change: Partial<RetainedComparisonWorktree>) => Promise<unknown>) {
    const update = async (change: Partial<RetainedComparisonWorktree>) => {
      if (save) await save(change)
      else await this.mutate(run.id, saved => this.updateRetainedWorktree(saved, worktree.id, change))
      Object.assign(worktree, change)
      item.quarantinePath = worktree.quarantinePath
      item.purgedAt = worktree.purgedAt
    }
    if (worktree.directDeleteIntent) await this.reconcileRetainedWorktreeDeletion(run, worktree, update)
    if (worktree.purgedAt) throw new Error('目录已永久删除，已保存的结果仍可查看。')
    const target = this.retainedCleanupTarget(run, worktree)
    const validate = (preview: Awaited<ReturnType<typeof target.inspect>>, quarantinePath?: string) => {
      const path = quarantinePath ? join(quarantinePath, basename(worktree.path)) : worktree.path
      if (preview.worktreePath !== path || relative(preview.worktreePath, preview.cwd) !== relative(worktree.path, worktree.cwd)) {
        throw new Error('目录与旧工作树记录不一致。')
      }
    }
    if (worktree.quarantinePath && !await pathExists(worktree.allocation?.linked
      ? join(worktree.quarantinePath, basename(worktree.path)) : worktree.quarantinePath)) {
      if (worktree.purgeIntent && !await pathExists(worktree.path)) {
        const root = worktree.allocation?.linked?.repoRoot
        const registered = root && await comparisonStorageGit(root, ['worktree', 'list', '--porcelain', '-z'])
        if (!registered || !registered.split('\0').includes('worktree ' + join(worktree.quarantinePath, basename(worktree.path)))) {
          await update({purgedAt: now(), purgedBranchCommit: worktree.purgeIntent.branchCommit,
            purgeIntent: undefined, cleanupArchivedSessionIds: undefined})
          throw new Error('目录已永久删除，已保存的结果仍可查看。')
        }
      } else {
        validate(await target.inspect())
        await this.restoreRetainedSessionArchives(run.id, worktree)
        await update({quarantinePath: undefined, purgeIntent: undefined, cleanupArchivedSessionIds: undefined})
      }
    }
    if (!worktree.quarantinePath) {
      const found = await target.findQuarantine()
      if (found) {
        validate(found, found.quarantinePath)
        await update({quarantinePath: found.quarantinePath, recyclePending: undefined})
      }
    }
    const preview = await target.inspect(worktree.quarantinePath)
    validate(preview, worktree.quarantinePath)
    if (worktree.recyclePending && !worktree.quarantinePath) {
      await this.restoreRetainedSessionArchives(run.id, worktree)
      await update({recyclePending: undefined, cleanupArchivedSessionIds: undefined})
    }
    Object.assign(item, {bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint})
    await assertManagedRouteUnused(preview.wrapperPath)
    item.sessions = await this.assertRetainedWorktreeUnused(run.id, worktree, true)
    if (!worktree.quarantinePath) {
      item.canRemove = true
      return preview
    }
    const purgePending = 'purgePending' in preview && preview.purgePending === true
    if (purgePending) item.purgePending = true
    const original = worktree.allocation?.linked ? worktree.path : dirname(worktree.path)
    const occupied = await pathExists(original)
    item.canRestore = !purgePending && !occupied
    const reopened = item.sessions.some(session => !session.archived)
    item.canPurge = !preview.purgeBlockedReason && !reopened
    item.reason = preview.purgeBlockedReason ?? (reopened ? '原会话已重新打开。请先恢复目录，或归档原会话后重试。'
      : purgePending ? '永久删除尚未完成，可以继续删除。'
      : occupied ? '原位置已被占用，请腾出原位置后恢复。' : '已移入回收区，可恢复或永久删除。')
    return preview
  }

  private directRetainedTarget(run: Pick<ComparisonRun, 'id'>, worktree: RetainedComparisonWorktree) {
    const {allocation, routeKey, snapshotId, cwd, path} = worktree
    if (!routeKey || !allocation?.linked?.ready || allocation.path !== path) {
      throw new ComparisonError('bad-state', '无法核实 Git 工作树的分配记录，目录会保留。')
    }
    return {allocation, cwd, snapshotId: snapshotId ?? run.id, routeKey, protectSavedChanges: true as const}
  }

  private async reconcileRetainedWorktreeDeletion(run: Pick<ComparisonRun, 'id'>, worktree: RetainedComparisonWorktree,
    save: (change: Partial<RetainedComparisonWorktree>) => Promise<unknown>) {
    const intent = worktree.directDeleteIntent!
    const {allocation} = this.directRetainedTarget(run, worktree)
    const clear = {directDeleteIntent: undefined, cleanupArchivedSessionIds: undefined}
    if (await pathExists(worktree.path)) {
      await assertReservedNamedWorktree(allocation, worktree.path, true)
      await this.restoreRetainedSessionArchives(run.id, worktree)
      await save(clear)
      return
    }
    if (await readComparisonRepositoryIdentity(allocation.linked!.repoRoot) !== allocation.linked!.repositoryIdentity ||
        (await comparisonStorageGit(allocation.linked!.repoRoot, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true}))
          .split('\0').includes('worktree ' + worktree.path)) {
      throw new ComparisonError('bad-state', 'Git 尚未确认工作树已移除，请核对目录。')
    }
    await save({...clear, purgedAt: now(), purgedBranchCommit: intent.branchCommit, directDeleteFingerprint: intent.fingerprint})
  }

  private async directRetainedProof(target: ReturnType<ComparisonService['directRetainedTarget']>, checkout: string,
    treeFingerprint: string, sessions: ComparisonCleanupPreview['items'][number]['sessions']) {
    const branch = await inspectLinkedWorktreeBranch(target.allocation, checkout)
    const fingerprint = createHash('sha256').update(JSON.stringify(['delete', treeFingerprint, branch, sessions])).digest('hex')
    return {branch, fingerprint}
  }

  private async registeredProjectPaths(): Promise<string[]> {
    return Promise.all((await this.registeredProjects())
      .flatMap(({path}) => path ? [realpath(path).catch(() => path)] : []))
  }

  private async assertDirectCheckoutUnregistered(path: string): Promise<void> {
    if ((await this.registeredProjectPaths()).some(project => within(path, project))) {
      throw new ComparisonError('in-use', '工作树是宿主登记的项目目录，会保留。')
    }
  }

  private async inspectDirectRetainedWorktree(run: Pick<ComparisonRun, 'id'>, worktree: RetainedComparisonWorktree,
    item: ComparisonCleanupPreview['items'][number],
    save: (change: Partial<RetainedComparisonWorktree>) => Promise<unknown>, review?: GitCleanupReview) {
    const allocation = worktree.allocation
    if (this.host.directWorktreeCleanupOnly && allocation?.linked?.ready && !worktree.quarantinePath && !worktree.purgedAt &&
        !worktree.directDeleteIntent && !worktree.recyclePending && !worktree.cleanupArchivedSessionIds &&
        await this.previewRecordedGitCheckout(allocation.linked.repoRoot, worktree.path, item, allocation, review)) return
    const preview = await this.inspectRetainedWorktree(run, worktree, item, save)
    if (worktree.quarantinePath) return
    item.canRemove = false
    item.fingerprint = undefined
    if (preview.dirty) throw new ComparisonError('in-use', '工作树有未提交改动或本地文件，会保留。')
    if (preview.purgeBlockedReason) throw new ComparisonError('in-use', preview.purgeBlockedReason)
    const target = this.directRetainedTarget(run, worktree)
    await this.assertDirectCheckoutUnregistered(worktree.path)
    const proof = await this.directRetainedProof(target, preview.worktreePath, preview.fingerprint, item.sessions)
    item.branch = target.allocation.branch
    item.fingerprint = proof.fingerprint
    item.canRemove = true
  }

  private async deleteDirectRetainedWorktree(run: Pick<ComparisonRun, 'id'>, worktree: RetainedComparisonWorktree,
    item: ComparisonCleanupPreview['items'][number],
    save: (change: Partial<RetainedComparisonWorktree>) => Promise<unknown>) {
    if (worktree.quarantinePath || worktree.directDeleteIntent || worktree.purgedAt) {
      throw new ComparisonError('stale-preview', '工作树状态已变化，请重新预览。')
    }
    const target = this.directRetainedTarget(run, worktree)
    if (this.host.directWorktreeCleanupOnly && target.allocation.linked?.ready) {
      const allocation = target.allocation
      const cwd = target.allocation.linked.repoRoot
      const checkoutId = gitCleanupId(worktree.path)
      await this.deleteGitProjectCheckout(cwd, checkoutId, item.fingerprint!, undefined, async proof => {
        this.assertCheckoutAllocation(proof, await readWorktreeRepositoryEvidence(proof.repository), allocation)
      })
      await save({purgedAt: now(), directoryReleased: true, directDeleteFingerprint: item.fingerprint})
      return
    }
    const tree = await inspectLinkedRoute(target)
    await this.assertDirectCheckoutUnregistered(worktree.path)
    const sessions = await this.assertRetainedWorktreeUnused(run.id, worktree, true)
    const {branch, fingerprint} = await this.directRetainedProof(target, tree.worktreePath, tree.fingerprint, sessions)
    if (tree.purgeBlockedReason || !item.canRemove || fingerprint !== item.fingerprint) {
      throw new ComparisonError('stale-preview', tree.purgeBlockedReason ?? '目录或会话状态已变化，请重新预览。')
    }
    const sessionIds = sessions.map(session => session.sessionId)
    const toArchive = sessions.filter(session => !session.archived).map(session => session.sessionId)
    const branchCommit = target.allocation.createdBranch === target.allocation.branch ? branch.commit : undefined
    const update = async (change: Partial<RetainedComparisonWorktree>) => {
      await save(change)
      Object.assign(worktree, change)
    }
    // Record only archives introduced by this deletion so an interrupted write can be reconciled.
    await update({directDeleteIntent: {fingerprint, branchCommit}, cleanupArchivedSessionIds: toArchive})
    try {
      if (toArchive.length) {
        const receipt = await this.native.archiveCandidate({...this.retainedArchiveInput(run.id, worktree), expectedSessionIds: sessionIds})
        if (!isDeepStrictEqual([...receipt.archivedSessionIds].sort(), [...toArchive].sort())) {
          await update({cleanupArchivedSessionIds: toArchive.filter(id => receipt.archivedSessionIds.includes(id))})
          throw new ComparisonError('stale-preview', '宿主归档的会话与预览不一致，请重新预览。')
        }
      }
      await removeLinkedRoute(target, {expectedFingerprint: tree.fingerprint, beforeWrite: async preview => {
        await this.assertDirectCheckoutUnregistered(worktree.path)
        const confirmed = await this.assertRetainedWorktreeUnused(run.id, worktree)
        const current = await inspectLinkedWorktreeBranch(target.allocation, preview.worktreePath)
        if (!isDeepStrictEqual(confirmed.map(session => session.sessionId), sessionIds) || !isDeepStrictEqual(current, branch)) {
          throw new ComparisonError('stale-preview', '分支或会话状态已变化，请重新预览。')
        }
      }})
    } catch (error) {
      // Leave an unresolved intent discoverable if Git or the host cannot be read yet.
      await this.reconcileRetainedWorktreeDeletion(run, worktree, update).catch(() => undefined)
      if (!worktree.purgedAt) throw error
      return
    }
    await update({purgedAt: now(), purgedBranchCommit: branchCommit, directDeleteFingerprint: fingerprint,
      directDeleteIntent: undefined, cleanupArchivedSessionIds: undefined})
  }

  private async detachedCleanupBranch(run: ComparisonRun, route: ComparisonRoute, path: string) {
    const allocation = route.allocatedWorktree
    if (!allocation?.linked?.ready) throw new ComparisonError('in-use', '无法核对受管分支，工作树会保留。')
    const branch = await inspectLinkedBranch(allocation, path, run.mergeTarget?.branch)
    return {allocation, branch, fingerprint: createHash('sha256').update(JSON.stringify(branch)).digest('hex')}
  }

  private async assertManagedBranchUnused(allocation: ComparisonWorktreeAllocation,
    excluded: {routeId?: string; worktreeId?: string}): Promise<void> {
    const db = await this.store.read()
    const used = db.runs.some(other =>
      (other.mergeTarget?.branch === allocation.branch && other.mergeTarget.repositoryIdentity === allocation.linked!.repositoryIdentity) ||
      other.routes.some(candidate => candidate.id !== excluded.routeId && candidate.allocatedWorktree?.branch === allocation.branch &&
        candidate.allocatedWorktree.linked?.repositoryIdentity === allocation.linked!.repositoryIdentity) ||
      other.retainedWorktrees?.some(worktree => worktree.id !== excluded.worktreeId && !worktree.purgedAt &&
        worktree.allocation?.branch === allocation.branch && worktree.allocation.linked?.repositoryIdentity === allocation.linked!.repositoryIdentity)) ||
      db.projectWorktrees?.some(worktree => worktree.id !== excluded.worktreeId && !worktree.purgedAt &&
        worktree.allocation?.branch === allocation.branch && worktree.allocation.linked?.repositoryIdentity === allocation.linked!.repositoryIdentity)
    if (used) throw new ComparisonError('in-use', '分支仍被其他工作台使用，会保留。')
  }

  private async assertDetachedBranchUnused(route: ComparisonRoute): Promise<void> {
    const allocation = route.allocatedWorktree!
    if (allocation.createdBranch !== allocation.branch) throw new ComparisonError('in-use', '无法核实分支的创建记录，会保留此分支。')
    await this.assertManagedBranchUnused(allocation, {routeId: route.id})
  }

  private liveDirectCleanupTarget(run: ComparisonRun, route: ComparisonRoute) {
    this.cleanupTarget(run, route)
    const allocation = route.allocatedWorktree
    if (!route.cwd || !allocation?.linked?.ready || route.workspace && route.workspace.mode !== 'create') {
      throw new ComparisonError('bad-state', '只能删除由工作台创建且能够核实归属的 Git 工作树。')
    }
    return {allocation, snapshotId: storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId ?? run.id,
      routeKey: `${route.id}-${route.attempt}`, cwd: route.cwd, protectSavedChanges: true as const}
  }

  private assertDirectCleanupArchive(run: ComparisonRun, project: boolean): void {
    if (run.workbenchArchiveRollback || run.workbenchDeletion) {
      throw new ComparisonError('busy', '组合的归档、恢复或删除尚未完成，工作树暂时保留。')
    }
    if (run.archivedAt && !project) {
      throw new ComparisonError('busy', '组合已归档。可从项目的「清理工作树」管理已移出的工作树。')
    }
  }

  private async assertDirectRouteUnused(runId: string, route: ComparisonRoute, archived: boolean,
    detached?: 'preview' | 'apply' | 'project', merged = false, previewDb?: ComparisonDatabase) {
    const db = previewDb ?? await this.store.readMetadata()
    const path = route.repoRoot!
    const overlaps = (directory: string | undefined) => directory && (within(path, directory) || within(directory, path))
    this.assertDirectCleanupArchive(db.runs.find(run => run.id === runId)!, detached === 'project')
    if (db.runs.some(run => this.overlapsRunDirectory(run, path) || run.routes.some(other =>
      !(run.id === runId && other.id === route.id) && !other.purgedAt && [other.cwd, other.repoRoot,
        other.allocatedWorktree?.path, other.quarantinePath, other.pendingWorkspace?.allocated?.path,
        other.workspaceTransition?.allocated?.path, other.workspaceTransition?.destinationCwd,
        other.implementationPreparation?.allocated?.path].some(overlaps)) ||
      run.retainedWorktrees?.some(old => !old.purgedAt && [old.path, old.quarantinePath].some(overlaps))) ||
      db.projectWorktrees?.some(old => !old.purgedAt && [old.path, old.quarantinePath].some(overlaps))) {
      throw new ComparisonError('in-use', '工作树仍被其他窗口、目录或项目记录引用，会保留。')
    }
    await this.assertDirectCheckoutUnregistered(path)
    const sessions = await this.assertCleanupSafe(runId, route.id, archived, false, undefined, detached, merged)
    if (sessions.some(session => this.broadcastAdmissionPending(session.sessionId) ||
        db.runs.some(run => run.id !== runId && runReferencesSession(run, session.sessionId)))) {
      throw new ComparisonError('in-use', '其他工作台仍引用这些会话，或会话正在排队。')
    }
    return sessions
  }

  private async inspectDirectCleanupRoute(run: ComparisonRun, route: ComparisonRoute, item: ComparisonCleanupPreview['items'][number],
    proofs: Map<string, DirectRouteProof>, detached?: 'preview' | 'project', merged = false) {
    if (route.cleanedAt) throw new ComparisonError('bad-state', '此前的清理尚待核对，请保留目录。')
    const target = this.liveDirectCleanupTarget(run, route)
    const working = await inspectLinkedRoute(target)
    Object.assign(item, {bytes: working.bytes, files: working.files, dirty: working.dirty, branch: target.allocation.branch})
    if (working.dirty) throw new ComparisonError('in-use', '工作树有未提交改动或本地文件，会保留。')
    if (working.purgeBlockedReason) throw new ComparisonError('in-use', working.purgeBlockedReason)
    const {allocation} = target
    const branch = await inspectLinkedWorktreeBranch(allocation, working.worktreePath)
    await this.assertManagedBranchUnused(allocation, {routeId: route.id})
    await assertManagedRouteUnused(working.wrapperPath)
    item.sessions = await this.assertDirectRouteUnused(run.id, route, false, detached, merged)
    const branchCommit = allocation.createdBranch === allocation.branch ? branch.commit : undefined
    proofs.set(route.id, {worktree: working.fingerprint, branch, branchCommit})
    item.fingerprint = createHash('sha256').update(JSON.stringify([
      'delete-worktree', run.id, route.id, working.fingerprint, branch, item.sessions,
    ])).digest('hex')
    item.canRemove = true
  }

  private async buildCleanupPreview(id: string, worktreeId?: string, scope?: {routeIds: ReadonlySet<string>;
    proof?: Map<string, {worktree: string; branch: string}>},
    direct?: {proofs: Map<string, DirectRouteProof>; git?: Set<string>; selected?: ReadonlySet<string>; project: boolean;
      review?: GitCleanupReview}): Promise<ComparisonCleanupPreview> {
    const read = () => direct ? this.readRunMetadata(id) : this.read(id)
    const view = direct ? 'workbench' : undefined
    const review: GitCleanupReview = direct?.review ?? new Map()
    let run = await read()
    if (scope && (!run.nativeWorkbench || [...scope.routeIds].some(routeId => !run.routes.some(route => route.id === routeId)))) {
      throw new ComparisonError('bad-state', '所选窗口已变化，请重新核对。')
    }
    const items: ComparisonCleanupPreview['items'] = []
    for (let route of worktreeId ? [] : run.routes) {
      if (scope ? !scope.routeIds.has(route.id) : (!direct && route.detachedAt && !route.quarantinePath && !route.detachedCleanupFingerprint)) continue
      if (direct?.selected && !direct.selected.has(directCleanupKey({routeId: route.id}))) continue
      if (direct && route.directDeleteIntent && (!direct.project ||
          (route.detachedAt && !run.workbenchArchiveRollback && !run.workbenchDeletion))) {
        await this.reconcileDirectDelete(id, route.id).catch(() => undefined)
        run = await read()
        route = run.routes.find(candidate => candidate.id === route.id)!
      }
      const item: ComparisonCleanupPreview['items'][number] = {routeId: route.id, sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? '', bytes: 0, files: 0, dirty: false, canRemove: false,
        quarantinePath: route.quarantinePath, purgedAt: route.purgedAt, canRestore: false, canPurge: false}
      if (scope || route.detachedCleanupFingerprint) item.branch = route.allocatedWorktree?.branch ?? route.branch
      try {
        if (route.purgedAt) throw new Error(route.cleanupBranchNotice ?? '目录已永久删除，已保存的结果仍可查看。')
        if (direct?.project && !route.quarantinePath) {
          if (!route.detachedAt) throw new ComparisonError('bad-state', '工作树仍在组合中，会保留。')
          this.assertDirectCleanupArchive(run, true)
        }
        const detached = direct?.project ? 'project' : scope || route.detachedAt ? 'preview' : undefined
        if (route.directDeleteIntent) throw new Error('上次删除的状态待核对，请先刷新工作台。')
        if (direct && this.host.directWorktreeCleanupOnly && run.nativeWorkbench && !route.quarantinePath &&
            !route.cleanupArchivedSessionIds && !route.cleanedAt && route.repoRoot) {
          this.assertDirectCleanupArchive(run, direct.project)
          if (route.releasedWorktree) throw new Error('工作树目录已删除，继续会话时可以重建。')
          if (isNativeMainline(run, route)) throw new Error('原项目目录会保留。')
          if (await this.previewRecordedGitCheckout(run.sourceCwd, route.repoRoot, item, undefined, review)) {
            direct.git?.add(route.id)
            items.push(item)
            continue
          }
        }
        const target = this.cleanupTarget(run, route)
        const quarantinedWorktree = route.quarantinePath && (route.allocatedWorktree?.linked
          ? join(route.quarantinePath, basename(route.repoRoot!)) : route.quarantinePath)
        if (route.purgeIntent && route.quarantinePath === route.purgeIntent.quarantinePath) {
          const missing = await lstat(quarantinedWorktree!).then(() => false, error => {
            if (error.code === 'ENOENT') return true
            throw error
          })
          const originalMissing = await lstat(route.repoRoot!).then(() => false, error => {
            if (error.code === 'ENOENT') return true
            throw error
          })
          if (missing && originalMissing) {
            const purgedAt = now()
            const branch = route.purgeIntent.deleteBranch
            const linked = route.allocatedWorktree?.linked
            let cleanupBranchNotice: string | undefined
            if (branch && linked) {
              const retained = await (async () => {
                if (await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) return undefined
                const ref = 'refs/heads/' + branch
                const refs = await comparisonStorageGit(linked.repoRoot, ['for-each-ref', '--format=%(refname)', '--', ref])
                return refs.split('\n').includes(ref)
              })().catch(() => undefined)
              cleanupBranchNotice = retained === undefined ? `目录已永久删除。无法核对分支 ${branch} 的状态。`
                : retained ? `目录已永久删除，分支 ${branch} 仍保留。` : `目录已永久删除，分支 ${branch} 已不存在。`
            }
            await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
              saved.purgedAt = purgedAt; saved.purgedBranchCommit = branch ? undefined : route.purgeIntent?.branchCommit;
              saved.purgeIntent = undefined; saved.cleanupBranchNotice = cleanupBranchNotice}, false, view)
            item.purgedAt = purgedAt
            throw new Error(cleanupBranchNotice ?? '目录已永久删除，已保存的结果仍可查看。')
          }
        }
        if (quarantinedWorktree && !await lstat(quarantinedWorktree).then(() => true, error => {
          if (error.code === 'ENOENT') return false
          throw error
        })) {
          const restored = await target.inspect()
          if (restored.cwd !== route.cwd || restored.worktreePath !== route.repoRoot) throw new Error('恢复目录与窗口记录不一致。')
          await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: route.cleanupArchivedSessionIds})
          run = await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
            saved.cleanedAt = undefined; saved.quarantinePath = undefined; saved.purgeIntent = undefined;
            saved.cleanupArchivedSessionIds = undefined; saved.detachedCleanupFingerprint = undefined}, false, view)
          route.cleanedAt = undefined; route.quarantinePath = undefined; item.quarantinePath = undefined
          route.detachedCleanupFingerprint = undefined
        }
        let recovered: Awaited<ReturnType<typeof target.findQuarantine>>
        if (!route.quarantinePath && (!scope || route.detachedAt)) {
          recovered = await target.findQuarantine()
          if (recovered) {
            const quarantinePath = recovered.quarantinePath
            run = await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
              saved.cleanedAt = saved.cleanedAt ?? now(); saved.quarantinePath = quarantinePath}, false, view)
            route.cleanedAt = run.routes.find(candidate => candidate.id === route.id)!.cleanedAt
            route.quarantinePath = quarantinePath
            item.quarantinePath = quarantinePath
          }
        }
        if (direct && !route.quarantinePath && !route.cleanupArchivedSessionIds) {
          await this.inspectDirectCleanupRoute(run, route, item, direct.proofs, detached)
          items.push(item)
          continue
        }
        const preview = recovered ?? await target.inspect(route.quarantinePath)
        Object.assign(item, {bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint})
        const purgePending = 'purgePending' in preview && preview.purgePending === true
        if (purgePending) item.purgePending = true
        if (preview.worktreePath !== (route.quarantinePath ? join(route.quarantinePath, basename(route.repoRoot!)) : route.repoRoot) ||
            relative(preview.worktreePath, preview.cwd) !== relative(route.repoRoot!, route.cwd!)) throw new Error('目录与窗口记录不一致。')
        if (!route.quarantinePath && route.cleanupArchivedSessionIds) {
          if (scope && !route.detachedAt) throw new Error('上次回收的状态待核对，请先刷新工作台。')
          await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: route.cleanupArchivedSessionIds})
          run = await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
            saved.cleanupArchivedSessionIds = undefined; saved.detachedCleanupFingerprint = undefined}, false, view)
          route.cleanupArchivedSessionIds = undefined
          route.detachedCleanupFingerprint = undefined
        }
        await assertManagedRouteUnused(preview.wrapperPath)
        if (route.cleanedAt) {
          item.sessions = await this.assertCleanupSafe(id, route.id, true, true)
          item.canRestore = !purgePending
          await this.assertCleanupSafe(id, route.id, true, false, undefined, route.detachedCleanupFingerprint ? 'apply' : undefined)
          const blocked = 'purgeBlockedReason' in preview && typeof preview.purgeBlockedReason === 'string' ? preview.purgeBlockedReason : undefined
          item.reason = blocked ?? (purgePending ? '永久删除尚未完成，可以继续删除。' : '已移入回收区，可恢复或永久删除。')
          item.canPurge = !blocked
          if (item.canPurge && route.detachedCleanupFingerprint) {
            try {
              const {branch, fingerprint} = await this.detachedCleanupBranch(run, route, preview.worktreePath)
              if (!branch.retainedRef) throw new Error('无法核对可保留提交的本地分支。')
              await this.assertDetachedBranchUnused(route)
              item.canDeleteBranch = true
              item.branchFingerprint = fingerprint
            } catch (error) { item.branchReason = message(error) }
          }
        } else if (direct) {
          await this.inspectDirectCleanupRoute(run, route, item, direct.proofs, detached)
        } else if (scope) {
          if (preview.dirty) throw new Error('工作树有未提交改动或本地文件，会保留。')
          if ('purgeBlockedReason' in preview && preview.purgeBlockedReason) throw new Error(String(preview.purgeBlockedReason))
          const branch = await this.detachedCleanupBranch(run, route, preview.worktreePath)
          item.sessions = await this.assertCleanupSafe(id, route.id, false, false, undefined, 'preview')
          scope.proof?.set(route.id, {worktree: preview.fingerprint, branch: branch.fingerprint})
          item.fingerprint = createHash('sha256').update(JSON.stringify([id, route.id, preview.fingerprint, branch.fingerprint, item.sessions])).digest('hex')
          item.canRemove = true
        } else {
          if (!route.detachedAt) {
            item.sessions = await this.assertCleanupSafe(id, route.id)
            item.canRemove = true
          }
        }
      } catch (error) { item.reason = message(error) }
      items.push(item)
    }
    if (scope) return {items, fingerprint: createHash('sha256').update(JSON.stringify([id, items])).digest('hex')}
    run = await this.upgradePreviousWorktrees(run)
    for (const worktree of run.retainedWorktrees ?? []) {
      if (worktreeId && worktree.id !== worktreeId) continue
      if (direct?.selected && !direct.selected.has(directCleanupKey({routeId: worktree.routeId, worktreeId: worktree.id}))) continue
      const item: ComparisonCleanupPreview['items'][number] = {worktreeId: worktree.id, routeId: worktree.routeId,
        sessionId: worktree.sessionId, title: worktree.title, generatedTitle: worktree.generatedTitle,
        path: worktree.path, bytes: 0, files: 0, dirty: false,
        canRemove: false, quarantinePath: worktree.quarantinePath, purgedAt: worktree.purgedAt}
      try {
        if (direct) {
          if (!worktree.quarantinePath && !worktree.purgedAt) this.assertDirectCleanupArchive(run, direct.project)
          await this.inspectDirectRetainedWorktree(run, worktree, item,
            change => this.mutate(id, saved => this.updateRetainedWorktree(saved, worktree.id, change), false, view), review)
        } else await this.inspectRetainedWorktree(run, worktree, item)
      }
      catch (error) { item.reason = message(error) }
      items.push(item)
    }
    const seen = new Set<string>()
    for (const route of worktreeId || direct?.selected ? [] : run.routes) {
      for (const previous of route.previousManagedWorktrees ?? []) {
        if (seen.has(previous) || run.routes.some(candidate => candidate.repoRoot === previous) || !await pathExists(previous)) continue
        seen.add(previous)
        items.push({routeId: route.id, sessionId: route.sessionId, title: `${route.title} · 旧工作树`, path: previous,
          generatedTitle: {suffix: 'old-worktree', base: route.generatedTitle},
          bytes: 0, files: 0, dirty: false, canRemove: false, reason: '旧记录只有路径，无法验证工作树归属。请在原位置核对目录。'})
      }
    }
    if (worktreeId && !items.length) throw new ComparisonError('not-found', '找不到这棵旧工作树。', 404)
    return {items, ...(worktreeId ? {worktreeId} : {}),
      fingerprint: createHash('sha256').update(JSON.stringify([id, worktreeId, items])).digest('hex')}
  }

  async cleanupDetached(id: string, selected: unknown, requested: unknown): Promise<ComparisonRun> {
    const routeIds = this.detachedCleanupIds(selected)
    if (!Array.isArray(requested) || requested.length !== routeIds.size || requested.some(item => !item ||
        typeof item !== 'object' || !routeIds.has(item.routeId) || typeof item.fingerprint !== 'string' ||
        !/^[a-f0-9]{64}$/.test(item.fingerprint)) || new Set(requested.map(item => item.routeId)).size !== routeIds.size) {
      throw new ComparisonError('bad-request', '请选择并核对本次要回收的工作树。')
    }
    const approved = new Map<string, string>(requested.map(item => [item.routeId, item.fingerprint]))
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      const run = await this.read(id)
      if ([...routeIds].some(routeId => !run.routes.find(route => route.id === routeId)?.detachedAt)) {
        throw new ComparisonError('bad-state', '请先将所选窗口移出组合。')
      }
      const worktreeProofs = new Map<string, {worktree: string; branch: string}>()
      const preview = await this.buildCleanupPreview(id, undefined, {routeIds, proof: worktreeProofs})
      const checked = await this.read(id)
      const pending = preview.items.filter(item => {
        const route = checked.routes.find(candidate => candidate.id === item.routeId)!
        return !(route.detachedCleanupFingerprint === approved.get(item.routeId) && route.quarantinePath && !route.purgedAt)
      })
      const changed = pending.find(item => !item.canRemove || item.fingerprint !== approved.get(item.routeId) || !worktreeProofs.has(item.routeId))
      if (changed) throw new ComparisonError('stale-preview', changed.reason ?? '目录或任务状态已变化，请重新预览。')
      for (const item of pending) await this.recycleRoute(id, item, worktreeProofs.get(item.routeId))
      return this.read(id)
    }))
  }

  async deleteDirectCleanup(id: string, requested: unknown, selected?: unknown, project = false): Promise<ComparisonRun> {
    const routeIds = selected === undefined ? undefined : this.detachedCleanupIds(selected)
    if (!Array.isArray(requested) || !requested.length) {
      throw new ComparisonError('bad-request', '请选择要永久删除的工作树。')
    }
    const approvals = new Map<string, DirectCleanupSelection>()
    for (const item of requested) {
      if (!item || typeof item !== 'object' || typeof item.routeId !== 'string' || !item.routeId ||
          (item.worktreeId !== undefined && (typeof item.worktreeId !== 'string' || !item.worktreeId)) ||
          (routeIds && (item.worktreeId || !routeIds.has(item.routeId))) ||
          typeof item.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(item.fingerprint)) {
        throw new ComparisonError('bad-request', '请选择并核对本次要永久删除的工作树。')
      }
      const key = directCleanupKey(item)
      if (approvals.has(key)) throw new ComparisonError('bad-request', '同一工作树只能选择一次。')
      approvals.set(key, item)
    }
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      const run = await this.readRunMetadata(id)
      if (routeIds && [...routeIds].some(routeId => !run.routes.find(route => route.id === routeId)?.detachedAt)) {
        throw new ComparisonError('bad-state', '请先将所选窗口移出组合。')
      }
      const proofs = new Map<string, DirectRouteProof>()
      const git = new Set<string>()
      const {items} = await this.buildCleanupPreview(id, undefined, routeIds && {routeIds},
        {proofs, git, selected: new Set(approvals.keys()), project})
      const latest = await this.readRunMetadata(id)
      const pending: ComparisonCleanupPreview['items'] = []
      for (const [key, approval] of approvals) {
        const record = approval.worktreeId ? latest.retainedWorktrees?.find(old => old.id === approval.worktreeId && old.routeId === approval.routeId)
          : latest.routes.find(route => route.id === approval.routeId)
        if (record?.purgedAt && record.directDeleteFingerprint === approval.fingerprint) continue
        const route = !approval.worktreeId && latest.routes.find(candidate => candidate.id === approval.routeId)
        if (route && route.releasedWorktree?.fingerprint === approval.fingerprint && !route.releasedWorktree.pending) continue
        const item = items.find(candidate => directCleanupKey(candidate) === key)
        if (!item?.canRemove || item.fingerprint !== approval.fingerprint ||
            (!item.worktreeId && !proofs.has(item.routeId) && !git.has(item.routeId))) {
          throw new ComparisonError('stale-preview', item?.reason ?? '工作树或会话状态已变化，请重新核对。')
        }
        pending.push(item)
      }
      for (const item of pending) {
        const current = await this.readRunMetadata(id)
        if (item.worktreeId) {
          this.assertDirectCleanupArchive(current, project)
          const old = current.retainedWorktrees!.find(worktree => worktree.id === item.worktreeId)!
          await this.deleteDirectRetainedWorktree(current, old, item,
            change => this.mutate(id, saved => this.updateRetainedWorktree(saved, old.id, change), false, 'workbench'))
        } else if (git.has(item.routeId)) {
          await this.deleteGitProjectCheckout(current.sourceCwd, gitCleanupId(item.path), item.fingerprint!)
        } else {
          await this.deleteDirectCleanupRoute(current, item, proofs.get(item.routeId)!, project)
        }
      }
      return this.read(id, undefined, false)
    }))
  }

  private async deleteDirectCleanupRoute(run: ComparisonRun, item: ComparisonCleanupPreview['items'][number], proof: DirectRouteProof,
    project = false, verifyMerged?: (path: string) => Promise<void>) {
    const route = run.routes.find(candidate => candidate.id === item.routeId)!
    const target = this.liveDirectCleanupTarget(run, route)
    const detached = project ? 'project' : route.detachedAt ? 'apply' : undefined
    const sessions = await this.assertDirectRouteUnused(run.id, route, false, detached, Boolean(verifyMerged))
    if (!isDeepStrictEqual(sessions, item.sessions)) {
      throw new ComparisonError('stale-preview', '子会话或归档状态已变化，请重新核对。')
    }
    const sessionIds = sessions.map(session => session.sessionId)
    const toArchive = sessions.filter(session => !session.archived).map(session => session.sessionId)
    const archive = {sessionId: route.sessionId, cwd: target.cwd, runId: run.id}
    const save = (change: Partial<ComparisonRoute>) => this.mutate(run.id, saved => {
      Object.assign(saved.routes.find(candidate => candidate.id === route.id)!, change)
    }, false, 'workbench')
    await save({cleanupArchivedSessionIds: toArchive, directDeleteIntent: {
      path: target.allocation.path, fingerprint: item.fingerprint, branchCommit: proof.branchCommit,
    }})
    try {
      if (toArchive.length) {
        const {archivedSessionIds} = await this.native.archiveCandidate({...archive, expectedSessionIds: sessionIds})
        if (!isDeepStrictEqual([...archivedSessionIds].sort(), [...toArchive].sort())) {
          await save({cleanupArchivedSessionIds: toArchive.filter(sessionId => archivedSessionIds.includes(sessionId))})
          throw new ComparisonError('stale-preview', '宿主归档的会话与预览不一致，请重新核对。')
        }
      }
      await removeLinkedRoute(target, {expectedFingerprint: proof.worktree, beforeWrite: async working => {
        const final = await this.assertDirectRouteUnused(run.id, route, true, detached, Boolean(verifyMerged))
        const branch = await inspectLinkedWorktreeBranch(target.allocation, working.worktreePath)
        if (!isDeepStrictEqual(final.map(session => session.sessionId), sessionIds) || !isDeepStrictEqual(branch, proof.branch)) {
          throw new ComparisonError('stale-preview', '子会话或分支已变化，请重新核对。')
        }
        await this.assertManagedBranchUnused(target.allocation, {routeId: route.id})
        await verifyMerged?.(working.worktreePath)
      }})
      await this.finishDirectDelete(run.id, route.id)
    } catch (error) {
      await this.reconcileDirectDelete(run.id, route.id).catch(() => undefined)
      const saved = (await this.readRunMetadata(run.id)).routes.find(candidate => candidate.id === route.id)
      if (saved?.directDeleteFingerprint !== item.fingerprint || !saved?.purgedAt) throw error
    }
  }

  private async recycleRoute(id: string, item: ComparisonCleanupPreview['items'][number], detachedProof?: {worktree: string; branch: string}) {
    const run = await this.read(id)
    const route = run.routes.find(value => value.id === item.routeId)!
    const detached = detachedProof ? 'apply' : undefined
    const sessions = await this.assertCleanupSafe(id, route.id, false, false, undefined, detached)
    if (!isDeepStrictEqual(sessions, item.sessions)) throw new ComparisonError('stale-preview', '子会话或归档状态已变化，请重新预览。')
    const sessionIds = sessions.map(session => session.sessionId)
    const archivedSessionIds = [...new Set([...(route.cleanupArchivedSessionIds ?? []), ...sessions.filter(session => !session.archived).map(session => session.sessionId)])]
    const target = this.cleanupTarget(run, route)
    const update = (attributes: Partial<ComparisonRoute>) => this.mutate(id, value => {
      Object.assign(value.routes.find(candidate => candidate.id === route.id)!, attributes)
    })
    // Persist the inverse before changing native archive state, including recovery from an interrupted attempt.
    await update({cleanupArchivedSessionIds: archivedSessionIds,
      ...(detached ? {detachedCleanupFingerprint: item.fingerprint} : {})})
    let moved = false
    let archiveInverse = archivedSessionIds
    try {
      const receipt = await this.native.archiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id,
        ...(detached ? {expectedSessionIds: sessionIds} : {})})
      if (detached && !isDeepStrictEqual([...receipt.archivedSessionIds].sort(), [...archivedSessionIds].sort())) {
        archiveInverse = archivedSessionIds.filter(sessionId => receipt.archivedSessionIds.includes(sessionId))
        await update({cleanupArchivedSessionIds: archiveInverse})
        throw new ComparisonError('stale-preview', '宿主归档的会话与预览不一致，请重新预览。')
      }
      const result = await target.recycle({expectedFingerprint: detachedProof?.worktree ?? item.fingerprint!,
        beforeWrite: async preview => {
          const final = await this.assertCleanupSafe(id, route.id, true, false, undefined, detached)
          if (!isDeepStrictEqual(final.map(session => session.sessionId), sessionIds)) {
            throw new ComparisonError('stale-preview', '子会话已变化，请重新预览。')
          }
          if (detachedProof && (await this.detachedCleanupBranch(run, route, preview.worktreePath)).fingerprint !== detachedProof.branch) {
            throw new ComparisonError('stale-preview', '主线或工作树分支已变化，请重新预览。')
          }
        }})
      moved = true
      await update({cleanedAt: now(), quarantinePath: result.quarantinePath})
    } catch (error) {
      if (!moved && (!detached || await pathExists(route.repoRoot!).catch(() => false))) {
        try {
          await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: archiveInverse})
          await update({cleanupArchivedSessionIds: undefined, detachedCleanupFingerprint: undefined})
        } catch { /* Keep the inverse journal for a later recovery attempt. */ }
      }
      throw error
    }
  }

  private async recycleRetainedWorktree(id: string, old: RetainedComparisonWorktree, item: ComparisonCleanupPreview['items'][number],
    save: (change: Partial<RetainedComparisonWorktree>) => Promise<unknown>) {
    const target = this.retainedCleanupTarget({id}, old)
    const sessions = await this.assertRetainedWorktreeUnused(id, old, true)
    if (!isDeepStrictEqual(sessions, item.sessions)) {
      throw new ComparisonError('stale-preview', '原会话或归档状态已变化，请重新预览。')
    }
    const toArchive = sessions.filter(session => !session.archived).map(session => session.sessionId)
    await save({recyclePending: true, cleanupArchivedSessionIds: toArchive.length ? toArchive : undefined})
    if (toArchive.length) {
      const {archivedSessionIds} = await this.native.archiveCandidate({...this.retainedArchiveInput(id, old),
        expectedSessionIds: sessions.map(session => session.sessionId)})
      const confirmed = toArchive.filter(sessionId => archivedSessionIds.includes(sessionId))
      if (confirmed.length !== toArchive.length) await save({cleanupArchivedSessionIds: confirmed.length ? confirmed : undefined})
      if (archivedSessionIds.length !== confirmed.length) {
        throw new ComparisonError('stale-preview', '宿主归档的会话与预览不一致，请重新预览。')
      }
    }
    const result = await target.recycle({expectedFingerprint: item.fingerprint!, beforeWrite: async () => {
      const final = await this.assertRetainedWorktreeUnused(id, old)
      if (!isDeepStrictEqual(final.map(session => session.sessionId), sessions.map(session => session.sessionId))) {
        throw new ComparisonError('stale-preview', '原会话或子任务已变化，请重新预览。')
      }
    }})
    await save({quarantinePath: result.quarantinePath, recyclePending: undefined})
  }

  async cleanup(id: string, fingerprint: string, worktreeId?: string): Promise<ComparisonRun> {
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      const preview = await this.buildCleanupPreview(id, worktreeId)
      if (preview.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', '目录或任务状态已变化，请重新预览。')
      const eligible = preview.items.filter(item => item.canRemove)
      if (!eligible.length) throw new ComparisonError('bad-state', '没有可安全回收的工作树。')
      for (const item of eligible) {
        const run = await this.read(id)
        if (item.worktreeId) {
          const old = run.retainedWorktrees!.find(worktree => worktree.id === item.worktreeId)!
          await this.recycleRetainedWorktree(id, old, item,
            change => this.mutate(id, saved => this.updateRetainedWorktree(saved, old.id, change)))
          continue
        }
        await this.recycleRoute(id, item)
      }
      return this.read(id)
    }))
  }

  private async changeRecycledWorktree(id: string, routeId: string, worktreeId: string, fingerprint: string | undefined,
    purge: boolean, pendingOnly = false): Promise<ComparisonRun> {
    const {items: [item]} = await this.buildCleanupPreview(id, worktreeId)
    if (item.routeId !== routeId || !item.quarantinePath || (purge ? !item.canPurge : !item.canRestore)) {
      throw new ComparisonError('bad-state', item.reason ?? '此旧工作树暂时无法操作。')
    }
    if (!fingerprint || item.fingerprint !== fingerprint) {
      throw new ComparisonError('stale-preview', '回收区内容已变化，请重新预览。')
    }
    const run = await this.read(id)
    const old = run.retainedWorktrees!.find(worktree => worktree.id === worktreeId)!
    if (pendingOnly && (!item.purgePending || !old.purgeIntent)) {
      throw new ComparisonError('bad-state', '旧版工作树目录已保留。')
    }
    const target = this.retainedCleanupTarget(run, old)
    const quarantinePath = item.quarantinePath
    const save = (change: Partial<RetainedComparisonWorktree>) => this.mutate(id, saved => this.updateRetainedWorktree(saved, worktreeId, change))
    const guard = {expectedFingerprint: fingerprint,
      beforeWrite: async () => {await this.assertRetainedWorktreeUnused(id, old, !purge)}}
    if (purge) {
      if (old.purgeIntent && (old.purgeIntent.quarantinePath !== quarantinePath || old.purgeIntent.fingerprint !== fingerprint)) {
        throw new ComparisonError('stale-preview', '永久删除记录与当前目录不一致，请重新核对。')
      }
      const branchCommit = old.allocation && await this.ownedPurgeBranchCommit(old.allocation, join(quarantinePath, basename(old.path)))
      await save({purgeIntent: {quarantinePath, fingerprint, startedAt: now(), branchCommit}})
      await target.purge(quarantinePath, guard)
      return save({purgedAt: now(), purgedBranchCommit: branchCommit, purgeIntent: undefined, cleanupArchivedSessionIds: undefined})
    }
    await save({purgeIntent: undefined})
    await target.restore(quarantinePath, guard)
    await this.restoreRetainedSessionArchives(id, old)
    return save({quarantinePath: undefined, cleanupArchivedSessionIds: undefined})
  }

  private async nativeWorktreeRecoveries(sessionId: string): Promise<NativeWorktreeRecovery[]> {
    const db = await this.store.read()
    const matches = new Map<string, NativeWorktreeRecovery>()
    const add = (owner: string, target: NativeWorktreeRecovery) => {
      if (!target.archivedSessionIds?.includes(sessionId) &&
          !(owner === sessionId && target.quarantinePath && !target.archivedSessionIds)) return
      const key = target.quarantinePath ?? target.path
      if (!matches.has(key) || target.ready) matches.set(key, target)
    }
    for (const run of db.runs) {
      for (const route of run.routes) {
        if (route.purgedAt || !route.repoRoot || !route.cwd || (!route.quarantinePath && !route.cleanupArchivedSessionIds?.length)) continue
        add(route.sessionId, {runId: run.id, routeId: route.id, path: route.repoRoot, cwd: route.cwd,
          quarantinePath: route.quarantinePath, archivedSessionIds: route.cleanupArchivedSessionIds, linked: Boolean(route.allocatedWorktree?.linked),
          ready: !run.workbenchDeletion && Boolean(route.quarantinePath && !route.purgeIntent),
          inspect: path => this.cleanupTarget(run, route).inspect(path)})
      }
      for (const worktree of run.retainedWorktrees ?? []) {
        if (worktree.purgedAt || (!worktree.quarantinePath && !worktree.cleanupArchivedSessionIds?.length)) continue
        add(worktree.sessionId, {runId: run.id, routeId: worktree.routeId, worktreeId: worktree.id, path: worktree.path, cwd: worktree.cwd,
          quarantinePath: worktree.quarantinePath, archivedSessionIds: worktree.cleanupArchivedSessionIds, linked: Boolean(worktree.allocation?.linked),
          ready: !run.workbenchDeletion && Boolean(worktree.quarantinePath && !worktree.purgeIntent),
          inspect: path => this.retainedCleanupTarget(run, worktree).inspect(path)})
      }
    }
    for (const worktree of db.projectWorktrees ?? []) {
      if (worktree.purgedAt || (!worktree.quarantinePath && !worktree.cleanupArchivedSessionIds?.length)) continue
      add(worktree.sessionId, {runId: worktree.runId, routeId: worktree.routeId, worktreeId: worktree.id, projectCwd: worktree.projectCwd,
        path: worktree.path, cwd: worktree.cwd, quarantinePath: worktree.quarantinePath, archivedSessionIds: worktree.cleanupArchivedSessionIds,
        linked: Boolean(worktree.allocation?.linked), ready: Boolean(worktree.quarantinePath && !worktree.purgeIntent),
        inspect: path => this.retainedCleanupTarget({id: worktree.runId}, worktree).inspect(path)})
    }
    return [...matches.values()]
  }

  private nativeWorktreeRecoveryKey(target: NativeWorktreeRecovery): string {
    return createHash('sha256').update(JSON.stringify([target.runId, target.routeId, target.worktreeId, target.projectCwd,
      target.quarantinePath, target.archivedSessionIds])).digest('hex')
  }

  async previewNativeWorktreeRecovery(sessionId: string): Promise<{recoveryKey?: string}> {
    const [target, another] = await this.nativeWorktreeRecoveries(sessionId)
    return target?.ready && !another && target.archivedSessionIds?.includes(sessionId)
      ? {recoveryKey: this.nativeWorktreeRecoveryKey(target)} : {}
  }

  async restoreNativeWorktree(sessionId: string, recoveryKey: string): Promise<{restored: true}> {
    const [target, another] = await this.nativeWorktreeRecoveries(sessionId)
    if (!target?.ready || another || !target.archivedSessionIds?.includes(sessionId) ||
        this.nativeWorktreeRecoveryKey(target) !== recoveryKey) {
      throw new ComparisonError('stale-preview', '工作树或会话的归档状态已变化，请重新打开菜单核对。')
    }
    if (target.projectCwd && target.worktreeId) {
      await this.changeProjectWorktree(target.projectCwd, target.worktreeId, undefined, 'restore')
    } else {
      await this.restoreCleaned(target.runId, target.routeId, undefined, target.worktreeId)
    }
    return {restored: true}
  }

  /** DSH dispatches this inside its registry write queue. Only read state and filesystem here. */
  async guardNativeWorktreeUnarchive(sessionId: string): Promise<void> {
    for (const target of await this.nativeWorktreeRecoveries(sessionId)) {
      const quarantineCheckout = target.quarantinePath &&
        (target.linked ? join(target.quarantinePath, basename(target.path)) : target.quarantinePath)
      const current = (!quarantineCheckout || !await pathExists(quarantineCheckout)) &&
        await target.inspect().catch(() => undefined)
      if (!current || current.worktreePath !== target.path || current.cwd !== target.cwd) {
        throw new ComparisonError('worktree-recycled', '此会话的工作树还在回收区，请选择「恢复会话和工作树」。', 409)
      }
    }
  }

  async restoreCleaned(id: string, routeId: string, fingerprint?: string, worktreeId?: string): Promise<ComparisonRun> {
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      if (worktreeId) return this.changeRecycledWorktree(id, routeId, worktreeId, fingerprint, false)
      const run = await this.read(id); const route = run.routes.find(value => value.id === routeId)
      if (!route?.quarantinePath || route.purgedAt) throw new ComparisonError('bad-state', '此窗口不在回收区。')
      const target = this.cleanupTarget(run, route)
      const quarantineCheckout = route.allocatedWorktree?.linked ? join(route.quarantinePath, basename(route.repoRoot!)) : route.quarantinePath
      if (await pathExists(quarantineCheckout)) {
        const preview = await target.inspect(route.quarantinePath)
        if ('purgePending' in preview && preview.purgePending) throw new ComparisonError('bad-state', '永久删除已开始，目录已不完整。请继续删除。')
        if (fingerprint && fingerprint !== preview.fingerprint) throw new ComparisonError('stale-preview', '回收区内容已变化，请重新预览。')
        await this.mutate(id, value => {value.routes.find(candidate => candidate.id === routeId)!.purgeIntent = undefined})
        await target.restore(route.quarantinePath, {expectedFingerprint: preview.fingerprint,
          beforeWrite: async () => {await this.assertCleanupSafe(id, route.id, true, true)}})
      } else {
        if (route.purgeIntent) throw new ComparisonError('bad-state', '永久删除已经开始，请刷新清理列表。')
        // A previous attempt may have moved the directory before DSH rejected or timed out during restoration.
        const restored = await target.inspect()
        if (restored.cwd !== route.cwd || restored.worktreePath !== route.repoRoot) {
          throw new ComparisonError('stale-preview', '恢复目录与窗口记录不一致。')
        }
        await this.assertCleanupSafe(id, route.id, true, true)
      }
      await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: route.cleanupArchivedSessionIds})
      return this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === routeId)!;
        saved.cleanedAt = undefined; saved.quarantinePath = undefined; saved.purgeIntent = undefined;
        saved.cleanupArchivedSessionIds = undefined; saved.detachedCleanupFingerprint = undefined})
    }))
  }

  async purgeCleaned(id: string, routeId: string, fingerprint: string, worktreeId?: string,
    branchFingerprint?: string, pendingOnly = false): Promise<ComparisonRun> {
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      if (worktreeId && !branchFingerprint) return this.changeRecycledWorktree(id, routeId, worktreeId, fingerprint, true, pendingOnly)
      const run = await this.read(id); const route = run.routes.find(value => value.id === routeId)
      if (!route?.quarantinePath || route.purgedAt) throw new ComparisonError('bad-state', '此窗口不在回收区。')
      const detached = route.detachedCleanupFingerprint ? 'apply' : undefined
      if (branchFingerprint && (worktreeId || !detached)) throw new ComparisonError('bad-state', '此分支需要保留。')
      const target = this.cleanupTarget(run, route)
      const inspected = await target.inspect(route.quarantinePath)
      if (pendingOnly && (!('purgePending' in inspected) || !inspected.purgePending || !route.purgeIntent)) {
        throw new ComparisonError('bad-state', '旧版工作树目录已保留。')
      }
      if ('purgeBlockedReason' in inspected && typeof inspected.purgeBlockedReason === 'string') {
        throw new ComparisonError('in-use', inspected.purgeBlockedReason)
      }
      if (route.purgeIntent?.quarantinePath === route.quarantinePath && route.purgeIntent.fingerprint !== inspected.fingerprint) {
        throw new ComparisonError('stale-preview', '永久删除记录与当前目录不一致，请重新核对。')
      }
      if (inspected.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', '回收区内容已变化，请重新预览。')
      const checkBranch = async (path: string) => {
        const planned = await this.detachedCleanupBranch(run, route, path)
        if (!planned.branch.retainedRef || planned.fingerprint !== branchFingerprint) {
          throw new ComparisonError('stale-preview', '分支或主线提交已变化，请重新核对。')
        }
        await this.assertDetachedBranchUnused(route)
        return planned
      }
      const branch = branchFingerprint ? await checkBranch(inspected.worktreePath) : undefined
      const branchCommit = route.allocatedWorktree && await this.ownedPurgeBranchCommit(route.allocatedWorktree, inspected.worktreePath)
      await this.mutate(id, value => {value.routes.find(candidate => candidate.id === routeId)!.purgeIntent = {
        quarantinePath: route.quarantinePath!, fingerprint, startedAt: now(), branchCommit, ...(branch ? {deleteBranch: branch.allocation.branch} : {})}})
      await target.purge(route.quarantinePath, {expectedFingerprint: fingerprint,
        beforeWrite: async preview => {
          await this.assertCleanupSafe(id, route.id, true, false, undefined, detached)
          if (branch) await checkBranch(preview.worktreePath)
        }})
      let cleanupBranchNotice: string | undefined
      let purgedBranchRemoved: true | undefined
      if (branch) {
        try {
          const linked = branch.allocation.linked!
          await this.assertDetachedBranchUnused(route)
          if (await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) {
            throw new Error('主线仓库已变化。')
          }
          await deleteMergedWorktreeBranch(linked.repoRoot, branch.branch)
          purgedBranchRemoved = true
          cleanupBranchNotice = `目录和分支 ${branch.allocation.branch} 已永久删除。`
        } catch (error) {
          cleanupBranchNotice = `目录已永久删除，分支 ${branch.allocation.branch} 已保留。${message(error)}`
        }
      }
      return this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === routeId)!;
        saved.purgedAt = now(); saved.purgedBranchCommit = branchCommit; saved.purgedBranchRemoved = purgedBranchRemoved;
        saved.purgeIntent = undefined; saved.cleanupBranchNotice = cleanupBranchNotice})
    }))
  }

  async unselect(id: string) {
    return this.locked(id, async () => {
      let sessionId = ''
      await this.store.update(db => {
        const run = db.runs.find(r=>r.id===id)
        if (!run) throw new ComparisonError('not-found', '找不到这次对比。')
        const selection = run.selection
        const active = db.continuations[run.taskId]
        sessionId = active?.sessionId ?? (run.entry === 'standalone' ? '' : run.taskId)
        if (!selection) return
        const isActive = active?.runId === id && active.routeId === selection.routeId &&
          active.sessionId === selectedSession(run, selection)
        ;(run.selectionHistory ??= []).push({...selection, revokedAt: now()})
        run.selection = undefined; run.updatedAt = now()
        if (!isActive) return
        delete db.continuations[run.taskId]
        sessionId = run.entry === 'standalone' ? '' : run.taskId
        const visited = new Set([id + ':' + selectionKey(selection)])
        let previous = previousSelection(db.runs, run, selection)
        while (previous) {
          const key = previous.run.id + ':' + selectionKey(previous.selection)
          if (visited.has(key)) break
          visited.add(key)
          const priorSession = selectedSession(previous.run, previous.selection)
          const priorRoute = previous.run.routes.find(route => route.id === previous!.selection.routeId)
          const wasMainline=previous.selection.routeId==='mainline' && priorSession===previous.run.sourceSessionId
          const priorAttempt = priorRoute?.sessionId === priorSession ? priorRoute : priorRoute?.priorAttempts?.find(attempt => attempt.sessionId === priorSession)
          if (!previous.selection.revokedAt && priorSession && (wasMainline || priorRoute && !priorAttempt?.cleanedAt && ownsSession(priorRoute, priorSession))) {
            previous.run.selection = previous.selection
            previous.run.updatedAt = now()
            sessionId = priorSession
            db.continuations[run.taskId] = {sessionId, runId: previous.run.id, routeId: wasMainline?'mainline':priorRoute!.id}
            break
          }
          previous = previousSelection(db.runs, previous.run, previous.selection)
        }
      }, false, false)
      await this.restoreContinuationPermissions()
      return {run:await this.read(id, undefined, false),sessionId}
    })
  }

  private findResult(route: ComparisonRoute, resultId: string) {
    const attempts = route.priorAttempts ?? []
    for (const attempt of [route, ...[...attempts].reverse()]) {
      const versions = [attempt.result, attempt.restoredResult, ...(attempt.dispatches ?? []).map(dispatch => dispatch.result)]
      const result = versions.find(candidate => candidate?.id === resultId)
      if (result) return {result, sessionId: attempt.sessionId, cwd: attempt.cwd, attempt}
    }
    throw new ComparisonError('not-found', '无法找到此结果，请打开对应历史会话。')
  }

  async restore(id: string, routeId: string, resultId: string, createWorktree = false): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const parent = await this.read(id); const route = parent.routes.find(c=>c.id===routeId)
      if (!route) throw new ComparisonError('not-found', '找不到窗口。')
      const {result, sessionId, cwd, attempt} = this.findResult(route, resultId)
      if (result.endSeq === undefined || !cwd || (!createWorktree && !result.snapshot)) {
        throw new ComparisonError('unavailable', '此结果没有完整代码快照与历史位置，不能精确恢复。')
      }
      if (createWorktree) {
        this.requireActiveRun(parent)
        if (parent.entry !== 'standalone' || parent.mode !== 'plan' || result.status !== 'completed' || attempt.cleanedAt ||
          cwd !== parent.sourceCwd || routeBaseline(parent, attempt)) {
          throw new ComparisonError('bad-state', '请选择独立只读窗口中已完成的方案。')
        }
        const existing = (await this.store.read()).runs.find(run => run.parentRunId === id &&
          run.restoration?.createWorktree && run.restoration.resultId === resultId && !run.dismissedAt && run.phase !== 'cancelled')
        if (existing) return existing
        if (!await gitWorktreeRoot(cwd).catch(() => undefined)) {
          throw new ComparisonError('unavailable', '新建独立工作树需要 Git 项目。')
        }
      }
      const events = await this.native.readEvents(sessionId)
      validateBoundary(events,result.endSeq)
      const boundary = result.endSeq
      if (createWorktree && (events[boundary]?.type !== 'turn/end' || events[boundary].data.reason?.kind !== 'completed')) {
        throw new ComparisonError('bad-state', '请等待方案轮次完成后再新建工作树。')
      }
      const modelEvent = [...events].reverse().find(event => event.seq <= boundary &&
        (event.type === 'model/selection' || event.type === 'request/header'))
      const selection = modelEvent?.type === 'request/header' ? modelEvent.data.header?.config : modelEvent?.data
      const model = selection && typeof selection.provider === 'string' && selection.provider &&
        typeof selection.model === 'string' && selection.model ? {provider: selection.provider, model: selection.model,
          ...(typeof selection.reasoningEffort === 'string' ? {reasoningEffort: selection.reasoningEffort} : {})}
        : route.model ?? (await this.native.observe(sessionId)).model
      if (!model) throw new ComparisonError('model-required', '此历史结果缺少可恢复的模型，请在原会话选择模型后重试。')
      const runId = randomUUID(); const childId = randomUUID()
      const snapshot = createWorktree ? await captureComparisonSnapshot(cwd, {id: `worktree-${runId}`}) : result.snapshot as ComparisonSnapshot
      const restoredResult: ComparisonResult = {...result, id: randomUUID(), snapshot, snapshotId: snapshot.id,
        note: createWorktree ? '已带入原方案对话。工作树基于新建时的项目文件快照。' : '已恢复所选版本的会话与代码。'}
      const restored: ComparisonRun = {id:runId,entry:parent.entry,taskId:parent.taskId,sourceSessionId:sessionId,sourceCwd:cwd,
        sourceAtSeq:result.endSeq,createdAt:now(),updatedAt:now(),trigger:'manual',phase:'preparing',
        question:`从历史结果继续：${parent.question}`,mode:parent.mode,testCommand:parent.testCommand,attachments:[],includeUntracked:[],
        snapshot,snapshotId:snapshot.id,baseCommit:snapshot.baseCommit,parentRunId:id,
        restoration:{resultId:result.id,...(createWorktree ? {createWorktree:true} : {})},
        worktree:parent.worktree,stopOthersOnSelect:parent.stopOthersOnSelect,
        collapseUnselected:parent.collapseUnselected,remindWorktreeCleanup:parent.remindWorktreeCleanup,
        routes:[{id:childId,title:`${route.title} · 恢复`,generatedTitle:{suffix:'restored',base:route.generatedTitle},model,instruction:route.instruction,
          sessionId:`session-comparison-${childId}-1`,phase:'preparing',attempt:1,dispatches:[],restoredResult}]}
      return this.locked(runId, async () => {
        await this.store.update(db=>{db.runs.push(restored)})
        return this.prepareRestoration(runId)
      })
    })
  }

  private async prepareRestoration(runId: string): Promise<ComparisonRun> {
    const run = await this.read(runId)
    if (!run.restoration || run.phase !== 'preparing') return run
    const route = run.routes[0]
    try {
      if (!run.snapshot || run.sourceAtSeq === undefined || !route.restoredResult) {
        throw new Error('历史结果恢复记录缺少必要信息。')
      }
      const tree = await materializeComparisonSnapshot(run.snapshot as ComparisonSnapshot, `${route.id}-${route.attempt}`,
        run.worktree ? {preferences: run.worktree, windowTitle: route.title, createdAt: run.createdAt,
          projectRoot: await this.originalProjectRoot(run)} : undefined)
      await this.native.createCandidate({sessionId:route.sessionId,sourceSessionId:run.sourceSessionId,
        atSeq:run.sourceAtSeq,cwd:tree.cwd,repoRoot:tree.repoRoot,model:route.model,mode:run.mode,title:route.title,runId,
        instruction:route.instruction,testCommand:run.testCommand,restoredPlan:run.restoration.createWorktree})
      return this.store.update(db => {
        const saved = db.runs.find(run => run.id === runId)!
        Object.assign(saved.routes[0], {cwd:tree.cwd,repoRoot:tree.repoRoot,branch:tree.branch,
          phase:'completed',result:route.restoredResult,error:undefined})
        saved.phase = 'ready'; saved.error = undefined; saved.updatedAt = now()
        if (saved.restoration?.createWorktree) recordRouteSelection(db, saved, saved.routes[0], route.restoredResult!.id, false)
        return structuredClone(saved)
      })
    } catch (error) {
      return this.mutate(runId, saved => {
        saved.phase = 'needs_attention'; saved.error = message(error)
        saved.routes[0].phase = 'failed'; saved.routes[0].error = saved.error
      })
    }
  }

  private async applicationContext(id: string, routeId: string, resultId: string, toMainline: boolean) {
    const run = await this.read(id); const route = run.routes.find(c=>c.id===routeId)
    let targetSessionId = run.sourceSessionId
    const targetName = run.entry === 'standalone' ? '窗口 1' : '主线'
    if (toMainline) {
      this.requireActiveRun(run)
      if (run.entry === 'standalone') {
        const target = run.routes[0]
        if (!run.nativeWorkbench || !target?.sessionId || target.cwd !== run.sourceCwd || target.cleanedAt || target.id === routeId) {
          throw new ComparisonError('bad-state', '窗口 1 需要使用原项目目录才能接收其他窗口的改动。')
        }
        targetSessionId = target.sessionId
      } else if (!route || !run.mainline || isNativeMainline(run, route)) {
        throw new ComparisonError('bad-state', '此对比没有可用的主线或外援结果。')
      }
    } else if (!route || run.selection?.routeId !== routeId || run.selection.resultId !== resultId) {
      throw new ComparisonError('bad-state', '请先采纳要应用的这个结果版本。')
    }
    if (!route) throw new ComparisonError('not-found', '找不到结果窗口。')
    const {result, attempt} = this.findResult(route,resultId)
    if (attempt.purgedAt) throw new ComparisonError('bad-state', '结果的工作树已永久删除，已保存的结果仍可查看。')
    if (attempt.cleanedAt) throw new ComparisonError('bad-state', this.host.directWorktreeCleanupOnly
      ? '结果的工作树不可用。' : '结果的工作树已回收，请先恢复目录。')
    const baseline = routeBaseline(run, attempt, result)
    if (!baseline || !result.snapshot || result.sharedTurn) throw new ComparisonError('unavailable','此结果没有可独立应用的完整代码快照。')
    return {run,result,baseline,targetSessionId,targetName}
  }

  private async mergeActivity(route: ComparisonRoute, targetCwd: string, preflight = false) {
    const source = await this.native.observe(route.sessionId)
    if (source.sessionId !== route.sessionId || source.cwd !== route.cwd || this.host.archivedSessionIds?.()?.includes(route.sessionId)) {
      return {status: 'source-unavailable' as const, reason: '所选窗口的工作目录已变化。', blockingSessionId: route.sessionId}
    }
    if (this.broadcastAdmissionPending(route.sessionId) || sourceBusy(source) || source.childrenKnown !== true ||
        route.dispatches.some(dispatch => !dispatch.result && unfinished.has(dispatch.phase))) {
      return {status: 'source-busy' as const, reason: '所选窗口或子任务仍在运行，或状态暂未确认。', blockingSessionId: route.sessionId}
    }
    const refs = await this.integrationTargetSessions(targetCwd, preflight)
    for (const sessionId of refs) {
      if (sessionId === route.sessionId) continue
      const observation = await this.native.observe(sessionId)
      if (this.broadcastAdmissionPending(sessionId) || sourceBusy(observation) || observation.childrenKnown !== true) {
        return {status: 'target-busy' as const, reason: '目标目录仍有运行中或待确认的任务。', blockingSessionId: sessionId}
      }
    }
  }

  private assertMergeSelection(db: ComparisonDatabase, id: string, routeId: string, sessionId: string, decisionId?: string) {
    const saved = db.runs.find(item => item.id === id)
    const active = saved && continuationCheckpoint(db, saved.taskId)
    const route = saved?.routes.find(item => item.id === routeId)
    if (!saved || saved.entry !== 'standalone' || !saved.nativeWorkbench || saved.chatOnly || saved.dismissedAt ||
        saved.workbenchDeletion || saved.archivedAt || !route?.cwd || route.cleanedAt || route.detachedAt || route.pendingWorkspace ||
        route.implementationPreparation || route.sessionId !== sessionId ||
        (decisionId && (saved.selection?.routeId !== routeId || saved.selection.sessionId !== sessionId ||
          active?.runId !== id || active.routeId !== routeId || active.sessionId !== sessionId || active.decisionId !== decisionId ||
          saved.selectionHistory?.some(selection => selection.revokedAt && selectionKey(selection) === decisionId))) ||
        this.host.archivedSessionIds?.()?.includes(sessionId)) {
      throw new ComparisonError('comparison-stale-selection', '采纳记录或原窗口已变化，请核对当前采纳的窗口。')
    }
    return {saved, route}
  }

  private async verifyMergeReceipt(target: ComparisonMergeRecord['target'], identity: string, source: Awaited<ReturnType<Native['observe']>>,
    verification: ComparisonMainlineVerification, afterTime?: number): Promise<ComparisonMainlineVerification | 'target-changed' | undefined> {
    if (!verification.version || sourceBusy(source) || source.childrenKnown !== true) return
    const boundary = afterTime === undefined ? Math.max(verification.sourceAtSeq, verification.endSeq ?? -1) : -1
    if (afterTime === undefined && (lastSourceEvent(source) ?? -1) <= boundary) return
    const events = await this.native.readOwnEvents(source.sessionId).catch(() => [])
    const eligible = afterTime === undefined ? events : events.filter(event => event.time >= afterTime)
    const {execution, endSeq} = mainlineReply(eligible, {sessionId: source.sessionId, initialCwd: source.cwd,
      testCommand: verification.command})
    const test = execution?.tests.filter(test => test.provenance?.standalone &&
      test.provenance.sessionId === source.sessionId && test.provenance.cwd === source.cwd &&
      (test.provenance.callSeq ?? -1) > boundary && ['passed', 'failed'].includes(verifiedTestStatus(test)) &&
      (!verification.command || test.command.trim() === verification.command.trim())).at(-1)
    if (!test) return
    const [after, version, branch, observedIdentity] = await Promise.all([
      this.native.observe(source.sessionId).catch(() => undefined),
      inspectSnapshotSource(target.cwd, {includeUntracked: 'all'}).catch(() => undefined),
      gitWorktreeBranch(target.cwd).catch(() => undefined),
      readComparisonRepositoryIdentity(target.cwd).catch(() => undefined),
    ])
    if (!after || sourceBusy(after) || after.childrenKnown !== true || lastSourceEvent(after) !== lastSourceEvent(source) ||
        after.cwd !== source.cwd) return
    // An unavailable read cannot establish drift or consume the test's event.
    if (!version || !branch || !observedIdentity) return
    if (version.repoRoot !== target.cwd || version.dirty || version.head !== verification.version.head ||
        version.contentFingerprint !== verification.version.contentFingerprint || branch !== target.branch || observedIdentity !== identity) {
      return 'target-changed'
    }
    const checkout = test.provenance?.checkout
    if (checkout?.root !== target.cwd || checkout.repositoryIdentity !== identity || checkout.branch !== target.branch ||
        checkout.head !== verification.version.head || checkout.contentFingerprint !== verification.version.contentFingerprint) {
      const outcome = verifiedTestStatus(test) === 'passed' ? '命令成功' : '命令失败'
      return {...verification, status: 'pending', evidence: test, verifiedAt: undefined, endSeq: endSeq ?? test.provenance?.resultSeq,
        note: outcome + (checkout ? '，执行版本与目标不符，请在目标分支复测' : '，目标版本待核验')}
    }
    return {...verification, command: test.command, status: verifiedTestStatus(test) === 'passed' ? 'passed' : 'failed',
      evidence: test, endSeq: endSeq ?? test.provenance?.resultSeq ?? test.provenance?.callSeq, verifiedAt: now(), note: undefined}
  }

  private async refreshMerges(id: string, allowRecentIntegrationCheck = false): Promise<void> {
    let run = await this.readRunMetadata(id)
    const view = allowRecentIntegrationCheck ? 'workbench' : undefined
    for (const intent of run.integrationIntents ?? []) {
      if (run.mergeTarget && await integrationBranchContains(intent.target, run.mergeTarget.repositoryIdentity).catch(() => false)) {
        run = await this.finishIntegrationIntent(run.id, intent, undefined, view)
      }
    }
    const latest = new Map<string, ComparisonMergeRecord>()
    for (const record of run.merges ?? []) latest.set(record.target.cwd, record)
    for (const record of run.merges ?? []) {
      if (latest.get(record.target.cwd) !== record && record.status === 'applied') continue
      const [head, branch, identity] = await Promise.all([
        gitWorktreeHead(record.target.cwd).catch(() => undefined),
        gitWorktreeBranch(record.target.cwd).catch(() => undefined),
        readComparisonRepositoryIdentity(record.target.cwd).catch(() => undefined),
      ])
      const current = head === record.target.head && branch === record.target.branch && identity === run.mergeTarget?.repositoryIdentity
        ? await inspectSnapshotSource(record.target.cwd, {includeUntracked: 'all'}).catch(() => undefined) : undefined
      const sameVersion = Boolean(current && current.head === record.target.head && !current.dirty &&
        current.contentFingerprint === record.verification?.version?.contentFingerprint &&
        await gitWorktreeBranch(record.target.cwd).catch(() => undefined) === record.target.branch)
      const updated = structuredClone(record)
      updated.targetChanged = !sameVersion
      // The merge definitely landed if its result commit is now on the target branch, even when later commits (or an
      // uncommitted edit) put the checkout past the exact merged version. This recovers a receipt whose write was lost.
      const landed = !sameVersion && identity && identity === run.mergeTarget?.repositoryIdentity
        ? await integrationBranchContains(record.target, identity).catch(() => false) : false
      if (record.status !== 'applied' && (sameVersion || landed)) {
        const observed = record.targetSessionId ? await this.native.observe(record.targetSessionId).catch(() => undefined) : undefined
        updated.status = 'applied'
        updated.appliedAt = now()
        if (updated.verification) updated.verification = {...updated.verification, status: 'pending', evidence: undefined,
          endSeq: undefined, verifiedAt: undefined, sourceAtSeq: observed ? lastSourceEvent(observed) ?? -1 : -1,
          ...(landed && !sameVersion ? { note: '合入已落到目标分支，但目录已有新提交或未提交改动；请在目标分支复测。' } : {})}
        if (!observed) updated.targetSessionId = undefined
      }
      if (updated.status === 'applied' && sameVersion && identity && updated.verification) {
        const references = record.targetSessionId ? [{sessionId: record.targetSessionId, archived: false}]
          : await this.native.readSessionReferences(record.target.cwd).catch(() => [])
        for (const ref of references) {
          const selectedSessionId = run.routes.find(route => route.id === record.routeId)?.sessionId
          if (ref.archived || (ref.sessionId === selectedSessionId && !record.continuation?.completedAt)) continue
          const source = await this.native.observe(ref.sessionId).catch(() => undefined)
          if (!source || !within(record.target.cwd, source.cwd)) continue
          // A newly discovered target conversation must contain evidence after the actual merge.
          const afterTime = updated.targetSessionId ? undefined : Date.parse(updated.appliedAt ?? record.startedAt)
          const verification = await this.verifyMergeReceipt(record.target, identity, source, updated.verification, afterTime)
          if (!verification) continue
          if (verification === 'target-changed') {
            updated.targetChanged = true
            break
          }
          updated.targetSessionId = ref.sessionId
          updated.verification = verification
          break
        }
      }
      if (!isDeepStrictEqual(record, updated)) await this.mutate(id, saved => {
        const index = saved.merges?.findIndex(item => item.id === record.id) ?? -1
        if (index >= 0) saved.merges![index] = updated
      }, false, view)
    }
    const integration = run.integrations?.at(-1)
    if (integration) await this.refreshSavedIntegrationReceipt(run, integration, allowRecentIntegrationCheck)
  }

  private async refreshSavedIntegrationReceipt(run: ComparisonRun, integration: ComparisonIntegrationRecord,
    allowRecentIntegrationCheck = false): Promise<void> {
    const updated = await this.refreshIntegrationReceipt(run, integration, allowRecentIntegrationCheck)
    // Compare persisted values. Optional fields cleared to undefined are omitted on disk.
    if (JSON.stringify(integration) !== JSON.stringify(updated)) await this.mutate(run.id, saved => {
      const index = saved.integrations?.findIndex(item => item.id === integration.id) ?? -1
      if (index >= 0) saved.integrations![index] = updated
    }, false, allowRecentIntegrationCheck ? 'workbench' : undefined)
  }

  private async readIntegrationTargetVersion({cwd, branch, head}: ComparisonIntegrationRecord['target']) {
    const [currentHead, currentBranch] = await Promise.all([
      gitWorktreeHead(cwd).catch(() => undefined),
      gitWorktreeBranch(cwd).catch(() => undefined),
    ])
    if (!branch || currentHead !== head || currentBranch !== branch) return
    const current = await inspectSnapshotSource(cwd, {includeUntracked: 'all'}).catch(() => undefined)
    if (current?.repoRoot === cwd && current.head === head && !current.dirty && !current.untracked.length &&
        await gitWorktreeBranch(cwd).catch(() => undefined) === branch) {
      return {head, contentFingerprint: current.contentFingerprint}
    }
  }

  private async refreshIntegrationReceipt(run: ComparisonRun, record: ComparisonIntegrationRecord,
    allowRecentIntegrationCheck: boolean): Promise<ComparisonIntegrationRecord> {
    const {cwd, head} = record.target
    const expectedIdentity = run.mergeTarget?.repositoryIdentity
    let verification = record.verification ?? {status: 'pending' as const, command: run.testCommand, sourceAtSeq: -1}
    const checked = this.integrationVersionChecks.get(run.id)
    // Git status catches normal edits immediately. Re-read raw bytes periodically because
    // a Git-clean checkout can still change in ways Git normalizes, such as line endings.
    const checkedAt = Date.now()
    const currentInGit = allowRecentIntegrationCheck && expectedIdentity && record.targetChanged === false && checked?.receiptId === record.id &&
      checked.identity === expectedIdentity && verification.version?.head === head &&
      verification.version.contentFingerprint === checked.contentFingerprint &&
      checkedAt >= checked.at && checkedAt - checked.at < INTEGRATION_FINGERPRINT_REFRESH_MS &&
      await isExactMergeTarget(expectedIdentity, record.target)
    const identity = currentInGit ? expectedIdentity : await readComparisonRepositoryIdentity(cwd).catch(() => undefined)
    if (!identity || identity !== expectedIdentity) {
      this.integrationVersionChecks.delete(run.id)
      return {...record, targetSessionId: undefined, verification, targetChanged: true}
    }
    const observeTarget = async (sessionId: string) => {
      if (this.host.archivedSessionIds?.()?.includes(sessionId)) return
      const observed = await this.native.observe(sessionId).catch(() => undefined)
      if (observed?.sessionId === sessionId && await gitWorktreeRoot(observed.cwd).catch(() => undefined) === cwd) return observed
    }
    const candidates = new Set([record.targetSessionId, run.entry === 'task' ? run.sourceSessionId : undefined,
      ...run.routes.filter(route => !route.cleanedAt && (route.repoRoot ?? route.cwd) === cwd).map(route => route.sessionId)])
    let session: Awaited<ReturnType<typeof observeTarget>>
    for (const sessionId of candidates) {
      if (sessionId && (session = await observeTarget(sessionId))) break
    }
    if (!session) {
      for (const ref of await this.native.readSessionReferences(cwd).catch(() => [])) {
        if (!ref.archived && !candidates.has(ref.sessionId) && (session = await observeTarget(ref.sessionId))) break
      }
    }
    const cleanVersion = currentInGit ? verification.version : await this.readIntegrationTargetVersion(record.target)
    const hadVersion = Boolean(verification.version)
    if (cleanVersion && !verification.version) verification = {...verification, version: cleanVersion}
    let targetChanged = !cleanVersion || cleanVersion.contentFingerprint !== verification.version?.contentFingerprint
    if (!currentInGit) {
      for (const [id, check] of this.integrationVersionChecks) {
        if (checkedAt - check.at >= INTEGRATION_FINGERPRINT_REFRESH_MS) this.integrationVersionChecks.delete(id)
      }
      if (cleanVersion && !targetChanged) {
        this.integrationVersionChecks.set(run.id, {receiptId: record.id, identity, contentFingerprint: cleanVersion.contentFingerprint, at: checkedAt})
      } else this.integrationVersionChecks.delete(run.id)
    }
    if (targetChanged && record.continuation?.targetHead && record.continuation.targetHead !== head) {
      return {...record, verification, targetChanged}
    }
    if (session) {
      if (session.sessionId !== record.targetSessionId || !hadVersion || targetChanged || record.targetChanged) {
        // Tests before the target was first bound or while its version was wrong cannot verify this receipt.
        verification = {...verification, sourceAtSeq: lastSourceEvent(session) ?? -1, endSeq: undefined}
      } else {
        const result = await this.verifyMergeReceipt(record.target, identity, session, verification)
        if (result === 'target-changed') {
          this.integrationVersionChecks.delete(run.id)
          targetChanged = true
          verification = {...verification, sourceAtSeq: lastSourceEvent(session) ?? -1, endSeq: undefined}
        } else if (result) verification = result
      }
    }
    return {...record, targetSessionId: session?.sessionId, verification, targetChanged}
  }

  private candidateIntegrationTarget(run: ComparisonRun, cwd: string, branch: string): boolean {
    if (run.mergeTarget?.cwd === cwd && run.mergeTarget.branch === branch) return false
    const sameDirectory = (path?: string) => Boolean(path && within(cwd, path))
    const sameAllocation = (allocation?: ComparisonWorktreeAllocation) => allocation &&
      (sameDirectory(allocation.path) || (allocation.linked?.repositoryIdentity === run.mergeTarget?.repositoryIdentity &&
        (allocation.branch === branch || allocation.createdBranch === branch)))
    return run.routes.some(route => !isNativeMainline(run, route) && !route.purgedAt && (
      route.branch === branch || sameDirectory(route.repoRoot ?? route.cwd) || sameDirectory(route.observedWorkspace?.repoRoot) ||
      sameDirectory(route.workspaceTransition?.destinationCwd) || sameAllocation(route.allocatedWorktree) ||
      sameAllocation(route.pendingWorkspace?.allocated) || sameAllocation(route.workspaceTransition?.allocated) ||
      sameAllocation(route.implementationPreparation?.allocated))) ||
      Boolean(run.retainedWorktrees?.some(tree => !tree.purgedAt && (sameDirectory(tree.path) || sameAllocation(tree.allocation))))
  }

  private assertIndependentIntegrationTarget(run: ComparisonRun, cwd: string, branch: string): void {
    if (this.candidateIntegrationTarget(run, cwd, branch)) {
      throw new ComparisonError('bad-state', '目标分支由本工作台的候选窗口使用，请选择独立的目标工作树。')
    }
  }

  private async integrationTarget(run: ComparisonRun, merge?: ComparisonMergeIntegration,
    worktrees?: Awaited<ReturnType<typeof registeredWorktrees>>) {
    const target = run.mergeTarget
    const branch = merge?.targetBranch ?? target?.branch
    if (!target || !branch) throw new ComparisonError('bad-state', '工作台没有绑定可合入的目标分支。')
    const cwd = await this.checkedDirectory(merge?.targetCwd ?? target.cwd)
    if (merge && (cwd !== merge.targetCwd || !(worktrees ?? await registeredWorktrees(target.cwd, {includeRoot: true}))
      .some(tree => tree.path === cwd && tree.branch === branch))) {
      throw new ComparisonError('bad-state', '所选分支已不在确认的目标工作树检出，请重新选择。')
    }
    this.assertIndependentIntegrationTarget(run, cwd, branch)
    const [git, identity] = await Promise.all([
      this.inspectGit(cwd, {includeDirty: false}),
      readComparisonRepositoryIdentity(cwd).catch(() => undefined),
    ])
    if (git.status !== 'ready' || !git.head || git.root !== cwd || git.branch !== branch || identity !== target.repositoryIdentity) {
      throw new ComparisonError('bad-state', `请先在工作树切回目标分支「${branch}」。`)
    }
    return {checkout: {cwd, head: git.head, branch: git.branch}, identity}
  }

  private async integrationSources(run: ComparisonRun, targetCwd: string, routeIds: unknown,
    worktrees: Awaited<ReturnType<typeof registeredWorktrees>>) {
    if (!Array.isArray(routeIds) || !routeIds.length || routeIds.some(id => typeof id !== 'string') ||
        new Set(routeIds).size !== routeIds.length) {
      throw new ComparisonError('bad-request', '请选择要合入的窗口。')
    }
    const registered = new Map(worktrees.filter(tree => tree.path !== targetCwd).map(tree => [tree.path, tree.branch]))
    const selected: ComparisonRoute[] = []
    const roots = new Set<string>()
    const sources = []
    for (let start = 0; start < routeIds.length; start += INTEGRATION_READ_CONCURRENCY) {
      const batch = await Promise.allSettled(routeIds.slice(start, start + INTEGRATION_READ_CONCURRENCY).map(async id => {
        const route = run.routes.find(item => item.id === id)
        if (!route?.cwd || isNativeMainline(run, route) || route.cleanedAt || route.releasedWorktree || route.detachedAt || route.pendingWorkspace ||
            route.implementationPreparation || !['idle', 'completed', 'failed', 'interrupted', 'cancelled'].includes(route.phase)) {
          throw new ComparisonError('bad-state', '所选窗口已移除、仍在运行或工作目录不可用，请重新选择。')
        }
        const cwd = await this.checkedDirectory(route.cwd)
        const root = await gitWorktreeRoot(cwd).catch(() => undefined)
        const branch = root && registered.get(root)
        // The Git integration helper independently checks the live branch and
        // commit when it inspects the source before preview and before apply.
        const commit = root && branch ? await gitWorktreeHead(root) : undefined
        return {route, cwd, root, branch, commit}
      }))
      for (const item of batch) {
        if (item.status === 'rejected') throw item.reason
        const {route, cwd, root, branch, commit} = item.value
        const boundBranch = route.branch ?? route.allocatedWorktree?.branch
        const selectedLegacyRoute = !boundBranch && run.entry === 'standalone' &&
          run.selection?.routeId === route.id && run.selection.sessionId === route.sessionId
        if (!root || roots.has(root) || !branch || (branch !== boundBranch && !selectedLegacyRoute) || !commit) {
          throw new ComparisonError('bad-state', `窗口「${route.title}」需要使用独立的工作树和窗口绑定的已提交分支。`)
        }
        roots.add(root)
        selected.push(route)
        sources.push({ref: route.id, label: route.title, cwd, commit, branch})
      }
    }
    return {selected, sources}
  }

  private async integrationTargetSessions(targetCwd: string, preflight: boolean) {
    // Reject known activity early. The final check still audits the native
    // session references after the Git plan is prepared, just before writing.
    const active = preflight ? await this.native.readActiveWorktreeReferences?.(targetCwd).catch(() => undefined) : undefined
    const archived = active && this.host.archivedSessionIds?.()
    return active ? active.filter(sessionId => !archived?.includes(sessionId))
      : (await this.native.readSessionReferences(targetCwd)).filter(ref => !ref.archived).map(ref => ref.sessionId)
  }

  private async assertIntegrationIdle(run: ComparisonRun, routes: ComparisonRoute[], targetCwd: string, preflight = false) {
    const expected = new Map(routes.map(route => [route.sessionId, route.cwd!]))
    if (run.entry === 'task') expected.set(run.sourceSessionId, run.sourceCwd)
    const referenced = await this.integrationTargetSessions(targetCwd, preflight)
    const sessions = [...new Set([...expected.keys(), ...referenced])]
    for (let start = 0; start < sessions.length; start += INTEGRATION_READ_CONCURRENCY) {
      const batch = sessions.slice(start, start + INTEGRATION_READ_CONCURRENCY)
      const idle = await Promise.all(batch.map(async sessionId => {
        const observation = await this.native.observe(sessionId).catch(() => undefined)
        return observation && observation.sessionId === sessionId && !sourceBusy(observation) && observation.childrenKnown === true &&
          (!expected.has(sessionId) || await this.checkedDirectory(observation.cwd).catch(() => undefined) === expected.get(sessionId))
      }))
      if (batch.some((sessionId, index) => !idle[index] || this.broadcastAdmissionPending(sessionId))) {
        throw new ComparisonError('bad-state', '所选窗口或目标目录仍有任务在运行、排队，或目录已变化。请核对后再合入。')
      }
    }
  }

  private integrationFingerprint(run: ComparisonRun, gitFingerprint: string, merge?: ComparisonMergeIntegration,
    source?: ComparisonIntegrationRecord['continuationSource'], adoptedDecisionId?: string, taskDecisionId?: string): string {
    const intent = adoptedDecisionId ? ':continue:' + createHash('sha256').update(JSON.stringify([adoptedDecisionId, source])).digest('hex')
      : taskDecisionId ? ':adoption:' + createHash('sha256').update(taskDecisionId).digest('hex')
      : merge ? ':merge:' + createHash('sha256').update(JSON.stringify([
      merge.targetBranch, merge.targetCwd, merge.decisionId, source])).digest('hex') : source
      ? ':source:' + createHash('sha256').update(JSON.stringify(source)).digest('hex') : ''
    const base = run.id + ':' + gitFingerprint + intent
    const prior = [...run.integrations ?? []].reverse().find(record =>
      Boolean(record.continueInTarget) === Boolean(adoptedDecisionId) &&
      Boolean(record.decisionId) === Boolean(adoptedDecisionId ?? taskDecisionId ?? merge?.decisionId) &&
      (merge || !record.fingerprint?.startsWith(base + ':merge:')) &&
      (record.fingerprint === base || record.fingerprint?.startsWith(base + ':')))
    // A manual rollback can recreate the exact pre-merge Git state. Only a new preview may authorize it again.
    return prior ? base + ':' + prior.id : base
  }

  private assertIntegrationResult(route: ComparisonRoute | undefined, resultId?: string): void {
    if (resultId && (route?.result?.id !== resultId || route.result.status !== 'completed')) {
      throw new ComparisonError('comparison-stale-result', '所选结果已变化，请回到结果卡核对最新版本。')
    }
  }

  private assertIntegrationAdoptionResult(run: ComparisonRun, route: ComparisonRoute): void {
    if (!this.versionedAdoption(run)) return
    const availability = comparisonAdoptionEligibility(run, route)
    if (availability !== 'eligible' && availability !== 'adopted') {
      throw new ComparisonError('comparison-stale-result', '此结果本轮未采纳，请继续对话并等待新回复完成后再采纳。')
    }
  }

  private assertAdoptedIntegrationResult(run: ComparisonRun, route: ComparisonRoute): void {
    if (!this.versionedAdoption(run) && !this.host.adoption?.continueInIntegrationTarget) return
    const result = route.result ?? route.restoredResult
    if (result && result.id !== run.selection?.resultId) {
      throw new ComparisonError('comparison-stale-result', '窗口已有新回复，请先采纳当前结果，再合入或接续到主线。')
    }
  }

  private adoptedIntegrationDecision(run: ComparisonRun, routeIds: unknown, merge?: ComparisonMergeIntegration): string {
    const selection = run.selection
    if (!this.host.adoption?.continueInIntegrationTarget || run.entry !== 'standalone' || !run.nativeWorkbench || run.chatOnly || merge ||
        !selection || !Array.isArray(routeIds) || routeIds.length !== 1 || routeIds[0] !== selection.routeId) {
      throw new ComparisonError('bad-state', '请在独立工作台中采纳一个窗口，然后接续到其原项目主线。')
    }
    return selectionKey(selection)
  }

  private assertTaskIntegrationAdoption(db: ComparisonDatabase, id: string, routeIds: unknown, decisionId: string): void {
    const run = db.runs.find(item => item.id === id)
    const selection = run?.selection
    const route = run?.routes.find(candidate => candidate.id === selection?.routeId)
    const active = run && continuationCheckpoint(db, run.taskId)
    if (!this.host.adoption?.continueInIntegrationTarget || !run?.nativeWorkbench || run.entry !== 'task' || run.chatOnly ||
        !selection || !route || !Array.isArray(routeIds) || routeIds.length !== 1 || routeIds[0] !== route.id ||
        selectionKey(selection) !== decisionId || selection.sessionId !== route.sessionId || active?.runId !== id ||
        active.routeId !== route.id || active.sessionId !== route.sessionId || active.decisionId !== decisionId) {
      throw new ComparisonError('comparison-stale-selection', '采纳记录或窗口已变化，请重新检查本次合入。')
    }
    this.assertAdoptedIntegrationResult(run, route)
  }

  private async checkTaskIntegrationAdoption(run: ComparisonRun, routeIds: unknown, decisionId: string | undefined,
    merge: ComparisonMergeIntegration | undefined, hasContinuation: boolean): Promise<void> {
    if (decisionId === undefined) return
    if (merge || hasContinuation) throw new ComparisonError('bad-request', '任务采纳合入需使用已绑定的主线目录。')
    this.assertTaskIntegrationAdoption(await this.store.readMetadata(), run.id, routeIds, decisionId)
  }

  private async integrationContinuationSource(run: ComparisonRun, merge: ComparisonMergeIntegration | undefined,
    selected: ComparisonRoute[], sources: Array<{ref: string; cwd: string; branch: string; commit: string}>, resultId?: string,
    decisionId = merge?.decisionId) {
    if (resultId && (merge?.decisionId || run.entry !== 'standalone' || !run.nativeWorkbench || run.chatOnly || selected.length !== 1)) {
      throw new ComparisonError('bad-state', '请选择独立工作台中的一个已完成结果。')
    }
    if (!merge?.decisionId && (run.entry !== 'standalone' || !run.nativeWorkbench || run.chatOnly || selected.length !== 1)) return
    const route = decisionId ? selected.find(item => item.id === run.selection?.routeId) : selected[0]
    if (!route) throw new ComparisonError('bad-state', '请将当前采纳窗口纳入本次合入。')
    this.assertIntegrationResult(route, resultId)
    if (decisionId) this.assertAdoptedIntegrationResult(run, route)
    else if (resultId) this.assertIntegrationAdoptionResult(run, route)
    this.assertMergeSelection(await this.store.readMetadata(), run.id, route.id, route.sessionId, decisionId)
    const source = sources.find(item => item.ref === route.id)!
    return {routeId: route.id, sessionId: route.sessionId, attempt: route.attempt,
      cwd: source.cwd, branch: source.branch, head: source.commit, ...(resultId ? {resultId} : {})}
  }

  private finishIntegrationIntent(id: string, intent: ComparisonIntegrationRecord, warning?: string, view?: 'workbench') {
    return this.mutate(id, run => {
      const pending = run.integrationIntents?.find(item => item.id === intent.id && item.after === intent.after)
      if (!pending) return
      const receipts = run.integrations ??= []
      if (!receipts.some(item => item.id === pending.id)) receipts.push({...pending, at: now(), warning})
      run.integrationIntents = run.integrationIntents!.filter(item => item.id !== pending.id)
      if (!run.integrationIntents.length) delete run.integrationIntents
    }, false, view)
  }

  private async refreshIntegrationSelection(id: string, routeIds: unknown) {
    const selected = this.host.adoption?.continueInIntegrationTarget && Array.isArray(routeIds) && routeIds.length &&
      routeIds.every(routeId => typeof routeId === 'string') ? new Set<string>(routeIds) : undefined
    // The selected results must be current. Task activity and the exact Git
    // contents are checked independently before preview and again before writing.
    await this.refresh(id, false, selected ? 'workbench' : undefined, selected)
    return this.readRunMetadata(id)
  }

  async applyIntegration(id: string, fingerprint: string, routeIds?: unknown, merge?: ComparisonMergeIntegration,
    continuationResultId?: string, continueInTarget = false, taskAdoptionDecisionId?: string) {
    return this.locked(id, async () => {
      const run = await this.refreshIntegrationSelection(id, routeIds)
      this.requireActiveRun(run)
      const adoptedDecisionId = continueInTarget ? this.adoptedIntegrationDecision(run, routeIds, merge) : undefined
      await this.checkTaskIntegrationAdoption(run, routeIds, taskAdoptionDecisionId, merge, continueInTarget || Boolean(continuationResultId))
      const decisionId = adoptedDecisionId ?? taskAdoptionDecisionId ?? merge?.decisionId
      if (!fingerprint.startsWith(id + ':')) throw new ComparisonError('bad-state', '合入预览已失效，请重新预览。')
      const prior = run.integrations?.find(record => record.fingerprint === fingerprint)
      if (prior) {
        if (!isDeepStrictEqual(routeIds, prior.sources.map(source => source.routeId)) || prior.continuationSource?.resultId !== continuationResultId ||
            Boolean(prior.continueInTarget) !== continueInTarget || Boolean(prior.decisionId) !== Boolean(decisionId) ||
            ((continueInTarget || taskAdoptionDecisionId !== undefined) && prior.decisionId !== decisionId) ||
            Boolean(merge) !== fingerprint.includes(':merge:') ||
            (merge && ((prior.continuationSource && prior.decisionId !== merge.decisionId) ||
              prior.target.branch !== merge.targetBranch || prior.target.cwd !== merge.targetCwd))) {
          throw new ComparisonError('stale-preview', '所选窗口与本次确认不符，请重新预览。')
        }
        if (!run.mergeTarget || !await integrationBranchContains(prior.target, run.mergeTarget.repositoryIdentity).catch(() => false)) {
          return {applied: false, steps: [], receipt: prior, error: '无法在目标分支确认上次合入的提交，请重新预览。'}
        }
        return {applied: true, target: prior.target, steps: prior.sources.map(source => ({ref: source.routeId,
          status: prior.continueInTarget && source.included ? 'included' as const : 'merged' as const})),
          warning: prior.warning, receipt: prior}
      }
      const gitFingerprint = fingerprint.slice(id.length + 1).split(':', 1)[0]
      const worktrees = run.mergeTarget ? await registeredWorktrees(run.mergeTarget.cwd, {includeRoot: true}) : []
      const target = await this.integrationTarget(run, merge, worktrees)
      const {selected, sources} = await this.integrationSources(run, target.checkout.cwd, routeIds, worktrees)
      const continuationSource = await this.integrationContinuationSource(run, merge, selected, sources, continuationResultId, decisionId)
      if (fingerprint !== this.integrationFingerprint(run, gitFingerprint, merge, continuationSource, adoptedDecisionId, taskAdoptionDecisionId)) {
        throw new ComparisonError('stale-preview', '合入预览已失效，请重新预览。')
      }
      await this.assertIntegrationIdle(run, selected, target.checkout.cwd, true)
      let intent: ComparisonIntegrationRecord | undefined
      const result = await applyIntegrationGit(target.identity, target.checkout, sources, gitFingerprint,
        async (preview, destination) => {
          await this.assertIntegrationIdle(run, selected, target.checkout.cwd)
          const pending = run.integrationIntents?.find(record => record.fingerprint === fingerprint)
          const checkoutAlreadyIncluded = continueInTarget && preview.steps[0]?.status === 'included'
          const record: ComparisonIntegrationRecord = {id: pending?.id ?? randomUUID(), fingerprint, at: now(),
            target: destination, before: target.checkout.head, after: destination.head,
            ...(continuationSource || taskAdoptionDecisionId ? {decisionId} : {}),
            ...(continuationSource ? {continuationSource} : {}),
            ...(continueInTarget ? {continueInTarget: true} : {}),
            sources: sources.map((source, index) => {
              const route = selected[index]
              const allocation = route.allocatedWorktree
              const step = preview.steps[index]?.status
              const worktree = this.supportsWorkbenchCleanup && (step === 'clean' || checkoutAlreadyIncluded) &&
                allocation?.linked?.ready && allocation.path === route.repoRoot &&
                allocation.branch === source.branch ? {path: allocation.path, cwd: source.cwd, branch: source.branch,
                  sessionId: route.sessionId, attempt: route.attempt} : undefined
              return {routeId: source.ref, label: source.label, commit: source.commit,
                ...(step === 'included' && (checkoutAlreadyIncluded || this.supportsWorkbenchCleanup) ? {included: true as const} : {}),
                ...(worktree ? {worktree} : {})}
            })}
          await this.store.update(db => {
            const saved = db.runs.find(item => item.id === id)!
            this.assertIndependentIntegrationTarget(saved, target.checkout.cwd, target.checkout.branch)
            if (taskAdoptionDecisionId) this.assertTaskIntegrationAdoption(db, id, routeIds, taskAdoptionDecisionId)
            if (continuationSource) {
              const {saved, route} = this.assertMergeSelection(db, id, continuationSource.routeId, continuationSource.sessionId, decisionId)
              this.assertIntegrationResult(route, continuationSource.resultId)
              if (decisionId) this.assertAdoptedIntegrationResult(saved, route)
            }
            if (checkoutAlreadyIncluded) {
              // With an unchanged target HEAD, recovery cannot witness an apply via Git ancestry.
              // The Git helper has verified both checkouts, so record the result directly.
              const receipts = saved.integrations ??= []
              const prior = receipts.find(item => item.fingerprint === fingerprint)
              if (prior) { intent = prior; return }
              receipts.push(record)
            } else {
              saved.integrationIntents = [...(saved.integrationIntents ?? []).filter(item => item.id !== record.id), record]
            }
            saved.updatedAt = now()
          }, false, false)
          intent ??= record
        }, Boolean(continuationSource && !merge?.decisionId), continueInTarget)
      if (!intent || !result.applied) return result
      const saved = intent.continueInTarget && intent.sources[0]?.included ? await this.readRunMetadata(id)
        : await this.finishIntegrationIntent(id, intent, result.warning, 'workbench')
      const stored = saved.integrations?.find(record => record.id === intent!.id)
      if (stored) await this.refreshSavedIntegrationReceipt(saved, stored, true).catch(() => undefined)
      const receipt = (await this.readRunMetadata(id)).integrations?.find(record => record.id === intent!.id)
      return {...result, receipt}
    })
  }

  async cleanupAfterIntegration(id: string, integrationId: string): Promise<{removed: string[]; kept: Array<{routeId: string; reason: string}>}> {
    if (!this.supportsWorkbenchCleanup) throw new ComparisonError('bad-state', '当前宿主未启用合入后的工作树清理。')
    return this.locked(id, () => this.locked('worktree:allocation', async () => {
      const run = await this.readRunMetadata(id)
      this.requireActiveRun(run)
      this.assertDirectCleanupArchive(run, false)
      const receipt = run.integrations?.find(record => record.id === integrationId)
      const identity = run.mergeTarget?.repositoryIdentity
      if (!receipt || !identity) throw new ComparisonError('not-found', '找不到已完成的合入记录。', 404)
      const assertMerged = async () => {
        if (receipt.after !== receipt.target.head || !await integrationBranchContains(receipt.target, identity).catch(() => false)) {
          throw new ComparisonError('stale-preview', '目标分支已变化，无法确认本次合入的提交。')
        }
      }
      await assertMerged()
      const removed: string[] = []
      const kept: Array<{routeId: string; reason: string}> = []
      for (const source of receipt.sources) {
        try {
          if (source.included && (!receipt.continueInTarget || receipt.before !== receipt.after)) {
            throw new ComparisonError('bad-state', '此窗口的提交已由其他所选窗口带入，工作树会保留。')
          }
          const binding = source.worktree
          const handoff = receipt.continuationSource?.routeId === source.routeId ? receipt.continuationSource : undefined
          const continuation = handoff && receipt.continuation
          if (!continuation?.completedAt && (receipt.continueInTarget || handoff?.resultId || continuation)) {
            throw new ComparisonError('busy', '请先完成对话接续，原工作树会保留。')
          }
          const current = await this.readRunMetadata(id)
          let route = current.routes.find(candidate => candidate.id === source.routeId)
          if (!binding || !route || within(binding.path, receipt.target.cwd)) {
            throw new ComparisonError('stale-preview', '无法核实本次合入时的工作树，目录会保留。')
          }
          // A finished handoff now runs in the target; its old checkout belongs to the saved attempt.
          const retained = continuation?.completedAt && continuation.sourceSessionId === binding.sessionId &&
            handoff?.sessionId === binding.sessionId && handoff.attempt === binding.attempt &&
            route.priorAttempts?.some(attempt => attempt.sessionId === binding.sessionId && attempt.cwd === binding.cwd &&
              attempt.branch === binding.branch)
            ? current.retainedWorktrees?.find(tree => tree.routeId === source.routeId && tree.sessionId === binding.sessionId &&
              tree.path === binding.path && tree.cwd === binding.cwd && tree.routeKey === `${source.routeId}-${binding.attempt}`)
            : undefined
          const allocation = retained ? retained.allocation : route.allocatedWorktree
          if ((!retained && (route.detachedAt || route.sessionId !== binding.sessionId || route.attempt !== binding.attempt ||
              route.repoRoot !== binding.path || route.cwd !== binding.cwd)) ||
              !allocation?.linked?.ready || allocation.path !== binding.path || allocation.branch !== binding.branch) {
            throw new ComparisonError('stale-preview', '无法核实本次合入时的工作树，目录会保留。')
          }
          if (retained?.directDeleteIntent || retained?.quarantinePath || retained?.recyclePending) {
            throw new ComparisonError('busy', '此工作树另有未完成的清理，请先核对。')
          }
          if (!retained && route.directDeleteIntent) {
            await this.reconcileDirectDelete(id, route.id)
            route = (await this.readRunMetadata(id)).routes.find(candidate => candidate.id === source.routeId)!
            if (route.directDeleteIntent) throw new ComparisonError('busy', '上次删除的状态待核对，请先刷新工作台。')
          }
          if (!(retained ? retained.purgedAt : route.purgedAt)) {
            const cleanupId = gitCleanupId(binding.path)
            const released = retained ? (await this.store.readMetadata()).releasedGitCheckouts?.[cleanupId] : route.releasedWorktree
            const verify = async (proof: {path: string; branch?: string; commit: string}) => {
              if (proof.path !== binding.path || proof.branch !== binding.branch || proof.commit !== source.commit ||
                  !await comparisonStorageGit(receipt.target.cwd, ['merge-base', '--is-ancestor', source.commit, receipt.after])
                    .then(() => true, () => false)) {
                throw new ComparisonError('stale-preview', '窗口分支已有变化，或无法确认该提交已合入。')
              }
              await assertMerged()
            }
            if (released) await verify(released)
            let fingerprint = released?.fingerprint
            if (!fingerprint) {
              const [item] = (await this.previewGitProjectCleanup(current.sourceCwd, cleanupId, allocation)).items
              if (!item?.canRemove || !item.fingerprint) throw new ComparisonError('stale-preview', item?.reason ?? 'Git 工作树登记已变化。')
              fingerprint = item.fingerprint
            }
            await this.deleteGitProjectCheckout(current.sourceCwd, cleanupId, fingerprint, undefined, async proof => {
              this.assertCheckoutAllocation(proof, await readWorktreeRepositoryEvidence(proof.repository), allocation)
              await verify(proof)
            })
            if (retained) await this.mutate(id, saved => this.updateRetainedWorktree(saved, retained.id, {
              purgedAt: now(), directoryReleased: true, directDeleteFingerprint: fingerprint,
            }), false, 'workbench')
          }
          removed.push(source.routeId)
        } catch (error) {
          kept.push({routeId: source.routeId, reason: message(error)})
        }
      }
      return {removed, kept}
    }))
  }

  async previewIntegration(id: string, routeIds?: unknown, merge?: ComparisonMergeIntegration,
    continuationResultId?: string, continueInTarget = false, beforeAdoption = false, taskAdoptionDecisionId?: string): Promise<IntegrationPreview> {
    return this.locked(id, async () => {
      const run = await this.refreshIntegrationSelection(id, routeIds)
      this.requireActiveRun(run)
      const empty: IntegrationPreview = {target: {cwd: merge?.targetCwd ?? run.mergeTarget?.cwd ?? run.sourceCwd,
        branch: merge?.targetBranch, head: ''},
        steps: [], canApply: false, fingerprint: ''}
      try {
        if (beforeAdoption && (!continueInTarget || !this.host.adoption?.continueInIntegrationTarget ||
            run.entry !== 'standalone' || !run.nativeWorkbench || run.chatOnly || merge ||
            !Array.isArray(routeIds) || routeIds.length !== 1)) {
          throw new ComparisonError('bad-state', '请在独立工作台中选择一个窗口预览合入主线。')
        }
        const adoptedDecisionId = continueInTarget && !beforeAdoption ? this.adoptedIntegrationDecision(run, routeIds, merge) : undefined
        await this.checkTaskIntegrationAdoption(run, routeIds, taskAdoptionDecisionId, merge,
          continueInTarget || beforeAdoption || Boolean(continuationResultId))
        const worktrees = run.mergeTarget ? await registeredWorktrees(run.mergeTarget.cwd, {includeRoot: true}) : []
        if (run.mergeTarget) {
          const ids = Array.isArray(routeIds) ? routeIds : []
          const routes = run.routes.filter(route => ids.includes(route.id))
          const sourceBranches = new Set(routes.map(route => route.branch))
          const sourceRoots = new Set(routes.map(route => route.repoRoot ?? route.cwd))
          empty.targets = worktrees.flatMap(tree => tree.branch && !sourceBranches.has(tree.branch) && !sourceRoots.has(tree.path) &&
            !this.candidateIntegrationTarget(run, tree.path, tree.branch)
            ? [{cwd: tree.path, branch: tree.branch}] : [])
        }
        const target = await this.integrationTarget(run, merge, worktrees)
        const {selected, sources} = await this.integrationSources(run, target.checkout.cwd, routeIds, worktrees)
        const continuationSource = await this.integrationContinuationSource(run, merge, selected, sources, continuationResultId,
          adoptedDecisionId ?? merge?.decisionId)
        await this.assertIntegrationIdle(run, selected, target.checkout.cwd)
        const preview = await previewIntegrationGit(target.identity, target.checkout, sources, Boolean(continuationSource && !merge?.decisionId), continueInTarget)
        if (preview.uncommitted) {
          const cwd = preview.uncommitted.cwd
          const sessionId = selected.find(route => route.cwd === cwd)?.sessionId ??
            (await this.native.readSessionReferences(cwd).catch(() => [])).find(ref => !ref.archived)?.sessionId
          preview.uncommitted.sessionId = sessionId
        }
        return {...preview, targets: empty.targets,
          ...(preview.canApply && (continueInTarget || (this.host.adoption?.continueInIntegrationTarget && run.nativeWorkbench && run.entry === 'task')) &&
            {gitFingerprint: preview.fingerprint}),
          fingerprint: preview.canApply && !beforeAdoption
            ? this.integrationFingerprint(run, preview.fingerprint, merge, continuationSource, adoptedDecisionId, taskAdoptionDecisionId) : ''}
      } catch (error) {
        return {...empty, reason: message(error)}
      }
    })
  }

  async continueAfterMerge(id: string, mergeId: string, confirmedHead?: string) {
    return this.continueFromMergeReceipt(id, mergeId, 'merges', confirmedHead)
  }

  async continueAfterIntegration(id: string, integrationId: string, confirmedHead?: string) {
    return this.continueFromMergeReceipt(id, integrationId, 'integrations', confirmedHead)
  }

  private async readMergeContinuationReceipt(id: string, receiptId: string, collection?: 'merges' | 'integrations') {
    const find = (run: ComparisonRun) => (collection ? run[collection] :
      [...run.merges ?? [], ...run.integrations ?? []])?.find(item => item.id === receiptId)
    let db = await this.store.readMetadata()
    const readRun = () => this.requireReadableRun(db.runs.find(item => item.id === id))
    let run = readRun()
    this.requireActiveRun(run)
    const previous = find(run)
    let refresh: Promise<void> | undefined
    if (!previous || ('status' in previous && previous.status !== 'applied')) refresh = this.refreshMerges(id, true)
    else if (!previous.continuation?.completedAt && (previous.continuationSource?.resultId ||
        (this.versionedAdoption(run) && (previous.continuationSource || previous.continueInTarget)))) {
      const routeId = previous.continuationSource?.routeId ?? ('routeId' in previous ? previous.routeId : undefined)
      refresh = this.refresh(id, false, 'workbench', routeId ? new Set([routeId]) : undefined)
    }
    if (refresh) {
      await refresh
      db = await this.store.readMetadata()
      run = readRun()
    }
    const receipt = find(run)
    const decisionId = receipt?.decisionId ?? receipt?.continuation?.decisionId
    let source = receipt?.continuationSource
    if (receipt && 'status' in receipt && receipt.status === 'applied' && receipt.appliedAt && receipt.continueInTarget) {
      // Older fast-forward receipts recorded the route, and a pending continuation recorded the original session.
      const route = run.routes.find(item => item.id === receipt.routeId)
      if (!source && route && (receipt.continuation || !route.priorAttempts?.length)) {
        source = {...receipt.source, routeId: route.id, sessionId: receipt.continuation?.sourceSessionId ?? route.sessionId,
          attempt: route.attempt}
      }
    }
    if (!receipt || !source || !run.mergeTarget ||
        (!decisionId && (!('sources' in receipt) || receipt.sources.length !== 1 || run.entry !== 'standalone')) ||
        ('status' in receipt && (receipt.status !== 'applied' || !receipt.appliedAt || !receipt.continueInTarget)) ||
        ('sources' in receipt && !receipt.sources.some(item => item.routeId === source.routeId && item.commit === source.head))) {
      throw new ComparisonError('bad-state', '当前采纳窗口没有可接续的合入回执。')
    }
    return {db, run, receipt, decisionId, source, repoIdentity: run.mergeTarget.repositoryIdentity}
  }

  async previewMergeContinuation(id: string, receiptId: string) {
    return this.locked(id, async () => {
      const {db, run, receipt, decisionId, source, repoIdentity} = await this.readMergeContinuationReceipt(id, receiptId)
      if (receipt.continuation?.completedAt) throw new ComparisonError('bad-state', '此对话已接续。')
      const {route} = this.assertMergeSelection(db, id, source.routeId, source.sessionId, decisionId)
      this.assertIntegrationResult(route, source.resultId)
      if (decisionId) this.assertAdoptedIntegrationResult(run, route)
      else this.assertIntegrationAdoptionResult(run, route)
      const target = receipt.target
      const head = await readMergedCheckoutHead(repoIdentity, {...target, head: receipt.continuation?.targetHead ?? target.head})
      if (!head) throw new ComparisonError('source-changed', '请确认目标工作树干净，且检出的目标分支仍包含已确认的提交。')
      return {...target, head}
    })
  }

  private async continueFromMergeReceipt(id: string, receiptId: string, collection: 'merges' | 'integrations', confirmedHead?: string) {
    return this.locked(id, async () => {
      const {db, run, receipt, decisionId, source, repoIdentity} = await this.readMergeContinuationReceipt(id, receiptId, collection)
      const {routeId, sessionId: sourceSessionId} = source
      const previousSelection = continuationCheckpoint(db, run.taskId)
      const assertSource = (current: ComparisonDatabase, sessionId: string) => {
        if (!decisionId && !isDeepStrictEqual(previousSelection, continuationCheckpoint(current, run.taskId))) {
          throw new ComparisonError('comparison-stale-selection', '当前继续的对话已变化，请重新核对。')
        }
        return this.assertMergeSelection(current, id, routeId, sessionId, decisionId)
      }
      const {target, continuation} = receipt
      const boundTarget = {...target, head: continuation?.targetHead ?? target.head}
      const continuationTarget = {...target, head: confirmedHead ?? target.head}
      const checkTarget = async () => {
        if (!await isExactMergeTarget(repoIdentity, continuationTarget)) {
          throw new ComparisonError('source-changed', '目标分支、提交或文件已变化。请核对目标工作树和当前提交后重试。')
        }
      }

      if (continuation?.completedAt) {
        const sessionId = `session-comparison-${routeId}-${continuation.attempt}`
        const {route} = assertSource(db, sessionId)
        if (route.cwd !== target.cwd || route.branch !== target.branch || (continuation.sessionId ?? receipt.targetSessionId) !== sessionId) {
          throw new ComparisonError('source-changed', '采纳窗口已从合入后的会话切换。')
        }
        const resumed = await this.native.observe(sessionId)
        if (resumed.sessionId !== sessionId || resumed.cwd !== target.cwd) {
          throw new ComparisonError('source-changed', '接续会话的目录已变化。')
        }
        if (!await readMergedCheckoutHead(repoIdentity, boundTarget)) {
          throw new ComparisonError('source-changed', '接续会话所在的目标分支或工作树已变化。')
        }
        await this.restoreContinuationPermissions()
        return {run: await this.read(id), routeId, sessionId}
      }

      const {route} = assertSource(db, sourceSessionId)
      if (!decisionId) this.assertIntegrationAdoptionResult(run, route)
      const checkSource = async (preflight = false) => {
        const activity = await this.mergeActivity(route, target.cwd, preflight)
        if (activity) throw new ComparisonError(activity.status === 'source-unavailable' ? 'source-changed' : 'busy', activity.reason)
      }
      const checkSourceBinding = (candidate: ComparisonRoute) => {
        this.assertIntegrationResult(candidate, source.resultId)
        if (decisionId) this.assertAdoptedIntegrationResult(run, candidate)
        if (candidate.cwd !== source.cwd || (candidate.branch && candidate.branch !== source.branch) || candidate.attempt !== source.attempt ||
            (continuation && continuation.sourceSessionId !== sourceSessionId)) {
          throw new ComparisonError('source-changed', '采纳窗口已变化，请在原对话中核对。')
        }
      }
      checkSourceBinding(route)
      if (confirmedHead) {
        if (confirmedHead !== await readMergedCheckoutHead(repoIdentity, boundTarget)) {
          throw new ComparisonError('source-changed', '当前目标提交与确认时不符。请重新核对当前提交。')
        }
      } else {
        if (boundTarget.head !== target.head) throw new ComparisonError('source-changed', '请核对并确认当前目标提交后再接续。')
        await checkTarget()
      }
      await checkSource(true)
      const sourceCheckout = {cwd: route.repoRoot ?? source.cwd, branch: source.branch, head: source.head}
      if (!await isExactMergeTarget(repoIdentity, sourceCheckout)) {
        throw new ComparisonError('source-changed', '原窗口的工作树、分支或提交已变化，请在原对话中核对。')
      }
      const events = await this.native.readDurableEvents(sourceSessionId)
      const atSeq = events.reduce((previous, event) => event.type === 'workspace/changes' ? previous : event.seq, -1)
      if (atSeq < 0) throw new ComparisonError('bad-state', '所选对话没有可接续的完整历史。')
      validateBoundary(events, atSeq)
      const prefix = events.slice(0, atSeq + 1)
      const historyFingerprint = createHash('sha256').update(JSON.stringify(prefix)).digest('hex')
      const model = await this.native.readSelectedModel(sourceSessionId)
      if (continuation && (continuation.atSeq !== atSeq || !isDeepStrictEqual(continuation.model, model) ||
          (continuation.historyFingerprint && continuation.historyFingerprint !== historyFingerprint))) {
        throw new ComparisonError('source-changed', '接续期间原对话有新进度，已保留原对话。')
      }
      const previousContinuations = [
        ...(run.merges ?? []).filter(item => item.routeId === routeId),
        ...(run.integrations ?? []).filter(item => item.continuationSource?.routeId === routeId ||
          item.sources.some(source => source.routeId === routeId)),
      ]
      const sameAttempt = continuation && boundTarget.head === continuationTarget.head
      const pending = sameAttempt ? continuation : {sourceSessionId, attempt: Math.max(route.attempt, route.workspaceAttempt ?? 0,
        ...(route.implementationPreparationHistory ?? []).map(item => item.attempt),
        ...previousContinuations.map(item => item.continuation?.attempt ?? 0)) + 1, atSeq, ...(model ? {model} : {}),
        historyFingerprint, targetHead: continuationTarget.head}
      if (!sameAttempt) {
        await this.store.update(db => {
          const {saved, route} = assertSource(db, sourceSessionId)
          checkSourceBinding(route)
          const stored = saved[collection]?.find(item => item.id === receiptId)
          if (!stored || !isDeepStrictEqual(stored.continuation, continuation)) {
            throw new ComparisonError('bad-state', '合入接续记录已变化，请重试。')
          }
          stored.continuation = pending
          saved.updatedAt = now()
        }, false, false)
      }

      // Each capture owns a snapshot ID so a checkout race cannot bind a retry to a different commit.
      const snapshot = await captureCommittedComparisonSnapshot(target.cwd)
      if (snapshot.baseCommit !== continuationTarget.head || snapshot.repositoryIdentity !== repoIdentity) {
        throw new ComparisonError('source-changed', '目标版本已变化，请先核对合入后的目标目录。')
      }
      await checkSource(true)
      await checkTarget()
      const sessionId = `session-comparison-${routeId}-${pending.attempt}`
      const created = await this.native.createCandidate({sessionId, sourceSessionId, atSeq,
        cwd: target.cwd, repoRoot: target.cwd, mode: 'plan', nativeWorkbench: true, standalone: true, mergeContinuation: true,
        title: route.title, runId: id, model: pending.model, instruction: route.instruction, testCommand: run.testCommand,
        ...(run.layout ? {layoutManaged: true} : {})})
      if (created.sessionId !== sessionId) throw new Error('宿主返回了不同的接续会话。')
      const resumed = await this.native.observe(sessionId)
      const latest = await this.native.readDurableEvents(sourceSessionId)
      const latestModel = await this.native.readSelectedModel(sourceSessionId)
      if (resumed.sessionId !== sessionId || resumed.cwd !== target.cwd ||
          !isDeepStrictEqual(latest.slice(0, atSeq + 1), prefix) ||
          latest.slice(atSeq + 1).some(event => event.type !== 'workspace/changes') ||
          !isDeepStrictEqual(latestModel, pending.model) || !await isExactMergeTarget(repoIdentity, sourceCheckout)) {
        throw new ComparisonError('source-changed', '无法确认接续目录，或原对话有新进度。原对话已保留。')
      }
      const replyBoundaries = !decisionId ? await this.captureAdoptionReplyBoundaries(run) : undefined
      const updated = await withTargetWorktreeLock(target.cwd, async () => {
        await checkSource()
        await checkTarget()
        return this.store.update(db => {
          const {saved, route: candidate} = assertSource(db, sourceSessionId)
          checkSourceBinding(candidate)
          const stored = saved[collection]?.find(item => item.id === receiptId)
          if (!stored || !isDeepStrictEqual(stored.continuation, pending) || !isDeepStrictEqual(stored.target, target) ||
              saved.mergeTarget?.repositoryIdentity !== repoIdentity) {
            throw new ComparisonError('bad-state', '合入接续记录已变化，请重试。')
          }
          if (!decisionId) {
            this.assertIntegrationAdoptionResult(saved, candidate)
            recordRouteSelection(db, saved, candidate, candidate.result?.id, true, replyBoundaries)
          }
          this.keepPreviousManagedWorktree(saved, candidate, target.cwd)
          this.retireWorkspaceTransition(saved, candidate)
          recordAttempt(candidate)
          Object.assign(candidate, {sessionId, attempt: pending.attempt, cwd: target.cwd, repoRoot: target.cwd,
            workspace: {mode: 'existing', path: target.cwd}, branch: target.branch, workspaceSnapshot: snapshot,
            inheritedThroughSeq: atSeq, model: pending.model, phase: 'idle', observedWorkspace: undefined, error: undefined})
          saved.selection!.sessionId = sessionId
          saved.selection!.replyBoundaries?.push({sessionId, seq: atSeq})
          stored.continuation = {...pending, sessionId, completedAt: now(), decisionId: selectionKey(saved.selection!)}
          if (continuationTarget.head === target.head) {
            stored.targetSessionId = sessionId
            if (stored.verification) stored.verification = {...stored.verification,
              sourceAtSeq: lastSourceEvent(resumed) ?? -1, endSeq: undefined}
          } else {
            stored.targetChanged = true
          }
          saved.updatedAt = now()
          db.continuations[saved.taskId] = {sessionId, runId: id, routeId}
          return structuredClone(saved)
        }, false, id)
      })
      await this.restoreContinuationPermissions()
      return {run: updated, routeId, sessionId}
    })
  }

  private async finishMainlineApplication(run: ComparisonRun, intent: ComparisonApplicationIntent,
    result: ComparisonResult, recovered = false): Promise<boolean> {
    const targetSessionId = intent.targetSessionId ?? run.sourceSessionId
    const source = await this.native.observe(targetSessionId).catch(() => undefined)
    const sameDirectory = source?.cwd === run.sourceCwd
    const sourceAtSeq = Math.max(intent.sourceAtSeq, (source && lastSourceEvent(source)) ?? -1)
    const snapshot = sameDirectory && source && !sourceBusy(source) && source.childrenKnown === true
      ? await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'}).catch(() => undefined) : undefined
    const testCommand = run.testCommand || result.tests.find(test => test.provenance?.standalone &&
      (test.status === 'passed' || test.status === 'failed'))?.command
    const verification: ComparisonMainlineVerification = {status: 'pending', command: testCommand, sourceAtSeq,
      version: snapshot && {head: snapshot.head, contentFingerprint: snapshot.contentFingerprint},
      note: !snapshot ? '暂时无法确认应用后的目标代码版本。' : undefined}
    const continued = await this.recordMainlineSelection(run, {intent, continueMainline: sameDirectory,
      result: {routeId: intent.routeId, resultId: intent.resultId, targetSessionId, appliedAt: now(), verification}})
    if (continued) {
      await this.restoreContinuationPermissions()
      if (!recovered) await this.cancelOthersAfterAdoption(run, intent.routeId)
    }
    return continued
  }

  private async reconcileMainlineApplication(run: ComparisonRun, recheck = false): Promise<void> {
    const intent = run.applicationIntent
    if (!intent || (intent.uncertain && !recheck)) return
    const route = run.routes.find(candidate => candidate.id === intent.routeId)
    const stored = route && this.findResult(route, intent.resultId)
    const baseline = stored && routeBaseline(run, stored.attempt, stored.result)
    const status = baseline && stored.result.snapshot ? await checkComparisonApplication(baseline,
      stored.result.snapshot as ComparisonSnapshot, run.sourceCwd, intent.gitFingerprint) : 'uncertain'
    if (status === 'applied' && stored) {
      await this.finishMainlineApplication(run, intent, stored.result, true)
    } else {
      await this.mutate(run.id, saved => {
        if (status === 'unchanged') saved.applicationIntent = undefined
        else if (saved.applicationIntent) saved.applicationIntent.uncertain = true
      })
    }
  }

  async recheckApplication(id: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      await this.reconcileMainlineApplication(await this.read(id), true)
      return this.read(id)
    })
  }

  async previewApplication(id: string, routeId: string, resultId: string, toMainline = false) {
    const {run,result,baseline,targetSessionId,targetName}=await this.applicationContext(id,routeId,resultId,toMainline)
    const preview=await previewComparisonApplication(baseline,result.snapshot as ComparisonSnapshot,run.sourceCwd)
    const [source, targetBranch] = await Promise.all([this.native.observe(targetSessionId),
      gitWorktreeBranch(run.sourceCwd).catch(() => undefined)])
    const reason = run.applicationIntent ? '上次应用的写入结果待核对，请先检查目标文件。'
      : source.cwd !== run.sourceCwd ? `${targetName}的目录已变化，请重新核对目标。`
      : source.childrenKnown !== true ? `${targetName}的子任务状态未确认，暂不能应用代码。`
      : sourceBusy(source) ? `${targetName}或子任务仍在执行或排队，暂不能应用代码。` : undefined
    const fingerprint = toMainline ? applicationTargetFingerprint(preview.fingerprint, targetSessionId) : preview.fingerprint
    return {...preview, fingerprint, targetCwd: run.sourceCwd, targetBranch, targetSessionId,
      ...(reason ? {canApply: false, reason} : {})}
  }
  async applyApplication(id: string, routeId: string, resultId: string, fingerprint: string, toMainline = false) {
    return this.locked(id,async()=>{
      if (toMainline) await this.reconcileMainlineApplication(await this.read(id))
      const {run,result,baseline,targetSessionId,targetName}=await this.applicationContext(id,routeId,resultId,toMainline)
      if (run.applicationIntent) throw new ComparisonError('bad-state', '请先核对上次应用的写入结果。')
      const assertSourceIdle=async()=>{
        const source=await this.native.observe(targetSessionId)
        if(sourceBusy(source) || source.childrenKnown!==true) throw new ComparisonError('busy',`${targetName}或子任务仍在执行、排队或状态未确认，暂不能应用代码。`)
        if(source.cwd!==run.sourceCwd) throw new ComparisonError('bad-state',`${targetName}的目录已变化，请重新核对目标。`)
        return source
      }
      const operation: {intent?: ComparisonApplicationIntent} = {}
      await assertSourceIdle()
      const applied = {...await applyComparisonApplication(baseline, result.snapshot as ComparisonSnapshot,
        run.sourceCwd, fingerprint, async gitFingerprint => {
          const source = await assertSourceIdle()
          if (!toMainline) return
          await this.store.update(db => {
            const saved = db.runs.find(item => item.id === id)!
            operation.intent = {routeId, resultId, targetSessionId, gitFingerprint, startedAt: now(),
              sourceAtSeq: lastSourceEvent(source) ?? -1, previousContinuation: continuationCheckpoint(db, run.taskId)}
            saved.applicationIntent = operation.intent
          })
          const confirmed = await assertSourceIdle()
          if (lastSourceEvent(confirmed) !== lastSourceEvent(source)) {
            throw new ComparisonError('busy', `写入前${targetName}会话发生变化，请重新预览。`)
          }
        }, toMainline ? gitFingerprint => applicationTargetFingerprint(gitFingerprint, targetSessionId) : undefined),
        targetCwd: run.sourceCwd}
      if (!operation.intent) return applied
      if (!applied.applied) {
        await this.reconcileMainlineApplication(await this.read(id))
        const saved = await this.read(id)
        if (saved.appliedResult?.routeId === routeId && saved.appliedResult.resultId === resultId && !saved.applicationIntent) {
          return {...applied, applied: true, run: saved, sessionId: targetSessionId}
        }
        return {...applied, run: saved}
      }
      try {
        const continued = await this.finishMainlineApplication(run, operation.intent, result)
        return {...applied, run: await this.read(id), sessionId: targetSessionId,
          warning: continued ? undefined : `文件已应用。${targetName}位置已变化，请核对继续入口。`}
      } catch (error) {
        return {...applied, sessionId: targetSessionId,
          warning: `文件已应用。更新继续状态或待发队列时遇到问题：${message(error)}`}
      }
    })
  }

  private async restoreContinuationPermissions(db?: ComparisonDatabase): Promise<void> {
    db ??= await this.store.readMetadata()
    const current = new Set<string>()
    for (const continuation of Object.values(db.continuations)) {
      const run = db.runs.find(r => r.id === continuation.runId)
      if (!run?.selection || run.workbenchDeletion || run.selection.routeId !== continuation.routeId ||
          selectedSession(run, run.selection) !== continuation.sessionId) continue
      current.add(continuation.sessionId)
      this.native.allowComparisonSource?.(continuation.sessionId, true, Date.parse(run.selection.selectedAt),
        run.routes.find(route => route.id === continuation.routeId)?.implementationEnabled === true)
    }
    for (const previous of this.allowedSources) if (!current.has(previous)) this.native.allowComparisonSource?.(previous, false)
    this.allowedSources = current
  }

  tick(sessionEventsOnly = false): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.tickWork) return this.tickWork
    const work = this.runTick(sessionEventsOnly)
    this.tickWork = work
    const settled = () => {
      if (this.tickWork === work) this.tickWork = undefined
      this.scheduleSessionEventTick()
    }
    void work.then(settled, settled)
    return work
  }

  private async runTick(sessionEventsOnly: boolean): Promise<void> {
    const changedSessions = this.pendingTickSessions
    this.pendingTickSessions = new Set()
    const db = await this.store.readMetadata()
    if (!sessionEventsOnly) await this.restoreContinuationPermissions(db)
    const runs = db.runs.filter(run => run.phase !== 'cancelled' && !run.workbenchDeletion)
    const now = Date.now()
    const tracked = new Set<string>()
    const affected = new Set<string>()
    const hasNativeActivity = (run: ComparisonRun) => run.nativeWorkbench && !run.archivedAt && !run.dismissedAt &&
      !run.gitSetupRequired && !run.workbenchArchiveRollback && run.sourceAtSeq !== undefined && run.routes.some(route =>
        route.cwd && !route.cleanedAt && !route.detachedAt && !route.releasedWorktree && changedSessions.has(route.sessionId))
    let active = false
    for (const run of runs) {
      if (run.archivedAt || run.dismissedAt) continue
      const sources = [run.sourceSessionId, ...run.mainline?.children.map(child => child.sessionId) ?? [],
        ...run.waitingChildren?.map(child => child.sessionId) ?? [], ...run.routes.filter(route => !route.cleanedAt).map(route => route.sessionId)]
      for (const source of sources) {
        tracked.add(source)
        if (changedSessions.has(source)) affected.add(run.id)
      }
      active ||= Boolean((!run.gitSetupRequired && (run.phase === 'waiting_source' || run.phase === 'preparing')) ||
        run.mainline?.phase === 'running' || run.mainline?.phase === 'queued' ||
        (run.applicationIntent && !run.applicationIntent.uncertain) || run.routes.some(route =>
          route.dispatches.some(dispatch => !dispatch.result && unfinished.has(dispatch.phase) && dispatch.phase !== 'needs-attachments' &&
            (dispatch.phase !== 'uncertain' || now - Date.parse(dispatch.uncertainSince ?? dispatch.createdAt) < 90_000))))
    }
    this.trackedTickSessions = tracked
    this.hostTickDelay = active ? ACTIVE_HOST_TICK_MS : IDLE_HOST_TICK_MS
    if (!sessionEventsOnly) {
      const runIds = new Set(runs.map(run => run.id))
      for (const id of this.layoutChecks.keys()) if (!runIds.has(id)) this.layoutChecks.delete(id)
    }

    const reconcile = async (run: ComparisonRun) => {
      if (this.disposed) return
      if (run.applicationIntent && !run.applicationIntent.uncertain) {
        await this.locked(run.id, async () => this.reconcileMainlineApplication(await this.read(run.id))).catch(() => undefined)
      }
      if (['waiting_source','preparing'].includes(run.phase) && !run.gitSetupRequired) {
        const preparing = this.workbenchPreparations.get(run.id)
        if (preparing) {
          await preparing.completion
          if (this.disposed) return
          run = await this.readRunMetadata(run.id)
          if (run.gitSetupRequired || run.phase === 'cancelled') return
        }
        if (!run.gitSetupRequired && (run.phase === 'waiting_source' || run.phase === 'preparing')) {
          const prepare = () => this.advance(run.id)
          if (run.nativeWorkbench) await this.prepareWorkbenchInBackground(run.id, prepare)
          else await this.locked(run.id, prepare).catch(error => this.fail(run.id, error))
          return
        }
      }
      // Native input goes through the host composer, so it can end before polling has registered a dispatch.
      if (hasNativeActivity(run) || run.mainline?.phase==='running' || run.mainline?.phase==='queued' ||
          db.continuations[run.taskId]?.runId === run.id || run.routes.some(c=>c.dispatches.some(d=>!d.result && unfinished.has(d.phase)))) {
        await this.locked(run.id, () => this.refresh(run.id, false, 'workbench')).catch(() => undefined)
      }
    }
    const candidates = sessionEventsOnly ? runs.filter(run => affected.has(run.id)) : runs
    for (let index = 0; index < candidates.length && !this.disposed; index += 3) {
      await Promise.allSettled(candidates.slice(index, index + 3).map(reconcile))
    }
    if (!sessionEventsOnly) await this.maintainSnapshotStorage()
  }
}

import { type ComparisonService, ComparisonError } from './comparison.js'
import { createWorkbenchHttpHandler } from './api-transport.js'
import type { createSessionDeletion, createWorkbenchSessionDeletion } from './session-deletion.js'
import type { ComparisonMergeIntegration, ComparisonStandaloneStart, ComparisonStart } from './comparison-types.js'

export function requireString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ComparisonError('bad-request', 'missing or invalid "' + key + '"')
  }
  return value
}

export function requireSessionId(payload: Record<string, unknown>, key: string): string {
  const value = requireString(payload, key)
  if (value === '.' || value === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(value)) {
    throw new ComparisonError('bad-request', 'invalid "' + key + '"')
  }
  return value
}

export function createSessionManagementHandlers(comparisons: ComparisonService,
  sessionDeletion: ReturnType<typeof createSessionDeletion>,
  workbenchDeletion: ReturnType<typeof createWorkbenchSessionDeletion>) {
  const handlers = new Map<string, (payload: Record<string, unknown>) => Promise<unknown>>()
  handlers.set('native.session.delete.preview', p => sessionDeletion.preview(requireSessionId(p, 'sessionId')))
  handlers.set('native.session.delete', p => sessionDeletion.remove(requireSessionId(p, 'sessionId'), requireString(p, 'token')))
  handlers.set('comparison.workbench.delete.preview', p => workbenchDeletion.preview(requireString(p, 'runId')))
  handlers.set('comparison.workbench.delete', p => workbenchDeletion.remove(requireString(p, 'runId'), requireString(p, 'token')))
  handlers.set('comparison.workbench.close', p => comparisons.closeBlankWorkbench(requireString(p, 'runId'), p.sessionIds, p.keep === true))
  return handlers
}

function optionalString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') {
    throw new ComparisonError('bad-request', '"' + key + '" must be a string')
  }
  return value
}


function mergeIntegration(payload: Record<string, unknown>): ComparisonMergeIntegration | undefined {
  if (payload.merge === undefined) return
  if (!payload.merge || typeof payload.merge !== 'object' || Array.isArray(payload.merge)) {
    throw new ComparisonError('bad-request', '合入接续需要确认目标分支、目录和采纳记录。')
  }
  const merge = payload.merge as Record<string, unknown>
  return {targetBranch: requireString(merge, 'targetBranch'), targetCwd: requireString(merge, 'targetCwd'),
    decisionId: optionalString(merge, 'decisionId')}
}

export function createComparisonHandlers(comparisons: ComparisonService, {
  requireWorkbenchWorktrees = false, directWorktreeCleanupOnly = false, workbenchCleanupActions = false, isolateNextRound = false,
} = {}) {
  function chatOnlyLaunch(payload: Record<string, unknown>): boolean {
    if (requireWorkbenchWorktrees && payload.chatOnly === true) {
      throw new ComparisonError('git-setup-required', '新窗口需要独立工作树。请重新打开工作台以准备 Git。')
    }
    return payload.chatOnly === true
  }
  function launchPayload(payload: Record<string, unknown>) {
    if (!requireWorkbenchWorktrees || payload.nativeWorkbench !== true) return payload
    chatOnlyLaunch(payload)
    return {...payload, requireGitChoice: true}
  }
  const handlers = new Map<string, (payload: Record<string, unknown>) => Promise<unknown>>()
  handlers.set('comparison.prepare', p => comparisons.prepare(requireString(p, 'sourceSessionId'), p.nativeWorkbench === true))
  handlers.set('comparison.projects', () => comparisons.projects())
  handlers.set('comparison.standalone.prepare', p => comparisons.prepareStandalone(optionalString(p, 'cwd'),
    optionalString(p, 'contextSessionId'), p.layoutManaged === true, p.nativeWorkbench === true))
  handlers.set('comparison.worktree.directory.check', p => comparisons.checkWorktreeDirectory(requireString(p, 'path')))
  handlers.set('comparison.standalone.open', p => comparisons.openStandalone(launchPayload(p) as unknown as ComparisonStandaloneStart))
  handlers.set('comparison.layout.model.select', p => comparisons.selectLayoutModel(requireString(p, 'sessionId'), p.selection))
  handlers.set('comparison.task.model.get', p => comparisons.readTaskModel(requireString(p, 'sessionId')))
  handlers.set('comparison.task.model.select', p => comparisons.selectTaskModel(requireString(p, 'sessionId'), p.selection))
  handlers.set('comparison.settings.get', () => comparisons.settings())
  handlers.set('comparison.settings.save', p => comparisons.saveSettings(p.settings, p.layoutModelChanges))
  handlers.set('comparison.start', p => comparisons.start(launchPayload(p) as unknown as ComparisonStart))
  handlers.set('comparison.get', p => comparisons.get(requireString(p, 'runId'), true,
    p.includePreparationProgress === true, p.includeResultProgress === true, p.view === 'workbench' ? 'workbench' : undefined))
  handlers.set('comparison.git.status', p => comparisons.gitStatus(requireString(p, 'runId'), optionalString(p, 'routeId'), p.activeOnly === true,
    p.includeTarget !== false))
  handlers.set('comparison.git.commit.preview', p => comparisons.previewCandidateCommit(requireString(p, 'runId'), requireString(p, 'routeId')))
  handlers.set('comparison.git.conflict.ready', p => comparisons.candidateConflictReady(requireString(p, 'runId'),
    requireString(p, 'routeId'), requireString(p, 'sourceHead'), requireString(p, 'targetHead')))
  handlers.set('comparison.git.commit.apply', p => comparisons.commitCandidateFiles(requireString(p, 'runId'), requireString(p, 'routeId'),
    requireString(p, 'fingerprint'), p.paths, requireString(p, 'message')))
  handlers.set('comparison.git.inspect', p => comparisons.inspectGit(requireString(p, 'cwd')))
  handlers.set('comparison.git.initial.preview', p => comparisons.previewInitialGit(requireString(p, 'cwd')))
  handlers.set('comparison.git.initial.commit', p => comparisons.commitInitialGit(requireString(p, 'cwd'), requireString(p, 'fingerprint'), p.paths))
  handlers.set('comparison.git.launch', p => comparisons.resumeGitLaunch(requireString(p, 'runId'), chatOnlyLaunch(p)))
  handlers.set('comparison.git.integration.preview', p => comparisons.previewIntegration(requireString(p, 'runId'),
    p.routeIds, mergeIntegration(p), optionalString(p, 'continuationResultId'), p.continueInTarget === true, p.beforeAdoption === true,
    p.adoptionDecisionId === undefined ? undefined : requireString(p, 'adoptionDecisionId')))
  handlers.set('comparison.git.integration.apply', p => comparisons.applyIntegration(requireString(p, 'runId'),
    requireString(p, 'fingerprint'), p.routeIds, mergeIntegration(p), optionalString(p, 'continuationResultId'), p.continueInTarget === true,
    p.adoptionDecisionId === undefined ? undefined : requireString(p, 'adoptionDecisionId')))
  if (directWorktreeCleanupOnly || workbenchCleanupActions) {
    handlers.set('comparison.git.integration.cleanup', p => comparisons.cleanupAfterIntegration(requireString(p, 'runId'),
      requireString(p, 'integrationId')))
    handlers.set('comparison.git.integration.alternatives.preview', p => comparisons.previewIntegrationAlternatives(requireString(p, 'runId'),
      requireString(p, 'routeId'), requireString(p, 'targetHead')))
    handlers.set('comparison.git.integration.alternatives.cleanup', p => comparisons.cleanupIntegrationAlternatives(requireString(p, 'runId'),
      requireString(p, 'integrationId'), p.items, optionalString(p, 'operationId')))
  }
  handlers.set('comparison.git.continuation.preview', p => comparisons.previewMergeContinuation(requireString(p, 'runId'), requireString(p, 'receiptId')))
  handlers.set('comparison.git.merge.continue', p => comparisons.continueAfterMerge(requireString(p, 'runId'), requireString(p, 'mergeId'),
    optionalString(p, 'confirmedHead')))
  handlers.set('comparison.git.integration.continue', p => comparisons.continueAfterIntegration(requireString(p, 'runId'), requireString(p, 'integrationId'),
    optionalString(p, 'confirmedHead')))
  handlers.set('comparison.worktree.list', p => comparisons.worktreeOptions(requireString(p, 'runId')))
  handlers.set('comparison.worktree.create', p => comparisons.createProjectWorktree(requireString(p, 'runId'), p.workspace))
  handlers.set('comparison.worktree.set', p => comparisons.setWorktree(requireString(p, 'runId'), requireString(p, 'routeId'), p.workspace))
  if (directWorktreeCleanupOnly || workbenchCleanupActions) {
    handlers.set('comparison.worktree.released', () => comparisons.releasedWorktreeSessions())
    handlers.set('comparison.worktree.resume', p => comparisons.resumeReleasedWorktree(requireString(p, 'runId'), requireString(p, 'routeId')))
  }
  handlers.set('comparison.worktree.cancel', p => comparisons.cancelWorktreeTransition(requireString(p, 'runId'), requireString(p, 'routeId')))
  handlers.set('comparison.worktree.branch', p => comparisons.switchWorktreeBranch(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'branch')))
  handlers.set('comparison.list', p => comparisons.list(p.entry === 'standalone' ? '' : requireString(p, 'sourceSessionId'), p.entry === 'standalone' ? 'standalone' : undefined))
  handlers.set('comparison.workbenches', p => {
    const {archiveFilter} = p
    if (archiveFilter !== undefined && archiveFilter !== 'active' && archiveFilter !== 'archived' && archiveFilter !== 'all') {
      throw new ComparisonError('bad-request', '无效的工作台归档筛选。')
    }
    return comparisons.workbenches(optionalString(p, 'cwd'), optionalString(p, 'sessionId'), p.includePending === true, archiveFilter)
  })
  handlers.set('comparison.workbench.rename', p => comparisons.renameWorkbench(requireString(p, 'runId'), p.title))
  handlers.set('comparison.workbench.dissolve', p => comparisons.dissolveWorkbench(requireString(p, 'runId')))
  handlers.set('comparison.workbench.archive', p => comparisons.setWorkbenchArchived(requireString(p, 'runId'), true))
  handlers.set('comparison.workbench.unarchive', p => comparisons.setWorkbenchArchived(requireString(p, 'runId'), false,
    optionalString(p, 'archivedAt')))
  handlers.set('comparison.workbench.archive.recover', p => comparisons.recoverWorkbenchArchive(requireString(p, 'runId')))
  handlers.set('comparison.workbench.window.detach', p => comparisons.setWorkbenchWindowAttached(requireString(p, 'runId'), requireString(p, 'routeId'), false))
  handlers.set('comparison.workbench.window.attach', p => comparisons.setWorkbenchWindowAttached(requireString(p, 'runId'), requireString(p, 'routeId'), true))
  handlers.set('comparison.workbench.window.order', p => comparisons.reorderWorkbenchWindows(requireString(p, 'runId'), p.windowIds, p.expectedWindowIds))
  handlers.set('comparison.workbench.resize.preview', p => comparisons.previewWorkbenchResize(requireString(p, 'runId'), p.layout, p.windowIds))
  handlers.set('comparison.workbench.resize', p => comparisons.resizeWorkbench(requireString(p, 'runId'), p.layout, p.windowIds, p.removeIds, p.base))
  handlers.set('comparison.notifications', p => comparisons.notifications(requireString(p, 'sourceSessionId'), optionalString(p, 'since'), p.summaryOnly === true))
  handlers.set('comparison.dispatch', p => comparisons.dispatch(requireString(p, 'runId'), requireString(p, 'routeId'), p.receipts as string[]))
  handlers.set('comparison.retry', p => comparisons.retry(requireString(p, 'runId'), optionalString(p, 'routeId'), p.fromBaseline === true))
  handlers.set('comparison.followup', p => comparisons.followup(requireString(p, 'runId'), p as any))
  handlers.set('comparison.followup.deliver', p => comparisons.deliverFollowup(requireString(p, 'runId'), p as any))
  handlers.set('comparison.followup.check', p => comparisons.checkFollowup(requireString(p, 'runId'), p.routeIds))
  handlers.set('comparison.followup.reserve', p => comparisons.reserveFollowup(requireString(p, 'runId'), p as any))
  if (isolateNextRound) {
    handlers.set('comparison.round.prepare', p => comparisons.prepareAdoptionRound(requireString(p, 'runId'), requireString(p, 'decisionId'), p.routeIds))
    handlers.set('comparison.round.progress', p => comparisons.getAdoptionRoundProgress(requireString(p, 'runId'), requireString(p, 'decisionId')))
  }
  handlers.set('comparison.followup.retry', p => comparisons.retryBroadcastTarget(requireString(p, 'runId'), requireString(p, 'broadcastId'),
    requireString(p, 'routeId'), requireString(p, 'dispatchId'), p.attachmentReceipts, optionalString(p, 'uploadError')))
  handlers.set('comparison.selection.cleanup.preview', p => comparisons.previewSelectionCleanup(requireString(p, 'runId'), requireString(p, 'routeId')))
  if (directWorktreeCleanupOnly || workbenchCleanupActions && isolateNextRound) {
    handlers.set('comparison.adoption.cleanup.preview', p => comparisons.previewAdoptionCleanup(requireString(p, 'runId'),
      requireString(p, 'routeId'), optionalString(p, 'decisionId'), optionalString(p, 'integrationId'), p.routeIds))
    handlers.set('comparison.adoption.cleanup.apply', p => comparisons.cleanupAdoptionAlternatives(requireString(p, 'runId'),
      requireString(p, 'routeId'), requireString(p, 'decisionId'), p.items, optionalString(p, 'integrationId'), p.recheck === true, optionalString(p, 'operationId')))
  }
  handlers.set('comparison.select', p => comparisons.select(requireString(p, 'runId'), requireString(p, 'routeId'), optionalString(p, 'resultId'),
    p.continueCurrent === true, optionalString(p, 'cleanupFingerprint'),
    p.expectedDecisionId === null ? null : optionalString(p, 'expectedDecisionId')))
  handlers.set('comparison.task.adoption.preview', p => comparisons.previewTaskAdoption(requireString(p, 'runId'),
    requireString(p, 'routeId'), requireString(p, 'resultId'), p.includeCleanup !== false))
  handlers.set('comparison.task.adoption.confirm', p => comparisons.confirmTaskAdoption(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), requireString(p, 'fingerprint'), optionalString(p, 'cleanupFingerprint')))
  handlers.set('comparison.task.adoption.recovery.preview', p => comparisons.previewTaskAdoptionRecovery(requireString(p, 'runId')))
  handlers.set('comparison.task.adoption.recovery.resolve', p => comparisons.resolveTaskAdoptionRecovery(requireString(p, 'runId'), requireString(p, 'fingerprint'), p.action))
  handlers.set('comparison.implementation.prepare', p => comparisons.prepareImplementation(requireString(p, 'runId'),
    requireString(p, 'routeId'), requireString(p, 'sessionId'), requireString(p, 'decisionId'), p.initialCommit))
  handlers.set('comparison.cancel', p => comparisons.cancel(requireString(p, 'runId'), optionalString(p, 'routeId'),
    optionalString(p, 'dispatchId'), p.preparationOnly === true))
  handlers.set('comparison.dismiss', p => comparisons.dismiss(requireString(p, 'runId')))
  if (directWorktreeCleanupOnly || workbenchCleanupActions) {
    handlers.set('comparison.dismiss.preview', p => comparisons.previewDismissCleanup(requireString(p, 'runId')))
    handlers.set('comparison.dismiss.cleanup', p => comparisons.cleanupDismissedWorktrees(requireString(p, 'runId'), p.items, undefined, optionalString(p, 'operationId'), p.endComparison === true))
    handlers.set('comparison.cleanup.progress', async p => comparisons.windowCleanupProgress(requireString(p, 'runId'), requireString(p, 'operationId')))
  }
  handlers.set('comparison.forget', p => comparisons.forgetRun(requireString(p, 'runId')).then(() => ({ forgotten: true })))
  handlers.set('comparison.cancelLayout', p => comparisons.cancelLayout(requireString(p, 'runId')))
  handlers.set('comparison.confirmLayout', p => comparisons.confirmLayout(requireString(p, 'runId'), p.layout, p.mode))
  handlers.set('comparison.unselect', p => comparisons.unselect(requireString(p, 'runId')))
  handlers.set('comparison.restore', p => comparisons.restore(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), p.createWorktree === true))
  handlers.set('comparison.application.preview', p => comparisons.previewApplication(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), p.toMainline === true))
  handlers.set('comparison.application.apply', p => comparisons.applyApplication(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), requireString(p, 'fingerprint'), p.toMainline === true))
  handlers.set('comparison.application.recheck', p => comparisons.recheckApplication(requireString(p, 'runId')))
  if (!directWorktreeCleanupOnly) {
    handlers.set('comparison.cleanup.preview', p => comparisons.previewCleanup(requireString(p, 'runId'), optionalString(p, 'worktreeId')))
    handlers.set('comparison.cleanup.apply', p => comparisons.cleanup(requireString(p, 'runId'), requireString(p, 'fingerprint'), optionalString(p, 'worktreeId')))
    handlers.set('comparison.cleanup.detached.preview', p => comparisons.previewDetachedCleanup(requireString(p, 'runId'), p.routeIds))
    handlers.set('comparison.cleanup.detached', p => comparisons.cleanupDetached(requireString(p, 'runId'), p.routeIds, p.items))
    handlers.set('comparison.cleanup.project.preview', p => comparisons.previewProjectCleanup(requireString(p, 'cwd')))
    handlers.set('comparison.cleanup.project.apply', p => comparisons.cleanupProjectWorktrees(requireString(p, 'cwd'), p.items))
    handlers.set('comparison.cleanup.project.restore', p => comparisons.changeProjectWorktree(requireString(p, 'cwd'),
      requireString(p, 'id'), requireString(p, 'fingerprint'), 'restore'))
    handlers.set('comparison.cleanup.restore', p => comparisons.restoreCleaned(requireString(p, 'runId'), requireString(p, 'routeId'),
      optionalString(p, 'fingerprint'), optionalString(p, 'worktreeId')))
  }
  handlers.set('comparison.cleanup.delete.preview', p => comparisons.previewDirectCleanup(requireString(p, 'runId'), p.routeIds))
  handlers.set('comparison.cleanup.delete', p => comparisons.deleteDirectCleanup(requireString(p, 'runId'), p.items, p.routeIds))
  handlers.set('comparison.cleanup.project.delete.preview', p => comparisons.previewDirectProjectCleanup(requireString(p, 'cwd'), optionalString(p, 'id')))
  handlers.set('comparison.cleanup.project.delete', p => comparisons.deleteProjectWorktrees(requireString(p, 'cwd'), p.items,
    p.skipProjectPreview === true))
  handlers.set('comparison.cleanup.project.purge', p => comparisons.changeProjectWorktree(requireString(p, 'cwd'),
    requireString(p, 'id'), requireString(p, 'fingerprint'), 'purge',
    !directWorktreeCleanupOnly && p.deleteBranch === true ? requireString(p, 'branchFingerprint') : undefined, directWorktreeCleanupOnly))
  handlers.set('comparison.cleanup.purge', p => comparisons.purgeCleaned(requireString(p, 'runId'), requireString(p, 'routeId'),
    requireString(p, 'fingerprint'), optionalString(p, 'worktreeId'),
    !directWorktreeCleanupOnly && p.deleteBranch === true ? requireString(p, 'branchFingerprint') : undefined, directWorktreeCleanupOnly))
  return handlers
}

/** JSON transport only. Authentication remains the host adapter's responsibility. */
export function createComparisonHttpHandler(comparisons: ComparisonService) {
  return createWorkbenchHttpHandler(createComparisonHandlers(comparisons))
}

import type { ComparisonDatabase } from './comparison-store.js'
import type { ComparisonResult, ComparisonRun, ComparisonSelection } from './comparison-types.js'
import { hasRetainedWorktrees } from './comparison-types.js'
import { ComparisonError, isWorkbenchRouteSession, workbenchGroup, workbenchMembers } from './comparison-helpers.js'

function referencedByOtherWorkbench(db: ComparisonDatabase, runId: string, id: string): boolean {
  return db.runs.some(other => other.id !== runId && (runReferencesSession(other, id) ||
    other.workbenchDeletion?.some(job => job.sessionId === id) ||
    other.taskAdoption?.cleanup?.items.some(item => item.sessionRevisions.some(session => session.sessionId === id)))) ||
    Object.entries(db.continuations).some(([taskId, item]) => item.runId !== runId && (taskId === id || item.sessionId === id))
}

export function exclusiveWorkbenchMembers(db: ComparisonDatabase, run: ComparisonRun): string[] {
  return workbenchMembers(run, new Set()).filter(member => member.createdByWorkbench && !member.unavailable &&
    member.sessionId !== run.mainline?.sessionId && member.sessionId !== run.taskId &&
    !referencedByOtherWorkbench(db, run.id, member.sessionId)).map(member => member.sessionId).sort()
}

export function workbenchDeletionScope(db: ComparisonDatabase, run: ComparisonRun) {
  const unsettledCleanup = run.routes.some(route => !route.purgedAt &&
    (!route.quarantinePath && Boolean(route.cleanedAt || route.cleanupArchivedSessionIds) || Boolean(route.purgeIntent))) ||
    run.retainedWorktrees?.some(worktree => !worktree.purgedAt &&
      (worktree.recyclePending || worktree.purgeIntent || !worktree.quarantinePath && worktree.cleanupArchivedSessionIds?.length))
  if (unsettledCleanup) {
    throw new ComparisonError('busy', '组合的工作树操作尚未完成。请打开「清理工作树」核对后，再删除组合。', 409)
  }
  if (['preparing', 'waiting_source'].includes(run.phase) || run.applicationIntent ||
      (run.taskAdoption && (!run.taskAdoption.confirmedAt || (run.taskAdoption.cleanup && !run.taskAdoption.cleanup.completedAt))) ||
      run.merges?.some(merge => merge.status !== 'applied') || run.integrationIntents?.length ||
      run.routes.some(route => route.pendingWorkspace || route.workspaceTransition || route.purgeIntent || route.directDeleteIntent || route.implementationPreparation)) {
    throw new ComparisonError('busy', '工作台正在准备、采纳结果或修改工作区。操作结束后可以删除组合会话。', 409)
  }
  const exclusive = new Set<string>()
  const preserved = new Set<string>(run.entry === 'standalone' ? [] : [run.sourceSessionId, run.taskId])
  if (run.mainline) preserved.add(run.mainline.sessionId)
  for (const route of run.routes) {
    const attempts = [route, ...route.priorAttempts ?? []]
    for (const attempt of attempts) {
      const owned = !route.detachedAt && isWorkbenchRouteSession(route, attempt.sessionId)
      ;(owned ? exclusive : preserved).add(attempt.sessionId)
    }
    for (const worktree of run.retainedWorktrees ?? []) {
      if (worktree.routeId === route.id && !route.detachedAt && isWorkbenchRouteSession(route, worktree.sessionId)) {
        exclusive.add(worktree.sessionId)
      }
    }
  }
  const isShared = (id: string) => preserved.has(id) || referencedByOtherWorkbench(db, run.id, id)
  for (const id of exclusive) {
    if (!isShared(id)) continue
    exclusive.delete(id)
    preserved.add(id)
  }
  const directories = new Set([run.sourceCwd])
  for (const worktree of run.retainedWorktrees ?? []) if (!worktree.purgedAt) directories.add(worktree.path)
  for (const route of run.routes) {
    for (const path of [...sessionWorkDirectories(run, route.sessionId),
      ...(route.priorAttempts ?? []).map(attempt => attempt.cwd)]) {
      if (path) directories.add(path)
    }
  }
  const managedBranches = [...new Set([...run.routes.filter(route => !route.purgedBranchRemoved).map(route => route.allocatedWorktree),
    ...run.retainedWorktrees?.filter(worktree => !worktree.purgedBranchRemoved).map(worktree => worktree.allocation) ?? []].flatMap(allocation =>
      allocation?.linked?.ready && allocation.createdBranch === allocation.branch ? [allocation.branch] : []))].sort()
  const {title, generatedTitle} = workbenchGroup(run, workbenchMembers(run, new Set()))
  return {
    title, generatedTitle,
    sessionIds: [...exclusive].sort(), preservedSessionIds: [...preserved], directories: [...directories].filter(Boolean),
    confirmedSessions: run.workbenchDeletion ?? [], managedBranches,
    isShared,
  }
}

export function removeWorkbenchConversation(db: ComparisonDatabase, runId: string, sessionIds: ReadonlySet<string>) {
  db.runs = db.runs.filter(run => run.id !== runId)
  for (const run of db.runs) {
    if (run.parentRunId === runId) run.parentRunId = undefined
    if (run.applicationIntent?.previousContinuation?.runId === runId) run.applicationIntent.previousContinuation = undefined
    for (const selection of [run.selection, ...run.selectionHistory ?? []]) {
      if (selection?.priorDecision?.runId === runId) selection.priorDecision = undefined
    }
  }
  for (const [taskId, continuation] of Object.entries(db.continuations)) {
    if (continuation.runId === runId) delete db.continuations[taskId]
  }
  for (const slots of Object.values(db.layoutModelRevisions ?? {})) {
    for (const revision of slots ?? []) if (revision?.sessionId && sessionIds.has(revision.sessionId)) {
      revision.sessionId = undefined
      revision.seq = undefined
    }
  }
}

export function runReferencesSession(run: ComparisonRun, sessionId: string): boolean {
  return run.sourceSessionId === sessionId || run.taskId === sessionId || run.mainline?.sessionId === sessionId ||
    Boolean(run.mainline?.children.some(child => child.sessionId === sessionId || child.parentSessionId === sessionId)) ||
    Boolean(run.waitingChildren?.some(child => child.sessionId === sessionId || child.parentSessionId === sessionId)) ||
    Boolean(run.retainedWorktrees?.some(worktree => worktree.sessionId === sessionId ||
      worktree.cleanupArchivedSessionIds?.includes(sessionId))) ||
    run.routes.some(route => route.sessionId === sessionId || route.cleanupArchivedSessionIds?.includes(sessionId) ||
      [route.implementationPreparation, ...route.implementationPreparationHistory ?? []].some(preparation => preparation &&
        (preparation.fromSessionId === sessionId || `session-comparison-${route.id}-${preparation.attempt}` === sessionId)) ||
      route.priorAttempts?.some(attempt => attempt.sessionId === sessionId)) ||
    [run.selection, ...run.selectionHistory ?? []].some(selection =>
      selection?.sessionId === sessionId || selection?.priorSessionId === sessionId) ||
    run.applicationIntent?.previousContinuation?.sessionId === sessionId
}

export function sessionWorkDirectories(run: ComparisonRun, sessionId: string): string[] {
  const directories: Array<string | undefined> = []
  if (run.sourceSessionId === sessionId) directories.push(run.sourceCwd)
  if (run.mainline?.sessionId === sessionId) directories.push(run.mainline.cwd)
  for (const worktree of run.retainedWorktrees ?? []) {
    if (worktree.sessionId === sessionId && !worktree.purgedAt) directories.push(worktree.path, worktree.quarantinePath)
  }
  for (const route of run.routes) {
    if (route.sessionId === sessionId) {
      directories.push(route.cwd, route.repoRoot, route.allocatedWorktree?.path, route.pendingWorkspace?.allocated?.path,
        route.workspaceTransition?.allocated?.path, route.implementationPreparation?.allocated?.path,
        route.quarantinePath, ...route.previousManagedWorktrees ?? [])
      directories.push(...(route.implementationPreparationHistory ?? []).map(preparation => preparation.allocated?.path))
    }
    for (const preparation of [route.implementationPreparation, ...route.implementationPreparationHistory ?? []]) {
      if (preparation && (preparation.fromSessionId === sessionId || `session-comparison-${route.id}-${preparation.attempt}` === sessionId)) {
        directories.push(preparation.allocated?.path)
      }
    }
    for (const attempt of route.priorAttempts ?? []) if (attempt.sessionId === sessionId) directories.push(attempt.cwd)
  }
  return directories.filter((path): path is string => Boolean(path))
}

/** Remove conversation metadata only. The snapshots and working directories hold code. */
export function removeSessionFromComparisons(db: ComparisonDatabase, sessionId: string): string[] {
  const touched: string[] = []
  const removedRuns = new Set<string>()
  const removedResults = new Set<string>()
  const restoredFromSession = new Set<string>()
  const removedDecisions = new Map<string, Set<string>>()
  const recordResults = (results: Array<ComparisonResult | undefined>) => {
    for (const result of results) if (result) removedResults.add(result.id)
  }
  for (const run of db.runs) {
    if (!runReferencesSession(run, sessionId)) continue
    touched.push(run.id)
    const removedRoutes = new Set(run.routes.filter(route => route.sessionId === sessionId).map(route => route.id))
    const removeMainline = run.sourceSessionId === sessionId || run.mainline?.sessionId === sessionId
    if (removeMainline) {
      if (run.restoration) restoredFromSession.add(run.id)
      removedRoutes.add('mainline')
      recordResults([run.mainline?.result, ...run.mainline?.results ?? []])
      run.mainline = undefined
    } else if (run.mainline) {
      run.mainline.children = run.mainline.children.filter(child =>
        child.sessionId !== sessionId && child.parentSessionId !== sessionId)
    }
    run.waitingChildren = run.waitingChildren?.filter(child =>
      child.sessionId !== sessionId && child.parentSessionId !== sessionId)
    const removeSelection = (selection: ComparisonSelection) => {
      if (!removedRoutes.has(selection.routeId) && selection.sessionId !== sessionId) {
        // Removing an earlier route invalidates its undo target, not the current
        // mainline (or selected winner) that has already received the result.
        if (selection.priorSessionId === sessionId) {
          selection.priorSessionId = selection.sessionId ??
            run.routes.find(route => route.id === selection.routeId)?.sessionId ?? run.sourceSessionId
          selection.priorDecision = undefined
        }
        return false
      }
      const decisions = removedDecisions.get(run.id) ?? new Set<string>()
      decisions.add(selection.decisionId ?? selection.selectedAt)
      removedDecisions.set(run.id, decisions)
      return true
    }
    if (run.selection && removeSelection(run.selection)) run.selection = undefined
    run.selectionHistory = run.selectionHistory?.filter(selection => !removeSelection(selection))
    if (run.appliedResult && (removeMainline || removedRoutes.has(run.appliedResult.routeId))) run.appliedResult = undefined
    if (run.applicationIntent && (removeMainline || removedRoutes.has(run.applicationIntent.routeId))) {
      run.applicationIntent = undefined
    } else if (run.applicationIntent?.previousContinuation?.sessionId === sessionId) {
      run.applicationIntent.previousContinuation = undefined
    }
    for (const route of run.routes) {
      if (route.sessionId === sessionId) {
        recordResults([route.result, ...route.dispatches.map(dispatch => dispatch.result)])
      }
      for (const attempt of route.priorAttempts ?? []) {
        if (attempt.sessionId !== sessionId && route.sessionId !== sessionId) continue
        recordResults([attempt.result, ...(attempt.dispatches ?? []).map(dispatch => dispatch.result)])
      }
      route.priorAttempts = route.priorAttempts?.filter(attempt => attempt.sessionId !== sessionId)
      route.implementationPreparationHistory = route.implementationPreparationHistory?.filter(preparation =>
        `session-comparison-${route.id}-${preparation.attempt}` !== sessionId && preparation.fromSessionId !== sessionId)
      if (route.implementationPreparation && `session-comparison-${route.id}-${route.implementationPreparation.attempt}` === sessionId) {
        route.implementationPreparation = undefined
      }
      route.cleanupArchivedSessionIds = route.cleanupArchivedSessionIds?.filter(id => id !== sessionId)
    }
    run.routes = run.routes.filter(route => route.sessionId !== sessionId && !(removeMainline && route.id === 'mainline'))
    if (run.workbenchStandaloneSessionIds?.includes(sessionId)) {
      run.workbenchStandaloneSessionIds = run.workbenchStandaloneSessionIds.filter(id => id !== sessionId)
    }
    run.broadcasts = run.broadcasts?.flatMap(batch => {
      const routeIds = batch.routeIds.filter(id => !removedRoutes.has(id))
      return routeIds.length ? [{...batch, routeIds, ...(removeMainline ? {mainlineResultId: undefined} : {})}] : []
    })
    if (!run.routes.length && !run.mainline && !hasRetainedWorktrees(run)) {
      removedRuns.add(run.id)
      continue
    }
    if (run.sourceSessionId === sessionId) {
      run.entry = 'standalone'
      run.sourceSessionId = `standalone-${run.id}`
      run.taskId = run.sourceSessionId
      run.trigger = 'manual'
      run.triggerKey = undefined
      run.sourceToolCallId = undefined
      run.sourceTurnStartSeq = undefined
      run.sourceRequestSeq = undefined
      run.workbenchSourceSeq = undefined
      run.waitingChildren = undefined
      run.waitReason = undefined
      run.workbenchName = undefined
      run.question = ''
      run.attachments = []
    }
    if (run.taskId === sessionId) run.taskId = run.sourceSessionId
    if (removedRoutes.size) {
      // A layout describes the remaining real windows. Don't re-create a deleted window on reopen.
      run.layout = undefined
      run.conversationStarted = undefined
    }
  }
  db.runs = db.runs.filter(run => !removedRuns.has(run.id))
  for (const run of db.runs) {
    if (run.parentRunId && removedRuns.has(run.parentRunId)) run.parentRunId = undefined
    const dropRestored = restoredFromSession.has(run.id) ||
      (run.restoration !== undefined && removedResults.has(run.restoration.resultId))
    if (dropRestored) {
      run.restoration = undefined
      run.question = ''
      run.conversationStarted = undefined
      if (!touched.includes(run.id)) touched.push(run.id)
    }
    const scrubResult = (result: ComparisonResult | undefined) => {
      if (!result?.tests?.some(test => test.provenance?.sessionId === sessionId)) return
      result.tests = result.tests.filter(test => test.provenance?.sessionId !== sessionId)
    }
    scrubResult(run.mainline?.result)
    for (const result of run.mainline?.results ?? []) scrubResult(result)
    for (const route of run.routes) {
      for (const attempt of [route, ...route.priorAttempts ?? []]) {
        const copied = attempt.restoredResult
        if (copied && (dropRestored || removedResults.has(copied.id))) {
          attempt.restoredResult = undefined
          if (attempt.result?.id === copied.id) attempt.result = undefined
          if (run.selection?.resultId === copied.id) run.selection = undefined
          run.selectionHistory = run.selectionHistory?.filter(selection => selection.resultId !== copied.id)
        }
        scrubResult(attempt.result)
        scrubResult(attempt.restoredResult)
        for (const dispatch of attempt.dispatches ?? []) scrubResult(dispatch.result)
      }
    }
    for (const selection of [run.selection, ...run.selectionHistory ?? []]) {
      const prior = selection?.priorDecision
      if (selection && prior && (removedRuns.has(prior.runId) || removedDecisions.get(prior.runId)?.has(prior.decisionId))) {
        selection.priorDecision = undefined
      }
    }
  }
  for (const [taskId, continuation] of Object.entries(db.continuations)) {
    const run = db.runs.find(candidate => candidate.id === continuation.runId)
    if (taskId === sessionId || continuation.sessionId === sessionId || !run ||
        (touched.includes(run.id) && (!run.selection || run.taskId !== taskId))) {
      delete db.continuations[taskId]
    }
  }
  for (const slots of Object.values(db.layoutModelRevisions ?? {})) {
    for (const revision of slots ?? []) if (revision?.sessionId === sessionId) {
      revision.sessionId = undefined
      revision.seq = undefined
    }
  }
  return touched
}

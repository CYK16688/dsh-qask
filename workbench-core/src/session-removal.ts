import type { ComparisonDatabase } from './comparison-store.js'
import type { ComparisonResult, ComparisonRun, ComparisonSelection } from './comparison-types.js'

export function runReferencesSession(run: ComparisonRun, sessionId: string): boolean {
  return run.sourceSessionId === sessionId || run.taskId === sessionId || run.mainline?.sessionId === sessionId ||
    Boolean(run.mainline?.children.some(child => child.sessionId === sessionId || child.parentSessionId === sessionId)) ||
    Boolean(run.waitingChildren?.some(child => child.sessionId === sessionId || child.parentSessionId === sessionId)) ||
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
  for (const route of run.routes) {
    if (route.sessionId === sessionId) {
      directories.push(route.cwd, route.repoRoot, route.allocatedWorktree?.path, route.pendingWorkspace?.allocated?.path,
        route.implementationPreparation?.allocated?.path, route.quarantinePath)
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
    run.broadcasts = run.broadcasts?.flatMap(batch => {
      const routeIds = batch.routeIds.filter(id => !removedRoutes.has(id))
      return routeIds.length ? [{...batch, routeIds, ...(removeMainline ? {mainlineResultId: undefined} : {})}] : []
    })
    if (!run.routes.length && !run.mainline) {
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

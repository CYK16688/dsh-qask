// ../workbench-core/src/comparison-types.ts
var unfinishedComparisonPhases = /* @__PURE__ */ new Set([
  "pending",
  "preparing",
  "needs-attachments",
  "queued",
  "sent",
  "steered",
  "running",
  "uncertain"
]);
function canCancelComparisonDispatch(dispatch) {
  return dispatch.origin !== "native" && !dispatch.result && dispatch.phase !== "running" && (dispatch.phase === "not-sent" || unfinishedComparisonPhases.has(dispatch.phase));
}
function orderedWorkbenchWindowIds(windowOrder, windowIds) {
  const remaining = new Set(windowIds);
  const ordered = windowOrder?.filter((id) => remaining.delete(id)) ?? [];
  return [...ordered, ...remaining];
}
function hasWorkbenchConversation(run) {
  if (run.conversationStarted === true) return true;
  return run.routes.some((route) => {
    if (route.sessionId === run.sourceSessionId) {
      return route.dispatches.some((dispatch) => dispatch.result && (dispatch.origin !== "native" || dispatch.createdAt >= run.createdAt));
    }
    return route.result || route.restoredResult || route.dispatches.some((dispatch) => dispatch.result) || route.priorAttempts?.some((attempt) => attempt.result || attempt.restoredResult || attempt.dispatches?.some((dispatch) => dispatch.result));
  });
}
function inheritedWorkspaceReplyEnds(route) {
  const ends = /* @__PURE__ */ new Set();
  const boundary = route.inheritedThroughSeq;
  if (boundary === void 0 || route.workspaceAttempt !== route.attempt || route.phase !== "idle" || route.workspaceTransition || route.pendingWorkspace || route.observedWorkspace || route.result || route.restoredResult || route.dispatches.length) return ends;
  for (const attempt of route.priorAttempts ?? []) {
    for (const result of [attempt.result, attempt.restoredResult, ...(attempt.dispatches ?? []).map((dispatch) => dispatch.result)]) {
      if (result?.status === "completed" && result.endSeq !== void 0 && result.endSeq <= boundary && result.replies.some((reply) => reply.trim())) ends.add(result.endSeq);
    }
  }
  return ends;
}
function comparisonAdoptionEligibility(run, route, result = route.result ?? route.restoredResult) {
  const selection = run.selection;
  if (selection?.routeId === route.id && (!result || result.id === selection.resultId)) return "adopted";
  if (!result) {
    return inheritedWorkspaceReplyEnds(route).size ? selection ? "old" : "eligible" : "unavailable";
  }
  if (result.status !== "completed" || !result.replies.some((reply) => reply.trim())) return "unavailable";
  if (result.id !== (route.result ?? route.restoredResult)?.id) return selection ? "old" : "unavailable";
  if (!selection) return "eligible";
  const request = result.adoptionRequest;
  if (!request || !Number.isSafeInteger(request.seq) || request.seq <= (route.inheritedThroughSeq ?? -1)) return "old";
  const cutoff = selection.replyBoundaries?.find((boundary) => boundary.sessionId === route.sessionId);
  const selectedAt = Date.parse(selection.selectedAt);
  if (!cutoff) return request.time !== void 0 && request.time > selectedAt ? "eligible" : "old";
  return request.seq > cutoff.seq && (request.time === void 0 || request.time >= selectedAt) ? "eligible" : "old";
}
function hasWorkbenchCleanupRecovery(run) {
  return run.routes.some((route) => !route.purgedAt && Boolean(route.quarantinePath || route.cleanedAt || route.purgeIntent || route.directDeleteIntent || route.cleanupArchivedSessionIds)) || Boolean(run.retainedWorktrees?.some((worktree) => !worktree.purgedAt && (worktree.quarantinePath || worktree.recyclePending || worktree.purgeIntent || worktree.directDeleteIntent || worktree.cleanupArchivedSessionIds?.length)));
}
function hasRetainedWorktrees(run) {
  return Boolean(run.retainedWorktrees?.some((worktree) => !worktree.purgedAt) || run.routes.some((route) => route.previousManagedWorktrees?.length));
}
function worktreeDeletionNotice(items) {
  const branches = [...new Set(items.flatMap((item) => item.branch ? [item.branch] : []))];
  return `\u5DF2\u6C38\u4E45\u5220\u9664 ${items.length} \u68F5\u5DE5\u4F5C\u6811\u3002` + (branches.length ? `\u5DF2\u4FDD\u7559\u5206\u652F ${branches.join("\u3001")}\u3002` : "");
}

export {
  unfinishedComparisonPhases,
  canCancelComparisonDispatch,
  orderedWorkbenchWindowIds,
  hasWorkbenchConversation,
  inheritedWorkspaceReplyEnds,
  comparisonAdoptionEligibility,
  hasWorkbenchCleanupRecovery,
  hasRetainedWorktrees,
  worktreeDeletionNotice
};

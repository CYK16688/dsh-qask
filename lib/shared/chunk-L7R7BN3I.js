import {
  hasWorkbenchCleanupRecovery,
  hasWorkbenchConversation
} from "./chunk-JMN7AQFE.js";
import {
  broadcastMessageMatches,
  contentText,
  readBroadcastProgress
} from "./chunk-QNHZTMLL.js";

// ../workbench-core/src/comparison-helpers.ts
import { createHash, randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
var ComparisonError = class extends Error {
  constructor(code, text, status = 400) {
    super(text);
    this.code = code;
    this.status = status;
  }
};
var now = () => (/* @__PURE__ */ new Date()).toISOString();
function ownsSession(route, sessionId) {
  return route.sessionId === sessionId || Boolean(route.priorAttempts?.some((attempt) => attempt.sessionId === sessionId));
}
function isWorkbenchRouteSession(route, sessionId) {
  const prefix = `session-comparison-${route.id}-`;
  return sessionId.startsWith(prefix) && /^[1-9]\d*$/.test(sessionId.slice(prefix.length));
}
function isNativeMainline(run, route) {
  return run.nativeWorkbench === true && run.entry === "task" && route.id === "mainline" && route.sessionId === run.sourceSessionId;
}
function workbenchUserMessage(event) {
  if (event.type !== "user/message" || event.surfaceOp && event.surfaceOp !== "append") return;
  const user = event.data.message ?? event.data;
  if (user.source?.kind !== "user" || !Array.isArray(user.content)) return;
  if (contentText(user.content)?.trim() || user.content.some((block) => block?.type === "image" || block?.type === "file")) {
    return user;
  }
}
function isWorkbenchMessage(run, route, event, sourceOpen = false) {
  if (event.seq <= (run.sourceAtSeq ?? -1)) return false;
  const user = workbenchUserMessage(event);
  if (!user) return false;
  if (route.sessionId !== run.sourceSessionId) return true;
  if (route.dispatches.some((dispatch) => dispatch.origin !== "native" && broadcastMessageMatches(user, dispatch.requestId, dispatch.nativeMessageId))) return true;
  if (!sourceOpen || run.dismissedAt) return false;
  return run.workbenchSourceSeq !== void 0 ? event.seq > run.workbenchSourceSeq : event.time >= Date.parse(run.createdAt);
}
function workbenchTitleLine(value) {
  if (typeof value !== "string") return "";
  const line = value.trim().split(/[\r\n]/, 1)[0].replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return Array.from(line).slice(0, 80).join("");
}
function sourceWorkbenchTitle(events) {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.type === "session/title") return workbenchTitleLine(event.data.title) || void 0;
  }
}
function workbenchMembers(run, archived) {
  const members = /* @__PURE__ */ new Map();
  const append = (member) => {
    const { sessionId } = member;
    if (members.has(sessionId)) return;
    members.set(sessionId, {
      ...member,
      ...archived.has(sessionId) ? { archived: true } : {},
      ...run.workbenchStandaloneSessionIds?.includes(sessionId) ? { showSeparately: true } : {}
    });
  };
  if (run.entry !== "standalone" && run.mainline) {
    append({
      sessionId: run.mainline.sessionId,
      title: "\u4E3B\u7EBF",
      generatedTitle: true,
      ...run.mainline.phase === "unavailable" ? { unavailable: true } : {}
    });
  }
  for (const [index, route] of run.routes.entries()) {
    if (route.detachedAt || run.nativeWorkbench && route.cleanedAt) continue;
    const created = route.sessionId !== run.sourceSessionId && isWorkbenchRouteSession(route, route.sessionId);
    const title = workbenchTitleLine(route.title);
    const generatedTitle = title ? route.generatedTitle : true;
    append({
      sessionId: route.sessionId,
      title: title || `\u7A97\u53E3 ${index + 1}`,
      ...generatedTitle ? { generatedTitle } : {},
      ...!route.cwd || route.cleanedAt || route.purgedAt ? { unavailable: true } : {},
      ...created ? { createdByWorkbench: true } : {}
    });
  }
  return [...members.values()];
}
function workbenchGroup(run, members, { sourceTitle, workspaceId, pendingPreparation, canForget } = {}) {
  const entry = run.entry === "standalone" ? "standalone" : "task";
  const mainlineTitle = workbenchTitleLine(run.mainline?.title);
  let title = workbenchTitleLine(run.workbenchName) || (entry === "task" ? sourceTitle || (mainlineTitle !== "\u539F\u4E3B\u7EBF" && mainlineTitle !== "\u4E3B\u7EBF" ? mainlineTitle : "") : "") || workbenchTitleLine(run.question);
  if (!title) {
    let earliest;
    for (const route of run.routes) {
      for (const dispatch of route.dispatches) {
        if (!dispatch.question?.trim() || earliest && earliest.createdAt <= dispatch.createdAt) continue;
        earliest = dispatch;
      }
    }
    title = workbenchTitleLine(earliest?.question);
  }
  return {
    id: run.id,
    entry,
    nativeWorkbench: run.nativeWorkbench,
    sourceSessionId: run.sourceSessionId,
    sourceCwd: run.sourceCwd,
    ...workspaceId ? { workspaceId } : {},
    layout: run.layout,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt || run.createdAt,
    phase: run.phase,
    dismissedAt: run.dismissedAt,
    selectedRouteId: run.selection?.routeId,
    canForget,
    ...run.archivedAt ? { archivedAt: run.archivedAt } : {},
    ...run.workbenchDeletion ? { deletionPending: true } : {},
    ...pendingPreparation ? { pendingPreparation } : { hasConversation: true },
    ...title ? { title } : { title: `${members.length} \u7A97\u53E3\u5DE5\u4F5C\u53F0`, generatedTitle: true },
    members
  };
}
function forgetRunBlocker(run, db, dissolve = false) {
  if (run.workbenchDeletion) return "\u7EC4\u5408\u4F1A\u8BDD\u6B63\u5728\u5220\u9664\u3002";
  if (hasWorkbenchCleanupRecovery(run)) {
    if (!dissolve) return "\u8BF7\u5148\u6253\u5F00\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\uFF0C\u6062\u590D\u56DE\u6536\u533A\u7684\u76EE\u5F55\u6216\u786E\u8BA4\u6C38\u4E45\u5220\u9664\u3002";
    const unsettled = run.routes.some((route) => !route.purgedAt && (!route.quarantinePath && (route.cleanedAt || route.cleanupArchivedSessionIds?.length) || route.purgeIntent || route.directDeleteIntent)) || run.retainedWorktrees?.some((old) => !old.purgedAt && (!old.quarantinePath && old.cleanupArchivedSessionIds?.length || old.recyclePending || old.purgeIntent || old.directDeleteIntent));
    if (unsettled) return "\u5DE5\u4F5C\u6811\u64CD\u4F5C\u5C1A\u672A\u5B8C\u6210\uFF0C\u8BF7\u5148\u6253\u5F00\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6838\u5BF9\u3002";
  }
  if (!run.dismissedAt && run.phase !== "ready" && run.phase !== "cancelled") {
    return dissolve ? "\u8BF7\u7B49\u5F85\u5DE5\u4F5C\u53F0\u7ED3\u675F\uFF0C\u6216\u5148\u70B9\u300C\u7ED3\u675F\u672C\u6B21\u5BF9\u6BD4\u300D\u518D\u89E3\u6563\u3002" : "\u53EA\u80FD\u5220\u9664\u5DF2\u7ED3\u675F\u7684\u5DE5\u4F5C\u53F0\u3002\u53EF\u5148\u70B9\u300C\u7ED3\u675F\u672C\u6B21\u5BF9\u6BD4\u300D\u3002";
  }
  if (run.selection || run.applicationIntent || run.appliedResult) return "\u5DE5\u4F5C\u53F0\u5305\u542B\u5DF2\u91C7\u7EB3\u6216\u5F85\u786E\u8BA4\u7684\u7ED3\u679C\uFF0C\u8BF7\u5148\u5904\u7406\u91C7\u7EB3\u8BB0\u5F55\u3002";
  if (Object.values(db.continuations).some((entry) => entry.runId === run.id) || db.runs.some((other) => other.id !== run.id && (other.parentRunId === run.id || other.applicationIntent?.previousContinuation?.runId === run.id || other.selection?.priorDecision?.runId === run.id || other.selectionHistory?.some((item) => item.priorDecision?.runId === run.id)))) {
    return "\u8FD9\u6B21\u5DE5\u4F5C\u53F0\u4ECD\u88AB\u540E\u7EED\u4F1A\u8BDD\u6216\u6062\u590D\u8BB0\u5F55\u5F15\u7528\u3002";
  }
  if (run.taskAdoption && (!run.taskAdoption.confirmedAt || run.taskAdoption.cleanup && !run.taskAdoption.cleanup.completedAt) || dissolve && (run.workbenchArchiveRollback?.length || run.integrationIntents?.length) || run.merges?.some((merge) => merge.status !== "applied") || run.routes.some((route) => route.pendingWorkspace || route.workspaceTransition || route.purgeIntent || route.directDeleteIntent || route.implementationPreparation)) {
    return "\u5DE5\u4F5C\u53F0\u8FD8\u6709\u9700\u8981\u6838\u5BF9\u7684\u91C7\u7EB3\u3001\u5408\u5165\u6216\u5DE5\u4F5C\u533A\u64CD\u4F5C\u3002";
  }
}
function activeSourceWorkbench(run, sourceSessionId) {
  return run.entry === "task" && run.nativeWorkbench === true && run.sourceSessionId === sourceSessionId && !run.restoration && !run.dismissedAt && !run.archivedAt && !run.workbenchDeletion && run.phase !== "cancelled" && run.routes.some((route) => isNativeMainline(run, route) && !route.cleanedAt && route.phase !== "cancelled");
}
function waitingForWorkbenchPreparation(run) {
  return run.phase === "waiting_layout" || run.phase === "waiting_source" || run.phase === "preparing" || run.phase === "needs_attention" || run.trigger === "tool" && Boolean(run.question) && !hasWorkbenchConversation(run);
}
async function workbenchWorkspaceId(cwd, projects, canonicalPath = (path) => realpath(path).catch(() => void 0)) {
  const exact = projects.get(cwd);
  if (exact || !projects.size || !isAbsolute(cwd)) return exact;
  const canonical = await canonicalPath(cwd);
  if (!canonical) return;
  for (let directory = canonical; ; directory = dirname(directory)) {
    const id = projects.get(directory);
    if (id || directory === dirname(directory)) return id;
  }
}
function selectionKey(selection) {
  return selection.decisionId ?? selection.selectedAt;
}
function continuationCheckpoint(db, taskId) {
  const active = db.continuations[taskId];
  if (!active) return;
  const selection = db.runs.find((run) => run.id === active.runId)?.selection;
  return selection ? { ...active, decisionId: selectionKey(selection) } : { ...active };
}
function applicationTargetFingerprint(fingerprint, sessionId) {
  return fingerprint ? createHash("sha256").update(JSON.stringify([fingerprint, sessionId])).digest("hex") : "";
}
function selectedSession(run, selection) {
  return selection.sessionId ?? run.routes.find((route) => route.id === selection.routeId)?.sessionId;
}
function assertImplementationSelection(db, id, routeId, sessionId, decisionId) {
  const run = db.runs.find((item) => item.id === id);
  const selection = run?.selection;
  const active = run && continuationCheckpoint(db, run.taskId);
  if (!run || !selection || selectionKey(selection) !== decisionId || selection.routeId !== routeId || selectedSession(run, selection) !== sessionId || active?.runId !== id || active.routeId !== routeId || active.sessionId !== sessionId || active.decisionId !== decisionId) {
    throw new ComparisonError("comparison-stale-selection", "\u5F53\u524D\u4EFB\u52A1\u5DF2\u91C7\u7EB3\u5176\u4ED6\u7ED3\u679C\uFF0C\u8BF7\u67E5\u770B\u5F53\u524D\u9009\u62E9\u540E\u518D\u5F00\u59CB\u5B9E\u65BD\u3002");
  }
}
function previousSelection(runs, run, selection) {
  const reference = selection.priorDecision;
  const taskRuns = runs.filter((candidate) => candidate.taskId === run.taskId);
  for (const candidate of reference ? taskRuns.filter((value) => value.id === reference.runId) : taskRuns) {
    const history = candidate.selectionHistory ?? [];
    const entries = [candidate.selection, ...[...history].reverse()];
    const prior = entries.find((entry) => entry && (reference ? selectionKey(entry) === reference.decisionId : entry.selectedAt <= selection.selectedAt && selectedSession(candidate, entry) === selection.priorSessionId && (candidate.id !== run.id || selectionKey(entry) !== selectionKey(selection))));
    if (prior) return { run: candidate, selection: prior };
  }
}
function recordRouteSelection(db, run, route, resultId, moved, replyBoundaries) {
  const active = db.continuations[run.taskId];
  if (run.selection?.routeId === route.id && run.selection.resultId === resultId && active?.runId === run.id && active.routeId === route.id && active.sessionId === route.sessionId) return;
  const previous = active && db.runs.find((candidate) => candidate.id === active.runId)?.selection;
  if (run.selection) (run.selectionHistory ??= []).push(run.selection);
  run.selection = {
    routeId: route.id,
    resultId,
    selectedAt: now(),
    decisionId: randomUUID(),
    sessionId: route.sessionId,
    ...replyBoundaries && { replyBoundaries },
    priorSessionId: active?.sessionId ?? run.taskId,
    continuedFromCurrent: moved,
    priorDecision: active && previous?.routeId === active.routeId ? { runId: active.runId, decisionId: selectionKey(previous) } : void 0
  };
  run.updatedAt = now();
  db.continuations[run.taskId] = { sessionId: route.sessionId, runId: run.id, routeId: route.id };
}
function adoptionRequestEvidence(events, dispatch, result) {
  if (result.status !== "completed" || result.endSeq === void 0) return;
  const matches = (message) => message?.source?.kind === "user" && broadcastMessageMatches(message, dispatch.requestId, dispatch.nativeMessageId);
  const user = events.find((event) => event.type === "user/message" && matches(event.data.message ?? event.data));
  if (!user || !events.some((event) => event.type === "turn/end" && user.seq < event.seq && event.seq <= result.endSeq && event.data.turn === user.data.turn && event.data.reason?.kind === "completed")) return;
  const queued = events.find((event) => event.type === "agent/inbox/spliced" && event.seq < user.seq && Array.isArray(event.data.inserted) && event.data.inserted.some(matches));
  const request = queued ?? user;
  return { seq: request.seq, ...Number.isFinite(request.time) && { time: request.time } };
}
function lastSourceEvent(source) {
  for (let i = source.events.length - 1; i >= 0; i--) {
    const event = source.events[i];
    if (event.type !== "workspace/changes") return event.seq;
  }
}
function sourceBusy(source) {
  return sourceRootBusy(source) || Boolean(source.children?.some((child) => child.active));
}
function sourceRootBusy(source) {
  return source.activeTurnStartSeq !== null || source.status === "running" || source.queued;
}
function hasSummaryAfter(source, atSeq) {
  if (sourceRootBusy(source)) return false;
  return source.events.some((end) => end.type === "turn/end" && end.data.reason?.kind === "completed" && end.seq > atSeq && source.events.some((event) => event.type === "assistant/message" && event.data.turn === end.data.turn && event.seq > atSeq && event.seq < end.seq && Boolean(contentText(event.data.message?.content ?? event.data.content)?.trim())));
}
function lastUserRequest(source) {
  return [...source.events].reverse().find((event) => event.type === "user/message" && (event.data.message ?? event.data).source?.kind === "user")?.seq;
}
function mainlineReply(events, options = {}) {
  const start = [...events].reverse().find((event) => event.type === "turn/start");
  if (!start) return { execution: void 0 };
  const turnEvents = events.filter((event) => event.seq >= start.seq);
  const marker = `comparison-mainline:${start.seq}`;
  const projected = [turnEvents[0], { type: "user/message", data: {
    turn: start.data.turn,
    message: { source: { kind: "user", rpcId: marker }, content: [] }
  } }, ...turnEvents.slice(1)];
  const previousDirectory = [...events].reverse().find((event) => event.seq < start.seq && event.type === "working-directory/change");
  return {
    execution: readBroadcastProgress(
      projected,
      marker,
      void 0,
      { ...options, initialCwd: previousDirectory?.data.cwd ?? options.initialCwd, wholeTurn: true }
    ).execution,
    endSeq: turnEvents.find((event) => event.type === "turn/end")?.seq
  };
}
function nativeDispatches(route, events, standalone = false) {
  const initial = route.dispatches.find((dispatch) => dispatch.origin !== "native");
  let eligible = Boolean(route.restoredResult) || standalone;
  if (!eligible && !initial) return;
  const byRequest = new Map(route.dispatches.map((dispatch) => [dispatch.requestId, dispatch]));
  const byMessage = new Map(route.dispatches.filter((dispatch) => dispatch.nativeMessageId).map((dispatch) => [dispatch.nativeMessageId, dispatch]));
  const observed = /* @__PURE__ */ new Map();
  const added = [];
  for (const event of events) {
    const queue = event.type === "agent/inbox/spliced" && (event.data.target === "next-turn" || event.data.target === "next-step");
    const messages = queue ? event.data.inserted ?? [] : event.type === "user/message" && event.surfaceOp === "append" ? [event.data.message ?? event.data] : [];
    for (const entry of messages) {
      if (entry.source?.kind !== "user") continue;
      const requestId = typeof entry.source.rpcId === "string" && entry.source.rpcId ? entry.source.rpcId : void 0;
      const messageId = typeof entry.id === "string" && entry.id ? entry.id : void 0;
      if (!requestId && !messageId) continue;
      let dispatch = requestId && byRequest.get(requestId) || byMessage.get(messageId) || messageId?.startsWith("msg-") && byRequest.get(messageId.slice(4));
      if (dispatch && dispatch.id === initial?.id) eligible = true;
      if (!eligible) continue;
      const question = contentText(entry.content) ?? "";
      const mode = event.data.target === "next-step" ? "steer" : "queue";
      const hasAttachments = Array.isArray(entry.content) && entry.content.some((block) => block?.type === "image" || block?.type === "file");
      if (!dispatch) {
        dispatch = {
          id: randomUUID(),
          requestId: requestId ?? `native:${messageId}`,
          question,
          text: question,
          origin: "native",
          mode,
          phase: queue ? mode === "steer" ? "steered" : "queued" : "running",
          createdAt: typeof event.time === "number" ? new Date(event.time).toISOString() : now()
        };
        added.push(dispatch);
      }
      if (requestId) byRequest.set(requestId, dispatch);
      if (messageId) byMessage.set(messageId, dispatch);
      const current = observed.get(dispatch.id);
      observed.set(dispatch.id, {
        seq: current?.seq ?? event.seq,
        messageId: messageId ?? current?.messageId,
        question,
        mode: queue ? mode : current?.mode ?? dispatch.mode,
        hasAttachments
      });
    }
  }
  let changed = added.length > 0;
  const merged = [...route.dispatches, ...added].map((dispatch) => {
    const observation = observed.get(dispatch.id);
    if (!observation) return dispatch;
    const native = dispatch.origin === "native";
    const fields = {
      nativeAtSeq: observation.seq,
      nativeMessageId: observation.messageId,
      hasAttachments: native ? observation.hasAttachments : observation.hasAttachments || dispatch.hasAttachments,
      ...native ? { question: observation.question, text: observation.question, mode: observation.mode } : { effectiveText: observation.question === dispatch.text ? void 0 : observation.question }
    };
    if (Object.entries(fields).every(([key, value]) => dispatch[key] === value)) return dispatch;
    changed = true;
    return { ...dispatch, ...fields };
  });
  if (changed) return merged.sort((a, b) => (a.nativeAtSeq ?? Infinity) - (b.nativeAtSeq ?? Infinity));
}
function matchesToolAcknowledgement(content, runId) {
  const output = contentText(content);
  if (output === null) return false;
  try {
    return JSON.parse(output)?.runId === runId;
  } catch {
    return false;
  }
}
function confirmsToolStart(events, run, endSeq) {
  const callId = run.sourceToolCallId;
  const startSeq = run.sourceTurnStartSeq;
  if (!callId || startSeq === void 0) return false;
  const start = events[startSeq];
  const end = events[endSeq];
  if (start?.seq !== startSeq || start.type !== "turn/start" || end?.seq !== endSeq || end.type !== "turn/end" || typeof start.data.turn !== "number" || end.data.turn !== start.data.turn || end.data.reason?.kind !== "completed") return false;
  const turn = start.data.turn;
  const prefix = events.slice(startSeq + 1, endSeq);
  const successfulResult = (call, after = call.seq) => {
    const result = prefix.find((event) => event.seq > call.seq && event.type === "tool/result" && event.surfaceOp === "append" && event.data.turn === turn && event.data.step === call.data.step && event.data.message?.source?.callId === call.data.callId);
    if (result && result.seq > after && result.data.message?.isError === false && !result.data.error) return result;
  };
  const direct = prefix.find((event) => event.type === "tool/call" && event.data.turn === turn && event.data.name === "start_comparison" && event.data.callId === callId);
  if (direct) return matchesToolAcknowledgement(successfulResult(direct)?.data.message?.content, run.id);
  const nested = prefix.find((event) => event.type === "tool/ptc-dispatch-start" && event.data.name === "start_comparison" && event.data.subCallId === callId);
  if (!nested || typeof nested.data.parentCallId !== "string" || nested.data.rootCallId !== nested.data.parentCallId) return false;
  const wrapper = prefix.find((event) => event.type === "tool/call" && event.data.turn === turn && event.data.name === "run_code" && event.data.callId === nested.data.parentCallId && event.seq < nested.seq);
  if (!wrapper) return false;
  const nestedResult = prefix.find((event) => event.seq > nested.seq && event.type === "tool/ptc-dispatch" && event.data.name === "start_comparison" && event.data.subCallId === callId && event.data.parentCallId === nested.data.parentCallId && event.data.rootCallId === nested.data.rootCallId);
  return Boolean(nestedResult?.data.isError === false && !nestedResult.data.error && successfulResult(wrapper, nestedResult.seq) && matchesToolAcknowledgement(nestedResult.data.content, run.id));
}

export {
  ComparisonError,
  ownsSession,
  isWorkbenchRouteSession,
  isNativeMainline,
  workbenchUserMessage,
  isWorkbenchMessage,
  workbenchTitleLine,
  sourceWorkbenchTitle,
  workbenchMembers,
  workbenchGroup,
  forgetRunBlocker,
  activeSourceWorkbench,
  waitingForWorkbenchPreparation,
  workbenchWorkspaceId,
  selectionKey,
  continuationCheckpoint,
  applicationTargetFingerprint,
  selectedSession,
  assertImplementationSelection,
  previousSelection,
  recordRouteSelection,
  adoptionRequestEvidence,
  lastSourceEvent,
  sourceBusy,
  sourceRootBusy,
  hasSummaryAfter,
  lastUserRequest,
  mainlineReply,
  nativeDispatches,
  confirmsToolStart
};

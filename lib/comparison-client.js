import {
  WORKBENCHES_CHANGED_EVENT,
  canForgetWorkbench,
  createWorkbenchGroupList,
  lastViewedWorkbench,
  rememberWorkbench
} from "./shared/chunk-L76F3T3J.js";
import {
  createSettingsOverlay
} from "./shared/chunk-DU5GCQTB.js";
import {
  createWebChatSitesEditor,
  readWebChatSettings,
  saveWebChatSites
} from "./shared/chunk-A5NTQKLS.js";
import "./shared/chunk-UIW6VIIY.js";
import {
  layoutIcon
} from "./shared/chunk-CI7TA2IF.js";
import {
  PRESETS,
  layoutForPaneCount
} from "./shared/chunk-42WT64OC.js";
import {
  createComparisonWorktreeControl
} from "./shared/chunk-VXFDYF6E.js";
import "./shared/chunk-CUM5JX76.js";
import {
  TASK_LAYOUT_CHOICES
} from "./shared/chunk-XLJZNQYX.js";
import {
  comparisonPreferences,
  defaultWorktreePreferences
} from "./shared/chunk-MGLDPTBS.js";
import {
  canCancelComparisonDispatch,
  comparisonAdoptionEligibility,
  hasRetainedWorktrees,
  hasWorkbenchCleanupRecovery,
  hasWorkbenchConversation,
  inheritedWorkspaceReplyEnds,
  orderedWorkbenchWindowIds,
  unfinishedComparisonPhases,
  worktreeDeletionNotice
} from "./shared/chunk-JMN7AQFE.js";
import "./shared/chunk-IBRBZ4H3.js";
import {
  BRAND_NAME
} from "./shared/chunk-FSEVUXQS.js";
import {
  loadBroadcastAttachments,
  saveBroadcastAttachments
} from "./shared/chunk-AHKVZXB6.js";
import {
  prepareBroadcastAttachments
} from "./shared/chunk-5SQJPXUP.js";
import {
  verifiedTestStatus
} from "./shared/chunk-CTT3AUG3.js";
import "./shared/chunk-VUQK5XXH.js";
import {
  browserStorage
} from "./shared/chunk-EYO7ZU5X.js";

// ../workbench-ui/src/foreground.ts
var FOREGROUND_EVENT_WINDOW_MS = 150;
function subscribeToForeground(onForeground, onBackground) {
  const document = globalThis.document;
  let focused = document?.hasFocus?.() ?? true;
  let previous;
  const isActive = () => focused && document?.visibilityState !== "hidden";
  function notify(event) {
    if (!isActive()) return;
    const time = Date.now();
    if (previous && previous.event !== event && time >= previous.time && time - previous.time < FOREGROUND_EVENT_WINDOW_MS) return;
    previous = { event, time };
    onForeground();
  }
  const background = () => {
    previous = void 0;
    onBackground?.();
  };
  const focus = () => {
    focused = true;
    notify("focus");
  };
  const blur = () => {
    focused = false;
    background();
  };
  const visibility = () => {
    if (document?.visibilityState === "hidden") background();
    else notify("visibilitychange");
  };
  globalThis.addEventListener?.("focus", focus);
  globalThis.addEventListener?.("blur", blur);
  document?.addEventListener?.("visibilitychange", visibility);
  return { isActive, dispose() {
    globalThis.removeEventListener?.("focus", focus);
    globalThis.removeEventListener?.("blur", blur);
    document?.removeEventListener?.("visibilitychange", visibility);
  } };
}

// ../workbench-ui/src/comparison-client-helpers.ts
var G = globalThis;
var cls = (name) => "dsh-comparison__" + name;
var mp = (name) => "dsh-multipane__" + name;
var cacheId = (runId) => "comparison:" + runId;
var broadcastCacheId = (runId, batchId) => cacheId(runId) + ":broadcast:" + batchId;
var modelKey = ({ provider, model }) => JSON.stringify([provider, model]);
var modelLabel = (model) => [model.provider, model.model].filter(Boolean).join(" / ");
var permissionLabel = {
  "read-only": "\u53EA\u8BFB",
  "workspace-write": "\u53EF\u5199",
  "danger-full-access": "\u5B8C\u5168\u8BBF\u95EE"
};
var routeLabel = {
  idle: "\u5F85\u53D1\u9001",
  pending: "\u7B49\u5F85\u51C6\u5907",
  preparing: "\u51C6\u5907\u4E2D",
  "needs-attachments": "\u7B49\u5F85\u9644\u4EF6",
  queued: "\u5DF2\u6392\u961F",
  sent: "\u5DF2\u63A5\u6536",
  steered: "\u5DF2\u63D0\u4EA4\u5F15\u5BFC",
  running: "\u6267\u884C\u4E2D",
  completed: "\u5DF2\u5B8C\u6210",
  failed: "\u5931\u8D25",
  interrupted: "\u5DF2\u4E2D\u65AD",
  cancelled: "\u5DF2\u53D6\u6D88",
  uncertain: "\u72B6\u6001\u672A\u786E\u8BA4",
  "not-sent": "\u5C1A\u672A\u53D1\u9001"
};
var runLabel = {
  waiting_source: "\u7B49\u5F85\u4E3B\u7EBF",
  waiting_layout: "\u7B49\u5F85\u786E\u8BA4\u5E03\u5C40",
  preparing: "\u51C6\u5907\u4E2D",
  running: "\u5BF9\u6BD4\u4E2D",
  ready: "\u5DF2\u5B8C\u6210",
  needs_attention: "\u9700\u8981\u5904\u7406",
  cancelled: "\u5DF2\u53D6\u6D88"
};
var plainLabels = { idle: "\u5F85\u53D1\u9001", preparing: "\u51C6\u5907\u4E2D", running: "\u5728\u56DE\u7B54", completed: "\u5B8C\u6210", attention: "\u9700\u8981\u4F60\u5904\u7406" };
function plainRoutePhase(phase) {
  if (phase === "idle") return "idle";
  if (phase === "completed") return "completed";
  if (phase === "failed" || phase === "interrupted" || phase === "cancelled" || phase === "uncertain") return "attention";
  if (phase === "running" || phase === "queued" || phase === "sent" || phase === "steered") return "running";
  return "preparing";
}
function windowReplyLabel(phase) {
  switch (phase) {
    case void 0:
    case "idle":
      return void 0;
    case "queued":
    case "sent":
    case "steered":
      return "\u5DF2\u6392\u961F";
    case "running":
      return "\u56DE\u7B54\u4E2D";
    case "completed":
      return "\u5DF2\u5B8C\u6210";
    case "unavailable":
      return mainlineStatus.unavailable;
    default:
      return plainLabels[plainRoutePhase(phase)];
  }
}
function plainRunPhase(phase) {
  if (phase === "ready") return "completed";
  if (phase === "needs_attention" || phase === "cancelled") return "attention";
  if (phase === "running") return "running";
  return "preparing";
}
var mainlineId = "mainline";
var mainlineLabel = () => "\u4E3B\u7EBF";
var mainlineStatus = {
  running: "\u6267\u884C\u4E2D",
  queued: "\u5DF2\u6392\u961F",
  idle: "\u7A7A\u95F2",
  completed: "\u5DF2\u5B8C\u6210",
  failed: "\u5931\u8D25",
  interrupted: "\u5DF2\u4E2D\u65AD",
  unavailable: "\u72B6\u6001\u6682\u4E0D\u53EF\u7528"
};
var childStatus = {
  archived: "\u5DF2\u5F52\u6863",
  inactive: "\u672A\u6267\u884C",
  unknown: "\u72B6\u6001\u672A\u786E\u8BA4"
};
var testLabel = { passed: "\u901A\u8FC7", failed: "\u5931\u8D25", running: "\u672A\u8BB0\u5F55\u5230\u9000\u51FA\u7ED3\u679C", reported: "\u672A\u6838\u5B9E" };
function resultTestSummary(result) {
  let passed = 0;
  let failed = 0;
  for (const test of result.tests) {
    const status = verifiedTestStatus(test);
    if (status === "passed") passed++;
    if (status === "failed") failed++;
  }
  const unverified = result.tests.length - passed - failed;
  const text = [passed && `\u901A\u8FC7 ${passed}`, failed && `\u5931\u8D25 ${failed}`, unverified && `\u672A\u6838\u5B9E ${unverified}`].filter(Boolean).join(" \xB7 ");
  return { text: text || "\u65E0\u6D4B\u8BD5\u8BB0\u5F55", status: failed ? "failed" : unverified ? "unverified" : passed ? "passed" : void 0 };
}
function resultChangeSummary(result) {
  const round = result.roundDiff;
  if (result.sharedTurn) return "\u5171\u4EAB\u8F6E\u6B21";
  if (round?.files?.length) return `${round.truncated ? "\u2265" : ""}${round.files.length} \u4E2A\u6587\u4EF6`;
  return round?.files && !round.truncated ? "\u65E0\u6539\u52A8" : "\u6539\u52A8\u5F85\u6838\u5B9E";
}
var continueHere = () => "\u5728\u6B64\u7A97\u53E3\u7EE7\u7EED";
var bringBackToMainline = () => "\u5E26\u56DE\u539F\u4E3B\u7EBF";
var mergeThisWindow = () => "\u5408\u5165\u6B64\u7A97\u53E3";
var mergeWindows = () => "\u5408\u5165\u591A\u4E2A\u7A97\u53E3";
function adoptionLabel(run, route) {
  if (route.id === mainlineId) return "\u4FDD\u7559\u4E3B\u7EBF";
  return run.nativeWorkbench && run.entry === "task" ? bringBackToMainline() : continueHere();
}
var retryable = /* @__PURE__ */ new Set(["failed", "interrupted", "cancelled"]);
var busyRoutes = /* @__PURE__ */ new Set(["preparing", "pending", "needs-attachments", "queued", "sent", "steered", "running"]);
var followupReady = /* @__PURE__ */ new Set(["idle", "completed", "failed", "interrupted", "cancelled", "not-sent", "queued", "sent", "steered", "running"]);
var resendableBroadcast = /* @__PURE__ */ new Set(["not-sent", "uncertain", "cancelled"]);
var cancellableBroadcast = /* @__PURE__ */ new Set(["not-sent", "queued", "steered", "sent", "uncertain"]);
var emptyModel = { provider: "", model: "" };
var emptyDraft = { text: "", files: [] };
var startupLayout = (layout) => layout === "auto" ? "dual" : layout;
var lastLayoutKey = (cwd) => "dsh-multipane:last-layout:" + cwd;
function lastLayout(cwd) {
  try {
    const stored = browserStorage()?.getItem(lastLayoutKey(cwd));
    return PRESETS.find((preset) => preset.id === stored)?.id;
  } catch {
    return void 0;
  }
}
var presentationKey = (id) => "dsh-multipane.presentation." + id;
function savedPresentation(id) {
  if (!id) return;
  try {
    const value = JSON.parse(browserStorage()?.getItem(presentationKey(id)) ?? "null");
    if (value && (value.layout === "single" || value.layout === "multiple") && (value.defaultLayout === "auto" || PRESETS.some((preset) => preset.id === value.defaultLayout))) {
      return { ...value, focused: typeof value.focused === "string" ? value.focused : void 0 };
    }
  } catch {
  }
}
function comparisonSections(replies) {
  const fields = ["\u6838\u5FC3\u505A\u6CD5", "\u6539\u52A8\u8303\u56F4", "\u98CE\u9669", "\u9A8C\u8BC1"];
  const bodies = /* @__PURE__ */ new Map();
  let current;
  for (const line of replies.join("\n\n").split("\n")) {
    const heading = line.trim().replace(/^(?:#{1,6}|\d+[.)、]|[-*])\s+/, "");
    const match = /^(\*\*)?(核心做法|改动范围|风险|验证(?:方法|结果)?)([：:]?)\1\s*(.*)$/.exec(heading);
    if (!match || !match[1] && !match[3] && match[4] && !/^[：:（(]/.test(match[4])) {
      current?.push(line);
      continue;
    }
    const label = match[2].startsWith("\u9A8C\u8BC1") ? "\u9A8C\u8BC1" : match[2];
    if (bodies.has(label)) return;
    current = [match[4].replace(/^[：:]\s*/, "")];
    bodies.set(label, current);
  }
  const sections = fields.map((label) => ({ label, text: bodies.get(label)?.join("\n").trim() ?? "" }));
  if (sections.every((section) => section.text)) return sections;
}
function hasApplicableChanges(result) {
  return Boolean(result.snapshotId && !result.sharedTurn && (result.files?.length ?? Boolean(result.patch)));
}
function nativeCleanupCandidate(run, route) {
  if (route.id === mainlineId || route.id === run.selection?.routeId || route.id === run.appliedResult?.routeId || run.entry === "standalone" && route.id === run.routes[0]?.id && route.cwd === run.sourceCwd) return false;
  const managed = route.allocatedWorktree?.linked?.ready || !route.workspace && run.snapshotId && route.cwd && route.cwd !== run.sourceCwd;
  return Boolean(managed || route.cleanedAt);
}
function shouldRemindCleanup(run) {
  return Boolean(run.remindWorktreeCleanup && (run.selection || run.appliedResult) && run.phase === "ready" && !run.routes.some((route) => busyRoutes.has(route.phase)) && run.routes.some((route) => !route.cleanedAt && (run.nativeWorkbench ? nativeCleanupCandidate(run, route) : route.id !== run.selection?.routeId && route.id !== run.appliedResult?.routeId && !route.workspace && route.cwd && route.cwd !== run.sourceCwd)));
}
function nextStepHint(run, capabilities = {}) {
  if (run.dismissedAt) return { kind: "dismissed", text: "\u672C\u6B21\u5BF9\u6BD4\u5DF2\u7ED3\u675F\u3002" };
  if (run.phase === "cancelled") return { kind: "dismissed", text: "\u6B64\u5DE5\u4F5C\u53F0\u5DF2\u53D6\u6D88\u3002" };
  if (run.phase === "waiting_layout") return { kind: "confirm-layout", text: "\u6B63\u5728\u7B49\u4F60\u786E\u8BA4\u8981\u5F00\u51E0\u4E2A\u7A97\u53E3\u3002" };
  if (run.phase === "waiting_source") return { kind: "waiting", text: "\u7B49\u5F85\u4E3B\u7EBF\u5B8C\u6210\u672C\u8F6E\u6C47\u603B\u540E\u518D\u51C6\u5907\u7A97\u53E3\u3002" };
  if (run.phase === "preparing") return { kind: "waiting", text: "\u6B63\u5728\u51C6\u5907\u7A97\u53E3\uFF0C\u7A0D\u7B49\u3002" };
  if (run.phase === "needs_attention") return { kind: "attention", text: "\u6709\u7A97\u53E3\u9700\u8981\u4F60\u5904\u7406\u540E\u624D\u80FD\u7EE7\u7EED\u3002" };
  const active = run.routes.filter((route) => !route.cleanedAt && !route.detachedAt && busyRoutes.has(route.phase));
  if (active.length) {
    return { kind: "running", text: "\u8FD8\u6709 " + active.length + " \u4E2A\u7A97\u53E3\u5728\u8FD0\u884C\uFF0C\u5B8C\u6210\u540E\u5373\u53EF\u5BF9\u6BD4\u3002", count: active.length };
  }
  const selection = run.selection;
  const integration = run.integrations?.at(-1);
  if (integration && (!selection || integration.sources.some((source) => source.routeId === selection.routeId))) return void 0;
  if (selection) {
    const merged = run.merges?.some((record) => record.status === "applied" && record.routeId === selection.routeId && record.decisionId === (selection.decisionId ?? selection.selectedAt));
    if (merged) return capabilities.cleanup ? { kind: "cleanup", text: "\u5DF2\u5408\u5165\u6240\u9009\u5206\u652F\uFF0C\u5176\u4ED6\u5DE5\u4F5C\u6811\u53EF\u6309\u9700\u6E05\u7406\u3002" } : void 0;
    return capabilities.merge ? { kind: "merge", text: "\u53EF\u4EE5\u9884\u89C8\u5F53\u524D\u7A97\u53E3\u8981\u5408\u5165\u76EE\u6807\u5206\u652F\u7684\u63D0\u4EA4\u3002" } : void 0;
  }
  const done = run.routes.filter((route) => !route.cleanedAt && !route.detachedAt && route.phase === "completed");
  if (done.length) {
    const choose = run.nativeWorkbench && run.entry === "task" ? "\u9009\u4E00\u8DEF\u5E26\u56DE\u539F\u4E3B\u7EBF" : "\u9009\u4E00\u4E2A\u7A97\u53E3\u7EE7\u7EED\u5BF9\u8BDD";
    return { kind: "choose", text: done.length + " \u4E2A\u7A97\u53E3\u5DF2\u5B8C\u6210\uFF0C\u53EF\u4EE5" + choose + (capabilities.integration ? "\uFF0C\u4E5F\u53EF\u4EE5\u9884\u89C8\u5408\u5165\u591A\u4E2A\u7A97\u53E3\u3002" : "\u3002"), count: done.length };
  }
  return void 0;
}
function routeDispatches(route) {
  return [...route.priorAttempts ?? [], route].flatMap((attempt) => attempt.dispatches ?? []);
}
function hasComparableResult(result) {
  return Boolean(result && (result.replies.some((reply) => reply.trim()) || result.roundDiff?.files?.length || result.roundDiff?.patch || result.tests.length));
}
function broadcastBatches(run) {
  const groups = new Map((run.broadcasts ?? []).map((batch) => [batch.id, { ...batch, dispatches: /* @__PURE__ */ new Map(), comparableCount: 0 }]));
  for (const route of run.routes) {
    for (const dispatch of routeDispatches(route)) {
      const id = dispatch.broadcastId;
      if (!id) continue;
      let batch = groups.get(id);
      const createdAt = dispatch.createdAt || run.createdAt;
      if (!batch) {
        batch = { id, question: dispatch.question, createdAt, dispatches: /* @__PURE__ */ new Map(), comparableCount: 0 };
        groups.set(id, batch);
      } else if (createdAt < batch.createdAt) {
        batch.question = dispatch.question;
        batch.createdAt = createdAt;
      }
      batch.dispatches.set(route.id, dispatch);
    }
  }
  for (const batch of groups.values()) {
    for (const dispatch of batch.dispatches.values()) {
      if (hasComparableResult(dispatch.result ?? dispatch.pendingReply)) batch.comparableCount++;
    }
  }
  return [...groups.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}
function currentWindowRound(run, latestBroadcast) {
  const latestByWindow = run.routes.flatMap((route) => {
    const dispatch = route.dispatches.at(-1);
    return dispatch ? [[route.id, dispatch]] : [];
  });
  const latestSingle = latestByWindow.filter(([, dispatch]) => !dispatch.broadcastId && !dispatch.initial && dispatch.createdAt).sort(([, left], [, right]) => right.createdAt.localeCompare(left.createdAt))[0];
  if (latestSingle && (!latestBroadcast || latestSingle[1].createdAt > latestBroadcast.createdAt)) {
    return { dispatches: new Map([latestSingle]), singleRequest: true };
  }
  if (latestBroadcast) return {
    dispatches: new Map(latestByWindow.filter(([, dispatch]) => dispatch.broadcastId === latestBroadcast.id)),
    singleRequest: false
  };
}
function frozenVersions(route) {
  return resultVersions(route, false);
}
function resultVersions(route, includePending = true) {
  const versions = /* @__PURE__ */ new Map();
  for (const attempt of [...route.priorAttempts ?? [], route]) {
    const identity = { sessionId: attempt.sessionId, cwd: attempt.cwd, cleanedAt: attempt.cleanedAt, purgedAt: attempt.purgedAt };
    if (attempt.restoredResult) versions.set(attempt.restoredResult.id, { ...identity, result: attempt.restoredResult });
    for (const dispatch of attempt.dispatches ?? []) {
      const result = dispatch.result ?? (includePending ? dispatch.pendingReply : void 0);
      if (result) versions.set(result.id, {
        ...identity,
        result,
        pending: dispatch.result ? void 0 : true,
        question: dispatch.purpose === "implementation" ? "\u5B9E\u65BD\u4E0E\u9A8C\u8BC1" : dispatch.question,
        mode: dispatch.mode
      });
    }
    if (attempt.result && !versions.has(attempt.result.id)) versions.set(attempt.result.id, { ...identity, result: attempt.result });
  }
  return [...versions.values()].reverse();
}
function comparisonRecipients(run, chosen, expanded = false) {
  if (run.dismissedAt || run.nativeWorkbench && run.entry === "task" && (run.phase === "waiting_source" || run.phase === "preparing")) return [];
  return run.routes.filter((route) => route.sessionId && route.cwd && !route.cleanedAt && !route.releasedWorktree && !route.detachedAt && followupReady.has(route.phase) && (!run.selection || (route.id === run.selection.routeId ? !run.selection.sessionId || route.sessionId === run.selection.sessionId : run.nativeWorkbench && expanded)) && (chosen === null || chosen.includes(route.id)));
}
function attachmentMeta({ file }) {
  return { name: file.name || (file.type.startsWith("image/") ? "\u56FE\u7247" : "\u6587\u4EF6"), size: file.size, type: file.type };
}
async function comparisonAttachmentManifest(files) {
  const manifest = [];
  for (let start = 0; start < files.length; start += 2) {
    const batch = await Promise.all(files.slice(start, start + 2).map(async (attachment) => {
      if (!G.crypto?.subtle) throw new Error("\u5F53\u524D\u7A97\u53E3\u65E0\u6CD5\u6838\u5BF9\u9644\u4EF6\u5185\u5BB9\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0\u540E\u53D1\u9001\u3002");
      const digest = await G.crypto.subtle.digest("SHA-256", await attachment.file.arrayBuffer());
      const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return { ...attachmentMeta(attachment), sha256 };
    }));
    manifest.push(...batch);
  }
  return manifest;
}
async function matchComparisonAttachments(expected, files) {
  if (expected.length !== files.length) return;
  const manifest = expected.some((item) => item.sha256) ? await comparisonAttachmentManifest(files) : files.map(attachmentMeta);
  const remaining = files.map((file, index) => ({ file, meta: manifest[index] }));
  const matched = [];
  for (const item of expected) {
    const index = remaining.findIndex(({ meta: actual }) => {
      return actual.name === item.name && actual.type === item.type && actual.size === item.size && (!item.sha256 || actual.sha256 === item.sha256);
    });
    if (index < 0) return;
    matched.push(remaining.splice(index, 1)[0].file);
  }
  return matched;
}
function comparisonWindowTitle(title, index) {
  const numberedWindow = /^窗口 (\d+)$/.exec(title);
  if (numberedWindow) return `\u7A97\u53E3 ${numberedWindow[1]}`;
  return !title.trim() || /^(?:方案|路线)\s+[A-Z1-9]$/.test(title) ? `\u7A97\u53E3 ${index + 1}` : title;
}
function windowTitles(slots) {
  return slots.map((slot, index) => ({ ...slot, title: comparisonWindowTitle(slot.title, index) }));
}
function blankSlot(index, model = emptyModel) {
  return { title: `\u7A97\u53E3 ${index + 1}`, model, instruction: "" };
}
function roundChangeCell(diff, path) {
  const stat = diff?.stats?.find((file) => file.path === path);
  if (stat) return "binary" in stat ? "\u4E8C\u8FDB\u5236" : `+${stat.added} \u2212${stat.removed}`;
  if (diff?.files?.includes(path)) return "\u5DF2\u6539\u52A8";
  return !diff?.files || diff.truncated || diff.note ? "\u5F85\u6838\u5B9E" : "\u2014";
}
function directorySize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KiB";
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + " MiB";
  return (bytes / 1024 ** 3).toFixed(1) + " GiB";
}
var ComparisonRequestError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};

// ../workbench-ui/src/comparison-client.ts
var ACTIVE_REFRESH_MS = 2e3;
var IDLE_REFRESH_MS = 1e4;
var GIT_REFRESH_MS = 12e3;
var REFRESH_TIMEOUT_MS = 12e3;
var UNCERTAIN_FAST_REFRESH_MS = 9e4;
var PREPARING_REFRESH_MS = 300;
var PREPARING_FAST_REFRESH_MS = 8e3;
function sameSnapshotValue(previous, next) {
  if (Object.is(previous, next)) return true;
  if (!previous || !next || typeof previous !== "object" || typeof next !== "object" || Array.isArray(previous) !== Array.isArray(next)) return false;
  const before = previous;
  const after = next;
  const keys = Object.keys(before);
  return keys.length === Object.keys(after).length && keys.every((key) => Object.hasOwn(after, key) && sameSnapshotValue(before[key], after[key]));
}
function createVisibleRefresh(read, blocked, intervalMs, fastIntervalMs = intervalMs) {
  const controller = new AbortController();
  let reading = false;
  let requested = false;
  let fastUntil = 0;
  let preparingUntil = 0;
  let timer;
  let downgrade;
  async function poll() {
    if (controller.signal.aborted || reading || blocked() || !foreground.isActive()) return;
    reading = true;
    requested = false;
    const signal = AbortSignal.any ? AbortSignal.any([controller.signal, AbortSignal.timeout(REFRESH_TIMEOUT_MS)]) : controller.signal;
    try {
      await read(signal);
    } finally {
      reading = false;
      resume();
    }
  }
  function resume() {
    if (requested) void poll();
  }
  function request() {
    requested = true;
    resume();
  }
  function stopTimers() {
    if (timer !== void 0) G.clearInterval(timer);
    if (downgrade !== void 0) G.clearTimeout(downgrade);
    timer = void 0;
    downgrade = void 0;
  }
  function schedule() {
    stopTimers();
    if (controller.signal.aborted || !foreground.isActive()) return;
    const time = Date.now();
    const preparing = preparingUntil > time;
    const remaining = (preparing ? preparingUntil : fastUntil) - time;
    timer = G.setInterval(poll, preparing ? PREPARING_REFRESH_MS : remaining > 0 ? fastIntervalMs : intervalMs);
    if (remaining > 0 && Number.isFinite(remaining)) {
      downgrade = G.setTimeout(schedule, Math.min(remaining, UNCERTAIN_FAST_REFRESH_MS));
    }
  }
  const foreground = subscribeToForeground(() => {
    schedule();
    request();
  }, stopTimers);
  schedule();
  return {
    request,
    resume,
    signal: controller.signal,
    setFastUntil(deadline, preparationDeadline = 0) {
      if (deadline === fastUntil && preparationDeadline === preparingUntil) return;
      fastUntil = deadline;
      preparingUntil = preparationDeadline;
      schedule();
    },
    dispose() {
      controller.abort();
      foreground.dispose();
      stopTimers();
    }
  };
}
function workbenchFastRefreshUntil(run, unconfirmedRoutes) {
  if (run.archivedAt || run.dismissedAt || run.phase === "cancelled") {
    unconfirmedRoutes.clear();
    return 0;
  }
  const mainline = run.mainline;
  let active = Boolean(!run.gitSetupRequired && (run.phase === "preparing" || run.phase === "waiting_source") || mainline?.phase === "running" || mainline?.phase === "queued" || mainline?.children.some((child) => child.active));
  const observedRoutes = /* @__PURE__ */ new Set();
  let deadline = 0;
  for (const route of run.routes) {
    if (route.cleanedAt || route.releasedWorktree) continue;
    if (!route.detachedAt && route.phase !== "uncertain" && route.phase !== "needs-attachments" && unfinishedComparisonPhases.has(route.phase)) active = true;
    let hasUnconfirmedDispatch = false;
    for (const dispatch of route.dispatches) {
      if (dispatch.result || !unfinishedComparisonPhases.has(dispatch.phase) || dispatch.phase === "needs-attachments") continue;
      if (dispatch.phase === "uncertain") {
        hasUnconfirmedDispatch = true;
        const since = Date.parse(dispatch.uncertainSince ?? dispatch.createdAt);
        if (Number.isFinite(since)) deadline = Math.max(deadline, since + UNCERTAIN_FAST_REFRESH_MS);
      } else active = true;
    }
    if (!route.detachedAt && route.phase === "uncertain" && !hasUnconfirmedDispatch) {
      const key = JSON.stringify([run.id, route.id, route.sessionId, route.attempt]);
      const since = unconfirmedRoutes.get(key) ?? Date.now();
      observedRoutes.add(key);
      unconfirmedRoutes.set(key, since);
      deadline = Math.max(deadline, since + UNCERTAIN_FAST_REFRESH_MS);
    }
  }
  for (const key of unconfirmedRoutes.keys()) {
    if (!observedRoutes.has(key)) unconfirmedRoutes.delete(key);
  }
  return active ? Infinity : deadline;
}
var PREVIEW_REQUEST_TIMEOUT_MS = 35e3;
function withRequestDeadline(signal, timeout) {
  return typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function" ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal;
}
function paneOrderAfterDrop(windowIds, source, target, after) {
  const next = windowIds.filter((id) => id !== source);
  next.splice(next.indexOf(target) + Number(after), 0, source);
  return next;
}
function loadAdoptionCleanup(runId) {
  try {
    const raw = browserStorage()?.getItem("qask:adoption-cleanup:" + runId);
    const plan = raw && JSON.parse(raw);
    if (plan && typeof plan.routeId === "string" && typeof plan.decisionId === "string" && Array.isArray(plan.operations) && plan.operations.length && plan.operations.every((item) => typeof item?.routeId === "string" && typeof item.deleteBranch === "boolean")) return plan;
  } catch {
  }
}
function remainingAdoptionCleanup(plan, outcomes) {
  const operations = plan.operations.flatMap((operation) => {
    const outcome = outcomes.find((item) => item.routeId === operation.routeId);
    if (!outcome?.directoryRemoved) return [operation];
    if (!operation.deleteBranch || outcome.branchDeleted) return [];
    return [operation.directoryDone ? operation : { ...operation, directoryDone: true }];
  });
  return operations.length === plan.operations.length && operations.every((item, index) => item === plan.operations[index]) ? plan : { ...plan, operations };
}
function endCleanupItemKey(item) {
  return item.worktreeId ?? item.routeId;
}
function canSelectEndCleanup(item) {
  return Boolean(!item.directoryRemoved && item.canRemove && item.fingerprint);
}
function canSelectWindowBranch(item) {
  return Boolean(item.branchDeleted !== true && item.canDeleteBranch && item.fingerprint && item.branchFingerprint);
}
function selectedWindowCleanupItems(review) {
  return (review.items ?? []).filter((item) => canSelectEndCleanup(item) && review.selections.has(endCleanupItemKey(item)));
}
function chooseWindowCleanupItems(review, keys, checked, operation = "directory") {
  const selections = new Set(review.selections);
  const branchSelections = new Set(review.branchSelections);
  for (const item of review.items ?? []) {
    const key = endCleanupItemKey(item);
    if (!keys.includes(key)) continue;
    if (operation === "directory") {
      if (checked && canSelectEndCleanup(item)) selections.add(key);
      else if (!checked && !item.directoryRemoved) {
        selections.delete(key);
        branchSelections.delete(key);
      }
    } else if (checked && canSelectWindowBranch(item) && (item.directoryRemoved || selections.has(key))) branchSelections.add(key);
    else branchSelections.delete(key);
  }
  return { ...review, selections, ...review.branchSelections && { branchSelections } };
}
function approvedWindowCleanupItems(review) {
  return (review.items ?? []).flatMap((item) => {
    const key = endCleanupItemKey(item);
    const directory = canSelectEndCleanup(item) && review.selections.has(key);
    const branch = canSelectWindowBranch(item) && (review.branchSelections?.has(key) ?? directory);
    if (!directory && !(item.directoryRemoved && branch)) return [];
    return [{
      routeId: item.routeId,
      fingerprint: item.fingerprint,
      ...branch && { branchFingerprint: item.branchFingerprint },
      ...item.directoryRemoved && { branchOnly: true }
    }];
  });
}
function hasWindowCleanupSelection(review) {
  return Boolean(review && approvedWindowCleanupItems(review).length);
}
function cleanupItemId(item) {
  return isProjectCleanupEntry(item) ? item.id : item.worktreeId ?? item.routeId;
}
function isProjectCleanupEntry(item) {
  return "id" in item && typeof item.id === "string" && "state" in item && (item.state === "detached" || item.state === "retained" || item.state === "recycled" || item.state === "git");
}
var canForgetEntry = canForgetWorkbench;
function broadcastHasDraft({ draft }) {
  return Boolean(draft.text || draft.files.length);
}
function broadcastDraftLocked({ sending, attempt }) {
  return sending === "registering" || Boolean(attempt);
}
function keyForBroadcast({ entry, sourceSessionId, id }) {
  return JSON.stringify([entry ?? "task", entry === "standalone" ? "" : sourceSessionId, id]);
}
function createComparisonWorkbench(React, {
  request,
  NativeConversation,
  BroadcastComposer,
  MarkdownText,
  Modal,
  Button,
  fileUpload,
  directoryPicker,
  registerProjectDirectory,
  appendNativeDraft,
  readNativeDraft,
  preserveNativeDraft,
  discardNativeDraft,
  openWorkspaceDirectory,
  canReviewWorkspaceChanges,
  reviewWorkspaceChanges,
  workbenchArchiving,
  requireWorkbenchWorktrees,
  directWorktreeCleanupOnly,
  workbenchCleanupActions,
  explicitWorkbenchActions,
  localizeLabel = (label) => label,
  openSessionMenu,
  canOpenGroupMenu,
  openGroupMenu,
  openPaneMenu,
  dissolveGroup,
  onWorkbenchArchived
}) {
  const h = React.createElement;
  const supportsWorkbenchCleanup = Boolean(directWorktreeCleanupOnly || workbenchCleanupActions);
  const ComparisonWorktreeControl = createComparisonWorktreeControl(React, {
    directWorktreeCleanupOnly,
    createWithDefaults: requireWorkbenchWorktrees
  });
  const WorkbenchGroupList = createWorkbenchGroupList(React);
  const SettingsOverlay = createSettingsOverlay(React, Modal);
  function SelectionDialog({ children, onClose, title = "\u91C7\u7EB3\u7A97\u53E3", wide = false }) {
    const dialog = React.useRef(null);
    React.useEffect(() => {
      if (Modal) return;
      const element = dialog.current;
      const previous = G.document?.activeElement;
      element?.showModal?.();
      return () => {
        element?.close?.();
        previous?.focus?.();
      };
    }, []);
    const props = { className: cls("selection-dialog") + (wide ? " " + cls("selection-dialog-wide") : ""), "aria-label": title };
    return Modal ? h(Modal, { ...props, title, open: true, headless: true, backdropBlur: false, shortcutModal: true, onClose }, children) : h("dialog", { ...props, ref: dialog, onCancel: (event) => {
      event.preventDefault();
      onClose();
    } }, children);
  }
  function dangerButton(label, onClick, disabled, className = "") {
    const shared = cls("dialog-button") + " " + cls("button-danger") + (className ? " " + className : "");
    return Button ? h(Button, { type: "button", variant: "outline", size: "sm", onClick, disabled, className: shared }, label) : button(label, onClick, { className: mp("button") + " " + cls("button-danger") + (className ? " " + className : ""), disabled });
  }
  const WebChatSitesEditor = createWebChatSitesEditor(React);
  let fileSequence = 0;
  let startSequence = 0;
  let standaloneAttempt;
  const shownGitLaunchNotices = /* @__PURE__ */ new Set();
  const broadcastDrafts = /* @__PURE__ */ new Map();
  const broadcastListeners = /* @__PURE__ */ new Set();
  const emptyBroadcast = { draft: emptyDraft, recipients: null };
  function updateBroadcast(key, change) {
    const previous = broadcastDrafts.get(key) ?? emptyBroadcast;
    const next = change(previous);
    if (previous === next) return;
    if (next.draft.text || next.draft.files.length || next.recipients !== null || next.attempt || next.sending) broadcastDrafts.set(key, next);
    else broadcastDrafts.delete(key);
    for (const listener of broadcastListeners) listener(key);
  }
  function WorkbenchBroadcastComposer({ draftKey, ...props }) {
    const readDraft = () => broadcastDrafts.get(draftKey)?.draft ?? emptyDraft;
    const [draft, setDraft] = React.useState(readDraft);
    React.useEffect(() => {
      const refresh = (key) => {
        if (key === draftKey) setDraft(readDraft());
      };
      broadcastListeners.add(refresh);
      refresh(draftKey);
      return () => {
        broadcastListeners.delete(refresh);
      };
    }, [draftKey]);
    return h(BroadcastComposer, { ...props, ...draft });
  }
  function clientRequestId() {
    return G.crypto?.randomUUID?.() ?? `client-${Date.now()}-${++startSequence}`;
  }
  function button(label, onClick, props = {}, content = label) {
    return h("button", { type: "button", className: mp("button"), onClick, ...props }, content);
  }
  function iconButton(label, onClick, content, props = {}) {
    if (Button) return h(Button, {
      type: "button",
      variant: "ghost",
      size: "sm",
      onClick,
      className: mp("button") + " " + mp("button--icon"),
      title: label,
      "aria-label": label,
      ...props
    }, content);
    return button(label, onClick, { className: mp("button") + " " + mp("button--icon"), title: label, "aria-label": label, ...props }, content);
  }
  function dialogButton(label, onClick, disabled, primary = false, outline = false) {
    const className = mp("button") + (primary ? " " + mp("button--primary") : "");
    return Button ? h(Button, {
      type: "button",
      variant: primary ? "primary" : outline ? "outline" : "ghost",
      size: "sm",
      onClick,
      disabled,
      className: cls("dialog-button")
    }, label) : button(label, onClick, { className, disabled });
  }
  function toolIcon(path) {
    return h("svg", {
      className: mp("icon"),
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.7,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true
    }, h("path", { d: path }));
  }
  function maximizeIcon(maximized) {
    return toolIcon(maximized ? "M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5" : "M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5");
  }
  function input(label, value, change, props = {}) {
    return h("input", {
      className: mp("field"),
      "aria-label": label,
      value,
      onChange: (event) => change(event.currentTarget.value),
      ...props
    });
  }
  function select(label, value, change, options, disabled = false) {
    return h("select", {
      className: mp("field"),
      "aria-label": label,
      value,
      disabled,
      onChange: (event) => change(event.currentTarget.value)
    }, ...options);
  }
  const option = (value, title, disabled = false) => h("option", { key: value, value, disabled }, title);
  async function call(operation, payload, signal) {
    const reply = await request("comparison." + operation, payload, signal);
    if (!reply.ok) throw new ComparisonRequestError(reply.error.code, reply.error.message);
    return reply.value;
  }
  function openStandaloneWorkspace(payload) {
    const key = JSON.stringify(payload);
    if (!standaloneAttempt || standaloneAttempt.payload !== key || standaloneAttempt.run) {
      standaloneAttempt = { payload: key, id: clientRequestId() };
    }
    const attempt = standaloneAttempt;
    if (attempt.run) return Promise.resolve(attempt.run);
    attempt.request ??= call("standalone.open", { ...payload, clientRequestId: attempt.id }).then((value) => {
      if (value.entry !== "standalone" || !value.id || value.mainline) throw new Error("\u5BBF\u4E3B\u672A\u8FD4\u56DE\u72EC\u7ACB\u5BF9\u6BD4\u3002");
      attempt.run = value;
      return value;
    }).finally(() => {
      attempt.request = void 0;
    });
    return attempt.request;
  }
  function ChildTasks({ tasks, known }) {
    if (!tasks.length) return known === false ? h("span", { className: cls("muted") }, "\u5B50\u4EFB\u52A1\u72B6\u6001\u6682\u4E0D\u53EF\u7528") : null;
    const activeCount = tasks.filter((child) => child.active).length;
    return h(
      "details",
      { className: cls("child-tasks") },
      h("summary", null, `\u5B50\u4EFB\u52A1 ${tasks.length}`, activeCount > 0 && ` \xB7 ${activeCount} \u9879\u8FDB\u884C\u4E2D`),
      h("ul", null, ...tasks.map((child) => h(
        "li",
        { key: child.sessionId },
        h("span", null, child.title || "\u5B50\u4EFB\u52A1 " + child.sessionId.slice(-8)),
        h("span", { className: cls("muted") }, Object.hasOwn(childStatus, child.status) ? childStatus[child.status] : Object.hasOwn(mainlineStatus, child.status) ? mainlineStatus[child.status] : child.status)
      ))),
      known === false && h("p", { className: cls("muted") }, "\u90E8\u5206\u5B50\u4EFB\u52A1\u72B6\u6001\u6682\u4E0D\u53EF\u7528")
    );
  }
  function ResultOverview({ result, pending }) {
    const tests = resultTestSummary(result);
    return h(
      "div",
      { className: cls("result-overview") },
      h(
        "div",
        { className: cls("result-facts"), title: result.files && `\u7D2F\u8BA1 ${result.files.length} \u4E2A\u6587\u4EF6` },
        h(
          "span",
          { className: cls("fact-changed"), role: pending ? "status" : void 0 },
          pending ? "\u6B63\u5728\u6838\u5BF9\u6587\u4EF6\u6539\u52A8\u2026" : resultChangeSummary(result)
        ),
        h("span", { "data-status": tests.status }, tests.text)
      )
    );
  }
  function EvidenceCard({ latest, result, collapseReply = false, pending }) {
    const sections = comparisonSections(result.replies);
    const excerpt = collapseReply && (sections?.find((section) => section.label === "\u6838\u5FC3\u505A\u6CD5")?.text || result.replies.slice().reverse().find((reply) => reply.trim()))?.trim().replace(/\s+/g, " ");
    const markdown = (text, key) => h(
      "div",
      { key, className: cls(MarkdownText ? "markdown" : "reply") },
      MarkdownText ? h(MarkdownText, { text, streaming: false, omitHtml: true, labels: {
        code: { copyLabel: "\u590D\u5236", copiedLabel: "\u5DF2\u590D\u5236", toolbarLabels: { codeLabel: "\u4EE3\u7801", wrapLabel: "\u81EA\u52A8\u6362\u884C", unwrapLabel: "\u53D6\u6D88\u6362\u884C" } },
        footnotes: "\u811A\u6CE8"
      } }) : text
    );
    const raw = result.replies.length ? result.replies.map((reply, index) => markdown(reply, index)) : h("p", { className: cls("muted") }, "\u6B64\u7248\u672C\u6CA1\u6709\u56DE\u590D");
    const round = result.roundDiff;
    const files = (paths) => h("ul", null, ...paths.map((path) => h("li", { key: path }, h("code", null, path))));
    return h(
      "div",
      { className: cls("evidence") },
      excerpt && h(
        "p",
        { className: cls("reply-excerpt") },
        excerpt.length > 120 ? excerpt.slice(0, 120) + "\u2026" : excerpt
      ),
      result.note && h("p", { className: cls("muted") }, result.note),
      result.sharedTurn && h("p", { className: cls("muted") }, "\u6B64\u56DE\u5408\u5305\u542B\u5176\u4ED6\u6392\u961F\u6D88\u606F\u6216\u5F15\u5BFC"),
      sections && h(
        "details",
        null,
        h("summary", null, "\u65B9\u6848\u8BE6\u60C5"),
        ...sections.map(({ label, text }) => h("div", { key: label }, h("h4", null, localizeLabel(label)), markdown(text)))
      ),
      h("details", { key: result.id, open: !collapseReply, className: cls("result-response") }, h("summary", null, "\u539F\u59CB\u56DE\u590D"), raw),
      result.tests.length > 0 && h(
        "details",
        null,
        h("summary", null, "\u6D4B\u8BD5\u8BB0\u5F55"),
        result.snapshotId && h("p", { className: cls("muted") }, "\u4EE5\u4E0B\u662F\u6267\u884C\u65F6\u7684\u8BB0\u5F55\u3002\u7D2F\u8BA1\u5FEB\u7167\u9700\u5728\u76EE\u6807\u76EE\u5F55\u590D\u6D4B\u3002"),
        ...result.tests.map((test, index) => {
          const proof = test.provenance;
          return h(
            "details",
            { key: index },
            h("summary", null, testLabel[verifiedTestStatus(test)], " \xB7 ", h("code", null, test.command)),
            proof && h(
              "p",
              { className: cls("muted"), title: proof.sessionId },
              `\u7B2C ${proof.turn} \u8F6E`,
              proof.exitCode !== void 0 && ` \xB7 \u9000\u51FA\u7801 ${proof.exitCode}`,
              proof.cwd && h("code", null, " \xB7 ", proof.cwd)
            ),
            (test.note || !proof) && h("p", { className: cls("muted") }, test.note ?? "\u5386\u53F2\u8BB0\u5F55\u7F3A\u5C11\u539F\u751F\u8FDB\u7A0B\u9000\u51FA\u8BC1\u636E\u3002"),
            test.output && h("pre", null, test.output)
          );
        })
      ),
      !pending && h(
        "details",
        null,
        h("summary", null, "\u672C\u8F6E\u6539\u52A8"),
        round?.note && h("p", { className: cls("muted") }, round.note),
        round?.files?.length ? files(round.files) : null,
        round?.patch && h("pre", null, round.patch),
        round?.truncated && h("p", { className: cls("muted") }, "\u672C\u8F6E\u5DEE\u5F02\u672A\u5B8C\u6574\u663E\u793A\u3002"),
        round?.files && !round.files.length && !round.truncated && h("p", { className: cls("muted") }, "\u672C\u8F6E\u65E0\u6587\u4EF6\u6539\u52A8\u3002"),
        !round && h("p", { className: cls("muted") }, "\u6B64\u8BB0\u5F55\u6CA1\u6709\u53EF\u6838\u5B9E\u7684\u672C\u8F6E\u6539\u52A8\u3002")
      ),
      (result.files?.length || result.patch) && h(
        "details",
        null,
        h("summary", null, "\u7D2F\u8BA1\u6539\u52A8", result.truncated && " \xB7 \u5DEE\u5F02\u5DF2\u622A\u65AD"),
        result.files?.length ? files(result.files) : null,
        result.patch && h("pre", null, result.patch)
      ),
      latest && latest.id !== result.id && h("p", { className: cls("muted") }, "\u6B64\u540E\u6709\u65B0\u8FDB\u5EA6")
    );
  }
  return function ComparisonWorkbench({
    intent,
    sourceTitle,
    onOpen,
    onExit,
    onVisibleSession,
    onVisibleRun,
    onOpenGroup,
    onOpenSession,
    onStandaloneRun,
    onStandalone,
    onOrdinary,
    onWeb,
    SessionProvider,
    renderFactorySlot,
    renderToolsTrigger
  }) {
    const continueHereHint = "\u6CBF\u7528\u539F\u5DE5\u4F5C\u76EE\u5F55";
    const bringBackHint = "\u56DE\u539F\u4F1A\u8BDD\uFF0C\u6309\u9884\u89C8\u5E26\u56DE\u56DE\u590D\u548C\u672A\u63D0\u4EA4\u6539\u52A8";
    const mergeOnlyHint = "\u5408\u5165\u5DF2\u63D0\u4EA4\u6539\u52A8\uFF0C\u5BF9\u8BDD\u7559\u5728\u539F\u5904\u3002";
    const continueInMergeTargetLabel = "\u5408\u5165\u540E\u5728\u76EE\u6807\u76EE\u5F55\u7EE7\u7EED";
    const deleteMergedWorktreesLabel = "\u5408\u5165\u6210\u529F\u540E\u5220\u9664\u5DF2\u5408\u5165\u7684\u5DE5\u4F5C\u6811";
    const deleteMergedWorktreesHint = "\u6C38\u4E45\u5220\u9664\u901A\u8FC7\u68C0\u67E5\u7684\u5DE5\u4F5C\u6811\u76EE\u5F55\uFF0C\u4FDD\u7559 Git \u5206\u652F\u3001\u804A\u5929\u8BB0\u5F55\u548C\u539F\u9879\u76EE\u76EE\u5F55\u3002\u7EE7\u7EED\u4F1A\u8BDD\u65F6\u4F1A\u4ECE\u539F\u5206\u652F\u91CD\u5EFA\u3002";
    const unavailableWorktree = directWorktreeCleanupOnly ? "\u539F\u5DE5\u4F5C\u6811\u4E0D\u53EF\u7528" : "\u5DE5\u4F5C\u6811\u5DF2\u56DE\u6536";
    const bringBackLabel = "\u5E26\u56DE\u539F\u5BF9\u8BDD";
    const standalone = intent.entry === "standalone";
    const sourceSessionId = intent.sourceSessionId ?? "";
    const contextSessionId = intent.entry === "standalone" ? intent.contextSessionId : void 0;
    const [prepare, setPrepare] = React.useState(null);
    const [settings, setSettings] = React.useState(null);
    const [settingsDraft, setSettingsDraft] = React.useState(null);
    const [settingsSites, setSettingsSites] = React.useState([]);
    const settingsBaseline = React.useRef("");
    const sitesBaseline = React.useRef("");
    const [discardSettings, setDiscardSettings] = React.useState(false);
    const [worktreeNamingOpen, setWorktreeNamingOpen] = React.useState(false);
    const [editingTaskPreset, setEditingTaskPreset] = React.useState(false);
    const presetSettingsSection = React.useRef(null);
    const [settingsPage, setSettingsPage] = React.useState("workbench");
    const [settingsLayout, setSettingsLayout] = React.useState("dual");
    const [editedPresetId, setEditedPresetId] = React.useState("");
    const [settingsError, setSettingsError] = React.useState("");
    const [websiteError, setWebsiteError] = React.useState("");
    const [directoryCheck, setDirectoryCheck] = React.useState(null);
    React.useEffect(() => {
      if (settingsPage === "workbench" && editingTaskPreset) presetSettingsSection.current?.scrollIntoView?.({ block: "start" });
    }, [settingsPage, editingTaskPreset]);
    const [run, setRun] = React.useState(null);
    const [runId, setRunId] = React.useState(intent.runId ?? "");
    const runNavigation = React.useRef(0);
    const launchingRunId = React.useRef(intent.entry === "task" && intent.freshLaunch ? intent.runId : void 0);
    const [gitLaunchNoticeId, setGitLaunchNoticeId] = React.useState(void 0);
    const gitLaunchNoticeClose = React.useRef(null);
    const showGitLaunchNotice = gitLaunchNoticeId === runId;
    const [history, setHistory] = React.useState([]);
    const [historyLoaded, setHistoryLoaded] = React.useState(false);
    const [historyRevision, setHistoryRevision] = React.useState(0);
    const [historyOpen, setHistoryOpen] = React.useState(false);
    const [forgetTarget, setForgetTarget] = React.useState(null);
    const [endReview, setEndReview] = React.useState(null);
    const [paneAdoption, setPaneAdoption] = React.useState(null);
    const paneAdoptionKey = React.useRef(0);
    const adoptionAlternativesRead = React.useRef(null);
    React.useEffect(() => () => {
      adoptionAlternativesRead.current?.abort();
    }, [runId]);
    const adoptionCleanupByRun = React.useRef(/* @__PURE__ */ new Map());
    const [, refreshAdoptionCleanup] = React.useState(0);
    const [closeDraftReview, setCloseDraftReview] = React.useState(false);
    const [closingWorkbench, setClosingWorkbench] = React.useState(false);
    const [layoutChoiceOverride, setLayoutChoiceOverride] = React.useState(null);
    const [integration, setIntegration] = React.useState(null);
    const [integrationReading, setIntegrationReading] = React.useState(false);
    const integrationRead = React.useRef(null);
    const continuationCleanup = React.useRef(/* @__PURE__ */ new Set());
    const integrationHeading = React.useRef(null);
    const integrationTrigger = React.useRef(null);
    const [groupLists, setGroupLists] = React.useState({});
    const [archiveFilter, setArchiveFilter] = React.useState("active");
    const [groupRevision, setGroupRevision] = React.useState(0);
    const [question, setQuestion] = React.useState("");
    const [sourceFiles, setSourceFiles] = React.useState([]);
    const [slots, setSlots] = React.useState([blankSlot(0), blankSlot(1)]);
    const [mode, setMode] = React.useState("plan");
    const [workspace, setWorkspace] = React.useState(intent.entry === "standalone" ? intent.cwd ?? "" : "");
    const [workspaceDraft, setWorkspaceDraft] = React.useState("");
    const [projectOpen, setProjectOpen] = React.useState(false);
    const [projects, setProjects] = React.useState([]);
    const projectsLoaded = React.useRef(false);
    const projectTrigger = React.useRef(null);
    const projectPopup = React.useRef(null);
    const projectMounted = React.useRef(true);
    React.useEffect(() => {
      projectMounted.current = true;
      return () => {
        projectMounted.current = false;
        const previous = integrationRead.current;
        integrationRead.current = null;
        previous?.abort();
      };
    }, []);
    const [checkingWorkspace, setCheckingWorkspace] = React.useState(false);
    const autoOpen = React.useRef(standalone && !intent.runId && !intent.cleanupOnly);
    const autoTask = React.useRef(!standalone && intent.nativeWorkbench && !intent.runId ? "resume" : null);
    const retryTaskStart = React.useRef("resume");
    const skipResume = React.useRef(intent.entry === "standalone" && Boolean(intent.fresh));
    const preparedOnce = React.useRef(false);
    const [initialPresentation] = React.useState(() => intent.webReturnView ?? savedPresentation(intent.runId));
    const [layout, setLayout] = React.useState(intent.focusRouteId ? "single" : initialPresentation?.layout ?? "multiple");
    const [layoutChoice, setLayoutChoice] = React.useState(initialPresentation?.choice);
    const [defaultLayout, setDefaultLayout] = React.useState(initialPresentation?.defaultLayout ?? "auto");
    const [focused, setFocused] = React.useState(intent.focusRouteId ?? initialPresentation?.focused ?? "");
    const [highlighted, setHighlighted] = React.useState("");
    const tabNavigation = React.useRef(false);
    const [historicalPane, setHistoricalPane] = React.useState(intent.webReturnView?.historicalPane ?? null);
    const [focusRequest, setFocusRequest] = React.useState(null);
    const [maximized, setMaximized] = React.useState(intent.webReturnView?.maximized ?? false);
    const [tab, setCurrentTab] = React.useState(intent.webReturnView?.tab ?? "conversation");
    const resultNavigation = React.useRef(0);
    const [broadcastAttention, setBroadcastAttention] = React.useState(void 0);
    function setTab(next) {
      resultNavigation.current++;
      setCurrentTab(next);
    }
    const [, setBroadcastRevision] = React.useState(0);
    const broadcastKey = keyForBroadcast({ entry: intent.entry, sourceSessionId, id: runId });
    const broadcast = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast;
    const { recipients: selected, sending, attempt: unconfirmedBroadcast } = broadcast;
    const broadcasting = Boolean(sending);
    function setSelected(recipients2) {
      updateBroadcast(broadcastKey, (previous) => ({ ...previous, recipients: recipients2 }));
    }
    React.useEffect(() => {
      if (!runId) return;
      let observed = broadcast;
      const refresh = (key) => {
        if (key !== broadcastKey) return;
        const next = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast;
        const changed = next.recipients !== observed.recipients || next.sending !== observed.sending || next.attempt !== observed.attempt || broadcastHasDraft(next) !== broadcastHasDraft(observed);
        observed = next;
        if (changed) setBroadcastRevision((previous) => previous + 1);
      };
      broadcastListeners.add(refresh);
      refresh(broadcastKey);
      return () => {
        broadcastListeners.delete(refresh);
      };
    }, [broadcastKey]);
    const composerCollapseKey = "dsh-comparison:composer-collapsed";
    const [composerCollapsed, setComposerCollapsed] = React.useState(() => {
      try {
        return browserStorage()?.getItem(composerCollapseKey) === "1";
      } catch {
        return false;
      }
    });
    const toggleComposer = () => setComposerCollapsed((previous) => {
      const next = !previous;
      try {
        browserStorage()?.setItem(composerCollapseKey, next ? "1" : "0");
      } catch {
      }
      return next;
    });
    const [gitStatus, setGitStatus] = React.useState(null);
    const gitReads = React.useRef({ sequence: 0, full: 0, scoped: /* @__PURE__ */ new Map() });
    const [gitStatusRevision, setGitStatusRevision] = React.useState(0);
    const [resizeReview, setResizeReview] = React.useState(null);
    const [versions, setVersions] = React.useState(intent.webReturnView?.versions ?? {});
    const [broadcastId, setBroadcastId] = React.useState(intent.webReturnView?.broadcastId ?? null);
    const [broadcastHistoryOpen, setBroadcastHistoryOpen] = React.useState(false);
    const [application, setApplication] = React.useState(null);
    const applicationPreviewRead = React.useRef(null);
    React.useEffect(() => {
      setApplication(null);
      return cancelApplicationPreviewRead;
    }, [runId, tab]);
    const applicationDraft = React.useRef(null);
    const [cleanup, setCleanup] = React.useState(null);
    const cleanupPreviewRead = React.useRef(null);
    React.useEffect(() => () => {
      cleanupPreviewRead.current?.abort();
    }, [runId]);
    const [purging, setPurging] = React.useState(null);
    const [resultNotice, setResultNotice] = React.useState(null);
    const resultStatus = resultNotice?.text ?? "";
    const setResultStatus = (text) => setResultNotice(text ? { text } : null);
    const [taskAdoption, setTaskAdoption] = React.useState(null);
    const taskAdoptionRead = React.useRef(null);
    React.useEffect(() => () => {
      taskAdoptionRead.current?.abort();
    }, [runId]);
    const [adopting, setAdopting] = React.useState(null);
    const [gitSetup, setGitSetup] = React.useState(null);
    const gitSetupVersion = React.useRef(0);
    React.useEffect(() => () => {
      gitSetupVersion.current++;
    }, []);
    const [conflictHandoff, setConflictHandoff] = React.useState(null);
    React.useEffect(() => {
      if (!runId) return;
      try {
        const raw = browserStorage()?.getItem("dsh-multipane:merge-conflict:" + runId);
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved.runId === runId && Array.isArray(saved.ids) && saved.sessionId) setConflictHandoff(saved);
        }
      } catch {
      }
    }, [runId]);
    const [attachmentProgress, setAttachmentProgress] = React.useState(void 0);
    const [uploadErrors, setUploadErrors] = React.useState({});
    const [error, setError] = React.useState("");
    const [pollError, setPollError] = React.useState("");
    const [working, setWorking] = React.useState(false);
    const [reload, setReload] = React.useState(0);
    const busy = React.useRef(false);
    const snapshotRefresh = React.useRef(null);
    const gitRefresh = React.useRef(null);
    const lastTab = React.useRef(tab);
    const paneGrid = React.useRef(null);
    const paneOrderGesture = React.useRef(null);
    const [paneOrderDrag, setPaneOrderDrag] = React.useState(null);
    const requestVersion = React.useRef(0);
    const startAttempt = React.useRef(null);
    const [retryAttachmentTarget, setRetryAttachmentTarget] = React.useState(void 0);
    const continueOnOpen = React.useRef(Boolean(intent.continueRoute));
    const resultHeading = React.useRef(null);
    const applicationHeading = React.useRef(null);
    const applicationTrigger = React.useRef(null);
    const cleanupHeading = React.useRef(null);
    const workbenchHeading = React.useRef(null);
    const toolsMenu = React.useRef(null);
    const windowMenu = React.useRef(null);
    const detachedMenu = React.useRef(null);
    React.useEffect(() => {
      const owner = G.document;
      if (!owner?.addEventListener) return;
      const dismiss2 = (event) => {
        for (const menu of [toolsMenu.current, windowMenu.current, detachedMenu.current]) {
          if (!menu?.open) continue;
          if (event.type === "pointerdown" && !menu.contains(event.target)) menu.open = false;
          if (event.type === "keydown" && event.key === "Escape" && menu.contains(event.target)) {
            menu.open = false;
            menu.querySelector("summary")?.focus();
            event.stopPropagation();
          }
        }
      };
      owner.addEventListener("pointerdown", dismiss2, true);
      owner.addEventListener("keydown", dismiss2, true);
      return () => {
        owner.removeEventListener("pointerdown", dismiss2, true);
        owner.removeEventListener("keydown", dismiss2, true);
      };
    }, []);
    const seenUploads = React.useRef(/* @__PURE__ */ new Set());
    const panes = React.useRef(/* @__PURE__ */ new Map());
    const currentRun = run?.id === runId ? { ...run, routes: windowTitles(run.routes) } : null;
    const batches = currentRun ? broadcastBatches(currentRun) : [];
    const recentBatch = batches[0];
    const replyRound = currentRun && currentWindowRound(currentRun, recentBatch);
    const pendingTaskAdoption = currentRun?.taskAdoption;
    const taskCleanupRetry = currentRun && pendingTaskAdoption?.confirmedAt && pendingTaskAdoption.cleanup && !pendingTaskAdoption.cleanup.completedAt ? {
      target: { runId: currentRun.id, routeId: pendingTaskAdoption.routeId, resultId: pendingTaskAdoption.resultId },
      preview: {
        kind: pendingTaskAdoption.kind,
        canApply: true,
        fingerprint: pendingTaskAdoption.fingerprint,
        reply: pendingTaskAdoption.text,
        targetSessionId: currentRun.sourceSessionId,
        targetCwd: currentRun.sourceCwd,
        cleanup: pendingTaskAdoption.cleanup
      }
    } : null;
    const supportsGroups = Boolean(onOpenGroup && onOpenSession);
    const groupScope = currentRun?.sourceCwd ?? (prepare?.workspaceRequired ? "" : prepare?.source.cwd ?? "");
    const groups = groupLists.active?.scope === groupScope ? groupLists.active : null;
    const visibleGroups = groupLists[archiveFilter]?.scope === groupScope ? groupLists[archiveFilter] : null;
    const groupedHistory = supportsGroups && groups?.status !== "unsupported";
    const needsLegacyHistory = historyOpen && !groupedHistory || Boolean(
      !explicitWorkbenchActions && standalone && !runId && prepare && !prepare.nativeWorkbench && !skipResume.current && comparisonPreferences(prepare.settings).startupBehavior === "resume"
    );
    const currentGroup = (groups?.status === "ready" ? groups.groups.find((group) => group.id === runId) : void 0) ?? (visibleGroups?.status === "ready" ? visibleGroups.groups.find((group) => group.id === runId) : void 0);
    const currentProjectPath = currentRun?.sourceCwd ?? currentGroup?.sourceCwd ?? (runId ? history.find((entry) => entry.id === runId)?.sourceCwd ?? (standalone ? workspace || void 0 : void 0) : void 0);
    const conversationStarted = currentRun ? hasWorkbenchConversation(currentRun) : false;
    const mainline = currentRun?.mainline;
    const unconfirmedRoutes = React.useRef(/* @__PURE__ */ new Map());
    const unconfirmedBroadcastSince = unconfirmedBroadcast?.uncertainSince;
    const gitScope = currentRun && (tab === "conversation" || currentRun.mergeTarget) ? JSON.stringify([
      currentRun.mergeTarget?.cwd,
      currentRun.mergeTarget?.branch,
      currentRun.integrations?.length,
      mainline?.sessionId,
      mainline?.cwd,
      mainline?.phase === "unavailable",
      mainline?.result?.id,
      currentRun.routes.filter((route) => !route.detachedAt).map((route) => [
        route.sessionId,
        route.cwd,
        route.repoRoot,
        route.branch,
        Boolean(route.cleanedAt),
        Boolean(route.releasedWorktree),
        route.result?.id
      ])
    ]) : void 0;
    const nativeMainlineRoute = currentRun?.nativeWorkbench && !standalone ? currentRun.routes.find((route) => route.id === mainlineId && route.sessionId === sourceSessionId) : void 0;
    const firstWindow = standalone ? currentRun?.routes[0] : void 0;
    const applicationLabel = firstWindow?.title ?? mainlineLabel();
    const applicationDestination = standalone ? firstWindow?.sessionId && !firstWindow.cleanedAt && !firstWindow.detachedAt && firstWindow.cwd === currentRun?.sourceCwd ? { sessionId: firstWindow.sessionId, route: firstWindow } : void 0 : mainline && sourceSessionId ? { sessionId: sourceSessionId } : void 0;
    const hasMainline = !standalone && (!currentRun || Boolean(mainline && !nativeMainlineRoute));
    const legacyTask = Boolean(currentRun && !standalone && !currentRun.nativeWorkbench);
    const openRoutes = currentRun?.routes.filter((route) => !route.cleanedAt && !route.detachedAt) ?? [];
    const singleConversation = layout === "single" || openRoutes.length + Number(hasMainline) === 1;
    const detachedRoutes = currentRun?.routes.filter((route) => route.detachedAt && route.cwd && !route.purgedAt) ?? [];
    const detachedActiveCount = detachedRoutes.filter((route) => !route.cleanedAt && plainRoutePhase(route.phase) === "running").length;
    const workbenchReadOnly = Boolean(currentRun?.archivedAt || currentRun?.workbenchArchiveRollback || currentRun?.workbenchDeletion);
    const showDetachedWindows = detachedRoutes.length > 0 && !workbenchReadOnly;
    const canManageWindows = Boolean(currentRun && !currentRun.restoration && !currentRun.dismissedAt && !currentRun.gitSetupRequired && !workbenchReadOnly && currentRun.sourceAtSeq !== void 0 && ["ready", "running"].includes(currentRun.phase));
    const routesById = new Map(openRoutes.map((route) => [route.id, route]));
    const displayedWindowIds = orderedWorkbenchWindowIds(currentRun?.windowOrder, [...routesById.keys()]);
    const displayedRoutes = displayedWindowIds.map((id) => routesById.get(id));
    const focusedHistory = layout === "single" && focused === intent.focusRouteId && currentRun?.id === intent.runId ? currentRun?.routes.find((route) => route.id === focused && route.releasedWorktree) : void 0;
    const visibleRoutes = focusedHistory ? [focusedHistory] : displayedRoutes;
    const canOrderWindows = canManageWindows && currentRun?.nativeWorkbench === true && !currentRun.archivedAt && !currentRun.workbenchDeletion && !currentRun.workbenchArchiveRollback && tab === "conversation" && !singleConversation && visibleRoutes.length > 1;
    const showMainline = hasMainline;
    const gitStatusFor = (sessionId) => sessionId && gitStatus?.runId === runId ? gitStatus.sessions[sessionId] : void 0;
    const gitFor = (sessionId) => {
      const status = gitStatusFor(sessionId);
      return status?.unavailable ? void 0 : status;
    };
    const mainlineSelected = currentRun?.selection?.routeId === mainlineId;
    const sourceBusy = Boolean(prepare?.source.active || prepare?.source.children?.some((child) => child.active));
    const mainlineBusy = mainline ? mainline.phase === "running" || mainline.phase === "queued" || mainline.children.some((child) => child.active) : sourceBusy;
    const repliesPending = broadcasting || unconfirmedBroadcast || openRoutes.some((route) => {
      if (!replyRound) return busyRoutes.has(route.phase);
      const phase = replyRound.dispatches.get(route.id)?.phase;
      return phase !== void 0 && (busyRoutes.has(phase) || phase === "uncertain");
    }) || (showMainline || nativeMainlineRoute) && mainlineBusy;
    const nativePaneMenu = Boolean(openPaneMenu && canOpenGroupMenu?.());
    const reviewPaneAdoption = Boolean(directWorktreeCleanupOnly && !legacyTask);
    const adopted = currentRun?.routes.find((route) => route.id === currentRun.selection?.routeId);
    const implementationDecisionId = currentRun?.selection?.decisionId ?? currentRun?.selection?.selectedAt;
    const storedAdoptionCleanup = currentAdoptionCleanup();
    const pendingAdoptionCleanup = storedAdoptionCleanup?.routeId === adopted?.id && storedAdoptionCleanup?.decisionId === implementationDecisionId ? storedAdoptionCleanup : void 0;
    const implementation = adopted?.dispatches.filter((dispatch) => dispatch.purpose === "implementation" && (dispatch.implementationDecisionId ? dispatch.implementationDecisionId === implementationDecisionId : Boolean(currentRun?.selection && dispatch.createdAt >= currentRun.selection.selectedAt))).at(-1);
    const adoptedSessionId = currentRun?.selection?.sessionId ?? adopted?.sessionId;
    const pendingMergeReceipts = [...currentRun?.merges ?? [], ...currentRun?.integrations ?? []].filter(canRecoverMergeContinuation).sort((left, right) => (("at" in right ? right.at : right.startedAt) ?? "").localeCompare(
      ("at" in left ? left.at : left.startedAt) ?? ""
    ));
    const pendingMergeReceipt = pendingMergeReceipts[0];
    const shownReceiptIds = [currentRun?.merges?.at(-1)?.id, currentRun?.integrations?.at(-1)?.id, pendingMergeReceipt?.id];
    const olderMergeReceipts = [...currentRun?.merges ?? [], ...currentRun?.integrations ?? []].filter((receipt) => !shownReceiptIds.includes(receipt.id)).sort((left, right) => ("at" in right ? right.at : right.startedAt).localeCompare("at" in left ? left.at : left.startedAt));
    const adoptedAttempt = adoptedSessionId !== adopted?.sessionId ? adopted?.priorAttempts?.find((attempt) => attempt.sessionId === adoptedSessionId) : void 0;
    const focusedRoute = visibleRoutes.find((route) => route.id === focused);
    const adoptedVisibleRoute = visibleRoutes.find((route) => route.id === currentRun?.selection?.routeId);
    const activePaneId = showMainline && focused === mainlineId ? mainlineId : focusedRoute?.id ?? adoptedVisibleRoute?.id ?? (showMainline ? mainlineId : visibleRoutes[0]?.id);
    const activeRoute = visibleRoutes.find((route) => route.id === activePaneId);
    const historicalAttempt = activeRoute?.id === historicalPane?.routeId ? activeRoute?.priorAttempts?.find((attempt) => attempt.sessionId === historicalPane?.sessionId) : void 0;
    const visibleAttempt = historicalAttempt ?? activeRoute;
    const visibleSessionId = activePaneId === mainlineId ? sourceSessionId : visibleAttempt?.cwd && !visibleAttempt.cleanedAt ? visibleAttempt.sessionId : void 0;
    const preparingWindows = Boolean(currentRun?.nativeWorkbench && currentRun.phase === "preparing" && !currentRun.gitSetupRequired);
    const preparingToolQuestion = Boolean(preparingWindows && currentRun?.trigger === "tool" && currentRun.question && !currentRun.routes.some((route) => route.additionRequestId));
    const recipients = currentRun ? comparisonRecipients(currentRun, null, !singleConversation) : [];
    const composerAvailable = !workbenchReadOnly && !singleConversation && !historicalPane && recipients.length > 0;
    const defaultRecipients = currentRun?.selection ? recipients.filter((route) => route.id === currentRun.selection?.routeId) : nativeMainlineRoute && currentRun?.startFrom === "after-team" ? recipients.filter((route) => route.id !== mainlineId) : recipients;
    const selectedIds = selected === null ? defaultRecipients.map((route) => route.id) : recipients.filter((route) => selected.includes(route.id)).map((route) => route.id);
    const pendingLayout = currentRun?.pendingLayout === "hexa" && currentRun.routes.length === 5 ? "five" : currentRun?.pendingLayout;
    const layoutConfirmChoice = (layoutChoiceOverride?.runId === runId ? layoutChoiceOverride.layout : pendingLayout) ?? "dual";
    React.useEffect(() => {
      if (!currentRun || currentRun.id !== launchingRunId.current || !["ready", "running"].includes(currentRun.phase)) return;
      launchingRunId.current = void 0;
      if (!currentRun.gitWarning || currentRun.chatOnly || currentRun.dismissedAt || shownGitLaunchNotices.has(currentRun.id)) return;
      shownGitLaunchNotices.add(currentRun.id);
      setGitLaunchNoticeId(currentRun.id);
    }, [currentRun?.id, currentRun?.phase, currentRun?.gitWarning, currentRun?.chatOnly, currentRun?.dismissedAt]);
    function dismissGitLaunchNotice() {
      const close = gitLaunchNoticeClose.current;
      if (close && G.document?.activeElement === close) workbenchHeading.current?.focus({ preventScroll: true });
      setGitLaunchNoticeId(void 0);
    }
    React.useEffect(() => {
      if (!gitLaunchNoticeId) return;
      const timer = setTimeout(dismissGitLaunchNotice, 7e3);
      return () => clearTimeout(timer);
    }, [gitLaunchNoticeId]);
    React.useEffect(() => {
      if (!resultNotice?.temporary) return;
      const timer = setTimeout(() => setResultNotice((current) => current === resultNotice ? null : current), 4e3);
      return () => clearTimeout(timer);
    }, [resultNotice]);
    React.useEffect(() => {
      if (!standalone || !currentRun?.nativeWorkbench || !currentRun.layout || currentRun.phase === "cancelled" || currentRun.dismissedAt || !openRoutes.length) return;
      const preset = layoutForPaneCount(void 0, openRoutes.length).id;
      try {
        browserStorage()?.setItem(lastLayoutKey(currentRun.sourceCwd), preset);
      } catch {
      }
    }, [standalone, currentRun?.layout, currentRun?.id, currentRun?.phase, currentRun?.dismissedAt, currentRun?.nativeWorkbench, currentRun?.sourceCwd, openRoutes.length]);
    React.useEffect(() => {
      if (!runId || !gitScope) return;
      const refresh = createVisibleRefresh(async (signal) => {
        const version = requestVersion.current;
        const sequence = ++gitReads.current.sequence;
        try {
          const sessions = await call("git.status", { runId, activeOnly: true }, signal);
          if (!signal.aborted && version === requestVersion.current) {
            publishGitPoll(sequence, sessions);
          }
        } catch {
          if (!refresh.signal.aborted && version === requestVersion.current) {
            const expected = currentRun?.routes.filter((route) => route.cwd && !route.cleanedAt && !route.releasedWorktree && !route.detachedAt && (route.branch || currentRun.mergeTarget)).map((route) => route.sessionId) ?? [];
            if (mainline?.sessionId && mainline.phase !== "unavailable" && (mainline.branch || currentRun?.mergeTarget)) expected.push(mainline.sessionId);
            const unavailable = { unavailable: true };
            const sessions = Object.fromEntries(expected.map((id) => [id, unavailable]));
            publishGitPoll(sequence, sessions);
          }
        }
      }, () => busy.current, GIT_REFRESH_MS);
      gitRefresh.current = refresh;
      refresh.request();
      return () => {
        gitRefresh.current = null;
        refresh.dispose();
      };
    }, [runId, gitScope, gitStatusRevision]);
    React.useEffect(() => {
      if (!currentRun?.id) return;
      const value = { layout, choice: layoutChoice, defaultLayout, focused: focused || void 0 };
      try {
        browserStorage()?.setItem(presentationKey(currentRun.id), JSON.stringify(value));
      } catch {
      }
    }, [currentRun?.id, layout, layoutChoice, defaultLayout, focused]);
    React.useEffect(() => {
      if (currentRun && (conversationStarted || currentGroup) && !currentRun.archivedAt && !currentGroup?.archivedAt && !currentRun.dismissedAt && currentRun.phase !== "cancelled") {
        rememberWorkbench(currentRun.sourceCwd, currentRun.id);
      }
    }, [
      currentRun?.id,
      currentRun?.sourceCwd,
      currentRun?.archivedAt,
      currentRun?.dismissedAt,
      currentRun?.phase,
      conversationStarted,
      currentGroup?.id,
      currentGroup?.archivedAt
    ]);
    React.useEffect(() => {
      if (!projectOpen && projectsLoaded.current) return;
      const controller = new AbortController();
      void call("projects", {}, controller.signal).then((value) => {
        if (!controller.signal.aborted) {
          projectsLoaded.current = true;
          setProjects(value);
        }
      }).catch(() => {
      });
      return () => controller.abort();
    }, [projectOpen]);
    React.useEffect(() => {
      if (!projectOpen) return;
      const popup = projectPopup.current;
      if (!popup) return;
      const dismiss2 = (event) => {
        if (event.newState === "closed") setProjectOpen(false);
      };
      popup.addEventListener("toggle", dismiss2);
      popup.showPopover?.({ source: projectTrigger.current });
      return () => {
        popup.removeEventListener("toggle", dismiss2);
        if (popup.matches?.(":popover-open")) popup.hidePopover();
      };
    }, [projectOpen]);
    function errorText(failure) {
      return failure instanceof Error ? failure.message : String(failure);
    }
    function paneInteraction(id, navigate) {
      return {
        "data-focused": highlighted === id ? "true" : void 0,
        onPointerDownCapture: () => {
          navigate();
          setHighlighted(id);
        },
        onKeyDownCapture: () => setHighlighted(id),
        onFocusCapture: () => {
          navigate();
          if (tabNavigation.current) setHighlighted(id);
        },
        onBlurCapture: (event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setHighlighted((previous) => previous === id ? "" : previous);
          }
        }
      };
    }
    async function mutate(operation, onError = (failure) => setError(errorText(failure)), signal) {
      if (busy.current || signal?.aborted) return;
      busy.current = true;
      requestVersion.current++;
      setWorking(true);
      setError("");
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener("abort", finish);
        busy.current = false;
        if (!projectMounted.current) return;
        setWorking(false);
        snapshotRefresh.current?.resume();
        gitRefresh.current?.resume();
      };
      signal?.addEventListener("abort", finish, { once: true });
      try {
        await operation();
      } catch (failure) {
        if (!signal?.aborted) onError(failure);
      } finally {
        finish();
      }
    }
    function publishGitPoll(sequence, sessions) {
      const reads = gitReads.current;
      if (sequence < reads.full) return;
      reads.full = sequence;
      const newerScopes = [...reads.scoped].filter(([, scoped]) => scoped > sequence);
      reads.scoped = new Map(newerScopes);
      setGitStatus((previous) => {
        const next = { ...sessions };
        if (previous?.runId === runId) {
          for (const [id] of newerScopes) {
            if (previous.sessions[id]) next[id] = previous.sessions[id];
          }
          if (sameSnapshotValue(previous.sessions, next)) return previous;
        }
        return { runId, sessions: next };
      });
    }
    function invalidateGitStatus() {
      gitReads.current.scoped.clear();
      setGitStatus(null);
      setGitStatusRevision((revision) => revision + 1);
    }
    function closeWorkbench(action) {
      if (busy.current) return;
      if (!readNativeDraft || !currentRun?.nativeWorkbench || hasWorkbenchConversation(currentRun)) {
        onExit();
        return;
      }
      const nativeDrafts = currentRun.routes.filter((route) => route.sessionId.startsWith(`session-comparison-${route.id}-`)).map((route) => ({ sessionId: route.sessionId, draft: readNativeDraft(route.sessionId) }));
      const currentBroadcast = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast;
      const unsettled = Boolean(currentBroadcast.sending || currentBroadcast.attempt) || nativeDrafts.some((item) => item.draft === "busy");
      const hasDraft = broadcastHasDraft(currentBroadcast) || nativeDrafts.some((item) => item.draft === "present");
      if (!action && hasDraft && !unsettled) {
        setCloseDraftReview(true);
        return;
      }
      const keep = action === "keep" || unsettled || nativeDrafts.some((item) => item.draft === "unknown") || action === "discard" && nativeDrafts.filter((item) => item.draft === "present").some((item) => discardNativeDraft?.(item.sessionId) !== true);
      if (keep && nativeDrafts.some((item) => item.draft !== "empty" && preserveNativeDraft?.(item.sessionId) === false)) {
        setCloseDraftReview(false);
        setError("\u6682\u65F6\u65E0\u6CD5\u4FDD\u7559\u8349\u7A3F\u3002\u8BF7\u5904\u7406\u8349\u7A3F\u540E\u518D\u5173\u95ED\u5DE5\u4F5C\u53F0\u3002");
        return;
      }
      if (action === "discard" && !unsettled) {
        updateBroadcast(broadcastKey, (previous) => ({ ...previous, draft: emptyDraft }));
      }
      setCloseDraftReview(false);
      setClosingWorkbench(true);
      void mutate(async () => {
        const result = await call("workbench.close", {
          runId,
          sessionIds: currentRun.routes.map((route) => route.sessionId),
          ...keep ? { keep: true } : {}
        });
        if (result.status === "removed") {
          broadcastDrafts.delete(broadcastKey);
          if (standaloneAttempt?.run?.id === runId) standaloneAttempt = void 0;
          onStandaloneRun?.("");
        }
        onExit();
      }, (failure) => {
        setClosingWorkbench(false);
        setError(errorText(failure));
      });
    }
    function cancelWorkbenchPreparation() {
      if (!currentRun || currentRun.preparationCancelRequested) return;
      void mutate(async () => setRun(await call("cancel", {
        runId,
        ...currentRun.nativeWorkbench && { preparationOnly: true }
      })));
    }
    function savePaneOrder(id, target, expectedWindowIds, focus) {
      if (!canOrderWindows || busy.current || !expectedWindowIds.includes(target.id)) return;
      const windowIds = paneOrderAfterDrop(expectedWindowIds, id, target.id, target.after);
      if (windowIds.every((windowId, index) => windowId === expectedWindowIds[index])) return;
      void mutate(async () => {
        setRun(await call("workbench.window.order", { runId, windowIds, expectedWindowIds }));
        if (focus) G.requestAnimationFrame?.(() => focus.isConnected && focus.focus({ preventScroll: true }));
      }, (failure) => {
        setError(errorText(failure));
        if (failure instanceof ComparisonRequestError && failure.code === "stale") setReload((previous) => previous + 1);
      });
    }
    function paneOrderTarget(source, x, y) {
      const grid = paneGrid.current?.getBoundingClientRect();
      if (!grid || x < grid.left || x > grid.right || y < grid.top || y > grid.bottom) return;
      const boxes = visibleRoutes.flatMap((route) => {
        const box2 = panes.current.get(route.id)?.getBoundingClientRect();
        return box2?.width && box2.height ? [{ id: route.id, box: box2 }] : [];
      });
      let nearest;
      let distance = Infinity;
      for (const candidate of boxes) {
        const { box: box2 } = candidate;
        const dx = Math.max(box2.left - x, x - box2.right, 0);
        const dy = Math.max(box2.top - y, y - box2.bottom, 0);
        const nextDistance = dx * dx + dy * dy;
        if (nextDistance < distance) {
          distance = nextDistance;
          nearest = candidate;
        }
      }
      if (!nearest || nearest.id === source) return;
      const { id, box } = nearest;
      const inline = boxes.some((other) => other.id !== id && Math.abs(other.box.top - box.top) < 2);
      const after = inline ? x > (box.left + box.right) / 2 : y > (box.top + box.bottom) / 2;
      return { id, inline, after };
    }
    function clearPaneOrderGesture() {
      paneOrderGesture.current = null;
      setPaneOrderDrag(null);
    }
    React.useEffect(() => {
      clearPaneOrderGesture();
    }, [runId, tab, layout]);
    function paneOrderHandle(route) {
      if (!canOrderWindows) return null;
      return h("div", {
        className: cls("pane-order-handle"),
        "data-pane-order-handle": true,
        role: "group",
        tabIndex: 0,
        "aria-label": `\u8C03\u6574 ${route.title} \u7684\u4F4D\u7F6E`,
        "aria-description": "\u62D6\u52A8\u6B64\u5904\uFF0C\u6216\u7528\u65B9\u5411\u952E\u6539\u53D8\u7A97\u53E3\u4F4D\u7F6E\u3002",
        onPointerDown: (event) => {
          if (working || busy.current || paneOrderGesture.current || event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          paneOrderGesture.current = {
            id: route.id,
            runId,
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            moving: false,
            windowIds: displayedWindowIds
          };
        },
        onPointerMove: (event) => {
          const drag = paneOrderGesture.current;
          if (!drag || drag.pointerId !== event.pointerId || drag.runId !== runId) return;
          if (busy.current) {
            clearPaneOrderGesture();
            return;
          }
          if (!drag.moving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
          drag.moving = true;
          const target = paneOrderTarget(drag.id, event.clientX, event.clientY);
          setPaneOrderDrag((previous) => previous?.id === drag.id && previous.target?.id === target?.id && previous.target?.after === target?.after && previous.target?.inline === target?.inline ? previous : { id: drag.id, target });
        },
        onPointerUp: (event) => {
          const drag = paneOrderGesture.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          clearPaneOrderGesture();
          if (drag.runId !== runId || !drag.moving) return;
          const target = paneOrderTarget(drag.id, event.clientX, event.clientY);
          if (target) savePaneOrder(drag.id, target, drag.windowIds);
        },
        onPointerCancel: (event) => {
          if (paneOrderGesture.current?.pointerId === event.pointerId) clearPaneOrderGesture();
        },
        onLostPointerCapture: (event) => {
          if (paneOrderGesture.current?.pointerId === event.pointerId) clearPaneOrderGesture();
        },
        onKeyDown: (event) => {
          if (event.key === "Escape" && paneOrderGesture.current) {
            event.preventDefault();
            event.stopPropagation();
            clearPaneOrderGesture();
            return;
          }
          const after = event.key === "ArrowRight" || event.key === "ArrowDown";
          if (!after && event.key !== "ArrowLeft" && event.key !== "ArrowUp") return;
          event.preventDefault();
          event.stopPropagation();
          const target = displayedWindowIds[displayedWindowIds.indexOf(route.id) + (after ? 1 : -1)];
          if (target) savePaneOrder(route.id, { id: target, after, inline: true }, displayedWindowIds, event.currentTarget);
        }
      });
    }
    function applyLaunchDefaults(value, latestSettings = value.settings) {
      const preferences = comparisonPreferences(latestSettings);
      setDefaultLayout(standalone ? preferences.defaultLayout : "auto");
      setLayout("multiple");
      setLayoutChoice(void 0);
    }
    React.useEffect(() => {
      const controller = new AbortController();
      const method = standalone ? "standalone.prepare" : "prepare";
      const launch = standalone ? { ...workspace ? { cwd: workspace } : { contextSessionId }, layoutManaged: true } : { sourceSessionId };
      const payload = intent.nativeWorkbench ? { ...launch, nativeWorkbench: true } : launch;
      if (standalone) setCheckingWorkspace(true);
      void call(method, payload, controller.signal).then((value) => {
        if (controller.signal.aborted) return;
        if (value.source.sessionId !== sourceSessionId) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u540C\u7684\u6765\u6E90\u4F1A\u8BDD\u3002");
        setPrepare(value);
        setSettings(value.settings);
        if (standalone) setWorkspaceDraft(value.source.cwd);
        if (!preparedOnce.current) {
          if (!intent.runId) applyLaunchDefaults(value);
          preparedOnce.current = true;
        }
      }).catch((failure) => {
        if (controller.signal.aborted) return;
        setError(errorText(failure));
        if (!settings) void call("settings.get", {}, controller.signal).then((value) => {
          if (!controller.signal.aborted) setSettings(value);
        }).catch(() => {
        });
      }).finally(() => {
        if (standalone && !controller.signal.aborted) setCheckingWorkspace(false);
      });
      return () => controller.abort();
    }, [sourceSessionId, standalone, contextSessionId, workspace, reload, intent.nativeWorkbench]);
    React.useEffect(() => {
      if (!needsLegacyHistory) return;
      const controller = new AbortController();
      void call(
        "list",
        standalone ? { entry: "standalone" } : { sourceSessionId },
        controller.signal
      ).then((value) => {
        if (controller.signal.aborted) return;
        setHistory(value.runs);
        setHistoryLoaded(true);
      }).catch((failure) => {
        if (controller.signal.aborted) return;
        setHistoryLoaded(true);
        if (historyOpen && !groupedHistory) setError(errorText(failure));
      });
      return () => controller.abort();
    }, [needsLegacyHistory, sourceSessionId, standalone, historyOpen, groupedHistory, runId, reload, historyRevision, conversationStarted]);
    function fetchGroupList(filter) {
      const controller = new AbortController();
      function loaded(list) {
        if (!controller.signal.aborted) setGroupLists((previous) => ({ ...previous, [filter]: list }));
      }
      void call("workbenches", { ...groupScope ? { cwd: groupScope } : {}, archiveFilter: filter }, controller.signal).then((value) => loaded({ scope: groupScope, status: "ready", groups: value })).catch((failure) => loaded(filter === "active" && failure instanceof ComparisonRequestError && failure.code === "not-found" ? { scope: groupScope, status: "unsupported" } : { scope: groupScope, status: "error", message: errorText(failure) }));
      return () => controller.abort();
    }
    React.useEffect(() => {
      if (supportsGroups && (groupScope || historyOpen)) return fetchGroupList("active");
    }, [supportsGroups, groupScope, historyOpen, runId, groupRevision, conversationStarted]);
    React.useEffect(() => {
      if (supportsGroups && workbenchArchiving && historyOpen && archiveFilter !== "active") return fetchGroupList(archiveFilter);
    }, [supportsGroups, workbenchArchiving, groupScope, historyOpen, archiveFilter, groupRevision]);
    function refreshGroupLists() {
      setGroupRevision((previous) => previous + 1);
      setHistoryRevision((previous) => previous + 1);
    }
    React.useEffect(() => {
      if (!supportsGroups || !workbenchArchiving) return;
      G.addEventListener?.(WORKBENCHES_CHANGED_EVENT, refreshGroupLists);
      return () => G.removeEventListener?.(WORKBENCHES_CHANGED_EVENT, refreshGroupLists);
    }, [supportsGroups, workbenchArchiving]);
    React.useEffect(() => {
      if (!autoOpen.current || runId || checkingWorkspace || busy.current || !prepare?.source.cwd || prepare.workspaceRequired) return;
      const preferences = comparisonPreferences(prepare.settings);
      const preferred = startupLayout(preferences.defaultLayout);
      if (prepare.nativeWorkbench) {
        if (!explicitWorkbenchActions && preferences.startupBehavior === "resume" && !skipResume.current && supportsGroups) {
          if (!groups || groups.status === "error") return;
          if (groups.status === "ready") {
            const eligible = groups.groups.filter((group) => !group.archivedAt && !group.dismissedAt && group.phase !== "cancelled");
            const remembered = lastViewedWorkbench(prepare.source.cwd);
            const previous = eligible.find((group) => group.id === remembered) ?? eligible.find((group) => group.hasConversation) ?? eligible[0];
            if (previous) {
              openGroup(previous);
              return;
            }
          }
        }
        const layout3 = lastLayout(prepare.source.cwd) ?? preferred;
        void startStandalone({ cwd: prepare.source.cwd, layout: layout3, nativeWorkbench: true });
        return;
      }
      if (!explicitWorkbenchActions && !skipResume.current && preferences.startupBehavior === "resume") {
        if (!historyLoaded) return;
        const previous = history.find((entry) => entry.sourceCwd === prepare.source.cwd && (!entry.layout || entry.layout === preferred) && entry.phase !== "cancelled" && !entry.dismissedAt);
        if (previous) {
          switchRun(previous.id, false, true);
          return;
        }
      }
      const layout2 = lastLayout(prepare.source.cwd) ?? preferred;
      void startStandalone({ cwd: prepare.source.cwd, layout: layout2, expectedFingerprint: prepare.code?.fingerprint });
    }, [historyLoaded, history, prepare, runId, checkingWorkspace, working, intent.nativeWorkbench, supportsGroups, groups]);
    React.useEffect(() => {
      if (!autoTask.current || !prepare?.nativeWorkbench || runId || busy.current) return;
      void startTaskWorkbench(autoTask.current === "resume");
    }, [prepare, runId, working]);
    React.useEffect(() => {
      if (currentRun?.gitSetupRequired && currentRun.phase !== "cancelled" && !currentRun.dismissedAt) openTaskGitSetup(currentRun);
    }, [currentRun?.id, currentRun?.gitSetupRequired]);
    React.useEffect(() => {
      if (!runId) return;
      const refresh = createVisibleRefresh(async (signal) => {
        const version = requestVersion.current;
        try {
          const value = await call("get", { runId, view: "workbench", ...intent.nativeWorkbench && { includePreparationProgress: true, includeResultProgress: true } }, signal);
          if (signal.aborted || version !== requestVersion.current) return;
          if (value.id !== runId || (standalone ? value.entry !== "standalone" : value.sourceSessionId !== sourceSessionId)) {
            throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u540C\u7684\u5BF9\u6BD4\u8BB0\u5F55\u3002");
          }
          setRun((previous) => previous?.id === value.id && previous.updatedAt === value.updatedAt && sameSnapshotValue(previous, value) ? previous : value);
          setPollError("");
        } catch (failure) {
          if (!refresh.signal.aborted && version === requestVersion.current) setPollError(errorText(failure));
        }
      }, () => busy.current, IDLE_REFRESH_MS, ACTIVE_REFRESH_MS);
      snapshotRefresh.current = refresh;
      refresh.request();
      return () => {
        snapshotRefresh.current = null;
        refresh.dispose();
      };
    }, [runId, sourceSessionId, standalone, reload, intent.nativeWorkbench]);
    React.useEffect(() => {
      if (!run || run.id !== runId) {
        unconfirmedRoutes.current.clear();
        snapshotRefresh.current?.setFastUntil(Infinity);
        return;
      }
      const routeDeadline = workbenchFastRefreshUntil(run, unconfirmedRoutes.current);
      const registrationDeadline = unconfirmedBroadcastSince === void 0 ? 0 : unconfirmedBroadcastSince + UNCERTAIN_FAST_REFRESH_MS;
      const recentPreparation = preparingWindows ? Date.parse(run.updatedAt) + PREPARING_FAST_REFRESH_MS : 0;
      snapshotRefresh.current?.setFastUntil(
        broadcasting ? Infinity : Math.max(routeDeadline, registrationDeadline),
        Number.isFinite(recentPreparation) ? recentPreparation : 0
      );
    }, [run, runId, sourceSessionId, standalone, reload, broadcasting, unconfirmedBroadcastSince, preparingWindows]);
    React.useEffect(() => {
      if (tab === "results" && lastTab.current !== "results") {
        snapshotRefresh.current?.request();
        gitRefresh.current?.request();
      }
      lastTab.current = tab;
    }, [tab]);
    React.useEffect(() => {
      if (!runId) return;
      let current = true;
      void loadBroadcastAttachments(cacheId(runId)).then((restored) => {
        if (current && restored?.length) setSourceFiles((previous) => previous.length ? previous : restored);
      });
      return () => {
        current = false;
      };
    }, [runId]);
    async function uploadRoute(current, route, attachments) {
      if (!route.sessionId || route.phase !== "needs-attachments") return;
      try {
        const matched = await matchComparisonAttachments(current.attachments, attachments);
        if (!matched) throw new Error("\u8BF7\u9009\u62E9\u53D1\u8D77\u65F6\u7684\u539F\u9644\u4EF6\u3002");
        setUploadErrors((previous) => ({ ...previous, [route.id]: "" }));
        const { attachmentReceipts, errors } = await prepareBroadcastAttachments(
          fileUpload,
          [route],
          matched,
          void 0,
          (completed, total) => setAttachmentProgress({ completed, total })
        );
        const receipts = attachmentReceipts[route.id];
        if (!receipts?.length) throw new Error(errors[route.id] || "\u9644\u4EF6\u4E0A\u4F20\u672A\u5B8C\u6210\u3002");
        setRun(await call("dispatch", { runId: current.id, routeId: route.id, receipts }));
      } catch (failure) {
        setUploadErrors((previous) => ({ ...previous, [route.id]: errorText(failure) }));
      } finally {
        setAttachmentProgress(void 0);
      }
    }
    const waitingAttachment = currentRun?.routes.find((route) => route.phase === "needs-attachments" && route.sessionId && !seenUploads.current.has(route.sessionId));
    React.useEffect(() => {
      if (!currentRun || !waitingAttachment || !sourceFiles.length || working || busy.current) return;
      seenUploads.current.add(waitingAttachment.sessionId);
      void mutate(() => uploadRoute(currentRun, waitingAttachment, sourceFiles));
    }, [runId, waitingAttachment?.sessionId, sourceFiles, working]);
    React.useEffect(() => {
      if (tab === "results") resultHeading.current?.focus();
    }, [tab]);
    React.useEffect(() => {
      if (application && tab === "results") applicationHeading.current?.focus();
    }, [application, tab]);
    const cleanupOpen = Boolean(cleanup);
    React.useEffect(() => {
      if (cleanupOpen) cleanupHeading.current?.focus({ preventScroll: true });
    }, [cleanupOpen]);
    React.useEffect(() => {
      if (tab !== "conversation" || !visibleSessionId) return;
      onVisibleSession(intent.key, visibleSessionId);
      return () => onVisibleSession(intent.key);
    }, [tab, visibleSessionId, intent.key, onVisibleSession]);
    React.useEffect(() => {
      if (!onVisibleRun || !runId) return;
      onVisibleRun(intent.key, runId);
      return () => onVisibleRun(intent.key);
    }, [intent.key, runId, onVisibleRun]);
    React.useEffect(() => {
      if (!continueOnOpen.current) return;
      if (mainlineSelected && showMainline) {
        continueOnOpen.current = false;
        openMainline(true);
        return;
      }
      const route = adopted ?? (currentRun?.routes.length === 1 ? currentRun.routes[0] : void 0);
      const canOpen = adoptedAttempt ? !adoptedAttempt.cleanedAt : route?.cwd && !route.cleanedAt && (!adopted || adoptedSessionId === adopted.sessionId);
      if (route && canOpen && (!mainline || adopted || currentRun?.restoration)) {
        continueOnOpen.current = false;
        openRoute(route, true, adoptedAttempt);
      }
    }, [
      currentRun?.id,
      currentRun?.routes.length,
      mainlineSelected,
      showMainline,
      adopted?.sessionId,
      adoptedSessionId,
      adopted?.cwd,
      adoptedAttempt?.cleanedAt,
      currentRun?.routes[0]?.cwd,
      currentRun?.routes[0]?.cleanedAt
    ]);
    React.useEffect(() => {
      if (!focusRequest || tab !== "conversation") return;
      const article = panes.current.get(focusRequest.id);
      if (!article) return;
      article.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      let finished = false;
      function focusInput() {
        const editor = article.querySelector("[data-multipane-native-conversation] [data-composer-input]");
        if (!editor || finished) return;
        editor.focus({ preventScroll: true });
        setHighlighted(focusRequest.id);
        finished = true;
        setFocusRequest(null);
      }
      const observer = G.MutationObserver ? new G.MutationObserver(focusInput) : void 0;
      observer?.observe(article, { childList: true, subtree: true });
      const timer = setTimeout(() => {
        observer?.disconnect();
        setFocusRequest((previous) => previous === focusRequest ? null : previous);
      }, 2e4);
      focusInput();
      return () => {
        observer?.disconnect();
        clearTimeout(timer);
      };
    }, [focusRequest, tab, layout]);
    function openRoute(route, single = false, attempt) {
      if (attempt?.cleanedAt || !attempt && route.cleanedAt) return;
      setTab("conversation");
      setFocused(route.id);
      setHistoricalPane(attempt && attempt.sessionId !== route.sessionId ? { routeId: route.id, sessionId: attempt.sessionId, cwd: attempt.cwd } : null);
      if (single) setLayout("single");
      setFocusRequest({ id: route.id });
    }
    function resumeReleasedRoute(route, adoptResult = false) {
      void mutate(async () => {
        const updated = await call("worktree.resume", { runId, routeId: route.id });
        const resumed = updated.routes.find((item) => item.id === route.id);
        if (!resumed || resumed.releasedWorktree) throw new Error("\u5DE5\u4F5C\u6811\u5C1A\u672A\u91CD\u5EFA\uFF0C\u8BF7\u91CD\u8BD5\u3002");
        invalidateGitStatus();
        setRun(updated);
        setGroupRevision((previous) => previous + 1);
        if (resumed.detachedAt) onOpenSession?.(resumed.sessionId);
        else if (adoptResult && updated.selection?.routeId !== resumed.id) await choose(resumed, void 0, true);
        else openRoute(resumed, adoptResult);
      });
    }
    function openMainline(single = false) {
      setTab("conversation");
      setFocused(mainlineId);
      setHistoricalPane(null);
      if (single) setLayout("single");
      setFocusRequest({ id: mainlineId });
    }
    function switchRun(id, continueRoute = false, restorePresentation = false) {
      cancelIntegrationRead();
      cancelTaskAdoptionRead();
      adoptionAlternativesRead.current?.abort();
      cancelCleanupPreviewRead();
      requestVersion.current++;
      runNavigation.current++;
      continueOnOpen.current = continueRoute;
      launchingRunId.current = void 0;
      setGitLaunchNoticeId(void 0);
      applicationDraft.current = null;
      setConflictHandoff(null);
      setResizeReview(null);
      setEndReview(null);
      setCloseDraftReview(false);
      setBroadcastId(null);
      setBroadcastHistoryOpen(false);
      setBroadcastAttention(void 0);
      setAttachmentProgress(void 0);
      setRetryAttachmentTarget(void 0);
      if (standalone) {
        if (!id) {
          if (standaloneAttempt?.run) standaloneAttempt = void 0;
          prepareWorkspace(currentProjectPath ?? (!prepare?.workspaceRequired ? prepare?.source.cwd : void 0) ?? workspace);
        } else {
          autoOpen.current = false;
        }
        onStandaloneRun?.(id);
      }
      if (!standalone && !id && intent.nativeWorkbench) autoTask.current = "new";
      setRunId(id);
      setRun(null);
      setSourceFiles([]);
      setUploadErrors({});
      setVersions({});
      setApplication(null);
      setCleanup(null);
      setPurging(null);
      setResultStatus("");
      setAdopting(null);
      closeGitSetup();
      setIntegration(null);
      setPaneAdoption(null);
      setForgetTarget(null);
      setTaskAdoption(null);
      setFocused("");
      setHighlighted("");
      setHistoricalPane(null);
      setFocusRequest(null);
      if (id && restorePresentation) {
        const presentation = savedPresentation(id);
        setLayout(presentation?.layout ?? "multiple");
        setLayoutChoice(presentation?.choice);
        setDefaultLayout(presentation?.defaultLayout ?? "auto");
        setFocused(presentation?.focused ?? "");
      } else if (!id && prepare && settings) {
        applyLaunchDefaults(prepare, settings);
        setQuestion("");
      }
      setHistoryOpen(false);
      setProjectOpen(false);
      setSettingsDraft(null);
      setTab("conversation");
      setError("");
      setPollError("");
    }
    function fileRecords(picked) {
      return Array.from(picked).map((file) => ({ id: "comparison-file-" + ++fileSequence, file }));
    }
    async function restoreFiles(picked) {
      if (!currentRun || busy.current || !picked.length) return;
      const matched = await matchComparisonAttachments(currentRun.attachments, fileRecords(picked));
      if (!matched) {
        setError("\u8BF7\u9009\u62E9\u53D1\u8D77\u65F6\u7684\u539F\u9644\u4EF6\u3002");
        return;
      }
      setSourceFiles(matched);
      setError("");
      void saveBroadcastAttachments(matched, cacheId(currentRun.id));
    }
    const availableModels = prepare?.models ?? [];
    const validSlots = slots.length >= 1 && slots.length <= 3 && slots.every((slot) => slot.title.trim() && availableModels.some((model) => modelKey(model) === modelKey(slot.model)));
    const invalidWorktree = slots.find((slot) => {
      const choice = slot.workspace;
      if (!choice) return false;
      if (choice.mode === "current") return mode === "trial";
      if (choice.mode === "create") return !prepare?.code;
      return !prepare?.worktrees?.some((tree) => tree.path === choice.path);
    });
    const needsFirstSourceTurn = prepare?.source.latestCompletedSeq === null && !prepare.source.active;
    async function finishStandalone(payload) {
      const created = await openStandaloneWorkspace(payload);
      switchRun(created.id);
      launchingRunId.current = created.id;
      setRun(created);
      if (created.layout) {
        setLayout("multiple");
        setLayoutChoice(void 0);
      }
      setSettings((previous) => previous && { ...previous, standaloneCwd: created.sourceCwd });
      setSettingsDraft((previous) => previous && { ...previous, standaloneCwd: created.sourceCwd });
    }
    async function startStandalone(payload, refreshGit = false) {
      autoOpen.current = false;
      let pendingPreview;
      await mutate(async () => {
        if (payload.nativeWorkbench !== true) {
          await finishStandalone(payload);
          return;
        }
        const cwd = payload.cwd;
        if (!cwd) throw new Error("\u8BF7\u5148\u9009\u62E9\u9879\u76EE\u3002");
        const nativePayload = { ...payload, requireGitChoice: true };
        const git = refreshGit ? await call("git.inspect", { cwd }) : prepare?.source.cwd === cwd ? prepare?.git : void 0;
        if (git && git.status !== "ready") {
          pendingPreview = showGitSetup({ launch: { entry: "standalone", payload: nativePayload }, cwd, git });
          return;
        }
        try {
          await finishStandalone(nativePayload);
        } catch (failure) {
          if (!(failure instanceof ComparisonRequestError && failure.code === "git-setup-required")) throw failure;
          pendingPreview = showGitSetup({ launch: { entry: "standalone", payload: nativePayload }, cwd, git: await call("git.inspect", { cwd }) });
        }
      });
      if (pendingPreview) readInitialCommit(pendingPreview);
    }
    function openTaskGitSetup(value) {
      const git = prepare?.source.cwd === value.sourceCwd ? prepare.git : void 0;
      const pending = showGitSetup({
        launch: { entry: "task", runId: value.id },
        cwd: value.sourceCwd,
        git: git?.status === "ready" ? void 0 : git
      });
      if (pending) readInitialCommit(pending);
    }
    function showGitSetup(review) {
      const pending = !review.preview && review.git?.status !== "ready";
      gitSetupVersion.current += 1;
      setGitSetup(pending ? { ...review, loading: true } : review);
      return pending ? review : void 0;
    }
    function closeGitSetup() {
      gitSetupVersion.current += 1;
      setGitSetup(null);
    }
    function readInitialCommit(review) {
      const version = ++gitSetupVersion.current;
      const apply = (next) => {
        if (gitSetupVersion.current === version) setGitSetup(next);
      };
      void (async () => {
        apply({ ...review, loading: true, error: void 0 });
        try {
          const git = await call("git.inspect", { cwd: review.cwd }, AbortSignal.timeout?.(REFRESH_TIMEOUT_MS));
          if (gitSetupVersion.current !== version) return;
          if (git.status === "ready") {
            const ready = { ...review, git, preview: void 0, paths: void 0, loading: false, error: void 0 };
            setGitSetup(ready);
            if (requireWorkbenchWorktrees && review.launch.entry !== "prepare") resolveGitSetup(ready);
            return;
          }
          const preview = await call(
            "git.initial.preview",
            { cwd: review.cwd },
            AbortSignal.timeout?.(PREVIEW_REQUEST_TIMEOUT_MS)
          );
          const paths = preview.files.filter((file) => review.paths ? review.paths.includes(file.path) : file.selected).map((file) => file.path);
          apply({ ...review, git, preview, paths, loading: false, error: void 0 });
        } catch (failure) {
          apply({ ...review, loading: false, error: errorText(failure) });
        }
      })();
    }
    async function prepareAdoptedWorktree(request2, preview, paths) {
      const { run: updated } = await call("implementation.prepare", {
        ...request2,
        ...preview ? { initialCommit: { fingerprint: preview.fingerprint, paths: paths ?? [] } } : {}
      });
      const route = updated.routes.find((item) => item.id === request2.routeId);
      if (updated.id !== request2.runId || !route || updated.selection?.routeId !== route.id || updated.selection.sessionId !== route.sessionId) {
        throw new Error("\u5BBF\u4E3B\u672A\u786E\u8BA4\u6240\u9009\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u3002");
      }
      setRun(updated);
      closeGitSetup();
      invalidateGitStatus();
      setSelected([route.id]);
      setResultStatus("\u72EC\u7ACB\u5DE5\u4F5C\u6811\u5DF2\u5C31\u7EEA\uFF0C\u53EF\u4EE5\u5728\u6B64\u7A97\u53E3\u7EE7\u7EED\u5BF9\u8BDD\u3002");
      setGroupRevision((previous) => previous + 1);
      openRoute(route);
    }
    function prepareSelectedWorktree(route) {
      if (!currentRun || !implementationDecisionId) return;
      const request2 = { runId, routeId: route.id, sessionId: route.sessionId, decisionId: implementationDecisionId };
      let pendingPreview;
      void mutate(async () => {
        try {
          await prepareAdoptedWorktree(request2);
        } catch (failure) {
          if (!(failure instanceof ComparisonRequestError && failure.code === "git-setup-required")) throw failure;
          const cwd = currentRun.sourceCwd;
          const git = await call("git.inspect", { cwd });
          pendingPreview = showGitSetup({ launch: { entry: "prepare", request: request2, title: route.title }, cwd, git });
        }
      }).then(() => {
        if (pendingPreview) readInitialCommit(pendingPreview);
      });
    }
    function resolveGitSetup(review, chatOnly = false) {
      let latest = { ...review, error: void 0 };
      void mutate(async () => {
        setGitSetup(latest);
        if (review.launch.entry === "prepare") {
          await prepareAdoptedWorktree(review.launch.request, review.preview, review.paths);
          return;
        }
        if (!chatOnly && review.preview) {
          const committed = await call("git.initial.commit", {
            cwd: review.cwd,
            fingerprint: review.preview.fingerprint,
            paths: review.paths ?? []
          });
          latest = {
            ...latest,
            git: { status: "ready", cwd: review.cwd, root: review.preview.root, ...committed },
            preview: void 0,
            paths: void 0
          };
          setGitSetup(latest);
          setPrepare((previous) => previous?.source.cwd === review.cwd ? { ...previous, git: latest.git } : previous);
        }
        if (review.launch.entry === "standalone") {
          await finishStandalone({ ...review.launch.payload, ...chatOnly ? { chatOnly: true } : {} });
          closeGitSetup();
        } else {
          const created = await call("git.launch", { runId: review.launch.runId, ...chatOnly ? { chatOnly: true } : {} });
          if (created.id !== review.launch.runId || created.gitSetupRequired) throw new Error("\u5DE5\u4F5C\u53F0\u4ECD\u5728\u7B49\u5F85 Git \u8BBE\u7F6E\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002");
          launchingRunId.current = created.id;
          setRun(created);
          closeGitSetup();
          if (created.phase === "preparing") snapshotRefresh.current?.request();
        }
      }, (failure) => setGitSetup({ ...latest, error: errorText(failure) }));
    }
    async function applyWorkbenchResize(review) {
      const choice = review.baseChoice ?? "latest";
      const commit = choice === "latest" ? review.git?.latestCommit : review.git?.originalCommit;
      const single = review.removal?.single;
      const value = single ? await call("workbench.window.detach", { runId, routeId: single.id }) : await call("workbench.resize", {
        runId,
        layout: review.preset.id,
        windowIds: review.windowIds,
        removeIds: review.removeIds,
        ...commit ? { base: { choice, commit } } : {}
      });
      const removed = new Set(review.removeIds);
      const remaining = value.routes.filter((route) => !route.cleanedAt && !route.detachedAt);
      if (!review.removal && review.preset.count > review.windowIds.length) {
        const previousIds = new Set(review.windowIds);
        const addedIds = remaining.filter((route) => !previousIds.has(route.id)).map((route) => route.id);
        if (addedIds.length) updateBroadcast(broadcastKey, (previous) => {
          const previousSelection = previous.recipients ?? (value.selection ? [value.selection.routeId] : null);
          return previousSelection === null ? previous : { ...previous, recipients: [.../* @__PURE__ */ new Set([...previousSelection, ...addedIds])] };
        });
        if (value.phase === "preparing") snapshotRefresh.current?.request();
      }
      setRun(value);
      setResizeReview(null);
      if (!single) {
        setLayout("multiple");
        setLayoutChoice(void 0);
      }
      setFocused((previous) => removed.has(previous) ? "" : previous);
      setHighlighted((previous) => removed.has(previous) ? "" : previous);
      setHistoricalPane((previous) => previous && (!single || removed.has(previous.routeId)) ? null : previous);
      const fallback = remaining.find((route) => route.id === value.selection?.routeId)?.id ?? (showMainline ? mainlineId : remaining[0]?.id);
      const focusRemaining = remaining.length === 1 || single && layout === "single" && activePaneId === single.id;
      setFocusRequest((previous) => focusRemaining && fallback ? { id: fallback } : previous && removed.has(previous.id) ? null : previous);
      setGroupRevision((previous) => previous + 1);
      if (review.removal?.preview && review.removal.deleteIds.length) {
        const { preview, deleteIds } = review.removal;
        try {
          await deleteRunWorktrees(preview, deleteIds, deleteIds);
        } catch (failure) {
          const detail = errorText(failure);
          setError(`\u7A97\u53E3\u5DF2\u79FB\u51FA\u3002\u8BF7\u91CD\u65B0\u6838\u5BF9\u5F85\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u3002${detail}`);
          await readCleanup(deleteIds, detail).catch(() => void 0);
        }
      }
    }
    function resizeWorkbench(review) {
      if (!canManageWindows || review.stale || busy.current) return;
      void mutate(() => applyWorkbenchResize(review), (failure) => {
        if (review.git) {
          const stale = failure instanceof ComparisonRequestError && failure.code === "stale";
          setResizeReview({ ...review, stale, error: errorText(failure) });
          return;
        }
        if (review.removal) setResizeReview({ ...review, error: errorText(failure) });
        else setError(errorText(failure));
      });
    }
    function previewWorkbenchExpansion(review) {
      if (!canManageWindows || busy.current) return;
      void mutate(async () => {
        const readBase = () => call("workbench.resize.preview", {
          runId,
          layout: review.preset.id,
          windowIds: review.windowIds
        });
        const { git } = await readBase();
        const checked = { ...review, git, stale: void 0, error: void 0 };
        if (review.git) {
          if (!git) throw new Error("Git \u8D77\u70B9\u5DF2\u4E0D\u53EF\u7528\u3002\u5173\u95ED\u5F39\u7A97\u540E\u53EF\u91CD\u65B0\u9009\u62E9\u5E03\u5C40\u3002");
          setResizeReview(checked);
        } else if (git && git.originalCommit !== git.latestCommit) {
          setResizeReview(checked);
        } else {
          try {
            await applyWorkbenchResize(checked);
          } catch (failure) {
            if (!git || !(failure instanceof ComparisonRequestError) || failure.code !== "stale") throw failure;
            const { git: refreshed } = await readBase();
            if (!refreshed) throw failure;
            setResizeReview({ ...checked, git: refreshed, error: errorText(failure) });
          }
        }
      }, (failure) => {
        if (review.git) setResizeReview({ ...review, error: errorText(failure) });
        else setError(errorText(failure));
      });
    }
    function confirmWorkbenchLayout(layoutId) {
      if (busy.current) return;
      void mutate(async () => {
        const created = await call("confirmLayout", { runId, layout: layoutId });
        launchingRunId.current = runId;
        setRun(created);
        if (created.phase === "preparing" && !created.gitSetupRequired) snapshotRefresh.current?.request();
        setLayout("multiple");
        setGroupRevision((previous) => previous + 1);
      });
    }
    function restoreWindowLayout(focusWindowButton = false) {
      if (busy.current) return;
      if (historicalPane) {
        setHistoricalPane(null);
        setFocusRequest(null);
      }
      setLayout("multiple");
      if (focusWindowButton) {
        const pane = activePaneInLayout ? panes.current.get(activePaneId) : void 0;
        const target = pane?.querySelector("[data-pane-view-toggle]") ?? workbenchHeading.current;
        target?.focus({ preventScroll: true });
      }
    }
    function switchLayout(preset) {
      if (!canManageWindows || busy.current) return;
      const windowIds = openRoutes.map((route) => route.id);
      if (windowIds.length === preset.count) {
        restoreWindowLayout();
        return;
      }
      const review = { preset, windowIds, removeIds: [] };
      if (windowIds.length > preset.count) previewWorkbenchRemoval(review);
      else previewWorkbenchExpansion(review);
    }
    function removalBlockedReason(route) {
      if (route.id === nativeMainlineRoute?.id) return "\u4E3B\u7EBF\u4FDD\u7559";
      if (route.id === currentRun?.selection?.routeId) return "\u5DF2\u91C7\u7EB3";
      if (!route.cwd || route.directDeleteIntent || route.purgeIntent) return "\u6682\u4E0D\u80FD\u79FB\u51FA";
      return "";
    }
    function previewWorkbenchRemoval(review, single) {
      const windowIds = review.windowIds;
      const routeIds = single ? [single.id] : openRoutes.filter((route) => !removalBlockedReason(route)).map((route) => route.id);
      setResizeReview({ ...review, removal: { single, deleteIds: [] } });
      if (!routeIds.length) return;
      const update = (result) => {
        setResizeReview((previous) => previous?.windowIds === windowIds && previous.removal ? { ...previous, removal: { ...previous.removal, ...result } } : previous);
      };
      void call("cleanup.delete.preview", { runId, routeIds }).then(
        (preview) => update({ preview }),
        () => update({ unavailable: true })
      );
    }
    function detachWindow(route) {
      if (!canManageWindows || busy.current || openRoutes.length <= 1 || removalBlockedReason(route)) return;
      const preset = layoutForPaneCount(void 0, openRoutes.length - 1);
      previewWorkbenchRemoval({ preset, windowIds: openRoutes.map((candidate) => candidate.id), removeIds: [route.id] }, route);
    }
    function reattachWindow(route) {
      if (!canManageWindows || busy.current) return;
      void mutate(async () => {
        setRun(await call("workbench.window.attach", { runId, routeId: route.id }));
        setLayout("multiple");
        setHistoricalPane(null);
        setGroupRevision((previous) => previous + 1);
      });
    }
    async function startTaskWorkbench(resumeExisting = false) {
      autoTask.current = null;
      retryTaskStart.current = resumeExisting ? "resume" : "new";
      await mutate(async () => {
        const key = JSON.stringify([sourceSessionId, resumeExisting]);
        if (startAttempt.current?.payload !== key) startAttempt.current = { payload: key, id: clientRequestId() };
        const requestId = startAttempt.current.id;
        const created = await call("start", {
          nativeWorkbench: true,
          requireGitChoice: true,
          sourceSessionId,
          question: "",
          clientRequestId: requestId,
          ...resumeExisting ? { resumeExisting: true } : {}
        });
        if (created.sourceSessionId !== sourceSessionId || !created.nativeWorkbench) {
          throw new Error("\u5BBF\u4E3B\u672A\u8FD4\u56DE\u5F53\u524D\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u53F0\u3002");
        }
        startAttempt.current = null;
        switchRun(created.id, false, resumeExisting);
        if (!resumeExisting || created.triggerKey === `client:${requestId}`) launchingRunId.current = created.id;
        setRun(created);
      });
    }
    function changeSlot(index, change) {
      setSlots((previous) => previous.map((slot, i) => i === index ? { ...slot, ...change } : slot));
    }
    async function updateRouteWorkspace(routeId, operation, input2 = {}) {
      if (busy.current) throw new Error("\u8BF7\u7B49\u5F85\u5F53\u524D\u64CD\u4F5C\u5B8C\u6210\u3002");
      await mutate(async () => {
        const updated = await call("worktree." + operation, { runId, routeId, ...input2 });
        const route = updated.routes.find((item) => item.id === routeId);
        if (updated.id !== runId || !route) {
          throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u7684\u5DE5\u4F5C\u6811\u4E0D\u5C5E\u4E8E\u5F53\u524D\u7A97\u53E3\u3002");
        }
        invalidateGitStatus();
        setRun(updated);
        if (operation === "set") openRoute(route);
      }, (failure) => {
        throw failure;
      });
    }
    function readProjectWorktrees(signal) {
      return call("worktree.list", { runId }, signal);
    }
    async function readWorktreeGitStatus(route, signal) {
      const version = requestVersion.current;
      const reads = gitReads.current;
      const sequence = ++reads.sequence;
      const scope = await call("git.status", { runId, routeId: route.id }, withRequestDeadline(signal, REFRESH_TIMEOUT_MS));
      if (signal.aborted || version !== requestVersion.current || !scope || !sameIntegrationCheckout(route, scope.source) || scope.source.branch !== route.branch || !sameIntegrationTarget(scope.target, currentRun?.mergeTarget)) return false;
      const status = scope.sessions[route.sessionId];
      if (!status) return false;
      if (sequence > reads.full && sequence > (reads.scoped.get(route.sessionId) ?? 0)) {
        reads.scoped.set(route.sessionId, sequence);
        setGitStatus((previous) => ({ runId, sessions: {
          ...previous?.runId === runId ? previous.sessions : {},
          [route.sessionId]: status
        } }));
      }
      return true;
    }
    function createProjectWorktree(workspace2) {
      return call("worktree.create", { runId, workspace: workspace2 });
    }
    function prepareWorkspace(path) {
      autoOpen.current = true;
      skipResume.current = true;
      setError("");
      setPrepare(null);
      setCheckingWorkspace(true);
      setWorkspace(path);
      if (path === workspace) setReload((value) => value + 1);
    }
    function resetWorkspace() {
      prepareWorkspace(intent.entry === "standalone" ? intent.cwd ?? "" : "");
    }
    function openSettings(page = "workbench") {
      if (!settings || busy.current) return;
      setProjectOpen(false);
      setHistoryOpen(false);
      setSettingsError("");
      setWebsiteError("");
      setDiscardSettings(false);
      setEditingTaskPreset(false);
      setDirectoryCheck(null);
      setWorktreeNamingOpen(false);
      setSettingsPage(page);
      setSettingsLayout(startupLayout(currentRun?.layout ?? defaultLayout));
      void mutate(async () => {
        const saved = await call("settings.get", {});
        const preferences = comparisonPreferences(saved, true);
        setSettings(saved);
        const draft = { ...saved, ...preferences, standaloneWorktree: saved.standaloneWorktree };
        const sites = readWebChatSettings().sites;
        settingsBaseline.current = JSON.stringify(draft);
        sitesBaseline.current = JSON.stringify(sites);
        setSettingsSites(sites);
        setSettingsDraft(draft);
        setEditedPresetId(saved.presets.find((preset) => preset.id === preferences.taskPresetId)?.id ?? saved.presets[0]?.id ?? "");
      });
    }
    function patchSettings(change) {
      setSettingsDraft((previous) => previous && { ...previous, ...change });
      setSettingsError("");
    }
    function changeLayoutModel(preset, index, model) {
      setSettingsDraft((previous) => {
        if (!previous) return previous;
        const count = PRESETS.find((option2) => option2.id === preset).count;
        const models = previous.layoutModels?.[preset] ?? [];
        return { ...previous, layoutModels: {
          ...previous.layoutModels,
          [preset]: Array.from({ length: count }, (_, slot) => slot === index ? model : models[slot] ?? null)
        } };
      });
      setSettingsError("");
    }
    function patchPreset(id, change) {
      setSettingsDraft((previous) => previous && {
        ...previous,
        presets: previous.presets.map((preset) => preset.id === id ? { ...preset, ...change } : preset)
      });
      setSettingsError("");
    }
    function addPreset(draft, from) {
      const id = clientRequestId();
      const names = new Set(draft.presets.map(({ name: name2 }) => name2));
      const base = from ? from.name + " \u526F\u672C" : "\u65B0\u9884\u8BBE";
      let name = base;
      for (let index = 2; names.has(name); index++) name = base + " " + index;
      patchSettings({
        ...!comparisonPreferences(draft).taskPresetId ? { taskPresetId: id, defaultPresetId: id, taskWindowCount: void 0 } : {},
        presets: [...draft.presets, {
          id,
          name,
          mode: from?.mode ?? "trial",
          slots: from?.slots.map((slot) => ({ ...slot, model: { ...slot.model } })) ?? Array.from({ length: comparisonPreferences(draft).taskWindowCount - 1 }, (_, index) => blankSlot(index)),
          testCommand: from?.testCommand ?? ""
        }]
      });
      setEditedPresetId(id);
    }
    function deletePreset(draft, preset) {
      const presets = draft.presets.filter(({ id }) => id !== preset.id);
      const preferences = comparisonPreferences(draft);
      const taskPresetId = preferences.taskPresetId === preset.id ? "" : preferences.taskPresetId;
      patchSettings({
        presets,
        taskPresetId,
        defaultPresetId: taskPresetId,
        standalonePresetId: preferences.standalonePresetId === preset.id ? "" : preferences.standalonePresetId
      });
      setEditedPresetId(presets[0]?.id ?? "");
    }
    async function validateDirectory(path) {
      const checked = await call("standalone.prepare", { cwd: path });
      if (!checked.source.cwd || checked.workspaceRequired) throw new Error("\u8BF7\u9009\u62E9\u53EF\u8BBF\u95EE\u7684\u76EE\u5F55\u3002");
      return checked.source.cwd;
    }
    function checkSettingsDirectory(label, path, update) {
      if (!path.trim()) return;
      void mutate(async () => {
        try {
          const resolved = await validateDirectory(path.trim());
          update(resolved);
          setDirectoryCheck({ label, path: resolved });
        } catch (failure) {
          setDirectoryCheck(null);
          setSettingsError(errorText(failure));
        }
      });
    }
    function chooseDirectory(update, settingsPanel2 = false) {
      const pick = directoryPicker?.();
      if (!pick) return;
      void pick().then((path) => {
        if (path) update(path);
      }, (failure) => {
        if (settingsPanel2) setSettingsError(errorText(failure));
        else setError(errorText(failure));
      });
    }
    function closeSettings() {
      if (working) return;
      if (settingsDraft && (JSON.stringify(settingsDraft) !== settingsBaseline.current || JSON.stringify(settingsSites) !== sitesBaseline.current)) {
        setDiscardSettings(true);
      } else setSettingsDraft(null);
    }
    function saveWebsiteSettings(draft) {
      try {
        const { sites } = saveWebChatSites(settingsSites);
        sitesBaseline.current = JSON.stringify(sites);
        setSettingsSites(sites);
        setWebsiteError("");
        setDiscardSettings(false);
        if (JSON.stringify(draft) === settingsBaseline.current) setSettingsDraft(null);
      } catch (failure) {
        setWebsiteError(errorText(failure));
      }
    }
    function saveSettings(draft) {
      void mutate(async () => {
        try {
          const preferences = comparisonPreferences(draft, true);
          const presets = draft.presets.map((preset) => ({
            ...preset,
            name: preset.name.trim(),
            testCommand: preset.testCommand?.trim() ?? "",
            slots: preset.slots.map((slot) => ({ ...slot, title: slot.title.trim(), instruction: slot.instruction.trim() }))
          }));
          for (const preset of presets) {
            if (!preset.name || preset.slots.some((slot) => !slot.title || !slot.model.provider || !slot.model.model)) {
              setSettingsPage("workbench");
              setEditedPresetId(preset.id);
              setEditingTaskPreset(true);
              throw new Error("\u8BF7\u586B\u5199\u9884\u8BBE\u548C\u7A97\u53E3\u540D\u79F0\uFF0C\u5E76\u4E3A\u6BCF\u4E2A\u7A97\u53E3\u9009\u62E9\u6A21\u578B\u3002");
            }
          }
          if (draft.automatic === "proactive" && !preferences.taskPresetId) {
            setSettingsPage("agent");
            throw new Error("\u5141\u8BB8 Agent \u4E3B\u52A8\u53D1\u8D77\u524D\uFF0C\u8BF7\u5148\u9009\u62E9\u9ED8\u8BA4\u5916\u63F4\u9884\u8BBE\u3002");
          }
          const worktree = preferences.worktree;
          let directory = worktree.directory?.trim();
          if (worktree.location === "custom") {
            try {
              if (!directory) throw new Error("\u8BF7\u9009\u62E9\u5DE5\u4F5C\u6811\u76EE\u5F55\u3002");
              directory = await validateDirectory(directory);
            } catch (failure) {
              setSettingsPage("worktree");
              throw failure;
            }
          }
          const layoutModelChanges = PRESETS.flatMap(({ id, count }) => Array.from({ length: count }, (_, index) => {
            const before = settings?.layoutModels?.[id]?.[index] ?? null;
            const model = draft.layoutModels?.[id]?.[index] ?? null;
            return JSON.stringify(before) === JSON.stringify(model) ? [] : [{ layout: id, index, model }];
          }).flat());
          const saved = await call("settings.save", { settings: {
            ...draft,
            ...preferences,
            presets,
            defaultPresetId: preferences.taskPresetId,
            taskWindowCount: draft.taskWindowCount,
            standaloneWorktree: draft.standaloneWorktree,
            worktree: { ...worktree, directory, nameTemplate: worktree.nameTemplate.trim(), branchPrefix: worktree.branchPrefix.trim() }
          }, layoutModelChanges });
          setSettings(saved);
          const savedDraft = { ...saved, ...comparisonPreferences(saved, true), standaloneWorktree: saved.standaloneWorktree };
          settingsBaseline.current = JSON.stringify(savedDraft);
          setSettingsError("");
          setDiscardSettings(false);
          setSettingsDraft(JSON.stringify(settingsSites) === sitesBaseline.current ? null : savedDraft);
          if (!prepare && !runId) setReload((value) => value + 1);
        } catch (failure) {
          setSettingsError(errorText(failure));
        }
      });
    }
    function setRecipient(id, checked) {
      if (working || !recipients.some((route) => route.id === id)) return;
      updateBroadcast(broadcastKey, (previous) => {
        if (broadcastDraftLocked(previous)) return previous;
        const ids = previous.recipients ?? defaultRecipients.map((route) => route.id);
        return { ...previous, recipients: checked ? [.../* @__PURE__ */ new Set([...ids, id])] : ids.filter((item) => item !== id) };
      });
    }
    function editBroadcast(change) {
      updateBroadcast(broadcastKey, (previous) => broadcastDraftLocked(previous) ? previous : { ...previous, draft: { ...previous.draft, ...change } });
    }
    function sendBroadcast(operation, sending2) {
      if (busy.current || broadcastDrafts.get(broadcastKey)?.sending) return;
      const navigation = runNavigation.current;
      const startView = resultNavigation.current;
      let version = requestVersion.current;
      const isVisible = () => projectMounted.current && runNavigation.current === navigation;
      const isCurrent = () => isVisible() && version === requestVersion.current;
      const canOpenResults = () => isCurrent() && resultNavigation.current === startView;
      const publish = (value) => {
        if (!isCurrent() || value.id !== runId) return;
        version = ++requestVersion.current;
        setRun(value);
      };
      setError("");
      updateBroadcast(broadcastKey, (previous) => ({ ...previous, sending: sending2 }));
      void operation({ isVisible, isCurrent, canOpenResults, publish }).catch((failure) => {
        if (isCurrent()) setError(errorText(failure));
      }).finally(() => {
        updateBroadcast(broadcastKey, (previous) => ({
          ...previous,
          sending: void 0,
          ...previous.attempt && { attempt: { ...previous.attempt, uncertainSince: Date.now() } }
        }));
        if (isVisible()) snapshotRefresh.current?.request();
      });
    }
    async function uploadBroadcastFiles(view, targets, files, onTargetReady) {
      try {
        return await prepareBroadcastAttachments(
          fileUpload,
          targets,
          files,
          void 0,
          (completed, total) => {
            if (view.isVisible()) setAttachmentProgress({ completed, total });
          },
          onTargetReady
        );
      } finally {
        if (view.isVisible()) setAttachmentProgress(void 0);
      }
    }
    async function submitBroadcast(attempt, view) {
      const { input: input2, files } = attempt;
      const batchId = input2.clientRequestId;
      const payload = { runId: attempt.runId, ...input2 };
      const showDeliveryResults = () => {
        if (!view.isVisible()) return;
        if (view.canOpenResults() && !broadcastHasDraft(broadcastDrafts.get(broadcastKey) ?? emptyBroadcast)) {
          openBroadcastResults(batchId);
        } else {
          setBroadcastAttention(batchId);
        }
      };
      const alreadyUnconfirmed = Boolean(broadcastDrafts.get(broadcastKey)?.attempt);
      updateBroadcast(broadcastKey, (previous) => ({ ...previous, attempt }));
      if (files.length) void saveBroadcastAttachments(files, broadcastCacheId(attempt.runId, batchId));
      let reserved;
      try {
        reserved = await call("followup.reserve", payload, G.AbortSignal?.timeout?.(15e3));
        if (reserved.id !== attempt.runId || !reserved.broadcasts?.some((batch) => batch.id === batchId)) {
          throw new Error("\u5BBF\u4E3B\u672A\u786E\u8BA4\u672C\u6B21\u5E7F\u64AD\u3002");
        }
      } catch (failure) {
        const rejected = failure instanceof ComparisonRequestError && ["bad-request", "bad-state", "model-required", "not-found"].includes(failure.code);
        if (rejected) {
          if (alreadyUnconfirmed) {
            let verified;
            try {
              verified = await call("get", { runId: attempt.runId }, G.AbortSignal?.timeout?.(15e3));
              if (verified.id !== attempt.runId) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u5176\u4ED6\u5DE5\u4F5C\u53F0\u3002");
            } catch (lookupFailure) {
              if (!(lookupFailure instanceof ComparisonRequestError && lookupFailure.code === "not-found")) {
                throw new Error(`\u6682\u65F6\u65E0\u6CD5\u6838\u5BF9\u672C\u6B21\u5E7F\u64AD\u767B\u8BB0\u3002\u8BF7\u91CD\u8BD5\u6838\u5BF9\u3002${errorText(lookupFailure)}`);
              }
            }
            if (verified) {
              view.publish(verified);
              if (verified.broadcasts?.some((batch) => batch.id === batchId)) {
                updateBroadcast(broadcastKey, (previous) => ({ ...previous, attempt: void 0, draft: emptyDraft }));
                showDeliveryResults();
                return;
              }
            }
          }
          updateBroadcast(broadcastKey, (previous) => ({ ...previous, attempt: void 0 }));
          throw new Error(`\u672C\u6B21\u5E7F\u64AD\u672A\u767B\u8BB0\uFF0C\u8349\u7A3F\u5DF2\u4FDD\u7559\u3002${errorText(failure)}`);
        }
        throw new Error(`\u672C\u6B21\u5E7F\u64AD\u767B\u8BB0\u72B6\u6001\u672A\u786E\u8BA4\uFF0C\u8BF7\u6838\u5BF9\u539F\u5E7F\u64AD\u3002${errorText(failure)}`);
      }
      updateBroadcast(broadcastKey, (previous) => ({ ...previous, attempt: void 0, draft: emptyDraft, sending: "delivering" }));
      view.publish(reserved);
      try {
        let delivered;
        if (!files.length) delivered = await call("followup", payload);
        else {
          const targets = new Map(reserved.routes.flatMap((route) => {
            const dispatch = route.dispatches.find((item) => item.broadcastId === batchId && item.phase === "not-sent");
            return dispatch ? [[route.id, { route, dispatch }]] : [];
          }));
          const deliveries = [];
          const failures = [];
          await uploadBroadcastFiles(view, [...targets.values()].map(({ route }) => route), files, (routeId, receipts, error2) => {
            const { route, dispatch } = targets.get(routeId);
            deliveries.push(call("followup.deliver", {
              ...payload,
              delivery: { routeId, sessionId: route.sessionId, dispatchId: dispatch.id },
              ...receipts && { attachmentReceipts: { [routeId]: receipts } },
              ...error2 && { uploadErrors: { [routeId]: error2 } }
            }).then(() => {
              if (view.isVisible()) snapshotRefresh.current?.request();
            }, (failure) => {
              failures.push(failure);
            }));
          });
          await Promise.all(deliveries);
          delivered = await call("get", { runId: attempt.runId }, G.AbortSignal?.timeout?.(REFRESH_TIMEOUT_MS));
          if (delivered.id !== attempt.runId) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u5176\u4ED6\u5DE5\u4F5C\u53F0\u3002");
          if (failures.length) {
            view.publish(delivered);
            throw failures[0];
          }
        }
        view.publish(delivered);
        if (delivered.routes.some((route) => route.dispatches.some((dispatch) => dispatch.broadcastId === batchId && ["not-sent", "uncertain"].includes(dispatch.phase)))) showDeliveryResults();
      } catch (failure) {
        showDeliveryResults();
        throw new Error(`\u672C\u6B21\u5E7F\u64AD\u5DF2\u767B\u8BB0\uFF0C\u8BF7\u5728\u7ED3\u679C\u9875\u6838\u5BF9\u6216\u8865\u53D1\u3002${errorText(failure)}`);
      }
    }
    function follow(mode2) {
      const { draft: followup, attempt } = broadcastDrafts.get(broadcastKey) ?? emptyBroadcast;
      if (!currentRun || preparingWindows || !selectedIds.length || !followup.text.trim() && !followup.files.length || attempt) return;
      sendBroadcast(async (view) => {
        await submitBroadcast({ runId, files: followup.files, input: {
          clientRequestId: clientRequestId(),
          routeIds: selectedIds,
          text: followup.text,
          mode: mode2,
          attachments: await comparisonAttachmentManifest(followup.files)
        } }, view);
      }, "registering");
    }
    function retryBroadcast(route, dispatch, picked) {
      if (!dispatch.broadcastId || !currentRun) return;
      const batchId = dispatch.broadcastId;
      const manifest = currentRun.broadcasts?.find((batch) => batch.id === batchId)?.attachments;
      sendBroadcast(async (view) => {
        const refreshed = await call("get", { runId });
        view.publish(refreshed);
        const current = refreshed.routes.find((target) => target.id === route.id && target.sessionId === route.sessionId && !target.cleanedAt);
        const pending = current && [...current.dispatches].reverse().find((target) => target.broadcastId === batchId);
        if (!pending || pending.id !== dispatch.id || !resendableBroadcast.has(pending.phase) || pending.result) {
          if (view.isCurrent()) setRetryAttachmentTarget(void 0);
          return;
        }
        let upload;
        if (dispatch.hasAttachments) {
          if (!manifest?.length) throw new Error("\u8FD9\u6B21\u5386\u53F2\u5E7F\u64AD\u7F3A\u5C11\u539F\u9644\u4EF6\u6E05\u5355\uFF0C\u8BF7\u5728\u5BF9\u5E94\u7A97\u53E3\u91CD\u65B0\u53D1\u9001\u3002");
          const files = picked ? fileRecords(picked) : await loadBroadcastAttachments(broadcastCacheId(runId, batchId));
          const matched = files && await matchComparisonAttachments(manifest, files);
          if (!matched) {
            if (view.isCurrent()) setRetryAttachmentTarget(dispatch.id);
            if (picked) throw new Error("\u8BF7\u9009\u62E9\u672C\u6B21\u5E7F\u64AD\u7684\u539F\u9644\u4EF6\u3002");
            return;
          }
          if (view.isCurrent() && manifest.some((file) => !file.sha256)) setResultStatus("\u65E7\u8BB0\u5F55\u672A\u4FDD\u5B58\u9644\u4EF6\u6821\u9A8C\u4FE1\u606F\uFF0C\u672C\u6B21\u6309\u539F\u6587\u4EF6\u540D\u3001\u7C7B\u578B\u548C\u5927\u5C0F\u8865\u53D1\u3002");
          void saveBroadcastAttachments(matched, broadcastCacheId(runId, batchId));
          upload = await uploadBroadcastFiles(view, [route], matched);
        }
        if (view.isCurrent()) setRetryAttachmentTarget(void 0);
        view.publish(await call("followup.retry", {
          runId,
          broadcastId: batchId,
          routeId: route.id,
          dispatchId: dispatch.id,
          attachmentReceipts: upload?.attachmentReceipts[route.id],
          uploadError: upload?.errors[route.id]
        }));
      }, "delivering");
    }
    async function readTaskAdoptionRecovery(target, error2, signal) {
      setTaskAdoption({ target, recovery: {}, loading: Boolean(signal) });
      try {
        const preview = await call(
          "task.adoption.recovery.preview",
          { runId: target.runId },
          signal && withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS)
        );
        if (!signal?.aborted) setTaskAdoption({ target, recovery: { preview }, error: error2 });
      } catch (failure) {
        if (!signal?.aborted) setTaskAdoption({ target, recovery: {}, error: errorText(failure) });
      }
    }
    async function readTaskAdoption(target, signal) {
      const pending = currentRun?.taskAdoption;
      if (pending && !pending.confirmedAt) {
        return readTaskAdoptionRecovery({ runId: target.runId, routeId: pending.routeId, resultId: pending.resultId }, void 0, signal);
      }
      setTaskAdoption({ target, loading: true });
      try {
        const preview = await call(
          "task.adoption.preview",
          { ...target, includeCleanup: false },
          withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS)
        );
        if (signal.aborted) return;
        if (preview.targetSessionId !== sourceSessionId) throw new Error("\u76EE\u6807\u4F1A\u8BDD\u4E0E\u539F\u4E3B\u7EBF\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
        setTaskAdoption({ target, preview });
      } catch (failure) {
        if (!signal.aborted) setTaskAdoption({ target, error: errorText(failure) });
      }
    }
    function requestTaskAdoptionPreview(target, recovery = false) {
      if (busy.current || target.runId !== runId) return;
      const controller = new AbortController();
      taskAdoptionRead.current = controller;
      const signal = controller.signal;
      const read = () => recovery ? readTaskAdoptionRecovery(target, void 0, signal) : readTaskAdoption(target, signal);
      void mutate(read, void 0, signal).finally(() => {
        if (taskAdoptionRead.current === controller) taskAdoptionRead.current = null;
      });
    }
    function cancelTaskAdoptionRead() {
      const pending = taskAdoptionRead.current;
      taskAdoptionRead.current = null;
      pending?.abort();
    }
    function closeTaskAdoption() {
      if (busy.current && !taskAdoptionRead.current) return;
      cancelTaskAdoptionRead();
      setTaskAdoption(null);
    }
    function confirmTaskAdoption(review, retryCleanup = false) {
      const preview = review.preview;
      if (!preview?.canApply || !preview.fingerprint || retryCleanup && !preview.cleanup?.fingerprint) return;
      void mutate(async () => {
        if (!retryCleanup) setTaskAdoption({ ...review, error: void 0 });
        const value = await call(
          "task.adoption.confirm",
          {
            ...review.target,
            fingerprint: preview.fingerprint,
            ...retryCleanup ? { cleanupFingerprint: preview.cleanup?.fingerprint } : {}
          }
        );
        if (value.run?.id !== runId || value.sessionId !== sourceSessionId || !value.confirmed) {
          if (value.run?.id === runId) setRun(value.run);
          const warning = value.warning || "\u4E3B\u7EBF\u4E0A\u4E0B\u6587\u5C1A\u672A\u4FDD\u5B58\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002\u5176\u4ED6\u7A97\u53E3\u5DF2\u4FDD\u7559\u3002";
          if (retryCleanup) setResultStatus(warning);
          else if (value.run?.id === runId && value.run.taskAdoption && !value.run.taskAdoption.confirmedAt) {
            await readTaskAdoptionRecovery(review.target, warning);
          } else setTaskAdoption({ ...review, preview: void 0, error: warning });
          return;
        }
        setRun(value.run);
        setTaskAdoption(null);
        setAdopting(null);
        setSelected([mainlineId]);
        invalidateGitStatus();
        setHistoryRevision((previous) => previous + 1);
        const complete = preview.kind === "text" ? "\u6240\u9009\u65B9\u6848\u5DF2\u4FDD\u5B58\u5230\u4E3B\u7EBF\u4E0A\u4E0B\u6587\u3002" : "";
        setResultStatus([
          complete,
          value.cleanup?.removed.length ? `\u5DF2\u5220\u9664 ${value.cleanup.removed.length} \u4E2A\u672A\u9009\u7A97\u53E3\u3002` : "",
          ...value.cleanup?.kept.map((item) => `${preview.cleanup?.items.find((candidate) => candidate.routeId === item.routeId)?.title ?? item.routeId} \u5C1A\u672A\u5220\u9664\uFF1A${item.reason}`) ?? [],
          value.warning ?? ""
        ].filter(Boolean).join(" "));
        openMainline(true);
      }, (failure) => retryCleanup ? setResultStatus(`\u5220\u9664\u672A\u5B8C\u6210\uFF1A${errorText(failure)}`) : setTaskAdoption({ ...review, preview: void 0, error: errorText(failure) }));
    }
    function resolveTaskHandoff(review, action) {
      const preview = review.recovery?.preview;
      if (!preview || (action === "continue" ? !preview.canContinue : !preview.canEnd)) return;
      void mutate(async () => {
        const value = await call(
          "task.adoption.recovery.resolve",
          { runId, fingerprint: preview.fingerprint, action }
        );
        if (value.run?.id !== runId || value.sessionId !== sourceSessionId) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u540C\u7684\u5DE5\u4F5C\u53F0\u6216\u4F1A\u8BDD\u3002");
        setRun(value.run);
        if (action === "continue" && !value.confirmed) {
          if (value.run.taskAdoption && !value.run.taskAdoption.confirmedAt) await readTaskAdoptionRecovery(review.target, value.warning);
          else setTaskAdoption({ target: review.target, error: value.warning ?? "\u4EA4\u63A5\u672A\u5B8C\u6210\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002" });
          return;
        }
        setTaskAdoption(null);
        setHistoryRevision((previous) => previous + 1);
        if (action === "end") {
          setResultStatus("\u5DF2\u7ED3\u675F\u4EA4\u63A5\u3002\u5F53\u524D\u6587\u4EF6\u3001\u4E0A\u4E0B\u6587\u548C\u5176\u4ED6\u7A97\u53E3\u5747\u5DF2\u4FDD\u7559\u3002");
          return;
        }
        setAdopting(null);
        setSelected([mainlineId]);
        invalidateGitStatus();
        setResultStatus("\u7ED3\u679C\u5DF2\u4FDD\u5B58\u5230\u4E3B\u7EBF\u3002");
        openMainline(true);
      }, (failure) => setTaskAdoption({ target: review.target, recovery: {}, error: errorText(failure) }));
    }
    function taskHandoffDialog(review) {
      const preview = review.recovery?.preview;
      const close = closeTaskAdoption;
      const fileState = { none: "\u4EC5\u4EA4\u63A5\u56DE\u590D", applied: "\u5DF2\u5199\u5165\u4E3B\u7EBF", "not-applied": "\u5C1A\u672A\u5199\u5165", unknown: "\u5F85\u6838\u5BF9" };
      const contextState = { saved: "\u5DF2\u4FDD\u5B58", missing: "\u5C1A\u672A\u786E\u8BA4\u4FDD\u5B58", unknown: "\u5F85\u6838\u5BF9" };
      return h(SelectionDialog, { title: "\u6838\u5BF9\u4EA4\u63A5", onClose: close }, h(
        "div",
        { className: cls("dialog-frame") },
        h("header", { className: cls("dialog-header") }, h("h2", null, "\u6838\u5BF9\u4EA4\u63A5")),
        h(
          "div",
          { className: cls("dialog-body") },
          preview && h(
            "dl",
            { className: cls("git-merge-refs") },
            h("dt", null, "\u4EE3\u7801\u6539\u52A8"),
            h("dd", null, fileState[preview.code]),
            h("dt", null, "\u4E3B\u7EBF\u4E0A\u4E0B\u6587"),
            h("dd", null, contextState[preview.context])
          ),
          preview && h("code", { className: cls("dialog-path") }, preview.targetCwd),
          preview && h("p", { className: cls("muted") }, "\u7ED3\u675F\u4EA4\u63A5\u4F1A\u4FDD\u7559\u5F53\u524D\u6587\u4EF6\u3001\u5DF2\u4FDD\u5B58\u7684\u4E0A\u4E0B\u6587\u548C\u5176\u4ED6\u7A97\u53E3\u3002"),
          preview?.reason && h("p", { role: "status" }, preview.reason),
          preview?.endReason && h("p", { role: "status" }, preview.endReason),
          review.error && h("p", { role: "alert" }, review.error),
          working && h("p", { role: "status" }, "\u6B63\u5728\u6838\u5BF9\u4E3B\u7EBF\u2026")
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          h(
            "div",
            { className: cls("dialog-secondary") },
            dialogButton("\u5173\u95ED", close, working && !review.loading),
            (!preview || !preview.canContinue || !preview.canEnd) && dialogButton("\u91CD\u65B0\u6838\u5BF9", () => {
              requestTaskAdoptionPreview(review.target, true);
            }, working)
          ),
          dialogButton("\u7ED3\u675F\u4EA4\u63A5", () => resolveTaskHandoff(review, "end"), working || !preview?.canEnd),
          dialogButton("\u7EE7\u7EED\u4EA4\u63A5", () => resolveTaskHandoff(review, "continue"), working || !preview?.canContinue, true)
        )
      ));
    }
    function taskAdoptionDialog() {
      const review = taskAdoption;
      if (!review || review.target.runId !== runId) return null;
      if (review.recovery) return taskHandoffDialog(review);
      const preview = review.preview;
      const code = preview?.kind === "code";
      const close = closeTaskAdoption;
      return h(SelectionDialog, { title: bringBackLabel, onClose: close, wide: code }, h(
        "div",
        { className: cls("dialog-frame") },
        h("header", { className: cls("dialog-header") }, h("h2", null, bringBackLabel)),
        h(
          "div",
          { className: cls("dialog-body") },
          preview && h("p", null, preview.notice ?? (code ? "\u5C06\u56DE\u590D\u548C\u6539\u52A8\u5E26\u56DE\u539F\u4E3B\u7EBF\uFF0C\u4FDD\u5B58\u4E3A\u4E0A\u4E0B\u6587\u3002\u4F60\u4E0B\u6B21\u53D1\u8A00\u65F6\u518D\u7EE7\u7EED\u3002" : "\u5C06\u6240\u9009\u65B9\u6848\u4FDD\u5B58\u5230\u539F\u4E3B\u7EBF\u4E0A\u4E0B\u6587\u3002\u4F60\u4E0B\u6B21\u53D1\u8A00\u65F6\u518D\u7EE7\u7EED\u3002")),
          code && h("p", { className: cls("muted") }, "\u6539\u52A8\u76F8\u5BF9\u4E8E\u8D77\u70B9\uFF0C\u5E26\u56DE\u540E\u4FDD\u6301\u672A\u63D0\u4EA4\uFF0C\u4E0D\u521B\u5EFA\u63D0\u4EA4\u6216\u6539\u5199\u5206\u652F\u5386\u53F2\u3002"),
          preview && h("code", { className: cls("dialog-path") }, preview.targetCwd),
          preview?.reply && h("details", { open: !code }, h("summary", null, "\u6240\u9009\u56DE\u590D"), h("pre", { className: cls("reply") }, preview.reply)),
          code && preview.application && h(
            "details",
            { open: true },
            h("summary", null, `${preview.application.files.length} \u4E2A\u6539\u52A8\u6587\u4EF6`),
            h("ul", { className: cls("selection-list") }, ...preview.application.files.map((path) => h("li", { key: path }, h("code", null, path)))),
            preview.application.patch && h("pre", { className: cls("reply") }, preview.application.patch),
            preview.application.truncated && h("p", { className: cls("muted") }, "\u4EC5\u5C55\u793A\u90E8\u5206\u5DEE\u5F02\u3002")
          ),
          preview?.reason && h("p", { role: "status" }, preview.reason),
          review.error && h("p", { role: "alert" }, review.error),
          working && h("p", { role: "status", className: cls("muted") }, "\u6B63\u5728\u6838\u5BF9\u4E3B\u7EBF\u2026")
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          h(
            "div",
            { className: cls("dialog-secondary") },
            dialogButton("\u53D6\u6D88", close, working && !review.loading),
            (review.error || preview && !preview.canApply) && dialogButton("\u91CD\u65B0\u68C0\u67E5", () => requestTaskAdoptionPreview(review.target), working)
          ),
          dialogButton("\u786E\u8BA4\u5E26\u56DE", () => confirmTaskAdoption(review), working || !preview?.canApply || !preview.fingerprint, true)
        )
      ));
    }
    function requestAdoption(route, resultId) {
      if (!currentRun) return;
      if (currentRun.nativeWorkbench && currentRun.entry === "task" && route.id !== mainlineId) {
        const result = resultId ?? route.result?.id ?? route.restoredResult?.id;
        if (result) requestTaskAdoptionPreview({ runId, routeId: route.id, resultId: result });
        return;
      }
      void mutate(async () => {
        await choose(route, resultId);
      });
    }
    function adoptPane(route, result = route.result ?? route.restoredResult) {
      if (busy.current) return;
      const selected2 = currentRun?.selection?.routeId === route.id;
      if (reviewPaneAdoption && currentRun && route.id !== mainlineId) {
        if (comparisonAdoptionEligibility(currentRun, route, result) === "eligible") openPaneAdoption(route, result?.id);
        return;
      }
      if (reviewPaneAdoption && currentRun && !selected2) openPaneAdoption(route);
      else if (route.releasedWorktree) resumeReleasedRoute(route, true);
      else if (selected2 && route.id === mainlineId) openMainline(true);
      else if (selected2) openRoute(route, true);
      else if (legacyTask) requestAdoption(route, result?.id);
      else void mutate(async () => {
        await choose(route, void 0, true);
      });
    }
    function openPaneAdoption(route, resultId) {
      if (!currentRun) return;
      adoptionAlternativesRead.current?.abort();
      const review = {
        key: ++paneAdoptionKey.current,
        runId,
        routeId: route.id,
        sessionId: route.sessionId,
        resultId,
        expectedDecisionId: implementationDecisionId ?? null,
        merge: false,
        alternatives: { selections: /* @__PURE__ */ new Set(), branchSelections: /* @__PURE__ */ new Set() }
      };
      if (!currentRun.routes.some((other) => other.id !== route.id && other.cwd && !other.purgedAt)) review.alternatives.items = [];
      setPaneAdoption(review);
      if (!review.alternatives.items) readAdoptionAlternatives(review);
    }
    function currentAdoptionCleanup() {
      return adoptionCleanupByRun.current.has(runId) ? adoptionCleanupByRun.current.get(runId) ?? void 0 : loadAdoptionCleanup(runId);
    }
    function rememberAdoptionCleanup(plan) {
      const pending = plan.operations.length ? plan : null;
      adoptionCleanupByRun.current.set(runId, pending);
      refreshAdoptionCleanup((version) => version + 1);
      try {
        browserStorage()?.setItem("qask:adoption-cleanup:" + runId, pending ? JSON.stringify(pending) : "");
      } catch {
      }
    }
    function readAdoptionAlternatives(review, previousPlan) {
      adoptionAlternativesRead.current?.abort();
      const controller = new AbortController();
      adoptionAlternativesRead.current = controller;
      setPaneAdoption((current) => current?.key === review.key ? { ...current, alternatives: { ...current.alternatives, error: void 0 } } : current);
      const recovery = review.recovery;
      const routeIds = recovery?.operations.map((item) => item.routeId);
      const payload = { runId, routeId: review.routeId, ...recovery && {
        decisionId: recovery.decisionId,
        routeIds,
        ...recovery.integrationId && { integrationId: recovery.integrationId }
      } };
      void call(
        "adoption.cleanup.preview",
        payload,
        withRequestDeadline(controller.signal, PREVIEW_REQUEST_TIMEOUT_MS)
      ).then(({ items }) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(items) || items.some((item) => item.routeId === review.routeId || routeIds && !routeIds.includes(item.routeId)) || routeIds && routeIds.some((id) => !items.some((item) => item.routeId === id))) {
          throw new Error("\u65E0\u6CD5\u6838\u5BF9\u5176\u4ED6\u7A97\u53E3\u7684\u6E05\u7406\u8303\u56F4\u3002");
        }
        const remaining = recovery && remainingAdoptionCleanup(recovery, items);
        const latest = currentAdoptionCleanup();
        if (recovery && latest?.decisionId === recovery.decisionId) {
          const updated = remainingAdoptionCleanup(latest, items);
          if (updated !== latest) rememberAdoptionCleanup(updated);
        }
        const reviewedOperations = (remaining ?? previousPlan)?.operations;
        const visibleItems = recovery ? items.map((item) => {
          const operation = recovery.operations.find((op) => op.routeId === item.routeId);
          if (operation?.directoryDone && !item.directoryRemoved && item.canRemove) {
            return { ...item, canRemove: false, canDeleteBranch: false, reason: "\u5DE5\u4F5C\u6811\u5DF2\u91CD\u65B0\u51FA\u73B0\uFF0C\u4FDD\u7559\u5F53\u524D\u76EE\u5F55\u548C\u5206\u652F\u3002" };
          }
          return { ...item, canDeleteBranch: item.canDeleteBranch && operation?.deleteBranch === true };
        }) : items;
        const selections = reviewedOperations && new Set(visibleItems.filter((item) => canSelectEndCleanup(item) && reviewedOperations.some((operation) => operation.routeId === item.routeId)).map(endCleanupItemKey));
        setPaneAdoption((current) => current?.key === review.key ? {
          ...current,
          recovery: remaining,
          alternatives: { ...current.alternatives, items: visibleItems, ...selections && { selections } }
        } : current);
      }).catch((failure) => {
        if (!controller.signal.aborted) setPaneAdoption((current) => current?.key === review.key ? { ...current, alternatives: { ...current.alternatives, error: errorText(failure) } } : current);
      }).finally(() => {
        if (adoptionAlternativesRead.current === controller) adoptionAlternativesRead.current = null;
      });
    }
    function openAdoptionCleanupRecovery(route, plan) {
      adoptionAlternativesRead.current?.abort();
      const receipt = plan.afterMerge && currentRun?.integrations?.find((item) => item.id === plan.integrationId || item.fingerprint === plan.mergeFingerprint);
      if (receipt && receipt.continueInTarget && !receipt.continuation?.completedAt && canRecoverMergeContinuation(receipt)) {
        setPaneAdoption(null);
        showMergeContinuation(receipt);
        return;
      }
      const hasToMerge = Boolean(plan.afterMerge && !receipt);
      const recovery = !hasToMerge ? { ...plan, ...receipt && { integrationId: receipt.id } } : void 0;
      const review = {
        key: ++paneAdoptionKey.current,
        runId,
        routeId: route.id,
        sessionId: route.sessionId,
        decisionId: plan.decisionId,
        resultId: hasToMerge ? currentRun?.selection?.resultId : void 0,
        awaitingMerge: hasToMerge,
        merge: hasToMerge,
        recovery,
        alternatives: { selections: /* @__PURE__ */ new Set(), branchSelections: /* @__PURE__ */ new Set() }
      };
      setIntegration(null);
      setPaneAdoption(review);
      if (hasToMerge) setAdoptionMerge(review, true);
      readAdoptionAlternatives(review, hasToMerge ? plan : void 0);
    }
    function setAdoptionMerge(review, merge) {
      const mergePreviewKey = ++paneAdoptionKey.current;
      setPaneAdoption({ ...review, merge, mergePreviewKey, preview: void 0, mergeError: void 0 });
      if (!merge) return;
      const currentResult = currentRun?.routes.find((route) => route.id === review.routeId)?.result;
      const continuationResultId = review.decisionId && review.resultId && currentResult?.id === review.resultId ? review.resultId : void 0;
      void call("git.integration.preview", {
        runId,
        routeIds: [review.routeId],
        ...standalone ? {
          continueInTarget: true,
          ...!review.decisionId && { beforeAdoption: true },
          ...continuationResultId && { continuationResultId }
        } : review.decisionId ? { adoptionDecisionId: review.decisionId } : {}
      }).then((preview) => {
        setPaneAdoption((current) => current?.mergePreviewKey === mergePreviewKey ? { ...current, preview } : current);
      }).catch((failure) => setPaneAdoption((current) => current?.mergePreviewKey === mergePreviewKey ? { ...current, mergeError: errorText(failure) } : current));
    }
    async function cleanAdoptedAlternatives(routeId, decisionId, alternatives, integrationId, recovery) {
      const items = approvedWindowCleanupItems(alternatives);
      const { results } = await call("adoption.cleanup.apply", {
        runId,
        routeId,
        decisionId,
        items,
        ...integrationId && { integrationId },
        ...recovery && { recheck: true }
      });
      if (!Array.isArray(results) || results.length !== items.length || !items.every((item) => results.some((outcome) => outcome.routeId === item.routeId && typeof outcome.directoryRemoved === "boolean"))) {
        throw new Error("\u5BBF\u4E3B\u672A\u8FD4\u56DE\u5B8C\u6574\u7684\u6E05\u7406\u7ED3\u679C\u3002");
      }
      const plan = currentAdoptionCleanup() ?? recovery;
      if (plan?.routeId === routeId && plan.decisionId === decisionId) rememberAdoptionCleanup(remainingAdoptionCleanup(plan, results));
      invalidateGitStatus();
      setGroupRevision((previous) => previous + 1);
      const run2 = await call("get", { runId }).catch(() => void 0);
      if (run2?.id === runId) setRun(run2);
      return { ...alternatives, results, error: void 0 };
    }
    function confirmPaneAdoption(review, route) {
      if (busy.current || review.runId !== runId || route.sessionId !== review.sessionId || review.merge && (!review.preview?.canApply || review.preview.target.branch !== currentRun?.mergeTarget?.branch)) return;
      if (paneAdoptionChanged(review, route)) {
        setPaneAdoption({ ...review, error: "\u7ED3\u679C\u6216\u91C7\u7EB3\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5173\u95ED\u5F39\u7A97\u540E\u6838\u5BF9\u6700\u65B0\u56DE\u590D\u3002" });
        return;
      }
      adoptionAlternativesRead.current?.abort();
      let decisionId = review.decisionId;
      let adoptedRun = currentRun ?? void 0;
      void mutate(async () => {
        if (review.recovery && decisionId) {
          if (!hasWindowCleanupSelection(review.alternatives)) return;
          const alternatives2 = await cleanAdoptedAlternatives(route.id, decisionId, review.alternatives, review.recovery.integrationId, review.recovery);
          const recovery = remainingAdoptionCleanup(review.recovery, alternatives2.results ?? []);
          setPaneAdoption({ ...review, error: void 0, recovery, alternatives: alternatives2 });
          return;
        }
        if (!decisionId) {
          let candidate = route;
          if (route.releasedWorktree) {
            const run2 = await call("worktree.resume", { runId, routeId: route.id });
            const resumed = run2.routes.find((item) => item.id === route.id);
            if (!resumed || resumed.releasedWorktree) throw new Error("\u5DE5\u4F5C\u6811\u5C1A\u672A\u91CD\u5EFA\uFF0C\u8BF7\u91CD\u8BD5\u3002");
            setRun(run2);
            invalidateGitStatus();
            setGroupRevision((previous) => previous + 1);
            candidate = resumed;
          }
          adoptedRun = (await choose(candidate, review.resultId, true, review.expectedDecisionId))?.run;
          const selected2 = adoptedRun?.selection;
          if (!selected2) {
            setPaneAdoption(null);
            return;
          }
          decisionId = selected2.decisionId ?? selected2.selectedAt;
        }
        const requested = approvedWindowCleanupItems(review.alternatives).map((item) => ({ routeId: item.routeId, deleteBranch: Boolean(item.branchFingerprint) }));
        const plan = { routeId: route.id, decisionId, operations: requested, ...review.merge && { afterMerge: true } };
        if (review.merge) {
          if (requested.length || review.awaitingMerge) rememberAdoptionCleanup(plan);
          const approved = adoptedRun?.routes.find((item) => item.id === route.id)?.result;
          const continuationResultId = standalone && review.resultId && approved?.id === review.resultId ? review.resultId : void 0;
          const request2 = { runId, routeIds: [route.id], ...standalone ? {
            continueInTarget: true,
            ...continuationResultId && { continuationResultId }
          } : { adoptionDecisionId: decisionId } };
          const preview = await call("git.integration.preview", request2);
          const approvedEvidence = review.preview?.gitFingerprint;
          const currentEvidence = preview.gitFingerprint;
          if (!preview.canApply || !approvedEvidence || approvedEvidence !== currentEvidence || !preview.fingerprint) {
            setPaneAdoption({
              ...review,
              decisionId,
              awaitingMerge: true,
              preview,
              error: "Git \u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u5F53\u524D\u9884\u89C8\u540E\u518D\u786E\u8BA4\u3002"
            });
            return;
          }
          const integrationReview = {
            ids: [route.id],
            only: route.id,
            preview,
            adoptionDecisionId: decisionId,
            ...standalone ? { continueInTarget: true, continuationResultId } : {},
            alternatives: review.alternatives
          };
          if (requested.length) rememberAdoptionCleanup({ ...plan, mergeFingerprint: preview.fingerprint });
          const applied = await applyIntegrationReview(integrationReview, adoptedRun);
          if (applied) setPaneAdoption(null);
          return;
        }
        if (requested.length || review.awaitingMerge) rememberAdoptionCleanup(plan);
        if (!requested.length) {
          setPaneAdoption(null);
          return;
        }
        const adoptedReview = { ...review, decisionId, error: void 0 };
        setPaneAdoption(adoptedReview);
        const alternatives = await cleanAdoptedAlternatives(route.id, decisionId, review.alternatives);
        setPaneAdoption({ ...adoptedReview, alternatives });
      }, (failure) => {
        setPaneAdoption({
          ...review,
          decisionId,
          awaitingMerge: Boolean(decisionId && review.merge && !review.recovery),
          error: errorText(failure)
        });
      });
    }
    function paneAdoptionChanged(review, route) {
      if (review.decisionId) return review.decisionId !== implementationDecisionId || Boolean(review.awaitingMerge && review.resultId) && (route.result ?? route.restoredResult)?.id !== review.resultId;
      return review.expectedDecisionId !== (implementationDecisionId ?? null) || route.id !== mainlineId && (route.result ?? route.restoredResult)?.id !== review.resultId;
    }
    function paneAdoptionDialog() {
      const review = paneAdoption;
      const route = currentRun?.routes.find((item) => item.id === review?.routeId);
      if (!review || review.runId !== runId || !route) return null;
      const target = currentRun?.mergeTarget;
      const mergeAllowed = Boolean(target?.branch && !currentRun?.chatOnly && !route.releasedWorktree && route.id !== mainlineId && (route.repoRoot ?? route.cwd) !== target.cwd);
      const mergeLabel = target?.branch ? `\u5408\u5165 ${target.branch}` : "\u5408\u5165\u4E3B\u7EBF";
      const close = () => {
        if (busy.current) return;
        adoptionAlternativesRead.current?.abort();
        setPaneAdoption(null);
      };
      const { alternatives, preview } = review;
      const title = review.recovery ? "\u6838\u5BF9\u5269\u4F59\u6E05\u7406" : review.decisionId ? "\u5DF2\u91C7\u7EB3" : "\u91C7\u7EB3\u7A97\u53E3";
      const step = preview?.steps[0];
      const mergeReady = Boolean(preview?.canApply && preview.target.branch === target?.branch);
      const deciding = !review.decisionId || review.awaitingMerge;
      const choosingCleanup = deciding || Boolean(review.recovery && !alternatives.results);
      const pendingPlan = pendingAdoptionCleanup ?? review.recovery;
      const priorContinuation = !review.decisionId && implementationDecisionId && pendingMergeReceipts.find((receipt) => receipt.decisionId === implementationDecisionId);
      const relatedMainlineWindows = target?.cwd ? openRoutes.filter((other) => other.id !== route.id && (other.repoRoot ?? other.cwd) === target.cwd).map((other) => other.title) : [];
      const currentGit = gitFor(route.sessionId);
      const sourceBranch = step?.branch ?? currentGit?.branch ?? route.branch;
      const sourceCommit = step?.commit ?? currentGit?.commit;
      const targetCommit = preview?.target.head;
      const dirty = preview?.uncommitted;
      const blockedFiles = dirty ?? (step?.status === "conflict" ? step : void 0);
      const changesDirectory = dirty?.cwd ?? (step?.status === "conflict" ? route.cwd : void 0);
      const chooseCleanup = (keys, checked, operation) => setPaneAdoption((current) => {
        if (current?.key !== review.key || current.alternatives.results) return current;
        return { ...current, alternatives: chooseWindowCleanupItems(current.alternatives, keys, checked, operation) };
      });
      const recheckCleanup = pendingPlan?.operations.length ? () => openAdoptionCleanupRecovery(route, pendingPlan) : void 0;
      return h(SelectionDialog, { title, onClose: close }, h(
        "div",
        { className: cls("dialog-frame") },
        h("header", { className: cls("dialog-header") }, h("h2", null, title)),
        h(
          "div",
          { className: cls("dialog-body") },
          h("p", null, review.recovery ? "\u53EA\u5217\u51FA\u4E0A\u6B21\u9009\u62E9\u7684\u9879\u76EE\u3002\u5206\u652F\u5220\u9664\u9700\u8981\u91CD\u65B0\u52FE\u9009\u3002" : review.decisionId ? `\u5DF2\u91C7\u7EB3\u300C${route.title}\u300D\u3002` : `\u786E\u8BA4\u540E\u5C06\u91C7\u7EB3\u5E76\u653E\u5927\u300C${route.title}\u300D\u3002`),
          !review.decisionId && (priorContinuation || pendingAdoptionCleanup) && h(
            "section",
            { className: cls("merge-alternatives") },
            priorContinuation && h("p", null, "\u7EE7\u7EED\u8FD9\u6B21\u91C7\u7EB3\u4F1A\u7ED3\u675F\u4E0A\u6B21\u5C1A\u672A\u5B8C\u6210\u7684\u4E3B\u7EBF\u63A5\u7EED\u3002\u5DF2\u5408\u5165\u7684\u63D0\u4EA4\u4F1A\u4FDD\u7559\u3002"),
            pendingAdoptionCleanup && h("p", null, "\u4E0A\u6B21\u5F85\u6E05\u7406\u7684\u5206\u652F\u548C\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\uFF0C\u53EF\u4ECE\u9879\u76EE\u83DC\u5355\u53E6\u884C\u6838\u5BF9\u3002"),
            priorContinuation && dialogButton("\u67E5\u770B\u4E0A\u6B21\u63A5\u7EED", () => {
              close();
              showMergeContinuation(priorContinuation);
            }, working),
            pendingAdoptionCleanup && adopted && dialogButton("\u6838\u5BF9\u4E0A\u6B21\u6E05\u7406", () => openAdoptionCleanupRecovery(adopted, pendingAdoptionCleanup), working)
          ),
          deciding && h(
            "section",
            { className: cls("merge-alternatives"), "aria-label": "\u5408\u5165\u4E3B\u7EBF" },
            h("h3", null, "\u5408\u5165\u4E3B\u7EBF"),
            sourceBranch && h(
              "p",
              { className: cls("muted") },
              "\u5F53\u524D\u5DE5\u4F5C\u6811 ",
              h("code", null, sourceBranch),
              sourceCommit && h("code", { title: sourceCommit }, " " + sourceCommit.slice(0, 8))
            ),
            h("label", { className: cls("check") }, h("input", {
              type: "checkbox",
              className: mp("checkbox"),
              "aria-label": mergeLabel,
              checked: review.merge,
              disabled: working || !mergeAllowed,
              onChange: (event) => setAdoptionMerge(review, event.currentTarget.checked)
            }), mergeLabel),
            !mergeAllowed && h("p", { className: cls("muted") }, target?.cwd === (route.repoRoot ?? route.cwd) ? "\u6B64\u7A97\u53E3\u5DF2\u5728\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u3002" : "\u6B64\u7A97\u53E3\u5F53\u524D\u6CA1\u6709\u53EF\u5408\u5165\u7684\u4E3B\u7EBF\u76EE\u6807\u3002"),
            !review.merge && mergeAllowed && h("p", { className: cls("muted") }, "\u53EA\u91C7\u7EB3\u4F1A\u5728\u5F53\u524D\u5DE5\u4F5C\u6811\u7EE7\u7EED\u3002"),
            review.merge && targetCommit && h(
              "p",
              { className: cls("muted") },
              "\u76EE\u6807\u5DE5\u4F5C\u6811 ",
              h("code", null, target?.branch),
              h("code", { title: targetCommit }, " " + targetCommit.slice(0, 8))
            ),
            review.merge && standalone && relatedMainlineWindows.length > 0 && h(
              "p",
              { className: cls("muted") },
              `\u63A5\u7EED\u540E\u5C06\u4E0E${relatedMainlineWindows.map((title2) => `\u300C${title2}\u300D`).join("\u3001")}\u5171\u7528\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u3002`
            ),
            review.merge && (review.mergeError ? h("p", { role: "alert" }, review.mergeError) : !preview ? h("p", { role: "status" }, "\u6B63\u5728\u68C0\u67E5 Git \u6539\u52A8\u2026") : !mergeReady ? h("p", { role: "alert" }, dirty ? dirty.cwd === preview.target.cwd ? "\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\u3002" : "\u6240\u9009\u7A97\u53E3\u6709\u672A\u63D0\u4EA4\u6539\u52A8\u3002" : step?.status === "conflict" ? "\u5408\u5165\u4F1A\u53D1\u751F\u51B2\u7A81\uFF0C\u8BF7\u5904\u7406\u540E\u91CD\u65B0\u68C0\u67E5\u3002" : preview.reason || step?.reason || "\u6682\u65F6\u65E0\u6CD5\u5408\u5165\uFF0C\u8BF7\u5148\u5904\u7406 Git \u6539\u52A8\u3002") : h("p", { role: "status" }, step?.status === "included" ? `\u6B64\u7A97\u53E3\u7684\u63D0\u4EA4\u5DF2\u5728 ${target?.branch}\u3002\u786E\u8BA4\u540E\u5C06\u5728\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u7EE7\u7EED\u3002` : `\u5C06\u5408\u5165\u6B64\u7A97\u53E3\u7684\u5DF2\u63D0\u4EA4\u6539\u52A8\u3002${standalone ? "\u5408\u5165\u540E\u5C06\u5728\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u7EE7\u7EED\u3002" : ""}`)),
            review.merge && blockedFiles && h(
              "details",
              { open: true, className: cls("cleanup-detail") },
              h("summary", null, dirty ? "\u672A\u63D0\u4EA4\u6587\u4EF6" : "\u51B2\u7A81\u6587\u4EF6"),
              changesDirectory && h("code", { className: cls("dialog-path") }, changesDirectory),
              h("ul", { className: cls("selection-list") }, ...blockedFiles.files.map((path) => h("li", { key: path }, h("code", null, path)))),
              blockedFiles.truncated && h("p", { className: cls("muted") }, "\u4EC5\u663E\u793A\u90E8\u5206\u6587\u4EF6\u3002")
            ),
            review.merge && mergeReady && step?.status === "clean" && Boolean(step.commits?.length || step.files.length) && h(
              "details",
              { className: cls("cleanup-detail") },
              h("summary", null, "\u67E5\u770B\u5C06\u5408\u5165\u7684\u63D0\u4EA4\u548C\u6587\u4EF6"),
              h("ul", { className: cls("selection-list"), "aria-label": "\u5C06\u5408\u5165\u7684\u63D0\u4EA4" }, ...(step.commits ?? []).map((commit) => h("li", { key: commit.id }, h("code", { title: commit.id }, commit.id.slice(0, 8)), " ", commit.subject))),
              h("ul", { className: cls("selection-list"), "aria-label": "\u5C06\u5408\u5165\u7684\u6587\u4EF6" }, ...step.files.map((path) => h("li", { key: path }, h("code", null, path)))),
              step.truncated && h("p", { className: cls("muted") }, "\u4EC5\u663E\u793A\u90E8\u5206\u63D0\u4EA4\u548C\u6587\u4EF6\u3002")
            ),
            review.merge && (preview || review.mergeError) && h(
              "div",
              { className: mp("actions") },
              changesDirectory && openWorkspaceDirectory && dialogButton("\u6253\u5F00\u5DE5\u4F5C\u6811", () => {
                void mutate(async () => {
                  if (!await openWorkspaceDirectory(changesDirectory)) throw new Error("\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u5DE5\u4F5C\u6811\u3002");
                }, (failure) => setPaneAdoption((current) => current?.key === review.key ? { ...current, error: errorText(failure) } : current));
              }, working),
              dialogButton("\u91CD\u65B0\u68C0\u67E5", () => setAdoptionMerge({ ...review, error: void 0 }, true), working)
            )
          ),
          h(
            "section",
            { className: cls("merge-alternatives"), "aria-label": "\u5176\u4ED6\u7A97\u53E3" },
            h("h3", null, "\u5176\u4ED6\u7A97\u53E3"),
            deciding && h("p", { className: cls("muted") }, "\u53EA\u6E05\u7406\u52FE\u9009\u7684\u76EE\u5F55\u548C\u5206\u652F\u3002\u5BF9\u8BDD\u548C\u7ED3\u679C\u8BB0\u5F55\u4F1A\u4FDD\u7559\u3002"),
            !alternatives.items && !alternatives.error && h("p", { role: "status" }, "\u6B63\u5728\u6838\u5BF9\u5176\u4ED6\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u2026"),
            alternatives.error && h("p", { role: "alert" }, alternatives.error),
            alternatives.error && !review.decisionId && dialogButton("\u91CD\u65B0\u68C0\u67E5\u5176\u4ED6\u7A97\u53E3", () => readAdoptionAlternatives(review), working),
            !review.decisionId && alternatives.items?.length === 0 && h("p", { className: cls("muted") }, "\u5176\u4ED6\u7A97\u53E3\u6CA1\u6709\u5F85\u6E05\u7406\u7684\u5DE5\u4F5C\u6811\u3002"),
            choosingCleanup && cleanupSelectionList(
              alternatives,
              chooseCleanup,
              working,
              (keys, checked) => chooseCleanup(keys, checked, "branch")
            ),
            review.decisionId && alternatives.results && cleanupResultList(alternatives.items, alternatives.results)
          ),
          review.error && h("p", { role: "alert" }, review.error)
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          dialogButton(review.decisionId ? "\u5173\u95ED" : "\u53D6\u6D88", close, working),
          review.recovery && recheckCleanup && dialogButton("\u4FDD\u7559\u5269\u4F59\u9879", () => {
            rememberAdoptionCleanup({ ...pendingPlan, operations: [] });
            close();
          }, working),
          deciding ? dialogButton(
            review.decisionId ? review.merge ? "\u786E\u8BA4\u5408\u5165" : "\u5B8C\u6210\u91C7\u7EB3" : review.merge ? "\u786E\u8BA4\u91C7\u7EB3\u5E76\u5408\u5165" : "\u786E\u8BA4\u91C7\u7EB3",
            () => confirmPaneAdoption(review, route),
            working || route.sessionId !== review.sessionId || review.merge && !mergeReady,
            true
          ) : review.recovery && !alternatives.results && !alternatives.error && !review.error ? dialogButton("\u786E\u8BA4\u91CD\u8BD5\u6E05\u7406", () => confirmPaneAdoption(review, route), working || !hasWindowCleanupSelection(alternatives), true) : recheckCleanup && dialogButton("\u91CD\u65B0\u6838\u5BF9\u672A\u5B8C\u6210\u9879", recheckCleanup, working, true)
        )
      ));
    }
    async function choose(route, resultId, continueCurrent = false, expectedDecisionId) {
      if (!currentRun) return;
      try {
        const value = await call("select", {
          runId,
          routeId: route.id,
          resultId: continueCurrent && expectedDecisionId === void 0 ? void 0 : resultId,
          ...expectedDecisionId !== void 0 && { expectedDecisionId },
          ...continueCurrent ? { continueCurrent: true } : {}
        });
        if (value.run.id !== runId || value.sessionId !== route.sessionId || value.run.selection?.routeId !== route.id) {
          throw new Error("\u5BBF\u4E3B\u672A\u786E\u8BA4\u91C7\u7EB3\u6240\u9009\u7A97\u53E3\u3002");
        }
        const storedCleanup = currentAdoptionCleanup();
        if (storedCleanup && storedCleanup.decisionId !== (value.run.selection.decisionId ?? value.run.selection.selectedAt)) {
          rememberAdoptionCleanup({ ...storedCleanup, operations: [] });
        }
        setRun(value.run);
        setAdopting(null);
        setApplication(null);
        setResultStatus("");
        setSelected([route.id]);
        setHistoryRevision((previous) => previous + 1);
        if (route.id === mainlineId) openMainline(true);
        else openRoute(route, true);
        return value;
      } catch (failure) {
        if (failure instanceof ComparisonRequestError && failure.code === "comparison-stale-result") {
          setAdopting({ routeId: route.id, resultId });
          return;
        }
        throw failure;
      }
    }
    function resizeDialog() {
      const review = resizeReview;
      if (!review || !currentRun) return null;
      const needed = review.removal?.single ? 1 : review.windowIds.length - review.preset.count;
      const changed = !review.windowIds.every((id, index) => openRoutes[index]?.id === id) || openRoutes.length !== review.windowIds.length;
      const close = () => {
        if (!busy.current) setResizeReview(null);
      };
      const git = review.git;
      if (git) {
        const title2 = "\u9009\u62E9\u65B0\u7A97\u53E3\u7684 Git \u8D77\u70B9";
        const disabled = working || changed || !canManageWindows;
        const options = [
          { choice: "latest", title: "\u4ECE\u4E3B\u7EBF\u6700\u65B0\u63D0\u4EA4\u5F00\u59CB", commit: git.latestCommit },
          { choice: "original", title: "\u4ECE\u7EC4\u5408\u539F\u8D77\u70B9\u5F00\u59CB", commit: git.originalCommit }
        ];
        return h(SelectionDialog, { title: title2, onClose: close }, h(
          "div",
          { className: cls("dialog-frame") },
          h("header", { className: cls("dialog-header") }, h("h2", null, title2)),
          h(
            "div",
            { className: cls("dialog-body") },
            h("p", null, `\u65B0\u589E ${-needed} \u4E2A\u7A97\u53E3\uFF0C\u6BCF\u4E2A\u7A97\u53E3\u90FD\u6709\u72EC\u7ACB\u7684\u5DE5\u4F5C\u6811\u548C\u5206\u652F\u3002`),
            h(
              "ul",
              { className: cls("selection-list") + " " + cls("git-file-list"), role: "radiogroup", "aria-label": "Git \u8D77\u70B9" },
              ...options.map(({ choice, title: title3, commit }) => h("li", { key: choice, role: "presentation" }, h(
                "label",
                null,
                h("input", {
                  type: "radio",
                  name: `${runId}-resize-base`,
                  value: choice,
                  "aria-label": title3,
                  checked: (review.baseChoice ?? "latest") === choice,
                  disabled: disabled || review.stale,
                  onChange: (event) => {
                    if (event.currentTarget.checked) setResizeReview({ ...review, baseChoice: choice, error: void 0 });
                  }
                }),
                title3,
                h("code", { title: commit }, commit.slice(0, 10))
              )))
            ),
            git.branch && h("p", { className: cls("muted") }, "\u5F53\u524D\u4E3B\u7EBF\u5206\u652F ", h("code", null, git.branch)),
            git.dirty && h("p", { className: cls("muted") }, "\u4E3B\u7EBF\u7684\u672A\u63D0\u4EA4\u6539\u52A8\u4F1A\u7559\u5728\u539F\u76EE\u5F55\u3002\u8981\u5E26\u4E0A\u8FD9\u4E9B\u6539\u52A8\uFF0C\u53EF\u4EE5\u53D6\u6D88\u672C\u6B21\u64CD\u4F5C\uFF0C\u63D0\u4EA4\u540E\u518D\u5207\u6362\u5E03\u5C40\u3002"),
            (changed || review.error) && h("p", { role: "alert", className: mp("alert") }, changed ? "\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u5E03\u5C40\u3002" : review.error)
          ),
          h(
            "footer",
            { className: cls("dialog-footer") },
            h("div", { className: cls("dialog-secondary") }, dialogButton("\u53D6\u6D88", close, working)),
            review.stale ? dialogButton("\u91CD\u65B0\u6838\u5BF9\u8D77\u70B9", () => previewWorkbenchExpansion(review), disabled, true) : dialogButton("\u786E\u8BA4\u6269\u5BB9", () => resizeWorkbench(review), disabled, true)
          )
        ));
      }
      const removal = review.removal;
      if (!removal) return null;
      const single = removal.single;
      const title = single ? `\u79FB\u51FA\u300C${single.title}\u300D` : `\u5207\u6362\u5230${review.preset.label}\u5E03\u5C40`;
      const canRemoveEnough = single || openRoutes.filter((route) => !removalBlockedReason(route)).length >= needed;
      const selectedItems = removal.preview?.items.filter((item) => review.removeIds.includes(item.routeId)) ?? [];
      const selectedDeletes = removal.deleteIds.filter((id) => selectedItems.some((item) => item.routeId === id && item.canRemove && item.fingerprint && !item.dirty));
      const checkingWorktrees = !removal.preview && !removal.unavailable;
      const unavailableWorktree2 = removal.unavailable || single && removal.preview && !selectedItems.length;
      const confirm = single ? selectedDeletes.length ? "\u79FB\u51FA\u5E76\u6C38\u4E45\u5220\u9664\u5DE5\u4F5C\u6811" : "\u79FB\u51FA\u7A97\u53E3" : selectedDeletes.length ? `\u79FB\u51FA ${needed} \u4E2A\u5E76\u6C38\u4E45\u5220\u9664 ${selectedDeletes.length} \u68F5\u5DE5\u4F5C\u6811` : `\u79FB\u51FA ${needed} \u4E2A\u5E76\u5207\u6362`;
      return h(SelectionDialog, { title, onClose: close }, h(
        "div",
        { className: cls("dialog-frame") },
        h("header", { className: cls("dialog-header") }, h("h2", null, title)),
        h(
          "div",
          { className: cls("dialog-body") },
          h("p", null, single ? "\u7A97\u53E3\u4F1A\u9000\u51FA\u5E03\u5C40\u548C\u5E7F\u64AD\u3002\u4F1A\u8BDD\u548C\u5DE5\u4F5C\u6811\u9ED8\u8BA4\u4FDD\u7559\u3002" : `\u8BF7\u9009\u62E9 ${needed} \u4E2A\u7A97\u53E3\u79FB\u51FA\u7EC4\u5408\u3002\u4F1A\u8BDD\u548C\u5DE5\u4F5C\u6811\u9ED8\u8BA4\u4FDD\u7559\u3002`),
          !canRemoveEnough && h("p", { role: "status", className: cls("muted") }, "\u6709\u591A\u4E2A\u7A97\u53E3\u9700\u8981\u4FDD\u7559\uFF0C\u5F53\u524D\u65E0\u6CD5\u7F29\u5230\u6240\u9009\u5E03\u5C40\u3002"),
          openRoutes.some((route) => review.removeIds.includes(route.id) && busyRoutes.has(route.phase)) && h("p", { role: "status", className: cls("muted") }, "\u8FD0\u884C\u4E2D\u7684\u4F1A\u8BDD\u4F1A\u7EE7\u7EED\u5728\u540E\u53F0\uFF0C\u53EF\u4ECE\u9876\u90E8\u300C\u5DF2\u79FB\u51FA\u300D\u6216\u4FA7\u680F\u6253\u5F00\u3002"),
          !single && h(
            "ul",
            { className: cls("selection-list") + " " + cls("git-file-list"), "aria-label": "\u9009\u62E9\u8981\u79FB\u51FA\u7684\u7A97\u53E3" },
            ...displayedRoutes.map((route) => {
              const reason = removalBlockedReason(route);
              const item = removal.preview?.items.find((candidate) => candidate.routeId === route.id);
              const status = [activePaneId === route.id && "\u5F53\u524D\u7A97\u53E3", busyRoutes.has(route.phase) && "\u8FD0\u884C\u4E2D", item?.dirty && "\u6709\u672A\u63D0\u4EA4\u6539\u52A8", reason].filter(Boolean).join(" \xB7 ");
              const checked = review.removeIds.includes(route.id);
              return h("li", { key: route.id }, h(
                "label",
                null,
                h("input", {
                  type: "checkbox",
                  checked,
                  disabled: working || changed || Boolean(reason) || !checked && review.removeIds.length >= needed,
                  "aria-label": "\u79FB\u51FA " + route.title,
                  onChange: (event) => {
                    const include = event.currentTarget.checked;
                    setResizeReview((previous) => previous?.removal ? {
                      ...previous,
                      error: void 0,
                      removeIds: include ? [...previous.removeIds, route.id] : previous.removeIds.filter((id) => id !== route.id),
                      removal: { ...previous.removal, deleteIds: previous.removal.deleteIds.filter((id) => id !== route.id) }
                    } : previous);
                  }
                }),
                route.title,
                status && h("span", { className: cls("muted") }, status)
              ));
            })
          ),
          review.removeIds.length > 0 && (checkingWorktrees || unavailableWorktree2) && h("p", { role: "status", className: cls("muted") }, unavailableWorktree2 ? "\u6682\u65F6\u65E0\u6CD5\u6838\u5BF9\u5DE5\u4F5C\u6811\u3002\u79FB\u51FA\u540E\u53EF\u4ECE\u300C\u5DF2\u79FB\u51FA\u300D\u7BA1\u7406\u3002" : "\u6B63\u5728\u6838\u5BF9\u5DE5\u4F5C\u6811\u2026"),
          selectedItems.length > 0 && h(
            "div",
            { role: "group", "aria-label": "\u79FB\u51FA\u65F6\u5904\u7406\u5DE5\u4F5C\u6811" },
            h("ul", { className: cls("selection-list") + " " + cls("git-file-list") }, ...selectedItems.map((item) => {
              const name = item.title ?? currentRun.routes.find((route) => route.id === item.routeId)?.title ?? item.routeId;
              const canDelete = item.canRemove && item.fingerprint && !item.dirty;
              return h(
                "li",
                { key: item.routeId },
                single && canDelete && h("p", null, "\u6CA1\u6709\u53D1\u73B0\u672A\u63D0\u4EA4\u7684\u6539\u52A8\u3002"),
                canDelete ? h("label", null, h("input", {
                  type: "checkbox",
                  checked: selectedDeletes.includes(item.routeId),
                  disabled: working || changed,
                  "aria-label": `\u6C38\u4E45\u5220\u9664 ${name} \u7684\u5DE5\u4F5C\u6811`,
                  onChange: (event) => {
                    const include = event.currentTarget.checked;
                    setResizeReview((previous) => previous?.removal ? { ...previous, error: void 0, removal: {
                      ...previous.removal,
                      deleteIds: include ? [...previous.removal.deleteIds, item.routeId] : previous.removal.deleteIds.filter((id) => id !== item.routeId)
                    } } : previous);
                  }
                }), single ? "\u540C\u65F6\u6C38\u4E45\u5220\u9664\u8FD9\u68F5\u5DE5\u4F5C\u6811" : `\u6C38\u4E45\u5220\u9664\u300C${name}\u300D\u7684\u5DE5\u4F5C\u6811`) : h("p", { className: cls("muted") }, single ? item.reason ?? "\u5DE5\u4F5C\u6811\u4FDD\u7559" : `${name} \xB7 ${item.reason ?? "\u5DE5\u4F5C\u6811\u4FDD\u7559"}`),
                single && (canDelete || item.dirty) && h("p", { className: cls("muted") }, "\u8BF7\u786E\u8BA4\u7F16\u8F91\u5668\u91CC\u7684\u4FEE\u6539\u5DF2\u4FDD\u5B58\uFF0C\u5E76\u63D0\u4EA4\u9700\u8981\u4FDD\u7559\u7684\u6539\u52A8\u3002")
              );
            })),
            selectedDeletes.length > 0 && h("p", { className: cls("muted") }, "\u6240\u9009\u76EE\u5F55\u5C06\u6C38\u4E45\u5220\u9664\u3002\u5BF9\u8BDD\u3001Git \u5206\u652F\u548C\u539F\u9879\u76EE\u76EE\u5F55\u4F1A\u4FDD\u7559\uFF0C\u7EE7\u7EED\u4F1A\u8BDD\u65F6\u4F1A\u4ECE\u539F\u5206\u652F\u91CD\u5EFA\u5DE5\u4F5C\u6811\u3002")
          ),
          (changed || review.error) && h("p", { role: "alert", className: mp("alert") }, changed ? single ? "\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u79FB\u51FA\u786E\u8BA4\u3002" : "\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u5E03\u5C40\u3002" : review.error)
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          h("div", { className: cls("dialog-secondary") }, dialogButton("\u53D6\u6D88", close, working)),
          dialogButton(confirm, () => resizeWorkbench(review), working || changed || !canRemoveEnough || review.removeIds.length !== needed || Boolean(single && checkingWorktrees), true)
        )
      ));
    }
    function gitSetupDialog() {
      const review = gitSetup;
      if (!review || review.launch.entry === "task" && (!currentRun?.gitSetupRequired || currentRun.phase === "cancelled" || currentRun.dismissedAt)) return null;
      const preparing = review.launch.entry === "prepare";
      const preview = review.preview;
      const paths = review.paths ?? [];
      const canCommitEmpty = preview && preview.files.length === 0 && preview.cwd === preview.root;
      const directory = preview?.requiredDirectory;
      const missingDirectoryFile = Boolean(directory && !paths.some((path) => path.startsWith(directory + "/")));
      const directoryHasNoCandidates = Boolean(directory && !preview?.files.some((file) => file.path.startsWith(directory + "/")));
      const ready = review.git?.status === "ready";
      const allowChatOnly = !requireWorkbenchWorktrees && !preparing && !ready;
      const gitState = preview?.status ?? review.git?.status;
      const missing = gitState === "missing";
      const title = ready ? preparing ? "\u51C6\u5907\u5DE5\u4F5C\u6811" : "\u5F00\u542F\u5E76\u884C\u4FEE\u6539" : missing ? "\u521D\u59CB\u5316 Git" : gitState === "unborn" ? "\u521B\u5EFA\u9996\u4E2A Git \u63D0\u4EA4" : "\u51C6\u5907 Git";
      const confirm = preparing ? preview ? missing ? "\u521D\u59CB\u5316 Git \u5E76\u51C6\u5907\u5DE5\u4F5C\u6811" : "\u521B\u5EFA\u9996\u4E2A\u63D0\u4EA4\u5E76\u51C6\u5907\u5DE5\u4F5C\u6811" : ready ? "\u51C6\u5907\u5DE5\u4F5C\u6811" : "\u9884\u89C8\u9996\u4E2A\u63D0\u4EA4" : preview ? missing ? "\u521D\u59CB\u5316 Git \u5E76\u6253\u5F00" : "\u521B\u5EFA\u9996\u4E2A\u63D0\u4EA4\u5E76\u6253\u5F00" : ready ? "\u6253\u5F00\u72EC\u7ACB\u5DE5\u4F5C\u6811" : "\u9884\u89C8\u9996\u4E2A\u63D0\u4EA4";
      const loading = Boolean(review.loading);
      const failed = Boolean(review.error) && !preview && !ready;
      const summary = ready ? "\u65B0\u589E\u7A97\u53E3\u5C06\u4ECE\u5F53\u524D\u63D0\u4EA4\u521B\u5EFA\u72EC\u7ACB\u5DE5\u4F5C\u6811\u3002" : directoryHasNoCandidates ? `\u300C${directory}\u300D\u4E2D\u6CA1\u6709\u53EF\u7EB3\u5165\u7684\u6587\u4EF6\u3002\u8BF7\u4ECE\u4ED3\u5E93\u6839\u76EE\u5F55\u6253\u5F00\uFF0C\u6216\u6DFB\u52A0\u6587\u4EF6\u540E\u91CD\u8BD5\u3002` : missingDirectoryFile ? `\u8BF7\u81F3\u5C11\u9009\u62E9\u4E00\u4E2A\u300C${directory}\u300D\u4E2D\u7684\u6587\u4EF6\u3002` : canCommitEmpty ? "\u5C06\u521B\u5EFA\u4E00\u4E2A\u7A7A\u7684\u672C\u5730\u63D0\u4EA4\uFF0C\u518D\u521B\u5EFA\u5DE5\u4F5C\u6811\u3002" : paths.length ? `\u5C06\u628A ${paths.length} \u4E2A\u6587\u4EF6\u7EB3\u5165\u9996\u4E2A\u672C\u5730\u63D0\u4EA4\uFF0C\u518D\u521B\u5EFA\u5DE5\u4F5C\u6811\u3002` : preview ? "\u8BF7\u9009\u62E9\u8981\u7EB3\u5165\u9996\u4E2A\u63D0\u4EA4\u7684\u6587\u4EF6\u3002" : "\u5DE5\u4F5C\u6811\u9700\u8981\u4E00\u4E2A Git \u63D0\u4EA4\u4F5C\u4E3A\u8D77\u70B9\u3002";
      const selectedPaths = review.filesExpanded ? new Set(paths) : void 0;
      const openRootIsNext = Boolean(directoryHasNoCandidates && review.launch.entry === "standalone" && onStandalone && preview);
      const openRoot = () => {
        if (preview) {
          closeGitSetup();
          onStandalone?.(preview.root);
        }
      };
      const close = () => {
        if (busy.current) return;
        closeGitSetup();
        if (requireWorkbenchWorktrees && review.launch.entry === "standalone" && !runId) onExit();
      };
      return h(SelectionDialog, { title, onClose: close }, h(
        "div",
        { className: cls("dialog-frame") },
        h("header", { className: cls("dialog-header") }, h("h2", null, title)),
        h(
          "div",
          { className: cls("dialog-body") },
          h("code", { className: cls("dialog-path"), title: preview?.root ?? review.git?.root ?? review.cwd }, preview?.root ?? review.git?.root ?? review.cwd),
          !loading && !failed && h("p", null, summary),
          preview && preview.files.length > 0 && h(
            "div",
            { className: cls("git-file-section") },
            h(
              "div",
              { className: cls("git-file-tools") },
              button(
                "\u67E5\u770B\u6216\u8C03\u6574\u6587\u4EF6",
                () => setGitSetup({ ...review, filesExpanded: !review.filesExpanded }),
                { className: mp("button") + " " + cls("git-file-tool"), "aria-expanded": Boolean(selectedPaths), disabled: working || loading }
              )
            ),
            selectedPaths && h(
              "div",
              { className: cls("git-file-tools") },
              h("span", { className: cls("muted") }, `\u5DF2\u9009 ${paths.length} / ${preview.files.length} \u4E2A\u6587\u4EF6`),
              button(
                "\u5168\u9009",
                () => setGitSetup({ ...review, paths: preview.files.map((file) => file.path) }),
                { className: mp("button") + " " + cls("git-file-tool"), disabled: working || loading }
              ),
              button(
                "\u6E05\u7A7A",
                () => setGitSetup({ ...review, paths: [] }),
                { className: mp("button") + " " + cls("git-file-tool"), disabled: working || loading }
              )
            ),
            selectedPaths && h(
              "ul",
              { className: cls("selection-list") + " " + cls("git-file-list"), "aria-label": "\u9996\u4E2A\u63D0\u4EA4\u7684\u6587\u4EF6" },
              ...preview.files.map((file) => h("li", { key: file.path }, h(
                "label",
                null,
                h("input", {
                  type: "checkbox",
                  checked: selectedPaths.has(file.path),
                  disabled: working || loading,
                  onChange: (event) => {
                    setGitSetup({ ...review, paths: event.currentTarget.checked ? [...paths, file.path] : paths.filter((path) => path !== file.path) });
                  }
                }),
                h("code", null, file.path),
                file.staged && h("span", { className: cls("muted") }, "\u5DF2\u6682\u5B58")
              )))
            )
          ),
          review.error && h("p", { role: "alert", className: mp("alert") }, review.error),
          working && h("p", { role: "status", className: cls("muted") }, "\u6B63\u5728\u51C6\u5907\u5DE5\u4F5C\u6811\u2026")
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          h(
            "div",
            { className: cls("dialog-secondary") },
            preview && !requireWorkbenchWorktrees ? dialogButton("\u8FD4\u56DE", () => setGitSetup({
              ...review,
              preview: void 0,
              paths: void 0,
              filesExpanded: void 0,
              error: void 0
            }), working || loading) : dialogButton("\u53D6\u6D88", close, working),
            allowChatOnly && !failed && dialogButton("\u4EC5\u6253\u5F00\u5BF9\u8BDD", () => resolveGitSetup(review, true), working),
            failed && allowChatOnly && dialogButton("\u91CD\u8BD5\u8BFB\u53D6", () => readInitialCommit(review), working),
            (review.error && (preview || ready) || directoryHasNoCandidates || preview?.files.length === 0 && !canCommitEmpty) && dialogButton("\u91CD\u65B0\u68C0\u67E5 Git", () => readInitialCommit(review), working || loading)
          ),
          failed && allowChatOnly ? dialogButton("\u4EC5\u6253\u5F00\u5BF9\u8BDD", () => resolveGitSetup(review, true), working, true) : openRootIsNext ? dialogButton("\u4ECE\u4ED3\u5E93\u6839\u76EE\u5F55\u6253\u5F00", openRoot, working || loading, true) : dialogButton(
            loading ? "\u6B63\u5728\u8BFB\u53D6\u2026" : failed ? "\u91CD\u8BD5\u8BFB\u53D6" : confirm,
            () => preview || ready ? resolveGitSetup(review) : readInitialCommit(review),
            working || loading || missingDirectoryFile || Boolean(preview && !paths.length && !canCommitEmpty),
            true
          )
        )
      ));
    }
    function openMergeSession(sessionId, testCommand, receipt) {
      const route = openRoutes.find((candidate) => candidate.sessionId === sessionId && candidate.cwd);
      const isMainline = !standalone && sourceSessionId === sessionId && mainline?.phase !== "unavailable";
      if (!route && !isMainline) return onOpenSession ? onOpenSession(sessionId) !== false : false;
      if (testCommand && appendNativeDraft) {
        const mergeContext = receipt && ("sources" in receipt ? `\u5DF2\u5C06 ${receipt.sources.length} \u4E2A\u7A97\u53E3\u7684\u63D0\u4EA4\u5408\u5165 ${receipt.target.branch ?? "\u76EE\u6807\u5206\u652F"}\uFF08${receipt.target.head.slice(0, 12)}\uFF09\u3002
` : `\u5DF2\u5C06\u300C${currentRun?.routes.find((route2) => route2.id === receipt.routeId)?.title ?? "\u91C7\u7EB3\u7A97\u53E3"}\u300D\u7684\u6539\u52A8\uFF08\u63D0\u4EA4 ${receipt.source.head.slice(0, 12)}\uFF09\u5408\u5165 ${receipt.target.branch ?? "\u76EE\u6807\u5206\u652F"}\u3002
`);
        applicationDraft.current = { runId, sessionId, verification: true, destination: isMainline ? mainlineLabel() : route?.title, text: `${mergeContext ?? ""}\u8BF7\u5728\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55\u7528\u4E00\u6B21\u72EC\u7ACB\u7684\u524D\u53F0\u7EC8\u7AEF\u8C03\u7528\u8FD0\u884C\u4E0B\u9762\u7684\u9A8C\u6536\u547D\u4EE4\uFF0C\u4F7F\u7528\u5DE5\u5177\u7684\u5DE5\u4F5C\u76EE\u5F55\u53C2\u6570\uFF0C\u4E0D\u62FC\u63A5 echo\u3001cd \u6216\u5176\u4ED6\u547D\u4EE4\u3002\u62A5\u544A\u5B9E\u9645\u9000\u51FA\u7801\u548C\u6D4B\u8BD5\u7ED3\u679C\uFF0C\u4FDD\u6301\u6587\u4EF6\u4E0D\u53D8\u3002
${testCommand}` };
      }
      if (route) openRoute(route, true);
      else openMainline(true);
      return true;
    }
    function completedAdoptedIntegration(run2, receipt) {
      const saved = run2?.integrations?.find((record) => record.id === receipt.id);
      const routeId = receipt.continuationSource?.routeId;
      const sessionId = saved?.continuation?.sessionId ?? saved?.targetSessionId;
      const route = run2?.routes.find((candidate) => candidate.id === routeId);
      if (!run2 || run2.id !== runId || !receipt.continueInTarget || !saved?.continuation?.completedAt || saved.decisionId !== receipt.decisionId || !routeId || !sessionId || route?.sessionId !== sessionId || route.cleanedAt || route.detachedAt || route.branch !== receipt.target.branch || route.cwd !== receipt.target.cwd || run2.selection?.routeId !== routeId || run2.selection.sessionId !== sessionId || (run2.selection.decisionId ?? run2.selection.selectedAt) !== receipt.decisionId) return;
      return { run: run2, routeId, sessionId };
    }
    async function continueToMergeTarget(receipt, confirmedHead) {
      const integrated = "sources" in receipt;
      const confirmation = confirmedHead ? { confirmedHead } : {};
      let value;
      try {
        value = integrated ? await call("git.integration.continue", { runId, integrationId: receipt.id, ...confirmation }) : await call("git.merge.continue", { runId, mergeId: receipt.id, ...confirmation });
      } catch (failure) {
        if (!integrated || !receipt.continueInTarget) throw failure;
        const run2 = await call("get", { runId }).catch(() => void 0);
        const completed = completedAdoptedIntegration(run2, receipt);
        if (!completed) throw failure;
        value = completed;
      }
      const routeId = receipt.continuationSource?.routeId ?? (!integrated ? receipt.routeId : void 0);
      const route = value.run.routes.find((candidate) => candidate.id === value.routeId);
      if (value.run.id !== runId || value.routeId !== routeId || !route || !value.sessionId || route.sessionId !== value.sessionId || route.cwd !== receipt.target.cwd || route.branch !== receipt.target.branch || route.cleanedAt || route.detachedAt || value.run.selection?.sessionId !== value.sessionId || value.run.selection.routeId !== routeId) {
        throw new Error("\u5BBF\u4E3B\u672A\u786E\u8BA4\u6240\u9009\u5BF9\u8BDD\u5DF2\u63A5\u7EED\u5230\u76EE\u6807\u76EE\u5F55\u3002");
      }
      setRun(value.run);
      setSelected([route.id]);
      openRoute(route, true);
      const targetBranch = receipt.target.branch ?? "\u76EE\u6807\u5206\u652F";
      setResultStatus(integrated && receipt.sources.every((source) => source.included) ? `\u5DF2\u56DE\u5230 ${targetBranch}\u3002\u53EF\u5728 ${route.cwd} \u7EE7\u7EED\u5BF9\u8BDD\u3002` : `\u5DF2\u5408\u5165 ${targetBranch}\u3002\u53EF\u5728 ${route.cwd} \u7EE7\u7EED\u5BF9\u8BDD\u3002`);
      setHistoryRevision((previous) => previous + 1);
      return value;
    }
    function checkContinuationHead(review) {
      const receipt = review.result?.receipt ?? review.legacyReceipt;
      if (!receipt) return;
      const update = (continuationHead, continuationError) => {
        setIntegration({ ...review, continuationHead, continuationError });
      };
      readIntegrationTask(async (signal, isCurrent) => {
        const current = await call(
          "git.continuation.preview",
          { runId, receiptId: receipt.id },
          withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS)
        );
        if (!isCurrent()) return;
        if (current.cwd !== receipt.target.cwd || current.branch !== receipt.target.branch || !current.head) {
          throw new Error("\u65E0\u6CD5\u6838\u5BF9\u56DE\u6267\u4E2D\u7684\u76EE\u6807\u5206\u652F\u3002");
        }
        if (current.head === receipt.target.head) update(void 0, "\u5F53\u524D\u63D0\u4EA4\u4E0E\u5408\u5165\u56DE\u6267\u4E00\u81F4\uFF0C\u53EF\u91CD\u8BD5\u63A5\u7EED\u3002");
        else update(current.head);
      }, (failure) => update(void 0, errorText(failure)));
    }
    function continuationHeadNotice(head) {
      return head && h(
        "div",
        { className: cls("merge-evidence"), role: "status" },
        h("p", null, "\u76EE\u6807\u5206\u652F\u5305\u542B\u539F\u5408\u5165\u63D0\u4EA4\u3002\u786E\u8BA4\u540E\u5C06\u5728\u4EE5\u4E0B\u63D0\u4EA4\u63A5\u7EED\uFF0C\u539F\u5408\u5165\u56DE\u6267\u548C\u590D\u6D4B\u8BB0\u5F55\u4FDD\u7559\u3002"),
        h("code", { className: cls("dialog-path"), "aria-label": "\u5F53\u524D\u76EE\u6807\u63D0\u4EA4", title: head }, head)
      );
    }
    function canRecoverMergeContinuation(receipt) {
      return canRecoverMergeContinuationForRun(receipt, currentRun ?? void 0);
    }
    function canRecoverMergeContinuationForRun(receipt, run2) {
      const source = receipt.continuationSource;
      const intent2 = "sources" in receipt ? source?.routeId : receipt.status === "applied" && receipt.continueInTarget && receipt.routeId;
      if ("sources" in receipt && !receipt.continuation?.completedAt && completedAdoptedIntegration(run2, receipt)) return true;
      if ("sources" in receipt && source && !receipt.decisionId) {
        const route = run2?.routes.find((candidate) => candidate.id === source.routeId);
        return Boolean(standalone && route && !receipt.continuation?.completedAt && !route.cleanedAt && !route.releasedWorktree && !route.detachedAt && !route.pendingWorkspace && route.sessionId === source.sessionId && route.cwd === source.cwd && route.attempt === source.attempt);
      }
      const selection = run2?.selection;
      const adopted2 = run2?.routes.find((route) => route.id === selection?.routeId);
      return Boolean(intent2 && !receipt.continuation?.completedAt && intent2 === adopted2?.id && !adopted2.cleanedAt && !adopted2.releasedWorktree && !adopted2.detachedAt && !adopted2.pendingWorkspace && (!source || source.sessionId === (selection?.sessionId ?? adopted2.sessionId) && source.cwd === adopted2.cwd) && receipt.decisionId === (selection?.decisionId ?? selection?.selectedAt));
    }
    function showMergeContinuation(receipt) {
      integrationTrigger.current = G.document?.activeElement;
      const integrated = "sources" in receipt;
      const ids = integrated ? receipt.sources.map((source) => source.routeId) : [receipt.routeId];
      const result = {
        applied: true,
        target: receipt.target,
        warning: receipt.warning,
        receipt: integrated ? receipt : void 0,
        steps: ids.map((ref) => ({ ref, status: "merged" }))
      };
      setIntegration({
        ids,
        result,
        legacyReceipt: integrated ? void 0 : receipt,
        continuationResultId: receipt.continuationSource?.resultId,
        continueInTarget: integrated ? receipt.continueInTarget : void 0,
        deleteMergedWorktrees: continuationCleanup.current.has(receipt.id)
      });
    }
    function mergeRecordStatus(record) {
      if ("status" in record && record.status !== "applied") return "\u5408\u5165\u72B6\u6001\u5F85\u6838\u5BF9";
      if (record.targetChanged) return "\u76EE\u6807\u4EE3\u7801\u5DF2\u53D8\u5316\uFF0C\u9700\u91CD\u65B0\u590D\u6D4B";
      if (record.verification?.status === "passed") return "\u76EE\u6807\u5206\u652F\u590D\u6D4B\u901A\u8FC7";
      if (record.verification?.status === "failed") return "\u76EE\u6807\u5206\u652F\u590D\u6D4B\u5931\u8D25";
      return record.verification?.note || "\u76EE\u6807\u5206\u652F\u5F85\u590D\u6D4B";
    }
    function canDraftMergeRetest(record) {
      const id = record.targetSessionId;
      return Boolean(!record.targetChanged && record.verification?.version && record.verification.status !== "passed" && record.verification.command && appendNativeDraft && id && (openRoutes.some((route) => route.sessionId === id && route.cwd) || !standalone && sourceSessionId === id && mainline?.phase !== "unavailable"));
    }
    function mergeReceipt(record, actions = true) {
      if (!record) return null;
      const integrated = "sources" in record;
      const applied = integrated || record.status === "applied";
      const targetSessionId = record.targetSessionId;
      const canDraft = canDraftMergeRetest(record);
      const alreadyIncluded = integrated && record.sources.length > 0 && record.sources.every((source) => source.included);
      return h(
        "div",
        { className: cls("merge-receipt"), role: "status" },
        h(
          "span",
          null,
          alreadyIncluded ? "\u63D0\u4EA4\u5DF2\u5728 " : integrated ? `${record.sources.length} \u4E2A\u7A97\u53E3\u5DF2\u5408\u5165 ` : applied ? "\u5DF2\u5408\u5165 " : "\u5408\u5165 ",
          h("strong", null, record.target.branch ?? "\u76EE\u6807\u5206\u652F")
        ),
        h("code", { title: record.target.head }, record.target.head.slice(0, 8)),
        h("span", { "data-status": record.targetChanged ? "pending" : record.verification?.status ?? "pending" }, mergeRecordStatus(record)),
        integrated && h("span", { className: cls("muted"), title: record.target.cwd }, record.sources.map((source) => source.label).join("\u3001")),
        integrated && record.warning && h("span", { className: cls("muted") }, "\u5408\u5165\u65F6\u63D0\u793A\uFF1A" + record.warning),
        actions && canRecoverMergeContinuation(record) && button("\u67E5\u770B\u5BF9\u8BDD\u63A5\u7EED", () => showMergeContinuation(record), { disabled: working }),
        actions && targetSessionId && button(canDraft ? "\u586B\u5165\u590D\u6D4B\u8BF7\u6C42" : "\u6253\u5F00\u76EE\u6807\u4F1A\u8BDD", () => {
          if (!openMergeSession(targetSessionId, canDraft ? record.verification?.command : void 0, record)) {
            setResultStatus("\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u76EE\u6807\u4F1A\u8BDD\uFF0C\u8BF7\u4ECE\u76EE\u6807\u76EE\u5F55\u7EE7\u7EED\u3002");
          }
        }, { disabled: working }),
        actions && integrated && !targetSessionId && h("code", { title: record.target.cwd, "aria-label": "\u76EE\u6807\u5206\u652F\u76EE\u5F55" }, record.target.cwd),
        actions && integrated && !targetSessionId && openWorkspaceDirectory && button("\u6253\u5F00\u76EE\u6807\u76EE\u5F55\u590D\u6D4B", () => {
          void mutate(async () => {
            if (!await openWorkspaceDirectory(record.target.cwd)) throw new Error("\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u76EE\u6807\u76EE\u5F55\u3002\u53EF\u590D\u5236\u76EE\u5F55\u8DEF\u5F84\u7EE7\u7EED\u3002");
          });
        }, { disabled: working }),
        actions && !applied && button("\u6838\u5BF9\u5408\u5165\u72B6\u6001", () => {
          void mutate(async () => setRun(await call("get", { runId })));
        }, { disabled: working })
      );
    }
    function canSendConflict(route) {
      const writable = route.permissionMode ? route.permissionMode !== "read-only" : currentRun?.entry === "task" ? (route.taskMode ?? currentRun.mode) === "trial" : Boolean(currentRun?.nativeWorkbench && !currentRun.chatOnly);
      return Boolean(route.model && writable);
    }
    function handOffConflict(route, step) {
      const preview = integration?.preview;
      if (!integration || !preview || !route.cwd || !route.branch || busy.current) return;
      const prefix = preview.steps.slice(0, preview.steps.indexOf(step) + 1);
      const files = [];
      let fileChars = 0;
      for (const path of step.files) {
        const quoted = JSON.stringify(path);
        fileChars += quoted.length + 1;
        if (fileChars > 16e3) break;
        files.push(quoted);
      }
      const prompt = [
        "\u8BF7\u89E3\u51B3\u8FD9\u6B21 Git \u5408\u5E76\u51B2\u7A81\uFF0C\u4FDD\u7559\u5404\u4EFB\u52A1\u7684\u9884\u671F\u884C\u4E3A\u3002\u5148\u6838\u5BF9\u5F53\u524D\u5DE5\u4F5C\u6811\u548C\u5206\u652F\uFF1B\u5982\u679C\u5DE5\u4F5C\u76EE\u5F55\u6709\u672A\u63D0\u4EA4\u4FEE\u6539\u3001\u6B63\u5728\u5408\u5E76\u3001\u6216\u4E0B\u9762\u7684\u5206\u652F\u5DF2\u79FB\u52A8\uFF0C\u8BF7\u5148\u505C\u4E0B\u8BF4\u660E\u60C5\u51B5\u3002",
        "\u4EC5\u5728\u6B64\u5DE5\u4F5C\u6811\u5904\u7406\uFF1A" + JSON.stringify(route.cwd) + "\uFF0C\u5206\u652F " + JSON.stringify(route.branch) + "\u3002",
        "\u76EE\u6807\u5206\u652F " + JSON.stringify(preview.target.branch) + "\uFF0C\u9884\u68C0\u63D0\u4EA4 " + preview.target.head + "\u3002",
        "\u672C\u6B21\u51B2\u7A81\u6D89\u53CA\u7684\u7A97\u53E3\u5206\u652F\u4E0E\u63D0\u4EA4\uFF1A",
        ...prefix.map((item) => JSON.stringify(item.branch) + " " + item.commit),
        "Git \u9884\u68C0\u62A5\u544A\u7684\u51B2\u7A81\u6587\u4EF6" + (step.truncated || files.length < step.files.length ? "\uFF08\u90E8\u5206\u6587\u4EF6\uFF0C\u5B8C\u6574\u6E05\u5355\u4EE5 Git \u4E3A\u51C6\uFF09" : "") + "\uFF1A",
        ...files,
        "\u5728\u5F53\u524D\u7A97\u53E3\u5206\u652F\u7528 Git \u5408\u5165\u4E0A\u8FF0\u76EE\u6807\u63D0\u4EA4\u548C\u5176\u4ED6\u6240\u5217\u7A97\u53E3\u63D0\u4EA4\uFF0C\u9010\u4E00\u89E3\u51B3\u51B2\u7A81\u3002\u6838\u5BF9\u5DEE\u5F02\u3001\u8FD0\u884C\u76F8\u5173\u6D4B\u8BD5\uFF0C\u5E76\u5728\u5F53\u524D\u5206\u652F\u4FDD\u5B58\u89E3\u51B3\u7ED3\u679C\uFF0C\u62A5\u544A\u63D0\u4EA4\u53F7\u53CA\u6D4B\u8BD5\u60C5\u51B5\u3002\u4E0D\u8981\u4FEE\u6539\u76EE\u6807\u5206\u652F\u3001\u5176\u4ED6\u5DE5\u4F5C\u6811\u6216\u63A8\u9001\u8FDC\u7AEF\u3002"
      ].join("\n");
      const ids = [route.id, ...integration.ids.filter((id) => id !== route.id)];
      const handoff = {
        runId,
        sessionId: route.sessionId,
        ids,
        only: integration.only,
        merge: integration.merge,
        continuationResultId: integration.continuationResultId,
        continueInTarget: integration.continueInTarget
      };
      try {
        browserStorage()?.setItem("dsh-multipane:merge-conflict:" + runId, JSON.stringify(handoff));
      } catch {
      }
      if (integration.resolver === "pick-model" || !canSendConflict(route)) {
        setConflictHandoff({ ...handoff, prompt });
        applicationDraft.current = { runId, sessionId: route.sessionId, conflict: true, destination: route.title, text: prompt };
        setIntegration(null);
        setResultStatus("");
        openRoute(route, true);
        return;
      }
      const requestId = integration.resolver === route.id && integration.requestId ? integration.requestId : clientRequestId();
      const review = { ...integration, requestId, resolver: route.id };
      setIntegration(review);
      void mutate(async () => {
        const updated = await call("followup", {
          runId,
          clientRequestId: requestId,
          routeIds: [route.id],
          mode: "queue",
          text: prompt,
          attachments: []
        });
        const dispatch = updated.routes.find((item) => item.id === route.id)?.dispatches.find((item) => item.broadcastId === requestId);
        if (!dispatch) throw new Error("\u672A\u6536\u5230\u5904\u7406\u7A97\u53E3\u7684\u6295\u9012\u8BB0\u5F55\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u672C\u6B21\u8BF7\u6C42\u3002");
        setRun(updated);
        setConflictHandoff(handoff);
        setIntegration(null);
        if (resendableBroadcast.has(dispatch.phase)) {
          setBroadcastId(requestId);
          setTab("results");
          setResultStatus("\u51B2\u7A81\u4EFB\u52A1\u6295\u9012\u5F85\u6838\u5BF9\uFF0C\u8BF7\u67E5\u770B\u672C\u6B21\u53D1\u9001\u8BB0\u5F55\u3002");
        } else {
          openRoute(route, true);
          setResultStatus(nativePaneMenu ? "\u51B2\u7A81\u4EFB\u52A1\u5DF2\u4EA4\u7ED9\u6B64\u7A97\u53E3\u3002\u5904\u7406\u5B8C\u6210\u540E\uFF0C\u53F3\u952E\u7A97\u53E3\u9876\u90E8\u9009\u62E9\u300C\u91CD\u65B0\u9884\u68C0\u5408\u5E76\u300D\u3002" : "\u51B2\u7A81\u4EFB\u52A1\u5DF2\u4EA4\u7ED9\u6B64\u7A97\u53E3\u3002\u5904\u7406\u5B8C\u6210\u540E\uFF0C\u4ECE\u7A97\u53E3\u64CD\u4F5C\u4E2D\u9009\u62E9\u300C\u91CD\u65B0\u9884\u68C0\u5408\u5E76\u300D\u3002");
        }
      }, (failure) => setIntegration({ ...review, error: errorText(failure) }));
    }
    async function copyPushHint(review, hint) {
      const updateCopyStatus = (pushCopyStatus) => {
        setIntegration((previous) => previous && previous.result === review.result ? { ...previous, pushCopyStatus } : previous);
      };
      updateCopyStatus("copying");
      try {
        await G.navigator.clipboard.writeText(hint);
        updateCopyStatus("copied");
      } catch {
        updateCopyStatus("failed");
      }
    }
    function integrationDialog() {
      const review = integration;
      if (!review) return null;
      const preview = review.preview;
      const close = () => {
        if (busy.current && !integrationRead.current) return;
        cancelIntegrationRead();
        setIntegration(null);
        integrationTrigger.current?.focus?.({ preventScroll: true });
      };
      const closeDisabled = working && !integrationReading;
      const merged = review.result?.applied;
      const mainlineOnly = directWorktreeCleanupOnly && Boolean(review.only);
      const alternatives = review.alternatives;
      const cleanAlternatives = hasWindowCleanupSelection(alternatives);
      const cleaningAlternatives = Boolean(merged && working && cleanAlternatives && !alternatives?.results && !alternatives?.error && (!review.continueInTarget || review.continuationCompleted));
      const continueRequested = Boolean(review.continueInTarget || review.continuationResultId);
      const alreadyIncluded = review.continueInTarget && (preview?.canApply && preview.steps[0]?.status === "included" || review.result?.receipt?.sources.every((source2) => source2.included));
      const confirmation = alreadyIncluded ? cleanAlternatives ? "\u56DE\u5230\u4E3B\u7EBF\u5E76\u6E05\u7406" : "\u56DE\u5230\u4E3B\u7EBF\u7EE7\u7EED" : cleanAlternatives || mainlineOnly && review.deleteMergedWorktrees ? continueRequested ? "\u5408\u5165\u3001\u63A5\u7EED\u548C\u6E05\u7406" : "\u5408\u5165\u5E76\u6E05\u7406" : continueRequested ? "\u786E\u8BA4\u5408\u5165\u5E76\u7EE7\u7EED" : "\u786E\u8BA4\u5408\u5165";
      const chooseAlternatives = (keys, checked, operation) => {
        setIntegration((previous) => {
          if (!previous || !alternatives || previous.alternatives !== alternatives || previous.result?.applied) return previous;
          return { ...previous, alternatives: chooseWindowCleanupItems(alternatives, keys, checked, operation) };
        });
      };
      const available = review.merge && review.merge.targetCwd !== currentRun?.mergeTarget?.cwd ? singleMergeRoutes.filter((route) => (route.repoRoot ?? route.cwd) !== review.merge.targetCwd) : mergeableRoutes;
      const candidates = (currentRun?.routes ?? []).filter((route) => review.ids.includes(route.id) || !review.opening && !merged && !review.only && available.includes(route));
      const conflictStep = preview?.steps.find((step2) => step2.status === "conflict");
      const resolvers = conflictStep && preview ? candidates.filter((route) => {
        const source2 = preview.steps.find((item) => item.ref === route.id);
        return source2 && ["conflict", "clean", "included"].includes(source2.status) && route.branch === source2.branch && !route.detachedAt && !route.cleanedAt && (mergeableRoutes.includes(route) || review.merge && !busyRoutes.has(route.phase) || Boolean(review.requestId && route.id === review.resolver));
      }) : [];
      const resolver = resolvers.find((route) => route.id === review.resolver) ?? resolvers.find((route) => route.id === conflictStep?.ref) ?? resolvers[0];
      const receipt = review.result?.receipt ?? review.legacyReceipt;
      const continueTarget = merged && !review.continuationCompleted && receipt && canRecoverMergeContinuation(receipt);
      const continuationIsNext = Boolean(continueTarget && (continueRequested || review.continuationHead || review.continuationError));
      const mainlineTarget = mainlineOnly ? currentRun?.mergeTarget : void 0;
      const destination = review.result?.target ?? preview?.target ?? (mainlineTarget && { ...mainlineTarget, head: "" });
      const targets = preview?.targets ?? [];
      const selectedTarget = targets.find((item) => item.cwd === destination?.cwd && item.branch === destination?.branch);
      const pushHint = merged ? preview?.pushHint : void 0;
      const dirty = !merged ? preview?.uncommitted : void 0;
      const dirtySession = dirty?.sessionId;
      const dirtyTarget = dirty && dirty.cwd === destination?.cwd;
      const changesSession = dirtySession ?? (merged && (receipt?.targetChanged || receipt?.warning) ? receipt.targetSessionId : void 0);
      const targetSession = receipt?.targetSessionId;
      const canReview = changesSession && canReviewWorkspaceChanges?.();
      const continuationResult = !merged ? integrationContinuationResult(review) : void 0;
      const offerContinuation = !merged && !review.continueInTarget && Boolean(continuationResult || review.continuationResultId);
      const offerCleanup = supportsWorkbenchCleanup && !merged && !alreadyIncluded;
      const title = merged ? alreadyIncluded ? "\u5DF2\u786E\u8BA4\u4E3B\u7EBF" : "\u5DF2\u5408\u5165\u76EE\u6807\u5206\u652F" : mainlineOnly ? "\u5408\u5165\u4E3B\u7EBF" : directWorktreeCleanupOnly ? "\u5408\u5165\u63D0\u4EA4" : review.only || review.ids.length <= 1 ? mergeThisWindow() : mergeWindows();
      const options = [
        offerContinuation && h(
          "label",
          { key: "continue", className: cls("check") },
          h("input", {
            type: "checkbox",
            className: mp("checkbox"),
            checked: Boolean(review.continuationResultId),
            disabled: working || !continuationResult && !review.continuationResultId,
            "aria-label": continueInMergeTargetLabel,
            onChange: (event) => readIntegration({
              ...review,
              continuationResultId: event.currentTarget.checked ? continuationResult : void 0
            })
          }),
          continueInMergeTargetLabel
        ),
        offerCleanup && h(
          "label",
          { key: "cleanup", className: cls("check"), title: deleteMergedWorktreesHint },
          h("input", {
            type: "checkbox",
            className: mp("checkbox"),
            checked: Boolean(review.deleteMergedWorktrees),
            disabled: working || !preview?.canApply,
            "aria-label": deleteMergedWorktreesLabel,
            "aria-description": deleteMergedWorktreesHint,
            onChange: (event) => setIntegration({ ...review, deleteMergedWorktrees: event.currentTarget.checked })
          }),
          deleteMergedWorktreesLabel
        )
      ];
      const showHeadCheck = continueTarget && (receipt.targetChanged || review.continuationError || receipt.warning);
      const source = candidates[0];
      const step = preview?.steps.find((item) => item.ref === source?.id);
      const files = dirty?.files ?? step?.files ?? [];
      const changesLabel = dirty ? "\u672A\u63D0\u4EA4\u6587\u4EF6" : conflictStep ? "\u51B2\u7A81\u6587\u4EF6" : "\u6539\u52A8\u6587\u4EF6";
      const targetRef = destination?.branch || mainlineTarget?.branch || destination?.head?.slice(0, 8);
      const mainlineBlocker = dirty ? dirtyTarget ? "\u76EE\u6807\u5206\u652F\u6709\u672A\u63D0\u4EA4\u6539\u52A8\uFF0C\u8BF7\u5148\u5904\u7406\u3002" : `\u8BF7\u5148\u63D0\u4EA4${source ? `\u300C${source.title}\u300D` : "\u6765\u6E90\u7A97\u53E3"}\u7684\u6539\u52A8\u3002` : preview?.reason || step?.reason || (preview && !preview.canApply ? "\u6682\u65F6\u65E0\u6CD5\u5408\u5165\u3002" : void 0);
      const retryPreview = !merged && (!preview?.canApply || review.error || review.result || !mainlineOnly && alternatives?.error);
      const canConfirm = Boolean(preview?.canApply && !review.error && !review.result && review.ids.length);
      const reviewIsNext = mainlineOnly && !merged && Boolean(dirty);
      const reviewAction = canReview ? dialogButton(merged || dirtyTarget ? "\u5BA1\u9605\u76EE\u6807\u5206\u652F\u6539\u52A8" : mainlineOnly ? "\u5BA1\u9605\u7A97\u53E3\u6539\u52A8" : "\u5BA1\u9605\u6240\u9009\u7A97\u53E3\u6539\u52A8", () => {
        if (reviewWorkspaceChanges?.(changesSession)) close();
        else setIntegration({ ...review, error: "\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u672C\u5730\u53D8\u66F4\uFF0C\u8BF7\u4ECE\u76F8\u5173\u76EE\u5F55\u5BA1\u9605\u3002" });
      }, working, reviewIsNext) : dirtySession ? dialogButton(dirtyTarget ? "\u6253\u5F00\u76EE\u6807\u4F1A\u8BDD" : "\u8FD4\u56DE\u6240\u9009\u7A97\u53E3", () => {
        if (openMergeSession(dirtySession)) close();
        else setIntegration({ ...review, error: "\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u4F1A\u8BDD\u3002" });
      }, working, reviewIsNext) : dirty && openWorkspaceDirectory && dialogButton("\u6253\u5F00\u5DE5\u4F5C\u6811", () => {
        void mutate(async () => {
          if (!await openWorkspaceDirectory(dirty.cwd)) throw new Error("\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u5DE5\u4F5C\u6811\u3002");
        }, (failure) => setIntegration({ ...review, error: errorText(failure) }));
      }, working, reviewIsNext);
      const retryIsNext = mainlineOnly && !canConfirm && !reviewAction && !resolver;
      const retryAction = retryPreview && (!mainlineOnly || preview || review.error) && dialogButton(mainlineOnly ? "\u91CD\u65B0\u68C0\u67E5" : "\u91CD\u65B0\u9884\u68C0", () => {
        if (mainlineOnly) integrationHeading.current?.focus?.({ preventScroll: true });
        readIntegration(review);
      }, working || !review.opening && !review.ids.length, retryIsNext);
      const offersMergeOptions = mainlineOnly && !merged && (offerContinuation || offerCleanup || !review.continueInTarget && alternatives) && (preview?.canApply || offerContinuation && review.continuationResultId || review.deleteMergedWorktrees || cleanAlternatives);
      const selectedOptions = Number(offerContinuation && Boolean(review.continuationResultId)) + Number(Boolean(review.deleteMergedWorktrees)) + (review.continueInTarget ? 0 : alternatives?.selections.size ?? 0);
      const alternativesPanel = alternatives && (!merged || cleanAlternatives) && h(
        "section",
        { className: cls("merge-alternatives"), "aria-label": "\u5176\u4ED6\u7A97\u53E3" },
        h("h3", null, "\u5176\u4ED6\u7A97\u53E3"),
        !merged && h("p", { className: cls("muted") }, review.continueInTarget ? "\u5176\u4ED6\u7A97\u53E3\u7684\u5206\u652F\u548C\u5DE5\u4F5C\u6811\u9ED8\u8BA4\u4FDD\u7559\u3002\u56DE\u5230\u4E3B\u7EBF\u540E\u53EA\u6E05\u7406\u52FE\u9009\u9879\uFF0C\u5E76\u4FDD\u7559\u5BF9\u8BDD\u548C\u7ED3\u679C\u8BB0\u5F55\u3002" : "\u5408\u5165\u6210\u529F\u540E\u6E05\u7406\u52FE\u9009\u9879\uFF0C\u4FDD\u7559\u5BF9\u8BDD\u548C\u7ED3\u679C\u8BB0\u5F55\u3002"),
        alternatives.error && h("p", { role: "alert", className: mp("alert") }, alternatives.error),
        merged && review.adoptionDecisionId && pendingAdoptionCleanup && adopted && (alternatives.error || alternatives.results) && dialogButton("\u91CD\u65B0\u6838\u5BF9\u672A\u5B8C\u6210\u9879", () => openAdoptionCleanupRecovery(adopted, pendingAdoptionCleanup), working),
        merged && !review.adoptionDecisionId && cleanAlternatives && alternatives.error && review.result?.receipt && h(
          "div",
          { className: mp("actions") },
          dialogButton("\u91CD\u8BD5\u6E05\u7406\u5176\u4ED6\u7A97\u53E3", () => {
            void mutate(async () => {
              const next = { ...review, alternatives: { ...alternatives, error: void 0 } };
              setIntegration(next);
              setIntegration(await cleanupIntegrationAlternatives(next));
              const updated = await call("get", { runId }).catch(() => void 0);
              if (updated) setRun(updated);
            });
          }, working)
        ),
        mainlineOnly && !merged && preview?.canApply && alternatives.error && dialogButton("\u91CD\u65B0\u68C0\u67E5\u5176\u4ED6\u7A97\u53E3", () => readIntegration(review), working),
        !merged && !alternatives.items && !alternatives.error && h("p", { role: "status" }, "\u6B63\u5728\u6838\u5BF9\u5176\u4ED6\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u2026"),
        !merged && alternatives.items?.length === 0 && h("p", { role: "status" }, "\u5176\u4ED6\u7A97\u53E3\u6CA1\u6709\u5F85\u6E05\u7406\u7684\u5DE5\u4F5C\u6811\u3002"),
        !merged && cleanupSelectionList(
          alternatives,
          chooseAlternatives,
          working || !preview?.canApply,
          alternatives.branchSelections && ((keys, checked) => chooseAlternatives(keys, checked, "branch"))
        ),
        cleaningAlternatives && h("p", { role: "status" }, "\u6B63\u5728\u6E05\u7406\u5176\u4ED6\u7A97\u53E3\u2026"),
        alternatives.results && cleanupResultList(alternatives.items, alternatives.results)
      );
      function gitSummary(label, value, icon, content, status) {
        const row = h(
          content ? "summary" : "div",
          { className: cls("merge-summary-row") },
          toolIcon(icon),
          h("span", null, label),
          h("span", { className: cls("merge-summary-value"), "data-status": status }, value)
        );
        return content ? h("details", null, row, h("div", { className: cls("merge-summary-content") }, content)) : row;
      }
      return h(SelectionDialog, { title, onClose: close, wide: !mainlineOnly }, h(
        "div",
        {
          className: cls("dialog-frame") + (mainlineOnly ? " " + cls("mainline-merge-dialog") : "")
        },
        h("header", { className: cls("dialog-header") }, h("h2", { ref: integrationHeading, tabIndex: -1 }, title)),
        h(
          "div",
          { className: cls("dialog-body") },
          !merged && !mainlineOnly && h(
            "p",
            { className: cls("muted") },
            review.continuationResultId ? "\u5408\u5165\u5DF2\u63D0\u4EA4\u6539\u52A8\uFF0C\u7136\u540E\u5728\u76EE\u6807\u76EE\u5F55\u63A5\u7EED\u6B64\u7A97\u53E3\u7684\u5BF9\u8BDD\u3002" : (review.only ? "" : "\u53EF\u4EE5\u53D6\u6D88\u52FE\u9009\u6682\u4E0D\u5408\u5165\u7684\u7A97\u53E3\u3002") + (offerContinuation ? "\u53EF\u4EE5\u9009\u62E9\u5408\u5165\u540E\u5728\u76EE\u6807\u76EE\u5F55\u7EE7\u7EED\u5BF9\u8BDD\u3002" : mergeOnlyHint)
          ),
          !merged && review.continueInTarget && h("p", { className: cls("muted") }, alreadyIncluded ? `\u6B64\u7A97\u53E3\u7684\u63D0\u4EA4\u5DF2\u5728 ${targetRef ?? "\u4E3B\u7EBF\u5206\u652F"}\u3002\u786E\u8BA4\u540E\u56DE\u5230\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u7EE7\u7EED\u5BF9\u8BDD\u3002` : `\u786E\u8BA4\u540E\u5C06\u6B64\u7A97\u53E3\u7684\u5DF2\u63D0\u4EA4\u6539\u52A8\u5408\u5165 ${targetRef ?? "\u4E3B\u7EBF\u5206\u652F"}\uFF0C\u5E76\u5728\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u7EE7\u7EED\u5BF9\u8BDD\u3002`),
          mainlineOnly && h(
            "section",
            { className: cls("merge-summary"), "aria-label": "Git \u5408\u5165\u9884\u89C8" },
            gitSummary(
              "\u5206\u652F",
              h(
                "span",
                { className: cls("merge-summary-refs") },
                source && h("span", { title: step?.branch ?? source.branch }, source.title),
                source && h("span", { role: "img", "aria-label": "\u5408\u5165\u5230" }, "\u2192"),
                h("code", { title: targetRef }, targetRef ?? "\u5F85\u786E\u8BA4")
              ),
              "M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM6 8v8m12-8c0 6-12 1-12 8",
              destination && h(
                "dl",
                { className: cls("merge-summary-paths") },
                source && h("dt", null, source.title),
                source && h(
                  "dd",
                  null,
                  (step?.branch ?? source.branch) && h("code", null, step?.branch ?? source.branch),
                  source.cwd && h("code", { className: cls("dialog-path") }, source.cwd)
                ),
                h("dt", null, "\u76EE\u6807\u5206\u652F"),
                h("dd", null, h("code", { className: cls("dialog-path"), "aria-label": "\u76EE\u6807\u5206\u652F\u76EE\u5F55" }, destination.cwd))
              )
            ),
            !merged && gitSummary(
              "\u63D0\u4EA4",
              step?.commits?.length ? `${step.commits.length} \u4E2A${step.truncated ? "\uFF08\u90E8\u5206\uFF09" : ""}` : dirty && !dirtyTarget ? "\u5F85\u63D0\u4EA4" : step?.status === "included" ? "\u5DF2\u5728\u76EE\u6807\u5206\u652F" : "\u2014",
              "M3 12h5m8 0h5m-5 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
              step?.commits?.length ? h(
                "ul",
                { className: cls("selection-list"), "aria-label": "\u5C06\u5408\u5165\u7684\u63D0\u4EA4" },
                ...step.commits.map((commit) => h(
                  "li",
                  { key: commit.id, className: cls("merge-commit") },
                  h("code", { title: commit.id }, commit.id.slice(0, 8)),
                  h("span", null, commit.subject)
                ))
              ) : void 0
            ),
            !merged && gitSummary(
              "\u6539\u52A8",
              dirty || conflictStep || step?.status === "clean" ? `${files.length} \u4E2A${changesLabel}${dirty?.truncated ?? step?.truncated ? "\uFF08\u90E8\u5206\uFF09" : ""}` : "\u2014",
              "M6 3h8l4 4v14H6zM14 3v5h4m-6 3v6m-3-3h6",
              files.length > 0 && h(
                "ul",
                { className: cls("selection-list"), "aria-label": changesLabel },
                ...files.map((path) => h("li", { key: path }, h("code", null, path)))
              ),
              dirty || conflictStep ? "blocked" : void 0
            )
          ),
          destination && !mainlineOnly && h(
            "p",
            { className: cls("merge-evidence") },
            "\u5408\u5165\u5230 ",
            !merged && targets.length > 0 && (targets.length > 1 || !selectedTarget) ? select("\u5408\u5165\u5230\u5206\u652F", selectedTarget?.branch ?? "", (branch) => {
              const target = targets.find((item) => item.branch === branch);
              if (target) readIntegration({ ...review, merge: { targetBranch: target.branch, targetCwd: target.cwd } });
            }, [...!selectedTarget ? [option("", "\u9009\u62E9\u76EE\u6807\u5206\u652F")] : [], ...targets.map((target) => option(target.branch, target.branch))], working) : h("code", null, destination.branch || mainlineTarget?.branch || destination.head?.slice(0, 8))
          ),
          destination && !mainlineOnly && h("code", { className: cls("dialog-path"), "aria-label": "\u76EE\u6807\u5206\u652F\u76EE\u5F55" }, destination.cwd),
          !mainlineOnly && h(
            "ul",
            { className: cls("selection-list"), "aria-label": merged ? "\u5DF2\u5408\u5165\u7684\u7A97\u53E3" : "\u9009\u62E9\u8981\u5408\u5165\u7684\u7A97\u53E3" },
            ...candidates.map((route) => {
              const checked = review.ids.includes(route.id);
              const step2 = preview?.steps.find((item) => item.ref === route.id);
              return h(
                "li",
                { key: route.id },
                h(
                  "label",
                  null,
                  !review.only && !merged && h("input", {
                    type: "checkbox",
                    checked,
                    disabled: working || Boolean(review.opening),
                    "aria-label": "\u5408\u5165 " + route.title,
                    onChange: () => toggleIntegrationRoute(route.id)
                  }),
                  h("span", null, route.title),
                  merged && h("span", { className: cls("integration-status") }, step2?.status === "included" || review.result?.receipt?.sources.some((source2) => source2.routeId === route.id && source2.included) ? "\u5DF2\u5728\u76EE\u6807\u5206\u652F" : "\u5DF2\u5408\u5165"),
                  !merged && step2 && h("span", {
                    className: checked ? cls("integration-status") : cls("muted"),
                    "data-status": step2.status
                  }, step2.status === "clean" ? step2.reason ?? "\u53EF\u5408\u5165" : step2.status === "included" ? "\u5DF2\u5305\u542B\u5728\u6240\u9009\u5206\u652F\u4E2D" : step2.status === "conflict" ? "\u6709\u51B2\u7A81" : step2.status === "unavailable" ? step2.reason ?? "\u65E0\u6CD5\u5408\u5165" : "\u672A\u53C2\u4E0E")
                ),
                !merged && step2?.commits?.length ? h(
                  "details",
                  { className: cls("git-merge-preview") },
                  h("summary", null, `${step2.commits.length} \u4E2A\u63D0\u4EA4${step2.truncated ? "\uFF08\u90E8\u5206\uFF09" : ""}`),
                  h(
                    "ul",
                    { className: cls("selection-list"), "aria-label": "\u5C06\u5408\u5165\u7684\u63D0\u4EA4" },
                    ...step2.commits.map((commit) => h(
                      "li",
                      { key: commit.id, className: cls("merge-commit") },
                      h("code", null, commit.id.slice(0, 8)),
                      h("span", null, commit.subject)
                    ))
                  )
                ) : null,
                !merged && step2?.status === "clean" && step2.files.length > 0 && h(
                  "details",
                  { className: cls("git-merge-preview") },
                  h("summary", null, `${step2.files.length} \u4E2A\u6539\u52A8\u6587\u4EF6${step2.truncated ? "\uFF08\u90E8\u5206\uFF09" : ""}`),
                  h(
                    "ul",
                    { className: cls("selection-list"), "aria-label": "\u6539\u52A8\u6587\u4EF6" },
                    ...step2.files.map((path) => h("li", { key: path }, h("code", null, path)))
                  )
                )
              );
            })
          ),
          !review.ids.length && !working && !review.error && h("p", { role: "status", className: cls("muted") }, "\u8BF7\u9009\u62E9\u8981\u5408\u5165\u7684\u7A97\u53E3\u3002"),
          dirty && !mainlineOnly && h(
            "details",
            { open: true, className: cls("git-merge-preview") },
            h("summary", null, `\u672A\u63D0\u4EA4\u6587\u4EF6${dirty.truncated ? "\uFF08\u90E8\u5206\uFF09" : ""}`),
            h("code", { className: cls("dialog-path") }, dirty.cwd),
            h(
              "ul",
              { className: cls("selection-list"), "aria-label": "\u672A\u63D0\u4EA4\u6587\u4EF6" },
              ...dirty.files.map((path) => h("li", { key: path }, h("code", null, path)))
            )
          ),
          conflictStep && h(
            "div",
            { className: cls("merge-blocker"), role: "alert" },
            !mainlineOnly && h("p", null, "\u300C" + conflictStep.label + "\u300D\u5408\u5165\u76EE\u6807\u5206\u652F\u65F6\u6709\u51B2\u7A81\u3002"),
            !mainlineOnly && conflictStep.files.length > 0 && h(
              "ul",
              { className: cls("selection-list"), "aria-label": "\u51B2\u7A81\u6587\u4EF6" },
              ...conflictStep.files.map((path) => h("li", { key: path }, h("code", null, path)))
            ),
            resolver ? h(
              "div",
              { className: mp("actions") },
              h("label", null, "\u5904\u7406\u7A97\u53E3\u4E0E\u6A21\u578B ", select(
                "\u5904\u7406\u7A97\u53E3\u4E0E\u6A21\u578B",
                review.resolver === "pick-model" ? "pick-model" : resolver.id,
                (id) => setIntegration({ ...review, resolver: id, requestId: void 0, error: void 0 }),
                [
                  ...resolvers.map((route) => option(route.id, route.title + " \xB7 " + (route.model ? modelLabel(route.model) : "\u5728\u7A97\u53E3\u9009\u62E9\u6A21\u578B"))),
                  option("pick-model", "\u9009\u62E9\u5176\u4ED6\u6A21\u578B\u2026")
                ],
                working
              )),
              dialogButton(canSendConflict(resolver) && review.resolver !== "pick-model" ? "\u4EA4\u7ED9\u6A21\u578B\u5904\u7406" : "\u5728\u7A97\u53E3\u51C6\u5907\u5904\u7406", () => handOffConflict(resolver, conflictStep), working, true)
            ) : h("p", { className: cls("muted") }, "\u8BF7\u5728\u53C2\u4E0E\u5408\u5E76\u7684\u72EC\u7ACB\u5DE5\u4F5C\u6811\u4E2D\u5904\u7406\u51B2\u7A81\uFF0C\u63D0\u4EA4\u540E\u91CD\u65B0\u9884\u68C0\u3002")
          ),
          !preview && !review.error && working && h("p", { role: "status", className: cls("muted") }, "\u6B63\u5728\u9884\u6F14\u5408\u5E76\u2026"),
          mainlineOnly && !merged && !conflictStep && mainlineBlocker && h("p", { role: "status", className: cls("merge-blocker") }, mainlineBlocker),
          !mainlineOnly && preview && !preview.canApply && !conflictStep && preview.reason && h("p", { role: "status", className: cls("merge-blocker") }, preview.reason),
          review.error && h("p", { role: "alert", className: mp("alert") }, review.error),
          review.continuationError && h("p", { role: "alert", className: mp("alert") }, review.continuationError),
          continuationHeadNotice(review.continuationHead),
          review.result && !review.result.applied && review.result.error && h("p", { role: "alert", className: mp("alert") }, review.result.error),
          review.result?.warning && h("p", { role: "status", className: cls("muted") }, review.result.warning),
          merged && working && !cleaningAlternatives && (continueRequested && !review.continuationCompleted ? h("p", { role: "status" }, "\u6B63\u5728\u63A5\u7EED\u5BF9\u8BDD\u2026") : review.deleteMergedWorktrees && !review.cleanup && h("p", { role: "status" }, "\u6B63\u5728\u68C0\u67E5\u5E76\u6E05\u7406\u5DF2\u5408\u5165\u7684\u5DE5\u4F5C\u6811\u2026")),
          review.cleanup && h("p", { role: "status" }, review.cleanup.removed.length ? `\u5DF2\u5220\u9664 ${review.cleanup.removed.length} \u68F5\u5DE5\u4F5C\u6811\u3002Git \u5206\u652F\u3001\u804A\u5929\u8BB0\u5F55\u548C\u539F\u9879\u76EE\u76EE\u5F55\u5DF2\u4FDD\u7559\u3002` : "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u4FDD\u7559\u3002"),
          review.cleanup && review.cleanup.kept.length > 0 && h(
            "ul",
            { className: cls("selection-list"), "aria-label": "\u4FDD\u7559\u7684\u5DE5\u4F5C\u6811" },
            ...review.cleanup.kept.map(({ routeId, reason }) => h(
              "li",
              { key: routeId },
              `${currentRun?.routes.find((route) => route.id === routeId)?.title ?? routeId} \xB7 ${reason}`
            ))
          ),
          merged && review.error && review.deleteMergedWorktrees && !review.cleanup && review.result?.receipt && (!continueRequested || review.continuationCompleted) && h(
            "div",
            { className: mp("actions") },
            dialogButton("\u91CD\u8BD5\u6E05\u7406\u5DE5\u4F5C\u6811", () => {
              void mutate(() => cleanupMergedWorktrees({ ...review, error: void 0 }));
            }, working)
          ),
          merged && pushHint && h(
            "div",
            null,
            h(
              "div",
              { className: mp("actions") },
              h("code", { className: cls("dialog-path"), title: "\u63A8\u9001\u5230\u8FDC\u7AEF\u8BF7\u5728\u76EE\u6807\u76EE\u5F55\u6267\u884C" }, pushHint),
              dialogButton("\u590D\u5236\u63A8\u9001\u547D\u4EE4", () => {
                void copyPushHint(review, pushHint);
              }, working || review.pushCopyStatus === "copying")
            ),
            h("p", { role: "status", className: cls("muted") }, review.pushCopyStatus === "copied" ? "\u5DF2\u590D\u5236\u63A8\u9001\u547D\u4EE4\u3002" : review.pushCopyStatus === "failed" ? "\u65E0\u6CD5\u590D\u5236\u63A8\u9001\u547D\u4EE4\uFF0C\u8BF7\u624B\u52A8\u9009\u62E9\u5E76\u590D\u5236\u3002" : null)
          ),
          merged && h(
            "p",
            { role: "status", className: cls("muted") },
            alreadyIncluded ? "\u6B64\u7A97\u53E3\u7684\u63D0\u4EA4\u5DF2\u5728\u76EE\u6807\u5206\u652F\u3002" : `\u5DF2\u5408\u5165 ${review.result.steps.filter((step2) => step2.status === "merged").length} \u8DEF`,
            destination?.head && h("code", { title: destination.head }, destination.head.slice(0, 8))
          ),
          (!mainlineOnly || merged || review.continueInTarget && preview?.canApply) && alternativesPanel,
          offersMergeOptions && h(
            "details",
            { className: cls("merge-options") },
            h("summary", null, selectedOptions ? `\u5408\u5165\u540E\u9009\u9879\uFF08\u5DF2\u9009 ${selectedOptions} \u9879\uFF09` : "\u5408\u5165\u540E\u9009\u9879"),
            h(
              "div",
              { className: cls("merge-options-body") },
              ...options,
              review.deleteMergedWorktrees && h("p", { className: cls("muted") }, deleteMergedWorktreesHint),
              !review.continueInTarget && alternativesPanel
            )
          ),
          !mainlineOnly && !review.result && review.deleteMergedWorktrees && h("p", { className: cls("muted") }, deleteMergedWorktreesHint)
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          h(
            "div",
            { className: cls("dialog-secondary") },
            !mainlineOnly && dialogButton(merged ? "\u5B8C\u6210" : "\u53D6\u6D88", close, closeDisabled),
            ...!mainlineOnly ? options : [],
            showHeadCheck && dialogButton("\u6838\u5BF9\u5F53\u524D\u76EE\u6807\u63D0\u4EA4", () => checkContinuationHead(review), working),
            !reviewIsNext && reviewAction,
            merged && targetSession && receipt && !receipt.warning && canDraftMergeRetest(receipt) && dialogButton("\u586B\u5165\u590D\u6D4B\u8BF7\u6C42", () => {
              if (openMergeSession(targetSession, receipt.verification?.command, receipt)) close();
              else setIntegration({ ...review, error: "\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u76EE\u6807\u4F1A\u8BDD\u3002" });
            }, working),
            merged && targetSession && dialogButton("\u6253\u5F00\u76EE\u6807\u4F1A\u8BDD", () => {
              if (openMergeSession(targetSession)) close();
              else setIntegration({ ...review, error: "\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u76EE\u6807\u4F1A\u8BDD\u3002" });
            }, working),
            merged && !receipt?.targetSessionId && destination && openWorkspaceDirectory && dialogButton("\u6253\u5F00\u76EE\u6807\u76EE\u5F55", () => {
              void mutate(async () => {
                if (!await openWorkspaceDirectory(destination.cwd)) throw new Error("\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u76EE\u6807\u76EE\u5F55\u3002");
              }, (failure) => setIntegration({ ...review, error: errorText(failure) }));
            }, working),
            !retryIsNext && retryAction
          ),
          mainlineOnly && dialogButton(merged ? "\u5B8C\u6210" : "\u53D6\u6D88", close, closeDisabled, Boolean(merged && !continuationIsNext), true),
          retryIsNext && retryAction,
          reviewIsNext && reviewAction,
          continueTarget && dialogButton(
            review.continuationHead ? "\u786E\u8BA4\u5728\u6B64\u63D0\u4EA4\u63A5\u7EED" : review.continuationError ? "\u91CD\u8BD5\u63A5\u7EED\u5BF9\u8BDD" : "\u63A5\u7EED\u5230\u76EE\u6807\u76EE\u5F55",
            () => {
              void mutate(async () => {
                await continueIntegrationNow(review, review.continuationHead);
              });
            },
            working,
            !mainlineOnly || continuationIsNext
          ),
          !merged && (!mainlineOnly || canConfirm) && dialogButton(
            confirmation,
            () => applyIntegrationNow(),
            working || !canConfirm,
            true
          )
        )
      ));
    }
    function keepMainline() {
      if (!mainline) return;
      void mutate(async () => {
        const value = await call("select", { runId, routeId: mainlineId });
        if (value.run.id !== runId || value.sessionId !== sourceSessionId) throw new Error("\u5BBF\u4E3B\u786E\u8BA4\u7684\u4F1A\u8BDD\u4E0E\u4E3B\u7EBF\u4E0D\u4E00\u81F4\u3002");
        setRun(value.run);
        setApplication(null);
        setAdopting(null);
        setResultStatus("");
        setHistoryRevision((previous) => previous + 1);
        if (nativeMainlineRoute) setSelected([mainlineId]);
        openMainline(true);
      });
    }
    const pendingEndWindows = currentRun?.routes.filter((route) => currentRun.sourceAtSeq === void 0 ? route.phase === "pending" : !route.detachedAt && (route.phase === "pending" || route.phase === "needs-attachments" || route.dispatches.some(canCancelComparisonDispatch))) ?? [];
    const hasBroadcastDraft = broadcastHasDraft(broadcast);
    const supportsEndCleanup = Boolean(supportsWorkbenchCleanup && currentRun?.nativeWorkbench);
    const endComparisonLabel = "\u7ED3\u675F\u672C\u6B21\u5BF9\u6BD4";
    const canReviewEndedCleanup = supportsEndCleanup && currentRun?.dismissedAt && !workbenchReadOnly && currentRun.routes.some((route) => !route.cleanedAt && (!route.releasedWorktree || route.releasedWorktree.pending) && route.allocatedWorktree?.linked?.ready);
    function requestEndComparison() {
      if (busy.current || !currentRun) return;
      const menu = toolsMenu.current;
      if (menu?.open) {
        menu.open = false;
        menu.querySelector("summary")?.focus({ preventScroll: true });
      }
      const review = { runId, selections: /* @__PURE__ */ new Set(), ...directWorktreeCleanupOnly && { branchSelections: /* @__PURE__ */ new Set() } };
      if (!supportsEndCleanup && !pendingEndWindows.length && !broadcastHasDraft(broadcastDrafts.get(broadcastKey) ?? emptyBroadcast)) {
        dismiss(review);
        return;
      }
      setEndReview(review);
      if (supportsEndCleanup) {
        void call(
          "dismiss.preview",
          { runId },
          AbortSignal.timeout?.(PREVIEW_REQUEST_TIMEOUT_MS)
        ).then(({ items }) => {
          setEndReview((previous) => previous === review ? { ...review, items } : previous);
        }).catch((failure) => {
          setEndReview((previous) => previous === review ? { ...review, error: errorText(failure) } : previous);
        });
      }
    }
    function dismiss(review) {
      if (!currentRun || review.runId !== runId) return;
      const items = approvedWindowCleanupItems(review);
      void mutate(async () => {
        if (!currentRun.dismissedAt) {
          const dismissed = await call("dismiss", { runId });
          if (dismissed.id !== runId || !dismissed.dismissedAt) throw new Error("\u5BBF\u4E3B\u672A\u786E\u8BA4\u7ED3\u675F\u672C\u6B21\u5BF9\u6BD4\u3002");
          setRun(dismissed);
          updateBroadcast(broadcastKey, () => emptyBroadcast);
          setAdopting(null);
          setApplication(null);
          setTab("results");
          setHistoryRevision((previous) => previous + 1);
        }
        if (!supportsEndCleanup || !items.length) {
          setEndReview(null);
          return;
        }
        try {
          const { results } = await call("dismiss.cleanup", { runId, items });
          if (!Array.isArray(results) || results.length !== items.length || !items.every((item) => results.some((result) => result.routeId === item.routeId && typeof result.directoryRemoved === "boolean"))) {
            throw new Error("\u5BBF\u4E3B\u672A\u8FD4\u56DE\u5B8C\u6574\u7684\u6E05\u7406\u7ED3\u679C\u3002");
          }
          setEndReview({ ...review, selections: /* @__PURE__ */ new Set(), results });
          invalidateGitStatus();
          setGroupRevision((previous) => previous + 1);
          setReload((previous) => previous + 1);
        } catch (failure) {
          setEndReview({ runId, selections: /* @__PURE__ */ new Set(), error: "\u5BF9\u6BD4\u5DF2\u7ED3\u675F\u3002\u8BF7\u91CD\u65B0\u6838\u5BF9\u5DE5\u4F5C\u6811\u6E05\u7406\u7ED3\u679C\u3002" + errorText(failure) });
          setReload((previous) => previous + 1);
        }
      }, (failure) => {
        if (supportsEndCleanup) {
          setEndReview({ runId, selections: /* @__PURE__ */ new Set(), error: errorText(failure) });
          setReload((previous) => previous + 1);
        } else {
          setEndReview(null);
          setError(errorText(failure));
        }
      });
    }
    function cleanupResultList(items, results) {
      return h(
        "ul",
        { className: cls("cleanup-list"), "aria-label": "\u5DE5\u4F5C\u6811\u6E05\u7406\u7ED3\u679C" },
        ...results.map((item) => h(
          "li",
          { key: endCleanupItemKey(item) },
          h("strong", null, items?.find((preview) => endCleanupItemKey(preview) === endCleanupItemKey(item))?.title ?? item.branch ?? item.path),
          h("code", { className: cls("dialog-path") }, item.path),
          h(
            "p",
            null,
            item.directoryRemoved ? "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\u3002" : "\u672A\u5220\u9664\u5DE5\u4F5C\u6811\u76EE\u5F55\u3002",
            item.branchDeleted === true ? `\u672C\u5730\u5206\u652F ${item.branch ?? ""} \u5DF2\u5220\u9664\u3002` : item.directoryRemoved && item.branch ? `\u672C\u5730\u5206\u652F ${item.branch} \u5DF2\u4FDD\u7559\u3002` : item.branchDeleted === false ? `\u672C\u5730\u5206\u652F ${item.branch ?? ""} \u672A\u5220\u9664\u3002` : ""
          ),
          item.reason && h("p", { className: cls("muted") }, item.reason)
        ))
      );
    }
    function cleanupSelectionList(review, choose2, disabled, chooseBranches) {
      const items = review.items;
      if (!items?.length) return null;
      const selectable = items.filter(canSelectEndCleanup);
      const selected2 = selectedWindowCleanupItems(review);
      const selectedBranches = approvedWindowCleanupItems(review).filter((item) => item.branchFingerprint).length;
      const selectAllLabel = chooseBranches ? "\u5168\u9009\u53EF\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u76EE\u5F55" : "\u5168\u9009\u53EF\u6E05\u7406\u9879";
      return h(
        "div",
        { className: cls("cleanup-selection") },
        selectable.length > 1 && h(
          "label",
          { className: cls("cleanup-option") },
          h("input", {
            type: "checkbox",
            disabled,
            checked: selected2.length === selectable.length,
            "aria-label": selectAllLabel,
            onChange: (event) => choose2(selectable.map(endCleanupItemKey), event.currentTarget.checked)
          }),
          selectAllLabel
        ),
        h(
          "ul",
          { className: cls("cleanup-list"), "aria-label": "\u5DE5\u4F5C\u6811\u6E05\u7406\u6E05\u5355" },
          ...items.map((item) => {
            const key = endCleanupItemKey(item);
            const checked = review.selections.has(key);
            const removable = canSelectEndCleanup(item);
            const canDeleteBranch = canSelectWindowBranch(item);
            const branchChecked = canDeleteBranch && (chooseBranches ? Boolean(review.branchSelections?.has(key)) && (checked || item.directoryRemoved) : checked);
            const label = !chooseBranches && canDeleteBranch ? "\u5220\u9664\u5DE5\u4F5C\u6811\u548C\u672C\u5730\u5206\u652F" : "\u5220\u9664\u5DE5\u4F5C\u6811\u76EE\u5F55";
            const unmerged = canDeleteBranch ? item.unmergedCommits ?? 0 : 0;
            const duplicateTitle = items.some((other) => other !== item && other.title === item.title);
            const rowName = `${item.title}${duplicateTitle ? ` \xB7 ${item.path}` : ""}`;
            const directory = item.path && h("code", { className: cls("dialog-path") }, item.path);
            return h(
              "li",
              { key },
              h(
                "div",
                { className: cls("options") },
                h("strong", null, item.title),
                item.branch && h("code", null, item.branch)
              ),
              removable ? h(
                "label",
                { className: cls("cleanup-option") },
                h("input", {
                  type: "checkbox",
                  disabled,
                  checked,
                  "aria-label": `${label} \xB7 ${rowName}`,
                  onChange: (event) => choose2([key], event.currentTarget.checked)
                }),
                label,
                !chooseBranches && unmerged > 0 && `\uFF08${unmerged} \u4E2A\u63D0\u4EA4\u672A\u5408\u5165\uFF09`
              ) : h("p", { className: cls("muted") }, item.directoryRemoved ? "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\u3002" : item.reason || "\u6682\u4E0D\u80FD\u5220\u9664\u6B64\u5DE5\u4F5C\u6811\u3002"),
              chooseBranches && canDeleteBranch && (removable || item.directoryRemoved) && h(
                "label",
                { className: cls("cleanup-option") },
                h("input", {
                  type: "checkbox",
                  disabled: disabled || !(checked || item.directoryRemoved),
                  checked: Boolean(branchChecked),
                  "aria-label": `\u5220\u9664\u672C\u5730\u5206\u652F \xB7 ${rowName}`,
                  onChange: (event) => chooseBranches([key], event.currentTarget.checked)
                }),
                item.directoryRemoved ? "\u5220\u9664\u672C\u5730\u5206\u652F" : "\u540C\u65F6\u5220\u9664\u672C\u5730\u5206\u652F",
                unmerged > 0 && `\uFF08${unmerged} \u4E2A\u63D0\u4EA4\u672A\u5408\u5165\uFF09`
              ),
              chooseBranches && item.branchDeleted === true && h("p", { className: cls("muted") }, "\u672C\u5730\u5206\u652F\u5DF2\u5220\u9664\u3002"),
              directory && (checked || duplicateTitle || !item.branch ? directory : h("details", { className: cls("cleanup-detail") }, h("summary", null, "\u76EE\u5F55\u8BE6\u60C5"), directory)),
              (removable || item.directoryRemoved) && item.branchDeleted !== true && !canDeleteBranch && (item.branch || item.branchReason) && h(
                "p",
                { className: cls("muted") },
                item.branch && "\u672C\u5730\u5206\u652F\u4F1A\u4FDD\u7559\u3002",
                item.branchReason
              ),
              branchChecked && unmerged > 0 && h("p", { className: mp("alert") }, "\u5220\u9664\u5206\u652F\u540E\uFF0C\u672A\u5408\u5165\u7684\u63D0\u4EA4\u53EF\u80FD\u65E0\u6CD5\u627E\u56DE\u3002"),
              branchChecked && chooseBranches && h("p", { className: cls("muted") }, "\u5386\u53F2\u5BF9\u8BDD\u53EF\u67E5\u770B\uFF0C\u7EE7\u7EED\u5DE5\u4F5C\u9700\u65B0\u5EFA\u4F1A\u8BDD\u3002")
            );
          })
        ),
        (selectable.length > 0 || chooseBranches && items.some((item) => item.directoryRemoved && canSelectWindowBranch(item))) && h("p", { role: "status" }, selected2.length > 0 || selectedBranches > 0 ? `\u5C06\u5220\u9664 ${selected2.length} \u68F5\u5DE5\u4F5C\u6811\u3001${selectedBranches} \u4E2A\u672C\u5730\u5206\u652F\u3002` : "\u672A\u9009\u62E9\u8981\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u6216\u5206\u652F\u3002"),
        selected2.length > 0 && h("p", { className: mp("alert") }, "\u8BF7\u786E\u8BA4\u7F16\u8F91\u5668\u91CC\u7684\u4FEE\u6539\u5DF2\u4FDD\u5B58\uFF0C\u5E76\u63D0\u4EA4\u9700\u8981\u4FDD\u7559\u7684\u6539\u52A8\u3002")
      );
    }
    function endComparisonDialog() {
      const review = endReview;
      if (!review || review.runId !== runId || !currentRun || workbenchReadOnly) return null;
      const ended = Boolean(currentRun.dismissedAt);
      const title = ended && !review.results ? "\u6E05\u7406\u5269\u4F59\u5DE5\u4F5C\u6811" : endComparisonLabel;
      const selected2 = selectedWindowCleanupItems(review);
      const pendingEffects = [
        pendingEndWindows.length > 0 && `\u5C06\u5C1D\u8BD5\u53D6\u6D88${pendingEndWindows.map((route) => `\u300C${route.title}\u300D`).join("\u3001")}\u4E2D\u5C1A\u672A\u5F00\u59CB\u7684\u8BF7\u6C42\u3002`,
        (pendingEndWindows.length > 0 || currentRun.routes.some((route) => route.phase === "running")) && "\u5DF2\u5728\u8FD0\u884C\u7684\u56DE\u590D\u4F1A\u7EE7\u7EED\u3002",
        hasBroadcastDraft && "\u672A\u53D1\u9001\u7684\u5E7F\u64AD\u8349\u7A3F\u5C06\u88AB\u6E05\u9664\u3002"
      ].filter(Boolean).join("");
      const close = () => {
        if (!busy.current) setEndReview(null);
      };
      const choose2 = (keys, checked, operation) => {
        setEndReview((previous) => {
          if (!previous || previous.runId !== review.runId || previous.items !== review.items) return previous;
          return { ...previous, ...chooseWindowCleanupItems(previous, keys, checked, operation) };
        });
      };
      return h(
        SelectionDialog,
        { title, onClose: close, wide: Boolean(review.items?.length || review.results?.length) },
        h(
          "div",
          { className: cls("dialog-frame") },
          h("header", { className: cls("dialog-header") }, h("h2", null, `${title}\uFF1F`)),
          h(
            "div",
            { className: cls("dialog-body") },
            !ended && h(
              "p",
              null,
              standalone ? "\u7ED3\u675F\u540E\uFF0C\u6B64\u5DE5\u4F5C\u53F0\u65E0\u6CD5\u518D\u5408\u5165\u63D0\u4EA4\u3002" : "\u7ED3\u675F\u540E\uFF0C\u6B64\u5DE5\u4F5C\u53F0\u65E0\u6CD5\u518D\u628A\u7ED3\u679C\u5E26\u56DE\u539F\u5BF9\u8BDD\u6216\u5408\u5165\u63D0\u4EA4\u3002",
              supportsEndCleanup ? "\u5DF2\u6709\u5BF9\u8BDD\u548C\u7ED3\u679C\u8BB0\u5F55\u4F1A\u4FDD\u7559\u3002" : "\u5DF2\u6709\u5BF9\u8BDD\u3001\u7ED3\u679C\u548C\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\u3002"
            ),
            !ended && pendingEffects && h("p", null, pendingEffects),
            supportsEndCleanup && !review.items && !review.error && h("p", { role: "status" }, "\u6B63\u5728\u6838\u5BF9\u5DE5\u4F5C\u6811\u2026"),
            ended && review.items?.length === 0 && h("p", { role: "status" }, "\u6CA1\u6709\u5F85\u6E05\u7406\u7684\u5DE5\u4F5C\u6811\u3002"),
            review.error && h("p", { role: "alert", className: mp("alert") }, review.error),
            review.results ? cleanupResultList(review.items, review.results) : cleanupSelectionList(
              review,
              choose2,
              working,
              review.branchSelections && ((keys, checked) => choose2(keys, checked, "branch"))
            )
          ),
          h(
            "footer",
            { className: cls("dialog-footer") },
            review.results ? dialogButton("\u5B8C\u6210", close, working, true) : dialogButton("\u53D6\u6D88", close, working),
            (review.error || review.results?.some((item) => !item.directoryRemoved)) && supportsEndCleanup && dialogButton("\u91CD\u65B0\u6838\u5BF9", requestEndComparison, working),
            !review.results && (selected2.length > 0 ? dangerButton(ended ? "\u786E\u8BA4\u6E05\u7406" : "\u7ED3\u675F\u5E76\u6E05\u7406", () => dismiss(review), working) : !ended && dialogButton("\u786E\u8BA4\u7ED3\u675F", () => dismiss(review), working, true))
          )
        )
      );
    }
    function requestForget(entry) {
      if (working || !canForgetEntry(entry)) return;
      setForgetTarget({ id: entry.id, label: entry.question || "\u7A7A\u767D\u5DE5\u4F5C\u53F0", broadcastKey: keyForBroadcast(entry) });
    }
    function requestForgetGroup(group) {
      if (working || !canForgetWorkbench(group)) return;
      setForgetTarget({ id: group.id, label: group.title, broadcastKey: keyForBroadcast(group) });
    }
    function performForget(target) {
      void mutate(async () => {
        const result = await call("forget", { runId: target.id });
        if (!result.forgotten) throw new Error("\u5BBF\u4E3B\u672A\u786E\u8BA4\u5220\u9664\u5DE5\u4F5C\u53F0\u3002");
        updateBroadcast(target.broadcastKey, () => emptyBroadcast);
        setForgetTarget(null);
        updateGroupLists((groups2) => groups2.filter((group) => group.id !== target.id));
        setHistory((previous) => previous.filter((entry) => entry.id !== target.id));
        refreshGroupLists();
        if (target.id === runId) switchRun("");
      }, (failure) => setForgetTarget({ ...target, error: errorText(failure) }));
    }
    function forgetDialog() {
      const target = forgetTarget;
      if (!target) return null;
      const close = () => {
        if (!busy.current) setForgetTarget(null);
      };
      return h(SelectionDialog, { title: "\u5220\u9664\u8FD9\u6B21\u5BF9\u6BD4\u8BB0\u5F55", onClose: close }, h(
        "div",
        { className: cls("dialog-frame") },
        h("header", { className: cls("dialog-header") }, h("h2", null, "\u5220\u9664\u8FD9\u6B21\u5BF9\u6BD4\u8BB0\u5F55")),
        h(
          "div",
          { className: cls("dialog-body") },
          h("p", null, `\u5C06\u4ECE\u5386\u53F2\u4E2D\u6C38\u4E45\u5220\u9664\u300C${target.label}\u300D\u8FD9\u6761\u5BF9\u6BD4\u8BB0\u5F55\u3002`),
          h("p", { className: cls("muted") }, "\u4F1A\u8BDD\u3001\u5DE5\u4F5C\u6811\u548C\u5DF2\u5408\u5165\u7684\u6539\u52A8\u90FD\u4F1A\u4FDD\u7559\u3002\u5220\u9664\u540E\u65E0\u6CD5\u6062\u590D\u8FD9\u6B21\u5BF9\u6BD4\u8BB0\u5F55\u3002"),
          target.error && h("p", { role: "alert", className: mp("alert") }, target.error)
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          h("div", { className: cls("dialog-secondary") }, dialogButton("\u53D6\u6D88", close, working)),
          dangerButton("\u6C38\u4E45\u5220\u9664", () => performForget(target), working)
        )
      ));
    }
    function retryRoute(route, actionButton = button) {
      const fromBaseline = route.dispatches.length > 1 && (route.phase === "failed" || route.phase === "interrupted");
      return actionButton(fromBaseline ? "\u4ECE\u8D77\u70B9\u91CD\u505A" : "\u91CD\u8BD5\u6B64\u7A97\u53E3", () => {
        void mutate(async () => setRun(await call("retry", { runId, routeId: route.id, ...fromBaseline ? { fromBaseline } : {} })));
      }, {
        disabled: working,
        "aria-label": (fromBaseline ? "\u4ECE\u8D77\u70B9\u91CD\u505A " : "\u91CD\u8BD5 ") + route.title,
        title: fromBaseline ? "\u7528\u521D\u59CB\u95EE\u9898\u521B\u5EFA\u65B0\u5C1D\u8BD5" : void 0
      });
    }
    function previewApplication(target, preserveTrigger = false) {
      const destination = applicationDestination;
      if (busy.current || !destination || currentRun?.id !== target.runId || currentRun.dismissedAt) return;
      if (!preserveTrigger) applicationTrigger.current = G.document?.activeElement;
      const controller = new AbortController();
      applicationPreviewRead.current = controller;
      const review = { target, targetSessionId: destination.sessionId, loading: true };
      const show = (update) => {
        if (!controller.signal.aborted) setApplication((current) => current === review ? { ...review, loading: false, ...update } : current);
      };
      void mutate(async () => {
        setApplication(review);
        setResultStatus("");
        const preview = await call(
          "application.preview",
          { ...target, toMainline: true },
          withRequestDeadline(controller.signal, PREVIEW_REQUEST_TIMEOUT_MS)
        );
        if (preview.targetSessionId && preview.targetSessionId !== destination.sessionId) {
          throw new Error("\u76EE\u6807\u4F1A\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        }
        show({ preview });
      }, (failure) => show({ error: errorText(failure) }), controller.signal).finally(() => {
        if (applicationPreviewRead.current === controller) applicationPreviewRead.current = null;
      });
    }
    function applyApplication(review) {
      const { target, preview } = review;
      const destination = applicationDestination;
      if (review !== application || !preview?.canApply || !preview.fingerprint || currentRun?.id !== target.runId || currentRun.dismissedAt || !destination || destination.sessionId !== review.targetSessionId) return;
      void mutate(async () => {
        setApplication(null);
        let value;
        try {
          value = await call("application.apply", { ...target, fingerprint: preview.fingerprint, toMainline: true });
        } catch (failure) {
          if (failure instanceof ComparisonRequestError && ["network", "bad-reply", "internal"].includes(failure.code)) {
            setResultStatus("\u8BF7\u91CD\u65B0\u9884\u89C8\u76EE\u6807\u76EE\u5F55\uFF0C\u6838\u5BF9\u5E94\u7528\u72B6\u6001\u3002");
          }
          throw failure;
        }
        if (!value.applied) {
          if (value.run?.id === runId) setRun(value.run);
          setApplication({ ...review, preview: {
            ...preview,
            canApply: false,
            reason: value.reason || "\u5E94\u7528\u672A\u5B8C\u6210\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002"
          } });
          return;
        }
        if (value.sessionId !== destination.sessionId || value.run && value.run.id !== runId) {
          setResultStatus(`\u6587\u4EF6\u5DF2\u5E94\u7528\uFF0C\u8BF7\u6838\u5BF9${applicationLabel}\u5DE5\u4F5C\u533A\u540E\u91CD\u65B0\u6D4B\u8BD5\u3002`);
          return;
        }
        if (value.run) setRun(value.run);
        setAdopting(null);
        setHistoryRevision((previous) => previous + 1);
        setResultStatus(value.warning ?? `\u6539\u52A8\u5DF2\u5E26\u56DE${applicationLabel}\u3002\u8BF7\u5728\u8FD9\u91CC\u91CD\u65B0\u6D4B\u8BD5\u3002`);
        openApplicationDestination(destination);
        if (value.run?.selection?.routeId === (destination.route?.id ?? mainlineId)) {
          if (destination.route || nativeMainlineRoute) setSelected([destination.route?.id ?? mainlineId]);
        }
      });
    }
    function openApplicationDestination(destination) {
      if (destination.route) openRoute(destination.route, true);
      else openMainline(true);
    }
    function bringAdvice(route, result) {
      const destination = applicationDestination;
      if (!appendNativeDraft || !currentRun || currentRun.dismissedAt || !destination) return;
      const reply = result.replies.join("\n\n").trim();
      if (!reply) return;
      const context = standalone ? "\u5F53\u524D\u4EFB\u52A1" : "\u4E3B\u7EBF\u4EFB\u52A1";
      applicationDraft.current = {
        runId,
        sessionId: destination.sessionId,
        text: `\u8BF7\u7ED3\u5408${context}\u6838\u5BF9\u300C${route.title}\u300D\u7684\u5EFA\u8BAE\u3002

${reply.slice(0, 16e3)}${reply.length > 16e3 ? "\n\n\uFF08\u540E\u7EED\u5185\u5BB9\u89C1\u7ED3\u679C\u5361\u539F\u59CB\u56DE\u590D\uFF09" : ""}`
      };
      setResultStatus("");
      openApplicationDestination(destination);
    }
    function onApplicationDraftReady(sessionId) {
      const draft = applicationDraft.current;
      if (!draft || draft.runId !== runId || draft.sessionId !== sessionId) return;
      return () => {
        if (draft !== applicationDraft.current) return;
        applicationDraft.current = null;
        let appended = false;
        try {
          appended = appendNativeDraft?.(sessionId, draft.text) === true;
        } catch {
        }
        const destination = draft.destination ?? applicationLabel;
        const draftLabel = destination === mainlineLabel() ? `${destination}\u8349\u7A3F` : `\u300C${destination}\u300D\u7684\u8349\u7A3F`;
        if (draft.conflict) {
          if (appended) setConflictHandoff((current) => current?.sessionId === sessionId ? { ...current, prompt: void 0 } : current);
          setResultStatus(appended ? "\u51B2\u7A81\u4EFB\u52A1\u5DF2\u586B\u5165\u3002\u8BF7\u5728\u7A97\u53E3\u9009\u597D\u6A21\u578B\u5E76\u786E\u8BA4\u53EF\u5199\u6743\u9650\uFF0C\u518D\u53D1\u9001\u3002" + (nativePaneMenu ? "\u5904\u7406\u5B8C\u6210\u540E\uFF0C\u53F3\u952E\u7A97\u53E3\u9876\u90E8\u9009\u62E9\u300C\u91CD\u65B0\u9884\u68C0\u5408\u5E76\u300D\u3002" : "\u5904\u7406\u5B8C\u6210\u540E\uFF0C\u4ECE\u7A97\u53E3\u64CD\u4F5C\u4E2D\u9009\u62E9\u300C\u91CD\u65B0\u9884\u68C0\u5408\u5E76\u300D\u3002") : "\u672A\u80FD\u586B\u5165\u8349\u7A3F\uFF0C\u53EF\u5C55\u5F00\u300C\u51B2\u7A81\u4EFB\u52A1\u300D\u590D\u5236\u5230\u5F53\u524D\u7A97\u53E3\u3002");
          return;
        }
        setResultStatus(draft.verification ? appended ? `\u5DF2\u5728${draftLabel}\u586B\u5165\u9A8C\u6536\u8BF7\u6C42\u3002` : `\u6682\u65F6\u65E0\u6CD5\u586B\u5165\u8349\u7A3F\uFF0C\u8BF7\u5728${destination}\u8F93\u5165\u9A8C\u6536\u8BF7\u6C42\u3002` : appended ? `\u5EFA\u8BAE\u5DF2\u52A0\u5165${draftLabel}\uFF0C\u786E\u8BA4\u540E\u53D1\u9001\u3002` : `\u6682\u65F6\u65E0\u6CD5\u52A0\u5165${draftLabel}\uFF0C\u8BF7\u6253\u5F00\u539F\u59CB\u56DE\u590D\u67E5\u770B\u5EFA\u8BAE\u3002`);
      };
    }
    function applicationStatus(sessionId) {
      const intent2 = currentRun?.applicationIntent;
      const applied = currentRun?.appliedResult;
      const recordedTarget = (intent2 ?? applied)?.targetSessionId ?? (standalone ? firstWindow?.sessionId : sourceSessionId);
      if (sessionId && recordedTarget !== sessionId) return null;
      if (intent2) return h(
        "div",
        { className: cls("mainline-notice"), role: "status" },
        "\u4E0A\u6B21\u5E94\u7528\u7684\u5199\u5165\u7ED3\u679C\u5F85\u6838\u5BF9\u3002",
        button(standalone ? "\u6838\u5BF9\u76EE\u6807\u6587\u4EF6" : "\u6838\u5BF9\u4E3B\u7EBF\u6587\u4EF6", () => {
          void mutate(async () => {
            const updated = await call("application.recheck", { runId });
            setRun(updated);
            if (!updated.applicationIntent) setApplication(null);
          });
        }, { disabled: working })
      );
      if (!applied) return null;
      const destination = applicationDestination?.sessionId === sessionId ? applicationDestination : void 0;
      const verification = applied.verification;
      const adoptedWindow = currentRun?.routes.find((route) => route.id === applied.routeId);
      const result = adoptedWindow && frozenVersions(adoptedWindow).find((version) => version.result.id === applied.resultId)?.result;
      const fileCount = result?.files?.length;
      const status = verification?.status === "passed" ? "\u9A8C\u8BC1\u901A\u8FC7" : verification?.status === "failed" ? "\u9A8C\u8BC1\u5931\u8D25" : "\u5F85\u590D\u6D4B";
      return h(
        "div",
        { className: cls("mainline-notice"), role: "status" },
        h("strong", null, `\u5DF2\u5E26\u56DE${applicationLabel}${fileCount ? ` ${fileCount} \u4E2A\u6587\u4EF6` : ""} \xB7 `, status),
        adoptedWindow && h("span", null, "\u91C7\u7EB3 ", adoptedWindow.title),
        verification?.note && h("span", null, verification.note),
        sessionId && destination && verification?.command && verification.status !== "passed" && appendNativeDraft && button("\u586B\u5165\u9A8C\u6536\u8BF7\u6C42", () => {
          const reply = result?.replies.join("\n\n").trim();
          const context = [
            adoptedWindow && (standalone ? `\u5DF2\u5C06\u300C${adoptedWindow.title}\u300D\u7684\u7ED3\u679C\u5E26\u56DE${applicationLabel}\u3002` : `\u5F53\u524D\u4E3B\u7EBF\u5DF2\u91C7\u7EB3\u300C${adoptedWindow.title}\u300D\u7684\u7ED3\u679C\u3002`),
            result?.files?.length && `\u5DF2\u5E26\u56DE\u7684\u6587\u4EF6\uFF1A${result.files.slice(0, 8).join("\u3001")}${result.files.length > 8 ? "\u7B49" : ""}\u3002`,
            reply && `\u4EE5\u4E0B\u4E3A\u5DF2\u91C7\u7EB3\u7A97\u53E3\u7684\u539F\u59CB\u56DE\u590D\u6458\u5F55\uFF0C\u4F9B\u6838\u5BF9\u672C\u6B21\u6539\u52A8\uFF1A
${reply.slice(0, 1600)}${reply.length > 1600 ? "\u2026" : ""}`
          ].filter(Boolean).join("\n\n");
          applicationDraft.current = {
            runId,
            sessionId,
            verification: true,
            text: `${context ? context + "\n\n" : ""}\u8BF7\u5728\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55\u7528\u539F\u751F\u7EC8\u7AEF\u5DE5\u5177\u539F\u6837\u8FD0\u884C\u4E0B\u4E00\u884C\u7684\u9A8C\u6536\u547D\u4EE4\u3002\u547D\u4EE4\u53EA\u5305\u542B\u8FD9\u4E00\u884C\uFF0C\u76F4\u63A5\u62A5\u544A\u8BE5\u6B21\u6267\u884C\u7684\u9000\u51FA\u7ED3\u679C\uFF0C\u5E76\u4FDD\u6301\u6587\u4EF6\u4E0D\u53D8\u3002
${verification.command}`
          };
          setResultStatus("");
          openApplicationDestination(destination);
        }, { disabled: working })
      );
    }
    async function readCleanup(routeIds, error2, signal) {
      const preview = await call(
        "cleanup.delete.preview",
        { runId, ...routeIds ? { routeIds } : {} },
        signal && withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS)
      );
      if (signal?.aborted) return;
      setCleanup({ ...preview, items: preview.items.filter((item) => !item.purgedAt), routeIds, selectedIds: [], error: error2 });
    }
    async function readProjectCleanup(cwd, target, error2, signal) {
      const { items } = await call(
        "cleanup.project.delete.preview",
        { cwd, ...target ? { id: target.id } : {} },
        signal && withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS)
      );
      if (signal?.aborted) return;
      if (!error2 && target && !target.pauseList()) return;
      const match = target && items.find((item) => item.id === target.id && item.path === target.path && (item.state === "detached" || item.state === "retained" || item.state === "git"));
      const checked = target ? match ? [match] : [] : items;
      setCleanup({
        fingerprint: "",
        items: checked,
        projectCwd: cwd,
        projectTarget: target,
        selectedIds: match?.canRemove && match.fingerprint ? [match.id] : [],
        error: error2 ?? (target && !match ? "\u8FD9\u68F5\u5DE5\u4F5C\u6811\u7684\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5217\u8868\u3002" : void 0)
      });
    }
    function cancelCleanupPreviewRead() {
      const pending = cleanupPreviewRead.current;
      cleanupPreviewRead.current = null;
      pending?.abort();
    }
    async function openCleanupPreview(projectCwd, routeIds) {
      if (busy.current) return;
      const controller = new AbortController();
      cleanupPreviewRead.current = controller;
      const initial = { fingerprint: "", items: [], selectedIds: [], projectCwd, routeIds };
      await mutate(async () => {
        setPurging(null);
        setResultStatus("");
        setCleanup({ ...initial, loading: true });
        if (projectCwd) await readProjectCleanup(projectCwd, void 0, void 0, controller.signal);
        else await readCleanup(routeIds, void 0, controller.signal);
      }, (failure) => setCleanup({ ...initial, error: errorText(failure) }), controller.signal);
      if (cleanupPreviewRead.current === controller) cleanupPreviewRead.current = null;
    }
    function previewProjectCleanup(cwd, target) {
      if (!target) return openCleanupPreview(cwd);
      const controller = new AbortController();
      cleanupPreviewRead.current = controller;
      return mutate(async () => {
        setPurging(null);
        setResultStatus("");
        await readProjectCleanup(cwd, target, void 0, controller.signal);
      }, (failure) => {
        throw failure;
      }, controller.signal).finally(() => {
        if (cleanupPreviewRead.current === controller) cleanupPreviewRead.current = null;
      });
    }
    async function previewWorktreeDeletion(target) {
      if (currentRun?.sourceCwd) await previewProjectCleanup(currentRun.sourceCwd, target);
    }
    React.useEffect(() => {
      if (intent.entry === "standalone" && intent.cleanupOnly && intent.cwd) previewProjectCleanup(intent.cwd);
    }, [intent.key]);
    async function deleteRunWorktrees(preview, selectedIds2, routeIds) {
      const selected2 = preview.items.filter((item) => selectedIds2.includes(cleanupItemId(item)) && item.canRemove && item.fingerprint);
      const items = selected2.map(({ routeId, worktreeId, fingerprint }) => ({ routeId, ...worktreeId ? { worktreeId } : {}, fingerprint }));
      if (!selectedIds2.length || items.length !== selectedIds2.length) throw new Error("\u5220\u9664\u8303\u56F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
      setRun(await call("cleanup.delete", { runId, ...routeIds ? { routeIds } : {}, items }));
      setGroupRevision((previous) => previous + 1);
      setResultNotice({ text: worktreeDeletionNotice(selected2), temporary: true });
    }
    function integrationCandidates(snapshot = currentRun, readGit = gitFor, includeIdle = false) {
      const target = snapshot?.mergeTarget;
      if (!snapshot || !target?.branch || snapshot.archivedAt || snapshot.dismissedAt || snapshot.chatOnly) return [];
      return snapshot.routes.filter((route) => {
        const git = readGit(route.sessionId);
        const selected2 = route.id === snapshot.selection?.routeId;
        return route.id !== mainlineId && !route.cleanedAt && !route.releasedWorktree && !route.detachedAt && !route.pendingWorkspace && !route.implementationPreparation && route.cwd && (route.branch || selected2) && (route.repoRoot ?? route.cwd) !== target.cwd && ["idle", "completed", "failed", "interrupted", "cancelled"].includes(route.phase) && (includeIdle || !directWorktreeCleanupOnly || canContinueAdoptedIntegration(route, snapshot) || route.phase !== "idle" || route.result || git?.includedInTarget === false || selected2 && Boolean(git?.changed));
      });
    }
    function canContinueAdoptedIntegration(route, snapshot = currentRun) {
      const result = route.result ?? route.restoredResult;
      return Boolean(directWorktreeCleanupOnly && standalone && snapshot?.nativeWorkbench && !snapshot.chatOnly && snapshot.selection?.routeId === route.id && snapshot.selection.sessionId === route.sessionId && (!result || result.id === snapshot.selection.resultId));
    }
    function integrationContinuationResult({ ids, merge }, snapshot = currentRun, candidates = singleMergeRoutes) {
      if (!standalone || !snapshot?.nativeWorkbench || snapshot.chatOnly || merge?.decisionId || ids.length !== 1) return;
      const route = candidates.find((item) => item.id === ids[0]);
      return route?.result?.status === "completed" ? route.result.id : void 0;
    }
    function pendingIntegrationRoutes(snapshot, candidates, readGit = gitFor) {
      const latest = snapshot?.integrations?.at(-1);
      const target = snapshot?.mergeTarget;
      const landed = latest && !latest.targetChanged && latest.target.cwd === target?.cwd && latest.target.branch === target?.branch ? latest.sources : [];
      return candidates.filter((route) => {
        const git = readGit(route.sessionId);
        const commit = git?.commit;
        return !(git?.includedInTarget ?? Boolean(commit && landed.some((source) => source.routeId === route.id && source.commit === commit)));
      });
    }
    function uniqueIntegrationIds(candidates) {
      return candidates.filter((route, index) => candidates.findIndex(
        (other) => (other.repoRoot ?? other.cwd) === (route.repoRoot ?? route.cwd)
      ) === index).map((route) => route.id);
    }
    function sameIntegrationCheckout(route, other) {
      return Boolean(other && route.id === other.id && route.sessionId === other.sessionId && route.attempt === other.attempt && route.cwd === other.cwd && route.repoRoot === other.repoRoot);
    }
    function sameIntegrationTarget(target, other) {
      return target?.cwd === other?.cwd && target?.branch === other?.branch && target?.repositoryIdentity === other?.repositoryIdentity;
    }
    async function loadIntegration({
      ids,
      only,
      merge,
      continuationResultId,
      continueInTarget,
      deleteMergedWorktrees,
      alternatives: previousAlternatives,
      preview: previousPreview,
      opening
    }, snapshot, signal, isCurrent) {
      const checkAlternatives = supportsWorkbenchCleanup && only && snapshot.selection?.routeId === only && snapshot.nativeWorkbench && snapshot.routes.some((route) => route.id !== only && route.id !== mainlineId && !route.purgedAt && route.cwd);
      const alternatives = checkAlternatives ? {
        selections: /* @__PURE__ */ new Set(),
        ...directWorktreeCleanupOnly && { branchSelections: /* @__PURE__ */ new Set() }
      } : void 0;
      const review = { ids, only, merge, continuationResultId, continueInTarget, deleteMergedWorktrees, alternatives };
      const showingOptions = directWorktreeCleanupOnly && only && previousPreview?.canApply;
      setIntegration(showingOptions ? { ...review, preview: previousPreview, alternatives: previousAlternatives ?? alternatives } : { ...review, opening });
      if (!ids.length) return;
      const preview = await call(
        "git.integration.preview",
        {
          runId: snapshot.id,
          routeIds: ids,
          ...merge ? { merge } : {},
          ...continuationResultId ? { continuationResultId } : {},
          ...continueInTarget ? { continueInTarget } : {}
        },
        withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS)
      );
      if (!isCurrent()) return;
      if (!alternatives || !only) {
        setIntegration({ ...review, preview });
        return;
      }
      if (!preview.target.head) {
        setIntegration({ ...review, preview, alternatives: { ...alternatives, error: "\u8BF7\u5148\u6838\u5BF9\u76EE\u6807\u5206\u652F\uFF0C\u518D\u67E5\u770B\u5176\u4ED6\u7A97\u53E3\u7684\u6E05\u7406\u6E05\u5355\u3002" } });
        return;
      }
      setIntegration({ ...review, preview });
      try {
        const { items } = await call(
          "git.integration.alternatives.preview",
          { runId: snapshot.id, routeId: only, targetHead: preview.target.head },
          withRequestDeadline(signal, PREVIEW_REQUEST_TIMEOUT_MS)
        );
        if (!isCurrent()) return;
        if (!Array.isArray(items) || items.some((item) => item.routeId === only)) {
          throw new Error("\u5BBF\u4E3B\u672A\u8FD4\u56DE\u6709\u6548\u7684\u5176\u4ED6\u7A97\u53E3\u6E05\u5355\u3002");
        }
        const approvals = new Map(previousAlternatives ? selectedWindowCleanupItems(previousAlternatives).map((item) => [endCleanupItemKey(item), item]) : []);
        const stillApproved = items.filter((item) => {
          const approved = approvals.get(endCleanupItemKey(item));
          return canSelectEndCleanup(item) && approved && approved.fingerprint === item.fingerprint && approved.branchFingerprint === item.branchFingerprint && approved.canDeleteBranch === item.canDeleteBranch;
        });
        const approvedKeys = stillApproved.map(endCleanupItemKey);
        setIntegration({ ...review, preview, alternatives: {
          items,
          selections: new Set(approvedKeys),
          ...alternatives.branchSelections && { branchSelections: new Set(approvedKeys.filter((key) => previousAlternatives?.branchSelections?.has(key))) }
        } });
      } catch (failure) {
        if (isCurrent()) setIntegration({ ...review, preview, alternatives: { ...alternatives, error: `\u6682\u65F6\u65E0\u6CD5\u6838\u5BF9\u5176\u4ED6\u7A97\u53E3\u3002${errorText(failure)}` } });
      }
    }
    function cancelIntegrationRead() {
      const controller = integrationRead.current;
      if (!controller) return;
      integrationRead.current = null;
      controller.abort();
      setIntegrationReading(false);
    }
    function readIntegrationTask(operation, onError) {
      if (busy.current) return;
      const controller = new AbortController();
      integrationRead.current = controller;
      setIntegrationReading(true);
      void mutate(async () => {
        const version = requestVersion.current;
        const isCurrent = () => !controller.signal.aborted && projectMounted.current && version === requestVersion.current;
        try {
          await operation(controller.signal, isCurrent);
        } catch (failure) {
          if (isCurrent()) onError(failure);
        } finally {
          if (integrationRead.current === controller) {
            integrationRead.current = null;
            setIntegrationReading(false);
          }
        }
      }, void 0, controller.signal);
    }
    function readIntegration(request2) {
      if (busy.current || !currentRun) return;
      const opening = request2.opening;
      let review = {
        ...request2,
        error: void 0,
        ...opening && { continueInTarget: void 0, continuationResultId: void 0 }
      };
      if (opening) setIntegration(review);
      readIntegrationTask(async (signal, isCurrent) => {
        let snapshot = currentRun;
        if (opening) {
          const route = opening.route;
          const readScopedGit = (id) => call(
            "git.status",
            { runId, routeId: id },
            withRequestDeadline(signal, REFRESH_TIMEOUT_MS)
          );
          const [updated, initialScope] = await Promise.all([
            call(
              "get",
              { runId, ...directWorktreeCleanupOnly && { view: "workbench" } },
              withRequestDeadline(signal, REFRESH_TIMEOUT_MS)
            ),
            route ? readScopedGit(route.id) : void 0
          ]);
          if (!isCurrent()) return;
          if (updated.id !== runId || (standalone ? updated.entry !== "standalone" : updated.sourceSessionId !== sourceSessionId)) {
            throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u540C\u7684\u5BF9\u6BD4\u8BB0\u5F55\u3002");
          }
          const selected2 = route && updated.routes.find((candidate) => candidate.id === route.id);
          if (route && (!selected2 || !sameIntegrationCheckout(route, selected2) || (selected2.result ?? selected2.restoredResult)?.id !== (route.result ?? route.restoredResult)?.id)) {
            setRun(updated);
            throw new Error("\u6240\u9009\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
          }
          let scope = initialScope;
          if (selected2) {
            const sourceMatches = (status) => Boolean(status && sameIntegrationCheckout(selected2, status.source) && status.source.branch === selected2.branch);
            if (!sourceMatches(scope) || !sameIntegrationTarget(scope?.target, updated.mergeTarget)) {
              scope = await readScopedGit(selected2.id);
            }
            if (!isCurrent()) return;
            if (!sourceMatches(scope)) throw new Error("\u6240\u9009\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
            if (!sameIntegrationTarget(scope?.target, updated.mergeTarget)) throw new Error("\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
          }
          const sessions = scope ? scope.sessions : await call(
            "git.status",
            { runId, activeOnly: true },
            withRequestDeadline(signal, REFRESH_TIMEOUT_MS)
          );
          if (!isCurrent()) return;
          setRun(updated);
          if (scope && sameIntegrationTarget(currentRun.mergeTarget, updated.mergeTarget)) {
            const checked = new Set(scope.sessionIds);
            const unchanged = updated.routes.filter((candidate) => {
              if (checked.has(candidate.sessionId) || candidate.cleanedAt || candidate.releasedWorktree) return false;
              const previous = currentRun.routes.find((item) => item.id === candidate.id);
              return sameIntegrationCheckout(candidate, previous) && candidate.branch === previous?.branch;
            });
            setGitStatus((previous) => {
              const retained = {};
              if (previous?.runId === runId) {
                for (const { sessionId } of unchanged) {
                  if (previous.sessions[sessionId]) retained[sessionId] = previous.sessions[sessionId];
                }
              }
              return { runId, sessions: { ...retained, ...sessions } };
            });
          } else setGitStatus({ runId, sessions });
          snapshot = updated;
          const readGit = (id) => {
            const status = id ? sessions[id] : void 0;
            return status?.unavailable ? void 0 : status;
          };
          const candidates = integrationCandidates(snapshot, readGit);
          if (route) {
            const source = candidates.find((candidate) => candidate.id === route.id);
            if (!source) throw new Error("\u6240\u9009\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
            if (opening.mainlineOnly && canContinueAdoptedIntegration(source, snapshot)) {
              review = { ...review, continueInTarget: true, continuationResultId: integrationContinuationResult(review, snapshot, candidates) };
            }
          } else {
            const ids = uniqueIntegrationIds(pendingIntegrationRoutes(snapshot, candidates, readGit));
            if (!ids.length) throw new Error("\u6682\u65F6\u65E0\u6CD5\u5408\u5165\u3002");
            review = { ...review, ids, opening: void 0 };
          }
        }
        await loadIntegration(review, snapshot, signal, isCurrent);
      }, (failure) => setIntegration({ ...review, preview: void 0, error: errorText(failure) }));
    }
    function openIntegration(route, mainlineOnly = false) {
      if (busy.current) return;
      integrationTrigger.current = G.document?.activeElement;
      readIntegration({
        ids: route ? [route.id] : [],
        only: !directWorktreeCleanupOnly || mainlineOnly ? route?.id : void 0,
        opening: { route, mainlineOnly }
      });
    }
    function windowMenuButton(label, action, props = {}) {
      return button(label, () => {
        const menu = windowMenu.current;
        if (menu?.open) {
          menu.open = false;
          menu.querySelector("summary")?.focus({ preventScroll: true });
        }
        action();
      }, { disabled: working, className: mp("button") + " " + mp("popover-action"), ...props });
    }
    function singleMergeButton(route, actionButton = button) {
      const hint = "\u9884\u89C8\u6B64\u7A97\u53E3\u7684\u5DF2\u63D0\u4EA4\u6539\u52A8";
      return singleMergeRoutes.includes(route) && actionButton(mergeThisWindow(), () => openIntegration(route), {
        disabled: working,
        "aria-label": mergeThisWindow() + " \xB7 " + route.title,
        title: hint,
        "aria-description": hint
      });
    }
    function toggleIntegrationRoute(id) {
      if (!integration || integration.only) return;
      const { ids } = integration;
      readIntegration({
        ...integration,
        continuationResultId: void 0,
        ids: ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]
      });
    }
    function applyIntegrationNow() {
      const current = integration;
      if (!current || busy.current) return;
      void mutate(async () => {
        await applyIntegrationReview(current);
      }, (failure) => setIntegration({ ...current, error: errorText(failure) }));
    }
    async function applyIntegrationReview(current, confirmedRun = currentRun ?? void 0) {
      const fingerprint = current.preview?.fingerprint;
      if (!current.preview?.canApply || !fingerprint) return false;
      const continueRequested = Boolean(current.continueInTarget || current.continuationResultId);
      const refresh = () => call("get", { runId }).catch(() => void 0);
      const match = (run2) => run2?.integrations?.find((record) => record.fingerprint === fingerprint);
      let result;
      let refreshed;
      try {
        result = await call(
          "git.integration.apply",
          {
            runId,
            routeIds: current.ids,
            fingerprint,
            ...current.merge ? { merge: current.merge } : {},
            ...current.continueInTarget ? { continueInTarget: true } : {},
            ...!current.continueInTarget && current.adoptionDecisionId && { adoptionDecisionId: current.adoptionDecisionId },
            ...current.continuationResultId ? { continuationResultId: current.continuationResultId } : {}
          }
        );
      } catch (failure) {
        refreshed = await refresh();
        const receipt = match(refreshed);
        if (!receipt) throw failure;
        result = {
          applied: true,
          target: receipt.target,
          receipt,
          warning: receipt.warning,
          steps: receipt.sources.map((source) => ({ ref: source.routeId, status: source.included ? "included" : "merged" }))
        };
      }
      if (!result.applied) {
        if (current.adoptionDecisionId) throw new Error(result.error || "\u5408\u5165\u672A\u5B8C\u6210\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5 Git \u72B6\u6001\u3002");
        setIntegration({ ...current, result });
        return false;
      }
      if (conflictHandoff?.runId === runId && conflictHandoff.ids.every((id) => current.ids.includes(id)) && conflictHandoff.merge?.targetBranch === current.merge?.targetBranch && conflictHandoff.merge?.targetCwd === current.merge?.targetCwd && conflictHandoff.merge?.decisionId === current.merge?.decisionId) {
        setConflictHandoff(null);
        try {
          browserStorage()?.setItem("dsh-multipane:merge-conflict:" + runId, "");
        } catch {
        }
      }
      invalidateGitStatus();
      const merged = result.steps.filter((step) => step.status === "merged").length;
      const summary = current.continueInTarget && result.steps.every((step) => step.status === "included") ? "\u5DF2\u786E\u8BA4\u6240\u9009\u7A97\u53E3\u7684\u63D0\u4EA4\u5728\u4E3B\u7EBF\u5206\u652F\u4E2D\u3002" : `\u5DF2\u5408\u5165 ${merged} \u4E2A\u7A97\u53E3\u5206\u652F\u5230 ${result.target?.branch ?? "\u76EE\u6807\u5206\u652F"}\u3002`;
      setResultStatus([summary, result.warning].filter(Boolean).join(" "));
      setHistoryRevision((previous) => previous + 1);
      if (!result.receipt) {
        refreshed ??= await refresh();
        result = { ...result, receipt: match(refreshed) };
      }
      if (current.adoptionDecisionId && result.receipt) {
        const plan = currentAdoptionCleanup();
        if (plan && plan.decisionId === current.adoptionDecisionId && plan.mergeFingerprint === fingerprint) {
          rememberAdoptionCleanup({ ...plan, integrationId: result.receipt.id });
        }
      }
      let completed = { ...current, result };
      setIntegration(completed);
      if (!current.continueInTarget && hasWindowCleanupSelection(current.alternatives)) {
        completed = await cleanupIntegrationAlternatives(completed);
        setIntegration(completed);
        refreshed = void 0;
      }
      if (!continueRequested && current.deleteMergedWorktrees) {
        await cleanupMergedWorktrees(completed);
        return true;
      }
      const updated = refreshed ?? await refresh();
      if (updated) setRun(updated);
      if (continueRequested) {
        if (result.receipt && current.deleteMergedWorktrees) continuationCleanup.current.add(result.receipt.id);
        const liveRun = updated ?? confirmedRun;
        if (result.receipt && canRecoverMergeContinuationForRun(result.receipt, liveRun)) await continueIntegrationNow(completed, void 0, liveRun);
        else setIntegration({ ...completed, continuationError: "Git \u5DF2\u5408\u5165\uFF0C\u6682\u65F6\u65E0\u6CD5\u786E\u8BA4\u5BF9\u8BDD\u63A5\u7EED\u3002\u8BF7\u6838\u5BF9\u5408\u5165\u56DE\u6267\u3002" });
      }
      return true;
    }
    async function cleanupIntegrationAlternatives(review) {
      const { alternatives, only, preview, result } = review;
      if (!alternatives) return review;
      const items = approvedWindowCleanupItems(alternatives);
      if (!items.length) return review;
      const receipt = result?.applied ? result.receipt : void 0;
      try {
        if (!receipt?.id || !preview || receipt.sources.length !== 1 || receipt.sources[0].routeId !== only || receipt.before !== preview.target.head || receipt.target.cwd !== preview.target.cwd || receipt.target.branch !== preview.target.branch) {
          throw new Error("\u65E0\u6CD5\u6838\u5BF9\u672C\u6B21\u5408\u5165\u4E3B\u7EBF\u7684\u56DE\u6267\u3002");
        }
        if (review.adoptionDecisionId) {
          const cleaned = await cleanAdoptedAlternatives(
            only,
            review.adoptionDecisionId,
            alternatives,
            review.continueInTarget ? void 0 : receipt.id
          );
          return { ...review, alternatives: cleaned };
        }
        const { results } = await call(
          "git.integration.alternatives.cleanup",
          { runId, integrationId: receipt.id, items }
        );
        if (!Array.isArray(results) || results.length !== items.length || !items.every((item) => results.some((outcome) => outcome.routeId === item.routeId && typeof outcome.directoryRemoved === "boolean"))) {
          throw new Error("\u5BBF\u4E3B\u672A\u8FD4\u56DE\u5B8C\u6574\u7684\u6E05\u7406\u7ED3\u679C\u3002");
        }
        invalidateGitStatus();
        setGroupRevision((previous) => previous + 1);
        return { ...review, alternatives: { ...alternatives, results, error: void 0 } };
      } catch (failure) {
        const outcome = receipt?.continueInTarget ? "\u5DF2\u56DE\u5230\u4E3B\u7EBF\u3002" : "\u5DF2\u5408\u5165\u4E3B\u7EBF\u3002";
        return { ...review, alternatives: { ...alternatives, error: `${outcome}\u5176\u4ED6\u7A97\u53E3\u7684\u6E05\u7406\u7ED3\u679C\u5F85\u6838\u5BF9\u3002${errorText(failure)}` } };
      }
    }
    async function cleanupMergedWorktrees(review) {
      const receipt = review.result?.receipt;
      try {
        if (!receipt) throw new Error("\u672A\u53D6\u5F97\u5408\u5165\u56DE\u6267\u3002");
        const cleanup2 = await call("git.integration.cleanup", { runId, integrationId: receipt.id });
        continuationCleanup.current.delete(receipt.id);
        setIntegration({ ...review, cleanup: cleanup2 });
      } catch (failure) {
        setIntegration({ ...review, error: `Git \u5DF2\u5408\u5165\uFF0C\u5DE5\u4F5C\u6811\u6E05\u7406\u7ED3\u679C\u5F85\u6838\u5BF9\u3002${errorText(failure)}` });
      }
      const updated = await call("get", { runId }).catch(() => void 0);
      if (updated) setRun(updated);
    }
    async function continueIntegrationNow(review, confirmedHead, confirmedRun = currentRun ?? void 0) {
      const receipt = review.result?.receipt ?? review.legacyReceipt;
      if (!receipt || !canRecoverMergeContinuationForRun(receipt, confirmedRun)) return false;
      try {
        const continued = await continueToMergeTarget(receipt, confirmedHead);
        if (review.result && "sources" in receipt && (review.deleteMergedWorktrees || hasWindowCleanupSelection(review.alternatives))) {
          const updatedReceipt = continued.run.integrations?.find((record) => record.id === receipt.id) ?? receipt;
          let completed = {
            ...review,
            result: { ...review.result, receipt: updatedReceipt },
            continuationCompleted: true,
            continuationError: void 0,
            continuationHead: void 0
          };
          setIntegration(completed);
          if (review.continueInTarget && hasWindowCleanupSelection(review.alternatives)) {
            completed = await cleanupIntegrationAlternatives(completed);
            setIntegration(completed);
            const updated = await call("get", { runId }).catch(() => void 0);
            if (updated) setRun(updated);
          }
          if (review.deleteMergedWorktrees) await cleanupMergedWorktrees(completed);
        } else setIntegration(null);
        return true;
      } catch (failure) {
        const outcome = "sources" in receipt && receipt.continueInTarget && receipt.sources.every((source) => source.included) ? "\u5DF2\u786E\u8BA4\u63D0\u4EA4\u5728\u4E3B\u7EBF\u3002" : "Git \u5DF2\u5408\u5165\uFF0C";
        setIntegration({
          ...review,
          continuationHead: void 0,
          continuationError: `${outcome}\u5BF9\u8BDD\u63A5\u7EED\u672A\u5B8C\u6210\u3002${review.deleteMergedWorktrees ? "\u63A5\u7EED\u6210\u529F\u540E\u518D\u6E05\u7406\u5DE5\u4F5C\u6811\u3002" : ""}${errorText(failure)}`
        });
        return false;
      }
    }
    function previewCleanup() {
      void openCleanupPreview();
    }
    function projectBranchDeletionFingerprint(preview, item) {
      if (!directWorktreeCleanupOnly || !preview.projectTarget || !item || !isProjectCleanupEntry(item) || item.state !== "git" || item.id !== preview.projectTarget.id || item.path !== preview.projectTarget.path || !item.canRemove || !item.fingerprint || !item.canDeleteBranch) return void 0;
      return item.branchFingerprint;
    }
    function deleteSelectedWorktrees(preview) {
      if (preview !== cleanup || !preview.selectedIds.length) return;
      const { selectedIds: selectedIds2, routeIds } = preview;
      if (preview.projectCwd) {
        const items = preview.items.filter(isProjectCleanupEntry).filter((item) => selectedIds2.includes(item.id) && item.canRemove && item.fingerprint).map((item) => {
          const branchFingerprint = preview.deleteLocalBranch ? projectBranchDeletionFingerprint(preview, item) : void 0;
          return { id: item.id, fingerprint: item.fingerprint, ...branchFingerprint ? { deleteBranch: true, branchFingerprint } : {} };
        });
        if (items.length === selectedIds2.length) mutateProjectCleanup("delete", { items });
        return;
      }
      void mutate(async () => {
        setPurging(null);
        setResultStatus("");
        try {
          await deleteRunWorktrees(preview, selectedIds2, routeIds);
          await readCleanup(routeIds);
        } catch (failure) {
          const detail = errorText(failure);
          await readCleanup(routeIds, detail).catch(() => setCleanup({ ...preview, error: detail, selectedIds: [] }));
        }
      });
    }
    function changeRecycledRoute(item, purge = false) {
      if (!cleanup?.items.includes(item) || !item.fingerprint || item.purgedAt || (purge ? !item.canPurge || item !== purging?.item : !item.canRestore) || directWorktreeCleanupOnly && (!purge || !item.purgePending)) return;
      const deleteBranch = !directWorktreeCleanupOnly && purge && purging?.deleteBranch && item.canDeleteBranch && item.branchFingerprint;
      if (cleanup.projectCwd && isProjectCleanupEntry(item)) {
        mutateProjectCleanup(purge ? "purge" : "restore", {
          id: item.id,
          fingerprint: item.fingerprint,
          ...deleteBranch ? { deleteBranch: true, branchFingerprint: item.branchFingerprint } : {}
        });
        return;
      }
      const deletionNotice = deleteBranch ? "\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\u3002" : worktreeDeletionNotice([item]);
      finishCleanup(
        purge ? "cleanup.purge" : "cleanup.restore",
        {
          runId,
          routeId: item.routeId,
          fingerprint: item.fingerprint,
          ...deleteBranch ? { deleteBranch: true, branchFingerprint: item.branchFingerprint } : {},
          ...item.worktreeId ? { worktreeId: item.worktreeId } : {}
        },
        purge ? deletionNotice : "\u76EE\u5F55\u5DF2\u6062\u590D\u3002"
      );
    }
    function mutateProjectCleanup(operation, payload) {
      const cwd = cleanup?.projectCwd;
      if (!cwd) return;
      const target = cleanup.projectTarget;
      void mutate(async () => {
        setPurging(null);
        setResultStatus("");
        try {
          const value = await call(`cleanup.project.${operation}`, {
            cwd,
            ...payload,
            ...operation === "delete" && target ? { skipProjectPreview: true } : {}
          });
          if (operation === "delete") {
            setCleanup(target ? null : { fingerprint: "", items: value.items, projectCwd: cwd, selectedIds: [] });
            target?.restoreList(true, value.deletedBranch);
          } else await readProjectCleanup(cwd);
          if (value.notice) setResultNotice({ text: value.notice, temporary: operation === "delete" });
          setGroupRevision((previous) => previous + 1);
          if (runId) setReload((previous) => previous + 1);
        } catch (failure) {
          const error2 = errorText(failure);
          await readProjectCleanup(cwd, target, error2).catch(() => setCleanup({ ...cleanup, selectedIds: [], deleteLocalBranch: false, error: error2 }));
        }
      });
    }
    function finishCleanup(operation, payload, status) {
      const routeIds = cleanup?.routeIds;
      void mutate(async () => {
        setPurging(null);
        setResultStatus("");
        let branchNotice;
        try {
          const run2 = await call(operation, payload);
          setRun(run2);
          if (operation === "cleanup.purge" && "routeId" in payload) {
            branchNotice = run2.routes.find((route) => route.id === payload.routeId)?.cleanupBranchNotice;
          }
          setGroupRevision((previous) => previous + 1);
        } catch (failure) {
          if (cleanup) {
            const detail = errorText(failure);
            await readCleanup(routeIds, detail).catch(() => setCleanup({ ...cleanup, selectedIds: [], error: detail }));
            return;
          }
          setCleanup(null);
          setResultStatus("\u8BF7\u91CD\u65B0\u9884\u89C8\uFF0C\u6838\u5BF9\u76EE\u5F55\u72B6\u6001\u3002");
          throw failure;
        }
        setResultNotice({ text: branchNotice ?? status, temporary: directWorktreeCleanupOnly && operation === "cleanup.purge" && !branchNotice });
        await readCleanup(routeIds);
      });
    }
    function cleanupReview() {
      if (!cleanup || !currentRun && !cleanup.projectCwd) return null;
      const removable = cleanup.items.filter((item) => item.canRemove && item.fingerprint);
      const selectedForCleanup = removable.filter((item) => cleanup.selectedIds.includes(cleanupItemId(item)));
      const close = () => {
        if (busy.current && !cleanupPreviewRead.current) return;
        cancelCleanupPreviewRead();
        setCleanup(null);
        setPurging(null);
        cleanup.projectTarget?.restoreList(false);
        if (intent.entry === "standalone" && intent.cleanupOnly) onExit();
      };
      if (cleanup.projectTarget) {
        const title2 = directWorktreeCleanupOnly ? "\u5220\u9664\u5DE5\u4F5C\u6811\u76EE\u5F55" : "\u5220\u9664\u5DE5\u4F5C\u6811";
        const item = cleanup.items[0];
        const directory = item?.path ?? cleanup.projectTarget.path;
        const archives = directWorktreeCleanupOnly ? 0 : item?.sessions?.filter((session) => !session.archived).length ?? 0;
        const reason = cleanup.error || item?.reason;
        const canDeleteBranch = Boolean(projectBranchDeletionFingerprint(cleanup, item));
        const deleteBranch = canDeleteBranch && cleanup.deleteLocalBranch === true;
        const confirmLabel = deleteBranch ? "\u6C38\u4E45\u5220\u9664\u76EE\u5F55\u53CA\u5206\u652F" : directWorktreeCleanupOnly ? "\u6C38\u4E45\u5220\u9664\u5DE5\u4F5C\u6811\u76EE\u5F55" : "\u6C38\u4E45\u5220\u9664\u5DE5\u4F5C\u6811";
        return h(SelectionDialog, { title: title2, onClose: close }, h(
          "section",
          {
            className: cls("dialog-frame") + " " + cls("worktree-delete-dialog"),
            "aria-label": "\u6E05\u7406\u9884\u89C8"
          },
          h("header", { className: cls("dialog-header") }, h("h2", { ref: cleanupHeading, tabIndex: -1 }, title2)),
          h(
            "div",
            { className: cls("dialog-body") },
            h(
              "div",
              { className: cls("worktree-delete-target") },
              (item?.branch || item?.title) && h("code", { className: cls("worktree-delete-name") }, item?.branch || item?.title),
              h("code", { className: cls("worktree-delete-path") }, directory),
              item && (item.files > 0 || item.bytes > 0) && h("small", null, `${item.files} \u4E2A\u6587\u4EF6 \xB7 ${directorySize(item.bytes)}`)
            ),
            removable.length > 0 && h(
              "p",
              { className: cls("muted") },
              deleteBranch ? "\u5C06\u5148\u6C38\u4E45\u5220\u9664\u5DE5\u4F5C\u6811\u76EE\u5F55\uFF0C\u6210\u529F\u540E\u518D\u5220\u9664\u672C\u5730\u5206\u652F\u3002\u804A\u5929\u8BB0\u5F55\u548C\u539F\u9879\u76EE\u4F1A\u4FDD\u7559\u3002" : directWorktreeCleanupOnly ? "\u6240\u9009\u76EE\u5F55\u5C06\u88AB\u6C38\u4E45\u5220\u9664\u3002Git \u5206\u652F\u3001\u804A\u5929\u8BB0\u5F55\u548C\u539F\u9879\u76EE\u4F1A\u4FDD\u7559\u3002\u7EE7\u7EED\u4F1A\u8BDD\u65F6\u4F1A\u91CD\u5EFA\u5DE5\u4F5C\u6811\u3002" : "\u6240\u9009\u76EE\u5F55\u5C06\u88AB\u6C38\u4E45\u5220\u9664\u3002Git \u5206\u652F\u3001\u804A\u5929\u8BB0\u5F55\u548C\u539F\u9879\u76EE\u4F1A\u4FDD\u7559\u3002",
              archives > 0 && ` ${archives} \u4E2A\u5173\u8054\u4F1A\u8BDD\u4F1A\u5F52\u6863\u3002`
            ),
            canDeleteBranch && h(
              "label",
              { className: cls("cleanup-option") },
              h("input", {
                type: "checkbox",
                "aria-label": "\u540C\u65F6\u5220\u9664\u672C\u5730\u5206\u652F",
                checked: deleteBranch,
                disabled: working,
                onChange: (event) => {
                  const checked = event.currentTarget.checked;
                  setCleanup((previous) => previous === cleanup ? { ...cleanup, deleteLocalBranch: checked } : previous);
                }
              }),
              "\u540C\u65F6\u5220\u9664\u672C\u5730\u5206\u652F"
            ),
            reason && h("span", { className: cls("worktree-delete-reason"), role: "alert" }, reason)
          ),
          h(
            "footer",
            { className: cls("dialog-footer") },
            dialogButton("\u53D6\u6D88", close, working),
            removable.length > 0 && dangerButton(
              working ? "\u6B63\u5728\u5220\u9664\u2026" : confirmLabel,
              () => deleteSelectedWorktrees(cleanup),
              working || selectedForCleanup.length === 0
            )
          )
        ));
      }
      const title = "\u6E05\u7406\u5DE5\u4F5C\u6811";
      const bytes = selectedForCleanup.reduce((total, item) => total + item.bytes, 0);
      const titleCounts = /* @__PURE__ */ new Map();
      const entries = [...removable, ...cleanup.items.filter((item) => !removable.includes(item))].map((item) => {
        const name = item.title ?? currentRun?.routes.find((route) => route.id === item.routeId)?.title ?? item.routeId;
        const routeTitle = item.worktreeId ? `${name} \xB7 \u65E7\u5DE5\u4F5C\u6811` : name;
        titleCounts.set(routeTitle, (titleCounts.get(routeTitle) ?? 0) + 1);
        return { item, routeTitle };
      });
      return h(SelectionDialog, { title, onClose: close }, h(
        "section",
        { className: cls("dialog-frame"), "aria-label": "\u6E05\u7406\u9884\u89C8" },
        h("header", { className: cls("dialog-header") }, h("h2", { ref: cleanupHeading, tabIndex: -1 }, title)),
        h(
          "div",
          { className: cls("dialog-body") },
          removable.length > 0 && h("p", { className: cls("muted") }, "\u52FE\u9009\u8981\u6C38\u4E45\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u3002\u804A\u5929\u8BB0\u5F55\u3001Git \u5206\u652F\u548C\u539F\u9879\u76EE\u76EE\u5F55\u4FDD\u7559\u3002"),
          cleanup.loading ? h("p", { role: "status" }, "\u6B63\u5728\u6838\u5BF9\u5DE5\u4F5C\u6811\u2026") : entries.length ? h("ul", { className: cls("cleanup-list") }, ...entries.map(({ item, routeTitle }) => {
            const duplicateTitle = (titleCounts.get(routeTitle) ?? 0) > 1;
            const directory = directWorktreeCleanupOnly ? item.quarantinePath ?? item.path : item.path;
            const actionTitle = item.worktreeId || duplicateTitle ? `${routeTitle} \xB7 ${item.path}` : routeTitle;
            const projectEntry = isProjectCleanupEntry(item) ? item : void 0;
            const archives = !directWorktreeCleanupOnly && item.canRemove ? item.sessions?.filter((session) => !session.archived).length ?? 0 : 0;
            const itemKey = cleanupItemId(item);
            const canRestore = !directWorktreeCleanupOnly && item.canRestore;
            const canPurge = item.canPurge && (!directWorktreeCleanupOnly || item.purgePending);
            const status = directWorktreeCleanupOnly && item.quarantinePath && !item.purgedAt ? item.purgePending ? canPurge ? "\u6C38\u4E45\u5220\u9664\u5C1A\u672A\u5B8C\u6210\uFF0C\u53EF\u4EE5\u7EE7\u7EED\u5220\u9664\u3002" : "\u6682\u4E0D\u80FD\u7EE7\u7EED\u5220\u9664\uFF0C\u76EE\u5F55\u5DF2\u4FDD\u7559\u3002" : "\u65E7\u7248\u76EE\u5F55\u5DF2\u4FDD\u7559" : item.reason || (item.purgedAt ? "\u5DF2\u6C38\u4E45\u5220\u9664" : item.quarantinePath ? "\u5DF2\u56DE\u6536" : "\u4FDD\u7559");
            const selectable = Boolean(item.canRemove && item.fingerprint);
            const showSize = item.fingerprint || item.bytes > 0 || item.files > 0;
            const showPathInDetails = directory && !duplicateTitle;
            return h(
              "li",
              { key: projectEntry?.id ?? item.worktreeId ?? item.routeId + ":" + item.path },
              h(
                "div",
                { className: cls("options") },
                selectable ? h("label", { className: cls("cleanup-option") }, h("input", {
                  type: "checkbox",
                  checked: cleanup.selectedIds.includes(itemKey),
                  disabled: working,
                  "aria-label": `\u9009\u62E9\u5220\u9664 ${actionTitle}`,
                  onChange: (event) => {
                    const include = event.currentTarget.checked;
                    setCleanup((previous) => previous ? { ...previous, error: void 0, selectedIds: include ? [...previous.selectedIds, itemKey] : previous.selectedIds.filter((id) => id !== itemKey) } : previous);
                  }
                }), h("strong", null, routeTitle)) : h("strong", null, routeTitle),
                h(
                  "span",
                  { className: item.canRemove ? cls("cleanup-ready") : cls("muted") },
                  item.canRemove ? "\u53EF\u5220\u9664" : status
                ),
                item.dirty && h("span", { className: cls("muted") }, "\u542B\u672A\u63D0\u4EA4\u6539\u52A8")
              ),
              duplicateTitle && directory && h("code", { className: cls("dialog-path") }, directory),
              archives > 0 && h("p", { className: cls("muted") }, `\u5220\u9664\u76EE\u5F55\u65F6\u4F1A\u5F52\u6863 ${archives} \u4E2A\u5173\u8054\u4F1A\u8BDD\u3002`),
              (showPathInDetails || showSize || item.branch) && h(
                "details",
                { className: cls("cleanup-detail") },
                h("summary", null, "\u8BE6\u60C5"),
                showPathInDetails && h("code", null, directory),
                showSize && h("p", { className: cls("muted") }, `${item.files} \u4E2A\u6587\u4EF6 \xB7 ${directorySize(item.bytes)}`),
                item.branch && h(
                  "p",
                  { className: cls("muted") },
                  cleanup.selectedIds.includes(itemKey) ? "\u4FDD\u7559\u5206\u652F " : "\u5206\u652F ",
                  h("code", null, item.branch)
                )
              ),
              (canRestore || canPurge) && h(
                "div",
                { className: mp("actions") },
                canRestore && button("\u6062\u590D\u76EE\u5F55", () => changeRecycledRoute(item), {
                  disabled: working || !item.fingerprint,
                  "aria-label": "\u6062\u590D " + actionTitle + " \u7684\u76EE\u5F55"
                }),
                canPurge && button(item.purgePending ? "\u7EE7\u7EED\u6C38\u4E45\u5220\u9664" : "\u6C38\u4E45\u5220\u9664\u2026", () => setPurging({ item, deleteBranch: false }), {
                  disabled: working || !item.fingerprint,
                  "aria-label": "\u6C38\u4E45\u5220\u9664 " + actionTitle + " \u7684\u76EE\u5F55"
                })
              ),
              purging?.item === item && h(
                "div",
                { className: cls("purge-confirm"), role: "group", "aria-label": "\u786E\u8BA4\u6C38\u4E45\u5220\u9664 " + actionTitle },
                h("p", null, directWorktreeCleanupOnly ? "\u5C06\u7EE7\u7EED\u6C38\u4E45\u5220\u9664\u5269\u4F59\u6587\u4EF6\u3002\u804A\u5929\u8BB0\u5F55\u3001Git \u5206\u652F\u548C\u539F\u9879\u76EE\u76EE\u5F55\u4FDD\u7559\u3002" : item.purgePending ? "\u5C06\u7EE7\u7EED\u6C38\u4E45\u5220\u9664\u5269\u4F59\u6587\u4EF6\u3002\u76EE\u5F55\u5DF2\u4E0D\u5B8C\u6574\uFF0C\u65E0\u6CD5\u6062\u590D\u3002" : "\u6C38\u4E45\u5220\u9664\u8FD9\u68F5\u5DE5\u4F5C\u6811\u53CA\u672A\u5408\u5165\u7684\u6587\u4EF6\uFF0C\u65E0\u6CD5\u6062\u590D\u3002\u804A\u5929\u8BB0\u5F55\u548C\u5DF2\u5408\u5165\u4E3B\u7EBF\u7684\u6210\u679C\u4FDD\u7559\u3002"),
                !directWorktreeCleanupOnly && item.quarantinePath && h("code", null, item.quarantinePath),
                item.branch && (!directWorktreeCleanupOnly && item.canDeleteBranch && item.branchFingerprint ? h(
                  "label",
                  { className: cls("cleanup-option") },
                  h("input", {
                    type: "checkbox",
                    checked: purging.deleteBranch,
                    disabled: working,
                    onChange: (event) => setPurging({ item, deleteBranch: event.currentTarget.checked })
                  }),
                  `\u540C\u65F6\u5220\u9664\u672C\u5730\u5206\u652F ${item.branch}`
                ) : h("p", null, `\u4FDD\u7559\u672C\u5730\u5206\u652F ${item.branch}${item.branchReason ? " \xB7 " + item.branchReason : ""}`)),
                h(
                  "div",
                  { className: mp("actions") },
                  button("\u53D6\u6D88", () => setPurging(null), { disabled: working }),
                  dangerButton("\u786E\u8BA4\u6C38\u4E45\u5220\u9664", () => changeRecycledRoute(item, true), working)
                )
              )
            );
          })) : !cleanup.error && h("p", { className: cls("muted") }, cleanup.projectCwd ? "\u6B64\u9879\u76EE\u6682\u65E0\u5F85\u6E05\u7406\u7684\u5DE5\u4F5C\u6811\u3002" : "\u6B64\u5DE5\u4F5C\u53F0\u6CA1\u6709\u53EF\u6E05\u7406\u7684\u5DE5\u4F5C\u6811\u3002"),
          !cleanup.error && resultStatus && h("p", { className: cls("cleanup-summary"), role: "status" }, resultStatus),
          cleanup.error && h("p", { role: "alert", className: mp("alert") }, cleanup.error)
        ),
        h(
          "footer",
          { className: cls("dialog-footer") },
          dialogButton("\u5173\u95ED\u6E05\u7406\u9884\u89C8", close, working && !cleanup.loading),
          cleanup.error && !cleanup.projectTarget && dialogButton("\u91CD\u65B0\u6838\u5BF9", () => {
            void openCleanupPreview(cleanup.projectCwd, cleanup.routeIds);
          }, working),
          removable.length > 0 && dangerButton(
            selectedForCleanup.length ? `\u6C38\u4E45\u5220\u9664 ${selectedForCleanup.length} \u68F5\u5DE5\u4F5C\u6811 \xB7 ${directorySize(bytes)}` : "\u6C38\u4E45\u5220\u9664\u6240\u9009\u5DE5\u4F5C\u6811",
            () => deleteSelectedWorktrees(cleanup),
            working || selectedForCleanup.length === 0
          )
        )
      ));
    }
    function unselect() {
      if (!adopted && !mainlineSelected) return;
      void mutate(async () => {
        const value = await call("unselect", { runId });
        if (value.run.id !== runId) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u540C\u7684\u5BF9\u6BD4\u8BB0\u5F55\u3002");
        setRun(value.run);
        setApplication(null);
        setAdopting(null);
        if (adopted) setSelected([adopted.id]);
        setResultStatus(currentRun?.appliedResult && (mainlineSelected || adopted?.id === firstWindow?.id) ? `\u5DF2\u6062\u590D\u4E0A\u6B21\u7EE7\u7EED\u4F4D\u7F6E\u3002${applicationLabel}\u4E2D\u7684\u6587\u4EF6\u6539\u52A8\u4ECD\u4FDD\u7559\u3002` : mainlineSelected ? "\u5DF2\u64A4\u9500\u672C\u6B21\u4FDD\u7559\u3002" : "\u5DF2\u64A4\u9500\u672C\u6B21\u91C7\u7EB3\u3002");
        setHistoryRevision((previous) => previous + 1);
      });
    }
    const choosingProject = standalone && !runId;
    const paneCount = currentRun ? visibleRoutes.length + Number(showMainline) : standalone ? 1 : 2;
    const expandedPaneCount = currentRun ? openRoutes.length + Number(hasMainline) : paneCount;
    const focusedView = layout === "single";
    const activePaneInLayout = Boolean(activePaneId && (routesById.has(activePaneId) || hasMainline && activePaneId === mainlineId));
    const otherPaneCount = expandedPaneCount - Number(activePaneInLayout);
    const multiplePreset = currentRun ? layoutForPaneCount(void 0, expandedPaneCount) : layoutForPaneCount(layoutChoice ?? (defaultLayout !== "auto" && defaultLayout !== "single" ? { preset: defaultLayout, paneCount: expandedPaneCount } : void 0), expandedPaneCount);
    const resultPreset = layoutForPaneCount(void 0, (currentRun?.routes.length ?? 0) + Number(hasMainline));
    const layoutPreset = currentRun && (layout === "single" || singleConversation) ? PRESETS[0] : multiplePreset;
    const maxColumns = layoutPreset.id === "triple" || layoutPreset.id === "hexa" ? 3 : 2;
    const gridGeometry = paneCount > 0 && paneCount <= maxColumns && layoutPreset.id !== "single" ? layoutForPaneCount(void 0, paneCount) : layoutPreset;
    const maximizeLabel = maximized ? "\u8FD8\u539F\u5DE5\u4F5C\u53F0" : "\u6700\u5927\u5316\u5DE5\u4F5C\u53F0";
    const sourceLabel = sourceTitle || sourceSessionId.slice(-8);
    const sourcePhase = mainline?.phase ?? (sourceBusy ? "running" : void 0);
    const sourceStatus = windowReplyLabel(sourcePhase);
    const mainlineResults = mainline?.results?.length ? mainline.results : mainline?.result ? [mainline.result] : [];
    const mainlineResult = mainlineResults.find((result) => result.id === versions[mainlineId]) ?? mainline?.result ?? mainlineResults[0];
    const isolatedWorktree = Boolean(currentRun?.snapshotId || currentRun?.baseCommit);
    const canPreviewCleanup = currentRun && !workbenchReadOnly && (hasRetainedWorktrees(currentRun) || hasWorkbenchCleanupRecovery(currentRun) || Boolean((nativeMainlineRoute || firstWindow) && (currentRun.selection || currentRun.appliedResult || currentRun.dismissedAt) && currentRun.routes.some((route) => !route.releasedWorktree && nativeCleanupCandidate(currentRun, route))));
    const singleMergeRoutes = integrationCandidates();
    const mergeableRoutes = pendingIntegrationRoutes(currentRun, singleMergeRoutes);
    const allMergeIds = uniqueIntegrationIds(mergeableRoutes);
    const canPreviewIntegration = integrationCandidates(currentRun, gitFor, true).length > 0;
    const batchNotice = currentRun && (["waiting_source", "waiting_layout", "preparing", "needs_attention", "cancelled"].includes(currentRun.phase) || currentRun.error || currentRun.contextPartial || attachmentProgress || currentRun.routes.some((route) => route.phase === "needs-attachments"));
    function standaloneEmpty() {
      if (runId) return h("div", { className: mp("empty"), role: "status" }, pollError ? "\u5BF9\u6BD4\u6682\u4E0D\u53EF\u7528" : "\u8BFB\u53D6\u5BF9\u6BD4\u2026");
      if (!explicitWorkbenchActions && supportsGroups && prepare?.nativeWorkbench && !prepare.workspaceRequired && !skipResume.current && comparisonPreferences(prepare.settings).startupBehavior === "resume") {
        if (groups?.status === "error") return h(
          "div",
          { className: mp("empty") },
          h("span", { role: "alert" }, groups.message),
          button("\u91CD\u8BD5\u8BFB\u53D6\u5DE5\u4F5C\u53F0", reloadGroups)
        );
        if (!groups) return h("div", { className: mp("empty"), role: "status" }, "\u8BFB\u53D6\u5DE5\u4F5C\u53F0\u2026");
      }
      return h(
        "div",
        { className: mp("empty") },
        checkingWorkspace || working || !error && !prepare ? h("span", { role: "status" }, "\u51C6\u5907\u7A97\u53E3\u2026") : prepare?.workspaceRequired || !prepare?.source.cwd ? prepare?.source.cwd ? button(
          "\u4F7F\u7528\u6B64\u76EE\u5F55",
          () => selectProject(prepare.source.cwd, true),
          { title: prepare.source.cwd },
          "\u4F7F\u7528\u6B64\u76EE\u5F55 \xB7 " + prepare.source.cwd
        ) : h("span", null, "\u8BF7\u5728\u9876\u90E8\u9009\u62E9\u9879\u76EE") : !gitSetup && (error ? button("\u91CD\u8BD5\u6253\u5F00\u7A97\u53E3", () => prepareWorkspace(prepare.source.cwd)) : prepare.nativeWorkbench && button("\u6253\u5F00\u591A\u7A97\u53E3", () => {
          const preferences = comparisonPreferences(prepare.settings);
          const preferred = startupLayout(preferences.defaultLayout);
          const layout2 = lastLayout(prepare.source.cwd) ?? preferred;
          void startStandalone({ cwd: prepare.source.cwd, layout: layout2, nativeWorkbench: true }, true);
        }))
      );
    }
    function setupWorktree(slot, index, title) {
      return h(ComparisonWorktreeControl, {
        id: "draft-" + intent.key + "-" + index,
        title,
        pending: true,
        cwd: prepare?.source.cwd,
        branch: slot.workspace?.mode === "existing" ? void 0 : prepare?.source.branch,
        kind: prepare?.code ? "isolated" : "shared",
        projectDirectory: prepare?.source.cwd,
        options: { git: Boolean(prepare?.code), worktrees: prepare?.worktrees ?? [] },
        selection: slot.workspace,
        currentAllowed: mode === "plan",
        busy: working || checkingWorkspace,
        onChoose: (workspace2) => changeSlot(index, { workspace: workspace2 }),
        onSettings: () => openSettings("worktree")
      });
    }
    function selectProject(directory, register = false) {
      const path = directory.trim();
      if (!path || busy.current || checkingWorkspace || !projectMounted.current) return;
      function open(cwd) {
        if (!choosingProject || !register || registerProjectDirectory) {
          setProjectOpen(false);
          projectTrigger.current?.focus({ preventScroll: true });
        }
        if (choosingProject) {
          setWorkspaceDraft(cwd);
          if (cwd !== prepare?.source.cwd || prepare.workspaceRequired) prepareWorkspace(cwd);
        } else onStandalone?.(cwd);
      }
      if (!register || !registerProjectDirectory || projects.some((project) => project.path === path)) {
        open(path);
        return;
      }
      setWorkspaceDraft(path);
      void mutate(async () => {
        const cwd = await registerProjectDirectory(path);
        if (projectMounted.current) open(cwd);
      });
    }
    function workspaceField() {
      const matchesPrepared = workspaceDraft.trim() === prepare?.source.cwd;
      const needsConfirmation = matchesPrepared && prepare?.workspaceRequired && Boolean(prepare.source.cwd);
      return h(
        "div",
        { className: cls("workspace") },
        h("label", null, "\u5DE5\u4F5C\u76EE\u5F55 ", input(
          "\u5DE5\u4F5C\u76EE\u5F55",
          workspaceDraft,
          setWorkspaceDraft,
          { disabled: working || checkingWorkspace, autoComplete: "off", spellCheck: false }
        )),
        directoryPicker?.() && button(
          "\u9009\u62E9\u76EE\u5F55",
          () => chooseDirectory((path) => selectProject(path, true)),
          { disabled: working || checkingWorkspace }
        ),
        button(
          checkingWorkspace ? "\u68C0\u67E5\u4E2D\u2026" : needsConfirmation ? "\u4F7F\u7528\u6B64\u76EE\u5F55" : registerProjectDirectory ? "\u6253\u5F00\u9879\u76EE" : "\u68C0\u67E5\u76EE\u5F55",
          () => selectProject(workspaceDraft, true),
          { disabled: working || checkingWorkspace || !workspaceDraft.trim() || matchesPrepared && !needsConfirmation }
        ),
        (workspace || workspaceDraft !== prepare?.source.cwd) && button(
          "\u91CD\u7F6E\u76EE\u5F55",
          resetWorkspace,
          { disabled: working || checkingWorkspace }
        )
      );
    }
    function projectControl() {
      const sourcePath = currentProjectPath ?? (!runId ? prepare?.source.cwd : void 0);
      const snapshot = currentRun?.snapshot;
      const root = snapshot?.projectRoot ?? snapshot?.repoRoot ?? (!runId ? prepare?.code?.repoRoot : void 0) ?? sourcePath;
      const project = projects.filter((item) => [sourcePath, root].some((path2) => path2 === item.path || path2?.startsWith(item.path.replace(/[/\\]$/, "") + "/"))).sort((left, right) => right.path.length - left.path.length)[0];
      const path = project?.path ?? root;
      const name = project?.name ?? path?.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
      const id = "dsh-comparison-project-" + intent.key;
      const anchor = "--" + id;
      return h(
        "div",
        { className: cls("project") },
        button("\u9879\u76EE", () => setProjectOpen((previous) => !previous), {
          ref: projectTrigger,
          className: mp("button") + " " + cls("project-trigger"),
          title: path,
          "aria-label": "\u9879\u76EE",
          "aria-description": path,
          "aria-haspopup": "dialog",
          "aria-expanded": projectOpen,
          "aria-controls": projectOpen ? id : void 0,
          style: { anchorName: anchor },
          disabled: working
        }, h(
          "span",
          { className: cls("project-label") },
          toolIcon("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"),
          h("span", null, name || "\u9009\u62E9\u9879\u76EE"),
          toolIcon("m7 10 5 5 5-5")
        )),
        projectOpen && h(
          "div",
          {
            id,
            ref: projectPopup,
            popover: "auto",
            role: "dialog",
            "aria-label": "\u9009\u62E9\u9879\u76EE",
            className: "dsh-pane-worktree__menu " + cls("project-popover"),
            style: { positionAnchor: anchor }
          },
          !choosingProject && path && h("code", { className: cls("project-path") }, path),
          !choosingProject && path && button("\u6E05\u7406\u5DE5\u4F5C\u6811", () => {
            setProjectOpen(false);
            previewProjectCleanup(path);
          }, { disabled: working }),
          projects.length > 0 && h("div", { className: cls("project-list") }, ...projects.map((item) => button(
            item.name,
            () => selectProject(item.path),
            {
              key: item.path,
              title: item.path,
              "aria-current": item.path === path ? "true" : void 0,
              disabled: working || checkingWorkspace || !choosingProject && !onStandalone || item.path === sourcePath && (!choosingProject || !prepare?.workspaceRequired)
            },
            [h("span", { key: "name" }, item.name), projects.some((other) => other.path !== item.path && other.name === item.name) && h("small", { key: "path", className: cls("muted") }, item.path)]
          ))),
          choosingProject ? workspaceField() : onStandalone && h(
            "div",
            { className: cls("workspace") },
            directoryPicker?.() && button("\u9009\u62E9\u76EE\u5F55", () => chooseDirectory((directory) => selectProject(directory, true)), { disabled: working }),
            h("label", null, "\u5176\u4ED6\u9879\u76EE\u76EE\u5F55", input(
              "\u5176\u4ED6\u9879\u76EE\u76EE\u5F55",
              workspaceDraft,
              setWorkspaceDraft,
              { placeholder: "\u8F93\u5165\u76EE\u5F55\u8DEF\u5F84", autoComplete: "off", spellCheck: false, disabled: working }
            )),
            button("\u6253\u5F00\u9879\u76EE", () => selectProject(workspaceDraft, true), { disabled: working || !workspaceDraft.trim() })
          ),
          error && h("div", { role: "alert", className: mp("alert") }, error)
        )
      );
    }
    function slotFields(slot, index, change, withWorktree = false, showLabels = false) {
      const number = index + 1;
      const selectedModel = modelKey(slot.model);
      const modelAvailable = availableModels.some((model) => modelKey(model) === selectedModel);
      const field = (label, control, wide = false) => showLabels ? h("label", { className: wide ? cls("settings-wide") : void 0 }, label, control) : control;
      return h(
        "fieldset",
        {
          className: cls("slot") + (withWorktree ? " " + cls("slot--worktree") : ""),
          key: number,
          disabled: working,
          "aria-label": showLabels ? void 0 : (standalone ? "\u7A97\u53E3 " : "\u65B0\u589E\u7A97\u53E3 ") + number
        },
        showLabels && h("legend", null, `\u5916\u63F4 ${number}`),
        field("\u540D\u79F0", input(`\u7A97\u53E3 ${number} \u540D\u79F0`, slot.title, (title) => change({ title }), { required: true })),
        field("\u6A21\u578B", select(`\u7A97\u53E3 ${number} \u6A21\u578B`, modelAvailable ? selectedModel : "", (value) => {
          const model = availableModels.find((entry) => modelKey(entry) === value);
          if (model) change({ model });
        }, [
          option("", slot.model.model ? modelLabel(slot.model) + " \xB7 \u4E0D\u53EF\u7528" : "\u9009\u62E9\u6A21\u578B", true),
          ...availableModels.map((model) => option(modelKey(model), model.name ? `${model.name} \xB7 ${modelLabel(model)}` : modelLabel(model)))
        ], working)),
        field("\u5206\u5DE5\uFF08\u53EF\u9009\uFF09", input(
          `\u7A97\u53E3 ${number} \u5206\u5DE5`,
          slot.instruction,
          (instruction) => change({ instruction }),
          { placeholder: showLabels ? void 0 : "\u5206\u5DE5\uFF08\u53EF\u9009\uFF09" }
        ), true),
        withWorktree && setupWorktree(slot, index, slot.title.trim() || `\u7A97\u53E3 ${number}`),
        !modelAvailable && slot.model.model && h("small", { className: cls("slot-note") }, "\u542F\u52A8\u524D\u8BF7\u9009\u62E9\u53EF\u7528\u6A21\u578B\u3002")
      );
    }
    function settingsPanel(draft) {
      const preferences = comparisonPreferences(draft, true);
      const worktree = preferences.worktree;
      const edited = draft.presets.find((preset) => preset.id === editedPresetId);
      const taskPreset = draft.presets.find((preset) => preset.id === preferences.taskPresetId);
      const presetOptions = draft.presets.map((preset) => option(preset.id, preset.name || "\u672A\u547D\u540D\u9884\u8BBE"));
      const settingsTabs = [["workbench", "\u7A97\u53E3\u4E0E\u6A21\u578B"], ["agent", "Agent \u53D1\u8D77"], ["worktree", "\u5DE5\u4F5C\u6811\u4E0E\u5206\u652F"]];
      if (onWeb) settingsTabs.push(["web", "\u7F51\u9875\u5BF9\u8BDD"]);
      function button2(label, onClick, props = {}, content = label) {
        const primary = String(props.className ?? "").includes(mp("button--primary"));
        return Button ? h(Button, {
          type: "button",
          size: "sm",
          variant: primary ? "primary" : "ghost",
          onClick,
          ...props,
          className: cls("settings-button")
        }, content) : h("button", { type: "button", onClick, className: mp("button"), ...props }, content);
      }
      function worktreeChange(value) {
        setSettingsDraft((previous) => previous && { ...previous, worktree: { ...comparisonPreferences(previous).worktree, ...value } });
        setSettingsError("");
      }
      function directoryField(label, path, update) {
        return h(
          "div",
          { className: cls("settings-directory") },
          h("label", null, label, input(
            label,
            path,
            (value) => {
              setDirectoryCheck(null);
              update(value);
            },
            { disabled: working, autoComplete: "off", spellCheck: false }
          )),
          h(
            "div",
            { className: mp("actions") },
            directoryPicker?.() && button2("\u9009\u62E9\u76EE\u5F55", () => chooseDirectory((value) => {
              update(value);
              checkSettingsDirectory(label, value, update);
            }, true), { disabled: working, "aria-label": `\u9009\u62E9${label}` }),
            directoryCheck?.label === label && directoryCheck.path === path && h("span", { role: "status" }, "\u76EE\u5F55\u53EF\u7528")
          )
        );
      }
      function row(label, control, note) {
        return h("label", { className: cls("settings-row") }, h(
          "span",
          null,
          label,
          note && h("small", { className: cls("settings-note") }, note)
        ), control);
      }
      function checkbox(label, checked, change) {
        return h("label", { className: cls("check") }, h("input", {
          type: "checkbox",
          checked,
          disabled: working,
          onChange: (event) => change(event.currentTarget.checked)
        }), label);
      }
      function section(title, ...fields) {
        const label = typeof title === "string" ? title : title.label;
        const heading = h("h3", { className: cls("settings-section-title") }, label);
        return h(
          "section",
          { className: cls("settings-section"), "aria-label": label },
          typeof title === "string" ? heading : h("div", { className: cls("settings-section-heading") }, heading, title.action),
          h("div", { className: cls("settings-group") }, ...fields)
        );
      }
      function workbenchSettings() {
        const modelCount = PRESETS.find((preset) => preset.id === settingsLayout).count;
        return [
          section(
            "\u65B0\u5EFA\u5DE5\u4F5C\u53F0",
            !explicitWorkbenchActions && row(
              "\u6253\u5F00\u5DE5\u4F5C\u53F0\u65F6",
              select(
                "\u6253\u5F00\u5DE5\u4F5C\u53F0\u65F6",
                preferences.startupBehavior,
                (value) => patchSettings({ startupBehavior: value }),
                [option("preset", "\u65B0\u5EFA\u5DE5\u4F5C\u53F0"), option("resume", "\u56DE\u5230\u4E0A\u6B21\u7684\u5DE5\u4F5C\u53F0")],
                working
              )
            ),
            row(
              "\u9996\u6B21\u4F7F\u7528\u7684\u5E03\u5C40",
              select(
                "\u9996\u6B21\u4F7F\u7528\u7684\u5E03\u5C40",
                startupLayout(preferences.defaultLayout),
                (value) => patchSettings({ defaultLayout: value }),
                PRESETS.map((preset) => option(preset.id, preset.label)),
                working
              ),
              "\u6BCF\u4E2A\u9879\u76EE\u4F1A\u8BB0\u4F4F\u4E0A\u6B21\u4F7F\u7528\u7684\u5E03\u5C40\u3002"
            )
          ),
          section(
            "\u5404\u5E03\u5C40\u7684\u9ED8\u8BA4\u6A21\u578B",
            h(
              "div",
              { className: cls("settings-model-controls") + " " + cls("settings-wide") },
              h("div", { role: "group", "aria-label": "\u914D\u7F6E\u5E03\u5C40", className: mp("layout") }, ...PRESETS.map((preset) => iconButton(`${preset.label}\u6A21\u578B`, () => setSettingsLayout(preset.id), layoutIcon(h, preset.id), {
                key: preset.id,
                "aria-pressed": settingsLayout === preset.id,
                disabled: working
              }))),
              h("small", { className: cls("settings-note") }, "\u5728\u804A\u5929\u6846\u9009\u8FC7\u7684\u6A21\u578B\u4F1A\u6309\u5E03\u5C40\u8BB0\u4F4F\u3002")
            ),
            ...Array.from({ length: modelCount }, (_, index) => {
              const model = preferences.layoutModels[settingsLayout]?.[index];
              const label = `\u7A97\u53E3 ${index + 1} \u9ED8\u8BA4\u6A21\u578B`;
              const key = model ? modelKey(model) : "";
              const unavailable = model && !availableModels.some((entry) => modelKey(entry) === key);
              return h("div", { key: index }, row(`\u7A97\u53E3 ${index + 1}`, select(
                label,
                key,
                (value) => changeLayoutModel(settingsLayout, index, availableModels.find((entry) => modelKey(entry) === value) ?? null),
                [
                  option("", "\u7559\u7A7A"),
                  ...unavailable ? [option(key, modelLabel(model) + " \xB7 \u4E0D\u53EF\u7528", true)] : [],
                  ...availableModels.map((entry) => option(modelKey(entry), entry.name || modelLabel(entry)))
                ],
                working
              )));
            })
          ),
          presetSettings()
        ];
      }
      function agentSettings() {
        return section(
          "\u53D1\u8D77\u6743\u9650",
          row(
            "Agent \u53D1\u8D77",
            select(
              "Agent \u53D1\u8D77",
              draft.automatic,
              (value) => patchSettings({ automatic: value }),
              [option("manual", "\u4EC5\u624B\u52A8"), option("explicit", "\u6309\u660E\u786E\u8981\u6C42"), option("proactive", "\u5141\u8BB8\u4E3B\u52A8\u53D1\u8D77")],
              working
            ),
            "\u8BBE\u7F6E Agent \u4F55\u65F6\u53EF\u4EE5\u66FF\u4F60\u6253\u5F00\u5916\u63F4\u7A97\u53E3\u3002"
          ),
          draft.automatic !== "manual" && row(
            "Agent \u53D1\u8D77\u65F6",
            select(
              "Agent \u53D1\u8D77\u65F6",
              preferences.agentAutoLayout === "ask" ? "ask" : "direct",
              (value) => patchSettings({ agentAutoLayout: value === "direct" ? "direct" : "ask" }),
              [option("ask", "\u5148\u786E\u8BA4\u7A97\u53E3\u6570"), option("direct", "\u76F4\u63A5\u5F00\u59CB")],
              working
            )
          ),
          draft.automatic !== "manual" && h(
            "div",
            { className: cls("settings-linked") },
            h("span", null, taskPreset ? `\u9ED8\u8BA4\u5916\u63F4\u9884\u8BBE\uFF1A${taskPreset.name}` : draft.automatic === "proactive" ? "\u5141\u8BB8\u4E3B\u52A8\u53D1\u8D77\u524D\uFF0C\u8BF7\u5148\u9009\u62E9\u9ED8\u8BA4\u5916\u63F4\u9884\u8BBE\u3002" : "\u53D1\u8D77\u65F6\u4F7F\u7528\u9ED8\u8BA4\u7A97\u6570\u3002"),
            button2("\u914D\u7F6E\u5916\u63F4\u9884\u8BBE", () => {
              setSettingsPage("workbench");
              setEditingTaskPreset(true);
            }, { disabled: working })
          )
        );
      }
      function presetSettings() {
        const manage = button2(editingTaskPreset ? "\u6536\u8D77\u9884\u8BBE\u7F16\u8F91" : draft.presets.length ? "\u7BA1\u7406\u9884\u8BBE" : "\u65B0\u5EFA\u9884\u8BBE", () => {
          if (!editingTaskPreset && !draft.presets.length) addPreset(draft);
          setEditingTaskPreset(!editingTaskPreset);
        }, { disabled: working, "aria-expanded": editingTaskPreset });
        return h(
          "div",
          { className: cls("settings-preset-section"), ref: presetSettingsSection },
          section(
            { label: "\u5916\u63F4\u9884\u8BBE", action: manage },
            row("\u9ED8\u8BA4\u5916\u63F4\u9884\u8BBE", select(
              "\u9ED8\u8BA4\u5916\u63F4\u9884\u8BBE",
              preferences.taskPresetId,
              (taskPresetId) => patchSettings({
                taskPresetId,
                defaultPresetId: taskPresetId,
                taskWindowCount: void 0
              }),
              [option("", "\u4F7F\u7528\u9ED8\u8BA4\u7A97\u6570"), ...presetOptions],
              working
            )),
            !taskPreset && row(
              "\u9996\u6B21\u6253\u5F00\u7684\u7A97\u53E3\u6570",
              select(
                "\u9996\u6B21\u6253\u5F00\u7684\u7A97\u53E3\u6570",
                String(preferences.taskWindowCount),
                (value) => patchSettings({ taskWindowCount: Number(value) }),
                [2, 3, 4, 5, 6].map((count) => option(String(count), `${count} \u4E2A\uFF0C\u542B\u4E3B\u7EBF`)),
                working
              )
            ),
            h(
              "p",
              { className: cls("settings-note") + " " + cls("settings-wide") },
              "\u4ECE\u5DF2\u6709\u4F1A\u8BDD\u8BF7\u5916\u63F4\u65F6\uFF0C\u539F\u4F1A\u8BDD\u7559\u5728\u7B2C\u4E00\u7A97\u3002\u624B\u52A8\u6253\u5F00\u4F1A\u6CBF\u7528\u4E0A\u6B21\u9009\u7684\u7A97\u6570\u3002"
            )
          ),
          editingTaskPreset && section(
            "\u9884\u8BBE\u7F16\u8F91",
            h(
              "div",
              { className: cls("settings-preset-toolbar") },
              edited && h("label", null, "\u7F16\u8F91\u9884\u8BBE", select("\u7F16\u8F91\u9884\u8BBE", edited.id, setEditedPresetId, presetOptions, working)),
              button2("\u65B0\u589E\u9884\u8BBE", () => addPreset(draft), { disabled: working }),
              edited && button2("\u590D\u5236\u9884\u8BBE", () => addPreset(draft, edited), { disabled: working }),
              edited && button2(
                "\u5220\u9664\u9884\u8BBE",
                () => deletePreset(draft, edited),
                { disabled: working, title: "\u5220\u9664\u9884\u8BBE\u914D\u7F6E\uFF0C\u4FDD\u7559\u5DF2\u521B\u5EFA\u7684\u4F1A\u8BDD" }
              )
            ),
            edited && h(
              "div",
              { className: cls("settings-preset") },
              row("\u9884\u8BBE\u540D\u79F0", input("\u9884\u8BBE\u540D\u79F0", edited.name, (name) => patchPreset(edited.id, { name }), { disabled: working })),
              row("\u7A97\u53E3\u603B\u6570", select(
                "\u9884\u8BBE\u7A97\u53E3\u6570\u91CF",
                String(edited.slots.length),
                (value) => patchPreset(edited.id, { slots: Array.from(
                  { length: Number(value) },
                  (_, index) => edited.slots[index] ?? blankSlot(index, prepare?.source.model)
                ) }),
                [1, 2, 3, 4, 5].map((count) => option(String(count), `${count + 1} \u4E2A\uFF0C\u542B\u4E3B\u7EBF`)),
                working
              )),
              ...edited.slots.map((slot, index) => slotFields(slot, index, (change) => patchPreset(
                edited.id,
                { slots: edited.slots.map((entry, position) => index === position ? { ...entry, ...change } : entry) }
              ), false, true)),
              row("\u9A8C\u6536\u547D\u4EE4\uFF08\u53EF\u9009\uFF09", input(
                "\u9884\u8BBE\u9A8C\u6536\u547D\u4EE4",
                edited.testCommand ?? "",
                (value) => patchPreset(edited.id, { testCommand: value }),
                { disabled: working }
              ))
            )
          )
        );
      }
      function worktreeSettings() {
        const prefix = worktree.branchPrefix.trim();
        const example = prefix && prefix + (prefix.endsWith("/") ? "" : "-") + "5f8a2c-1";
        return [
          section(
            "\u5B58\u653E\u4F4D\u7F6E",
            row("\u5DE5\u4F5C\u6811\u4F4D\u7F6E", select(
              "\u5DE5\u4F5C\u6811\u4F4D\u7F6E",
              worktree.location,
              (value) => worktreeChange({ location: value }),
              [option("managed", "\u63D2\u4EF6\u7BA1\u7406\u76EE\u5F55"), option("adjacent", "\u9879\u76EE\u540C\u7EA7\u76EE\u5F55"), option("custom", "\u81EA\u5B9A\u4E49\u76EE\u5F55")],
              working
            )),
            worktree.location === "custom" && directoryField(
              "\u5DE5\u4F5C\u6811\u76EE\u5F55",
              worktree.directory ?? "",
              (directory) => worktreeChange({ directory })
            ),
            h(
              "p",
              { className: cls("settings-note") },
              "\u4F4D\u7F6E\u548C\u547D\u540D\u7528\u4E8E\u65B0\u5EFA\u5DE5\u4F5C\u53F0\uFF0C\u5DF2\u6709\u5DE5\u4F5C\u53F0\u7EE7\u7EED\u6CBF\u7528\u539F\u914D\u7F6E\u3002"
            )
          ),
          section(
            "\u547D\u540D\u89C4\u5219",
            row("Git \u5206\u652F\u524D\u7F00", input(
              "Git \u5206\u652F\u524D\u7F00",
              worktree.branchPrefix,
              (branchPrefix) => worktreeChange({ branchPrefix }),
              { disabled: working, spellCheck: false }
            )),
            example && h("small", { className: cls("settings-note") }, "\u5206\u652F\u540D\u793A\u4F8B ", h("code", null, example)),
            h(
              "details",
              {
                open: worktreeNamingOpen,
                className: cls("settings-wide"),
                onToggle: (event) => setWorktreeNamingOpen(event.currentTarget.open)
              },
              h("summary", null, "\u81EA\u5B9A\u4E49\u547D\u540D"),
              row(
                "\u76EE\u5F55\u540D\u79F0\u6A21\u677F",
                input(
                  "\u76EE\u5F55\u540D\u79F0\u6A21\u677F",
                  worktree.nameTemplate,
                  (nameTemplate) => worktreeChange({ nameTemplate }),
                  { disabled: working, spellCheck: false }
                ),
                "{project}\u3001{window}\u3001{date}\u3002\u81EA\u52A8\u8FFD\u52A0\u552F\u4E00\u540E\u7F00\u3002"
              )
            ),
            h(
              "div",
              { className: cls("settings-wide") },
              button2(
                "\u6062\u590D\u9ED8\u8BA4",
                () => {
                  patchSettings({ worktree: { ...defaultWorktreePreferences } });
                  setDirectoryCheck(null);
                },
                { disabled: working }
              )
            )
          ),
          ...!explicitWorkbenchActions ? collaborationSettings() : []
        ];
      }
      function collaborationSettings() {
        return [
          section(
            "\u91C7\u7EB3\u7ED3\u679C\u540E",
            h(
              "div",
              { className: cls("settings-checks") + " " + cls("settings-wide") },
              checkbox("\u91C7\u7EB3\u540E\u53D6\u6D88\u5176\u4ED6\u7A97\u53E3\u7684\u5F85\u53D1\u5E7F\u64AD", draft.stopOthersOnSelect, (stopOthersOnSelect) => patchSettings({ stopOthersOnSelect }))
            ),
            h("small", { className: cls("settings-note") + " " + cls("settings-wide") }, "\u5DF2\u5F00\u59CB\u7684\u8F6E\u6B21\u4F1A\u7EE7\u7EED\u8FD0\u884C\u3002")
          ),
          section(
            "\u5DE5\u4F5C\u6811\u6E05\u7406",
            checkbox("\u5B8C\u6210\u540E\u63D0\u9192\u6E05\u7406\u672A\u91C7\u7EB3\u7684\u5DE5\u4F5C\u6811", preferences.remindWorktreeCleanup, (remindWorktreeCleanup) => patchSettings({ remindWorktreeCleanup })),
            h(
              "small",
              { className: cls("settings-note") + " " + cls("settings-wide") },
              "\u672A\u91C7\u7EB3\u7684\u5DE5\u4F5C\u6811\u9ED8\u8BA4\u4FDD\u7559\uFF0C\u5220\u9664\u524D\u9700\u786E\u8BA4\u3002"
            )
          )
        ];
      }
      const pages = {
        workbench: workbenchSettings,
        agent: agentSettings,
        worktree: worktreeSettings,
        web: () => section("\u5E38\u7528\u7F51\u7AD9", h(
          "div",
          { className: cls("settings-wide") },
          h(WebChatSitesEditor, { value: settingsSites, onChange: (sites) => {
            setSettingsSites(sites);
            setWebsiteError("");
            setDiscardSettings(false);
          } })
        ))
      };
      const websitePage = settingsPage === "web";
      const saveError = websitePage ? websiteError : settingsError;
      return h(
        SettingsOverlay,
        { onClose: closeSettings },
        h(
          "section",
          { className: cls("settings"), "aria-label": "\u5BF9\u6BD4\u8BBE\u7F6E" },
          h(
            "header",
            { className: cls("settings-heading") },
            h("h2", null, "\u8BF7\u5916\u63F4\u8BBE\u7F6E"),
            iconButton("\u5173\u95ED\u8BBE\u7F6E", closeSettings, toolIcon("m6 6 12 12M18 6 6 18"), { disabled: working })
          ),
          h(
            "div",
            { className: cls("settings-body") },
            h(
              "nav",
              { className: cls("settings-navigation"), "aria-label": "\u8BBE\u7F6E\u5206\u7C7B" },
              ...settingsTabs.map(([id, label]) => button2(label, () => {
                setSettingsPage(id);
                setDiscardSettings(false);
              }, {
                key: id,
                disabled: working,
                "aria-current": settingsPage === id ? "page" : void 0
              }))
            ),
            h("div", { key: settingsPage, className: cls("settings-fields") }, pages[settingsPage]())
          ),
          h(
            "div",
            { className: cls("settings-actions") },
            saveError && h("span", { className: mp("alert"), role: "alert" }, saveError),
            discardSettings && h("span", { role: "alert" }, "\u6709\u672A\u4FDD\u5B58\u7684\u4FEE\u6539\u3002"),
            discardSettings ? button2("\u653E\u5F03\u4FEE\u6539", () => setSettingsDraft(null), { disabled: working }) : button2("\u53D6\u6D88", closeSettings, { disabled: working }),
            discardSettings && button2("\u7EE7\u7EED\u7F16\u8F91", () => setDiscardSettings(false), { disabled: working }),
            button2(
              websitePage ? "\u4FDD\u5B58\u7F51\u7AD9" : working ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58\u8BBE\u7F6E",
              () => websitePage ? saveWebsiteSettings(draft) : saveSettings(draft),
              { disabled: working, className: mp("button") + " " + mp("button--primary") }
            )
          )
        )
      );
    }
    function paneViewButton(id, title) {
      if (!currentRun || (focusedView ? otherPaneCount === 0 : expandedPaneCount <= 1)) return null;
      const label = focusedView ? "\u8FD8\u539F\u7A97\u53E3" : "\u6700\u5927\u5316\u7A97\u53E3";
      return iconButton(`${label} \xB7 ${title}`, () => {
        if (busy.current) return;
        if (focusedView) restoreWindowLayout(!activePaneInLayout);
        else {
          setFocused(id);
          setLayout("single");
        }
      }, maximizeIcon(focusedView), { title: label, disabled: working, "data-pane-view-toggle": true });
    }
    const compactPaneDecisions = /* @__PURE__ */ new Map([
      [continueHere(), "\u7EE7\u7EED"],
      [bringBackToMainline(), "\u5E26\u56DE"],
      ["\u5E26\u56DE\u539F\u5BF9\u8BDD", "\u5E26\u56DE"],
      ["\u91CD\u5EFA\u5DE5\u4F5C\u6811", "\u91CD\u5EFA"],
      ["\u91C7\u7EB3\u6B64\u7A97\u53E3", "\u91C7\u7EB3"],
      ["\u56DE\u5230\u4E3B\u7EBF\u7EE7\u7EED", "\u56DE\u4E3B\u7EBF"],
      ["\u4FDD\u7559\u4E3B\u7EBF", "\u4FDD\u7559"]
    ]);
    function paneDecisionText(label) {
      return h(
        "span",
        null,
        h("span", { className: cls("pane-decision-full") }, label),
        h("span", { className: cls("pane-decision-short"), "aria-hidden": true }, compactPaneDecisions.get(label) ?? label)
      );
    }
    function mainlinePane() {
      return h(
        "article",
        {
          key: mainlineId,
          "aria-label": mainlineLabel(),
          tabIndex: -1,
          className: mp("pane"),
          hidden: Boolean(currentRun && layout === "single" && activePaneId !== mainlineId),
          ...paneInteraction(mainlineId, () => setFocused(mainlineId)),
          ref: (element) => {
            if (element) panes.current.set(mainlineId, element);
            else panes.current.delete(mainlineId);
          }
        },
        h(
          "header",
          { className: mp("pane-header") },
          h("h2", { className: mp("pane-title"), title: sourceTitle || mainline?.title || sourceLabel }, mainlineLabel()),
          mainlineSelected && h("span", { className: cls("adopted") }, "\u5DF2\u4FDD\u7559"),
          h(ComparisonWorktreeControl, {
            key: sourceSessionId,
            id: "mainline-" + sourceSessionId,
            title: mainlineLabel(),
            cwd: mainline?.cwd ?? prepare?.source.cwd ?? currentRun?.sourceCwd,
            kind: "mainline",
            branch: mainline ? mainline.branch : prepare?.source.branch,
            gitStatus: gitStatusFor(sourceSessionId),
            projectDirectory: currentRun?.sourceCwd,
            currentAllowed: true,
            busy: working,
            readOptions: currentRun ? readProjectWorktrees : void 0,
            readOptionsScope: currentRun?.id,
            onCreate: currentRun && !workbenchReadOnly && !currentRun.dismissedAt ? createProjectWorktree : void 0,
            onDelete: currentRun && !workbenchReadOnly ? previewWorktreeDeletion : void 0,
            unconfirmed: mainline?.phase === "unavailable",
            onSettings: () => openSettings("worktree")
          }),
          h(
            "div",
            { className: cls("pane-actions") },
            sourceStatus && h("span", { role: "status", className: cls("pane-status"), "data-phase": sourcePhase }, sourceStatus),
            h(ChildTasks, { tasks: mainline?.children ?? prepare?.source.children ?? [], known: mainline?.childrenKnown ?? prepare?.source.childrenKnown }),
            paneViewButton(mainlineId, mainlineLabel())
          )
        ),
        tab === "conversation" && (resultStatus || taskCleanupRetry) && h(
          "p",
          { className: cls("mainline-notice"), role: "status" },
          resultStatus || "\u91C7\u7EB3\u7684\u7ED3\u679C\u5DF2\u5E26\u56DE\u4E3B\u7EBF\uFF0C\u672A\u9009\u7A97\u53E3\u5C1A\u672A\u5220\u5B8C\u3002",
          taskCleanupRetry?.target.runId === runId && dialogButton("\u91CD\u8BD5\u5220\u9664", () => confirmTaskAdoption(taskCleanupRetry, true), working)
        ),
        tab === "conversation" && applicationStatus(sourceSessionId),
        h(
          "div",
          { className: mp("conversation") },
          h(NativeConversation, {
            sessionId: sourceSessionId,
            SessionProvider,
            renderFactorySlot,
            fallback: button("\u6253\u5F00\u539F\u5BF9\u8BDD", onExit),
            historyOnly: workbenchReadOnly,
            onReady: workbenchReadOnly ? void 0 : onApplicationDraftReady(sourceSessionId)
          })
        )
      );
    }
    const selectedBatch = broadcastId === null ? recentBatch : batches.find((batch) => batch.id === broadcastId);
    const missingBatch = Boolean(broadcastId && !selectedBatch);
    const resultTitle = selectedBatch ? selectedBatch.question || "\u9644\u4EF6\u5E7F\u64AD" : missingBatch ? "\u627E\u4E0D\u5230\u8FD9\u8F6E\u5E7F\u64AD" : "\u5404\u7A97\u53E3\u6700\u65B0\u7ED3\u679C";
    const batchMainlineResult = mainlineResults.find((result) => result.id === selectedBatch?.mainlineResultId);
    const displayedMainline = selectedBatch ? batchMainlineResult : mainlineResult;
    const resultRows = tab === "results" && !missingBatch ? (currentRun?.routes ?? []).flatMap((route) => {
      const isNativeMainline = route.id === nativeMainlineRoute?.id;
      const batchDispatch = selectedBatch?.dispatches.get(route.id);
      if (route.detachedAt && !batchDispatch && !(supportsEndCleanup && currentRun?.dismissedAt && route.purgedBranchRemoved)) return [];
      const evidence = resultVersions(route);
      if (isNativeMainline) {
        const sourceEvidence = mainlineResults.filter((result) => !evidence.some((entry) => entry.result.id === result.id)).map((result) => ({ sessionId: route.sessionId, cwd: route.cwd, result }));
        evidence.push(...sourceEvidence);
        evidence.sort((a, b) => b.result.createdAt.localeCompare(a.result.createdAt));
      }
      const mainlineReference = isNativeMainline && selectedBatch && !batchDispatch && batchMainlineResult;
      const displayedResultId = (batchDispatch?.result ?? batchDispatch?.pendingReply)?.id ?? (mainlineReference ? mainlineReference.id : void 0);
      const version = selectedBatch ? evidence.find((entry) => entry.result.id === displayedResultId) : evidence.find((entry) => entry.result.id === versions[route.id]) ?? evidence[0];
      const currentProgress = !selectedBatch && !versions[route.id] && !route.dispatches.at(-1)?.pendingReply && busyRoutes.has(route.phase);
      const displayedPhase = currentProgress ? route.phase : version?.result.status ?? batchDispatch?.phase ?? (selectedBatch ? void 0 : route.phase);
      return [{ route, isNativeMainline, batchDispatch, evidence, mainlineReference, version, currentProgress, displayedPhase }];
    }) : [];
    function openBroadcastResults(id) {
      if (toolsMenu.current) toolsMenu.current.open = false;
      setBroadcastHistoryOpen(false);
      setBroadcastAttention((previous) => previous === id ? void 0 : previous);
      setBroadcastId(id);
      setApplication(null);
      setAdopting(null);
      setRetryAttachmentTarget(void 0);
      setTab("results");
    }
    let compare;
    if (tab === "conversation" && composerAvailable && !composerCollapsed) {
      if (recentBatch && recentBatch.comparableCount >= 2) {
        compare = { scope: "round", onClick: () => openBroadcastResults(recentBatch.id) };
      } else {
        const windowsWithResults = openRoutes.filter((route) => hasComparableResult(route.result) || route === nativeMainlineRoute && mainlineResults.some(hasComparableResult) || resultVersions(route).some(({ result }) => hasComparableResult(result)));
        if (windowsWithResults.length + Number(hasMainline && mainlineResults.some(hasComparableResult)) >= 2) {
          compare = { scope: "latest", onClick() {
            setVersions({});
            openBroadcastResults("");
          } };
        }
      }
    }
    function broadcastHistoryDialog() {
      if (!broadcastHistoryOpen) return null;
      const close = () => setBroadcastHistoryOpen(false);
      return h(
        SelectionDialog,
        { title: "\u5E7F\u64AD\u8BB0\u5F55", onClose: close },
        h(
          "div",
          { className: cls("selection-content") },
          h("header", { className: cls("dialog-header") }, h("h2", null, "\u5E7F\u64AD\u8BB0\u5F55")),
          h(
            "div",
            { className: cls("dialog-body") },
            h("ul", { className: cls("broadcast-history") }, ...batches.map((batch) => {
              const title = batch.question || "\u9644\u4EF6\u5E7F\u64AD";
              const action = batch.comparableCount >= 2 ? "\u5BF9\u6BD4\u672C\u8F6E" : "\u67E5\u770B\u672C\u8F6E";
              return h(
                "li",
                { key: batch.id },
                h(
                  "div",
                  null,
                  h("p", null, title),
                  h(
                    "time",
                    { dateTime: batch.createdAt, className: cls("muted") },
                    new Date(batch.createdAt).toLocaleString(),
                    ` \xB7 ${batch.comparableCount} \u4E2A\u7A97\u53E3\u6709\u7ED3\u679C`
                  )
                ),
                button(action, () => openBroadcastResults(batch.id), { "aria-label": `${action} \xB7 ${title}` })
              );
            }))
          ),
          h("footer", { className: cls("dialog-footer") }, button("\u5173\u95ED", close))
        )
      );
    }
    function cancelApplicationPreviewRead() {
      const controller = applicationPreviewRead.current;
      applicationPreviewRead.current = null;
      controller?.abort();
    }
    function closeApplicationReview() {
      if (busy.current && !applicationPreviewRead.current) return;
      cancelApplicationPreviewRead();
      setApplication(null);
      applicationTrigger.current?.focus?.({ preventScroll: true });
    }
    function applicationReview() {
      const review = application;
      if (!review || review.target.runId !== currentRun?.id) return null;
      const route = currentRun.routes.find((item) => item.id === review.target.routeId);
      if (!route) return null;
      const preview = review.preview;
      const closeDisabled = working && !review.loading;
      const targetChanged = applicationDestination?.sessionId !== review.targetSessionId;
      return h(
        "section",
        {
          className: cls("application-review"),
          "aria-label": "\u5E94\u7528\u9884\u89C8",
          onKeyDown: (event) => {
            if (event.key === "Escape" && !closeDisabled) {
              event.stopPropagation();
              closeApplicationReview();
            }
          }
        },
        h(
          "header",
          { className: cls("application-heading") },
          h("h3", { ref: applicationHeading, tabIndex: -1 }, standalone ? `\u5E26\u56DE${applicationLabel}\u7684\u9884\u89C8` : "\u5E26\u56DE\u4E3B\u7EBF\u9884\u89C8"),
          iconButton("\u5173\u95ED\u9884\u89C8", closeApplicationReview, toolIcon("M6 6l12 12M18 6L6 18"), { disabled: closeDisabled })
        ),
        review.loading && h("p", { role: "status" }, "\u6B63\u5728\u68C0\u67E5 Git \u6539\u52A8\u2026"),
        review.error && h("p", { role: "alert" }, review.error),
        preview && h(
          "div",
          { className: cls("application-meta") },
          h("span", null, route.title, ` \u2192 ${applicationLabel}`),
          preview.targetBranch && h("span", null, "\u5206\u652F ", h("code", null, preview.targetBranch)),
          h("code", { title: standalone ? `${applicationLabel}\u7684\u76EE\u5F55` : "\u4E3B\u7EBF\u76EE\u5F55" }, preview.targetCwd)
        ),
        preview && preview.files.length > 0 && h(
          "ul",
          null,
          ...preview.files.map((path) => h("li", { key: path }, h("code", null, path)))
        ),
        preview?.patch && h("pre", { tabIndex: 0, "aria-label": "\u5C06\u5E94\u7528\u7684\u6587\u4EF6\u5DEE\u5F02" }, preview.patch),
        preview?.truncated && h("p", null, "\u5DEE\u5F02\u9884\u89C8\u5DF2\u622A\u65AD\u3002"),
        (targetChanged || preview?.reason) && h(
          "p",
          { role: "status" },
          targetChanged ? "\u76EE\u6807\u4F1A\u8BDD\u6216\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002" : preview?.reason
        ),
        !targetChanged && preview?.canApply && h(
          "p",
          { className: cls("muted") },
          `\u786E\u8BA4\u540E\u5199\u5165\u8FD9\u4E9B\u6587\u4EF6\uFF0C\u56DE${applicationLabel}\u91CD\u65B0\u6D4B\u8BD5\u3002\u6682\u5B58\u548C\u63D0\u4EA4\u7531\u4F60\u51B3\u5B9A\u3002`
        ),
        h(
          "div",
          { className: mp("actions") },
          review.error && button("\u91CD\u8BD5", () => previewApplication(review.target, true), { disabled: working || !applicationDestination }),
          preview && button(`\u786E\u8BA4\u5E26\u56DE${applicationLabel}`, () => applyApplication(review), {
            className: mp("button") + " " + mp("button--primary"),
            disabled: working || targetChanged || !preview.canApply || !preview.fingerprint
          }),
          button("\u53D6\u6D88", closeApplicationReview, { disabled: closeDisabled })
        )
      );
    }
    function focusLayoutConfirm() {
      const doc = globalThis.document;
      const element = doc?.querySelector?.(".dsh-comparison__layout-confirm");
      if (!element) return;
      element.scrollIntoView?.({ block: "nearest" });
      element.querySelector?.("button")?.focus?.({ preventScroll: true });
    }
    function nextStepBar() {
      if (!currentRun || workbenchReadOnly) return null;
      if (selectedBatch) {
        const waiting = [...selectedBatch.dispatches.values()].filter((dispatch) => !dispatch.result && !dispatch.pendingReply && busyRoutes.has(dispatch.phase)).length;
        if (waiting) {
          return h(
            "div",
            { className: cls("next-step"), role: "status" },
            `${selectedBatch.comparableCount} \u4E2A\u7A97\u53E3\u6709\u7ED3\u679C\uFF0C${waiting} \u4E2A\u7A97\u53E3\u7B49\u5F85\u56DE\u590D\u3002`
          );
        }
      }
      const step = nextStepHint(currentRun, { merge: Boolean(adopted && mergeableRoutes.includes(adopted)), cleanup: Boolean(canPreviewCleanup), integration: allMergeIds.length >= 2 });
      if (!step || step.kind === "dismissed") return null;
      if (step.kind === "running" && resultRows.some((row) => row.version?.pending)) return null;
      if (selectedBatch && step.kind !== "merge" && step.kind !== "cleanup") return null;
      const actions = [];
      if (step.kind === "confirm-layout") {
        actions.push(button("\u53BB\u786E\u8BA4\u5E03\u5C40", focusLayoutConfirm, { className: mp("button") + " " + mp("button--primary") }));
      } else if (step.kind === "cleanup") {
        actions.push(button("\u6E05\u7406\u5DE5\u4F5C\u6811", () => previewCleanup(), {
          disabled: working,
          className: mp("button") + " " + mp("button--primary")
        }));
      } else if (step.kind === "merge" && adopted) {
        actions.push(button("\u5408\u5165\u4E3B\u7EBF\u2026", () => openIntegration(adopted), {
          disabled: working,
          className: mp("button") + " " + mp("button--primary")
        }));
      }
      return h(
        "div",
        { className: cls("next-step"), "data-kind": step.kind, role: "status" },
        h("span", { className: cls("next-step-text") }, step.text),
        actions.length > 0 && h("span", { className: cls("next-step-action") }, ...actions)
      );
    }
    function diffMatrix() {
      const columns = resultRows.filter(({ route, batchDispatch }) => selectedBatch ? Boolean(batchDispatch) : !route.cleanedAt).map(({ route, isNativeMainline, version }) => ({
        id: route.id,
        title: isNativeMainline ? mainlineLabel() : route.title,
        diff: version?.result.roundDiff
      }));
      if (columns.length < 2) return null;
      const paths = [...new Set(columns.flatMap((column) => column.diff?.files ?? []))].sort();
      if (!paths.length) return null;
      return h(
        "details",
        { className: cls("diff-matrix") },
        h("summary", null, `\u6539\u52A8\u5BF9\u7167 \xB7 ${columns.length} \u4E2A\u7A97\u53E3 \xB7 ${paths.length} \u4E2A\u6587\u4EF6`),
        h(
          "div",
          {
            className: cls("diff-matrix-table"),
            role: "table",
            "aria-label": "\u5404\u7A97\u53E3\u6539\u52A8\u5BF9\u7167",
            style: { "--diff-matrix-columns": "minmax(140px, 1.4fr) repeat(" + columns.length + ", minmax(64px, .6fr))" }
          },
          h(
            "div",
            { className: cls("diff-matrix-row") + " " + cls("diff-matrix-head"), role: "row" },
            h("span", { role: "columnheader" }, "\u6587\u4EF6"),
            ...columns.map((column) => h("span", { role: "columnheader", key: column.id, title: column.title }, column.title))
          ),
          ...paths.map((path) => h(
            "div",
            { className: cls("diff-matrix-row"), role: "row", key: path },
            h("code", { role: "cell", className: cls("diff-matrix-path"), title: path }, path),
            ...columns.map((column) => h("span", {
              role: "cell",
              key: column.id,
              className: cls("diff-matrix-cell"),
              "data-changed": column.diff?.files?.includes(path) || void 0
            }, roundChangeCell(column.diff, path)))
          ))
        )
      );
    }
    function mainlineCard() {
      if (!mainline || nativeMainlineRoute || missingBatch) return null;
      const phase = selectedBatch ? displayedMainline?.status : mainline.phase;
      return h(
        "article",
        {
          className: cls("result-card"),
          key: mainlineId,
          "aria-label": "\u4E3B\u7EBF\u7684\u7ED3\u679C",
          "data-selected": mainlineSelected || void 0
        },
        h(
          "header",
          { className: cls("result-card-heading") },
          h("h3", { title: sourceTitle || mainline.title || sourceLabel }, selectedBatch ? "\u4E3B\u7EBF\u53C2\u8003" : mainlineLabel()),
          mainlineSelected && h("span", { className: cls("adopted") }, "\u5DF2\u4FDD\u7559")
        ),
        h(
          "div",
          { className: cls("result-meta") },
          h("span", { className: cls("result-model") }, displayedMainline?.model || mainline.model && modelLabel(mainline.model)),
          phase && h("span", { className: cls("result-status"), "data-phase": phase }, mainlineStatus[phase])
        ),
        h(ChildTasks, { tasks: mainline.children, known: mainline.childrenKnown }),
        mainline.phase === "unavailable" && mainline.note && h("p", { className: cls("muted") }, mainline.note),
        !selectedBatch && mainlineResults.length > 1 && mainlineResult && select(
          "\u4E3B\u7EBF\u7684\u7ED3\u679C\u7248\u672C",
          mainlineResult.id,
          (id) => setVersions((previous) => ({ ...previous, [mainlineId]: id })),
          mainlineResults.map((result) => option(result.id, `${new Date(result.createdAt).toLocaleString()} \xB7 ${mainlineStatus[result.status]}`)),
          working
        ),
        displayedMainline && h(ResultOverview, { result: displayedMainline }),
        displayedMainline ? h(EvidenceCard, { latest: mainline.result, result: displayedMainline, collapseReply: Boolean(selectedBatch) }) : h("p", { className: cls("muted") + " " + cls("result-empty") }, selectedBatch ? "\u672C\u8F6E\u6CA1\u6709\u4E3B\u7EBF\u53C2\u8003" : mainline.phase === "running" || mainline.phase === "queued" ? "\u7B49\u5F85\u4E3B\u7EBF\u7ED3\u679C" : "\u672C\u6B21\u6682\u65E0\u4E3B\u7EBF\u7ED3\u679C"),
        h(
          "div",
          { className: mp("actions") + " " + cls("result-decision") },
          button(
            workbenchReadOnly ? "\u67E5\u770B\u4E3B\u7EBF" : mainlineSelected || currentRun?.dismissedAt ? "\u56DE\u5230\u4E3B\u7EBF\u7EE7\u7EED" : "\u4FDD\u7559\u4E3B\u7EBF",
            workbenchReadOnly || mainlineSelected || currentRun?.dismissedAt ? () => openMainline(true) : keepMainline,
            { disabled: working || mainline.phase === "unavailable", className: mp("button") + " " + mp("button--primary") }
          ),
          !workbenchReadOnly && mainlineSelected && button("\u64A4\u9500\u4FDD\u7559", unselect, { disabled: working })
        )
      );
    }
    function openHistory(entry, continueRoute = false) {
      if (standalone || entry.sourceSessionId === sourceSessionId) {
        switchRun(entry.id, continueRoute, true);
        if (entry.dismissedAt) setTab("results");
      } else onOpen(entry.sourceSessionId, entry.id, continueRoute);
    }
    function openGroup(group) {
      if (busy.current) return;
      autoOpen.current = false;
      if (group.id === currentRun?.id) {
        setHistoryOpen(false);
        return;
      }
      if (standalone ? group.entry === "standalone" : group.entry === "task" && group.sourceSessionId === sourceSessionId) {
        switchRun(group.id, false, true);
        if (group.dismissedAt) setTab("results");
      } else {
        setHistoryOpen(false);
        onOpenGroup?.(group);
      }
    }
    async function renameGroup(id, title) {
      const renamed = await call("workbench.rename", { runId: id, title });
      if (renamed.id !== id) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u540C\u7684\u5DE5\u4F5C\u53F0\u3002");
      updateGroupLists((groups2) => groups2.map((group) => group.id === id ? renamed : group));
    }
    function updateGroupLists(update) {
      setGroupLists((previous) => {
        const next = { ...previous };
        for (const filter of ["active", "archived", "all"]) {
          const list = previous[filter];
          if (list?.status === "ready") next[filter] = { ...list, groups: update(list.groups, filter) };
        }
        return next;
      });
    }
    async function setGroupArchived(group, archived) {
      const result = await call(
        archived ? "workbench.archive" : "workbench.unarchive",
        { runId: group.id }
      );
      if (result?.id !== group.id || (archived ? typeof result.archivedAt !== "string" || !result.archivedAt : result.archivedAt !== void 0)) {
        throw new Error(archived ? "\u5BBF\u4E3B\u672A\u786E\u8BA4\u5F52\u6863\u5DE5\u4F5C\u53F0\u3002" : "\u5BBF\u4E3B\u672A\u786E\u8BA4\u6062\u590D\u5DE5\u4F5C\u53F0\u3002");
      }
      updateGroupLists((groups2, filter) => filter === "all" || filter === "archived" === archived ? groups2.map((item) => item.id === group.id ? { ...item, archivedAt: result.archivedAt } : item) : groups2.filter((item) => item.id !== group.id));
      if (group.id === runId) {
        requestVersion.current++;
        setRun((previous) => previous?.id === group.id ? { ...previous, archivedAt: result.archivedAt } : previous);
      }
      if (G.dispatchEvent && G.addEventListener) G.dispatchEvent(new G.Event(WORKBENCHES_CHANGED_EVENT));
      else refreshGroupLists();
      if (archived && result.archivedAt) onWorkbenchArchived?.(group, result.archivedAt);
    }
    function toggleHistory() {
      setSettingsDraft(null);
      setProjectOpen(false);
      setHistoryOpen((previous) => !previous);
    }
    function reloadGroups() {
      setGroupLists({});
      setGroupRevision((previous) => previous + 1);
    }
    const closeToolsMenu = () => {
      const menu = toolsMenu.current;
      if (!menu?.open) return;
      menu.open = false;
      menu.querySelector("summary")?.focus({ preventScroll: true });
    };
    const toolActions = [];
    if (currentRun && tab === "conversation") toolActions.push({ label: "\u5404\u7A97\u53E3\u6700\u65B0\u7ED3\u679C", run: () => openBroadcastResults("") });
    if (currentRun && tab === "conversation" && recentBatch && (!composerAvailable || composerCollapsed)) {
      toolActions.push({ label: "\u5E7F\u64AD\u8BB0\u5F55", run: () => setBroadcastHistoryOpen(true) });
    }
    if (canPreviewCleanup) toolActions.push({ label: "\u6E05\u7406\u5DE5\u4F5C\u6811", dialog: true, disabled: working, run: () => {
      closeToolsMenu();
      previewCleanup();
    } });
    if (onOrdinary) toolActions.push({ label: "\u666E\u901A\u5BF9\u8BDD\u7A97\u53E3", run: onOrdinary });
    if (currentRun && !workbenchReadOnly && !currentRun.selection && !currentRun.dismissedAt) {
      toolActions.push({
        label: endComparisonLabel,
        dialog: supportsEndCleanup,
        run: requestEndComparison,
        disabled: working || broadcasting || currentRun.phase === "waiting_source" || currentRun.phase === "preparing"
      });
    }
    const toolsMenuFallback = toolActions.length > 0 && h(
      "details",
      { className: cls("more-tools"), ref: toolsMenu },
      h(
        "summary",
        { className: mp("button") + " " + mp("button--icon"), title: "\u66F4\u591A\u64CD\u4F5C", "aria-label": "\u66F4\u591A\u64CD\u4F5C" },
        toolIcon("M5 12h.01M12 12h.01M19 12h.01")
      ),
      h("div", { className: mp("popover") }, ...toolActions.map((action) => button(action.label, action.run, {
        key: action.label,
        disabled: action.disabled,
        "aria-label": action.label,
        "aria-haspopup": action.dialog ? "dialog" : void 0,
        className: mp("button") + " " + mp("popover-action")
      })))
    );
    const toolsTrigger = toolsMenuFallback && (renderToolsTrigger?.(toolActions, "\u66F4\u591A\u64CD\u4F5C", toolsMenuFallback) || toolsMenuFallback);
    return h(
      "section",
      {
        className: "dsh-multipane dsh-comparison",
        "aria-label": "\u8BF7\u5916\u63F4\u5DE5\u4F5C\u53F0",
        onKeyDownCapture: (event) => {
          if (event.key !== "Tab") return;
          tabNavigation.current = true;
          setTimeout(() => {
            tabNavigation.current = false;
          }, 0);
        },
        "data-source-session-id": sourceSessionId || void 0,
        "data-comparison-entry": intent.entry,
        "data-comparison-run": runId || void 0,
        "data-maximized": maximized ? "true" : void 0,
        "data-view": tab
      },
      h(
        "header",
        { className: mp("header") },
        h(
          "div",
          { className: mp("header-leading") },
          h("h1", { className: mp("title"), ref: workbenchHeading, tabIndex: -1 }, currentGroup ? button(currentGroup.title, toggleHistory, {
            className: cls("group-title"),
            title: currentGroup.title,
            "aria-expanded": historyOpen,
            disabled: working
          }) : localizeLabel(BRAND_NAME)),
          currentRun?.archivedAt && h("span", { className: cls("muted"), title: "\u6062\u590D\u5DE5\u4F5C\u53F0\u540E\u53EF\u7EE7\u7EED\u64CD\u4F5C" }, "\u5DF2\u5F52\u6863"),
          currentRun && tab === "conversation" && (standalone || expandedPaneCount > 1 || canManageWindows || showDetachedWindows) && h(
            "div",
            { className: cls("window-controls") },
            h(
              "div",
              { role: "group", "aria-label": "\u7A97\u53E3\u5E03\u5C40", className: mp("layout") },
              ...PRESETS.map((preset) => iconButton(preset.id === "single" ? "\u5355\u7A97\u53E3\u5E03\u5C40" : `${preset.label}\u5E03\u5C40`, () => switchLayout(preset), layoutIcon(h, preset.id), {
                key: preset.id,
                "data-layout-preset": preset.id,
                "aria-pressed": multiplePreset.id === preset.id && expandedPaneCount === preset.count,
                disabled: working || workbenchReadOnly || !canManageWindows
              }))
            )
          ),
          projectControl(),
          currentRun && tab === "conversation" && showDetachedWindows && h(
            "details",
            {
              ref: detachedMenu,
              className: cls("more-tools") + " " + cls("detached-windows")
            },
            h(
              "summary",
              { className: mp("button"), "aria-label": "\u5DF2\u79FB\u51FA\u7684\u4F1A\u8BDD" },
              h("span", null, `\u5DF2\u79FB\u51FA ${detachedRoutes.length}`),
              detachedActiveCount > 0 && h("span", { className: cls("detached-running"), title: "\u4ECD\u5728\u540E\u53F0\u8FD0\u884C" }, `\u8FD0\u884C\u4E2D ${detachedActiveCount}`),
              toolIcon("m7 10 5 5 5-5")
            ),
            h(
              "div",
              { className: mp("popover") + " " + cls("detached-menu") },
              h("p", { className: cls("muted") + " " + cls("detached-hint") }, "\u79FB\u51FA\u7684\u7A97\u53E3\u9000\u51FA\u5E7F\u64AD\uFF0C\u8FD0\u884C\u4E2D\u7684\u4F1A\u8BDD\u4F1A\u7EE7\u7EED\u3002"),
              h("ul", { className: cls("detached-list") }, ...detachedRoutes.map((route) => {
                const status = route.releasedWorktree ? "\u5DE5\u4F5C\u6811\u5DF2\u5220\u9664" : route.cleanedAt ? unavailableWorktree : plainLabels[plainRoutePhase(route.phase)];
                return h(
                  "li",
                  { key: route.id, "data-phase": plainRoutePhase(route.phase) },
                  h("span", { className: cls("detached-title"), title: route.title }, route.title),
                  h("span", { className: cls("detached-status") + " " + cls("muted"), role: "status", "data-phase": plainRoutePhase(route.phase) }, status),
                  !route.cleanedAt && onOpenSession && button("\u6253\u5F00", () => onOpenSession(route.sessionId), {
                    "aria-label": `\u6253\u5F00 ${route.title}`,
                    title: "\u5728\u539F\u751F\u4F1A\u8BDD\u4E2D\u6253\u5F00",
                    disabled: working,
                    className: mp("button") + " " + cls("detached-open")
                  }),
                  canManageWindows && !route.cleanedAt && button("\u52A0\u56DE", () => reattachWindow(route), {
                    "aria-label": `\u52A0\u56DE ${route.title}`,
                    title: "\u628A\u8FD9\u4E2A\u7A97\u53E3\u653E\u56DE\u5E03\u5C40",
                    disabled: working || openRoutes.length >= 6,
                    className: mp("button") + " " + cls("detached-attach")
                  })
                );
              }), currentRun.sourceCwd && detachedRoutes.some((route) => !route.releasedWorktree && (route.branch || route.quarantinePath)) && h(
                "li",
                { key: "cleanup" },
                button("\u7BA1\u7406\u5DE5\u4F5C\u6811\u2026", () => previewProjectCleanup(currentRun.sourceCwd), {
                  disabled: working,
                  className: mp("button") + " " + mp("popover-action")
                })
              ))
            )
          ),
          currentRun && tab === "conversation" && focusedView && otherPaneCount > 0 && button(
            `\u663E\u793A\u5176\u4ED6 ${otherPaneCount} \u4E2A\u7A97\u53E3`,
            () => restoreWindowLayout(true),
            { "aria-expanded": false, disabled: working }
          ),
          currentRun && tab === "results" && button("\u8FD4\u56DE\u5BF9\u8BDD", () => {
            if (applicationPreviewRead.current) closeApplicationReview();
            setTab("conversation");
            workbenchHeading.current?.focus({ preventScroll: true });
          }),
          !standalone && button(sourceLabel, onExit, { className: mp("button") + " " + cls("source"), title: "\u8FD4\u56DE\u6765\u6E90 \xB7 " + sourceLabel })
        ),
        h(
          "div",
          { className: mp("toolbar") },
          onWeb && button("\u7F51\u9875\u5BF9\u8BDD", () => onWeb(runId, {
            layout,
            choice: layoutChoice,
            defaultLayout,
            focused,
            tab,
            broadcastId,
            versions,
            historicalPane,
            maximized
          }), { disabled: working }),
          canPreviewIntegration && button("\u5408\u5165\u2026", () => openIntegration(), {
            disabled: working,
            "aria-label": "\u5408\u5165\u63D0\u4EA4\u5230\u76EE\u6807\u5206\u652F",
            "aria-description": "\u9009\u62E9\u8981\u5408\u5165\u7684\u7A97\u53E3\u548C\u76EE\u6807\u5206\u652F",
            "aria-expanded": Boolean(integration),
            title: "\u5408\u5165\u63D0\u4EA4\u5230\u76EE\u6807\u5206\u652F"
          }),
          iconButton(
            groupedHistory ? "\u5DE5\u4F5C\u53F0\u5217\u8868" : "\u5386\u53F2",
            toggleHistory,
            toolIcon("M3 11a9 9 0 1 1 2.7 7M3 4v7h7m2-5v6l4 2"),
            { "aria-expanded": historyOpen, disabled: working }
          ),
          iconButton(
            "\u8BBE\u7F6E",
            () => {
              if (settingsDraft) closeSettings();
              else openSettings();
            },
            toolIcon("M4 7h16M4 17h16M8 4v6m8 4v6"),
            { "aria-expanded": Boolean(settingsDraft), disabled: working || !settings }
          ),
          toolsTrigger,
          iconButton(maximizeLabel, () => setMaximized((previous) => !previous), maximizeIcon(maximized)),
          iconButton("\u5173\u95ED\u5DE5\u4F5C\u53F0", () => closeWorkbench(), h("svg", {
            className: mp("icon"),
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 1.7,
            "aria-hidden": true
          }, h("path", { d: "m6 6 12 12M18 6 6 18" })), { disabled: closingWorkbench })
        ),
        h(
          "div",
          { className: cls("launch-notice"), "data-visible": showGitLaunchNotice || void 0 },
          h("span", { role: "status" }, showGitLaunchNotice && "\u539F\u76EE\u5F55\u6709\u672A\u63D0\u4EA4\u6539\u52A8\uFF0C\u65B0\u7A97\u53E3\u4E0D\u4F1A\u5305\u542B\u8FD9\u4E9B\u6539\u52A8\u3002"),
          showGitLaunchNotice && button("\u5173\u95ED\u63D0\u793A", dismissGitLaunchNotice, {
            className: cls("launch-notice-close"),
            ref: gitLaunchNoticeClose,
            "aria-label": "\u5173\u95ED\u672A\u63D0\u4EA4\u6539\u52A8\u63D0\u793A",
            title: "\u5173\u95ED\u63D0\u793A"
          }, toolIcon("m6 6 12 12M18 6 6 18"))
        )
      ),
      settingsDraft && settingsPanel(settingsDraft),
      closeDraftReview && h(
        SelectionDialog,
        { title: "\u4FDD\u7559\u672A\u53D1\u9001\u7684\u8349\u7A3F\uFF1F", onClose: () => setCloseDraftReview(false) },
        h(
          "div",
          { className: cls("dialog-frame") },
          h("header", { className: cls("dialog-header") }, h("h2", null, "\u4FDD\u7559\u672A\u53D1\u9001\u7684\u8349\u7A3F\uFF1F")),
          h(
            "div",
            { className: cls("dialog-body") },
            h("p", null, "\u653E\u5F03\u540E\uFF0C\u672A\u53D1\u9001\u7684\u5185\u5BB9\u4F1A\u4E22\u5931\u3002\u4FDD\u7559\u540E\uFF0C\u4E0B\u6B21\u6253\u5F00\u8FD9\u4E2A\u5DE5\u4F5C\u53F0\u65F6\u53EF\u4EE5\u7EE7\u7EED\u7F16\u8F91\u3002")
          ),
          h(
            "footer",
            { className: cls("dialog-footer") },
            dangerButton("\u653E\u5F03\u8349\u7A3F\u5E76\u5173\u95ED", () => closeWorkbench("discard"), working),
            dialogButton("\u4FDD\u7559\u8349\u7A3F\u5E76\u5173\u95ED", () => closeWorkbench("keep"), working, true)
          )
        )
      ),
      endComparisonDialog(),
      broadcastHistoryDialog(),
      !workbenchReadOnly && resizeDialog(),
      !workbenchReadOnly && taskAdoptionDialog(),
      !workbenchReadOnly && paneAdoptionDialog(),
      forgetDialog(),
      !workbenchReadOnly && integrationDialog(),
      gitSetupDialog(),
      !workbenchReadOnly && cleanupReview(),
      historyOpen && (groupedHistory ? h(
        "div",
        { className: cls("group-history") },
        h(WorkbenchGroupList, {
          groups: visibleGroups?.status === "ready" ? visibleGroups.groups : [],
          currentId: runId,
          loading: !visibleGroups,
          error: visibleGroups?.status === "error" ? visibleGroups.message : void 0,
          disabled: working,
          onOpenGroup: openGroup,
          onOpenSession: (sessionId) => onOpenSession?.(sessionId),
          onOpenSessionMenu: openSessionMenu,
          onOpenGroupMenu: canOpenGroupMenu?.() ? openGroupMenu : void 0,
          onDissolve: dissolveGroup,
          onRename: renameGroup,
          onNew: () => switchRun(""),
          onForget: requestForgetGroup,
          archiveFilter,
          onArchiveFilter: workbenchArchiving ? setArchiveFilter : void 0,
          onSetArchived: workbenchArchiving ? setGroupArchived : void 0
        }),
        visibleGroups?.status === "error" && button("\u91CD\u65B0\u52A0\u8F7D", reloadGroups, { disabled: working })
      ) : h(
        "div",
        { className: cls("history"), "aria-label": "\u5BF9\u6BD4\u5386\u53F2" },
        button("\u65B0\u5EFA\u5DE5\u4F5C\u53F0", () => switchRun(""), { disabled: working }),
        history.length ? h("ul", null, ...history.map((entry) => h(
          "li",
          { key: entry.id },
          button(entry.question || "\u7A7A\u767D\u5DE5\u4F5C\u53F0", () => openHistory(entry), {
            disabled: working,
            "aria-current": entry.id === runId ? "true" : void 0,
            title: entry.question || void 0
          }),
          h("span", { className: cls("muted") }, entry.dismissedAt ? "\u5BF9\u6BD4\u5DF2\u7ED3\u675F" : entry.selectedRouteId === mainlineId ? "\u5DF2\u4FDD\u7559\u4E3B\u7EBF" : entry.selectedRouteId ? "\u5DF2\u91C7\u7EB3" : standalone && !entry.question && entry.phase === "ready" ? "\u5F85\u53D1\u9001" : runLabel[entry.phase]),
          h("time", { className: cls("muted"), dateTime: entry.createdAt }, new Date(entry.createdAt).toLocaleString()),
          canForgetEntry(entry) && iconButton(
            "\u5220\u9664\u8FD9\u6B21\u5BF9\u6BD4\u8BB0\u5F55",
            () => requestForget(entry),
            toolIcon("M6 6l12 12M18 6L6 18"),
            { disabled: working, className: cls("history-delete") }
          )
        ))) : h(
          "div",
          { className: cls("history-empty") },
          h("p", { className: cls("muted") }, "\u8FD8\u6CA1\u6709\u5BF9\u6BD4\u8BB0\u5F55"),
          h("p", { className: cls("muted") }, "\u5728\u4E0A\u65B9\u5199\u4E0B\u95EE\u9898\uFF0C\u70B9\u300C\u5F00\u59CB\u5BF9\u6BD4\u300D\uFF0C\u51E0\u4E2A\u7A97\u53E3\u4F1A\u5404\u7ED9\u4E00\u7248\u65B9\u6848\u3002")
        )
      )),
      (!projectOpen && error || pollError) && h(
        "div",
        { role: "alert", className: mp("alert") },
        !projectOpen && error || pollError,
        !standalone && !runId && button("\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0", () => {
          if (prepare) void startTaskWorkbench(retryTaskStart.current === "resume");
          else {
            autoTask.current = retryTaskStart.current;
            setReload((value) => value + 1);
          }
        }, { disabled: working }),
        pollError && button("\u91CD\u65B0\u67E5\u8BE2", () => setReload((value) => value + 1), { disabled: working }),
        standalone && pollError && button("\u65B0\u5EFA\u5DE5\u4F5C\u53F0", () => switchRun(""), { disabled: working })
      ),
      unconfirmedBroadcast && !broadcasting && button("\u6838\u5BF9\u5E76\u7EE7\u7EED\u672C\u6B21\u5E7F\u64AD", () => {
        const attempt = broadcastDrafts.get(broadcastKey)?.attempt;
        if (attempt) sendBroadcast((view) => submitBroadcast(attempt, view), "registering");
      }, { disabled: working }),
      broadcastAttention && h(
        "div",
        { className: cls("workbench-notice") },
        h("span", { role: "status" }, "\u6709\u4E00\u8F6E\u5E7F\u64AD\u5F85\u6838\u5BF9\u3002"),
        button("\u67E5\u770B\u672C\u6B21\u5E7F\u64AD", () => openBroadcastResults(broadcastAttention), { disabled: working })
      ),
      !workbenchReadOnly && currentRun?.gitSetupRequired && currentRun.phase !== "cancelled" && !currentRun.dismissedAt && h(
        "div",
        { className: cls("workbench-notice") },
        h("span", { role: "status" }, "\u5916\u63F4\u7B49\u5F85 Git \u8BBE\u7F6E"),
        h(
          "div",
          { className: mp("actions") },
          dialogButton("\u53D6\u6D88\u51C6\u5907", cancelWorkbenchPreparation, working || Boolean(currentRun.preparationCancelRequested)),
          dialogButton(requireWorkbenchWorktrees ? "\u51C6\u5907\u5DE5\u4F5C\u6811" : "\u9009\u62E9\u5982\u4F55\u6253\u5F00", () => openTaskGitSetup(currentRun), working, true)
        )
      ),
      currentRun?.chatOnly && !currentRun.selection && h(
        "div",
        { className: cls("workbench-notice") },
        h("span", { role: "status", className: cls("muted") }, standalone ? "\u7A97\u53E3\u53EA\u8BFB \xB7 \u5171\u7528\u9879\u76EE\u76EE\u5F55" : "\u5916\u63F4\u7A97\u53E3\u53EA\u8BFB \xB7 \u5171\u7528\u9879\u76EE\u76EE\u5F55"),
        dialogButton("\u65B0\u5EFA\u5E76\u884C\u4FEE\u6539\u5DE5\u4F5C\u53F0", () => {
          if (standalone) void startStandalone({ cwd: currentRun.sourceCwd, layout: currentRun.layout ?? "dual", nativeWorkbench: true }, true);
          else void startTaskWorkbench();
        }, working)
      ),
      !workbenchReadOnly && currentRun?.phase === "waiting_layout" && h(
        "div",
        { className: cls("layout-confirm"), role: "group", "aria-label": "\u786E\u8BA4\u7A97\u53E3\u5E03\u5C40" },
        h(
          "div",
          { className: cls("layout-confirm-head") },
          h(
            "span",
            { className: cls("layout-confirm-badge"), "aria-hidden": true },
            h(
              "svg",
              { viewBox: "0 0 24 24", width: 18, height: 18, fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" },
              h("rect", { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
              h("rect", { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
              h("rect", { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
              h("rect", { x: 14, y: 14, width: 7, height: 7, rx: 1.5 })
            )
          ),
          h(
            "div",
            { className: cls("layout-confirm-heading") },
            h("p", { className: cls("layout-confirm-title") }, "\u5F00\u59CB\u524D\uFF0C\u5148\u786E\u8BA4\u8981\u5F00\u51E0\u4E2A\u7A97\u53E3"),
            h("p", { className: cls("layout-confirm-subtitle") }, "\u7A97\u53E3\u6570\u5305\u542B\u5F53\u524D\u4E3B\u7EBF\u3002\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u8FD9\u6B21\u7684\u9009\u62E9\u3002")
          )
        ),
        h(
          "div",
          { className: cls("layout-confirm-choices"), role: "radiogroup", "aria-label": "\u7A97\u53E3\u5E03\u5C40" },
          TASK_LAYOUT_CHOICES.map((preset) => h(
            "button",
            {
              key: preset.id,
              type: "button",
              role: "radio",
              "aria-checked": layoutConfirmChoice === preset.id,
              "aria-label": `${preset.label}\uFF0C${preset.count} \u4E2A\u7A97\u53E3`,
              className: cls("layout-confirm-choice") + (layoutConfirmChoice === preset.id ? " " + cls("is-active") : ""),
              disabled: working,
              onClick: () => setLayoutChoiceOverride({ runId, layout: preset.id })
            },
            h("span", { className: cls("layout-confirm-choice-icon"), "aria-hidden": true }, layoutIcon(h, preset.layout)),
            h("span", { className: cls("layout-confirm-choice-label") }, preset.label),
            h("span", { className: cls("layout-confirm-choice-count") }, `${preset.count} \u7A97`)
          ))
        ),
        h(
          "div",
          { className: cls("layout-confirm-foot") },
          button("\u53D6\u6D88\u672C\u6B21\u8BF7\u6C42", () => {
            void mutate(async () => {
              setRun(await call("cancelLayout", { runId }));
              onExit();
            });
          }, { disabled: working }),
          button("\u786E\u8BA4\u5E76\u5F00\u59CB", () => confirmWorkbenchLayout(layoutConfirmChoice), {
            className: mp("button") + " " + mp("button--primary") + " " + cls("layout-confirm-go"),
            disabled: working
          })
        )
      ),
      !workbenchReadOnly && currentRun?.taskAdoption && !currentRun.taskAdoption.confirmedAt && h(
        "div",
        { className: cls("batch-line") },
        h("span", { role: "status" }, "\u6709\u4E00\u6B21\u5E26\u56DE\u4E3B\u7EBF\u7684\u4EA4\u63A5\u5F85\u6838\u5BF9\u3002"),
        button("\u6838\u5BF9\u4EA4\u63A5", () => {
          const pending = currentRun.taskAdoption;
          requestTaskAdoptionPreview({ runId, routeId: pending.routeId, resultId: pending.resultId }, true);
        }, { disabled: working })
      ),
      currentRun && batchNotice && !currentRun.gitSetupRequired && h(
        "div",
        { className: cls("batch-line") },
        h(
          "span",
          { role: "status", className: cls("muted"), title: runLabel[currentRun.phase] },
          currentRun.preparationCancelRequested ? "\u6B63\u5728\u53D6\u6D88\u51C6\u5907\u2026" : currentRun.phase === "cancelled" ? runLabel.cancelled : plainLabels[plainRunPhase(currentRun.phase)],
          currentRun.error && " \xB7 " + currentRun.error
        ),
        currentRun.phase === "waiting_source" && (currentRun.waitReason || nativeMainlineRoute) && h(
          "span",
          { className: cls("muted") },
          currentRun.waitReason || "\u7B49\u5F85\u5B98\u65B9\u5B50\u4EFB\u52A1\u7ED3\u675F\uFF0C\u7531\u4E3B\u7EBF\u6C47\u603B\u540E\u518D\u51C6\u5907\u5916\u63F4\u3002"
        ),
        currentRun.phase === "waiting_source" && currentRun.startFrom === "latest-completed" && !currentRun.waitReason && h("span", { className: cls("muted") }, "\u65B0\u589E\u7A97\u53E3\u7B49\u5F85\u4E3B\u7EBF\u5B8C\u6210\u7B2C\u4E00\u4E2A\u56DE\u5408\u3002"),
        currentRun.contextPartial && h(
          "span",
          { className: cls("muted") },
          currentRun.sourceAtSeq === -1 ? "\u4E3B\u7EBF\u5C1A\u65E0\u5B8C\u6574\u56DE\u5408\uFF0C\u65B0\u589E\u7A97\u53E3\u4ECE\u7A7A\u767D\u5F00\u59CB\u3002" : "\u65B0\u589E\u7A97\u53E3\u4F7F\u7528\u6700\u8FD1\u5DF2\u5B8C\u6210\u7684\u5BF9\u8BDD\u3002"
        ),
        attachmentProgress && h("span", { role: "status" }, `\u4E0A\u4F20\u9644\u4EF6 ${attachmentProgress.completed}/${attachmentProgress.total}`),
        !workbenchReadOnly && !currentRun.preparationCancelRequested && currentRun.phase === "waiting_source" && button("\u53D6\u6D88\u7B49\u5F85", cancelWorkbenchPreparation, { disabled: working }),
        !workbenchReadOnly && !currentRun.preparationCancelRequested && currentRun.phase === "preparing" && button("\u53D6\u6D88\u51C6\u5907", cancelWorkbenchPreparation, { disabled: working }),
        !workbenchReadOnly && currentRun.phase === "needs_attention" && button(
          currentRun.sourceAtSeq === void 0 ? standalone ? "\u91CD\u65B0\u51C6\u5907\u7A97\u53E3" : "\u4ECE\u5F53\u524D\u8FDB\u5EA6\u91CD\u65B0\u51C6\u5907" : "\u91CD\u65B0\u68C0\u67E5",
          async () => {
            if (currentRun.sourceAtSeq === void 0) void mutate(async () => setRun(await call("retry", { runId })));
            else await mutate(async () => setRun(await call("retry", { runId })));
          },
          { disabled: working, className: mp("button") + " " + mp("button--primary") }
        ),
        !workbenchReadOnly && currentRun.routes.some((route) => route.phase === "needs-attachments") && !sourceFiles.length && h(
          "label",
          { className: cls("check") },
          "\u9009\u62E9\u539F\u9644\u4EF6 ",
          h("input", {
            type: "file",
            multiple: true,
            "aria-label": "\u9009\u62E9\u539F\u9644\u4EF6",
            disabled: working,
            onChange: (event) => {
              void restoreFiles(event.currentTarget.files).catch((failure) => setError(errorText(failure)));
              event.currentTarget.value = "";
            }
          })
        )
      ),
      h(
        "div",
        { className: cls("conversations"), hidden: tab !== "conversation" },
        h(
          "div",
          {
            className: mp("grid"),
            "data-layout": layoutPreset.id,
            ref: paneGrid,
            inert: closingWorkbench || void 0,
            style: { "--qask-columns": gridGeometry.columns, "--qask-rows": gridGeometry.rows }
          },
          showMainline && mainlinePane(),
          !currentRun && standalone && standaloneEmpty(),
          ...currentRun ? visibleRoutes.map((route) => {
            const isNativeMainline = route.id === nativeMainlineRoute?.id;
            const prior = historicalPane?.routeId === route.id ? route.priorAttempts?.find((attempt2) => attempt2.sessionId === historicalPane.sessionId) : void 0;
            const attempt = prior ?? route;
            const isApplicationPane = !prior && (isNativeMainline || route.id === firstWindow?.id);
            const latestDispatch = route.dispatches.at(-1);
            const cancellable = latestDispatch && !latestDispatch.origin && !latestDispatch.result && cancellableBroadcast.has(latestDispatch.phase);
            const recoverable = latestDispatch?.broadcastId && !latestDispatch.result && resendableBroadcast.has(latestDispatch.phase);
            const missingModelMessage = "\u8BF7\u5728\u6B64\u7A97\u53E3\u9009\u62E9\u6A21\u578B\uFF0C\u7136\u540E\u7EE7\u7EED\u672C\u6B21\u8BF7\u6C42\u3002";
            const missingModel = latestDispatch?.phase === "not-sent" && Boolean(route.cwd) && (route.error === missingModelMessage || latestDispatch.error === missingModelMessage);
            const modelRequestReady = currentRun.entry === "task" && Boolean(route.cwd) && latestDispatch?.broadcastId === `initial-${currentRun.id}` && latestDispatch.phase === "not-sent" && !route.error && !latestDispatch.error;
            const compactModelRequest = !uploadErrors[route.id] && (missingModel || modelRequestReady);
            const released = Boolean(!prior && route.releasedWorktree);
            const cleaned = attempt.cleanedAt ? attempt.purgedAt ? "\u7A97\u53E3\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664" : unavailableWorktree : "";
            const canEditWorktree = !workbenchReadOnly && !historicalPane && !cleaned;
            const canSwitch = canEditWorktree && !released && !currentRun.restoration && !route.implementationPreparation && !currentRun.dismissedAt && route.id !== mainlineId && !busyRoutes.has(route.phase);
            const hasWorktree = Boolean(route.workspaceSnapshot || isolatedWorktree || route.allocatedWorktree || route.workspace?.mode === "existing") && route.workspace?.mode !== "current";
            const paneResult = isNativeMainline ? mainline?.result : route.result ?? route.restoredResult;
            const paneBusy = busyRoutes.has(route.phase) || isNativeMainline && mainlineBusy;
            const panePhase = isNativeMainline && mainline ? mainline.phase : route.phase;
            const roundDispatch = replyRound?.dispatches.get(route.id);
            const inReplyRound = !replyRound || Boolean(roundDispatch);
            const replyPhase = roundDispatch?.phase ?? panePhase;
            const checkingReply = Boolean(latestDispatch?.pendingReply && !latestDispatch.result);
            const paneStatus = cleaned ? attempt.purgedAt ? "\u76EE\u5F55\u5DF2\u5220\u9664" : directWorktreeCleanupOnly ? "\u76EE\u5F55\u4E0D\u53EF\u7528" : "\u5DF2\u56DE\u6536" : prior ? "\u5386\u53F2" : checkingReply ? "\u6B63\u5728\u6838\u5BF9\u6587\u4EF6\u6539\u52A8\u2026" : inReplyRound || replyPhase === "running" ? windowReplyLabel(replyPhase) : void 0;
            const returnedToMainline = Boolean(currentRun.taskAdoption?.confirmedAt && currentRun.taskAdoption.routeId === route.id && currentRun.taskAdoption.resultId === paneResult?.id);
            const canUsePane = !paneBusy && !prior && !cleaned && !currentRun.dismissedAt && !workbenchReadOnly && !currentRun.gitSetupRequired;
            const hasCompletedReply = panePhase === "completed" && paneResult?.status === "completed" && paneResult.replies.some((reply) => reply.trim());
            const adoptedHere = adopted?.id === route.id;
            const adoptionStatus = reviewPaneAdoption && !isNativeMainline && !prior ? comparisonAdoptionEligibility(currentRun, route, paneResult) : void 0;
            const inheritedReply = inheritedWorkspaceReplyEnds(route).size > 0;
            const canAdoptHere = canUsePane && route.cwd && (replyRound?.singleRequest || !repliesPending || adoptionStatus && currentRun.selection && !broadcasting && !unconfirmedBroadcast) && (adoptionStatus ? adoptionStatus === "eligible" && (hasCompletedReply || inheritedReply) : adoptedHere || hasCompletedReply || inheritedReply);
            const canBringBackHere = (canAdoptHere || adoptionStatus === "adopted") && !released && canUsePane && currentRun.nativeWorkbench && currentRun.entry === "task" && !isNativeMainline && hasCompletedReply && !returnedToMainline && !mainlineBusy;
            const adoptedWindowReady = adoptedHere && canUsePane && Boolean(route.cwd) && !released;
            const gitStatus2 = gitFor(route.sessionId);
            const canMergeAdoptedWindow = adoptedWindowReady && singleMergeRoutes.includes(route) && (canContinueAdoptedIntegration(route) || gitStatus2?.includedInTarget !== true || gitStatus2.changed > 0);
            const showMergeInHeader = !reviewPaneAdoption && singleConversation && canMergeAdoptedWindow;
            const onMainlineCheckout = standalone && currentRun.mergeTarget?.cwd === route.cwd && currentRun.mergeTarget?.branch === route.branch;
            const paneMenuActions = [];
            const paneMenuButton = (label, action, props) => {
              if (!nativePaneMenu) return windowMenuButton(label, action, props);
              if (!working && !props?.disabled) paneMenuActions.push({ label, run: action });
              return null;
            };
            const routeReceipt = prior ? void 0 : pendingMergeReceipts.find((receipt) => (receipt.continuationSource?.routeId ?? ("routeId" in receipt ? receipt.routeId : void 0)) === route.id);
            const mergeAction = !workbenchReadOnly && !prior && (conflictHandoff?.runId === runId && conflictHandoff.sessionId === route.sessionId ? paneMenuButton(
              "\u91CD\u65B0\u9884\u68C0\u5408\u5E76",
              () => readIntegration({
                ...conflictHandoff,
                continuationResultId: conflictHandoff.continuationResultId && (route.result?.status === "completed" ? route.result.id : conflictHandoff.continuationResultId)
              }),
              { disabled: working || paneBusy }
            ) : reviewPaneAdoption && canMergeAdoptedWindow && adoptionStatus !== "eligible" ? paneMenuButton("\u5408\u5165\u4E3B\u7EBF", () => openIntegration(route, true), { disabled: working }) : !showMergeInHeader && singleMergeButton(route, paneMenuButton));
            const canPrepareWorktree = !workbenchReadOnly && standalone && currentRun.chatOnly && !route.implementationEnabled && adopted?.id === route.id && !prior && !cleaned && !released;
            const showRemovePane = canManageWindows && openRoutes.length > 1 && !route.detachedAt && !prior;
            const detachBlocked = removalBlockedReason(route);
            const deliveryDetail = uploadErrors[route.id] || route.error;
            const canUploadAttachments = !workbenchReadOnly && route.phase === "needs-attachments" && sourceFiles.length > 0;
            const canResumeRequest = !workbenchReadOnly && !currentRun.dismissedAt && recoverable && route.cwd;
            const canViewBroadcast = !currentRun.dismissedAt && recoverable && !compactModelRequest;
            const showDelivery = cleaned || !prior && !released && (deliveryDetail || canUploadAttachments || canResumeRequest || canViewBroadcast);
            const canRetryPane = !workbenchReadOnly && !prior && !cleaned && !released && !currentRun.dismissedAt && (!recoverable || !route.cwd) && (retryable.has(route.phase) || route.phase === "pending" && currentRun.phase === "needs_attention" && currentRun.sourceAtSeq !== void 0);
            const paneMenuFallback = [
              mergeAction,
              canMergeAdoptedWindow && canBringBackHere && paneMenuButton(bringBackLabel, () => requestAdoption(route, paneResult?.id)),
              !workbenchReadOnly && routeReceipt && paneMenuButton("\u67E5\u770B\u5BF9\u8BDD\u63A5\u7EED", () => showMergeContinuation(routeReceipt)),
              canPrepareWorktree && paneMenuButton("\u51C6\u5907\u5DE5\u4F5C\u6811", () => prepareSelectedWorktree(route), { disabled: working || paneBusy }),
              canRetryPane && !showDelivery && retryRoute(route, paneMenuButton)
            ].filter(Boolean);
            const openPaneActions = paneMenuActions.length ? (event) => {
              const keyboard = event.type === "keydown";
              if (keyboard && event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
              const area = keyboard ? event.currentTarget.getBoundingClientRect() : null;
              const point = area ? { x: area.left + 8, y: area.bottom } : { x: event.clientX, y: event.clientY };
              if (openPaneMenu?.(paneMenuActions, point)) {
                event.preventDefault();
                event.stopPropagation();
              }
            } : void 0;
            const drop = paneOrderDrag?.target;
            const orderEdge = drop?.id === route.id ? `${drop.after ? "after" : "before"}-${drop.inline ? "inline" : "block"}` : void 0;
            return h(
              "article",
              {
                key: route.id,
                "aria-label": route.title,
                tabIndex: -1,
                "data-adopted": adoptedHere && !prior || void 0,
                "data-pane-order-id": route.id,
                "data-pane-order-edge": orderEdge,
                "data-pane-order-moving": paneOrderDrag?.id === route.id || void 0,
                className: mp("pane"),
                hidden: layout === "single" && activePaneId !== route.id,
                ...paneInteraction(route.id, () => setFocused(route.id)),
                ref: (element) => {
                  if (element) panes.current.set(route.id, element);
                  else panes.current.delete(route.id);
                }
              },
              h(
                "header",
                {
                  className: mp("pane-header"),
                  "data-pane-sortable": canOrderWindows || void 0,
                  onContextMenu: openPaneActions,
                  onKeyDown: openPaneActions,
                  tabIndex: openPaneActions && !canOrderWindows ? 0 : void 0,
                  "aria-keyshortcuts": openPaneActions ? "Shift+F10" : void 0,
                  title: openPaneActions ? "\u53F3\u952E\u67E5\u770B\u7A97\u53E3\u64CD\u4F5C" : void 0
                },
                !workbenchReadOnly && !singleConversation && !historicalPane && h("input", {
                  type: "checkbox",
                  className: mp("checkbox"),
                  checked: selectedIds.includes(route.id),
                  disabled: working || broadcasting || Boolean(unconfirmedBroadcast) || !recipients.some((entry) => entry.id === route.id),
                  "aria-label": `\u9009\u4E2D ${route.title} \u4F5C\u4E3A\u5E7F\u64AD\u5BF9\u8C61`,
                  onChange: (event) => setRecipient(route.id, event.currentTarget.checked)
                }),
                h("h2", {
                  className: mp("pane-title"),
                  title: isNativeMainline ? sourceTitle || mainline?.title || sourceLabel : void 0,
                  "aria-description": adoptedHere && !prior ? "\u5DF2\u91C7\u7EB3" : void 0
                }, route.title),
                paneOrderHandle(route),
                h(ComparisonWorktreeControl, {
                  key: prior?.sessionId ?? route.id,
                  id: "route-" + route.id + "-" + attempt.sessionId,
                  title: route.title,
                  cwd: attempt.cwd,
                  worktreeDirectory: prior ? void 0 : route.repoRoot,
                  branch: attempt.branch,
                  gitStatus: gitStatusFor(attempt.sessionId),
                  kind: route.id === mainlineId ? "mainline" : attempt.cwd === currentRun.sourceCwd ? "shared" : hasWorktree ? "isolated" : "directory",
                  historical: Boolean(prior),
                  cleanedAt: attempt.cleanedAt,
                  purgedAt: attempt.purgedAt,
                  released,
                  selection: prior ? void 0 : route.workspace,
                  projectDirectory: currentRun.sourceCwd,
                  currentAllowed: true,
                  currentReadOnly: true,
                  busy: working,
                  readOptions: readProjectWorktrees,
                  readGitStatus: !prior && route.cwd && !route.cleanedAt && !route.detachedAt && !route.releasedWorktree ? (signal) => readWorktreeGitStatus(route, signal) : void 0,
                  readOptionsScope: JSON.stringify([currentRun.id, route.sessionId, route.attempt, route.cwd, route.repoRoot, route.branch]),
                  onCreate: !canSwitch && canEditWorktree && !released && !currentRun.dismissedAt ? createProjectWorktree : void 0,
                  onDelete: canEditWorktree ? previewWorktreeDeletion : void 0,
                  onChoose: canSwitch ? (workspace2) => updateRouteWorkspace(route.id, "set", { workspace: workspace2 }) : void 0,
                  onBranch: canSwitch && hasWorktree && route.repoRoot !== currentRun.mergeTarget?.cwd && !route.observedWorkspace ? (branch) => updateRouteWorkspace(route.id, "branch", { branch }) : void 0,
                  retry: canSwitch ? route.workspaceTransition?.choice : void 0,
                  onCancelSwitch: () => updateRouteWorkspace(route.id, "cancel"),
                  observedDirectory: prior ? void 0 : route.observedWorkspace?.cwd,
                  onSettings: () => openSettings("worktree")
                }),
                h(
                  "div",
                  { className: cls("pane-actions") },
                  // Permission is shown as a fact, not a setting: the sandbox that is actually
                  // in effect, so the user never mistakes a read-only window for a writable one.
                  currentRun.entry === "task" && !isNativeMainline && route.cwd && h(
                    "span",
                    {
                      className: cls("pane-permission"),
                      role: "status",
                      "aria-label": `${route.title} \u7684\u6743\u9650`,
                      title: "\u8FD9\u4E2A\u7A97\u53E3\u5B9E\u9645\u751F\u6548\u7684\u5199\u5165\u6743\u9650"
                    },
                    route.permissionMode ? permissionLabel[route.permissionMode] ?? route.permissionMode : void 0
                  ),
                  reviewPaneAdoption && adoptedHere && !prior && !canAdoptHere ? h("span", { className: cls("pane-status"), role: "status" }, "\u5DF2\u91C7\u7EB3") : adoptionStatus === "old" && !cleaned && (hasCompletedReply || inheritedReply) ? h("span", {
                    className: cls("pane-status"),
                    role: "status",
                    title: "\u7EE7\u7EED\u5BF9\u8BDD\uFF0C\u5B8C\u6210\u65B0\u56DE\u590D\u540E\u53EF\u4EE5\u91C7\u7EB3\u3002"
                  }, "\u672C\u8F6E\u672A\u91C7\u7EB3") : !reviewPaneAdoption && singleConversation && adoptedWindowReady ? showMergeInHeader ? button("\u5408\u5165\u4E3B\u7EBF\u2026", () => openIntegration(route, true), {
                    className: mp("button") + " " + cls("pane-decision"),
                    disabled: working,
                    "aria-haspopup": "dialog",
                    "aria-label": `\u5408\u5165\u4E3B\u7EBF \xB7 ${route.title}`,
                    title: "\u9884\u89C8\u6B64\u7A97\u53E3\u5408\u5165\u4E3B\u7EBF\u7684\u6539\u52A8"
                  }) : !canBringBackHere && h("span", { className: cls("pane-status"), role: "status" }, onMainlineCheckout ? "\u5DF2\u5728\u4E3B\u7EBF" : "\u5DF2\u91C7\u7EB3") : canAdoptHere || !reviewPaneAdoption && adoptedWindowReady ? button("\u91C7\u7EB3", () => adoptPane(route, paneResult), {
                    className: mp("button") + " " + cls("pane-decision"),
                    disabled: working,
                    "aria-label": `\u91C7\u7EB3 \xB7 ${route.title}`,
                    "aria-pressed": reviewPaneAdoption ? void 0 : adoptedHere,
                    "aria-haspopup": reviewPaneAdoption ? "dialog" : void 0,
                    title: reviewPaneAdoption ? "\u786E\u8BA4\u91C7\u7EB3\u53CA\u5176\u4ED6\u7A97\u53E3\u7684\u5904\u7406\u65B9\u5F0F" : released ? "\u91CD\u5EFA\u5DE5\u4F5C\u6811\u540E\u91C7\u7EB3" : adoptedHere ? "\u5DF2\u91C7\u7EB3\uFF0C\u70B9\u51FB\u653E\u5927\u6B64\u7A97\u53E3" : continueHereHint
                  }) : released && !workbenchReadOnly ? button("\u91CD\u5EFA", () => resumeReleasedRoute(route), {
                    className: mp("button") + " " + cls("pane-decision"),
                    disabled: working || paneBusy,
                    "aria-label": `\u91CD\u5EFA\u5DE5\u4F5C\u6811 \xB7 ${route.title}`,
                    title: "\u4ECE\u539F\u5206\u652F\u91CD\u5EFA\u5DE5\u4F5C\u6811\uFF0C\u63A5\u7740\u6B64\u5BF9\u8BDD\u7EE7\u7EED"
                  }, paneDecisionText("\u91CD\u5EFA\u5DE5\u4F5C\u6811")) : paneStatus && h(
                    "span",
                    {
                      className: cls("pane-status"),
                      role: "status",
                      "data-phase": replyPhase,
                      title: implementation && adopted?.id === route.id ? "\u5DF2\u8BF7\u6C42\u542F\u52A8\u5B9E\u65BD\u56E2\u961F\u3002" : roundDispatch?.error || route.error || paneStatus
                    },
                    paneStatus
                  ),
                  reviewPaneAdoption && adoptedHere && !prior && !workbenchReadOnly && pendingAdoptionCleanup?.routeId === route.id && button("\u6838\u5BF9\u5269\u4F59\u6E05\u7406", () => openAdoptionCleanupRecovery(route, pendingAdoptionCleanup), {
                    disabled: working,
                    "aria-haspopup": "dialog",
                    className: mp("button") + " " + cls("pane-decision")
                  }),
                  canBringBackHere && !canMergeAdoptedWindow && button(bringBackLabel, () => requestAdoption(route, paneResult?.id), {
                    className: mp("button") + " " + cls("pane-decision"),
                    disabled: working,
                    "aria-label": `${bringBackLabel} \xB7 ${route.title}`,
                    title: bringBackHint
                  }, paneDecisionText(bringBackLabel)),
                  isNativeMainline && h(ChildTasks, {
                    tasks: mainline?.children ?? prepare?.source.children ?? [],
                    known: mainline?.childrenKnown ?? prepare?.source.childrenKnown
                  }),
                  !workbenchReadOnly && !cleaned && !prior && (cancellable || !latestDispatch && ["pending", "needs-attachments"].includes(route.phase)) && route.sessionId && iconButton("\u53D6\u6D88\u5F85\u53D1 \xB7 " + route.title, () => {
                    void mutate(async () => setRun(await call("cancel", { runId, routeId: route.id, dispatchId: latestDispatch?.id })));
                  }, toolIcon("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM6 18 18 6"), { disabled: working }),
                  paneMenuFallback.length > 0 && h(
                    "details",
                    { className: cls("more-tools") + " " + cls("window-menu"), onToggle: (event) => {
                      const menu = event.currentTarget;
                      if (menu.open) {
                        if (windowMenu.current && windowMenu.current !== menu) windowMenu.current.open = false;
                        windowMenu.current = menu;
                      } else if (windowMenu.current === menu) windowMenu.current = null;
                    } },
                    h(
                      "summary",
                      { className: mp("button") + " " + mp("button--icon"), "aria-label": "\u7A97\u53E3\u64CD\u4F5C \xB7 " + route.title, title: "\u7A97\u53E3\u64CD\u4F5C" },
                      toolIcon("M5 12h.01M12 12h.01M19 12h.01")
                    ),
                    h("div", { className: mp("popover") }, ...paneMenuFallback)
                  ),
                  paneViewButton(route.id, route.title),
                  showRemovePane && iconButton(
                    "\u79FB\u51FA\u6B64\u7A97\u53E3 \xB7 " + route.title,
                    () => detachWindow(route),
                    toolIcon("M6 6l12 12M18 6 6 18"),
                    {
                      disabled: working || Boolean(detachBlocked),
                      "aria-haspopup": "dialog",
                      title: adoptedHere ? "\u5148\u91C7\u7EB3\u5176\u4ED6\u7A97\u53E3\uFF0C\u518D\u79FB\u51FA\u6B64\u7A97\u53E3" : detachBlocked || "\u79FB\u51FA\u6B64\u7A97\u53E3"
                    }
                  )
                )
              ),
              adopting?.routeId === route.id && h(
                "div",
                { className: mp("delivery") },
                h("span", { role: "status" }, "\u6B64\u7A97\u53E3\u5DF2\u6709\u65B0\u8FDB\u5EA6\uFF0C\u91C7\u7EB3\u540E\u5C06\u4ECE\u5F53\u524D\u4F1A\u8BDD\u7EE7\u7EED\u3002"),
                button(
                  "\u6309\u5F53\u524D\u8FDB\u5EA6\u7EE7\u7EED",
                  () => adoptPane(route),
                  { disabled: working || paneBusy }
                ),
                button("\u53D6\u6D88", () => setAdopting(null), { disabled: working })
              ),
              showDelivery && h(
                "div",
                { className: mp("delivery") },
                cleaned && h("span", { role: "status" }, cleaned),
                ...prior || cleaned ? [] : [
                  deliveryDetail && h("span", {
                    className: mp("delivery-detail"),
                    title: deliveryDetail
                  }, compactModelRequest && missingModel ? "\u8BF7\u9009\u62E9\u6A21\u578B" : deliveryDetail),
                  canUploadAttachments && button("\u4E0A\u4F20\u9644\u4EF6", () => {
                    seenUploads.current.add(route.sessionId);
                    void mutate(() => uploadRoute(currentRun, route, sourceFiles));
                  }, { disabled: working, "aria-label": "\u4E0A\u4F20\u9644\u4EF6\u7ED9 " + route.title }),
                  canResumeRequest && button("\u7EE7\u7EED\u672C\u6B21\u8BF7\u6C42", () => retryBroadcast(route, latestDispatch), { disabled: working || broadcasting, "aria-label": "\u7EE7\u7EED\u672C\u6B21\u8BF7\u6C42 \xB7 " + route.title }),
                  canViewBroadcast && button("\u67E5\u770B\u672C\u6B21\u5E7F\u64AD", () => {
                    setBroadcastId(latestDispatch.broadcastId);
                    setTab("results");
                  }),
                  canRetryPane && retryRoute(route)
                ]
              ),
              !prior && route.implementationPreparationHistory?.length && h(
                "details",
                { className: cls("retained-preparations") },
                h("summary", null, "\u4E0A\u6B21\u51C6\u5907\u7684\u76EE\u5F55"),
                ...route.implementationPreparationHistory.filter((previous) => previous.allocated).map((previous) => h(
                  "div",
                  { key: previous.attempt },
                  h("code", null, previous.allocated.path),
                  openWorkspaceDirectory && button("\u6253\u5F00\u76EE\u5F55", () => {
                    void openWorkspaceDirectory(previous.allocated.path).catch((failure) => setError(errorText(failure)));
                  }, { disabled: working, "aria-label": "\u6253\u5F00\u4E0A\u6B21\u51C6\u5907\u7684\u76EE\u5F55 " + previous.allocated.path })
                ))
              ),
              !prior && tab === "conversation" && (resultStatus || isNativeMainline && taskCleanupRetry) && activePaneId === route.id && h(
                "p",
                { className: cls("mainline-notice"), role: "status" },
                resultStatus || "\u91C7\u7EB3\u7684\u7ED3\u679C\u5DF2\u5E26\u56DE\u4E3B\u7EBF\uFF0C\u672A\u9009\u7A97\u53E3\u5C1A\u672A\u5220\u5B8C\u3002",
                isNativeMainline && taskCleanupRetry && dialogButton("\u91CD\u8BD5\u5220\u9664", () => confirmTaskAdoption(taskCleanupRetry, true), working)
              ),
              !prior && tab === "conversation" && conflictHandoff?.runId === runId && conflictHandoff.sessionId === attempt.sessionId && conflictHandoff.prompt && h("details", null, h("summary", null, "\u51B2\u7A81\u4EFB\u52A1"), h("pre", null, conflictHandoff.prompt)),
              isApplicationPane && tab === "conversation" && applicationStatus(attempt.sessionId),
              !cleaned && !prior && !attempt.cwd && (route.phase === "pending" || route.phase === "preparing") && h("p", { className: cls("mainline-notice"), role: "status" }, "\u51C6\u5907\u7A97\u53E3\u2026"),
              !cleaned && attempt.cwd && attempt.sessionId && h(
                "div",
                { className: mp("conversation") },
                h(NativeConversation, {
                  sessionId: attempt.sessionId,
                  SessionProvider,
                  renderFactorySlot,
                  ...isNativeMainline ? { fallback: button("\u6253\u5F00\u539F\u5BF9\u8BDD", onExit) } : {},
                  historyOnly: released || workbenchReadOnly || preparingToolQuestion && !isNativeMainline,
                  onReady: !workbenchReadOnly && !prior && !released && (!preparingToolQuestion || isNativeMainline) ? onApplicationDraftReady(attempt.sessionId) : void 0,
                  layoutManaged: standalone && Boolean(currentRun.layout),
                  taskModelManaged: currentRun.entry === "task" && !isNativeMainline
                })
              )
            );
          }) : [],
          currentRun && !paneCount && h(
            "div",
            { className: mp("empty") },
            h("p", null, "\u6B64\u5DE5\u4F5C\u53F0\u6CA1\u6709\u6253\u5F00\u7684\u7A97\u53E3"),
            button("\u67E5\u770B\u7ED3\u679C", () => setTab("results"))
          )
        ),
        composerAvailable && (composerCollapsed ? h(
          "footer",
          { className: mp("footer") + " " + cls("composer-collapsed") },
          button(
            `\u5C55\u5F00\u5E7F\u64AD\u680F \xB7 \u53D1\u7ED9 ${recipients.length} \u4E2A\u7A97\u53E3`,
            toggleComposer,
            {
              className: cls("composer-expand"),
              "aria-expanded": false,
              title: "\u5C55\u5F00\u5E95\u90E8\u5E7F\u64AD\u680F\uFF0C\u7ED9\u591A\u4E2A\u7A97\u53E3\u53D1\u540C\u4E00\u6761\u6D88\u606F"
            },
            [toolIcon("m7 14 5-5 5 5"), `\u5C55\u5F00\u5E7F\u64AD\u680F \xB7 \u53D1\u7ED9 ${recipients.length} \u4E2A\u7A97\u53E3`]
          )
        ) : h(
          "footer",
          { className: mp("footer") },
          h(WorkbenchBroadcastComposer, {
            key: broadcastKey,
            draftKey: broadcastKey,
            busy: working || broadcastDraftLocked(broadcast),
            recipients,
            selectedPaneIds: selectedIds,
            attachmentProgress,
            sendBlocked: preparingWindows ? "\u7A97\u53E3\u51C6\u5907\u5B8C\u6210\u540E\u53EF\u4EE5\u5E7F\u64AD" : broadcasting ? "\u4E0A\u4E00\u6761\u5E7F\u64AD\u4ECD\u5728\u53D1\u9001" : void 0,
            audienceLabel: hasMainline ? "\u65B0\u589E\u7A97\u53E3" : void 0,
            onCollapse: toggleComposer,
            compare,
            onOpenBroadcastHistory: recentBatch ? () => setBroadcastHistoryOpen(true) : void 0,
            onSelectRecipient: setRecipient,
            onTextChange: (text) => editBroadcast({ text }),
            onFilesChange: (files) => editBroadcast({ files }),
            onSend: follow
          })
        ))
      ),
      currentRun && tab === "results" && h(
        "div",
        { className: cls("results") },
        h(
          "header",
          { className: cls("results-heading") },
          h(
            "div",
            { className: cls("results-toolbar") },
            h("h2", { ref: resultHeading, tabIndex: -1, title: resultTitle }, resultTitle),
            (standalone || supportsEndCleanup) && currentRun.dismissedAt && h("span", { role: "status", className: cls("muted") }, "\u5BF9\u6BD4\u5DF2\u7ED3\u675F"),
            canReviewEndedCleanup && button("\u6E05\u7406\u5269\u4F59\u5DE5\u4F5C\u6811", requestEndComparison, {
              disabled: working,
              "aria-haspopup": "dialog"
            })
          ),
          standalone && h(
            "div",
            { className: cls("result-context") + " " + cls("muted") },
            h("span", null, "\u72EC\u7ACB\u5DE5\u4F5C\u53F0"),
            currentRun.baseCommit && h("span", null, "\u7EC4\u5408\u539F\u8D77\u70B9 ", h("code", { title: currentRun.baseCommit }, currentRun.baseCommit.slice(0, 10))),
            currentRun.testCommand && h("span", null, "\u9A8C\u6536 ", h("code", null, currentRun.testCommand)),
            currentRun.attachments.length > 0 && h("span", { title: currentRun.attachments.map((file) => file.name).join("\u3001") }, `${currentRun.attachments.length} \u4E2A\u9644\u4EF6`)
          ),
          nativeMainlineRoute && currentRun.baseCommit && h(
            "div",
            { className: cls("result-context") + " " + cls("muted") },
            h("span", null, "\u7EC4\u5408\u539F\u8D77\u70B9 ", h("code", { title: currentRun.baseCommit }, currentRun.baseCommit.slice(0, 10))),
            currentRun.testCommand && h("span", null, "\u9A8C\u6536 ", h("code", null, currentRun.testCommand))
          ),
          (batches.length > 0 || missingBatch) && h(
            "label",
            { className: cls("result-batches") },
            "\u5E7F\u64AD\u8BB0\u5F55",
            select(
              "\u5E7F\u64AD\u8BB0\u5F55",
              selectedBatch?.id ?? broadcastId ?? "",
              openBroadcastResults,
              [
                ...missingBatch ? [option(broadcastId, "\u627E\u4E0D\u5230\u8FD9\u8F6E\u5E7F\u64AD")] : [],
                ...batches.map((batch, index) => option(
                  batch.id,
                  `${index === 0 ? "\u6700\u65B0\u4E00\u8F6E" : new Date(batch.createdAt).toLocaleString()} \xB7 ${(batch.question || "\u9644\u4EF6\u5E7F\u64AD").slice(0, 60)}`
                )),
                option("", "\u5404\u7A97\u53E3\u6700\u65B0\u7ED3\u679C")
              ],
              working
            )
          ),
          !explicitWorkbenchActions && !workbenchReadOnly && shouldRemindCleanup(currentRun) && h("p", { className: cls("muted") }, "\u672C\u6B21\u5BF9\u6BD4\u5DF2\u5B8C\u6210\uFF0C\u53EF\u5728\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u9884\u89C8\u672A\u91C7\u7EB3\u7684\u5DE5\u4F5C\u6811\u3002"),
          !workbenchReadOnly && applicationStatus(),
          mergeReceipt(currentRun.merges?.at(-1), !workbenchReadOnly),
          mergeReceipt(currentRun.integrations?.at(-1), !workbenchReadOnly),
          pendingMergeReceipt && pendingMergeReceipt.id !== currentRun.merges?.at(-1)?.id && pendingMergeReceipt.id !== currentRun.integrations?.at(-1)?.id && mergeReceipt(pendingMergeReceipt, !workbenchReadOnly),
          olderMergeReceipts.length > 0 && h(
            "details",
            { className: cls("git-merge-preview") },
            h("summary", null, "\u66F4\u65E9\u7684\u5408\u5165\u8BB0\u5F55"),
            ...olderMergeReceipts.map((receipt) => h(
              "div",
              { key: receipt.id },
              h(
                "time",
                { className: cls("muted"), dateTime: "at" in receipt ? receipt.at : receipt.startedAt },
                new Date("at" in receipt ? receipt.at : receipt.startedAt).toLocaleString()
              ),
              mergeReceipt(receipt, false)
            ))
          ),
          (resultStatus || taskCleanupRetry) && h(
            "p",
            { role: "status" },
            resultStatus || "\u91C7\u7EB3\u7684\u7ED3\u679C\u5DF2\u5E26\u56DE\u4E3B\u7EBF\uFF0C\u672A\u9009\u7A97\u53E3\u5C1A\u672A\u5220\u5B8C\u3002",
            taskCleanupRetry?.target.runId === runId && dialogButton("\u91CD\u8BD5\u5220\u9664", () => confirmTaskAdoption(taskCleanupRetry, true), working)
          )
        ),
        !workbenchReadOnly && applicationReview(),
        nextStepBar(),
        diffMatrix(),
        h(
          "div",
          {
            className: cls("result-grid"),
            style: { "--comparison-columns": resultPreset.columns }
          },
          mainlineCard(),
          ...resultRows.map(({ route, isNativeMainline, evidence, batchDispatch, mainlineReference, version, currentProgress, displayedPhase }) => {
            const adoptedResult = adopted?.id === route.id ? currentRun.selection?.resultId : void 0;
            const appliedResult = currentRun.appliedResult?.routeId === route.id ? currentRun.appliedResult.resultId : void 0;
            const currentBatchTarget = !workbenchReadOnly && batchDispatch && !route.cleanedAt && !currentRun.dismissedAt && route.dispatches.some((dispatch) => dispatch.id === batchDispatch.id);
            const canResendBatchTarget = currentBatchTarget && !route.detachedAt && !batchDispatch.result && !batchDispatch.pendingReply && resendableBroadcast.has(batchDispatch.phase);
            const target = version && !version.pending ? { runId, routeId: route.id, resultId: version.result.id } : void 0;
            const versionCwd = version ? version.cwd : route.cwd;
            const removed = version?.cleanedAt ?? (!version ? route.cleanedAt : void 0);
            const purged = version?.purgedAt ?? (!version ? route.purgedAt : void 0);
            const canOpenVersion = !removed && (versionCwd || version && version.sessionId !== route.sessionId);
            const review = application?.target.routeId === route.id && application.target.resultId === target?.resultId ? application : null;
            const applied = appliedResult && appliedResult === target?.resultId;
            const resultModel = version?.result.model || route.model && modelLabel(route.model);
            const waitingForReply = batchDispatch && !version && busyRoutes.has(batchDispatch.phase);
            const canContinue = !workbenchReadOnly && !currentRun.dismissedAt && !removed && !route.cleanedAt && !route.detachedAt && route.cwd && version && !version.pending && version.sessionId === route.sessionId;
            const incomplete = version?.result.status !== "completed";
            const returnedToMainline = Boolean(currentRun.taskAdoption?.confirmedAt && currentRun.taskAdoption.routeId === route.id && currentRun.taskAdoption.resultId === version?.result.id);
            const adoptionStatus = reviewPaneAdoption && !isNativeMainline && version && !version.pending ? comparisonAdoptionEligibility(currentRun, route, version.result) : void 0;
            const canAdoptCard = canContinue && !incomplete && !busyRoutes.has(route.phase) && (!adoptionStatus || adoptionStatus === "eligible" && route.phase === "completed");
            const canBringBackCard = (canAdoptCard || canContinue && adoptionStatus === "adopted" && !busyRoutes.has(route.phase)) && currentRun.nativeWorkbench && currentRun.entry === "task" && !isNativeMainline && !route.releasedWorktree && !returnedToMainline && !mainlineBusy && version?.result.replies.some((reply) => reply.trim());
            const continueLabel = canAdoptCard ? "\u91C7\u7EB3" : adoptionStatus || route.releasedWorktree || incomplete ? continueHere() : returnedToMainline || isNativeMainline && mainlineSelected ? "\u56DE\u5230\u4E3B\u7EBF\u7EE7\u7EED" : adoptedResult !== version?.result.id ? adoptionLabel(currentRun, route) : continueHere();
            const continueHint = continueLabel === bringBackToMainline() ? bringBackHint : continueLabel === continueHere() || canAdoptCard ? continueHereHint : "";
            const canBringBack = !workbenchReadOnly && (legacyTask || currentRun.entry !== "task") && !currentRun.mergeTarget && !isNativeMainline && !route.detachedAt && route.id !== firstWindow?.id && Boolean(applicationDestination) && !currentRun.dismissedAt && !removed && !route.releasedWorktree && !version?.pending;
            const canApplyChanges = canBringBack && version && target && hasApplicableChanges(version.result);
            const canBringAdvice = canBringBack && !canApplyChanges && appendNativeDraft && version?.result.replies.some((reply) => reply.trim());
            const sessionToView = version?.sessionId ?? route.sessionId;
            const canViewSavedConversation = Boolean(supportsEndCleanup && currentRun.dismissedAt && removed && onOpenSession && sessionToView);
            const canViewConversation = !selectedBatch && !route.detachedAt && (canOpenVersion || removed);
            const canMergeThis = singleMergeRoutes.includes(route) && !removed && !version?.pending && (!selectedBatch || version) && (!version || version.result.id === route.result?.id);
            const canOpenVersionCard = canViewSavedConversation || canViewConversation || Boolean(selectedBatch && !removed && !route.detachedAt);
            const hasResultActions = canApplyChanges && !applied || canBringAdvice || canOpenVersionCard || canMergeThis || adopted?.id === route.id;
            return h(
              "article",
              {
                className: cls("result-card"),
                key: route.id,
                "aria-label": isNativeMainline ? "\u4E3B\u7EBF\u7684\u7ED3\u679C" : `${route.title} \u7684\u7ED3\u679C`,
                "data-selected": Boolean(applied || isNativeMainline && mainlineSelected || adoptedResult && adoptedResult === target?.resultId) || void 0
              },
              h(
                "header",
                { className: cls("result-card-heading") },
                h("h3", { title: isNativeMainline ? sourceTitle || mainline?.title || sourceLabel : void 0 }, mainlineReference ? "\u4E3B\u7EBF\u53C2\u8003" : route.title),
                returnedToMainline ? h("span", { className: cls("adopted") }, "\u5DF2\u5E26\u56DE\u4E3B\u7EBF") : applied ? h("span", { className: cls("adopted") }, `\u5DF2\u5E26\u56DE${applicationLabel}`) : isNativeMainline && mainlineSelected ? h("span", { className: cls("adopted") }, "\u5DF2\u4FDD\u7559") : adoptionStatus === "old" ? h("span", { className: cls("muted") }, "\u672C\u8F6E\u672A\u91C7\u7EB3") : adoptedResult === target?.resultId && adoptedResult && h("span", { className: cls("adopted") }, "\u5DF2\u91C7\u7EB3")
              ),
              (resultModel || displayedPhase && !waitingForReply || route.detachedAt) && h(
                "div",
                { className: cls("result-meta") },
                resultModel && h("span", { className: cls("result-model"), title: resultModel }, resultModel),
                displayedPhase && !waitingForReply && h("span", {
                  className: cls("result-status"),
                  "data-phase": displayedPhase,
                  title: routeLabel[displayedPhase]
                }, plainLabels[plainRoutePhase(displayedPhase)]),
                route.detachedAt && h("span", { className: cls("muted") }, "\u5DF2\u79FB\u51FA")
              ),
              isNativeMainline && h(ChildTasks, {
                tasks: mainline?.children ?? prepare?.source.children ?? [],
                known: mainline?.childrenKnown ?? prepare?.source.childrenKnown
              }),
              (selectedBatch ? batchDispatch?.error : route.error) && h(
                "p",
                { className: cls("muted") },
                selectedBatch ? batchDispatch?.error : route.error
              ),
              currentBatchTarget && !batchDispatch.result && !batchDispatch.pendingReply && h(
                "div",
                { className: mp("actions") },
                canResendBatchTarget && button(
                  batchDispatch.phase === "uncertain" ? "\u6838\u5BF9\u5E76\u8865\u53D1\u6B64\u7A97\u53E3" : "\u8865\u53D1\u6B64\u7A97\u53E3",
                  () => retryBroadcast(route, batchDispatch),
                  { disabled: working || broadcasting, "aria-label": `\u8865\u53D1\u672C\u6B21\u5E7F\u64AD \xB7 ${route.title}` }
                ),
                cancellableBroadcast.has(batchDispatch.phase) && button("\u53D6\u6D88\u672C\u6B21\u5F85\u53D1", () => {
                  void mutate(async () => setRun(await call("cancel", { runId, routeId: route.id, dispatchId: batchDispatch.id })));
                }, { disabled: working, "aria-label": `\u53D6\u6D88\u672C\u6B21\u5F85\u53D1 \xB7 ${route.title}` }),
                retryAttachmentTarget === batchDispatch.id && currentRun.broadcasts?.find((batch) => batch.id === batchDispatch.broadcastId)?.attachments?.some((file) => !file.sha256) && h("p", { className: cls("muted") }, "\u65E7\u8BB0\u5F55\u65E0\u6CD5\u6821\u9A8C\u9644\u4EF6\u5185\u5BB9\uFF0C\u8BF7\u786E\u8BA4\u9009\u62E9\u7684\u662F\u5F53\u65F6\u7684\u539F\u6587\u4EF6\u3002"),
                retryAttachmentTarget === batchDispatch.id && h(
                  "label",
                  null,
                  "\u91CD\u65B0\u9009\u62E9\u539F\u9644\u4EF6 ",
                  h("input", {
                    type: "file",
                    multiple: true,
                    disabled: working || broadcasting,
                    "aria-label": `\u91CD\u65B0\u9009\u62E9\u539F\u9644\u4EF6 \xB7 ${route.title}`,
                    onChange: (event) => {
                      const files = event.currentTarget.files;
                      if (files.length) retryBroadcast(route, batchDispatch, files);
                      event.currentTarget.value = "";
                    }
                  })
                )
              ),
              removed && h("p", { className: cls("muted") }, purged ? "\u7A97\u53E3\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\u3002" : directWorktreeCleanupOnly ? "\u539F\u5DE5\u4F5C\u6811\u4E0D\u53EF\u7528\u3002" : "\u7A97\u53E3\u76EE\u5F55\u5DF2\u56DE\u6536\uFF0C\u53EF\u5728\u6E05\u7406\u9884\u89C8\u4E2D\u67E5\u770B\u3002"),
              !selectedBatch && evidence.length > 1 && version && select(
                `${route.title} \u7684\u7ED3\u679C\u7248\u672C`,
                version.result.id,
                (id) => {
                  setVersions((previous) => ({ ...previous, [route.id]: id }));
                  if (application?.target.routeId === route.id) setApplication(null);
                },
                evidence.map(({ result, question: question2 }) => option(
                  result.id,
                  `${new Date(result.createdAt).toLocaleString()} \xB7 ${question2 ?? result.status}${result.id === adoptedResult ? " \xB7 \u5DF2\u91C7\u7EB3\u7248\u672C" : ""}${result.id === appliedResult ? " \xB7 \u5DF2\u5E26\u56DE" + applicationLabel : ""}`
                )),
                working
              ),
              !selectedBatch && version?.question && version.question !== currentRun.question && h("p", { className: cls("reply") }, version.question),
              version?.mode === "steer" && h("p", { className: cls("muted") }, "\u5305\u542B\u672C\u8F6E\u5F15\u5BFC"),
              currentProgress && version && h("p", { className: cls("muted") }, "\u672C\u8F6E\u4ECD\u5728\u8FDB\u884C\uFF0C\u4E0B\u9762\u662F\u4E0A\u6B21\u5B8C\u6210\u7684\u7ED3\u679C\u3002"),
              version && h(ResultOverview, { result: version.result, pending: version.pending }),
              version ? h(EvidenceCard, {
                latest: mainlineReference ? mainline?.result : route.result,
                result: version.result,
                collapseReply: Boolean(selectedBatch),
                pending: version.pending
              }) : h(
                "p",
                { className: cls("muted") + " " + cls("result-empty") },
                batchDispatch ? waitingForReply ? "\u7B49\u5F85\u672C\u8F6E\u56DE\u590D" : "\u672C\u8F6E\u6CA1\u6709\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C" : isNativeMainline && selectedBatch ? "\u672C\u8F6E\u6CA1\u6709\u4E3B\u7EBF\u53C2\u8003" : selectedBatch ? "\u672A\u53C2\u4E0E\u672C\u8F6E\u5E7F\u64AD" : busyRoutes.has(route.phase) ? "\u7B49\u5F85\u6B64\u7A97\u53E3\u7684\u7ED3\u679C" : "\u6B64\u7A97\u53E3\u6CA1\u6709\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C"
              ),
              (canOpenVersion || removed) && h(
                "div",
                { className: mp("actions") + " " + cls("result-decision") },
                canContinue && button(continueLabel, () => {
                  if (canAdoptCard) {
                    if (legacyTask) {
                      requestAdoption(route, version.result.id);
                      return;
                    }
                    if (adoptionStatus) {
                      adoptPane(route, version.result);
                      return;
                    }
                    if (!route.releasedWorktree && !isNativeMainline && adopted?.id !== route.id && version.result.id !== (route.result ?? route.restoredResult)?.id) {
                      if (reviewPaneAdoption) openPaneAdoption(route, version.result.id);
                      else void mutate(async () => {
                        await choose(route, version.result.id);
                      });
                    } else adoptPane(route);
                    return;
                  }
                  if (route.releasedWorktree) {
                    resumeReleasedRoute(route);
                    return;
                  }
                  if (adoptionStatus) {
                    openRoute(route, true, version);
                    return;
                  }
                  if (incomplete) {
                    openRoute(route, true, version);
                    return;
                  }
                  if (returnedToMainline) {
                    openMainline(true);
                    return;
                  }
                  if (isNativeMainline && !mainlineSelected) {
                    requestAdoption(route);
                    return;
                  }
                  if (version.result.id !== adoptedResult && !isNativeMainline) {
                    requestAdoption(route, version.result.id);
                    return;
                  }
                  setSelected([route.id]);
                  openRoute(route, true, version);
                }, {
                  disabled: working,
                  title: continueHint || void 0,
                  "aria-description": continueHint || void 0,
                  "aria-pressed": canAdoptCard ? currentRun.selection?.routeId === route.id : void 0,
                  "aria-label": `${continueLabel} \xB7 ${route.title}`,
                  className: mp("button") + " " + mp("button--primary")
                }),
                canBringBackCard && button(bringBackLabel, () => requestAdoption(route, version.result.id), {
                  disabled: working,
                  "aria-label": `${bringBackLabel} \xB7 ${route.title}`,
                  title: bringBackHint,
                  "aria-description": bringBackHint
                }),
                route.detachedAt && onOpenSession && button("\u6253\u5F00\u4F1A\u8BDD", () => onOpenSession(route.sessionId), { disabled: working }),
                adopting?.routeId === route.id && h(
                  "div",
                  { className: cls("continue-current"), role: "group", "aria-label": "\u7A97\u53E3\u5DF2\u6709\u65B0\u8FDB\u5EA6" },
                  h("span", null, "\u6B64\u7ED3\u679C\u4E4B\u540E\u5DF2\u6709\u65B0\u8FDB\u5EA6\u3002"),
                  button(
                    "\u6309\u5F53\u524D\u8FDB\u5EA6\u7EE7\u7EED",
                    () => adoptPane(route),
                    { disabled: working }
                  ),
                  button("\u53D6\u6D88", () => setAdopting(null), { disabled: working })
                )
              ),
              (versionCwd || hasResultActions || route.instruction) && h(
                "details",
                { className: cls("result-actions") },
                h("summary", { "aria-label": `${route.title} \u7684\u66F4\u591A\u7ED3\u679C\u64CD\u4F5C` }, "\u66F4\u591A"),
                route.instruction && h(
                  "details",
                  null,
                  h("summary", null, "\u5206\u5DE5\u8981\u6C42"),
                  h("p", { className: cls("reply") }, route.instruction)
                ),
                versionCwd && h(
                  "details",
                  { className: cls("route-directory") + " " + cls("muted") },
                  h("summary", null, "\u7A97\u53E3\u76EE\u5F55"),
                  h("p", null, h("code", null, versionCwd))
                ),
                hasResultActions && h(
                  "div",
                  { className: mp("actions") },
                  canMergeThis && singleMergeButton(route),
                  canApplyChanges && target && !applied && button(review ? "\u91CD\u65B0\u9884\u89C8" : `\u9884\u89C8\u5E76\u5E26\u56DE${applicationLabel}`, () => previewApplication(target), {
                    disabled: working,
                    "aria-expanded": Boolean(review)
                  }),
                  canBringAdvice && version && button(`\u628A\u5EFA\u8BAE\u5E26\u56DE${applicationLabel}`, () => bringAdvice(route, version.result), { disabled: working }),
                  canOpenVersionCard && button("\u67E5\u770B\u5BF9\u8BDD", () => {
                    if (canViewSavedConversation) {
                      if (onOpenSession?.(sessionToView) === false) setResultStatus("\u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u6B64\u7A97\u53E3\u7684\u5BF9\u8BDD\u3002");
                    } else openRoute(route, true, version);
                  }, {
                    "aria-label": "\u6253\u5F00 " + route.title,
                    disabled: Boolean(removed && !canViewSavedConversation),
                    title: canViewSavedConversation ? "\u6253\u5F00\u5DF2\u4FDD\u5B58\u7684\u539F\u751F\u5BF9\u8BDD" : removed ? purged ? "\u7A97\u53E3\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664" : unavailableWorktree : void 0
                  }),
                  !workbenchReadOnly && adopted?.id === route.id && button(isNativeMainline ? "\u64A4\u9500\u4FDD\u7559" : "\u64A4\u9500\u91C7\u7EB3", unselect, { disabled: working })
                )
              )
            );
          })
        )
      )
    );
  };
}
export {
  canForgetEntry,
  comparisonAttachmentManifest,
  comparisonRecipients,
  comparisonSections,
  comparisonWindowTitle,
  createComparisonWorkbench,
  frozenVersions,
  matchComparisonAttachments,
  nextStepHint,
  roundChangeCell
};

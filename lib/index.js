import {
  createSessionDeletion,
  createWorkbenchSessionDeletion
} from "./shared/chunk-N6VQVUAP.js";
import {
  installNativeWorktreeHooks
} from "./shared/chunk-JG45CELV.js";
import {
  sessionControllerOf,
  validateComparisonModel
} from "./shared/chunk-YXW6EIEF.js";
import {
  registerComparisonTools
} from "./shared/chunk-HE5PVG3B.js";
import {
  ComparisonService
} from "./shared/chunk-XWKHSERA.js";
import "./shared/chunk-65SZXGBZ.js";
import "./shared/chunk-P63Q5QN6.js";
import "./shared/chunk-6YMVGB6F.js";
import "./shared/chunk-XLJZNQYX.js";
import "./shared/chunk-CWITKULC.js";
import "./shared/chunk-QA7SXFJE.js";
import "./shared/chunk-NYNMGRPU.js";
import "./shared/chunk-OPNT2DWE.js";
import "./shared/chunk-WT2R7KMD.js";
import {
  NativeSessionDeleteError
} from "./shared/chunk-YEZ27QRU.js";
import "./shared/chunk-QV3V4LZM.js";
import "./shared/chunk-MC2ZPSCV.js";
import "./shared/chunk-MGLDPTBS.js";
import "./shared/chunk-TSOCDJCC.js";
import {
  ComparisonError
} from "./shared/chunk-L7R7BN3I.js";
import "./shared/chunk-CC624U6B.js";
import "./shared/chunk-JMN7AQFE.js";
import "./shared/chunk-FSEVUXQS.js";
import "./shared/chunk-QNHZTMLL.js";
import "./shared/chunk-CTT3AUG3.js";
import {
  setPlatformName
} from "./shared/chunk-VUQK5XXH.js";

// ../workbench-core/src/api-transport.ts
var WORKBENCH_API_PREFIX = "/multipane/api";
function createWorkbenchHttpHandler(handlers, options = {}) {
  return async (request, response) => {
    function reply(status, body) {
      if (response.headersSent) {
        response.destroy?.();
        return;
      }
      response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify(body));
    }
    if (options.authorize && !options.authorize(request)) {
      reply(403, { ok: false, error: { code: "forbidden", message: "forbidden" } });
      return;
    }
    try {
      if (request.method !== "POST") throw new ComparisonError("method-error", "POST only", 405);
      const declared = request.headers?.["content-type"];
      const contentType = Array.isArray(declared) ? declared[0] : declared;
      if (contentType?.trim() && !/^application\/json\b/i.test(contentType.trim())) {
        throw new ComparisonError("bad-request", "content-type must be application/json", 415);
      }
      const prefix = WORKBENCH_API_PREFIX + "/";
      const path = new URL(request.url ?? "/", "http://workbench.internal").pathname;
      const handler = path.startsWith(prefix) ? handlers.get(path.slice(prefix.length)) : void 0;
      if (!handler) throw new ComparisonError("not-found", "unknown method", 404);
      const payload = await readPayload(request, options.allowWhitespaceBody === true);
      reply(200, { ok: true, value: await handler(payload) });
    } catch (error) {
      if (error instanceof ComparisonError || error instanceof NativeSessionDeleteError) {
        const status = error instanceof ComparisonError ? error.status : error.code === "not-found" ? 404 : error.code === "unsupported" ? 503 : 409;
        reply(status, { ok: false, error: { code: error.code, message: error.message } });
        return;
      }
      console.warn("[workbench] internal error:", error instanceof Error ? error.message : String(error));
      reply(500, { ok: false, error: { code: "internal", message: "\u670D\u52A1\u5668\u5185\u90E8\u9519\u8BEF\uFF0C\u8BF7\u91CD\u8BD5\u3002" } });
    }
  };
}
async function readPayload(request, allowWhitespaceBody) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 1 << 20) throw new ComparisonError("too-large", "request body too large", 413);
    chunks.push(bytes);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  let payload;
  try {
    payload = JSON.parse((allowWhitespaceBody ? body.trim() : body) || "{}");
  } catch {
    throw new ComparisonError("bad-request", "request body is not valid JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ComparisonError("bad-request", "request body must be a JSON object");
  }
  return payload;
}

// ../workbench-core/src/api.ts
function requireString(payload, key) {
  const value = payload[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ComparisonError("bad-request", 'missing or invalid "' + key + '"');
  }
  return value;
}
function requireSessionId(payload, key) {
  const value = requireString(payload, key);
  if (value === "." || value === ".." || /[\\/:*?"<>|\u0000-\u001f]/.test(value)) {
    throw new ComparisonError("bad-request", 'invalid "' + key + '"');
  }
  return value;
}
function createSessionManagementHandlers(comparisons, sessionDeletion, workbenchDeletion) {
  const handlers = /* @__PURE__ */ new Map();
  handlers.set("native.session.delete.preview", (p) => sessionDeletion.preview(requireSessionId(p, "sessionId")));
  handlers.set("native.session.delete", (p) => sessionDeletion.remove(requireSessionId(p, "sessionId"), requireString(p, "token")));
  handlers.set("comparison.workbench.delete.preview", (p) => workbenchDeletion.preview(requireString(p, "runId")));
  handlers.set("comparison.workbench.delete", (p) => workbenchDeletion.remove(requireString(p, "runId"), requireString(p, "token")));
  handlers.set("comparison.workbench.close", (p) => comparisons.closeBlankWorkbench(requireString(p, "runId"), p.sessionIds, p.keep === true));
  return handlers;
}
function optionalString(payload, key) {
  const value = payload[key];
  if (value === void 0 || value === null || value === "") return void 0;
  if (typeof value !== "string") {
    throw new ComparisonError("bad-request", '"' + key + '" must be a string');
  }
  return value;
}
function mergeIntegration(payload) {
  if (payload.merge === void 0) return;
  if (!payload.merge || typeof payload.merge !== "object" || Array.isArray(payload.merge)) {
    throw new ComparisonError("bad-request", "\u5408\u5165\u63A5\u7EED\u9700\u8981\u786E\u8BA4\u76EE\u6807\u5206\u652F\u3001\u76EE\u5F55\u548C\u91C7\u7EB3\u8BB0\u5F55\u3002");
  }
  const merge = payload.merge;
  return {
    targetBranch: requireString(merge, "targetBranch"),
    targetCwd: requireString(merge, "targetCwd"),
    decisionId: optionalString(merge, "decisionId")
  };
}
function createComparisonHandlers(comparisons, {
  requireWorkbenchWorktrees = false,
  directWorktreeCleanupOnly = false,
  workbenchCleanupActions = false
} = {}) {
  function chatOnlyLaunch(payload) {
    if (requireWorkbenchWorktrees && payload.chatOnly === true) {
      throw new ComparisonError("git-setup-required", "\u65B0\u7A97\u53E3\u9700\u8981\u72EC\u7ACB\u5DE5\u4F5C\u6811\u3002\u8BF7\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0\u4EE5\u51C6\u5907 Git\u3002");
    }
    return payload.chatOnly === true;
  }
  function launchPayload(payload) {
    if (!requireWorkbenchWorktrees || payload.nativeWorkbench !== true) return payload;
    chatOnlyLaunch(payload);
    return { ...payload, requireGitChoice: true };
  }
  const handlers = /* @__PURE__ */ new Map();
  handlers.set("comparison.prepare", (p) => comparisons.prepare(requireString(p, "sourceSessionId"), p.nativeWorkbench === true));
  handlers.set("comparison.projects", () => comparisons.projects());
  handlers.set("comparison.standalone.prepare", (p) => comparisons.prepareStandalone(
    optionalString(p, "cwd"),
    optionalString(p, "contextSessionId"),
    p.layoutManaged === true,
    p.nativeWorkbench === true
  ));
  handlers.set("comparison.standalone.open", (p) => comparisons.openStandalone(launchPayload(p)));
  handlers.set("comparison.layout.model.select", (p) => comparisons.selectLayoutModel(requireString(p, "sessionId"), p.selection));
  handlers.set("comparison.task.model.get", (p) => comparisons.readTaskModel(requireString(p, "sessionId")));
  handlers.set("comparison.task.model.select", (p) => comparisons.selectTaskModel(requireString(p, "sessionId"), p.selection));
  handlers.set("comparison.settings.get", () => comparisons.settings());
  handlers.set("comparison.settings.save", (p) => comparisons.saveSettings(p.settings, p.layoutModelChanges));
  handlers.set("comparison.start", (p) => comparisons.start(launchPayload(p)));
  handlers.set("comparison.get", (p) => comparisons.get(
    requireString(p, "runId"),
    true,
    p.includePreparationProgress === true,
    p.includeResultProgress === true,
    p.view === "workbench" ? "workbench" : void 0
  ));
  handlers.set("comparison.git.status", (p) => comparisons.gitStatus(requireString(p, "runId"), optionalString(p, "routeId"), p.activeOnly === true));
  handlers.set("comparison.git.inspect", (p) => comparisons.inspectGit(requireString(p, "cwd")));
  handlers.set("comparison.git.initial.preview", (p) => comparisons.previewInitialGit(requireString(p, "cwd")));
  handlers.set("comparison.git.initial.commit", (p) => comparisons.commitInitialGit(requireString(p, "cwd"), requireString(p, "fingerprint"), p.paths));
  handlers.set("comparison.git.launch", (p) => comparisons.resumeGitLaunch(requireString(p, "runId"), chatOnlyLaunch(p)));
  handlers.set("comparison.git.integration.preview", (p) => comparisons.previewIntegration(
    requireString(p, "runId"),
    p.routeIds,
    mergeIntegration(p),
    optionalString(p, "continuationResultId"),
    p.continueInTarget === true,
    p.beforeAdoption === true,
    p.adoptionDecisionId === void 0 ? void 0 : requireString(p, "adoptionDecisionId")
  ));
  handlers.set("comparison.git.integration.apply", (p) => comparisons.applyIntegration(
    requireString(p, "runId"),
    requireString(p, "fingerprint"),
    p.routeIds,
    mergeIntegration(p),
    optionalString(p, "continuationResultId"),
    p.continueInTarget === true,
    p.adoptionDecisionId === void 0 ? void 0 : requireString(p, "adoptionDecisionId")
  ));
  if (directWorktreeCleanupOnly || workbenchCleanupActions) {
    handlers.set("comparison.git.integration.cleanup", (p) => comparisons.cleanupAfterIntegration(
      requireString(p, "runId"),
      requireString(p, "integrationId")
    ));
    handlers.set("comparison.git.integration.alternatives.preview", (p) => comparisons.previewIntegrationAlternatives(
      requireString(p, "runId"),
      requireString(p, "routeId"),
      requireString(p, "targetHead")
    ));
    handlers.set("comparison.git.integration.alternatives.cleanup", (p) => comparisons.cleanupIntegrationAlternatives(
      requireString(p, "runId"),
      requireString(p, "integrationId"),
      p.items
    ));
  }
  handlers.set("comparison.git.continuation.preview", (p) => comparisons.previewMergeContinuation(requireString(p, "runId"), requireString(p, "receiptId")));
  handlers.set("comparison.git.merge.continue", (p) => comparisons.continueAfterMerge(
    requireString(p, "runId"),
    requireString(p, "mergeId"),
    optionalString(p, "confirmedHead")
  ));
  handlers.set("comparison.git.integration.continue", (p) => comparisons.continueAfterIntegration(
    requireString(p, "runId"),
    requireString(p, "integrationId"),
    optionalString(p, "confirmedHead")
  ));
  handlers.set("comparison.worktree.list", (p) => comparisons.worktreeOptions(requireString(p, "runId")));
  handlers.set("comparison.worktree.create", (p) => comparisons.createProjectWorktree(requireString(p, "runId"), p.workspace));
  handlers.set("comparison.worktree.set", (p) => comparisons.setWorktree(requireString(p, "runId"), requireString(p, "routeId"), p.workspace));
  if (directWorktreeCleanupOnly || workbenchCleanupActions) {
    handlers.set("comparison.worktree.released", () => comparisons.releasedWorktreeSessions());
    handlers.set("comparison.worktree.resume", (p) => comparisons.resumeReleasedWorktree(requireString(p, "runId"), requireString(p, "routeId")));
  }
  handlers.set("comparison.worktree.cancel", (p) => comparisons.cancelWorktreeTransition(requireString(p, "runId"), requireString(p, "routeId")));
  handlers.set("comparison.worktree.branch", (p) => comparisons.switchWorktreeBranch(requireString(p, "runId"), requireString(p, "routeId"), requireString(p, "branch")));
  handlers.set("comparison.list", (p) => comparisons.list(p.entry === "standalone" ? "" : requireString(p, "sourceSessionId"), p.entry === "standalone" ? "standalone" : void 0));
  handlers.set("comparison.workbenches", (p) => {
    const { archiveFilter } = p;
    if (archiveFilter !== void 0 && archiveFilter !== "active" && archiveFilter !== "archived" && archiveFilter !== "all") {
      throw new ComparisonError("bad-request", "\u65E0\u6548\u7684\u5DE5\u4F5C\u53F0\u5F52\u6863\u7B5B\u9009\u3002");
    }
    return comparisons.workbenches(optionalString(p, "cwd"), optionalString(p, "sessionId"), p.includePending === true, archiveFilter);
  });
  handlers.set("comparison.workbench.rename", (p) => comparisons.renameWorkbench(requireString(p, "runId"), p.title));
  handlers.set("comparison.workbench.dissolve", (p) => comparisons.dissolveWorkbench(requireString(p, "runId")));
  handlers.set("comparison.workbench.archive", (p) => comparisons.setWorkbenchArchived(requireString(p, "runId"), true));
  handlers.set("comparison.workbench.unarchive", (p) => comparisons.setWorkbenchArchived(
    requireString(p, "runId"),
    false,
    optionalString(p, "archivedAt")
  ));
  handlers.set("comparison.workbench.window.detach", (p) => comparisons.setWorkbenchWindowAttached(requireString(p, "runId"), requireString(p, "routeId"), false));
  handlers.set("comparison.workbench.window.attach", (p) => comparisons.setWorkbenchWindowAttached(requireString(p, "runId"), requireString(p, "routeId"), true));
  handlers.set("comparison.workbench.window.order", (p) => comparisons.reorderWorkbenchWindows(requireString(p, "runId"), p.windowIds, p.expectedWindowIds));
  handlers.set("comparison.workbench.resize.preview", (p) => comparisons.previewWorkbenchResize(requireString(p, "runId"), p.layout, p.windowIds));
  handlers.set("comparison.workbench.resize", (p) => comparisons.resizeWorkbench(requireString(p, "runId"), p.layout, p.windowIds, p.removeIds, p.base));
  handlers.set("comparison.notifications", (p) => comparisons.notifications(requireString(p, "sourceSessionId"), optionalString(p, "since"), p.summaryOnly === true));
  handlers.set("comparison.dispatch", (p) => comparisons.dispatch(requireString(p, "runId"), requireString(p, "routeId"), p.receipts));
  handlers.set("comparison.retry", (p) => comparisons.retry(requireString(p, "runId"), optionalString(p, "routeId"), p.fromBaseline === true));
  handlers.set("comparison.followup", (p) => comparisons.followup(requireString(p, "runId"), p));
  handlers.set("comparison.followup.deliver", (p) => comparisons.deliverFollowup(requireString(p, "runId"), p));
  handlers.set("comparison.followup.check", (p) => comparisons.checkFollowup(requireString(p, "runId"), p.routeIds));
  handlers.set("comparison.followup.reserve", (p) => comparisons.reserveFollowup(requireString(p, "runId"), p));
  handlers.set("comparison.followup.retry", (p) => comparisons.retryBroadcastTarget(
    requireString(p, "runId"),
    requireString(p, "broadcastId"),
    requireString(p, "routeId"),
    requireString(p, "dispatchId"),
    p.attachmentReceipts,
    optionalString(p, "uploadError")
  ));
  handlers.set("comparison.selection.cleanup.preview", (p) => comparisons.previewSelectionCleanup(requireString(p, "runId"), requireString(p, "routeId")));
  if (directWorktreeCleanupOnly) {
    handlers.set("comparison.adoption.cleanup.preview", (p) => comparisons.previewAdoptionCleanup(
      requireString(p, "runId"),
      requireString(p, "routeId"),
      optionalString(p, "decisionId"),
      optionalString(p, "integrationId"),
      p.routeIds
    ));
    handlers.set("comparison.adoption.cleanup.apply", (p) => comparisons.cleanupAdoptionAlternatives(
      requireString(p, "runId"),
      requireString(p, "routeId"),
      requireString(p, "decisionId"),
      p.items,
      optionalString(p, "integrationId"),
      p.recheck === true
    ));
  }
  handlers.set("comparison.select", (p) => comparisons.select(
    requireString(p, "runId"),
    requireString(p, "routeId"),
    optionalString(p, "resultId"),
    p.continueCurrent === true,
    optionalString(p, "cleanupFingerprint"),
    p.expectedDecisionId === null ? null : optionalString(p, "expectedDecisionId")
  ));
  handlers.set("comparison.task.adoption.preview", (p) => comparisons.previewTaskAdoption(
    requireString(p, "runId"),
    requireString(p, "routeId"),
    requireString(p, "resultId"),
    p.includeCleanup !== false
  ));
  handlers.set("comparison.task.adoption.confirm", (p) => comparisons.confirmTaskAdoption(requireString(p, "runId"), requireString(p, "routeId"), requireString(p, "resultId"), requireString(p, "fingerprint"), optionalString(p, "cleanupFingerprint")));
  handlers.set("comparison.task.adoption.recovery.preview", (p) => comparisons.previewTaskAdoptionRecovery(requireString(p, "runId")));
  handlers.set("comparison.task.adoption.recovery.resolve", (p) => comparisons.resolveTaskAdoptionRecovery(requireString(p, "runId"), requireString(p, "fingerprint"), p.action));
  handlers.set("comparison.implementation.prepare", (p) => comparisons.prepareImplementation(
    requireString(p, "runId"),
    requireString(p, "routeId"),
    requireString(p, "sessionId"),
    requireString(p, "decisionId"),
    p.initialCommit
  ));
  handlers.set("comparison.cancel", (p) => comparisons.cancel(
    requireString(p, "runId"),
    optionalString(p, "routeId"),
    optionalString(p, "dispatchId"),
    p.preparationOnly === true
  ));
  handlers.set("comparison.dismiss", (p) => comparisons.dismiss(requireString(p, "runId")));
  if (directWorktreeCleanupOnly || workbenchCleanupActions) {
    handlers.set("comparison.dismiss.preview", (p) => comparisons.previewDismissCleanup(requireString(p, "runId")));
    handlers.set("comparison.dismiss.cleanup", (p) => comparisons.cleanupDismissedWorktrees(requireString(p, "runId"), p.items));
  }
  handlers.set("comparison.forget", (p) => comparisons.forgetRun(requireString(p, "runId")).then(() => ({ forgotten: true })));
  handlers.set("comparison.cancelLayout", (p) => comparisons.cancelLayout(requireString(p, "runId")));
  handlers.set("comparison.confirmLayout", (p) => comparisons.confirmLayout(requireString(p, "runId"), p.layout, p.mode));
  handlers.set("comparison.unselect", (p) => comparisons.unselect(requireString(p, "runId")));
  handlers.set("comparison.restore", (p) => comparisons.restore(requireString(p, "runId"), requireString(p, "routeId"), requireString(p, "resultId"), p.createWorktree === true));
  handlers.set("comparison.application.preview", (p) => comparisons.previewApplication(requireString(p, "runId"), requireString(p, "routeId"), requireString(p, "resultId"), p.toMainline === true));
  handlers.set("comparison.application.apply", (p) => comparisons.applyApplication(requireString(p, "runId"), requireString(p, "routeId"), requireString(p, "resultId"), requireString(p, "fingerprint"), p.toMainline === true));
  handlers.set("comparison.application.recheck", (p) => comparisons.recheckApplication(requireString(p, "runId")));
  if (!directWorktreeCleanupOnly) {
    handlers.set("comparison.cleanup.preview", (p) => comparisons.previewCleanup(requireString(p, "runId"), optionalString(p, "worktreeId")));
    handlers.set("comparison.cleanup.apply", (p) => comparisons.cleanup(requireString(p, "runId"), requireString(p, "fingerprint"), optionalString(p, "worktreeId")));
    handlers.set("comparison.cleanup.detached.preview", (p) => comparisons.previewDetachedCleanup(requireString(p, "runId"), p.routeIds));
    handlers.set("comparison.cleanup.detached", (p) => comparisons.cleanupDetached(requireString(p, "runId"), p.routeIds, p.items));
    handlers.set("comparison.cleanup.project.preview", (p) => comparisons.previewProjectCleanup(requireString(p, "cwd")));
    handlers.set("comparison.cleanup.project.apply", (p) => comparisons.cleanupProjectWorktrees(requireString(p, "cwd"), p.items));
    handlers.set("comparison.cleanup.project.restore", (p) => comparisons.changeProjectWorktree(
      requireString(p, "cwd"),
      requireString(p, "id"),
      requireString(p, "fingerprint"),
      "restore"
    ));
    handlers.set("comparison.cleanup.restore", (p) => comparisons.restoreCleaned(
      requireString(p, "runId"),
      requireString(p, "routeId"),
      optionalString(p, "fingerprint"),
      optionalString(p, "worktreeId")
    ));
  }
  handlers.set("comparison.cleanup.delete.preview", (p) => comparisons.previewDirectCleanup(requireString(p, "runId"), p.routeIds));
  handlers.set("comparison.cleanup.delete", (p) => comparisons.deleteDirectCleanup(requireString(p, "runId"), p.items, p.routeIds));
  handlers.set("comparison.cleanup.project.delete.preview", (p) => comparisons.previewDirectProjectCleanup(requireString(p, "cwd"), optionalString(p, "id")));
  handlers.set("comparison.cleanup.project.delete", (p) => comparisons.deleteProjectWorktrees(
    requireString(p, "cwd"),
    p.items,
    p.skipProjectPreview === true
  ));
  handlers.set("comparison.cleanup.project.purge", (p) => comparisons.changeProjectWorktree(
    requireString(p, "cwd"),
    requireString(p, "id"),
    requireString(p, "fingerprint"),
    "purge",
    !directWorktreeCleanupOnly && p.deleteBranch === true ? requireString(p, "branchFingerprint") : void 0,
    directWorktreeCleanupOnly
  ));
  handlers.set("comparison.cleanup.purge", (p) => comparisons.purgeCleaned(
    requireString(p, "runId"),
    requireString(p, "routeId"),
    requireString(p, "fingerprint"),
    optionalString(p, "worktreeId"),
    !directWorktreeCleanupOnly && p.deleteBranch === true ? requireString(p, "branchFingerprint") : void 0,
    directWorktreeCleanupOnly
  ));
  return handlers;
}

// src/index.ts
var name = "dsh-multipane";
var inject = ["webServer", "sessions", "connection", "agents", "sessionController", "workingDirectory", "sessionPersistence", "loader"];
var errorMessage = (error) => error instanceof Error ? error.message : String(error);
function apply(ctx) {
  setPlatformName("DSH");
  const comparisons = new ComparisonService(ctx, {
    directWorktreeCleanupOnly: true,
    keepOtherWindowsOnAdoption: true,
    validateModel: (model) => validateComparisonModel(ctx, model),
    models: async () => {
      const catalog = await sessionControllerOf(ctx).modelCatalog?.();
      return (catalog?.groups ?? []).flatMap((group) => group.models.map((model) => ({
        provider: group.id,
        model: model.id,
        name: model.name
      })));
    }
  });
  const sessionDeletion = createSessionDeletion(comparisons.native.nativeSessionDeletion, comparisons);
  const workbenchDeletion = createWorkbenchSessionDeletion(comparisons.workbenchSessionDeletion, comparisons);
  ctx.effect(() => comparisons.activate(), "multipane: comparison lifecycle");
  const prepareNativeWorktree = installNativeWorktreeHooks(ctx, comparisons);
  ctx.on?.("workspace/session-unarchiving", async ({ sessionId }) => {
    await comparisons.noteIndividuallyRestoredMember(sessionId).catch((error) => {
      console.warn("[\u8BF7\u5916\u63F4] \u6682\u65F6\u65E0\u6CD5\u4FDD\u5B58\u5B50\u4F1A\u8BDD\u7684\u4FA7\u680F\u663E\u793A\u72B6\u6001\uFF1A", errorMessage(error));
    });
  });
  ctx.effect(() => {
    const logError = (error) => console.warn("[\u8BF7\u5916\u63F4] \u4F1A\u8BDD\u6C38\u4E45\u5220\u9664\u5C1A\u672A\u5B8C\u6210\uFF1A", errorMessage(error));
    void sessionDeletion.resume(logError).catch(logError).then(() => workbenchDeletion.resume(logError)).catch(logError);
  }, "multipane: resume confirmed session deletions");
  if (ctx.inject) ctx.inject(["tools"], (scope) => registerComparisonTools(scope, comparisons));
  else if (ctx.get?.("tools")) registerComparisonTools(ctx, comparisons);
  const handlers = createSessionManagementHandlers(comparisons, sessionDeletion, workbenchDeletion);
  handlers.set("native.worktree.prepare", async (p) => {
    const sessionId = requireSessionId(p, "sessionId");
    const cwd = await comparisons.native.readSessionDirectory(sessionId);
    return { restored: await prepareNativeWorktree(sessionId, cwd) };
  });
  for (const [method, handler2] of createComparisonHandlers(comparisons, {
    requireWorkbenchWorktrees: true,
    directWorktreeCleanupOnly: true
  })) {
    handlers.set(method, (p) => {
      if (Array.isArray(p.admittingSessionIds) && p.admittingSessionIds.length) {
        const hints = p.admittingSessionIds.slice(0, 64);
        const ids = hints.flatMap((sessionId) => {
          try {
            return [requireSessionId({ sessionId }, "sessionId")];
          } catch {
            return [];
          }
        });
        return comparisons.native.withNativePromptHints(ids, () => handler2(p));
      }
      return handler2(p);
    });
  }
  const handler = createWorkbenchHttpHandler(handlers, {
    allowWhitespaceBody: true,
    authorize: (request) => ctx.connection.requestRejection(request) === void 0
  });
  ctx.effect(() => ctx.webServer.register({ kind: "prefix", path: WORKBENCH_API_PREFIX, handler }), "dsh-multipane: api");
}
export {
  apply,
  inject,
  name
};

import {
  sessionControllerOf
} from "./chunk-YXW6EIEF.js";
import {
  wrapNativeWorktreeMethod
} from "./chunk-OPNT2DWE.js";

// src/native-worktree-hooks.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
function committedCwd(ctx, session, agent) {
  if (session === void 0) return void 0;
  try {
    const directories = agent?.ctx?.get?.("workingDirectory") ?? ctx.get?.("workingDirectory");
    const current = directories?.get?.(session);
    return typeof current === "string" && isAbsolute(current) ? current : void 0;
  } catch {
    return void 0;
  }
}
function installNativeWorktreeHooks(ctx, comparisons) {
  ctx.effect(() => wrapNativeWorktreeMethod(sessionControllerOf(ctx), "prompt", ([request], next) => {
    const sessionId = request?.sessionId;
    return typeof sessionId === "string" ? comparisons.native.withNativePrompt(sessionId, next) : next();
  }), "multipane: native prompt admission");
  async function prepareNativeWorktree(sessionId, cwd, signal) {
    signal?.throwIfAborted();
    if (!cwd || sessionId && ctx.get?.("workspaceRegistry")?.archivedSessionIds?.includes(sessionId)) return false;
    const directoryExists = () => stat(cwd).then((info) => info.isDirectory(), () => false);
    if (await directoryExists()) return false;
    return comparisons.withWorktreeContinuation(cwd, async () => {
      signal?.throwIfAborted();
      return directoryExists();
    }, true);
  }
  const fileCandidateSession = new AsyncLocalStorage();
  ctx.inject?.(["sessionFileReferences"], (scope) => {
    scope.effect(() => wrapNativeWorktreeMethod(scope.get("sessionFileReferences"), "list", ([candidate], next) => {
      const agent = candidate;
      const sessionId = agent?.session?.header.id;
      return sessionId ? fileCandidateSession.run(sessionId, next) : next();
    }), "multipane: resume worktree for native file candidates");
  });
  ctx.on?.("working-directory/access", async ({ agent, path, signal }, next) => {
    if (path !== null) return next();
    const cwd = committedCwd(ctx, agent.session, agent);
    if (!cwd) return next();
    const id = agent.session.header.id;
    const archived = id && ctx.get?.("workspaceRegistry")?.archivedSessionIds?.includes(id);
    const shouldRestore = !archived && (agent.status === "running" || Boolean(id && fileCandidateSession.getStore() === id));
    signal.throwIfAborted();
    return comparisons.withWorktreeContinuation(cwd, () => {
      signal.throwIfAborted();
      return next();
    }, shouldRestore);
  });
  return prepareNativeWorktree;
}

export {
  installNativeWorktreeHooks
};

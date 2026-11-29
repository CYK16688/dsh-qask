import {
  installNativeWorktreeSkills
} from "./shared/chunk-P2SXTWQ2.js";

// src/native-workbench-client.ts
var G = globalThis;
function installNativeWorkbenchInput(ctx, prepare, rankByName) {
  const catalogs = {};
  ctx.inject?.(["inputTriggers"], (scope) => {
    scope.effect(
      () => installNativeWorktreeSkills(
        scope.inputTriggers,
        (sessionId) => ctx.sessions.binding?.(sessionId),
        prepare,
        catalogs,
        rankByName
      ),
      "multipane: resume worktree for the native skill menu"
    );
  });
  for (const key of ["skills", "fileReferences"]) {
    ctx.inject?.(["remote", "remote." + key], (scope) => {
      scope.effect(() => {
        if (key === "skills") {
          catalogs.skills = { list: ({ sessionId }, signal) => scope.remote.skills.list({ sessionId }, signal) };
        } else catalogs.fileReferences = scope.remote.fileReferences;
        return () => {
          delete catalogs[key];
        };
      }, "multipane: broadcast " + key);
    });
  }
  return catalogs;
}
function createNativeWorkspaceClient(ctx) {
  let openWorkspacePath;
  ctx.inject?.(["remote", "remote.session"], (scope) => {
    scope.effect(() => {
      openWorkspacePath = async (path) => {
        try {
          const result = await scope.remote.session.openWorkspacePath({ path }, G.AbortSignal.timeout(1e4));
          return result?.ok === true && result.value?.opened === true;
        } catch {
          return false;
        }
      };
      return () => {
        openWorkspacePath = void 0;
      };
    }, "multipane: open workspace path");
  });
  function directoryPicker() {
    const desktop = G.__DSH_DIRECTORY_PICKER__;
    if (typeof desktop?.pick === "function") return async () => await desktop.pick() ?? void 0;
    const workspace = ctx.get?.("uiWorkspace");
    if (typeof workspace?.pickDirectory === "function") return async () => await workspace.pickDirectory() ?? void 0;
    const remote = ctx.get?.("remote")?.directoryPicker;
    if (typeof remote?.pick !== "function") return;
    return async () => {
      const picked = await remote.pick();
      if (!picked.ok) throw new Error(picked.error?.message || "\u65E0\u6CD5\u6253\u5F00\u76EE\u5F55\u9009\u62E9\u5668\u3002");
      return picked.value ?? void 0;
    };
  }
  async function registerProjectDirectory(path) {
    const workspaces = ctx.get?.("workspaces") ?? ctx.workspaces;
    if (typeof workspaces?.create !== "function") throw new Error("\u5F53\u524D DSH \u65E0\u6CD5\u6DFB\u52A0\u9879\u76EE\u3002");
    const workspace = await workspaces.create({ path });
    if (typeof workspace?.path !== "string" || !workspace.path) throw new Error("DSH \u672A\u8FD4\u56DE\u9879\u76EE\u76EE\u5F55\uFF0C\u8BF7\u91CD\u8BD5\u3002");
    return workspace.path;
  }
  function canOpenSession() {
    return typeof ctx.get?.("uiWorkspace")?.openSession === "function";
  }
  function openNativeSession(sessionId) {
    const workspace = ctx.get?.("uiWorkspace");
    if (!sessionId || typeof workspace?.openSession !== "function") return false;
    try {
      workspace.openSession(sessionId);
      return true;
    } catch {
      return false;
    }
  }
  function canReviewWorkspaceChanges() {
    const sidebar = ctx.get?.("sidebarRight");
    return typeof sidebar?.openResource === "function" && typeof sidebar?.mounted?.subscribe === "function" && Boolean(ctx.get?.("sidebarRightTabs")?.get?.("forge-changes"));
  }
  function reviewWorkspaceChanges(sessionId) {
    if (!canReviewWorkspaceChanges()) return false;
    const sidebar = ctx.get("sidebarRight");
    let release;
    let timer;
    const stop = () => {
      release?.();
      clearTimeout(timer);
    };
    const open = () => {
      if (sidebar.mounted.getSnapshot() !== sessionId) return;
      stop();
      try {
        sidebar.openResource(`dsh-resource://forge-changes/${encodeURIComponent(sessionId)}/local`);
      } catch {
      }
    };
    release = sidebar.mounted.subscribe(() => queueMicrotask(open));
    timer = setTimeout(stop, 3e3);
    if (!openNativeSession(sessionId)) {
      stop();
      return false;
    }
    open();
    return true;
  }
  return {
    directoryPicker,
    registerProjectDirectory,
    canOpenSession,
    openNativeSession,
    openWorkspaceDirectory: (path) => openWorkspacePath?.(path) ?? Promise.resolve(false),
    canReviewWorkspaceChanges,
    reviewWorkspaceChanges
  };
}
export {
  createNativeWorkspaceClient,
  installNativeWorkbenchInput
};

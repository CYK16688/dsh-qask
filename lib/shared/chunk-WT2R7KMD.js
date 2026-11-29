import {
  NativeSessionDeleteError
} from "./chunk-YEZ27QRU.js";

// src/session-delete-native.ts
import { createHash } from "node:crypto";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
var logFilename = /^session(?:\.v([1-9]\d*))?\.jsonl(?:\.zstd)?$/;
var busyText = "\u6B64\u4F1A\u8BDD\u6216\u5176\u5B50\u4EFB\u52A1\u4ECD\u5728\u8FD0\u884C\uFF0C\u6216\u6709\u5F85\u5904\u7406\u6D88\u606F\u3002\u8BF7\u5148\u7ED3\u675F\u518D\u5220\u9664\u3002";
var occupiedText = "DSH \u4ECD\u5728\u4F7F\u7528\u6B64\u4F1A\u8BDD\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
var storageText = "\u5F53\u524D DSH \u65E0\u6CD5\u5B89\u5168\u786E\u8BA4\u6B64\u4F1A\u8BDD\u7684\u8BB0\u5F55\u4F4D\u7F6E\u3002";
function absolutePath(value) {
  return typeof value === "string" && isAbsolute(value) && !value.includes("\0");
}
function validSessionId(id) {
  if (typeof id !== "string" || !id || id.length > 512 || /[/\\\0]/.test(id) || id === "." || id === "..") {
    throw new NativeSessionDeleteError("unsupported", "\u65E0\u6CD5\u8BC6\u522B\u6B64 DSH \u4F1A\u8BDD\u3002");
  }
}
function expectRevision(revision, expected) {
  if (expected !== void 0 && expected !== revision) {
    throw new NativeSessionDeleteError("stale", "\u4F1A\u8BDD\u8BB0\u5F55\u6216\u6210\u679C\u76EE\u5F55\u5DF2\u7ECF\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u5220\u9664\u786E\u8BA4\u3002");
  }
}
function createNativeSessionDeletion(ctx, lifecycle = {}) {
  const service = (key) => ctx.get?.(key) ?? ctx[key];
  const persistence = () => {
    const store = service("sessionPersistence");
    if (!absolutePath(store?.root) || typeof store.stat !== "function" || typeof store.locate !== "function" || typeof store.acquireLease !== "function" || typeof store.readGenerationHeader !== "function") {
      throw new NativeSessionDeleteError("unsupported", storageText);
    }
    return store;
  };
  const workspace = () => {
    const registry = service("workspaceRegistry");
    if (typeof registry?.archiveSession !== "function" || typeof registry?.unarchiveSession !== "function" || typeof registry?.unpinSession !== "function" || typeof registry?.list !== "function") {
      throw new NativeSessionDeleteError("unsupported", "\u5F53\u524D DSH \u65E0\u6CD5\u5B89\u5168\u66F4\u65B0\u4F1A\u8BDD\u5217\u8868\u3002");
    }
    return registry;
  };
  const live = (id) => Boolean(service("sessions")?.get?.(id) || service("agents")?.get?.(id));
  const inflight = /* @__PURE__ */ new Set();
  async function activity(id, values) {
    const agent = service("agents")?.get?.(id);
    const inbox = values?.inbox;
    if (agent && agent.status !== "idle" || agent?.inbox?.hasPending || inbox?.["next-turn"]?.length || inbox?.["next-step"]?.length) return busyText;
    if (typeof ctx.waterfall !== "function") {
      throw new NativeSessionDeleteError("unsupported", "\u5F53\u524D DSH \u65E0\u6CD5\u9A8C\u8BC1\u4F1A\u8BDD\u7684\u6D3B\u52A8\u72B6\u6001\u3002");
    }
    const active = await ctx.waterfall("workspace/session-activity", { sessionId: id }, () => Promise.resolve([]));
    if (!Array.isArray(active)) throw new NativeSessionDeleteError("unsupported", "\u65E0\u6CD5\u9A8C\u8BC1 DSH \u4F1A\u8BDD\u7684\u6D3B\u52A8\u72B6\u6001\u3002");
    return active.length ? busyText : void 0;
  }
  async function location(id, store = persistence()) {
    const info = await store.stat(id);
    if (!info) return;
    const path = info.location?.path;
    if (info.header?.id !== id || info.location?.kind !== "jsonl" || !absolutePath(path) || !logFilename.test(basename(path)) || typeof info.revision !== "string") {
      throw new NativeSessionDeleteError("unsupported", storageText);
    }
    const currentPath = store.locate(info.header)?.path;
    if (!absolutePath(currentPath) || dirname(currentPath) !== dirname(path)) {
      throw new NativeSessionDeleteError("unsupported", storageText);
    }
    const root = await realpath(store.root);
    const recordDirectory = dirname(path);
    const parts = relative(store.root, recordDirectory).split(sep);
    if (parts.length !== 2 || parts.some((part) => !part || part === ".." || part === ".") || await realpath(recordDirectory) !== join(root, ...parts) || !(await lstat(path)).isFile()) {
      throw new NativeSessionDeleteError("unsupported", storageText);
    }
    return { info, path, recordDirectory };
  }
  async function inspect(id, store = persistence(), parentSessionId) {
    const target = await location(id, store);
    if (!target) throw new NativeSessionDeleteError("not-found", "\u627E\u4E0D\u5230\u6B64 DSH \u4F1A\u8BDD\u3002");
    const query = service("sessionQuery");
    if (typeof query?.observeSession !== "function") throw new NativeSessionDeleteError("unsupported", storageText);
    const observation = await query.observeSession(id);
    try {
      const { header, events, projections } = observation;
      if (header?.id !== id || !Array.isArray(events)) throw new NativeSessionDeleteError("unsupported", storageText);
      if (parentSessionId !== void 0 && (header.origin !== "subagent" || header.parentSession !== parentSessionId)) {
        throw new NativeSessionDeleteError("stale", "\u5B50\u4F1A\u8BDD\u7684\u5BBF\u4E3B\u5F52\u5C5E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5220\u9664\u3002");
      }
      if (header.origin === "subagent" && parentSessionId === void 0 && !lifecycle.allowSubagent?.(id, header.parentSession)) {
        throw new NativeSessionDeleteError("unsupported", "\u6B64\u5B50\u4EFB\u52A1\u7531\u4E0A\u7EA7\u4F1A\u8BDD\u7BA1\u7406\uFF0C\u5F53\u524D DSH \u65E0\u6CD5\u5355\u72EC\u6C38\u4E45\u5220\u9664\u3002");
      }
      const values = projections?.values;
      const directories = /* @__PURE__ */ new Set();
      if (absolutePath(header.cwd)) directories.add(header.cwd);
      for (const event of events) {
        if (event.type === "working-directory/change" && absolutePath(event.data?.cwd)) directories.add(event.data.cwd);
      }
      const cwd = [values?.workingDirectory, [...directories].at(-1), service("workingDirectory")?.defaultDirectory].find(absolutePath) ?? "";
      if (cwd) directories.add(cwd);
      if ((await readdir(target.recordDirectory)).some((name) => name !== "session.lock" && !logFilename.test(name))) {
        directories.add(target.recordDirectory);
      }
      const title = typeof values?.title === "string" ? values.title.trim() : "";
      const revision = createHash("sha256").update(JSON.stringify([
        target.info.revision,
        events.length,
        events.at(-1)?.seq,
        [...directories]
      ])).digest("hex");
      if ((await store.stat(id))?.revision !== target.info.revision) {
        throw new NativeSessionDeleteError("stale", "\u4F1A\u8BDD\u521A\u521A\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u5220\u9664\u786E\u8BA4\u3002");
      }
      const blockedReason = await activity(id, values);
      return {
        sessionId: id,
        title: title || "\u672A\u547D\u540D\u4F1A\u8BDD",
        cwd,
        artifactDirectories: [...directories],
        revision,
        requiresRestart: live(id) && !lifecycle.canReleaseIdle?.(id),
        ...blockedReason && { blockedReason }
      };
    } finally {
      observation[Symbol.dispose]?.();
    }
  }
  async function assertCold(id) {
    const blocked = await activity(id);
    if (blocked) throw new NativeSessionDeleteError("busy", blocked);
    if (live(id)) throw new NativeSessionDeleteError("busy", occupiedText);
  }
  async function removeIndex(id, registry) {
    for (const project of registry.list()) {
      if (project.sessionIds.includes(id)) await project.detachSession(id);
    }
    const projectionTable = service("sessionProjectionCache")?.table;
    if (typeof projectionTable?.delete === "function") await projectionTable.delete(id);
    const query = service("sessionQuery");
    if (typeof query?.searchSessions === "function") {
      try {
        await query.searchSessions({ query: id, limit: 1 });
      } catch (error) {
        if (error?.code !== "SESSION_QUERY_SEARCH_DISABLED") throw error;
      }
    }
    ctx.emit?.("api-session/removed", id);
    await registry.unpinSession(id);
    await registry.unarchiveSession(id);
  }
  return {
    async descendants(sessionId, confirmed) {
      const rows = await service("subagents")?.listDescendants?.(sessionId);
      if (!Array.isArray(rows)) throw new NativeSessionDeleteError("unsupported", "\u5F53\u524D DSH \u65E0\u6CD5\u6838\u5BF9\u5B50\u4F1A\u8BDD\u3002");
      const seen = /* @__PURE__ */ new Set([sessionId]);
      const result = [];
      for (const row of rows) {
        const { id, parentId, kind, mode, reason } = row ?? {};
        if (typeof id !== "string" || !id || seen.has(id) || !seen.has(parentId)) {
          throw new NativeSessionDeleteError("unsupported", "\u65E0\u6CD5\u6838\u5BF9\u7EC4\u5408\u4E2D\u7684\u5B50\u4F1A\u8BDD\u5F52\u5C5E\u3002");
        }
        if (kind === "diagnostic" && reason === "unavailable" && confirmed.get(id) === parentId && !await persistence().stat(id)) {
          result.push({ sessionId: id, parentSessionId: parentId });
          continue;
        }
        if (kind !== "child" || !["one-shot", "continuable", "external"].includes(mode)) {
          throw new NativeSessionDeleteError("unsupported", "\u65E0\u6CD5\u6838\u5BF9\u7EC4\u5408\u4E2D\u7684\u5B50\u4F1A\u8BDD\u5F52\u5C5E\u3002");
        }
        result.push({ sessionId: id, parentSessionId: parentId, ...mode === "external" ? { external: true } : {} });
        if (mode === "external") continue;
        seen.add(id);
      }
      return result;
    },
    async preview(sessionId, options = {}) {
      validSessionId(sessionId);
      workspace();
      const agent = service("agents")?.get?.(sessionId);
      const sessions = service("sessions");
      if (agent?.status === "idle" && !agent.inbox?.hasPending && lifecycle.canReleaseIdle?.(sessionId) && typeof sessions?.flush === "function") await sessions.flush(agent.session);
      return inspect(sessionId, void 0, options.parentSessionId);
    },
    async archive(sessionId, options = {}) {
      validSessionId(sessionId);
      const preview = await inspect(sessionId);
      expectRevision(preview.revision, options.expectedRevision);
      if (preview.blockedReason) throw new NativeSessionDeleteError("busy", preview.blockedReason);
      try {
        await workspace().archiveSession(sessionId);
      } catch (error) {
        if (error?.name === "WorkspaceActiveSessionError") throw new NativeSessionDeleteError("busy", busyText);
        throw error;
      }
    },
    async remove(sessionId, options = {}) {
      validSessionId(sessionId);
      if (inflight.has(sessionId)) throw new NativeSessionDeleteError("busy", "\u6B63\u5728\u5220\u9664\u6B64\u4F1A\u8BDD\u3002");
      inflight.add(sessionId);
      try {
        const store = persistence();
        const registry = workspace();
        if (live(sessionId) && lifecycle.canReleaseIdle?.(sessionId) && lifecycle.releaseIdle) {
          const beforeRelease = await inspect(sessionId, store, options.parentSessionId);
          expectRevision(beforeRelease.revision, options.expectedRevision);
          if (beforeRelease.blockedReason) throw new NativeSessionDeleteError("busy", beforeRelease.blockedReason);
          await lifecycle.releaseIdle(sessionId);
        }
        await assertCold(sessionId);
        const first = await location(sessionId, store);
        if (!first) {
          await removeIndex(sessionId, registry);
          return;
        }
        let lease;
        try {
          const lock = await lstat(join(first.recordDirectory, "session.lock")).catch((error) => {
            if (error?.code !== "ENOENT") throw error;
          });
          if (lock && (!lock.isFile() || lock.nlink !== 1)) {
            throw new NativeSessionDeleteError("unsupported", storageText);
          }
          lease = await store.acquireLease(sessionId, first.info.header.cwd, first.recordDirectory);
        } catch (error) {
          if (error?.name === "SessionAlreadyOwnedError") throw new NativeSessionDeleteError("busy", occupiedText);
          throw error;
        }
        try {
          const target = await location(sessionId, store);
          if (!target || target.recordDirectory !== first.recordDirectory) {
            throw new NativeSessionDeleteError("stale", "\u4F1A\u8BDD\u8BB0\u5F55\u4F4D\u7F6E\u5DF2\u7ECF\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u5220\u9664\u786E\u8BA4\u3002");
          }
          const preview = await inspect(sessionId, store, options.parentSessionId);
          expectRevision(preview.revision, options.expectedRevision);
          if (preview.blockedReason) throw new NativeSessionDeleteError("busy", preview.blockedReason);
          const logs = [];
          for (const name of await readdir(target.recordDirectory)) {
            const match = logFilename.exec(name);
            if (!match) continue;
            const path = join(target.recordDirectory, name);
            if (!(await lstat(path)).isFile()) throw new NativeSessionDeleteError("unsupported", storageText);
            const old = await store.readGenerationHeader({ sourcePath: path, sourceVersion: Number(match[1] ?? 0) }, sessionId);
            if (old?.header?.id !== sessionId) throw new NativeSessionDeleteError("unsupported", storageText);
            logs.push(path);
          }
          if (!logs.includes(target.path)) throw new NativeSessionDeleteError("stale", "\u4F1A\u8BDD\u8BB0\u5F55\u5DF2\u7ECF\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u5220\u9664\u786E\u8BA4\u3002");
          await assertCold(sessionId);
          await registry.archiveSession(sessionId);
          for (const path of logs) if (path !== target.path) await unlink(path);
          await unlink(target.path);
          if (await store.stat(sessionId)) throw new NativeSessionDeleteError("stale", "DSH \u4ECD\u80FD\u8BFB\u53D6\u6B64\u4F1A\u8BDD\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002");
          await removeIndex(sessionId, registry);
        } finally {
          await lease.release();
        }
      } finally {
        inflight.delete(sessionId);
      }
    }
  };
}

export {
  createNativeSessionDeletion
};

import {
  panesSessionRemovalImpact
} from "./chunk-65SZXGBZ.js";
import {
  NativeSessionDeleteError
} from "./chunk-YEZ27QRU.js";
import {
  ComparisonError
} from "./chunk-L7R7BN3I.js";
import {
  workbenchDataHome
} from "./chunk-CC624U6B.js";
import {
  platformName
} from "./chunk-VUQK5XXH.js";

// ../workbench-core/src/session-deletion.ts
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
var validId = (id) => id.length > 0 && id.length <= 240 && id !== "." && id !== ".." && !/[\\/:*?"<>|\u0000-\u001f]/.test(id);
function createSessionDeletion(native, comparisons, directory = join(workbenchDataHome(), "plugin-data", "dsh-multipane", "session-deletions"), hostName = platformName()) {
  const previews = /* @__PURE__ */ new Map();
  const running = /* @__PURE__ */ new Set();
  const pendingPath = (id) => join(directory, id + ".json");
  async function impact(sessionId) {
    const session = await native.preview(sessionId);
    if (session.blockedReason || session.requiresRestart) {
      throw new NativeSessionDeleteError("busy", session.blockedReason ?? "\u6B64\u4F1A\u8BDD\u6682\u65F6\u65E0\u6CD5\u91CA\u653E\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
    }
    const workbench = await comparisons.sessionRemovalImpact(sessionId);
    return {
      session,
      directories: [.../* @__PURE__ */ new Set([...session.artifactDirectories, ...workbench.directories])].sort(),
      workbenches: [...new Set(workbench.workbenches)].sort()
    };
  }
  async function preview(sessionId) {
    if (!validId(sessionId)) throw new NativeSessionDeleteError("unsupported", `\u65E0\u6CD5\u8BC6\u522B\u6B64 ${hostName} \u4F1A\u8BDD\u3002`);
    const data = await impact(sessionId);
    for (const [id, entry] of previews) if (entry.expiresAt <= Date.now()) previews.delete(id);
    const token = randomUUID();
    previews.set(sessionId, {
      token,
      revision: data.session.revision,
      impact: JSON.stringify([data.directories, data.workbenches]),
      expiresAt: Date.now() + 5 * 6e4
    });
    return {
      title: data.session.title,
      directories: data.directories,
      workbenches: data.workbenches,
      requiresRestart: false,
      token
    };
  }
  async function finish(job) {
    await comparisons.forgetSession(job.sessionId, () => native.remove(job.sessionId, { expectedRevision: job.revision }));
    await rm(pendingPath(job.sessionId), { force: true });
  }
  async function readJob(sessionId) {
    const job = JSON.parse(await readFile(pendingPath(sessionId), "utf8"));
    if (job.sessionId !== sessionId || typeof job.revision !== "string" || !job.revision) {
      throw new Error("\u65E0\u6CD5\u8BFB\u53D6\u5DF2\u786E\u8BA4\u7684\u4F1A\u8BDD\u5220\u9664\u4EFB\u52A1\u3002");
    }
    return job;
  }
  async function remove(sessionId, token) {
    const recorded = previews.get(sessionId);
    if (!recorded || recorded.token !== token || recorded.expiresAt <= Date.now()) {
      throw new NativeSessionDeleteError("stale", "\u5220\u9664\u786E\u8BA4\u5DF2\u8FC7\u671F\u3002");
    }
    if (running.has(sessionId)) throw new NativeSessionDeleteError("busy", "\u6B63\u5728\u5220\u9664\u8FD9\u4E2A\u4F1A\u8BDD\u3002");
    running.add(sessionId);
    try {
      const data = await impact(sessionId);
      if (data.session.revision !== recorded.revision || JSON.stringify([data.directories, data.workbenches]) !== recorded.impact) {
        if (previews.get(sessionId) === recorded) previews.delete(sessionId);
        throw new NativeSessionDeleteError("stale", "\u4F1A\u8BDD\u6216\u5173\u8054\u76EE\u5F55\u5DF2\u53D8\u5316\u3002");
      }
      const job = { sessionId, revision: recorded.revision };
      await mkdir(directory, { recursive: true, mode: 448 });
      let created = false;
      try {
        await writeFile(pendingPath(sessionId), JSON.stringify(job) + "\n", { flag: "wx", mode: 384 });
        created = true;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if ((await readJob(sessionId)).revision !== job.revision) {
          throw new NativeSessionDeleteError("busy", "\u6B64\u4F1A\u8BDD\u5DF2\u6709\u672A\u5B8C\u6210\u7684\u5220\u9664\u4EFB\u52A1\uFF0C\u4E14\u4F1A\u8BDD\u8BB0\u5F55\u5DF2\u53D8\u5316\u3002");
        }
      }
      previews.delete(sessionId);
      try {
        await finish(job);
        return { status: "removed" };
      } catch (error) {
        if (error instanceof NativeSessionDeleteError && (error.code === "busy" || error.code === "stale" || error.code === "unsupported") || error instanceof ComparisonError && error.code === "busy") {
          if (created) await rm(pendingPath(sessionId), { force: true });
          throw error;
        }
        throw new Error("\u5220\u9664\u5C1A\u672A\u5B8C\u6210\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u540E\u518D\u8BD5\u3002", { cause: error });
      }
    } finally {
      running.delete(sessionId);
    }
  }
  async function resume(onError) {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const id = entry.name.slice(0, -5);
      if (!entry.isFile() || !entry.name.endsWith(".json") || !validId(id) || running.has(id)) continue;
      running.add(id);
      try {
        await finish(await readJob(id));
      } catch (error) {
        if (error instanceof NativeSessionDeleteError && error.code === "stale") await rm(pendingPath(id), { force: true });
        onError(error);
      } finally {
        running.delete(id);
      }
    }
  }
  return { preview, remove, resume };
}
function createWorkbenchSessionDeletion(native, comparisons, isActiveSessionError) {
  const previews = /* @__PURE__ */ new Map();
  async function inspect(sessionId, parentSessionId) {
    if (!validId(sessionId)) throw new NativeSessionDeleteError("unsupported", "\u65E0\u6CD5\u6838\u5BF9\u7EC4\u5408\u4E2D\u7684\u4F1A\u8BDD\u3002");
    try {
      const result = await native.preview(sessionId, { parentSessionId });
      if (result.blockedReason) throw new NativeSessionDeleteError("busy", result.blockedReason);
      return result;
    } catch (error) {
      if (error instanceof NativeSessionDeleteError && error.code === "not-found") return;
      throw error;
    }
  }
  async function plan(scope) {
    const directories = new Set(scope.directories);
    const sessions = [];
    const preserved = new Set(scope.preservedSessionIds);
    const previous = new Map(scope.confirmedSessions.map((job) => [job.sessionId, job]));
    const confirmed = new Map(scope.confirmedSessions.map((job) => [job.sessionId, job.parentSessionId]));
    let sessionCount = 0;
    for (const sessionId of scope.sessionIds) {
      const root = await inspect(sessionId);
      if (!root) {
        const recorded = previous.get(sessionId);
        if (recorded && !recorded.parentSessionId) sessions.push(recorded);
        continue;
      }
      const descendants = await native.descendants(sessionId, confirmed);
      for (const member of descendants) if (member.external) preserved.add(member.sessionId);
      const family = [{ sessionId, parentSessionId: void 0 }, ...descendants.filter((member) => !member.external)];
      const shared = await Promise.all(family.map(async ({ sessionId: id }) => scope.isShared(id) || (await panesSessionRemovalImpact(id)).workbenchCount > 0));
      if (shared.some(Boolean)) {
        for (const member of family) preserved.add(member.sessionId);
        continue;
      }
      for (const member of family.reverse()) {
        const data = member.sessionId === sessionId ? root : await inspect(member.sessionId, member.parentSessionId);
        if (!data) {
          const recorded = previous.get(member.sessionId);
          if (recorded && recorded.parentSessionId === member.parentSessionId) sessions.push(recorded);
          continue;
        }
        if (data.requiresRestart) throw new NativeSessionDeleteError("busy", "\u7EC4\u5408\u4E2D\u6709\u4F1A\u8BDD\u6682\u65F6\u65E0\u6CD5\u91CA\u653E\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
        sessionCount++;
        for (const path of data.artifactDirectories) directories.add(path);
        sessions.push({ ...member, revision: data.revision });
      }
    }
    for (const session of sessions) preserved.delete(session.sessionId);
    return {
      title: scope.title,
      generatedTitle: scope.generatedTitle,
      directories: [...directories].sort(),
      preservedSessionCount: preserved.size,
      ...scope.managedBranches?.length ? { managedBranches: scope.managedBranches } : {},
      requiresRestart: false,
      sessionCount,
      sessions
    };
  }
  async function finish(sessions) {
    const confirmed = new Map(sessions.map((job) => [job.sessionId, job.parentSessionId]));
    let requiresRestart = false;
    for (const job of sessions) {
      const data = await inspect(job.sessionId, job.parentSessionId);
      if (data && data.revision !== job.revision) {
        throw new NativeSessionDeleteError("stale", "\u4F1A\u8BDD\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5220\u9664\u7EC4\u5408\u4F1A\u8BDD\u3002");
      }
      if (data && !job.parentSessionId) {
        const descendants = await native.descendants(job.sessionId, confirmed);
        if (descendants.some((member) => !member.external && confirmed.get(member.sessionId) !== member.parentSessionId)) {
          throw new NativeSessionDeleteError("stale", "\u7EC4\u5408\u65B0\u589E\u4E86\u5B50\u4F1A\u8BDD\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5220\u9664\u3002");
        }
      }
      if ((await panesSessionRemovalImpact(job.sessionId)).workbenchCount) {
        throw new NativeSessionDeleteError("stale", "\u4F1A\u8BDD\u5DF2\u52A0\u5165\u5176\u4ED6\u7EC4\u5408\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5220\u9664\u3002");
      }
      requiresRestart ||= data?.requiresRestart === true;
    }
    if (requiresRestart) return false;
    for (const { sessionId, revision, parentSessionId } of sessions) {
      try {
        await native.remove(sessionId, { expectedRevision: revision, parentSessionId });
      } catch (error) {
        if (error instanceof NativeSessionDeleteError && error.code === "busy" || isActiveSessionError?.(error)) return false;
        throw error;
      }
    }
    return true;
  }
  return {
    async preview(runId) {
      const data = await plan(await comparisons.inspectWorkbenchDeletion(runId));
      for (const [id, entry] of previews) if (entry.expiresAt <= Date.now()) previews.delete(id);
      const token = randomUUID();
      previews.set(runId, { token, fingerprint: JSON.stringify(data), expiresAt: Date.now() + 5 * 6e4 });
      const { sessions, ...impact } = data;
      return { ...impact, token, workbenches: [] };
    },
    async remove(runId, token) {
      return comparisons.deleteWorkbenchConversation(runId, {
        async prepare(scope) {
          const preview = previews.get(runId);
          if (!preview || preview.token !== token || preview.expiresAt <= Date.now()) {
            throw new NativeSessionDeleteError("stale", "\u786E\u8BA4\u5DF2\u8FC7\u671F\u3002\u8BF7\u91CD\u65B0\u67E5\u770B\u5220\u9664\u786E\u8BA4\u3002");
          }
          const data = await plan(scope);
          if (JSON.stringify(data) !== preview.fingerprint) {
            if (previews.get(runId) === preview) previews.delete(runId);
            throw new NativeSessionDeleteError("stale", "\u7EC4\u5408\u4F1A\u8BDD\u6216\u5173\u8054\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5220\u9664\u3002");
          }
          previews.delete(runId);
          return data.sessions;
        },
        finish
      });
    },
    async resume(onError) {
      for (const id of await comparisons.pendingWorkbenchDeletions()) {
        await comparisons.deleteWorkbenchConversation(id, { finish }).catch(onError);
      }
    }
  };
}

// src/session-deletion.ts
function createSessionDeletion2(native, comparisons, directory) {
  return createSessionDeletion(native, comparisons, directory, "DSH");
}
function createWorkbenchSessionDeletion2(native, comparisons) {
  return createWorkbenchSessionDeletion(
    native,
    comparisons,
    (error) => error instanceof Error && error.name === "WorkspaceActiveSessionError"
  );
}

export {
  createSessionDeletion2 as createSessionDeletion,
  createWorkbenchSessionDeletion2 as createWorkbenchSessionDeletion
};

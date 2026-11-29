import {
  workbenchDataHome
} from "./chunk-CC624U6B.js";

// ../workbench-core/src/store.ts
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
function storePath(workspace, hubSessionId) {
  const key = createHash("sha256").update(realpathSync.native(workspace)).digest("hex");
  const dshHome = workbenchDataHome();
  return resolve(dshHome, "plugin-data", "dsh-multipane", key, `${hubSessionId}.json`);
}
function parsePanes(raw, hubSessionId) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (parsed?.version !== 1 || parsed.hubSessionId !== void 0 && parsed.hubSessionId !== hubSessionId || !Array.isArray(parsed.panes) || !parsed.panes.every((pane) => pane !== null && typeof pane === "object" && typeof pane.id === "string" && pane.id !== "" && typeof pane.title === "string" && typeof pane.sessionId === "string" && (pane.sessionId !== "" || pane.kind === "web") && (pane.worktree == null || typeof pane.worktree.path === "string")) || parsed.layout != null && (typeof parsed.layout !== "object" || Array.isArray(parsed.layout) || parsed.layout.paneCount !== void 0 && typeof parsed.layout.paneCount !== "number") || parsed.broadcasts != null && (!Array.isArray(parsed.broadcasts) || !parsed.broadcasts.every((batch) => Array.isArray(batch?.targets) && batch.targets.every((target) => typeof target?.sessionId === "string" && (target.baseline == null || typeof target.baseline.path === "string"))))) {
    return;
  }
  return { ...parsed, version: 1, hubSessionId, panes: parsed.panes };
}
async function readPrivateState(path, hubSessionId) {
  try {
    const raw = await readFile(path, "utf8");
    return parsePanes(raw, hubSessionId) ?? raw;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
var writes = /* @__PURE__ */ new Map();
async function ordinaryWorkbenchFiles() {
  const root = join(workbenchDataHome(), "plugin-data", "dsh-multipane");
  const folders = await readdir(root, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const result = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !/^[a-f0-9]{64}$/.test(folder.name)) continue;
    const path = join(root, folder.name);
    const files = await readdir(path, { withFileTypes: true });
    for (const file of files) if (file.isFile() && file.name.endsWith(".json")) result.push(join(path, file.name));
  }
  return result;
}
function withoutSession(file, sessionId) {
  if (file.hubSessionId === sessionId) return true;
  const panes = file.panes.filter((pane) => pane.sessionId !== sessionId);
  const hasTargets = file.broadcasts?.some((batch) => batch.targets.some((target) => target.sessionId === sessionId));
  if (panes.length === file.panes.length && !hasTargets) return false;
  file.panes = panes;
  if (file.layout?.paneCount !== void 0) file.layout.paneCount = panes.length;
  file.broadcasts = file.broadcasts?.flatMap((batch) => {
    const targets = batch.targets.filter((target) => target.sessionId !== sessionId);
    return targets.length ? [{ ...batch, targets }] : [];
  });
  return true;
}
async function panesSessionRemovalImpact(sessionId) {
  const directories = /* @__PURE__ */ new Set();
  const serializedSessionId = JSON.stringify(sessionId);
  let workbenchCount = 0;
  for (const path of await ordinaryWorkbenchFiles()) {
    await writes.get(path);
    const hubSessionId = basename(path, ".json");
    const file = await readPrivateState(path, hubSessionId);
    if (file === void 0) continue;
    if (typeof file === "string") {
      if (hubSessionId === sessionId || file.includes(serializedSessionId)) workbenchCount++;
      continue;
    }
    const matching = file.panes.filter((pane) => pane.sessionId === sessionId);
    const targets = file.broadcasts?.flatMap((batch) => batch.targets.filter((target) => target.sessionId === sessionId)) ?? [];
    if (file.hubSessionId !== sessionId && !matching.length && !targets.length) continue;
    workbenchCount++;
    for (const pane of matching) if (pane.worktree?.path) directories.add(pane.worktree.path);
    for (const target of targets) if (target.baseline?.path) directories.add(target.baseline.path);
  }
  return { directories: [...directories], workbenchCount };
}
async function forgetPanesSession(sessionId) {
  for (const path of await ordinaryWorkbenchFiles()) {
    await serializePanesWrite(path, async () => {
      const file = await readPrivateState(path, basename(path, ".json"));
      if (!file || typeof file === "string" || !withoutSession(file, sessionId)) return;
      if (file.hubSessionId === sessionId) {
        await unlink(path);
      } else {
        await writePanesFile(path, file);
      }
    });
  }
}
async function serializePanesWrite(path, write) {
  const update = (writes.get(path) ?? Promise.resolve()).then(write);
  const tail = update.then(() => void 0, () => void 0);
  writes.set(path, tail);
  try {
    await update;
  } finally {
    if (writes.get(path) === tail) writes.delete(path);
  }
}
async function writePanesFile(path, file) {
  const tmp = `${path}.tmp-${randomUUID()}`;
  try {
    await writeFile(tmp, `${JSON.stringify(file, null, 2)}
`, { flag: "wx", mode: 384 });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true }).catch(() => void 0);
  }
}

export {
  storePath,
  panesSessionRemovalImpact,
  forgetPanesSession
};

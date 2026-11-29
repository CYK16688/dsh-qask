import {
  normalizeStoredComparisonSettings
} from "./chunk-MGLDPTBS.js";
import {
  configuredStore,
  gitLine,
  isCommittedSnapshotId,
  parseComparisonSnapshot,
  readComparisonSnapshot
} from "./chunk-TSOCDJCC.js";
import {
  workbenchDataHome
} from "./chunk-CC624U6B.js";

// ../workbench-core/src/comparison-store.ts
import { lstat as lstat2, mkdir, open, readdir as readdir2, readFile as readFile2, realpath as realpath2, rename, rm, stat } from "node:fs/promises";
import { join as join2, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";

// ../workbench-core/src/comparison-snapshot-cleanup.ts
import { lstat, readdir, readFile, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
var storageId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
var snapshotFields = /* @__PURE__ */ new Set(["snapshot", "workspaceSnapshot", "workspaceBaseline"]);
function snapshotReferences(value) {
  const references = /* @__PURE__ */ new Set();
  const add = (id) => {
    if (typeof id === "string" && storageId.test(id)) references.add(id);
  };
  function visit(current) {
    if (!current || typeof current !== "object") return;
    if (Array.isArray(current)) {
      current.forEach(visit);
      return;
    }
    for (const [key, entry] of Object.entries(current)) {
      if (key === "files" || key === "checkoutFiles") continue;
      if (key === "snapshotId" || key === "committedSnapshotRef") add(entry);
      if (snapshotFields.has(key)) add(entry?.id);
      visit(entry);
    }
  }
  visit(value);
  return references;
}
async function absent(path) {
  return lstat(path).then(() => false, (error) => {
    if (error.code === "ENOENT") return true;
    throw error;
  });
}
async function regularFile(path) {
  if (!(await lstat(path)).isFile()) throw new Error("Unexpected snapshot file type");
}
async function directory(path) {
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error("Unexpected snapshot directory");
}
function pinnedObjects(snapshot) {
  return snapshot.checkoutTree ? [snapshot.commit, snapshot.checkoutTree] : [snapshot.commit];
}
function rootObjects(snapshot) {
  return [...pinnedObjects(snapshot), snapshot.baseCommit, snapshot.tree];
}
async function reachable(vault, roots, allowMissing = false) {
  if (!roots.size) return /* @__PURE__ */ new Set();
  const raw = await gitLine(vault, [
    "rev-list",
    "--objects",
    "--no-object-names",
    "--stdin",
    ...allowMissing ? ["--missing=allow-any", "--ignore-missing"] : []
  ], { input: [...roots].join("\n") + "\n" });
  return new Set(raw.split("\n").filter((value) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value)));
}
async function collectVault(vault, format, discarded, kept, verify) {
  if (!discarded.length || await absent(vault)) return;
  await directory(vault);
  const objects = join(vault, "objects");
  const packDirectory = join(objects, "pack");
  await directory(objects);
  await directory(packDirectory);
  if (!await absent(join(objects, "info", "alternates"))) throw new Error("Snapshot vault has alternate objects");
  const refs = await gitLine(vault, ["for-each-ref", "--format=%(refname) %(objectname)"]);
  const keptObjects = new Set(kept.flatMap(rootObjects));
  const candidates = new Set(discarded.flatMap(pinnedObjects));
  const pinNamespace = /^refs\/dsh-comparison\/(commits|checkout-trees)\/([a-f0-9]{40}|[a-f0-9]{64})$/;
  const deletes = [];
  for (const line of refs.split("\n").filter(Boolean)) {
    const [ref, oid] = line.split(" ");
    if (pinNamespace.exec(ref)?.[2] === oid && candidates.has(oid) && !keptObjects.has(oid)) {
      deletes.push(`delete ${ref} ${oid}`);
    } else keptObjects.add(oid);
  }
  const reflog = await gitLine(vault, ["reflog", "show", "--all", "--format=%H"]);
  for (const oid of reflog.split("\n").filter(Boolean)) keptObjects.add(oid);
  const [retained, exclusive] = await Promise.all([reachable(vault, keptObjects), reachable(vault, candidates, true)]);
  for (const oid of retained) exclusive.delete(oid);
  const packFiles = [];
  const packName = format === "sha1" ? /^pack-[a-f0-9]{40}\.idx$/ : /^pack-[a-f0-9]{64}\.idx$/;
  for (const name of await readdir(packDirectory)) {
    if (!exclusive.size || !packName.test(name)) continue;
    const prefix = join(packDirectory, name.slice(0, -4));
    if (!await absent(prefix + ".keep") || !await absent(prefix + ".promisor")) continue;
    await regularFile(prefix + ".idx");
    await regularFile(prefix + ".pack");
    const description = await gitLine(vault, ["verify-pack", "-v", prefix + ".idx"]);
    const ids = description.split("\n").map((line) => line.split(" ")[0]).filter((value) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value));
    if (ids.length && ids.every((id) => exclusive.has(id))) {
      if (!await absent(prefix + ".rev")) packFiles.push(prefix + ".rev");
      packFiles.push(prefix + ".idx", prefix + ".pack");
    }
  }
  const loose = [];
  const objectDirectories = new Set(await readdir(objects));
  for (const oid of exclusive) {
    if (!objectDirectories.has(oid.slice(0, 2))) continue;
    const parent = join(objects, oid.slice(0, 2));
    const path = join(parent, oid.slice(2));
    if (await absent(path)) continue;
    await directory(parent);
    await regularFile(path);
    loose.push(path);
  }
  await verify();
  if (refs !== await gitLine(vault, ["for-each-ref", "--format=%(refname) %(objectname)"])) {
    throw new Error("Snapshot vault refs changed during maintenance");
  }
  if (deletes.length) {
    await gitLine(vault, ["update-ref", "--stdin"], { input: ["start", ...deletes, "prepare", "commit", ""].join("\n") });
  }
  for (const path of [...packFiles, ...loose]) {
    await regularFile(path);
    await unlink(path);
  }
}
async function collectReleasedSnapshots(candidates, live, verify) {
  const completed = new Set(candidates.filter((id) => live.has(id)));
  const requested = candidates.filter((id) => !completed.has(id) && storageId.test(id)).slice(0, 128);
  if (!requested.length) return completed;
  const location = configuredStore();
  if (await absent(location)) return /* @__PURE__ */ new Set([...completed, ...requested]);
  if (!(await lstat(location)).isDirectory()) throw new Error("Unexpected snapshot storage directory");
  const root = await realpath(location);
  const manifests = join(root, "snapshots");
  if (await absent(manifests)) return /* @__PURE__ */ new Set([...completed, ...requested]);
  await directory(manifests);
  const names = (await readdir(manifests)).sort();
  const protectedIds = /* @__PURE__ */ new Set();
  const kept = [];
  const discarded = [];
  const available = new Set(names);
  for (const id of requested) {
    if (!available.has(id + ".json")) completed.add(id);
    if (!await absent(join(root, "routes", id))) protectedIds.add(id);
  }
  const pending = new Set(requested.filter((id) => !completed.has(id) && !protectedIds.has(id)));
  if (!pending.size) return completed;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(manifests, name);
    await regularFile(path);
    const snapshot = parseComparisonSnapshot(name.slice(0, -5), await readFile(path, "utf8"));
    const destination = pending.has(snapshot.id) ? discarded : kept;
    destination.push(snapshot);
  }
  const verifyManifests = async () => {
    await verify();
    if (JSON.stringify(names) !== JSON.stringify((await readdir(manifests)).sort())) {
      throw new Error("Snapshot manifests changed during maintenance");
    }
    for (const id of pending) if (!await absent(join(root, "routes", id))) throw new Error("Snapshot route was retained");
  };
  for (const format of ["sha1", "sha256"]) {
    await collectVault(
      join(root, format + ".git"),
      format,
      discarded.filter((snapshot) => snapshot.objectFormat === format),
      kept.filter((snapshot) => snapshot.objectFormat === format),
      verifyManifests
    );
  }
  await verifyManifests();
  for (const snapshot of discarded) {
    await unlink(join(manifests, snapshot.id + ".json"));
    completed.add(snapshot.id);
  }
  return completed;
}

// ../workbench-core/src/comparison-store.ts
function comparisonDataRoot() {
  return join2(workbenchDataHome(), "plugin-data", "dsh-multipane", "comparisons");
}
function emptyComparisons() {
  return {
    version: 1,
    settings: { automatic: "explicit", defaultPresetId: "", presets: [], stopOthersOnSelect: false },
    runs: [],
    continuations: {}
  };
}
function mergeTestTargets(db) {
  const targets = /* @__PURE__ */ new Map();
  for (const run of db.runs) {
    if (run.dismissedAt || run.phase === "cancelled") continue;
    for (const receipt of [...run.merges ?? [], ...run.integrations ?? []]) {
      const cwd = receipt.target?.cwd;
      if (!cwd) continue;
      const commands = targets.get(cwd) ?? /* @__PURE__ */ new Set();
      commands.add((receipt.verification?.command ?? run.testCommand ?? "").trim());
      targets.set(cwd, commands);
    }
  }
  return targets;
}
function revisionOf(stat2) {
  return [stat2.dev, stat2.ino, stat2.size, stat2.mtimeNs, stat2.ctimeNs].join(":");
}
var snapshotFields2 = /* @__PURE__ */ new Set(["snapshot", "workspaceSnapshot", "workspaceBaseline"]);
var workbenchRootCacheLimit = 64;
var ComparisonSnapshotUnavailableError = class extends Error {
  constructor() {
    super("\u5DE5\u4F5C\u53F0\u5171\u540C\u8D77\u70B9\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u539F\u8BB0\u5F55\u5DF2\u4FDD\u7559\u3002");
  }
};
function storeSnapshotReference(key, value) {
  if (!snapshotFields2.has(key) || !value || typeof value !== "object" || !("id" in value) || !isCommittedSnapshotId(value.id) || !("files" in value) || !Array.isArray(value.files)) return value;
  return { committedSnapshotRef: value.id };
}
function readComparisonState(raw) {
  const db = JSON.parse(raw);
  if (!db || db.version !== 1 || !Array.isArray(db.runs) || !Array.isArray(db.settings?.presets) || !db.continuations) {
    throw new Error("\u65B9\u6848\u5BF9\u6BD4\u8BB0\u5F55\u683C\u5F0F\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u539F\u6587\u4EF6\u5DF2\u4FDD\u7559\u3002");
  }
  db.settings = normalizeStoredComparisonSettings(db.settings);
  return db;
}
function storedSnapshotId(value) {
  if (!value || typeof value !== "object") return;
  if ("id" in value && typeof value.id === "string") return value.id;
  if ("committedSnapshotRef" in value && isCommittedSnapshotId(value.committedSnapshotRef)) return value.committedSnapshotRef;
}
async function readSnapshotReference(value) {
  if (!value) return;
  if (typeof value !== "object" || !("committedSnapshotRef" in value)) return value;
  const id = value.committedSnapshotRef;
  const snapshot = isCommittedSnapshotId(id) && await readComparisonSnapshot(id).catch(() => void 0);
  if (!snapshot) throw new ComparisonSnapshotUnavailableError();
  return snapshot;
}
function displayResult(result) {
  if (!result) return;
  const { snapshot, workspaceBaseline, ...display } = result;
  return display;
}
function displayDispatch(dispatch) {
  return { ...dispatch, result: displayResult(dispatch.result) };
}
function displayAttempt(attempt) {
  return {
    ...attempt,
    workspaceSnapshot: attempt.workspaceSnapshot ? { id: storedSnapshotId(attempt.workspaceSnapshot) } : void 0,
    result: displayResult(attempt.result),
    restoredResult: displayResult(attempt.restoredResult),
    dispatches: attempt.dispatches?.map(displayDispatch)
  };
}
function displayPreparation(preparation) {
  const { snapshot, ...display } = preparation;
  return { ...display, snapshot: void 0 };
}
async function hydrateSnapshots(value, requireAvailable) {
  const references = /* @__PURE__ */ new Map();
  const collect = (current) => {
    if (!current || typeof current !== "object") return;
    for (const [key, entry] of Object.entries(current)) {
      if (key === "files" || key === "checkoutFiles") continue;
      const id = snapshotFields2.has(key) && entry?.committedSnapshotRef;
      if (isCommittedSnapshotId(id) && Object.keys(entry).length === 1) {
        const matches = references.get(id) ?? [];
        matches.push(entry);
        references.set(id, matches);
      } else collect(entry);
    }
  };
  collect(value);
  for (const [id, matches] of references) {
    const snapshot = await readComparisonSnapshot(id).catch(() => void 0);
    if (!snapshot) {
      if (requireAvailable) throw new ComparisonSnapshotUnavailableError();
      continue;
    }
    for (const match of matches) {
      delete match.committedSnapshotRef;
      Object.assign(match, snapshot);
    }
  }
}
function comparisonToolAccess(db) {
  const taskIds = /* @__PURE__ */ new Set();
  const resultSessions = /* @__PURE__ */ new Set();
  const restrictedSessions = /* @__PURE__ */ new Set();
  const sessionsToTasks = /* @__PURE__ */ new Map();
  for (const run of db.runs) {
    if (run.entry !== "standalone") {
      taskIds.add(run.taskId);
      resultSessions.add(run.taskId);
      resultSessions.add(run.sourceSessionId);
    }
    for (const route of run.routes) {
      for (const attempt of [route, ...route.priorAttempts ?? []]) {
        if (!attempt.sessionId) continue;
        if (!sessionsToTasks.has(attempt.sessionId)) sessionsToTasks.set(attempt.sessionId, run.taskId);
        if (run.entry !== "standalone" && attempt.sessionId !== run.sourceSessionId) restrictedSessions.add(attempt.sessionId);
      }
    }
  }
  for (const [sessionId, taskId] of sessionsToTasks) {
    if (taskIds.has(taskId)) resultSessions.add(sessionId);
  }
  for (const { sessionId } of Object.values(db.continuations)) restrictedSessions.delete(sessionId);
  return { automatic: db.settings.automatic, restrictedSessions, resultSessions };
}
var writes = /* @__PURE__ */ new Map();
var snapshotActivity = /* @__PURE__ */ new Map();
var ComparisonStore = class {
  testTargets;
  toolAccess;
  worktreeReleases;
  metadata;
  workbenchSnapshotRoots = /* @__PURE__ */ new Map();
  directory;
  constructor(directory2 = comparisonDataRoot()) {
    try {
      this.directory = realpathSync.native(directory2);
    } catch {
      this.directory = resolve(directory2);
    }
  }
  snapshotActivity() {
    let activity = snapshotActivity.get(this.directory);
    if (!activity) snapshotActivity.set(this.directory, activity = { active: 0 });
    return activity;
  }
  /** A capture and the state edit that publishes its reference form one live operation. */
  async withSnapshotActivity(operation) {
    const activity = this.snapshotActivity();
    while (activity.maintenance) await activity.maintenance;
    activity.active++;
    try {
      return await operation();
    } finally {
      activity.active--;
    }
  }
  maintainSnapshots(cleanTemp = false) {
    if (this.directory !== comparisonDataRoot()) return Promise.resolve();
    const activity = this.snapshotActivity();
    if (activity.maintenance) return activity.maintenance;
    if (activity.active) return Promise.resolve();
    const operation = this.enqueue(async () => {
      const revision = await this.stateRevision();
      if (!cleanTemp && revision === this.maintenanceRevision) return;
      if (cleanTemp) {
        await this.maintenance();
        await this.removeAbandonedCaptureDirectories();
      }
      const db = structuredClone(await this.readCurrent());
      if (!db.releasedSnapshots?.length) {
        this.maintenanceRevision = revision;
        return;
      }
      const queue = [...new Set(db.releasedSnapshots)];
      const verify = async () => {
        if (await this.stateRevision() !== revision) throw new Error("Comparison state changed during snapshot maintenance");
      };
      const deleted = await collectReleasedSnapshots(queue, snapshotReferences(db), verify);
      if (!deleted.size) {
        this.maintenanceRevision = revision;
        return;
      }
      await verify();
      const remaining = queue.filter((id) => !deleted.has(id));
      if (remaining.length) db.releasedSnapshots = remaining;
      else delete db.releasedSnapshots;
      await this.writeCurrent(db);
    }).catch(() => void 0);
    activity.maintenance = operation;
    void operation.then(() => {
      if (activity.maintenance === operation) delete activity.maintenance;
    });
    return operation;
  }
  maintenanceRevision;
  async read() {
    const db = await this.readMetadata();
    await hydrateSnapshots(db, false);
    return db;
  }
  /** Lists and indexes need references and bindings, not snapshot file inventories. */
  async readMetadata() {
    await writes.get(this.directory)?.catch(() => void 0);
    return structuredClone(await this.readCurrent());
  }
  async readSettings() {
    await writes.get(this.directory)?.catch(() => void 0);
    return structuredClone((await this.readCurrent()).settings);
  }
  async findRun(id, db) {
    if (!db) {
      await writes.get(this.directory)?.catch(() => void 0);
      db = await this.readCurrent();
    }
    return db.runs.find((candidate) => candidate.id === id);
  }
  async readRunMetadata(id, db) {
    return structuredClone(await this.findRun(id, db));
  }
  async readRun(id, db, requireSnapshots = true) {
    const run = await this.readRunMetadata(id, db);
    if (run) await hydrateSnapshots(run, requireSnapshots);
    return run;
  }
  async readWorkbenchView(id) {
    const run = await this.findRun(id);
    if (!run) return;
    const snapshot = await this.displaySnapshotRoots(run.snapshot);
    const { mainline } = run;
    return structuredClone({
      ...run,
      snapshot,
      routes: run.routes.map((route) => ({
        ...displayAttempt(route),
        implementationPreparation: route.implementationPreparation && displayPreparation(route.implementationPreparation),
        implementationPreparationHistory: route.implementationPreparationHistory?.map(displayPreparation),
        priorAttempts: route.priorAttempts?.map(displayAttempt)
      })),
      mainline: mainline && {
        ...mainline,
        result: displayResult(mainline.result),
        results: mainline.results?.map((result) => displayResult(result))
      }
    });
  }
  async displaySnapshotRoots(value) {
    if (!value) return;
    if (typeof value === "object" && "committedSnapshotRef" in value && isCommittedSnapshotId(value.committedSnapshotRef)) {
      const key = join2(configuredStore(), value.committedSnapshotRef);
      const cached = this.workbenchSnapshotRoots.get(key);
      if (cached) {
        this.workbenchSnapshotRoots.delete(key);
        this.workbenchSnapshotRoots.set(key, cached);
        return cached;
      }
      const snapshot = await readSnapshotReference(value).catch(() => void 0);
      if (!snapshot) return;
      const roots = { projectRoot: snapshot.projectRoot, repoRoot: snapshot.repoRoot };
      this.workbenchSnapshotRoots.set(key, roots);
      if (this.workbenchSnapshotRoots.size > workbenchRootCacheLimit) {
        const oldest = this.workbenchSnapshotRoots.keys().next();
        if (!oldest.done) this.workbenchSnapshotRoots.delete(oldest.value);
      }
      return roots;
    }
    const { projectRoot, repoRoot } = value;
    return { projectRoot, repoRoot };
  }
  /** Only a small path/command index crosses into the host's frequent shell dispatches. */
  async readMergeTestTargets() {
    await writes.get(this.directory)?.catch(() => void 0);
    const revision = await this.stateRevision();
    if (this.testTargets?.revision === revision) return this.testTargets.targets;
    const targets = mergeTestTargets(await this.readCurrent());
    this.testTargets = { revision, targets };
    return targets;
  }
  async readToolAccess() {
    await writes.get(this.directory)?.catch(() => void 0);
    const revision = await this.stateRevision();
    if (this.toolAccess?.revision === revision) return this.toolAccess.access;
    const access = this.readCurrent().then(comparisonToolAccess);
    this.toolAccess = { revision, access };
    try {
      return await access;
    } catch (error) {
      if (this.toolAccess?.access === access) this.toolAccess = void 0;
      throw error;
    }
  }
  async readWorktreeReleases() {
    await writes.get(this.directory)?.catch(() => void 0);
    const revision = await this.stateRevision();
    if (this.worktreeReleases?.revision === revision) return this.worktreeReleases.releases;
    const db = structuredClone(await this.readCurrent());
    const releases = /* @__PURE__ */ new Map();
    for (const run of db.runs) {
      for (const route of run.routes) {
        if (route.releasedWorktree && !route.purgedAt) releases.set(
          route.releasedWorktree.path,
          { legacy: route.releasedWorktree, runId: run.id, routeId: route.id, sourceCwd: run.sourceCwd }
        );
      }
    }
    for (const record of Object.values(db.releasedGitCheckouts ?? {})) {
      if (record.dismissal || record.branchDeletion?.status !== "deleted") releases.set(record.path, { record });
    }
    this.worktreeReleases = { revision, releases };
    return releases;
  }
  async stateRevision() {
    return stat(join2(this.directory, "state.json"), { bigint: true }).then(revisionOf, (error) => {
      if (error.code === "ENOENT") return "missing";
      throw error;
    });
  }
  async readStateText() {
    try {
      return await readFile2(join2(this.directory, "state.json"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  async readCurrent() {
    const revision = await this.stateRevision();
    if (this.metadata?.revision === revision) return this.metadata.value;
    const raw = await this.readStateText();
    const value = raw === void 0 ? emptyComparisons() : readComparisonState(raw);
    for (const run of value.runs) {
      for (const record of [...run.merges ?? [], ...run.integrations ?? []]) {
        const verification = record.verification;
        if (verification && verification.status !== "pending" && !verification.evidence?.provenance?.checkout) {
          verification.note = verification.status === "passed" ? "\u547D\u4EE4\u6210\u529F\uFF0C\u76EE\u6807\u7248\u672C\u5F85\u6838\u9A8C" : "\u547D\u4EE4\u5931\u8D25\uFF0C\u76EE\u6807\u7248\u672C\u5F85\u6838\u9A8C";
          verification.status = "pending";
          delete verification.verifiedAt;
        }
      }
    }
    if (revision === await this.stateRevision()) this.metadata = { revision, value };
    return value;
  }
  /** Remove abandoned write files. Saved workbenches are user history. */
  async maintenance(options = {}) {
    const staleTempMs = options.staleTempMs ?? 10 * 6e4;
    let removedTemp = 0;
    const now = Date.now();
    const locations = [{ directory: this.directory, staging: /^\.state-.*\.tmp$/ }];
    if (this.directory === comparisonDataRoot()) {
      locations.push({
        directory: join2(configuredStore(), "snapshots"),
        staging: /^\.snapshot-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
      });
    }
    for (const { directory: directory2, staging } of locations) {
      try {
        if (!(await lstat2(directory2)).isDirectory() || await realpath2(directory2) !== directory2) continue;
        for (const name of await readdir2(directory2)) {
          if (!staging.test(name)) continue;
          const path = join2(directory2, name);
          const info = await lstat2(path).catch(() => void 0);
          if (info?.isFile() && now - info.mtimeMs > staleTempMs) {
            await rm(path, { force: true });
            removedTemp++;
          }
        }
      } catch {
      }
    }
    return { removedTemp };
  }
  /** Clean scratch directories left by a stopped snapshot process. Their names encode no user path. */
  async removeAbandonedCaptureDirectories() {
    const root = configuredStore();
    try {
      if (!(await lstat2(root)).isDirectory() || await realpath2(root) !== root) return;
      const cutoff = Date.now() - 24 * 60 * 6e4;
      for (const name of await readdir2(root)) {
        if (!/^(?:capture|vault)-[a-zA-Z0-9]{6}$/.test(name)) continue;
        const path = join2(root, name);
        const info = await lstat2(path);
        if (info.isDirectory() && info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
      }
    } catch {
    }
  }
  /** A run scope requires its snapshots. Metadata-only edits leave snapshot references opaque. */
  update(change, releaseSnapshots = false, snapshotScope) {
    return this.enqueue(async () => {
      const db = structuredClone(await this.readCurrent());
      if (snapshotScope !== false) {
        await hydrateSnapshots(snapshotScope === void 0 ? db : db.runs.find((run) => run.id === snapshotScope), snapshotScope !== void 0);
      }
      const before = releaseSnapshots ? snapshotReferences(db) : void 0;
      const result = change(db);
      if (before?.size) {
        const after = snapshotReferences(db);
        const released = [...before].filter((id) => !after.has(id));
        if (released.length) db.releasedSnapshots = [.../* @__PURE__ */ new Set([...db.releasedSnapshots ?? [], ...released])];
      }
      await this.writeCurrent(db);
      return result;
    });
  }
  enqueue(fn) {
    const operation = (writes.get(this.directory) ?? Promise.resolve()).catch(() => void 0).then(fn);
    writes.set(this.directory, operation);
    void operation.finally(() => {
      if (writes.get(this.directory) === operation) writes.delete(this.directory);
    }).catch(() => void 0);
    return operation;
  }
  async writeCurrent(db) {
    await mkdir(this.directory, { recursive: true, mode: 448 });
    const temporary = join2(this.directory, `.state-${randomUUID()}.tmp`);
    const file = await open(temporary, "wx", 384);
    try {
      await file.writeFile(JSON.stringify(db, storeSnapshotReference) + "\n");
      await file.sync();
      await file.close();
      await rename(temporary, join2(this.directory, "state.json"));
      this.metadata = void 0;
    } finally {
      await file.close().catch(() => void 0);
      await rm(temporary, { force: true });
    }
  }
};

export {
  comparisonDataRoot,
  emptyComparisons,
  ComparisonSnapshotUnavailableError,
  storedSnapshotId,
  readSnapshotReference,
  ComparisonStore
};

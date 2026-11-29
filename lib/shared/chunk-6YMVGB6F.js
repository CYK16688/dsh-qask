import {
  comparisonRouteLayoutPath,
  comparisonRouteLocation,
  comparisonRouteOwnsDirectory,
  configuredStore,
  gitLine,
  gitRecords,
  parseComparisonRouteLayout,
  parseComparisonSnapshot,
  validateId,
  worktreeDirectory
} from "./chunk-TSOCDJCC.js";

// ../workbench-core/src/comparison-cleanup.ts
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";
var decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
var maxEntries = 2e5;
var maxBytes = 8 * 1024 * 1024 * 1024;
var maxJournalBytes = 128 * 1024 * 1024;
var quarantineId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
var sha256 = /^[a-f0-9]{64}$/;
function contains(root, path) {
  const delta = relative(root, path);
  return delta !== ".." && !delta.startsWith(".." + sep) && !isAbsolute(delta);
}
function absent(error) {
  return error?.code === "ENOENT";
}
function changed(path) {
  return new Error("Comparison worktree changed during cleanup inspection: " + path);
}
function identity(stat) {
  return [stat.dev, stat.ino, stat.mode, stat.uid, stat.gid].join(":");
}
function stamp(stat, movedRoot = false) {
  return [identity(stat), stat.nlink, stat.size, stat.mtimeNs, movedRoot ? "" : stat.ctimeNs].join(":");
}
function requirePrivateDirectory(path, stat, canonical) {
  if (!stat.isDirectory() || canonical !== path || (stat.mode & 0o022n) !== 0n || process.getuid && stat.uid !== BigInt(process.getuid())) {
    throw new Error("Comparison storage directory has an unexpected path or ownership: " + path);
  }
}
async function privateDirectory(path) {
  const stat = await lstat(path, { bigint: true });
  requirePrivateDirectory(path, stat, stat.isDirectory() ? await realpath(path) : "");
  return { path, stat };
}
async function fileContents(entry, consume) {
  if (!entry.stat.isFile() || entry.stat.nlink !== 1n) {
    throw new Error("Unexpected shared or non-regular file in comparison storage: " + entry.path);
  }
  const file = await open(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const expected = stamp(entry.stat);
    if (stamp(await file.stat({ bigint: true })) !== expected) throw changed(entry.path);
    const size = Number(entry.stat.size);
    const buffer = Buffer.allocUnsafe(Math.min(size + 1, 256 * 1024));
    let offset = 0;
    while (offset <= size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size + 1 - offset), offset);
      if (bytesRead === 0) break;
      consume(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (offset !== size || stamp(await file.stat({ bigint: true })) !== expected) throw changed(entry.path);
  } finally {
    await file.close();
  }
}
async function readMetadata(path, limit) {
  const entry = { path, stat: await lstat(path, { bigint: true }) };
  if (entry.stat.size > BigInt(limit)) throw new Error("Comparison metadata exceeds its limit: " + path);
  const chunks = [];
  await fileContents(entry, (chunk) => chunks.push(Buffer.from(chunk)));
  return { entry, contents: decoder.decode(Buffer.concat(chunks)) };
}
function rejectLinuxMounts(path) {
  if (process.platform !== "linux") return;
  const mounts = readFileSync("/proc/self/mountinfo", "utf8");
  for (const line of mounts.trimEnd().split("\n")) {
    const mount = line.split(" ")[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
    if (contains(path, mount)) throw new Error("A filesystem is mounted inside the comparison worktree: " + mount);
  }
}
function verifyInventory(inventory) {
  const { parents, entries, manifest, routeLayout, journal, configuredRoot, store, preview } = inventory;
  if (configuredStore() !== configuredRoot || realpathSync(configuredRoot) !== store) throw changed(store);
  for (const parent of parents) {
    if (identity(lstatSync(parent.path, { bigint: true })) !== identity(parent.stat)) throw changed(parent.path);
  }
  for (const entry of [...entries, manifest, ...routeLayout ? [routeLayout] : [], ...journal ? [journal] : []]) {
    if (stamp(lstatSync(entry.path, { bigint: true })) !== stamp(entry.stat)) throw changed(entry.path);
  }
  rejectLinuxMounts(preview.wrapperPath);
}
async function storagePaths({ snapshotId, routeKey }) {
  validateId(snapshotId);
  validateId(routeKey);
  const configuredRoot = configuredStore();
  const configuredHome = resolve(configuredRoot, "..", "..", "..");
  const home = await realpath(configuredHome);
  const pluginData = join(home, "plugin-data");
  const pluginRoot = join(pluginData, "dsh-multipane");
  const store = join(pluginRoot, "comparison");
  const snapshotDir = join(store, "snapshots");
  const routesDir = join(store, "routes");
  const routeParent = join(routesDir, snapshotId);
  const storeDirectory = await privateDirectory(store);
  const parents = [storeDirectory, ...await Promise.all([home, pluginData, pluginRoot, snapshotDir, routesDir, routeParent].map(privateDirectory))];
  const manifest = await readMetadata(join(snapshotDir, snapshotId + ".json"), 32 * 1024 * 1024);
  const snapshot = parseComparisonSnapshot(snapshotId, manifest.contents);
  const routeLayout = await readMetadata(comparisonRouteLayoutPath(store, snapshotId, routeKey), 16 * 1024).catch((error) => {
    if (!absent(error)) throw error;
  });
  if (routeLayout && ((routeLayout.entry.stat.mode & 0o077n) !== 0n || routeLayout.entry.stat.uid !== storeDirectory.stat.uid || routeLayout.entry.stat.dev !== storeDirectory.stat.dev)) throw new Error("Comparison route layout ownership does not match");
  const layout = routeLayout ? parseComparisonRouteLayout(store, snapshot, routeKey, routeLayout.contents) : void 0;
  const location = comparisonRouteLocation(store, snapshot, routeKey, layout);
  const { originalPath, quarantineRoot } = location;
  const originalParent = layout ? await privateDirectory(dirname(originalPath)) : void 0;
  if (layout && originalParent) {
    if (!comparisonRouteOwnsDirectory(layout, originalParent.stat, true)) {
      throw new Error("Comparison route parent has an unexpected path or ownership");
    }
    parents.push(originalParent);
  }
  const quarantineParent = join(quarantineRoot, snapshotId, routeKey);
  return {
    configuredRoot,
    store,
    parents,
    ...location,
    quarantineParent,
    layout,
    routeLayout,
    manifest,
    snapshot,
    storeDevice: storeDirectory.stat.dev,
    device: originalParent?.stat.dev ?? storeDirectory.stat.dev
  };
}
async function routeInspectionPaths(target) {
  const { sourceRoot } = target;
  const location = await storagePaths(target);
  const { originalPath, parents, quarantineRoot, quarantineParent, worktreeName, layout, snapshot, device } = location;
  let wrapperPath = originalPath;
  if ("quarantinePath" in target) {
    wrapperPath = target.quarantinePath;
    if (dirname(wrapperPath) !== quarantineParent || !quarantineId.test(relative(quarantineParent, wrapperPath))) {
      throw new Error("Invalid comparison quarantine path");
    }
    for (const directory of [quarantineRoot, dirname(quarantineParent), quarantineParent]) {
      const entry = await privateDirectory(directory);
      if (entry.stat.dev !== device) throw new Error("Comparison quarantine is on another filesystem");
      parents.push(entry);
    }
  }
  for (const source of [sourceRoot, snapshot.repoRoot, layout?.projectRoot]) {
    if (source === void 0) continue;
    if (!isAbsolute(source)) throw new Error("Invalid comparison source path");
    const canonical = await realpath(source).catch((error) => {
      if (absent(error)) return source;
      throw error;
    });
    if (contains(canonical, wrapperPath) || contains(wrapperPath, canonical) || contains(canonical, originalPath) || contains(originalPath, canonical)) {
      throw new Error("Comparison cleanup target overlaps a source worktree");
    }
  }
  const worktreePath = join(wrapperPath, worktreeName);
  const cwd = worktreeDirectory(worktreePath, snapshot.cwdRelative);
  return { ...location, wrapperPath, worktreePath, cwd };
}
async function findManagedRouteProvenance(snapshotId, routeId, path, sourceRoot) {
  validateId(snapshotId);
  validateId(routeId);
  const store = await realpath(configuredStore());
  const names = await readdir(join(store, "routes", snapshotId));
  const keys = new Set(names.map((name) => name.replace(/\.json$/, "")).filter((key) => key.startsWith(routeId + "-") && /^[1-9]\d*$/.test(key.slice(routeId.length + 1))));
  for (const routeKey of keys) {
    const target = { snapshotId, routeKey, sourceRoot };
    const layout = await routeInspectionPaths(target);
    if (layout.worktreePath !== path && layout.originalPath !== path) continue;
    const inspected = await findQuarantinedRoute(target) ?? await inspectManagedRoute(target);
    return {
      snapshotId,
      routeKey,
      sourceRoot,
      path: layout.worktreePath,
      cwd: layout.cwd,
      quarantinePath: "quarantinePath" in inspected ? inspected.quarantinePath : void 0
    };
  }
}
function routeFingerprint(paths, target) {
  const hash = createHash("sha256").update(JSON.stringify([paths.store, target.snapshotId, target.routeKey, paths.manifest.contents]));
  if (paths.routeLayout) hash.update(paths.routeLayout.contents);
  return hash;
}
function hashEntry(hash, path, statStamp, digest) {
  hash.update(JSON.stringify([path, statStamp]) + "\0");
  if (digest) hash.update(Buffer.from(digest, "hex"));
}
async function inspect(target, paths) {
  const { snapshotId, routeKey } = target;
  const location = paths ?? await routeInspectionPaths(target);
  const {
    configuredRoot,
    store,
    originalPath,
    parents,
    device,
    wrapperPath,
    worktreePath,
    worktreeName,
    cwd,
    manifest,
    snapshot,
    layout,
    routeLayout,
    branch,
    marker,
    quarantineRoot,
    quarantineParent
  } = location;
  const wrapper = await privateDirectory(wrapperPath);
  if (layout && !comparisonRouteOwnsDirectory(layout, wrapper.stat)) throw new Error("Comparison route has an unexpected path or ownership");
  const gitDir = join(worktreePath, ".git");
  const checkout = await privateDirectory(worktreePath);
  if (await realpath(cwd) !== cwd || !(await lstat(cwd)).isDirectory()) throw new Error("Invalid comparison working directory");
  const routeMarker = await readMetadata(join(wrapperPath, "route.json"), 4096);
  if (routeMarker.contents !== marker || (routeMarker.entry.stat.mode & 0o077n) !== 0n) {
    throw new Error("Comparison route ownership marker does not match");
  }
  rejectLinuxMounts(wrapperPath);
  const baseline = new Map(snapshot.files.map((file) => [file.path, file]));
  const present = /* @__PURE__ */ new Set();
  const entries = [];
  const hash = routeFingerprint(location, target);
  const checkoutPrefix = worktreeName + "/";
  const gitPrefix = checkoutPrefix + ".git";
  let dirty = false;
  let bytes = 0;
  let files = 0;
  async function walk(entry, path) {
    const { stat } = entry;
    if (stat.dev !== device) throw new Error("A filesystem is mounted inside comparison storage: " + entry.path);
    if (entries.length >= maxEntries) throw new Error("Comparison worktree exceeds the cleanup inventory limit");
    entries.push(entry);
    if ([
      gitPrefix + "/commondir",
      gitPrefix + "/gitdir",
      gitPrefix + "/worktrees",
      gitPrefix + "/objects/info/alternates",
      gitPrefix + "/objects/info/http-alternates"
    ].includes(path) || path.startsWith(checkoutPrefix) && path !== gitPrefix && path.toLowerCase().endsWith("/.git")) {
      throw new Error("Comparison worktree contains a linked or nested Git repository: " + entry.path);
    }
    if (path === gitPrefix && !stat.isDirectory()) throw new Error("Comparison checkout must have its own .git directory");
    if (stat.isDirectory()) {
      hashEntry(hash, path, stamp(stat, !path));
      if (await realpath(entry.path) !== entry.path) throw changed(entry.path);
      const names = (await readdir(entry.path, { encoding: "buffer" })).map((name) => decoder.decode(name)).sort();
      for (const name of names) {
        if (!path && name !== worktreeName && name !== "route.json") throw new Error("Unexpected entry beside the comparison worktree: " + name);
        const absolute = join(entry.path, name);
        const child = { path: absolute, stat: await lstat(absolute, { bigint: true }) };
        await walk(child, path ? path + "/" + name : name);
      }
      return;
    }
    bytes += Number(stat.size);
    files++;
    if (bytes > maxBytes) throw new Error("Comparison worktree exceeds the cleanup byte limit");
    const dataHash = createHash("sha256");
    const filePath = path.slice(checkoutPrefix.length);
    const inWorktree = path.startsWith(checkoutPrefix) && !path.startsWith(gitPrefix + "/");
    const base = inWorktree ? baseline.get(filePath) : void 0;
    const blob = base && createHash(snapshot.objectFormat).update(`blob ${stat.size}\0`);
    const consume = (data) => {
      dataHash.update(data);
      blob?.update(data);
    };
    if (stat.isSymbolicLink() && inWorktree) {
      consume(await readlink(entry.path, { encoding: "buffer" }));
    } else {
      await fileContents(entry, consume);
    }
    entry.digest = dataHash.digest("hex");
    hashEntry(hash, path, stamp(stat), entry.digest);
    if (inWorktree) {
      present.add(filePath);
      const mode = stat.isSymbolicLink() ? "120000" : stat.mode & 0o100n ? "100755" : "100644";
      if (!base || base.mode !== mode || blob?.digest("hex") !== base.oid) dirty = true;
    }
  }
  await walk(wrapper, "");
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const entry of [checkout, routeMarker.entry]) {
    const recorded = byPath.get(entry.path);
    if (!recorded || stamp(recorded.stat) !== stamp(entry.stat)) throw changed(entry.path);
  }
  const gitConfig = join(gitDir, "config");
  if (!byPath.get(gitConfig)?.stat.isFile()) throw new Error("Comparison checkout has no private Git configuration");
  const configKeys = gitRecords(Buffer.from(await gitLine(
    worktreePath,
    ["config", "--file", gitConfig, "--no-includes", "--name-only", "--list", "-z"]
  )));
  if (configKeys.some((key) => /^(?:include(?:if)?\.|core\.worktree$|extensions\.(?:partialclone|worktreeconfig)$|remote\..*\.promisor$)/i.test(key))) {
    throw new Error("Comparison checkout refers to external Git configuration or worktrees");
  }
  const gitIdentity = ["--git-dir=" + gitDir, "--work-tree=" + worktreePath];
  const info = await gitLine(worktreePath, [
    ...gitIdentity,
    "rev-parse",
    "--absolute-git-dir",
    "--path-format=absolute",
    "--git-common-dir",
    "--show-toplevel",
    "--is-bare-repository",
    "--show-object-format"
  ]);
  if (info !== [gitDir, gitDir, worktreePath, "false", snapshot.objectFormat].join("\n")) {
    throw new Error("Comparison checkout Git directory does not match its route");
  }
  await gitLine(worktreePath, [...gitIdentity, "merge-base", "--is-ancestor", snapshot.commit, "refs/heads/" + branch]);
  const [head, staged] = await Promise.all([
    gitLine(worktreePath, [...gitIdentity, "rev-parse", "--verify", "HEAD^{commit}"]),
    gitLine(worktreePath, [...gitIdentity, "ls-files", "--stage", "-z"])
  ]);
  const expectedIndex = new Set(snapshot.files.map((file) => `${file.mode} ${file.oid} 0	${file.path}`));
  const index = gitRecords(Buffer.from(staged));
  dirty ||= present.size !== baseline.size || head !== snapshot.commit || index.length !== expectedIndex.size || index.some((entry) => !expectedIndex.has(entry));
  let purgeBlockedReason;
  if (target.protectSavedChanges) {
    const unfinishedGit = [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-apply",
      "rebase-merge",
      "sequencer",
      "BISECT_START",
      "index.lock"
    ].some((name) => byPath.has(join(gitDir, name)));
    const otherCommits = !dirty && !unfinishedGit && await gitLine(
      worktreePath,
      [...gitIdentity, "rev-list", "--max-count=1", "--all", "--reflog", "--not", snapshot.commit]
    );
    if (dirty || unfinishedGit || otherCommits) purgeBlockedReason = "\u5DE5\u4F5C\u6811\u542B\u6709\u672A\u4FDD\u7559\u7684\u6587\u4EF6\u3001Git \u64CD\u4F5C\u6216\u63D0\u4EA4\uFF0C\u8BF7\u6062\u590D\u540E\u5904\u7406\u3002";
  }
  const preview = { snapshotId, routeKey, wrapperPath, worktreePath, cwd, bytes, files, dirty, fingerprint: hash.digest("hex"), purgeBlockedReason };
  const inspected = {
    preview,
    originalPath,
    store,
    configuredRoot,
    quarantineRoot,
    quarantineParent,
    parents,
    entries,
    manifest: manifest.entry,
    routeLayout: routeLayout?.entry
  };
  verifyInventory(inspected);
  return inspected;
}
async function inspectManagedRoute(target) {
  return (await inspect(target)).preview;
}
async function inspectQuarantinedRoute(target) {
  const layout = await routeInspectionPaths(target);
  const pending = await inspectPendingPurge(target, layout);
  return pending?.preview ?? { ...(await inspect(target, layout)).preview, quarantinePath: target.quarantinePath };
}
function journalPaths(store, target) {
  const root = join(store, "purges");
  const snapshot = join(root, target.snapshotId);
  const route = join(snapshot, target.routeKey);
  const folder = join(route, basename(target.quarantinePath));
  return { parents: [root, snapshot, route], folder, path: join(folder, "inventory.json") };
}
function invalidJournal() {
  return new Error("\u6C38\u4E45\u5220\u9664\u6E05\u5355\u4E0E\u5DF2\u786E\u8BA4\u7684\u56DE\u6536\u533A\u76EE\u5F55\u4E0D\u4E00\u81F4\u3002");
}
function validatePurgeJournal(raw, target, layout) {
  let journal;
  try {
    journal = JSON.parse(raw);
  } catch {
    throw invalidJournal();
  }
  if (!journal || journal.version !== 1 || journal.snapshotId !== target.snapshotId || journal.routeKey !== target.routeKey || journal.quarantinePath !== target.quarantinePath || typeof journal.dirty !== "boolean" || typeof journal.fingerprint !== "string" || !sha256.test(journal.fingerprint) || !Array.isArray(journal.entries) || journal.entries.length > maxEntries) throw invalidJournal();
  const hash = routeFingerprint(layout, target);
  const records = /* @__PURE__ */ new Map();
  const directoryPaths = /* @__PURE__ */ new Set();
  const { worktreeName } = layout;
  let bytes = 0;
  for (const record of journal.entries) {
    if (!record || typeof record.path !== "string" || records.has(record.path) || record.path !== "" && (/[\\\0]/.test(record.path) || record.path.split("/").some((part) => !part || part === "." || part === ".."))) {
      throw invalidJournal();
    }
    const fields = typeof record.stamp === "string" ? record.stamp.split(":") : [];
    if (fields.length !== 9 || fields[0] !== String(layout.device) || !fields.slice(0, 7).every((field) => /^\d{1,30}$/.test(field)) || !/^-?\d{1,30}$/.test(fields[7]) || (record.path ? !/^-?\d{1,30}$/.test(fields[8]) : fields[8] !== "")) throw invalidJournal();
    const mode = BigInt(fields[2]) & 0o170000n;
    if (mode === 0o040000n) {
      if (record.digest !== void 0) throw invalidJournal();
      directoryPaths.add(record.path);
    } else {
      if (typeof record.digest !== "string" || !sha256.test(record.digest) || mode !== 0o120000n && (mode !== 0o100000n || fields[5] !== "1")) throw invalidJournal();
      bytes += Number(fields[6]);
      if (bytes > maxBytes) throw invalidJournal();
    }
    if (record.path) {
      const parent = dirname(record.path);
      if (!directoryPaths.has(parent === "." ? "" : parent) || record.path !== "route.json" && record.path !== worktreeName && !record.path.startsWith(worktreeName + "/")) throw invalidJournal();
    }
    records.set(record.path, record);
    hashEntry(hash, record.path, record.stamp, record.digest);
  }
  if (!directoryPaths.has("") || !directoryPaths.has(worktreeName) || !directoryPaths.has(worktreeName + "/.git") || records.get("route.json")?.digest !== createHash("sha256").update(layout.marker).digest("hex") || hash.digest("hex") !== journal.fingerprint) throw invalidJournal();
  return { journal, records };
}
async function inspectPendingPurge(target, layout) {
  const location = journalPaths(layout.store, target);
  const journalParents = [];
  for (const directory of [...location.parents, location.folder]) {
    try {
      journalParents.push(await privateDirectory(directory));
    } catch (error) {
      if (absent(error)) return void 0;
      throw error;
    }
  }
  const metadata = await readMetadata(location.path, maxJournalBytes);
  if ((metadata.entry.stat.mode & 0o077n) !== 0n || metadata.entry.stat.uid !== journalParents.at(-1).stat.uid || metadata.entry.stat.dev !== layout.storeDevice) throw invalidJournal();
  const { journal, records } = validatePurgeJournal(metadata.contents, target, layout);
  const { snapshotId, routeKey, quarantinePath } = target;
  const { originalPath, store, configuredRoot, worktreePath, cwd, manifest, routeLayout, quarantineRoot, quarantineParent } = layout;
  const entries = [];
  let bytes = 0;
  let files = 0;
  async function walk(entry, path) {
    const expected = records.get(path);
    if (!expected || !expected.stamp.startsWith(identity(entry.stat) + ":")) {
      throw new Error("\u56DE\u6536\u533A\u51FA\u73B0\u65B0\u589E\u6216\u66FF\u6362\u7684\u6587\u4EF6\uFF0C\u6C38\u4E45\u5220\u9664\u5DF2\u505C\u6B62\u3002" + entry.path);
    }
    entries.push(entry);
    if (entry.stat.isDirectory()) {
      if (await realpath(entry.path) !== entry.path) throw changed(entry.path);
      const names = (await readdir(entry.path, { encoding: "buffer" })).map((name) => decoder.decode(name)).sort();
      for (const name of names) {
        const childPath = join(entry.path, name);
        await walk({ path: childPath, stat: await lstat(childPath, { bigint: true }) }, path ? path + "/" + name : name);
      }
      return;
    }
    if (stamp(entry.stat) !== expected.stamp) throw changed(entry.path);
    const hash = createHash("sha256");
    if (entry.stat.isSymbolicLink()) hash.update(await readlink(entry.path, { encoding: "buffer" }));
    else await fileContents(entry, (chunk) => {
      hash.update(chunk);
    });
    if (hash.digest("hex") !== expected.digest) throw changed(entry.path);
    files++;
    bytes += Number(entry.stat.size);
  }
  rejectLinuxMounts(quarantinePath);
  const wrapper = await privateDirectory(quarantinePath);
  if (layout.layout && !comparisonRouteOwnsDirectory(layout.layout, wrapper.stat)) throw invalidJournal();
  await walk(wrapper, "");
  const preview = {
    snapshotId,
    routeKey,
    quarantinePath,
    wrapperPath: quarantinePath,
    worktreePath,
    cwd,
    bytes,
    files,
    dirty: journal.dirty,
    fingerprint: journal.fingerprint,
    purgePending: true,
    purgePartial: entries.length !== journal.entries.length
  };
  const inspected = {
    preview,
    originalPath,
    store,
    configuredRoot,
    quarantineRoot,
    quarantineParent,
    entries,
    parents: [...layout.parents, ...journalParents],
    manifest: manifest.entry,
    routeLayout: routeLayout?.entry,
    journal: metadata.entry
  };
  verifyInventory(inspected);
  return inspected;
}
async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (!absent(error)) throw error;
    return false;
  }
}
async function findQuarantinedRoute(target) {
  try {
    const { originalPath, quarantineRoot, quarantineParent } = await storagePaths(target);
    if (await exists(originalPath)) return void 0;
    for (const directory of [quarantineRoot, dirname(quarantineParent), quarantineParent]) {
      await privateDirectory(directory);
    }
    const candidates = await readdir(quarantineParent);
    if (candidates.length === 0) return void 0;
    if (candidates.length !== 1 || !quarantineId.test(candidates[0])) throw new Error("Comparison route quarantine is ambiguous");
    const found = await inspectQuarantinedRoute({ ...target, quarantinePath: join(quarantineParent, candidates[0]) });
    if (await exists(originalPath)) throw changed(originalPath);
    return found;
  } catch (error) {
    if (!absent(error)) throw error;
  }
}
function processUsingRoute(pid) {
  return new Error(`\u8FDB\u7A0B ${pid} \u6B63\u5728\u4F7F\u7528\u6B64\u76EE\u5F55\uFF0C\u53EF\u80FD\u662F\u5BBF\u4E3B\u4FDD\u7559\u7684\u6267\u884C\u73AF\u5883\u3002\u8BF7\u5148\u7ED3\u675F\u76F8\u5173\u4EFB\u52A1\u5E76\u5173\u95ED\u5360\u7528\u7A0B\u5E8F\uFF1B\u82E5\u4EFB\u52A1\u5DF2\u7ED3\u675F\uFF0C\u53EF\u91CD\u542F\u5BBF\u4E3B\u5E94\u7528\u540E\u91CD\u65B0\u9884\u89C8\u3002`);
}
async function assertLinuxRouteUnused(path) {
  const uid = process.getuid();
  const processes = await readdir("/proc");
  for (const pid of processes.filter((name) => /^\d+$/.test(name))) {
    const directory = join("/proc", pid);
    const descriptors = join(directory, "fd");
    try {
      if ((await lstat(directory)).uid !== uid) continue;
      const fdPaths = (await readdir(descriptors)).map((fd) => join(descriptors, fd));
      for (const file of [join(directory, "cwd"), ...fdPaths]) {
        try {
          const linked = await readlink(file);
          if (isAbsolute(linked) && contains(path, linked)) throw processUsingRoute(pid);
        } catch (error) {
          if (!absent(error)) throw error;
        }
      }
    } catch (error) {
      if (!absent(error) && error?.code !== "ESRCH") throw error;
    }
  }
}
async function assertManagedRouteUnused(path) {
  if (process.platform === "linux") return assertLinuxRouteUnused(path);
  if (process.platform !== "darwin") throw new Error("\u5F53\u524D\u7CFB\u7EDF\u65E0\u6CD5\u6838\u5BF9\u8FDB\u7A0B\u662F\u5426\u5728\u4F7F\u7528\u6B64\u76EE\u5F55\u3002");
  return new Promise((resolve2, reject) => {
    execFile("/usr/sbin/lsof", ["-nP", "-F0p", "+D", path], { timeout: 12e3, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const pid = /(?:^|\n)p(\d+)\0/.exec(stdout)?.[1];
      if (pid) return reject(processUsingRoute(pid));
      if (!stdout.trim() && !stderr.trim() && (error === null || error.code === 1)) return resolve2();
      reject(new Error("\u7CFB\u7EDF\u65E0\u6CD5\u786E\u8BA4\u6B64\u76EE\u5F55\u5DF2\u505C\u6B62\u4F7F\u7528\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002"));
    });
  });
}
async function authorize(inventory, guard) {
  if (inventory.preview.fingerprint !== guard.expectedFingerprint) {
    throw new Error("Comparison worktree changed since cleanup preview");
  }
  await guard.beforeWrite(inventory.preview);
  await assertManagedRouteUnused(inventory.preview.wrapperPath);
}
function moveIntoEmptyDirectory(source, destination) {
  mkdirSync(destination, { mode: 448 });
  const reserved = identity(lstatSync(destination, { bigint: true }));
  try {
    const destinationStat = lstatSync(destination, { bigint: true });
    requirePrivateDirectory(destination, destinationStat, realpathSync(destination));
    if (identity(destinationStat) !== reserved) throw changed(destination);
    renameSync(source, destination);
  } catch (error) {
    try {
      if (identity(lstatSync(destination, { bigint: true })) === reserved) rmdirSync(destination);
    } catch {
    }
    throw error;
  }
}
function syncDirectory(path) {
  const directory = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
function createPrivateDirectory(path, device, durable = false) {
  let created = false;
  try {
    mkdirSync(path, { mode: 448 });
    created = true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const stat = lstatSync(path, { bigint: true });
  requirePrivateDirectory(path, stat, stat.isDirectory() ? realpathSync(path) : "");
  if (stat.dev !== device) throw new Error("Comparison quarantine is on another filesystem");
  if (created && durable) syncDirectory(dirname(path));
  return { path, stat };
}
async function cleanupManagedRoute(target) {
  const inventory = await inspect(target);
  await authorize(inventory, target);
  verifyInventory(inventory);
  const { quarantineRoot, quarantineParent } = inventory;
  for (const directory of [quarantineRoot, dirname(quarantineParent), quarantineParent]) {
    inventory.parents.push(createPrivateDirectory(directory, inventory.entries[0].stat.dev));
  }
  const quarantinePath = join(quarantineParent, randomUUID());
  verifyInventory(inventory);
  moveIntoEmptyDirectory(inventory.originalPath, quarantinePath);
  return { ...inventory.preview, quarantinePath };
}
async function restoreManagedRoute(target) {
  const layout = await routeInspectionPaths(target);
  const { folder } = journalPaths(layout.store, target);
  if (await exists(folder)) throw new Error("\u6B64\u76EE\u5F55\u5DF2\u5F00\u59CB\u6C38\u4E45\u5220\u9664\uFF0C\u53EA\u80FD\u7EE7\u7EED\u5220\u9664\u3002");
  const inventory = await inspect(target, layout);
  await authorize(inventory, target);
  verifyInventory(inventory);
  if (lstatSync(folder, { throwIfNoEntry: false })) throw new Error("\u6B64\u76EE\u5F55\u5DF2\u5F00\u59CB\u6C38\u4E45\u5220\u9664\uFF0C\u53EA\u80FD\u7EE7\u7EED\u5220\u9664\u3002");
  moveIntoEmptyDirectory(target.quarantinePath, inventory.originalPath);
  const { preview, originalPath: wrapperPath } = inventory;
  return {
    ...preview,
    wrapperPath,
    worktreePath: join(wrapperPath, layout.worktreeName),
    cwd: join(wrapperPath, relative(preview.wrapperPath, preview.cwd))
  };
}
function persistPurgeJournal(target, layout, inventory) {
  const location = journalPaths(layout.store, target);
  const journal = {
    version: 1,
    snapshotId: target.snapshotId,
    routeKey: target.routeKey,
    quarantinePath: target.quarantinePath,
    fingerprint: inventory.preview.fingerprint,
    dirty: inventory.preview.dirty,
    entries: inventory.entries.map(({ path, stat, digest }) => {
      const relativePath = relative(target.quarantinePath, path).split(sep).join("/");
      return { path: relativePath, stamp: stamp(stat, !relativePath), digest };
    })
  };
  const raw = JSON.stringify(journal);
  if (Buffer.byteLength(raw) > maxJournalBytes) throw new Error("Comparison purge inventory exceeds its size limit");
  validatePurgeJournal(raw, target, layout);
  for (const path of location.parents) inventory.parents.push(createPrivateDirectory(path, layout.storeDevice, true));
  const parent = dirname(location.folder);
  if (lstatSync(location.folder, { throwIfNoEntry: false })) throw invalidJournal();
  const temporary = mkdtempSync(join(parent, ".pending-"));
  const temporaryFile = join(temporary, "inventory.json");
  let published = false;
  try {
    const file = openSync(temporaryFile, "wx", 384);
    try {
      writeFileSync(file, raw);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    syncDirectory(temporary);
    renameSync(temporary, location.folder);
    published = true;
    syncDirectory(parent);
  } finally {
    if (!published) {
      if (lstatSync(temporaryFile, { throwIfNoEntry: false })) unlinkSync(temporaryFile);
      rmdirSync(temporary);
    }
  }
  inventory.parents.push(createPrivateDirectory(location.folder, layout.storeDevice));
  inventory.journal = { path: location.path, stat: lstatSync(location.path, { bigint: true }) };
}
async function purgeManagedRoute(target) {
  const layout = await routeInspectionPaths(target);
  const inventory = await inspectPendingPurge(target, layout) ?? await inspect(target, layout);
  if (inventory.preview.purgeBlockedReason) throw new Error(inventory.preview.purgeBlockedReason);
  await authorize(inventory, target);
  verifyInventory(inventory);
  const directoryPermissions = constants.W_OK | constants.X_OK;
  accessSync(dirname(target.quarantinePath), directoryPermissions);
  for (const { path, stat } of inventory.entries) {
    if (stat.isDirectory()) accessSync(path, directoryPermissions);
  }
  if (!inventory.journal) {
    persistPurgeJournal(target, layout, inventory);
  } else {
    const journalDirectory2 = dirname(inventory.journal.path);
    syncDirectory(journalDirectory2);
    syncDirectory(dirname(journalDirectory2));
  }
  verifyInventory(inventory);
  for (const { path, stat } of inventory.entries.reverse()) {
    const parent = dirname(path);
    if (realpathSync(parent) !== parent) throw changed(parent);
    const current = lstatSync(path, { bigint: true });
    if (stat.isDirectory()) {
      if (identity(current) !== identity(stat)) throw changed(path);
      rmdirSync(path);
    } else {
      if (stamp(current) !== stamp(stat)) throw changed(path);
      unlinkSync(path);
    }
  }
  syncDirectory(dirname(target.quarantinePath));
  const journal = inventory.journal;
  const journalDirectory = dirname(journal.path);
  if (realpathSync(journalDirectory) !== journalDirectory) throw changed(journalDirectory);
  if (stamp(lstatSync(journal.path, { bigint: true })) !== stamp(journal.stat)) throw changed(journal.path);
  unlinkSync(journal.path);
  rmdirSync(journalDirectory);
  syncDirectory(dirname(journalDirectory));
  return { ...inventory.preview, quarantinePath: target.quarantinePath };
}

export {
  findManagedRouteProvenance,
  inspectManagedRoute,
  inspectQuarantinedRoute,
  findQuarantinedRoute,
  assertManagedRouteUnused,
  cleanupManagedRoute,
  restoreManagedRoute,
  purgeManagedRoute
};

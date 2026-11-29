import {
  compareSnapshots,
  comparisonResultFiles,
  comparisonSnapshotLimits,
  lfFromCrlf,
  liveCheckoutOptions,
  readCheckoutPolicy,
  readComparisonRepositoryIdentity,
  readComparisonSnapshotPatch,
  readStoredComparisonSnapshot,
  withoutCheckoutFilters
} from "./chunk-TSOCDJCC.js";
import {
  runGit
} from "./chunk-QNHZTMLL.js";

// ../workbench-core/src/comparison-apply.ts
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep, win32 } from "node:path";
var targetLocks = /* @__PURE__ */ new Map();
var readLimit = 32 * 1024 * 1024;
function runGit2(cwd, args, input) {
  return runGit(cwd, args, { input, maxBytes: readLimit, timeout: 12e4 });
}
async function gitLine(cwd, args) {
  return (await runGit2(cwd, args)).toString("utf8").replace(/\n$/, "");
}
async function targetRoot(cwd) {
  return realpath(await gitLine(cwd, ["rev-parse", "--show-toplevel"]));
}
function text(error) {
  return error instanceof Error ? error.message : String(error);
}
function absent(error) {
  return error?.code === "ENOENT";
}
async function statIfPresent(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!absent(error)) throw error;
  }
}
function validatePath(path) {
  if (!path || isAbsolute(path) || win32.parse(path).root || /[\\\0]/.test(path) || path.split("/").some((part) => !part || part === "." || part === ".." || /^\.git$/i.test(part))) {
    throw new Error("\u4E0D\u652F\u6301\u7684\u5E94\u7528\u8DEF\u5F84\uFF1A" + path);
  }
}
function fileChanges(base, result) {
  const before = new Map(base.files.map((file) => [file.path, file]));
  const after = new Map(comparisonResultFiles(base, result).map((file) => [file.path, file]));
  return [.../* @__PURE__ */ new Set([...before.keys(), ...after.keys()])].sort().flatMap((path) => {
    const old = before.get(path);
    const updated = after.get(path);
    if (old?.oid === updated?.oid && old?.mode === updated?.mode) return [];
    validatePath(path);
    return [{ path, before: old, after: updated }];
  });
}
function statIdentity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mode, stat.mtimeMs, stat.ctimeMs];
}
function sameFile(expected, actual) {
  const actualFields = statIdentity(actual);
  return statIdentity(expected).every((field, i) => field === actualFields[i]);
}
async function readStableFile(path, initial) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(initial, await handle.stat())) throw new Error("\u8BFB\u53D6\u671F\u95F4\u76EE\u6807\u6587\u4EF6\u53D1\u751F\u53D8\u5316\uFF1A" + path);
    const data = Buffer.allocUnsafe(initial.size + 1);
    let count = 0;
    while (count < data.length) {
      const { bytesRead } = await handle.read(data, count, data.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count !== initial.size || !sameFile(initial, await handle.stat()) || !sameFile(initial, await lstat(path))) {
      throw new Error("\u8BFB\u53D6\u671F\u95F4\u76EE\u6807\u6587\u4EF6\u53D1\u751F\u53D8\u5316\uFF1A" + path);
    }
    return data.subarray(0, count);
  } finally {
    await handle.close();
  }
}
function expectedPaths(changes, side) {
  const files = /* @__PURE__ */ new Map();
  const directories = /* @__PURE__ */ new Map();
  for (const change of changes) {
    const file = change[side];
    if (!file) continue;
    files.set(change.path, file);
    const parts = change.path.split("/");
    for (let count = 1; count < parts.length; count++) {
      const directory = parts.slice(0, count).join("/");
      const children = directories.get(directory) ?? /* @__PURE__ */ new Set();
      children.add(parts[count]);
      directories.set(directory, children);
    }
  }
  return { files, directories };
}
async function verifyReplacementDirectory(root, path, directories) {
  const target = join(root, path);
  const stat = await lstat(target);
  if (!stat.isDirectory() || await realpath(target) !== target) throw new Error("\u76EE\u6807\u76EE\u5F55\u5DF2\u53D8\u5316\uFF1A" + path);
  const names = (await readdir(target)).sort();
  const expected = directories.get(path);
  if (names.length !== expected.size || names.some((name) => !expected.has(name))) {
    throw new Error("\u5C06\u66FF\u6362\u7684\u76EE\u6807\u76EE\u5F55\u5305\u542B\u8865\u4E01\u4E4B\u5916\u7684\u6587\u4EF6\u6216\u76EE\u5F55\uFF1A" + path);
  }
  const nested = [];
  for (const name of names) {
    const child = path + "/" + name;
    if (directories.has(child)) nested.push(await verifyReplacementDirectory(root, child, directories));
  }
  if (!sameFile(stat, await lstat(target))) throw new Error("\u8BFB\u53D6\u671F\u95F4\u76EE\u6807\u76EE\u5F55\u53D1\u751F\u53D8\u5316\uFF1A" + path);
  return [path, statIdentity(stat), nested];
}
async function verifyFile(root, path, files, directories, format, normalizes) {
  const expected = files.get(path);
  const segments = path.split("/");
  const parentIdentity = [];
  let directory = root;
  for (let index = 0; index < segments.length - 1; index++) {
    directory = join(directory, segments[index]);
    const parent = await statIfPresent(directory);
    if (!parent) {
      if (expected) throw new Error("\u76EE\u6807\u4E2D\u7F3A\u5C11\u539F\u6587\u4EF6\uFF1A" + path);
      return [path, parentIdentity, null];
    }
    if (!parent.isDirectory()) {
      if (!expected && parent.isFile() && files.has(segments.slice(0, index + 1).join("/"))) {
        return [path, parentIdentity, statIdentity(parent)];
      }
      throw new Error("\u76EE\u6807\u8DEF\u5F84\u7ECF\u8FC7\u975E\u76EE\u5F55\u6216\u7B26\u53F7\u94FE\u63A5\uFF1A" + path);
    }
    if (await statIfPresent(join(directory, ".git"))) throw new Error("\u76EE\u6807\u8DEF\u5F84\u5C5E\u4E8E\u5D4C\u5957 Git \u5DE5\u4F5C\u533A\uFF1A" + path);
    parentIdentity.push([parent.dev, parent.ino]);
  }
  const target = join(root, path);
  const state = await statIfPresent(target);
  if (!expected) {
    if (directories.has(path)) return [path, parentIdentity, await verifyReplacementDirectory(root, path, directories)];
    if (state) throw new Error("\u76EE\u6807\u65B0\u589E\u8DEF\u5F84\u5DF2\u5B58\u5728\uFF1A" + path);
    return [path, parentIdentity, null];
  }
  if (!state?.isFile() || state.size > comparisonSnapshotLimits.fileBytes || state.size !== expected.bytes && !normalizes || (state.mode & 64 ? "100755" : "100644") !== expected.mode) {
    throw new Error("\u76EE\u6807\u6587\u4EF6\u5185\u5BB9\u3001\u7C7B\u578B\u6216\u6A21\u5F0F\u4E0E\u5171\u540C\u8D77\u70B9\u4E0D\u540C\uFF1A" + path);
  }
  if (state.nlink !== 1) throw new Error("\u76EE\u6807\u6587\u4EF6\u5B58\u5728\u786C\u94FE\u63A5\uFF1A" + path);
  const data = await readStableFile(target, state);
  const delta = relative(root, await realpath(target));
  if (delta === ".." || delta.startsWith(".." + sep) || isAbsolute(delta)) {
    throw new Error("\u8BFB\u53D6\u671F\u95F4\u76EE\u6807\u6587\u4EF6\u53D1\u751F\u53D8\u5316\uFF1A" + path);
  }
  const oid = createHash(format).update(`blob ${data.length}\0`).update(data).digest("hex");
  if (oid !== expected.oid) {
    const lf = normalizes ? lfFromCrlf(data) : void 0;
    if (!lf || lf.length !== expected.bytes || createHash(format).update(`blob ${lf.length}\0`).update(lf).digest("hex") !== expected.oid) {
      throw new Error("\u76EE\u6807\u6587\u4EF6\u5185\u5BB9\u4E0E\u5171\u540C\u8D77\u70B9\u4E0D\u540C\uFF1A" + path);
    }
  }
  return [path, parentIdentity, statIdentity(state), oid];
}
async function indexFingerprint(path) {
  const initial = await statIfPresent(path);
  if (!initial) return "missing";
  if (!initial.isFile() || initial.size > readLimit) throw new Error("\u76EE\u6807 Git \u6682\u5B58\u533A\u65E0\u6CD5\u5B89\u5168\u9A8C\u8BC1");
  const data = await readStableFile(path, initial);
  return createHash("sha256").update(data).digest("hex");
}
async function targetState(base, result, targetCwd, changes, expectedSide = "before") {
  const root = await targetRoot(targetCwd);
  const [head, branch, format, indexPath, indexEntries, repositoryIdentity, checkout] = await Promise.all([
    gitLine(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
    gitLine(root, ["rev-parse", "--symbolic-full-name", "HEAD"]),
    gitLine(root, ["rev-parse", "--show-object-format"]),
    gitLine(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]),
    runGit2(root, ["ls-files", "-v", "--stage", "-z"]),
    readComparisonRepositoryIdentity(root),
    readCheckoutPolicy(root, changes.map((change) => change.path))
  ]);
  const expectedRepository = base.repositoryIdentity ?? (root === base.repoRoot ? repositoryIdentity : await readComparisonRepositoryIdentity(base.repoRoot).catch(() => void 0));
  if (repositoryIdentity !== expectedRepository) throw new Error("\u5E94\u7528\u76EE\u6807\u4E0E\u5171\u540C\u8D77\u70B9\u4E0D\u5C5E\u4E8E\u540C\u4E00 Git \u4ED3\u5E93");
  if (head !== base.baseCommit || format !== base.objectFormat) throw new Error("\u76EE\u6807\u5DE5\u4F5C\u533A\u7684 Git \u8D77\u70B9\u5DF2\u53D8\u5316");
  const affected = new Set(changes.map((change) => change.path));
  for (const entry of indexEntries.toString("utf8").split("\0").filter(Boolean)) {
    const separator = entry.indexOf("	");
    const [flag, , , stage] = entry.slice(0, separator).split(" ");
    if (stage !== "0") throw new Error("\u8BF7\u5148\u89E3\u51B3\u76EE\u6807\u5DE5\u4F5C\u533A\u4E2D\u7684 Git \u51B2\u7A81");
    if (flag.toUpperCase() === "S" && affected.has(entry.slice(separator + 1))) {
      throw new Error("\u76EE\u6807\u8DEF\u5F84\u53D7\u7A00\u758F\u68C0\u51FA\u9650\u5236\uFF1A" + entry.slice(separator + 1));
    }
  }
  const index = await indexFingerprint(indexPath);
  const gitFingerprint = createHash("sha256").update(JSON.stringify([root, repositoryIdentity, head, branch, format, indexPath, index])).digest("hex");
  const expected = expectedPaths(changes, expectedSide);
  const files = [];
  for (const change of changes) {
    files.push(await verifyFile(
      root,
      change.path,
      expected.files,
      expected.directories,
      format,
      (expectedSide === "after" || base.commit === base.baseCommit) && checkout.normalizes(change.path)
    ));
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([base.id, result.id, gitFingerprint, checkout.fingerprint, files])).digest("hex");
  return { root, fingerprint, gitFingerprint };
}
async function withTargetLock(target, operation) {
  const next = (targetLocks.get(target) ?? Promise.resolve()).catch(() => void 0).then(operation);
  targetLocks.set(target, next);
  try {
    return await next;
  } finally {
    if (targetLocks.get(target) === next) targetLocks.delete(target);
  }
}
function withTargetWorktreeLock(cwd, operation) {
  return withTargetLock("cwd:" + cwd, async () => {
    const root = await targetRoot(cwd).catch(() => void 0);
    return root ? withTargetLock("root:" + root, () => operation(root)) : operation(void 0);
  });
}
var applyFlags = ["apply", "--no-index", "--binary", "--whitespace=nowarn"];
async function runApply(root, patch, check = false) {
  const guards = await withoutCheckoutFilters(root);
  await runGit(root, [...guards, ...applyFlags, ...check ? ["--check"] : [], "-"], {
    ...liveCheckoutOptions,
    input: patch,
    maxBytes: readLimit,
    timeout: 12e4
  });
}
function blocked(preview, reason) {
  return { ...preview, canApply: false, reason };
}
function fileList(files) {
  if (!files.length) return "\uFF08\u65E0\u6587\u4EF6\uFF09";
  const shown = files.slice(0, 10).join("\u3001");
  return files.length > 10 ? shown + ` \u7B49 ${files.length} \u4E2A\u6587\u4EF6` : shown;
}
async function prepare(baseRequest, resultRequest, targetCwd) {
  const [base, result] = await Promise.all([readStoredComparisonSnapshot(baseRequest), readStoredComparisonSnapshot(resultRequest)]);
  const diff = await compareSnapshots(base, result);
  const changes = fileChanges(base, result);
  const preview = {
    fingerprint: "",
    patch: diff.patch,
    files: changes.map((change) => change.path),
    truncated: diff.truncated,
    canApply: false
  };
  const prepared = { preview, base, result, changes };
  if (!changes.length) {
    preview.reason = "\u6240\u9009\u8DEF\u7EBF\u76F8\u5BF9\u5171\u540C\u8D77\u70B9\u6CA1\u6709\u4EE3\u7801\u6539\u52A8";
    return prepared;
  }
  try {
    const diffPaths = new Set(diff.files.flatMap(({ path, oldPath }) => oldPath ? [path, oldPath] : [path]));
    if (diffPaths.size !== changes.length || changes.some(({ path }) => !diffPaths.has(path))) {
      throw new Error("\u56FA\u5B9A\u7684\u6587\u4EF6\u6E05\u5355\u4E0E Git \u5DEE\u5F02\u4E0D\u4E00\u81F4");
    }
    if (changes.some(({ before, after }) => before?.mode === "120000" || after?.mode === "120000")) {
      throw new Error("\u6682\u4E0D\u652F\u6301\u81EA\u52A8\u5E94\u7528\u542B\u6709\u7B26\u53F7\u94FE\u63A5\u6539\u52A8\u7684\u7ED3\u679C");
    }
    for (const change of changes) {
      if ([change.before, change.after].some((file) => file && (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > comparisonSnapshotLimits.fileBytes))) {
        throw new Error("\u5FEB\u7167\u6587\u4EF6\u5927\u5C0F\u65E0\u6CD5\u5B89\u5168\u9A8C\u8BC1\uFF1A" + change.path);
      }
    }
    const patch = await readComparisonSnapshotPatch(base, result);
    if (!patch.length) throw new Error("\u672A\u80FD\u751F\u6210\u7528\u4E8E\u5E94\u7528\u7684\u8865\u4E01");
    const state = await targetState(base, result, targetCwd, changes);
    await runApply(state.root, patch, true);
    const confirmed = await targetState(base, result, targetCwd, changes);
    if (confirmed.fingerprint !== state.fingerprint) throw new Error("\u9884\u68C0\u671F\u95F4\u76EE\u6807\u5DE5\u4F5C\u533A\u53D1\u751F\u53D8\u5316");
    return { ...prepared, preview: { ...preview, canApply: true, fingerprint: state.fingerprint }, state, patch };
  } catch (error) {
    return { ...prepared, preview: blocked(preview, text(error)) };
  }
}
async function previewComparisonApplication(base, result, targetCwd) {
  return (await prepare(base, result, targetCwd)).preview;
}
async function applyComparisonApplication(base, result, targetCwd, expectedFingerprint, beforeWrite, bindFingerprint) {
  return withTargetWorktreeLock(targetCwd, async (root) => {
    const prepared = await prepare(base, result, targetCwd);
    const { state, patch, changes } = prepared;
    const preview = bindFingerprint && prepared.preview.fingerprint ? { ...prepared.preview, fingerprint: bindFingerprint(prepared.preview.fingerprint) } : prepared.preview;
    const unchanged = (reason) => ({ ...blocked(preview, reason), applied: false });
    if (!preview.canApply || !state || !patch) return { ...preview, applied: false };
    if (!expectedFingerprint || expectedFingerprint !== preview.fingerprint || state.root !== root) {
      return unchanged("\u76EE\u6807\u5DE5\u4F5C\u533A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8");
    }
    await beforeWrite?.(state.gitFingerprint);
    if (beforeWrite) {
      const confirmed = await targetState(prepared.base, prepared.result, targetCwd, changes).catch(() => void 0);
      if (confirmed?.fingerprint !== state.fingerprint) return unchanged("\u5E94\u7528\u524D\u76EE\u6807\u5DE5\u4F5C\u533A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8");
    }
    try {
      await runApply(state.root, patch);
    } catch (error) {
      try {
        const afterFailure = await targetState(prepared.base, prepared.result, targetCwd, changes);
        if (afterFailure.fingerprint === state.fingerprint) return unchanged("Git \u672A\u80FD\u5E94\u7528\u8865\u4E01\uFF1A" + text(error));
      } catch {
      }
      return unchanged("\u5E94\u7528\u5931\u8D25\uFF0C\u76EE\u6807\u53EF\u80FD\u5DF2\u90E8\u5206\u5199\u5165\uFF0C\u8BF7\u6838\u5BF9\u6587\u4EF6\uFF1A" + fileList(preview.files) + "\uFF08\u8BE6\u60C5\uFF1A" + text(error) + "\uFF09");
    }
    try {
      const after = await targetState(prepared.base, prepared.result, targetCwd, changes, "after");
      if (after.gitFingerprint !== state.gitFingerprint) throw new Error("\u76EE\u6807 Git \u5206\u652F\u6216\u6682\u5B58\u533A\u5728\u5E94\u7528\u671F\u95F4\u53D1\u751F\u53D8\u5316");
      return { ...preview, applied: true };
    } catch (error) {
      return unchanged("\u8865\u4E01\u5DF2\u5199\u5165\u4F46\u7ED3\u679C\u6838\u9A8C\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u6587\u4EF6\uFF1A" + fileList(preview.files) + "\uFF08\u8BE6\u60C5\uFF1A" + text(error) + "\uFF09");
    }
  });
}
async function checkComparisonApplication(baseRequest, resultRequest, targetCwd, gitFingerprint) {
  if (!gitFingerprint) return "uncertain";
  return withTargetWorktreeLock(targetCwd, async (root) => {
    if (!root) return "uncertain";
    try {
      const [base, result] = await Promise.all([readStoredComparisonSnapshot(baseRequest), readStoredComparisonSnapshot(resultRequest)]);
      const changes = fileChanges(base, result);
      if (!changes.length) return "uncertain";
      const [after, before] = await Promise.allSettled([
        targetState(base, result, targetCwd, changes, "after"),
        targetState(base, result, targetCwd, changes)
      ]);
      const matches = (state) => state.status === "fulfilled" && state.value.root === root && state.value.gitFingerprint === gitFingerprint;
      const afterMatches = matches(after);
      if (afterMatches === matches(before)) return "uncertain";
      return afterMatches ? "applied" : "unchanged";
    } catch {
      return "uncertain";
    }
  });
}

export {
  withTargetWorktreeLock,
  previewComparisonApplication,
  applyComparisonApplication,
  checkComparisonApplication
};

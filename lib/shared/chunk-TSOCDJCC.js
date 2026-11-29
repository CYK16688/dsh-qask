import {
  ComparisonError
} from "./chunk-L7R7BN3I.js";
import {
  workbenchDataHome
} from "./chunk-CC624U6B.js";
import {
  runGit,
  runGitWithCode
} from "./chunk-QNHZTMLL.js";
import {
  platformName
} from "./chunk-VUQK5XXH.js";

// ../workbench-core/src/comparison-snapshot.ts
import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync
} from "node:fs";
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { TextDecoder } from "node:util";

// ../workbench-core/src/git-checkout.ts
var attributes = ["text", "eol", "crlf", "filter", "working-tree-encoding", "ident"];
var liveCheckoutOptions = { includeUserConfig: true, honorCheckoutConfig: true };
async function config(root, pattern, namesOnly = false) {
  const flags = namesOnly ? ["--name-only"] : [];
  const { stdout, code } = await runGitWithCode(
    root,
    ["config", "--null", ...flags, "--get-regexp", pattern],
    liveCheckoutOptions
  );
  if (code === 1) return [];
  if (code !== 0) throw new Error("\u65E0\u6CD5\u8BFB\u53D6\u5DE5\u4F5C\u6811\u7684 Git \u914D\u7F6E\u3002");
  return stdout.toString("utf8").split("\0").slice(0, -1);
}
async function readCheckoutPolicy(root, paths) {
  const [settings, raw] = await Promise.all([
    config(root, "^core\\.(autocrlf|eol|attributesfile)$"),
    paths.length ? runGit(root, ["check-attr", "-z", "--stdin", ...attributes], {
      ...liveCheckoutOptions,
      input: paths.join("\0") + "\0"
    }) : Buffer.alloc(0)
  ]);
  const configured = new Map(settings.map((entry) => {
    const separator = entry.indexOf("\n");
    return separator < 0 ? [entry, "true"] : [entry.slice(0, separator), entry.slice(separator + 1)];
  }));
  const values = raw.toString("utf8").split("\0").slice(0, -1);
  const files = /* @__PURE__ */ new Map();
  for (let i = 0; i < values.length; i += 3) {
    const [path, key, value] = values.slice(i, i + 3);
    const entry = files.get(path) ?? {};
    entry[key] = value;
    files.set(path, entry);
  }
  if (files.size !== paths.length || [...files.values()].some((entry) => attributes.some((key) => entry[key] === void 0))) {
    throw new Error("\u65E0\u6CD5\u8BFB\u53D6\u5DE5\u4F5C\u6811\u7684 Git \u6587\u4EF6\u5C5E\u6027\u3002");
  }
  const autocrlf = configured.get("core.autocrlf")?.toLowerCase();
  const auto = autocrlf !== void 0 && /^(true|yes|on|1|input)$/.test(autocrlf);
  function normalizes(path) {
    const entry = files.get(path);
    if (!entry || entry.filter !== "unspecified" && entry.filter !== "unset" || entry["working-tree-encoding"] !== "unspecified" && entry["working-tree-encoding"] !== "unset" || entry.ident !== "unspecified" && entry.ident !== "unset") return false;
    const text = entry.text === "unspecified" ? entry.crlf : entry.text;
    if (text === "unset") return false;
    return text === "set" || text === "auto" || text === "input" || entry.eol === "lf" || entry.eol === "crlf" || text === "unspecified" && auto;
  }
  function writesCrlf(path) {
    if (!normalizes(path)) return false;
    const entry = files.get(path);
    if (entry.eol === "crlf" || entry.eol === "lf") return entry.eol === "crlf";
    if (entry.text === "unspecified" && entry.crlf === "input" || autocrlf === "input") return false;
    if (auto) return true;
    const eol = configured.get("core.eol")?.toLowerCase();
    return eol === "crlf" || eol !== "lf" && process.platform === "win32";
  }
  return { normalizes, writesCrlf, fingerprint: JSON.stringify([settings, values]) };
}
async function withoutCheckoutFilters(root) {
  const keys = await config(root, "^filter\\..*\\.(clean|smudge|process|required)$", true);
  return [...new Set(keys)].flatMap((key) => ["-c", key + (key.endsWith(".required") ? "=false" : "=")]);
}
function lfFromCrlf(data) {
  let lines = 0;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    if (byte === 13 && data[i + 1] === 10) {
      lines++;
      i++;
    } else if (byte < 32 && byte !== 9 || byte === 127) return void 0;
  }
  if (!lines) return void 0;
  const converted = Buffer.allocUnsafe(data.length - lines);
  for (let read = 0, write = 0; read < data.length; read++, write++) {
    if (data[read] === 13) read++;
    converted[write] = data[read];
  }
  return converted;
}

// ../workbench-core/src/comparison-snapshot.ts
var comparisonSnapshotLimits = {
  files: 3e4,
  fileBytes: 32 * 1024 * 1024,
  totalBytes: 256 * 1024 * 1024,
  patchBytes: 1024 * 1024
};
var manifestLimit = 32 * 1024 * 1024;
var gitTimeoutMs = 18e4;
var decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
async function git(cwd, args, options = {}) {
  try {
    const output = await runGit(cwd, args, {
      input: options.input,
      maxBytes: options.maxBytes ?? manifestLimit,
      timeout: gitTimeoutMs,
      includeUserConfig: options.includeUserConfig,
      honorCheckoutConfig: options.honorCheckoutConfig,
      ...options.index === void 0 ? {} : { env: { GIT_INDEX_FILE: options.index } }
    });
    return { output, truncated: false };
  } catch (error) {
    if (options.truncate && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      const partial = error.partial;
      return { output: partial ?? Buffer.alloc(0), truncated: true };
    }
    throw error;
  }
}
function decode(buffer, label) {
  try {
    return decoder.decode(buffer);
  } catch {
    throw new Error(`${label} contains unsupported non-UTF-8 names or data`);
  }
}
async function gitLine(cwd, args, options) {
  return decode((await git(cwd, args, options)).output, "Git output").replace(/\n$/, "");
}
function gitRecords(buffer) {
  if (buffer.length === 0) return [];
  const records = decode(buffer, "Git inventory").split("\0");
  if (records.pop() !== "") throw new Error("Git inventory is incomplete");
  return records;
}
function contains(root, path) {
  const delta = relative(root, path);
  return delta !== ".." && !delta.startsWith(".." + sep) && !isAbsolute(delta);
}
function validatePath(path) {
  if (!path || isAbsolute(path) || win32.isAbsolute(path) || /[\\\0]/.test(path) || path.split("/").some((part) => !part || part === "." || part === ".." || /^\.git$/i.test(part))) {
    throw new Error("Unsupported snapshot path: " + JSON.stringify(path));
  }
}
function validateId(id) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw new Error("Invalid comparison snapshot or route ID");
}
function fileMode(mode, path) {
  if (mode === "160000") throw new Error("Submodule is unsupported in comparison snapshots: " + path);
  if (mode === "100644" || mode === "100755" || mode === "120000") return mode;
  throw new Error("Unsupported Git file mode at " + path);
}
function isAbsent(error) {
  const code = error?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
async function existingStat(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!isAbsent(error)) throw error;
  }
}
async function prospectiveRealpath(path) {
  if (await existingStat(path)) return realpath(path);
  const parent = dirname(path);
  if (parent === path) throw new Error("Cannot resolve comparison storage: " + path);
  return join(await prospectiveRealpath(parent), relative(parent, path));
}
function configuredStore() {
  return resolve(workbenchDataHome(), "plugin-data", "dsh-multipane", "comparison");
}
async function privateStore(sourceRoot) {
  const location = await prospectiveRealpath(configuredStore());
  if (contains(sourceRoot, location)) throw new Error("Comparison storage overlaps the source worktree");
  await mkdir(location, { recursive: true, mode: 448 });
  if (await realpath(configuredStore()) !== location) throw new Error("Comparison storage moved during preparation");
  return location;
}
async function privateDirectory(path) {
  if (await prospectiveRealpath(path) !== path) throw new Error("Comparison directory has an unexpected path");
  await mkdir(path, { recursive: true, mode: 448 });
  if (await realpath(path) !== path) throw new Error("Comparison directory moved during preparation");
}
function treeEntries(data) {
  const entries = /* @__PURE__ */ new Map();
  for (const record of gitRecords(data)) {
    const match = /^(\d+) (?:blob|commit) ([a-f0-9]+)\t([\s\S]+)$/.exec(record);
    if (!match) throw new Error("Unsupported Git tree entry");
    const [, mode, oid, path] = match;
    validatePath(path);
    entries.set(path, { mode: fileMode(mode, path), oid });
  }
  return entries;
}
async function readComparisonRepositoryIdentity(cwd) {
  const directory = await realpath(await gitLine(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory()) throw new Error("\u65E0\u6CD5\u786E\u8BA4 Git \u516C\u5171\u76EE\u5F55");
  return createHash("sha256").update(JSON.stringify([directory, String(info.dev), String(info.ino)])).digest("hex");
}
async function sourceDirectory(cwd) {
  const source = await realpath(cwd);
  const repoRoot = await realpath(await gitLine(source, ["rev-parse", "--show-toplevel"]));
  if (!contains(repoRoot, source)) throw new Error("Source directory is outside its Git worktree");
  const cwdRelative = relative(repoRoot, source).split(sep).join("/") || ".";
  if (cwdRelative !== ".") validatePath(cwdRelative);
  return { repoRoot, cwdRelative };
}
async function sourceInventory(cwd) {
  const { repoRoot, cwdRelative } = await sourceDirectory(cwd);
  const [head, branch, format, shallow, index, others, repositoryIdentity] = await Promise.all([
    gitLine(repoRoot, ["rev-parse", "--verify", "HEAD^{commit}"]),
    gitLine(repoRoot, ["rev-parse", "--symbolic-full-name", "HEAD"]),
    gitLine(repoRoot, ["rev-parse", "--show-object-format"]),
    gitLine(repoRoot, ["rev-parse", "--is-shallow-repository"]),
    git(repoRoot, ["ls-files", "-v", "--stage", "-z"]),
    git(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"], { includeUserConfig: true }),
    readComparisonRepositoryIdentity(repoRoot)
  ]);
  if (format !== "sha1" && format !== "sha256") throw new Error("Unsupported Git object format: " + format);
  if (shallow === "true") throw new Error("Shallow repositories are unsupported in comparison snapshots");
  const base = treeEntries((await git(repoRoot, ["ls-tree", "-r", "-z", head])).output);
  const tracked = gitRecords(index.output).map((record) => {
    const match = /^([A-Z]) (\d+) [a-f0-9]+ ([0-3])\t([\s\S]+)$/i.exec(record);
    if (!match) throw new Error("Unsupported Git index entry");
    const [, flag, mode, stage, path] = match;
    validatePath(path);
    if (stage !== "0") throw new Error("Resolve the Git conflict before capturing: " + path);
    if (flag.toUpperCase() === "S") throw new Error("Sparse or skip-worktree index entry is unsupported: " + path);
    fileMode(mode, path);
    return path;
  });
  const untracked = gitRecords(others.output);
  if (tracked.length > comparisonSnapshotLimits.files || base.size > comparisonSnapshotLimits.files || untracked.length > comparisonSnapshotLimits.files) {
    throw new Error(`Comparison snapshots support at most ${comparisonSnapshotLimits.files} paths per inventory`);
  }
  return { repoRoot, repositoryIdentity, cwdRelative, head, branch, format, index: index.output, tracked, base, untracked };
}
function sameStat(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.mode === after.mode && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}
function changedWhileReading(path) {
  return new Error("The source changed during snapshot capture: " + path);
}
async function safeSymlink(root, file, data) {
  const target = decode(data, "Symlink target");
  const invalid = (value) => isAbsolute(value) || win32.parse(value).root !== "" || value.includes("\\");
  const external = () => new Error("Symlink leaves the comparison worktree: " + relative(root, file));
  if (invalid(target)) throw external();
  let current = dirname(file);
  let components = target.split("/");
  let links = 0;
  while (components.length > 0) {
    const component = components.shift();
    if (component === "" || component === ".") continue;
    const next = join(current, component);
    if (!contains(root, next)) throw external();
    if (component !== ".." && (await existingStat(next))?.isSymbolicLink()) {
      if (++links > 40) throw new Error("Symlink cycle in comparison snapshot: " + relative(root, file));
      const nested = decode(await readlink(next, { encoding: "buffer" }), "Symlink target");
      if (invalid(nested)) throw external();
      components = [...nested.split("/"), ...components];
    } else {
      current = next;
    }
  }
  return target;
}
async function readSourceFile(root, path) {
  const components = path.split("/");
  const absolute = join(root, path);
  let directory = root;
  for (const component of components.slice(0, -1)) {
    directory = join(directory, component);
    const parent = await existingStat(directory);
    if (parent?.isSymbolicLink()) throw new Error("Snapshot path traverses a symlink: " + path);
    if (!parent?.isDirectory()) return void 0;
  }
  const before = await existingStat(absolute);
  if (before === void 0 || before.isDirectory()) return void 0;
  if (before.size > comparisonSnapshotLimits.fileBytes) {
    throw new Error("File exceeds the comparison snapshot size limit: " + path);
  }
  if (before.isSymbolicLink()) {
    const data = await readlink(absolute, { encoding: "buffer" });
    await safeSymlink(root, absolute, data);
    if (!sameStat(before, await lstat(absolute))) throw changedWhileReading(path);
    return { mode: "120000", data };
  }
  if (!before.isFile()) throw new Error("Unsupported file type in comparison snapshot: " + path);
  const file = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameStat(before, await file.stat())) throw changedWhileReading(path);
    const data = Buffer.allocUnsafe(before.size + 1);
    let count = 0;
    while (count < data.length) {
      const { bytesRead } = await file.read(data, count, data.length - count, count);
      if (bytesRead === 0) break;
      count += bytesRead;
    }
    if (count !== before.size || !sameStat(before, await file.stat()) || !sameStat(before, await lstat(absolute)) || !contains(root, await realpath(absolute))) {
      throw changedWhileReading(path);
    }
    return { mode: before.mode & 64 ? "100755" : "100644", data: data.subarray(0, count) };
  } finally {
    await file.close();
  }
}
function hashInventory(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(JSON.stringify(file) + "\0");
  return hash.digest("hex");
}
function sameCheckoutInventory(left, right) {
  return left.checkoutTree === right.checkoutTree && (!left.checkoutTree || hashInventory(left.checkoutFiles ?? []) === hashInventory(right.checkoutFiles ?? []));
}
async function scanSource(source, selection, storeBlob) {
  const includedUntracked = [...new Set(selection === "all" ? source.untracked : selection)].sort();
  const available = new Set(source.untracked);
  for (const path of includedUntracked) {
    validatePath(path);
    if (!available.has(path)) throw new Error("Selected path is not a non-ignored untracked file: " + path);
  }
  const selected = new Set(includedUntracked);
  const paths = [.../* @__PURE__ */ new Set([...source.tracked, ...selected])].sort();
  if (paths.length > comparisonSnapshotLimits.files) throw new Error("Too many files in comparison snapshot");
  const trackedFiles = [];
  const files = [];
  const normalized = /* @__PURE__ */ new Map();
  let total = 0;
  for (const path of paths) {
    const contents = await readSourceFile(source.repoRoot, path);
    if (!contents) {
      if (selected.has(path)) throw new Error("Selected path is not a supported untracked file: " + path);
      continue;
    }
    total += contents.data.length;
    if (total > comparisonSnapshotLimits.totalBytes) throw new Error("Comparison snapshot exceeds the total byte limit");
    const oid = createHash(source.format).update(`blob ${contents.data.length}\0`).update(contents.data).digest("hex");
    const file = { path, mode: contents.mode, oid, bytes: contents.data.length };
    files.push(file);
    if (!selected.has(path)) {
      trackedFiles.push(file);
      const previous = source.base.get(path);
      const lf = previous?.oid !== oid && contents.mode !== "120000" && previous ? lfFromCrlf(contents.data) : void 0;
      if (lf && createHash(source.format).update(`blob ${lf.length}\0`).update(lf).digest("hex") === previous?.oid) {
        normalized.set(path, { ...file, oid: previous.oid, bytes: lf.length });
      }
    }
    if (storeBlob) await storeBlob(file, contents.data);
  }
  const trackedByPath = new Map(trackedFiles.map((file) => [file.path, file]));
  const indexed = new Set(source.tracked);
  const checkout = normalized.size ? await readCheckoutPolicy(source.repoRoot, [...normalized.keys()]) : void 0;
  const changedPaths = [.../* @__PURE__ */ new Set([...source.base.keys(), ...source.tracked])].filter((path) => {
    const previous = source.base.get(path);
    const current = trackedByPath.get(path);
    return previous?.mode !== current?.mode || previous?.oid !== current?.oid && !(normalized.has(path) && checkout?.normalizes(path));
  }).sort();
  for (const record of gitRecords(source.index)) {
    const tab = record.indexOf("	");
    const path = record.slice(tab + 1);
    const [, mode, oid] = record.slice(0, tab).split(" ");
    const previous = source.base.get(path);
    if (previous?.oid !== oid || previous.mode !== mode) changedPaths.push(path);
  }
  for (const path of source.base.keys()) {
    if (!indexed.has(path)) changedPaths.push(path);
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([source.repoRoot, source.cwdRelative, source.head, source.branch, source.untracked])).update(source.index).update(hashInventory(trackedFiles)).update(checkout?.fingerprint ?? "").digest("hex");
  return {
    repoRoot: source.repoRoot,
    cwdRelative: source.cwdRelative,
    head: source.head,
    dirty: changedPaths.length > 0,
    changedPaths: [...new Set(changedPaths)].sort(),
    untracked: source.untracked,
    fingerprint,
    contentFingerprint: hashInventory(files),
    format: source.format,
    files,
    includedUntracked,
    checkoutFiles: [...normalized.values()].filter((file) => checkout?.writesCrlf(file.path))
  };
}
async function inspectSnapshotSource(cwd, options = {}) {
  const source = await scanSource(await sourceInventory(cwd), options.includeUntracked ?? []);
  const { repoRoot, cwdRelative, head, dirty, changedPaths, untracked, fingerprint, contentFingerprint } = source;
  return { repoRoot, cwdRelative, head, dirty, changedPaths, untracked, fingerprint, contentFingerprint };
}
async function scanComparisonWorktree(cwd, visit) {
  const source = await sourceInventory(cwd);
  const result = await scanSource(source, "all", async (file, content) => {
    visit(file, content);
  });
  return { repoRoot: result.repoRoot, head: result.head };
}
async function vault(store, format) {
  const path = join(store, format + ".git");
  if (!await existingStat(path)) {
    const temporary = await mkdtemp(join(store, "vault-"));
    try {
      await git(temporary, ["init", "--bare", "--template=", "--object-format=" + format]);
      await rename(temporary, path).catch(async (error) => {
        if (!await existingStat(path)) throw error;
      });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  if (await realpath(path) !== path) throw new Error("Comparison vault has an unexpected path");
  return path;
}
async function fetchCommit(cwd, from, commit) {
  await git(cwd, [
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--no-auto-gc",
    "--",
    from,
    commit
  ]);
}
async function storeSnapshot(store, snapshot) {
  const directory = join(store, "snapshots");
  await privateDirectory(directory);
  const temporary = join(directory, ".snapshot-" + randomUUID());
  const destination = join(directory, snapshot.id + ".json");
  try {
    const file = await open(temporary, "wx", 384);
    try {
      await file.writeFile(JSON.stringify(snapshot));
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, destination);
    return snapshot;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = await readComparisonSnapshot(snapshot.id);
    if (!existing || existing.fingerprint !== snapshot.fingerprint || existing.contentFingerprint !== snapshot.contentFingerprint || !sameCheckoutInventory(snapshot, existing) || existing.repositoryIdentity !== void 0 && existing.repositoryIdentity !== snapshot.repositoryIdentity || JSON.stringify(existing.includedUntracked) !== JSON.stringify(snapshot.includedUntracked)) {
      throw new Error("Snapshot ID already belongs to a different source capture");
    }
    return existing;
  } finally {
    await rm(temporary, { force: true });
  }
}
async function readComparisonSnapshot(id) {
  validateId(id);
  try {
    const raw = await readFile(join(configuredStore(), "snapshots", id + ".json"), "utf8");
    return parseComparisonSnapshot(id, raw);
  } catch (error) {
    if (!isAbsent(error)) throw error;
  }
}
function parseComparisonSnapshot(id, raw) {
  const snapshot = JSON.parse(raw);
  if (snapshot.id !== id || snapshot.objectFormat !== "sha1" && snapshot.objectFormat !== "sha256" || ![snapshot.tree, snapshot.baseCommit, snapshot.commit].every((oid) => isOid(oid, snapshot.objectFormat)) || typeof snapshot.repoRoot !== "string" || typeof snapshot.cwdRelative !== "string" || snapshot.repositoryIdentity !== void 0 && !isOid(snapshot.repositoryIdentity, "sha256") || snapshot.projectRoot !== void 0 && !canonicalPath(snapshot.projectRoot) || snapshot.checkoutTree !== void 0 && !isOid(snapshot.checkoutTree, snapshot.objectFormat) || (snapshot.checkoutTree !== void 0 ? !Array.isArray(snapshot.checkoutFiles) : snapshot.checkoutFiles !== void 0) || !Array.isArray(snapshot.files)) {
    throw new Error("Comparison snapshot manifest is invalid: " + id);
  }
  if (snapshot.checkoutFiles) {
    const rawFiles = new Map(snapshot.files.map((file) => [file.path, file]));
    const paths = /* @__PURE__ */ new Set();
    for (const file of snapshot.checkoutFiles) {
      const original = file && rawFiles.get(file.path);
      if (!original || paths.has(file.path) || original.mode === "120000" || file.mode !== original.mode || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes >= original.bytes || file.oid === original.oid || !isOid(file.oid, snapshot.objectFormat)) {
        throw new Error("Comparison snapshot checkout inventory is invalid: " + id);
      }
      paths.add(file.path);
    }
    if (!paths.size || snapshot.checkoutTree === snapshot.tree) {
      throw new Error("Comparison snapshot checkout inventory is invalid: " + id);
    }
  }
  return snapshot;
}
function isOid(oid, format) {
  return typeof oid === "string" && oid.length === (format === "sha1" ? 40 : 64) && /^[a-f0-9]+$/.test(oid);
}
async function capture(cwd, options, selected) {
  const id = options.id ?? randomUUID();
  validateId(id);
  const inventory = await sourceInventory(cwd);
  const store = await privateStore(inventory.repoRoot);
  const projectRoot = await comparisonProjectForWrapper(store, dirname(inventory.repoRoot), inventory.repoRoot);
  const archive = await vault(store, inventory.format);
  const temporary = await mkdtemp(join(store, "capture-"));
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  try {
    try {
      await git(archive, ["cat-file", "-e", inventory.head + "^{commit}"]);
    } catch {
      await fetchCommit(archive, inventory.repoRoot, inventory.head);
    }
    const stored = new Set([...inventory.base.values()].map((file) => file.oid));
    const source = await scanSource(inventory, selected, async (file, data) => {
      if (stored.has(file.oid)) return;
      const oid = await gitLine(archive, ["hash-object", "-w", "--stdin"], { input: data });
      if (oid !== file.oid) throw new Error("Snapshot blob hash mismatch at " + file.path);
      stored.add(oid);
    });
    if (options.expectedFingerprint !== void 0 && options.expectedFingerprint !== source.fingerprint) {
      throw new Error("The source changed since snapshot inspection");
    }
    const index = join(temporary, "index");
    await git(archive, ["read-tree", "--empty"], { index });
    await git(archive, ["update-index", "-z", "--index-info"], {
      index,
      input: source.files.map((file) => `${file.mode} ${file.oid}	${file.path}\0`).join("")
    });
    const tree = await gitLine(archive, ["write-tree"], { index });
    let checkoutTree;
    if (source.checkoutFiles.length) {
      await git(archive, ["update-index", "-z", "--index-info"], {
        index,
        input: source.checkoutFiles.map((file) => `${file.mode} ${file.oid}	${file.path}\0`).join("")
      });
      checkoutTree = await gitLine(archive, ["write-tree"], { index });
    }
    const initialTree = await gitLine(archive, ["rev-parse", inventory.head + "^{tree}"]);
    const commit = tree === initialTree ? inventory.head : await gitLine(archive, [
      "-c",
      "user.name=DSH Comparison",
      "-c",
      "user.email=comparison@localhost",
      "-c",
      "commit.gpgSign=false",
      "commit-tree",
      tree,
      "-p",
      inventory.head,
      "-m",
      platformName() + " comparison snapshot"
    ]);
    const confirmedInventory = await sourceInventory(cwd);
    const confirmed = await scanSource(confirmedInventory, selected);
    if (confirmedInventory.repositoryIdentity !== inventory.repositoryIdentity || confirmed.fingerprint !== source.fingerprint || confirmed.contentFingerprint !== source.contentFingerprint || hashInventory(confirmed.checkoutFiles) !== hashInventory(source.checkoutFiles)) {
      throw new Error("The source changed during snapshot capture");
    }
    await git(archive, ["update-ref", "refs/dsh-comparison/commits/" + commit, commit]);
    if (checkoutTree) await git(archive, ["update-ref", "refs/dsh-comparison/checkout-trees/" + checkoutTree, checkoutTree]);
    return await storeSnapshot(store, {
      id,
      repoRoot: source.repoRoot,
      repositoryIdentity: inventory.repositoryIdentity,
      ...projectRoot ? { projectRoot } : {},
      cwdRelative: source.cwdRelative,
      baseCommit: inventory.head,
      tree,
      commit,
      createdAt,
      files: source.files,
      includedUntracked: source.includedUntracked,
      fingerprint: source.fingerprint,
      contentFingerprint: source.contentFingerprint,
      objectFormat: inventory.format,
      ...checkoutTree ? { checkoutTree, checkoutFiles: source.checkoutFiles } : {}
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
function captureComparisonSnapshot(cwd, options = {}) {
  return capture(cwd, options, options.includeUntracked ?? []);
}
function isCommittedSnapshotId(id) {
  return typeof id === "string" && /^committed-[a-f0-9]{64}$/.test(id);
}
async function assertCommittedWorkbenchDirectory(repoRoot, cwdRelative, head) {
  if (cwdRelative === "." || !cwdRelative) return;
  const { output } = await git(repoRoot, ["--literal-pathspecs", "ls-tree", "-d", "-z", head, "--", cwdRelative]);
  if (!output.length) {
    throw new ComparisonError("workspace-subdirectory", `\u6240\u9009\u63D0\u4EA4\u4E2D\u6CA1\u6709\u5F53\u524D\u76EE\u5F55\u300C${cwdRelative}\u300D\u3002\u8BF7\u4ECE\u4ED3\u5E93\u6839\u76EE\u5F55\u6253\u5F00\u5DE5\u4F5C\u53F0\uFF0C\u6216\u5148\u63D0\u4EA4\u6B64\u76EE\u5F55\u4E2D\u7684\u6587\u4EF6\u3002`);
  }
}
var InvalidCommittedInventory = class extends Error {
  constructor(message, guidance, kind) {
    super(message);
    this.guidance = guidance;
    this.kind = kind;
  }
};
async function committedWorkbenchFiles(repoRoot, cwdRelative, head) {
  const records = gitRecords((await git(repoRoot, ["ls-tree", "-r", "-z", "-l", head])).output);
  if (records.length > comparisonSnapshotLimits.files) {
    throw new InvalidCommittedInventory(
      "Too many files in comparison snapshot",
      `\u6240\u9009\u63D0\u4EA4\u8D85\u8FC7 ${comparisonSnapshotLimits.files} \u4E2A\u6587\u4EF6\u3002\u8BF7\u9009\u62E9\u6587\u4EF6\u8F83\u5C11\u7684\u9879\u76EE\u6216\u63D0\u4EA4\u3002`,
      "workspace-git-limit"
    );
  }
  let total = 0;
  const files = records.map((record) => {
    if (record.startsWith("160000 commit ")) {
      throw new InvalidCommittedInventory(
        "Unsupported Git tree entry in the source commit",
        "\u6240\u9009\u63D0\u4EA4\u5305\u542B Git \u5B50\u6A21\u5757\uFF0C\u6682\u65F6\u65E0\u6CD5\u521B\u5EFA\u5DE5\u4F5C\u53F0\u3002\u8BF7\u9009\u62E9\u4E0D\u542B\u5B50\u6A21\u5757\u7684\u9879\u76EE\u6216\u63D0\u4EA4\u3002",
        "workspace-git-submodule"
      );
    }
    const match = /^(\d+) blob ([a-f0-9]+) +([0-9]+)\t([\s\S]+)$/.exec(record);
    if (!match) throw new Error("Unsupported Git tree entry in the source commit");
    const [, mode, oid, size, path] = match;
    validatePath(path);
    const bytes = Number(size);
    if (!Number.isSafeInteger(bytes) || bytes > comparisonSnapshotLimits.fileBytes) {
      throw new InvalidCommittedInventory(
        "File exceeds the comparison snapshot size limit: " + path,
        `\u6587\u4EF6\u300C${path}\u300D\u8D85\u8FC7 ${comparisonSnapshotLimits.fileBytes / 1024 ** 2} MiB\u3002\u8BF7\u9009\u62E9\u4E0D\u542B\u8BE5\u5927\u6587\u4EF6\u7684\u63D0\u4EA4\u3002`,
        "workspace-git-limit"
      );
    }
    total += bytes;
    if (total > comparisonSnapshotLimits.totalBytes) {
      throw new InvalidCommittedInventory(
        "Comparison snapshot exceeds the total byte limit",
        `\u6240\u9009\u63D0\u4EA4\u7684\u6587\u4EF6\u603B\u5927\u5C0F\u8D85\u8FC7 ${comparisonSnapshotLimits.totalBytes / 1024 ** 2} MiB\u3002\u8BF7\u9009\u62E9\u4F53\u79EF\u8F83\u5C0F\u7684\u9879\u76EE\u6216\u63D0\u4EA4\u3002`,
        "workspace-git-limit"
      );
    }
    return { path, mode: fileMode(mode, path), oid, bytes };
  });
  if (cwdRelative !== "." && !files.some((file) => file.path.startsWith(cwdRelative + "/"))) {
    throw new Error("\u5F53\u524D\u5DE5\u4F5C\u5B50\u76EE\u5F55\u672A\u5305\u542B\u5728\u5171\u540C\u63D0\u4EA4\u4E2D\u3002");
  }
  return files;
}
async function assertCommittedWorkbenchCompatibility(repoRoot, cwdRelative, head) {
  try {
    const [format, shallow] = await Promise.all([
      gitLine(repoRoot, ["rev-parse", "--show-object-format"]),
      gitLine(repoRoot, ["rev-parse", "--is-shallow-repository"])
    ]);
    if (format !== "sha1" && format !== "sha256") throw new Error("Unsupported Git object format");
    if (shallow === "true") {
      throw new ComparisonError("workspace-git-shallow", "\u8FD9\u4E2A\u9879\u76EE\u662F\u6D45\u514B\u9686\u3002\u8BF7\u5148\u8865\u9F50 Git \u5386\u53F2\uFF08git fetch --unshallow\uFF09\uFF0C\u518D\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
    }
    await assertCommittedWorkbenchDirectory(repoRoot, cwdRelative, head);
    await committedWorkbenchFiles(repoRoot, cwdRelative, head);
  } catch (error) {
    if (error instanceof ComparisonError) throw error;
    if (error instanceof InvalidCommittedInventory) throw new ComparisonError(error.kind, error.guidance);
    if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new ComparisonError("workspace-git-limit", "\u6240\u9009\u63D0\u4EA4\u7684 Git \u6587\u4EF6\u6E05\u5355\u8FC7\u5927\u3002\u8BF7\u9009\u62E9\u6587\u4EF6\u8F83\u5C11\u7684\u9879\u76EE\u6216\u63D0\u4EA4\u3002");
    }
    throw new ComparisonError("workspace-git-tree", "\u65E0\u6CD5\u8BFB\u53D6\u6216\u4F7F\u7528\u6240\u9009\u63D0\u4EA4\u7684\u6587\u4EF6\u3002\u8BF7\u5728 Git \u4E2D\u6838\u5BF9\u8BE5\u63D0\u4EA4\uFF0C\u6216\u9009\u62E9\u5176\u4ED6\u9879\u76EE\u3002");
  }
}
async function captureCommittedComparisonSnapshot(cwd, { id, ref = "HEAD" } = {}) {
  if (id !== void 0) validateId(id);
  const { repoRoot, cwdRelative } = await sourceDirectory(cwd);
  const revision = ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"];
  const [head, format, shallow, repositoryIdentity] = await Promise.all([
    gitLine(repoRoot, revision),
    gitLine(repoRoot, ["rev-parse", "--show-object-format"]),
    gitLine(repoRoot, ["rev-parse", "--is-shallow-repository"]),
    readComparisonRepositoryIdentity(repoRoot)
  ]);
  if (format !== "sha1" && format !== "sha256") throw new Error("Unsupported Git object format: " + format);
  if (shallow === "true") throw new Error("Shallow repositories are unsupported in comparison snapshots");
  await assertCommittedWorkbenchDirectory(repoRoot, cwdRelative, head);
  const digest = createHash("sha256").update(JSON.stringify([repoRoot, repositoryIdentity, cwdRelative, head, format])).digest("hex");
  const snapshotId = id ?? `committed-${digest}`;
  const store = await privateStore(repoRoot);
  const pin = async () => {
    const archive = await vault(store, format);
    try {
      await git(archive, ["cat-file", "-e", head + "^{commit}"]);
    } catch {
      await fetchCommit(archive, repoRoot, head);
    }
    if (await gitLine(repoRoot, revision) !== head || await readComparisonRepositoryIdentity(repoRoot) !== repositoryIdentity) {
      throw new Error("\u56FA\u5B9A\u5171\u540C\u8D77\u70B9\u671F\u95F4\uFF0C\u4E3B\u7EBF\u63D0\u4EA4\u6216\u4ED3\u5E93\u53D1\u751F\u53D8\u5316\u3002");
    }
    await git(archive, ["update-ref", "refs/dsh-comparison/commits/" + head, head]);
  };
  if (id === void 0) {
    const existing = await readComparisonSnapshot(snapshotId);
    if (existing) {
      if (existing.repoRoot !== repoRoot || existing.repositoryIdentity !== repositoryIdentity || existing.cwdRelative !== cwdRelative || existing.baseCommit !== head || existing.commit !== head || existing.objectFormat !== format) {
        throw new Error("\u4FDD\u5B58\u7684\u5171\u540C\u8D77\u70B9\u4E0E\u5F53\u524D\u9879\u76EE\u4E0D\u4E00\u81F4\u3002");
      }
      await pin();
      return existing;
    }
  }
  const [tree, files] = await Promise.all([
    gitLine(repoRoot, ["rev-parse", head + "^{tree}"]),
    committedWorkbenchFiles(repoRoot, cwdRelative, head)
  ]);
  files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const projectRoot = await comparisonProjectForWrapper(store, dirname(repoRoot), repoRoot);
  await pin();
  const contentFingerprint = hashInventory(files);
  const fingerprint = createHash("sha256").update(JSON.stringify([repoRoot, repositoryIdentity, cwdRelative, head, contentFingerprint])).digest("hex");
  return storeSnapshot(store, {
    id: snapshotId,
    repoRoot,
    repositoryIdentity,
    ...projectRoot ? { projectRoot } : {},
    cwdRelative,
    baseCommit: head,
    tree,
    commit: head,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    files,
    includedUntracked: [],
    fingerprint,
    contentFingerprint,
    objectFormat: format
  });
}
function captureResultSnapshot(cwd, options = {}) {
  return capture(cwd, options, options.includeUntracked ?? "all");
}
async function readStoredComparisonSnapshot(requested) {
  const snapshot = await readComparisonSnapshot(requested.id);
  if (!snapshot || snapshot.repoRoot !== requested.repoRoot || snapshot.commit !== requested.commit || snapshot.tree !== requested.tree || snapshot.baseCommit !== requested.baseCommit || snapshot.cwdRelative !== requested.cwdRelative || !sameCheckoutInventory(snapshot, requested)) {
    throw new Error("Comparison snapshot does not match its stored manifest");
  }
  return snapshot;
}
function worktreeDirectory(root, subdir) {
  if (subdir === ".") return root;
  validatePath(subdir);
  return join(root, subdir);
}
async function hydrateFiles(path, snapshot) {
  const tree = treeEntries((await git(path, ["ls-tree", "-r", "-z", snapshot.commit])).output);
  if (tree.size !== snapshot.files.length || snapshot.contentFingerprint !== hashInventory(snapshot.files)) {
    throw new Error("Comparison snapshot inventory does not match the stored tree");
  }
  let total = 0;
  const batch = [];
  let batchBytes = 0;
  async function hydrateBatch() {
    if (batch.length === 0) return;
    const { output } = await git(path, ["cat-file", "--batch"], {
      input: batch.map((file) => file.oid + "\n").join(""),
      maxBytes: batchBytes + batch.length * 100
    });
    let offset = 0;
    for (const file of batch) {
      const newline = output.indexOf(10, offset);
      if (newline === -1 || output.toString("ascii", offset, newline) !== `${file.oid} blob ${file.bytes}`) {
        throw new Error("Invalid snapshot blob at " + file.path);
      }
      offset = newline + 1;
      const data = output.subarray(offset, offset + file.bytes);
      offset += file.bytes + 1;
      if (data.length !== file.bytes || output[offset - 1] !== 10) throw new Error("Incomplete snapshot blob at " + file.path);
      const oid = createHash(snapshot.objectFormat).update(`blob ${file.bytes}\0`).update(data).digest("hex");
      if (oid !== file.oid) throw new Error("Snapshot blob contents do not match at " + file.path);
      const destination = join(path, file.path);
      await mkdir(dirname(destination), { recursive: true, mode: 493 });
      if (file.mode === "120000") {
        await symlink(await safeSymlink(path, destination, data), destination);
      } else {
        const mode = file.mode === "100755" ? 493 : 420;
        await writeFile(destination, data, { mode, flag: "wx" });
        await chmod(destination, mode);
      }
    }
    if (offset !== output.length) throw new Error("Comparison snapshot blob output is incomplete");
    batch.length = 0;
    batchBytes = 0;
  }
  for (const file of snapshot.files) {
    validatePath(file.path);
    const entry = tree.get(file.path);
    if (entry?.oid !== file.oid || entry.mode !== file.mode || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > comparisonSnapshotLimits.fileBytes) {
      throw new Error("Invalid comparison snapshot file: " + file.path);
    }
    total += file.bytes;
    if (total > comparisonSnapshotLimits.totalBytes) throw new Error("Comparison snapshot exceeds the total byte limit");
    if (batchBytes + file.bytes > 16 * 1024 * 1024 || batch.length >= 1e3) await hydrateBatch();
    batch.push(file);
    batchBytes += file.bytes;
  }
  await hydrateBatch();
  for (const file of snapshot.files) {
    if (file.mode !== "120000") continue;
    const destination = join(path, file.path);
    await safeSymlink(path, destination, await readlink(destination, { encoding: "buffer" }));
  }
}
function comparisonRouteMarker(snapshot, routeId) {
  const branch = "codex/comparison-" + createHash("sha256").update(snapshot.id + "\0" + routeId).digest("hex").slice(0, 20);
  return { branch, marker: JSON.stringify({ snapshotId: snapshot.id, commit: snapshot.commit, routeId, branch }) };
}
var layoutLimit = 16 * 1024;
var directoryIdentity = (stat) => [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode].join(":");
function ownedDirectory(path, stat, canonical, expected) {
  if (!stat.isDirectory() || canonical !== path || (stat.mode & 0o022n) !== 0n || process.getuid && stat.uid !== BigInt(process.getuid()) || expected !== void 0 && directoryIdentity(stat) !== expected) {
    throw new Error("Comparison directory has an unexpected path or ownership: " + path);
  }
}
async function directoryStat(path, expected) {
  const stat = await lstat(path, { bigint: true });
  ownedDirectory(path, stat, stat.isDirectory() ? await realpath(path) : "", expected);
  return stat;
}
function checkedDirectory(path, expected) {
  const stat = lstatSync(path, { bigint: true });
  ownedDirectory(path, stat, stat.isDirectory() ? realpathSync(path) : "", expected);
}
function canonicalPath(path) {
  return typeof path === "string" && isAbsolute(path) && !/[\\\x00-\x1f\x7f]/.test(path) && resolve(path) === path;
}
function routeSuffix(snapshot, routeId) {
  return createHash("sha256").update(snapshot.id + "\0" + routeId).digest("hex").slice(0, 20);
}
function safeDirectoryName(value) {
  const slug = value.normalize("NFKC").replace(/[^\p{L}\p{N}\p{M}._-]+/gu, "-").replace(/^[._-]+|[._-]+$/g, "");
  let name = "";
  for (const character of slug) {
    if (Buffer.byteLength(name + character) > 120) break;
    name += character;
  }
  return name.replace(/[._-]+$/g, "");
}
function checkoutName(projectRoot) {
  const name = safeDirectoryName(basename(projectRoot));
  return !name || name.toLowerCase() === "route.json" ? "project" : name;
}
function validComparisonWorktreeTemplate(template) {
  if (typeof template !== "string" || !template.trim() || template.length > 120) return false;
  const normalized = template.normalize("NFKC");
  return !/[/\\\x00-\x1f\x7f]|\.\./.test(normalized) && !/[{}]/.test(normalized.replace(/\{(?:project|window|date)\}/g, ""));
}
function comparisonWorktreeName(template, project, windowTitle, createdAt) {
  if (!validComparisonWorktreeTemplate(template)) throw new Error("Invalid comparison worktree name template");
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) throw new Error("Invalid comparison worktree date");
  const tokens = { project, window: windowTitle, date: date.toISOString().slice(0, 10) };
  const expanded = template.normalize("NFKC").replace(/\{(project|window|date)\}/g, (_, token) => tokens[token]);
  return safeDirectoryName(expanded) || "comparison";
}
function validComparisonBranchPrefix(prefix) {
  return typeof prefix === "string" && Buffer.byteLength(prefix) <= 200 && !/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(prefix) && !prefix.startsWith("-") && !/\.\.|@\{/.test(prefix) && prefix.replace(/\/$/, "").split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(".lock"));
}
function validateRoutePlacement(store, sourceRoots, parent, wrapperPath, location) {
  const quarantineRoot = join(parent, ".dsh-quarantine");
  if (sourceRoots.some((root) => contains(root, parent) || contains(wrapperPath, root)) || location !== "managed" && (contains(store, parent) || contains(wrapperPath, store) || contains(quarantineRoot, store) || sourceRoots.some((root) => contains(quarantineRoot, root)))) {
    throw new Error("Comparison directory overlaps a source worktree or storage");
  }
}
function comparisonRouteLayoutPath(store, snapshotId, routeId) {
  return join(store, "routes", snapshotId, routeId + ".json");
}
function parseComparisonRouteLayout(store, snapshot, routeId, raw) {
  const layout = JSON.parse(raw);
  const suffix = routeSuffix(snapshot, routeId);
  const branchPrefix = typeof layout?.branch === "string" ? layout.branch.slice(0, -suffix.length) : "";
  const name = typeof layout?.wrapperPath === "string" ? basename(layout.wrapperPath) : "";
  if (!layout || layout.version !== 1 || layout.snapshotId !== snapshot.id || layout.routeId !== routeId || layout.commit !== snapshot.commit || !canonicalPath(layout.projectRoot) || !canonicalPath(layout.wrapperPath) || layout.worktreeName !== checkoutName(layout.projectRoot) || !/^[\p{L}\p{N}\p{M}._-]+$/u.test(name) || !name.endsWith("-" + suffix) || Buffer.byteLength(name) > 141 || typeof layout.branch !== "string" || !layout.branch.endsWith(suffix) || !/[/-]$/.test(branchPrefix) || !validComparisonBranchPrefix(branchPrefix.replace(/-$/, "")) || !/^\.route-[a-zA-Z0-9]{6}$/.test(layout.stagingName) || !/^\d+(?::\d+){4}$/.test(layout.parentIdentity) || !/^\d+(?::\d+){4}$/.test(layout.wrapperIdentity)) {
    throw new Error("Comparison route layout is invalid");
  }
  const parent = dirname(layout.wrapperPath);
  if (layout.location === "managed" && parent !== join(store, "routes", snapshot.id) || layout.location === "adjacent" && parent !== join(dirname(layout.projectRoot), ".dsh-worktrees") || !["managed", "adjacent", "custom"].includes(layout.location)) {
    throw new Error("Comparison route layout location is invalid");
  }
  validateRoutePlacement(store, [snapshot.repoRoot, layout.projectRoot], parent, layout.wrapperPath, layout.location);
  return layout;
}
function comparisonRouteLocation(store, snapshot, routeId, layout) {
  const originalPath = layout?.wrapperPath ?? join(store, "routes", snapshot.id, routeId);
  const worktreeName = layout?.worktreeName ?? "worktree";
  const quarantineRoot = !layout || layout.location === "managed" ? join(store, "quarantine") : join(dirname(originalPath), ".dsh-quarantine");
  const { branch, marker } = layout ? {
    branch: layout.branch,
    marker: JSON.stringify({
      snapshotId: snapshot.id,
      commit: snapshot.commit,
      routeId,
      branch: layout.branch,
      worktreeName,
      wrapperIdentity: layout.wrapperIdentity
    })
  } : comparisonRouteMarker(snapshot, routeId);
  return { originalPath, worktreeName, quarantineRoot, branch, marker };
}
function comparisonRouteOwnsDirectory(layout, stat, parent = false) {
  return directoryIdentity(stat) === (parent ? layout.parentIdentity : layout.wrapperIdentity);
}
async function readRouteMetadata(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isAbsent(error)) return void 0;
    throw error;
  }
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(layoutLimit) || (stat.mode & 0o077n) !== 0n || process.getuid && stat.uid !== BigInt(process.getuid())) {
      throw new Error("Comparison route metadata has unexpected ownership: " + path);
    }
    const bytes = Buffer.alloc(layoutLimit + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const after = await file.stat({ bigint: true });
    const current = await lstat(path, { bigint: true });
    if (BigInt(bytesRead) !== stat.size || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs || directoryIdentity(current) !== directoryIdentity(stat) || current.nlink !== stat.nlink || current.ctimeNs !== stat.ctimeNs || await realpath(path) !== path) {
      throw new Error("Comparison route metadata changed during preparation: " + path);
    }
    return decoder.decode(bytes.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}
async function prepareCheckout(temporary, worktreeName, branch, marker, snapshot, archive) {
  const checkout = join(temporary, worktreeName);
  await mkdir(checkout, { mode: 448 });
  await git(checkout, ["init", "--template=", "--object-format=" + snapshot.objectFormat]);
  await fetchCommit(checkout, archive, snapshot.commit);
  await git(checkout, ["update-ref", "refs/heads/" + branch, snapshot.commit]);
  await git(checkout, ["symbolic-ref", "HEAD", "refs/heads/" + branch]);
  await git(checkout, ["read-tree", snapshot.commit]);
  await hydrateFiles(checkout, snapshot);
  const cwd = worktreeDirectory(checkout, snapshot.cwdRelative);
  await mkdir(cwd, { recursive: true, mode: 493 });
  if (await realpath(cwd) !== cwd) throw new Error("Candidate working directory resolves outside its snapshot path");
  await writeFile(join(temporary, "route.json"), marker, { mode: 384, flag: "wx" });
}
function publishCheckout(temporary, destination, wrapperIdentity, parentIdentity) {
  checkedDirectory(dirname(destination), parentIdentity);
  checkedDirectory(temporary, wrapperIdentity);
  mkdirSync(destination, { mode: 448 });
  const reserved = directoryIdentity(lstatSync(destination, { bigint: true }));
  try {
    checkedDirectory(destination, reserved);
    renameSync(temporary, destination);
  } catch (error) {
    try {
      checkedDirectory(destination, reserved);
      rmdirSync(destination);
    } catch {
    }
    throw error;
  }
}
function removeStaging(path, expected) {
  if (!lstatSync(path, { throwIfNoEntry: false })) return;
  checkedDirectory(path, expected);
  rmSync(path, { recursive: true });
}
async function plannedRoute(store, snapshot, routeId, options) {
  const { location, directory, nameTemplate, branchPrefix } = options.preferences;
  const projectRoot = snapshot.projectRoot ?? options.projectRoot ?? await comparisonProjectForWrapper(store, dirname(snapshot.repoRoot), snapshot.repoRoot) ?? snapshot.repoRoot;
  if (!canonicalPath(projectRoot) || !canonicalPath(snapshot.repoRoot) || typeof options.windowTitle !== "string") {
    throw new Error("Invalid comparison project or window");
  }
  const suffix = routeSuffix(snapshot, routeId);
  const name = comparisonWorktreeName(nameTemplate, basename(projectRoot), options.windowTitle, options.createdAt ?? snapshot.createdAt) + "-" + suffix;
  const worktreeName = checkoutName(projectRoot);
  if (!validComparisonBranchPrefix(branchPrefix)) throw new Error("Invalid comparison branch prefix");
  const branch = branchPrefix + (branchPrefix.endsWith("/") ? "" : "-") + suffix;
  await git(store, ["check-ref-format", "refs/heads/" + branch]);
  let parent;
  switch (location) {
    case "managed":
      parent = join(store, "routes", snapshot.id);
      break;
    case "adjacent":
      parent = join(dirname(projectRoot), ".dsh-worktrees");
      break;
    case "custom": {
      if (typeof directory !== "string" || !isAbsolute(directory) || /[\\\x00-\x1f\x7f]/.test(directory) || directory.split(sep).some((part) => part === ".." || part === ".")) {
        throw new Error("The custom comparison directory must be an absolute path without traversal");
      }
      parent = resolve(directory);
      break;
    }
    default:
      throw new Error("Invalid comparison worktree location");
  }
  const wrapperPath = join(parent, name);
  validateRoutePlacement(store, [snapshot.repoRoot, projectRoot], parent, wrapperPath, location);
  if (await prospectiveRealpath(parent) !== parent) throw new Error("Comparison directory traverses a symbolic link");
  if (location !== "managed") {
    for (let ancestor = parent; dirname(ancestor) !== ancestor; ancestor = dirname(ancestor)) {
      if (/^\.git$/i.test(basename(ancestor)) || await existingStat(join(ancestor, ".git"))) {
        throw new Error("Comparison directory is inside a Git worktree");
      }
      if (await comparisonProjectForWrapper(store, ancestor)) {
        throw new Error("Comparison directory is inside another comparison route");
      }
    }
  }
  return { location, projectRoot, parent, wrapperPath, worktreeName, branch };
}
async function comparisonProjectForWrapper(store, wrapper, checkout) {
  try {
    const raw = await readRouteMetadata(join(wrapper, "route.json"));
    if (!raw) return void 0;
    const { snapshotId, routeId } = JSON.parse(raw);
    validateId(snapshotId);
    validateId(routeId);
    const snapshot = await readComparisonSnapshot(snapshotId);
    if (!snapshot) return void 0;
    const layoutRaw = await readRouteMetadata(comparisonRouteLayoutPath(store, snapshotId, routeId));
    const layout = layoutRaw === void 0 ? void 0 : parseComparisonRouteLayout(store, snapshot, routeId, layoutRaw);
    const location = comparisonRouteLocation(store, snapshot, routeId, layout);
    if (location.originalPath !== wrapper || location.marker !== raw || checkout && join(wrapper, location.worktreeName) !== checkout) return void 0;
    await directoryStat(wrapper, layout?.wrapperIdentity);
    return layout?.projectRoot ?? snapshot.projectRoot ?? snapshot.repoRoot;
  } catch {
    return void 0;
  }
}
async function readRouteLayout(store, snapshot, routeId) {
  const raw = await readRouteMetadata(comparisonRouteLayoutPath(store, snapshot.id, routeId));
  return raw === void 0 ? void 0 : parseComparisonRouteLayout(store, snapshot, routeId, raw);
}
async function makeNamedRoute(store, snapshot, routeId, plan, archive, storageParentIdentity) {
  await privateDirectory(plan.parent);
  const parentIdentity = directoryIdentity(await directoryStat(plan.parent));
  const concurrent = await readRouteLayout(store, snapshot, routeId);
  if (concurrent) return concurrent;
  if (await existingStat(plan.wrapperPath)) {
    const layout2 = await readRouteLayout(store, snapshot, routeId);
    if (layout2) return layout2;
    throw new Error("The comparison worktree path already exists: " + plan.wrapperPath);
  }
  checkedDirectory(plan.parent, parentIdentity);
  const staging = mkdtempSync(join(plan.parent, ".route-"));
  const wrapperIdentity = directoryIdentity(lstatSync(staging, { bigint: true }));
  const layout = {
    version: 1,
    snapshotId: snapshot.id,
    routeId,
    commit: snapshot.commit,
    location: plan.location,
    projectRoot: plan.projectRoot,
    wrapperPath: plan.wrapperPath,
    worktreeName: plan.worktreeName,
    branch: plan.branch,
    parentIdentity,
    wrapperIdentity,
    stagingName: basename(staging)
  };
  const destination = comparisonRouteLayoutPath(store, snapshot.id, routeId);
  const storageParent = dirname(destination);
  const temporary = join(storageParent, ".layout-" + randomUUID());
  let recorded = false;
  let temporaryCreated = false;
  try {
    await prepareCheckout(staging, plan.worktreeName, plan.branch, comparisonRouteLocation(store, snapshot, routeId, layout).marker, snapshot, archive);
    if (await existingStat(plan.wrapperPath)) {
      const layout2 = await readRouteLayout(store, snapshot, routeId);
      if (layout2) return layout2;
      throw new Error("The comparison worktree path already exists: " + plan.wrapperPath);
    }
    checkedDirectory(plan.parent, parentIdentity);
    checkedDirectory(staging, wrapperIdentity);
    checkedDirectory(storageParent, storageParentIdentity);
    const file = await open(temporary, "wx", 384);
    temporaryCreated = true;
    try {
      await file.writeFile(JSON.stringify(layout));
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      checkedDirectory(storageParent, storageParentIdentity);
      linkSync(temporary, destination);
      recorded = true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  } finally {
    if (temporaryCreated) {
      checkedDirectory(storageParent, storageParentIdentity);
      unlinkSync(temporary);
    }
    if (!recorded) removeStaging(staging, wrapperIdentity);
  }
  if (recorded) return layout;
  const published = await readRouteLayout(store, snapshot, routeId);
  if (!published) throw new Error("Comparison route layout moved during preparation");
  return published;
}
async function materializeComparisonSnapshot(requested, routeId, options) {
  validateId(routeId);
  const snapshot = await readStoredComparisonSnapshot(requested);
  const store = await privateStore(snapshot.repoRoot);
  const archive = await vault(store, snapshot.objectFormat);
  const directory = join(store, "routes", snapshot.id);
  await privateDirectory(directory);
  const parentIdentity = directoryIdentity(await directoryStat(directory));
  const legacy = join(directory, routeId);
  let layout = await readRouteLayout(store, snapshot, routeId);
  if (options && (layout || !await existingStat(legacy))) {
    const plan = await plannedRoute(store, snapshot, routeId, options);
    layout ??= await makeNamedRoute(store, snapshot, routeId, plan, archive, parentIdentity);
    if (layout.wrapperPath !== plan.wrapperPath || layout.branch !== plan.branch || layout.location !== plan.location || layout.projectRoot !== plan.projectRoot) throw new Error("Comparison worktree preferences differ from the stored route");
  }
  const { originalPath: route, worktreeName, branch, marker } = comparisonRouteLocation(store, snapshot, routeId, layout);
  if (layout) {
    await directoryStat(dirname(route), layout.parentIdentity);
    if (!await existingStat(route)) {
      const staging = join(dirname(route), layout.stagingName);
      try {
        if (!await existingStat(staging)) throw new Error("Comparison worktree is missing or in quarantine: " + route);
        await directoryStat(staging, layout.wrapperIdentity);
        if (await readRouteMetadata(join(staging, "route.json")) !== marker) throw new Error("Comparison route ownership marker does not match");
        publishCheckout(staging, route, layout.wrapperIdentity, layout.parentIdentity);
      } catch (error) {
        if (!await existingStat(route)) throw error;
      }
    }
    await directoryStat(route, layout.wrapperIdentity);
  } else if (!await existingStat(route)) {
    checkedDirectory(directory, parentIdentity);
    const temporary = mkdtempSync(join(directory, ".route-"));
    const wrapperIdentity = directoryIdentity(lstatSync(temporary, { bigint: true }));
    try {
      await prepareCheckout(temporary, worktreeName, branch, marker, snapshot, archive);
      try {
        publishCheckout(temporary, route, wrapperIdentity, parentIdentity);
      } catch (error) {
        if (!await existingStat(route)) throw error;
      }
    } finally {
      removeStaging(temporary, wrapperIdentity);
    }
  }
  const path = join(route, worktreeName);
  const cwd = worktreeDirectory(path, snapshot.cwdRelative);
  await directoryStat(route, layout?.wrapperIdentity);
  await directoryStat(path);
  await directoryStat(join(path, ".git"));
  if (await realpath(cwd) !== cwd || await readRouteMetadata(join(route, "route.json")) !== marker || await gitLine(path, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--path-format=absolute", "--git-common-dir"]) !== [path, join(path, ".git"), join(path, ".git")].join("\n")) {
    throw new Error("The existing comparison route does not match its stored worktree");
  }
  return { path, cwd, branch, repoRoot: path };
}
function useCheckoutTree(base, result) {
  return Boolean(result.checkoutTree && base.commit === base.baseCommit && base.repositoryIdentity && result.repositoryIdentity === base.repositoryIdentity);
}
function comparisonResultFiles(base, result) {
  if (!useCheckoutTree(base, result)) return result.files;
  const normalized = new Map(result.checkoutFiles.map((file) => [file.path, file]));
  return result.files.map((file) => normalized.get(file.path) ?? file);
}
async function comparisonResultTree(archive, base, result) {
  if (!useCheckoutTree(base, result)) return result.tree;
  const tree = result.checkoutTree;
  const inventory = comparisonResultFiles(base, result);
  const entries = treeEntries((await git(archive, ["ls-tree", "-r", "-z", tree])).output);
  if (entries.size !== inventory.length || inventory.some((file) => {
    const entry = entries.get(file.path);
    return entry?.oid !== file.oid || entry.mode !== file.mode;
  })) throw new Error("Comparison snapshot checkout tree does not match its inventory: " + result.id);
  return tree;
}
async function compareSnapshots(baseRequest, resultRequest) {
  const [base, result] = await Promise.all([readStoredComparisonSnapshot(baseRequest), readStoredComparisonSnapshot(resultRequest)]);
  if (base.objectFormat !== result.objectFormat) throw new Error("Comparison snapshots use different Git object formats");
  const store = await realpath(configuredStore());
  const archive = await vault(store, base.objectFormat);
  const resultTree = await comparisonResultTree(archive, base, result);
  const args = ["diff", "--no-ext-diff", "--no-textconv", "--find-renames"];
  const [inventory, patch] = await Promise.all([
    git(archive, [...args, "--name-status", "-z", base.tree, resultTree, "--"]),
    git(archive, [...args, "--binary", "--full-index", base.tree, resultTree, "--"], {
      maxBytes: comparisonSnapshotLimits.patchBytes,
      truncate: true
    })
  ]);
  const fields = gitRecords(inventory.output);
  const files = [];
  for (let i = 0; i < fields.length; ) {
    const status = fields[i++];
    const renamed = status[0] === "R" || status[0] === "C";
    const firstPath = fields[i++];
    const path = renamed ? fields[i++] : firstPath;
    if (!path || !firstPath) throw new Error("Git diff inventory is incomplete");
    files.push(renamed ? { status, path, oldPath: firstPath } : { status, path });
  }
  return { files, patch: patch.output.toString("utf8"), truncated: patch.truncated };
}
async function readComparisonSnapshotPatch(baseRequest, resultRequest) {
  const [base, result] = await Promise.all([readStoredComparisonSnapshot(baseRequest), readStoredComparisonSnapshot(resultRequest)]);
  if (base.objectFormat !== result.objectFormat) throw new Error("Comparison snapshots use different Git object formats");
  for (const snapshot of [base, result]) {
    if (hashInventory(snapshot.files) !== snapshot.contentFingerprint) {
      throw new Error("Comparison snapshot inventory is invalid: " + snapshot.id);
    }
  }
  const archive = await vault(await realpath(configuredStore()), base.objectFormat);
  const resultTree = await comparisonResultTree(archive, base, result);
  return (await git(archive, [
    "diff",
    "--binary",
    "--full-index",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--unified=" + comparisonSnapshotLimits.fileBytes,
    base.tree,
    resultTree,
    "--"
  ], { maxBytes: 32 * 1024 * 1024 })).output;
}

export {
  liveCheckoutOptions,
  readCheckoutPolicy,
  withoutCheckoutFilters,
  lfFromCrlf,
  comparisonSnapshotLimits,
  gitLine,
  gitRecords,
  validateId,
  configuredStore,
  readComparisonRepositoryIdentity,
  inspectSnapshotSource,
  scanComparisonWorktree,
  readComparisonSnapshot,
  parseComparisonSnapshot,
  captureComparisonSnapshot,
  isCommittedSnapshotId,
  assertCommittedWorkbenchDirectory,
  assertCommittedWorkbenchCompatibility,
  captureCommittedComparisonSnapshot,
  captureResultSnapshot,
  readStoredComparisonSnapshot,
  worktreeDirectory,
  comparisonRouteMarker,
  validComparisonWorktreeTemplate,
  comparisonWorktreeName,
  validComparisonBranchPrefix,
  comparisonRouteLayoutPath,
  parseComparisonRouteLayout,
  comparisonRouteLocation,
  comparisonRouteOwnsDirectory,
  materializeComparisonSnapshot,
  comparisonResultFiles,
  compareSnapshots,
  readComparisonSnapshotPatch
};

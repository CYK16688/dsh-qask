import {
  assertCommittedWorkbenchDirectory,
  gitLine,
  liveCheckoutOptions,
  readComparisonRepositoryIdentity,
  withoutCheckoutFilters
} from "./chunk-TSOCDJCC.js";
import {
  runGitText,
  runGitWithCode
} from "./chunk-QNHZTMLL.js";

// ../workbench-core/src/worktree.ts
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
async function pathExists(path) {
  return lstat(path).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}
async function assertWorktreeParent(path) {
  if (await realpath(dirname(path)) !== dirname(path)) throw new Error("\u5DE5\u4F5C\u6811\u7236\u76EE\u5F55\u5DF2\u53D8\u5316\u3002");
}
async function assertSourceRepository({ linked }) {
  if (await realpath(linked.repoRoot) !== linked.repoRoot || await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) {
    throw new Error("\u5DE5\u4F5C\u6811\u6240\u5C5E\u7684 Git \u4ED3\u5E93\u5DF2\u53D8\u5316\u3002");
  }
}
async function gitWorktreeRoot(cwd, options) {
  return realpath(await runGitText(cwd, ["rev-parse", "--show-toplevel"], options));
}
async function gitWorktreeBranch(cwd) {
  const ref = await runGitText(cwd, ["symbolic-ref", "--quiet", "HEAD"]);
  const prefix = "refs/heads/";
  if (!ref.startsWith(prefix)) throw new Error("\u65E0\u6CD5\u786E\u8BA4 Git \u5206\u652F\u3002");
  return ref.slice(prefix.length);
}
async function gitWorktreeHead(cwd) {
  try {
    return await runGitText(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  } catch (error) {
    if (error.code === 1) return void 0;
    throw error;
  }
}
async function listLocalBranches(cwd) {
  const refs = await runGitText(cwd, ["for-each-ref", "--format=%(refname)", "refs/heads/"]);
  return refs.split("\n").filter((ref) => ref.startsWith("refs/heads/")).map((ref) => ref.slice("refs/heads/".length));
}
async function switchLocalBranch(cwd, branch) {
  if (branch.startsWith("-") || !(await listLocalBranches(cwd)).includes(branch)) throw new Error("\u6240\u9009\u672C\u5730\u5206\u652F\u5DF2\u4E0D\u5B58\u5728\u3002");
  if (await gitWorktreeBranch(cwd).catch(() => void 0) === branch) return;
  const args = await withoutCheckoutFilters(cwd);
  if (args.some((option) => /\.(?:clean|smudge|process)=$/.test(option))) {
    throw new Error("\u6B64\u4ED3\u5E93\u914D\u7F6E\u4E86 Git \u6587\u4EF6\u8FC7\u6EE4\u5668\uFF0C\u8BF7\u5728\u539F\u751F Git \u5BA2\u6237\u7AEF\u4E2D\u5207\u6362\u5206\u652F\u3002");
  }
  if (await runGitText(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])) {
    throw new Error("\u5F53\u524D\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\uFF0C\u8BF7\u5148\u63D0\u4EA4\u6216\u7528 Git stash \u4FDD\u5B58\u540E\u518D\u5207\u6362\u3002");
  }
  await runGitText(cwd, [...args, "switch", "--no-guess", "--no-overwrite-ignore", "--", branch], liveCheckoutOptions);
}
async function createNamedWorktree(cwd, path, branch, baseRef) {
  await assertWorktreeParent(path);
  if (await pathExists(path)) throw new Error("\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5B58\u5728\uFF0C\u8BF7\u6539\u7528\u5176\u4ED6\u540D\u79F0\u3002");
  await runGitText(cwd, ["check-ref-format", "refs/heads/" + branch]);
  const commit = await runGitText(cwd, ["rev-parse", "--verify", "--end-of-options", baseRef + "^{commit}"]);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error("\u65E0\u6CD5\u89E3\u6790\u5DE5\u4F5C\u6811\u8D77\u70B9\u3002");
  await runGitText(cwd, ["worktree", "add", "-b", branch, "--", path, commit]);
  return { path: await realpath(path), branch };
}
async function reserveNamedWorktree(allocation) {
  const { path, branch, linked } = allocation;
  await assertSourceRepository(allocation);
  await assertWorktreeParent(path);
  if (await pathExists(path)) throw new Error("\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5B58\u5728\uFF0C\u8BF7\u6539\u7528\u5176\u4ED6\u540D\u79F0\u3002");
  const ref = "refs/heads/" + branch;
  await gitLine(linked.repoRoot, ["check-ref-format", ref]);
  const refs = await gitLine(linked.repoRoot, ["for-each-ref", "--format=%(refname)", "--", ref]);
  if (refs.split("\n").includes(ref)) throw new Error("\u5DE5\u4F5C\u6811\u5206\u652F\u5DF2\u5B58\u5728\uFF0C\u8BF7\u6539\u7528\u5176\u4ED6\u540D\u79F0\u3002");
}
async function registeredDirectoryIdentity(allocation, path, allowBranchChange = false) {
  const { branch, linked } = allocation;
  await assertSourceRepository(allocation);
  const directory = await lstat(path, { bigint: true });
  if (!directory.isDirectory() || await realpath(path) !== path || !(await lstat(join(path, ".git"))).isFile() || !(await listWorktrees(linked.repoRoot)).some((tree) => tree.path === path && (allowBranchChange || tree.branch === branch)) || await readComparisonRepositoryIdentity(path) !== linked.repositoryIdentity || !allowBranchChange && await gitLine(path, ["symbolic-ref", "--quiet", "HEAD"]) !== "refs/heads/" + branch) {
    throw new Error("\u5DE5\u4F5C\u6811\u5DF2\u79FB\u52A8\u6216\u4E0D\u518D\u5C5E\u4E8E\u539F\u6765\u7684\u7A97\u53E3\u3002");
  }
  return `${directory.dev}:${directory.ino}`;
}
async function assertReservedNamedWorktree(allocation, path = allocation.path, allowBranchChange = false) {
  if (!allocation.linked?.ready || !allocation.linked.directoryIdentity || await registeredDirectoryIdentity({ ...allocation, linked: allocation.linked }, path, allowBranchChange) !== allocation.linked.directoryIdentity) {
    throw new Error("\u65E0\u6CD5\u6838\u5B9E\u6B64\u7A97\u53E3\u5BF9\u5DE5\u4F5C\u6811\u7684\u6240\u6709\u6743\u3002");
  }
}
async function ensureReservedNamedWorktree(allocation) {
  const { path, branch, linked } = allocation;
  if (linked.ready) {
    await assertReservedNamedWorktree(allocation);
    return allocation;
  }
  if (!await pathExists(path)) {
    await reserveNamedWorktree(allocation);
    const commit = await gitLine(linked.repoRoot, ["rev-parse", "--verify", "--end-of-options", linked.commit + "^{commit}"]);
    if (commit !== linked.commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error("\u65E0\u6CD5\u89E3\u6790\u5DE5\u4F5C\u6811\u8D77\u70B9\u3002");
    await gitLine(linked.repoRoot, ["worktree", "add", "-b", branch, "--", path, commit], liveCheckoutOptions);
  }
  const directoryIdentity = await registeredDirectoryIdentity(allocation, path);
  if (await gitLine(path, ["rev-parse", "--verify", "HEAD^{commit}"]) !== linked.commit || await gitLine(path, ["status", "--porcelain=v1", "--untracked-files=all"], liveCheckoutOptions)) {
    throw new Error("\u5DE5\u4F5C\u6811\u5DF2\u504F\u79BB\u672C\u6B21\u5BF9\u6BD4\u7684\u5171\u540C\u8D77\u70B9\u3002");
  }
  return { ...allocation, linked: { ...linked, ready: true, directoryIdentity } };
}
async function recreateReleasedWorktree(repoRoot, { path, branch, commit, repositoryIdentity }, cwd) {
  const cwdRelative = relative(path, cwd);
  const isCommit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  if (!isAbsolute(path) || !isAbsolute(cwd) || cwdRelative === ".." || cwdRelative.startsWith(".." + sep) || isAbsolute(cwdRelative) || branch?.startsWith("-") || !isCommit.test(commit)) {
    throw new Error("\u65E0\u6CD5\u6838\u5B9E\u7A97\u53E3\u539F\u6765\u7684\u5DE5\u4F5C\u6811\u3002");
  }
  const allocation = { path, branch: branch ?? "", linked: { repoRoot, repositoryIdentity, commit } };
  await assertSourceRepository(allocation);
  await assertWorktreeParent(path);
  let head = commit;
  if (branch) {
    const ref = "refs/heads/" + branch;
    const refs = await runGitText(repoRoot, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "--", ref]);
    const parts = refs.split("\n").map((line) => line.split("\0")).find((entry) => entry[0] === ref);
    if (!parts || !isCommit.test(parts[1]) || parts[2]) throw new Error(`\u539F\u5206\u652F\u300C${branch}\u300D\u5DF2\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u6838\u5B9E\u3002\u8BF7\u5148\u68C0\u67E5 Git \u5206\u652F\u3002`);
    head = parts[1];
    const { code } = await runGitWithCode(repoRoot, ["merge-base", "--is-ancestor", commit, head]);
    if (code === 1) throw new Error(`\u539F\u5206\u652F\u300C${branch}\u300D\u5DF2\u6539\u5199\u3002\u8BF7\u5148\u68C0\u67E5 Git \u5206\u652F\u3002`);
    if (code !== 0) throw new Error(`\u65E0\u6CD5\u6838\u5B9E\u539F\u5206\u652F\u300C${branch}\u300D\u5220\u9664\u5DE5\u4F5C\u6811\u524D\u7684\u63D0\u4EA4\u3002\u8BF7\u5148\u68C0\u67E5 Git \u4ED3\u5E93\u3002`);
  }
  const trees = await listWorktrees(repoRoot);
  if (branch && trees.some((tree) => tree.branch === branch && tree.path !== path)) {
    throw new Error(`\u539F\u5206\u652F\u300C${branch}\u300D\u5DF2\u5728\u5176\u4ED6\u5DE5\u4F5C\u6811\u68C0\u51FA\u3002\u8BF7\u5148\u5207\u6362\u8BE5\u5DE5\u4F5C\u6811\u7684\u5206\u652F\u3002`);
  }
  await assertCommittedWorkbenchDirectory(repoRoot, cwdRelative.split(sep).join("/"), head);
  const current = trees.find((tree) => tree.path === path);
  if (await pathExists(path)) {
    if (!current || current.branch !== (branch ?? "")) throw new Error("\u539F\u5DE5\u4F5C\u6811\u8DEF\u5F84\u5DF2\u88AB\u5360\u7528\u3002\u8BF7\u5148\u68C0\u67E5\u8BE5\u76EE\u5F55\u3002");
  } else {
    if (current) throw new Error("\u539F\u5DE5\u4F5C\u6811\u4ECD\u6709 Git \u767B\u8BB0\u3002\u8BF7\u5148\u68C0\u67E5 Git \u5DE5\u4F5C\u6811\u5217\u8868\u3002");
    if (branch === "HEAD") throw new Error("Git \u65E0\u6CD5\u76F4\u63A5\u68C0\u51FA\u540D\u4E3A HEAD \u7684\u5206\u652F\uFF0C\u8BF7\u5148\u5728 Git \u5BA2\u6237\u7AEF\u68C0\u67E5\u8BE5\u5206\u652F\u3002");
    const filters = await withoutCheckoutFilters(repoRoot);
    if (filters.some((option) => /\.(?:clean|smudge|process)=$/.test(option))) {
      throw new Error("\u4ED3\u5E93\u914D\u7F6E\u4E86 Git \u6587\u4EF6\u8FC7\u6EE4\u5668\uFF0C\u8BF7\u5148\u5728 Git \u5BA2\u6237\u7AEF\u91CD\u5EFA\u539F\u5DE5\u4F5C\u6811\u3002");
    }
    await assertWorktreeParent(path);
    if (await pathExists(path)) throw new Error("\u539F\u5DE5\u4F5C\u6811\u8DEF\u5F84\u5DF2\u88AB\u5360\u7528\u3002\u8BF7\u5148\u68C0\u67E5\u8BE5\u76EE\u5F55\u3002");
    const checkout = branch ? ["--", path, branch] : ["--detach", "--", path, commit];
    await runGitText(repoRoot, [...filters, "-c", "submodule.recurse=false", "worktree", "add", "--no-guess-remote", ...checkout], liveCheckoutOptions);
  }
  const directoryIdentity = await registeredDirectoryIdentity(allocation, path, !branch);
  if (await gitWorktreeHead(path) !== head || await realpath(cwd).catch(() => void 0) !== cwd) {
    throw new Error("\u91CD\u5EFA\u540E\u7684\u5206\u652F\u63D0\u4EA4\u6216\u5DE5\u4F5C\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5148\u68C0\u67E5\u5DE5\u4F5C\u6811\u3002");
  }
  return directoryIdentity;
}
async function listWorktrees(repoRoot) {
  const stdout = await gitLine(repoRoot, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true });
  const items = [];
  for (const entry of stdout.split("\0\0")) {
    const fields = entry.split("\0");
    const worktree = fields.find((field) => field.startsWith("worktree "));
    if (worktree === void 0 || fields.some((field) => field === "bare" || field.startsWith("prunable"))) continue;
    const branch = fields.find((field) => field.startsWith("branch refs/heads/"));
    items.push({ path: worktree.slice("worktree ".length), branch: branch?.slice("branch refs/heads/".length) ?? "" });
  }
  return items;
}
async function createWorktree(repoRoot, paneId, baseRef = "HEAD") {
  const top = await runGitText(repoRoot, ["rev-parse", "--show-toplevel"]);
  const branch = `multipane/${paneId}`;
  const path = join(top, ".worktrees", paneId);
  await runGitText(repoRoot, ["worktree", "add", "-b", branch, "--", path, baseRef]);
  return { path, branch };
}
async function discardNewWorktree(repoRoot, worktree) {
  await runGitText(repoRoot, ["worktree", "remove", "--", worktree.path]);
  await runGitText(repoRoot, ["branch", "-d", "--", worktree.branch]);
}

export {
  gitWorktreeRoot,
  gitWorktreeBranch,
  gitWorktreeHead,
  listLocalBranches,
  switchLocalBranch,
  createNamedWorktree,
  reserveNamedWorktree,
  assertReservedNamedWorktree,
  ensureReservedNamedWorktree,
  recreateReleasedWorktree,
  listWorktrees,
  createWorktree,
  discardNewWorktree
};

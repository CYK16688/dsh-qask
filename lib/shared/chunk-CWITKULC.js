import {
  withTargetWorktreeLock
} from "./chunk-QA7SXFJE.js";
import {
  gitLine,
  liveCheckoutOptions,
  readComparisonRepositoryIdentity
} from "./chunk-TSOCDJCC.js";
import {
  runGit,
  runGitWithCode
} from "./chunk-QNHZTMLL.js";
import {
  platformName
} from "./chunk-VUQK5XXH.js";

// ../workbench-core/src/comparison-git-merge.ts
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
var maxCommits = 100;
var maxFiles = 300;
var sourceInspectionConcurrency = 2;
function git(cwd, args) {
  return gitLine(cwd, args, liveCheckoutOptions);
}
function records(output) {
  return output ? output.split("\0").slice(0, -1) : [];
}
function uncommittedFiles(output) {
  const changes = records(output);
  const files = [];
  for (let index = 0; index < changes.length; index++) {
    const entry = changes[index];
    if (files.length === maxFiles) return { files, truncated: true };
    files.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) index++;
  }
  return { files, truncated: false };
}
async function worktreeRoot(cwd) {
  return realpath(await git(cwd, ["rev-parse", "--show-toplevel"]));
}
async function inspectCheckout(root, repositoryIdentity) {
  if (await readComparisonRepositoryIdentity(root) !== repositoryIdentity) throw new Error("\u5DE5\u4F5C\u76EE\u5F55\u6240\u5C5E\u7684 Git \u4ED3\u5E93\u5DF2\u53D8\u5316\u3002");
  const [head, ref, metadata, stat, changes, index] = await Promise.all([
    git(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
    git(root, ["rev-parse", "--symbolic-full-name", "HEAD"]),
    git(root, ["rev-parse", "--absolute-git-dir"]),
    lstat(root, { bigint: true }),
    git(root, ["-c", "core.ignoreStat=false", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]),
    git(root, ["ls-files", "-v", "-z"])
  ]);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u5F53\u524D\u63D0\u4EA4\u3002");
  const branch = ref.startsWith("refs/heads/") ? ref.slice(11) : void 0;
  const markers = ["index.lock", "HEAD.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "sequencer", "BISECT_START"].map((marker) => join(metadata, marker));
  if (branch) markers.push(await git(root, ["rev-parse", "--path-format=absolute", "--git-path", ref]) + ".lock");
  const busy = (await Promise.all(markers.map((path) => lstat(path).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  })))).some(Boolean);
  return {
    head,
    branch,
    directoryIdentity: `${stat.dev}:${stat.ino}`,
    changes,
    dirty: Boolean(changes),
    busy,
    hiddenFiles: records(index).some((entry) => /^[a-zS] /.test(entry))
  };
}
async function fastForward(root, repositoryIdentity, branch, head) {
  await runGit(root, [
    "-c",
    "submodule.recurse=false",
    "merge",
    "--ff-only",
    "--no-autostash",
    "--no-squash",
    "--no-edit",
    "--no-stat",
    "--no-overwrite-ignore",
    "--end-of-options",
    head
  ], {
    ...liveCheckoutOptions,
    // The key and value are separate so branch names containing '=' are safe.
    env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `branch.${branch}.mergeOptions`, GIT_CONFIG_VALUE_0: "" }
  });
  const current = await inspectCheckout(root, repositoryIdentity);
  if (current.head !== head || current.branch !== branch) {
    throw new Error("\u5408\u5165\u540E\u68C0\u51FA\u7684\u5206\u652F\u6216\u63D0\u4EA4\u4E0E\u9884\u671F\u4E0D\u7B26\u3002");
  }
  if (current.busy || current.hiddenFiles || records(current.changes).some((entry) => !entry.startsWith("?? "))) {
    return { warning: "\u5206\u652F\u5DF2\u66F4\u65B0\uFF0C\u5DE5\u4F5C\u533A\u9700\u8981\u6838\u5BF9\u3002\u8BF7\u68C0\u67E5\u6682\u5B58\u533A\u548C\u5DF2\u8DDF\u8E2A\u6587\u4EF6\uFF0C\u518D\u590D\u6D4B\u3002" };
  }
  if (current.dirty) return { warning: "\u76EE\u6807\u76EE\u5F55\u5728\u5408\u5165\u671F\u95F4\u51FA\u73B0\u4E86\u672A\u8DDF\u8E2A\u6587\u4EF6\uFF0C\u8BF7\u6309\u9700\u68C0\u67E5\u3002" };
  return {};
}
var maxConflictFiles = 300;
var commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
async function inspectMergeConflicts(repositoryIdentity, ours, theirs) {
  const unavailable = (reason) => ({ status: "unavailable", files: [], truncated: false, reason });
  if (!commitPattern.test(ours.commit) || !commitPattern.test(theirs.commit)) return unavailable("\u65E0\u6CD5\u6838\u5BF9\u8981\u6BD4\u8F83\u7684\u63D0\u4EA4\u3002");
  let root;
  try {
    root = await worktreeRoot(ours.cwd);
    if (await readComparisonRepositoryIdentity(root) !== repositoryIdentity) return unavailable("\u5DE5\u4F5C\u76EE\u5F55\u6240\u5C5E\u7684 Git \u4ED3\u5E93\u5DF2\u53D8\u5316\u3002");
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : "\u65E0\u6CD5\u8BFB\u53D6\u5DE5\u4F5C\u76EE\u5F55\u3002");
  }
  let result;
  try {
    result = await runGitWithCode(root, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "-z",
      ours.commit,
      theirs.commit
    ], { timeout: 12e4 });
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : "\u65E0\u6CD5\u9884\u6F14\u5408\u5E76\u3002");
  }
  if (result.code !== 0 && result.code !== 1) return unavailable("\u65E0\u6CD5\u9884\u6F14\u5408\u5E76\uFF08Git \u8FD4\u56DE " + result.code + "\uFF09\u3002");
  const fields = result.stdout.toString("utf8").split("\0");
  fields.pop();
  const [tree, ...paths] = fields;
  const files = paths.slice(0, maxConflictFiles);
  if (result.code === 0) return tree && commitPattern.test(tree) ? { status: "clean", files: [], truncated: false, tree } : unavailable("\u65E0\u6CD5\u6838\u5BF9\u9884\u6F14\u5F97\u5230\u7684\u6587\u4EF6\u5FEB\u7167\u3002");
  return { status: "conflict", files, truncated: paths.length > maxConflictFiles, tree };
}
var DirtyMergeCheckout = class extends Error {
  uncommitted;
  constructor(message, cwd, changes) {
    super(message);
    this.uncommitted = { cwd, ...uncommittedFiles(changes) };
  }
};
async function inspectIntegrationDirectory(cwd, identity) {
  const requested = await realpath(cwd);
  const root = await worktreeRoot(requested);
  const offset = relative(root, requested);
  if (isAbsolute(offset) || offset === ".." || offset.startsWith(".." + sep)) {
    throw new Error("\u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5728\u5BF9\u5E94\u7684 Git \u5DE5\u4F5C\u6811\u4E2D\u3002");
  }
  const [state, stat] = await Promise.all([inspectCheckout(root, identity), lstat(requested, { bigint: true })]);
  return {
    root,
    state,
    binding: [requested, root, `${stat.dev}:${stat.ino}`, state.directoryIdentity, state.branch, state.head]
  };
}
async function inspectIntegrationTarget(identity, target, { allowHeadAdvance = false } = {}) {
  const checkout = await inspectIntegrationDirectory(target.cwd, identity);
  const { state } = checkout;
  if (!state.branch) throw new Error("\u76EE\u6807\u76EE\u5F55\u672A\u68C0\u51FA\u5206\u652F\uFF0C\u8BF7\u5148\u5207\u6362\u5230\u8981\u5408\u5165\u7684\u5206\u652F\u3002");
  if (!allowHeadAdvance && state.head !== target.head || target.branch !== void 0 && state.branch !== target.branch) {
    throw new Error("\u76EE\u6807\u5206\u652F\u6216\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
  }
  if (state.busy || state.hiddenFiles) throw new Error("\u76EE\u6807\u76EE\u5F55\u6B63\u5728\u6267\u884C Git \u64CD\u4F5C\uFF0C\u6216\u6709\u672A\u80FD\u6838\u9A8C\u7684\u7D22\u5F15\u9879\u3002");
  if (state.dirty) throw new DirtyMergeCheckout("\u76EE\u6807\u76EE\u5F55\u6709\u672A\u63D0\u4EA4\u6539\u52A8\uFF0C\u8BF7\u5148\u5904\u7406\u540E\u518D\u5408\u5165\u3002", target.cwd, state.changes);
  return checkout;
}
async function isExactMergeTarget(identity, target) {
  if (!target.branch) return false;
  const checkout = await inspectIntegrationTarget(identity, target).catch(() => void 0);
  return checkout?.root === target.cwd && checkout.binding[0] === target.cwd;
}
async function readMergedCheckoutHead(identity, target) {
  if (!target.branch || !commitPattern.test(target.head)) return;
  const checkout = await inspectIntegrationTarget(identity, target, { allowHeadAdvance: true }).catch(() => void 0);
  if (!checkout || checkout.root !== target.cwd || checkout.binding[0] !== target.cwd) return;
  const { head } = checkout.state;
  if (head === target.head) return head;
  const witness = await runGitWithCode(checkout.root, ["merge-base", "--is-ancestor", target.head, head]).catch(() => void 0);
  if (witness?.code === 0 && await isExactMergeTarget(identity, { ...target, head })) return head;
}
async function inspectIntegrationSource(identity, source, targetRoot) {
  if (!commitPattern.test(source.commit)) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u7A97\u53E3\u63D0\u4EA4\u3002");
  const checkout = await inspectIntegrationDirectory(source.cwd, identity);
  const { state } = checkout;
  if (checkout.root === targetRoot || !state.branch || state.head !== source.commit || source.branch !== void 0 && state.branch !== source.branch) {
    throw new Error("\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u3001\u5206\u652F\u6216\u63D0\u4EA4\u4E0D\u5339\u914D\u3002");
  }
  if (state.busy || state.hiddenFiles) throw new Error("\u7A97\u53E3\u6B63\u5728\u6267\u884C Git \u64CD\u4F5C\uFF0C\u6216\u6709\u672A\u80FD\u6838\u9A8C\u7684\u7D22\u5F15\u9879\u3002");
  if (state.dirty) throw new DirtyMergeCheckout("\u7A97\u53E3\u6709\u672A\u63D0\u4EA4\u6539\u52A8\uFF0C\u8BF7\u5148\u5BA1\u9605\u5E76\u63D0\u4EA4\u3002", source.cwd, state.changes);
  return checkout;
}
var previewIdentity = {
  GIT_AUTHOR_NAME: "Qask",
  GIT_AUTHOR_EMAIL: "qask@preview.invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Qask",
  GIT_COMMITTER_EMAIL: "qask@preview.invalid",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z"
};
async function createMergeCommit(root, tree, parents, label) {
  const preview = label === void 0;
  const args = [
    "commit-tree",
    "--no-gpg-sign",
    tree,
    "-p",
    parents[0],
    "-p",
    parents[1],
    "-m",
    preview ? "qask merge preview" : "Merge window: " + label
  ];
  const { stdout, code } = await runGitWithCode(root, args, {
    includeUserConfig: !preview,
    env: preview ? { ...previewIdentity } : void 0,
    timeout: 3e4
  });
  const commit = stdout.toString("utf8").trim();
  if (code !== 0 || !commitPattern.test(commit)) throw new Error(preview ? "\u65E0\u6CD5\u6A21\u62DF\u5408\u5E76\u7ED3\u679C\u3002" : "\u65E0\u6CD5\u521B\u5EFA Git \u5408\u5E76\u63D0\u4EA4\u3002");
  return commit;
}
async function changedFiles(root, from, to) {
  const changes = records(await git(root, [
    "diff",
    "--raw",
    "-z",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--ignore-submodules=none",
    from,
    to,
    "--"
  ]));
  const files = [];
  let submodules = false;
  for (let index = 0; index < changes.length; index += 2) {
    const [oldMode, newMode] = changes[index].slice(1).split(" ", 2);
    if (oldMode === "160000" || newMode === "160000") submodules = true;
    if (files.length < maxFiles) files.push(changes[index + 1]);
  }
  return { files, truncated: changes.length > 2 * maxFiles, submodules };
}
async function incomingCommits(root, from, to) {
  const fields = records(await git(root, ["log", "-z", "--format=%H%x00%s", "--max-count=" + (maxCommits + 1), from + ".." + to, "--"]));
  const commits = [];
  for (let index = 0; index < fields.length && commits.length < maxCommits; index += 2) {
    commits.push({ id: fields[index], subject: fields[index + 1] });
  }
  return { commits, truncated: fields.length > 2 * maxCommits };
}
async function prepareIntegration(repositoryIdentity, target, sources, preferFastForward, allowIncluded) {
  const preview = { target, steps: [], canApply: false, fingerprint: "" };
  let destination;
  const execution = [];
  if (!commitPattern.test(target.head)) preview.reason = "\u65E0\u6CD5\u6838\u5BF9\u76EE\u6807\u5206\u652F\u7684\u63D0\u4EA4\u3002";
  else if (!sources.length) preview.reason = "\u6CA1\u6709\u9009\u62E9\u8981\u5408\u5165\u7684\u7A97\u53E3\u5206\u652F\u3002";
  else {
    try {
      destination = await inspectIntegrationTarget(repositoryIdentity, target);
      preview.target = { cwd: destination.binding[0], branch: destination.state.branch, head: destination.state.head };
    } catch (error) {
      if (error instanceof DirtyMergeCheckout) preview.uncommitted = error.uncommitted;
      preview.reason = error instanceof Error ? error.message : "\u65E0\u6CD5\u8BFB\u53D6\u76EE\u6807\u76EE\u5F55\u3002";
    }
  }
  if (!destination) return { preview, destination, execution };
  const { root } = destination;
  let cursor = destination.state.head;
  let stopped = false;
  let inspections = [];
  for (const [index, source] of sources.entries()) {
    const step = {
      ref: source.ref,
      label: source.label,
      branch: source.branch,
      commit: source.commit,
      status: "unavailable",
      files: [],
      truncated: false
    };
    preview.steps.push(step);
    if (stopped) {
      step.reason = "\u524D\u4E00\u8DEF\u672A\u901A\u8FC7\uFF0C\u672A\u7EE7\u7EED\u9884\u6F14\u3002";
      continue;
    }
    try {
      const offset = index % sourceInspectionConcurrency;
      if (offset === 0) {
        inspections = await Promise.allSettled(sources.slice(index, index + sourceInspectionConcurrency).map((candidate) => inspectIntegrationSource(repositoryIdentity, candidate, root)));
      }
      const inspection = inspections[offset];
      if (inspection.status === "rejected") throw inspection.reason;
      const checkout = inspection.value;
      step.branch = checkout.state.branch;
      const { code } = await runGitWithCode(root, ["merge-base", "--is-ancestor", source.commit, cursor]);
      if (code === 0) {
        if (allowIncluded && sources.length === 1) {
          step.reason = "\u76EE\u6807\u5206\u652F\u5DF2\u5305\u542B\u6B64\u7A97\u53E3\u7684\u63D0\u4EA4\u3002";
        } else if (!execution.length || (await runGitWithCode(root, ["merge-base", "--is-ancestor", source.commit, destination.state.head])).code !== 1) {
          throw new Error("\u5408\u5165\u7ED3\u679C\u5DF2\u5305\u542B\u8BE5\u7A97\u53E3\u7684\u63D0\u4EA4\u3002");
        }
        step.status = "included";
        execution.push({ source, binding: checkout.binding });
        continue;
      }
      if (code !== 1) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u7A97\u53E3\u63D0\u4EA4\u7684\u5386\u53F2\u3002");
      const fastForward2 = preferFastForward && sources.length === 1 && (await runGitWithCode(root, ["merge-base", "--is-ancestor", cursor, source.commit])).code === 0;
      const result = fastForward2 ? { status: "clean", files: [], truncated: false, tree: await git(root, ["rev-parse", "--verify", source.commit + "^{tree}"]) } : await inspectMergeConflicts(repositoryIdentity, { cwd: root, commit: cursor }, { cwd: checkout.root, commit: source.commit });
      if (result.status === "conflict") {
        Object.assign(step, { status: result.status, files: result.files, truncated: result.truncated });
        stopped = true;
        continue;
      }
      if (result.status !== "clean" || !result.tree) throw new Error(result.reason ?? "\u65E0\u6CD5\u9884\u6F14\u5408\u5E76\u3002");
      if (!fastForward2 && result.tree === await git(root, ["rev-parse", "--verify", cursor + "^{tree}"])) {
        const mergedHistory = await git(root, ["rev-list", "--merges", "--max-count=1", cursor + ".." + source.commit]);
        if (!mergedHistory) throw new Error("\u8BE5\u7A97\u53E3\u6CA1\u6709\u53EF\u5E26\u5165\u7684\u6587\u4EF6\u6539\u52A8\u3002");
        step.reason = "\u6587\u4EF6\u5185\u5BB9\u76F8\u540C\uFF0C\u4EC5\u5408\u5165\u5206\u652F\u5386\u53F2";
      }
      const [changes, history] = await Promise.all([changedFiles(root, cursor, result.tree), incomingCommits(root, cursor, source.commit)]);
      if (changes.submodules) throw new Error("\u63D0\u4EA4\u5305\u542B Git \u5B50\u6A21\u5757\u6539\u52A8\uFF0C\u8BF7\u5728 " + platformName() + " \u6216 PR \u4E2D\u5BA1\u9605\u548C\u6574\u5408\u3002");
      step.files = changes.files;
      step.commits = history.commits;
      step.truncated = changes.truncated || history.truncated;
      if (fastForward2) preview.fastForward = true;
      cursor = fastForward2 ? source.commit : await createMergeCommit(root, result.tree, [cursor, source.commit]);
      execution.push({ source, binding: checkout.binding, tree: result.tree });
      step.status = "clean";
    } catch (error) {
      if (error instanceof DirtyMergeCheckout) preview.uncommitted = error.uncommitted;
      step.reason = error instanceof Error ? error.message : "\u65E0\u6CD5\u6838\u5BF9\u7A97\u53E3\u63D0\u4EA4\u3002";
      stopped = true;
    }
  }
  if (!stopped) {
    preview.canApply = true;
    preview.fingerprint = createHash("sha256").update(JSON.stringify([
      repositoryIdentity,
      destination.binding,
      execution.map(({ source, binding, tree }) => [source.ref, binding, tree]),
      ...preview.fastForward ? ["ff"] : [],
      ...allowIncluded ? ["allow-included"] : []
    ])).digest("hex");
  }
  return { preview, destination, execution };
}
async function previewIntegration(repositoryIdentity, target, sources, preferFastForward = false, allowIncluded = false) {
  const { preview, execution } = await prepareIntegration(repositoryIdentity, target, sources, preferFastForward, allowIncluded);
  if (preview.canApply && execution.some((item) => item.tree)) preview.pushHint = await pushHintFor(target.cwd, target.branch);
  return preview;
}
async function integrationBranchContains(target, identity) {
  if (!target.branch || !commitPattern.test(target.head) || await readComparisonRepositoryIdentity(target.cwd) !== identity) return false;
  const { code } = await runGitWithCode(target.cwd, ["merge-base", "--is-ancestor", target.head, "refs/heads/" + target.branch]);
  return code === 0;
}
async function committerReady(root) {
  try {
    return Boolean((await git(root, ["var", "GIT_COMMITTER_IDENT"])).trim());
  } catch {
    return false;
  }
}
async function applyIntegration(repositoryIdentity, target, sources, fingerprint, beforeApply, preferFastForward = false, allowIncluded = false) {
  return withTargetWorktreeLock(target.cwd, async (root) => {
    const fail = (error) => ({ applied: false, steps: [], error });
    if (!root) return fail("\u76EE\u6807\u5DE5\u4F5C\u6811\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    const { preview, destination, execution } = await prepareIntegration(repositoryIdentity, target, sources, preferFastForward, allowIncluded);
    if (!destination || root !== destination.root || !preview.canApply || preview.fingerprint !== fingerprint) {
      return fail(preview.reason ?? preview.steps.find((step) => step.status === "unavailable")?.reason ?? "\u5206\u652F\u3001\u76EE\u5F55\u6216\u5408\u5165\u7ED3\u679C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    const writesCommit = execution.some((item) => item.tree);
    if (writesCommit && !preview.fastForward && !await committerReady(root)) {
      return fail("\u9700\u8981\u5148\u914D\u7F6E Git \u7684 user.name \u548C user.email\uFF0C\u624D\u80FD\u521B\u5EFA\u5408\u5E76\u63D0\u4EA4\u3002");
    }
    let merged = destination.state.head;
    try {
      for (const { source, tree } of execution) {
        if (tree) merged = preview.fastForward ? source.commit : await createMergeCommit(root, tree, [merged, source.commit], source.label);
      }
      const appliedTarget = { cwd: root, branch: destination.state.branch, head: merged };
      if (writesCommit) await beforeApply?.(preview, appliedTarget);
      for (const { source, binding } of execution) {
        const checkedSource = await inspectIntegrationSource(repositoryIdentity, source, root);
        if (JSON.stringify(checkedSource.binding) !== JSON.stringify(binding)) {
          return fail("\u7A97\u53E3\u5206\u652F\u6216\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        }
      }
      const checkedTarget = await inspectIntegrationTarget(repositoryIdentity, target);
      if (!checkedTarget.state.branch || JSON.stringify(checkedTarget.binding) !== JSON.stringify(destination.binding)) {
        return fail("\u76EE\u6807\u5206\u652F\u6216\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      }
      if (!writesCommit) {
        await beforeApply?.(preview, appliedTarget);
        return { applied: true, steps: execution.map(({ source }) => ({ ref: source.ref, status: "included" })), target: appliedTarget };
      }
      let verification;
      try {
        verification = await fastForward(root, repositoryIdentity, checkedTarget.state.branch, merged);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        return fail(`\u65E0\u6CD5\u786E\u8BA4\u5408\u5165\u6210\u529F\uFF0C\u8BF7\u5728 ${platformName()} \u6838\u5BF9\u76EE\u6807\u5206\u652F\u548C\u6587\u4EF6\u3002${reason}`);
      }
      return {
        applied: true,
        ...verification,
        steps: execution.map(({ source }) => ({ ref: source.ref, status: "merged" })),
        target: appliedTarget
      };
    } catch (error) {
      return fail(error instanceof Error ? error.message : "\u65E0\u6CD5\u6838\u5BF9\u5408\u5165\u7ED3\u679C\uFF0C\u8BF7\u68C0\u67E5\u76EE\u6807\u5206\u652F\u3002");
    }
  });
}
async function pushHintFor(root, branch) {
  if (!branch) return void 0;
  const shellWord = (value) => /^[\w./-]+$/.test(value) ? value : "'" + value.replace(/'/g, "'\\''") + "'";
  const command = (remote) => `git push -- ${shellWord(remote)} ${shellWord(branch)}`;
  try {
    const upstream = await git(root, ["rev-parse", "--symbolic-full-name", "@{u}"]);
    const remote = await git(root, ["config", "--get", `branch.${branch}.remote`]);
    if (remote && remote !== "." && upstream.startsWith(`refs/remotes/${remote}/`)) {
      return remote === "origin" ? "git push" : command(remote);
    }
  } catch {
  }
  try {
    const remote = (await git(root, ["remote"])).split("\n").map((name) => name.trim()).filter(Boolean)[0];
    return remote ? command(remote) : void 0;
  } catch {
    return void 0;
  }
}

export {
  inspectMergeConflicts,
  isExactMergeTarget,
  readMergedCheckoutHead,
  previewIntegration,
  integrationBranchContains,
  applyIntegration
};

import {
  forgetPanesSession,
  panesSessionRemovalImpact
} from "./chunk-65SZXGBZ.js";
import {
  ComparisonSnapshotUnavailableError,
  ComparisonStore,
  readSnapshotReference,
  storedSnapshotId
} from "./chunk-P63Q5QN6.js";
import {
  assertManagedRouteUnused,
  cleanupManagedRoute,
  findManagedRouteProvenance,
  findQuarantinedRoute,
  inspectManagedRoute,
  inspectQuarantinedRoute,
  purgeManagedRoute,
  restoreManagedRoute
} from "./chunk-6YMVGB6F.js";
import {
  LAYOUT_PRESET_LIST,
  TASK_LAYOUT_CHOICES
} from "./chunk-XLJZNQYX.js";
import {
  applyIntegration,
  integrationBranchContains,
  isExactMergeTarget,
  previewIntegration,
  readMergedCheckoutHead
} from "./chunk-CWITKULC.js";
import {
  applyComparisonApplication,
  checkComparisonApplication,
  previewComparisonApplication,
  withTargetWorktreeLock
} from "./chunk-QA7SXFJE.js";
import {
  comparisonGitStatus
} from "./chunk-NYNMGRPU.js";
import {
  ADOPTION_CONTEXT_RECORD,
  comparisonAdapterSetting,
  createComparisonNative,
  latestSafeBoundary,
  validateBoundary
} from "./chunk-OPNT2DWE.js";
import {
  assertReservedNamedWorktree,
  createNamedWorktree,
  ensureReservedNamedWorktree,
  gitWorktreeBranch,
  gitWorktreeHead,
  gitWorktreeRoot,
  listLocalBranches,
  listWorktrees,
  recreateReleasedWorktree,
  reserveNamedWorktree,
  switchLocalBranch
} from "./chunk-MC2ZPSCV.js";
import {
  agentAutoLayoutValues,
  comparisonPreferences,
  defaultWorktreePreferences,
  normalizeAgentAutoLayout
} from "./chunk-MGLDPTBS.js";
import {
  assertCommittedWorkbenchCompatibility,
  assertCommittedWorkbenchDirectory,
  captureCommittedComparisonSnapshot,
  captureComparisonSnapshot,
  captureResultSnapshot,
  compareSnapshots,
  comparisonRouteLayoutPath,
  comparisonRouteLocation,
  comparisonSnapshotLimits,
  comparisonWorktreeName,
  configuredStore,
  gitLine,
  inspectSnapshotSource,
  liveCheckoutOptions,
  materializeComparisonSnapshot,
  readComparisonRepositoryIdentity,
  validComparisonBranchPrefix,
  validComparisonWorktreeTemplate,
  validateId,
  withoutCheckoutFilters
} from "./chunk-TSOCDJCC.js";
import {
  ComparisonError,
  activeSourceWorkbench,
  adoptionRequestEvidence,
  applicationTargetFingerprint,
  assertImplementationSelection,
  confirmsToolStart,
  continuationCheckpoint,
  forgetRunBlocker,
  hasSummaryAfter,
  isNativeMainline,
  isWorkbenchMessage,
  isWorkbenchRouteSession,
  lastSourceEvent,
  lastUserRequest,
  mainlineReply,
  nativeDispatches,
  ownsSession,
  previousSelection,
  recordRouteSelection,
  selectedSession,
  selectionKey,
  sourceBusy,
  sourceRootBusy,
  sourceWorkbenchTitle,
  waitingForWorkbenchPreparation,
  workbenchGroup,
  workbenchMembers,
  workbenchTitleLine,
  workbenchUserMessage,
  workbenchWorkspaceId
} from "./chunk-L7R7BN3I.js";
import {
  canCancelComparisonDispatch,
  comparisonAdoptionEligibility,
  hasRetainedWorktrees,
  hasWorkbenchCleanupRecovery,
  hasWorkbenchConversation,
  inheritedWorkspaceReplyEnds,
  orderedWorkbenchWindowIds,
  unfinishedComparisonPhases,
  worktreeDeletionNotice
} from "./chunk-JMN7AQFE.js";
import {
  BRAND_NAME
} from "./chunk-FSEVUXQS.js";
import {
  broadcastMessageMatches,
  contentText,
  readBroadcastProgress,
  readNativeWorktreeDiff,
  runGit,
  runGitText,
  testCommand
} from "./chunk-QNHZTMLL.js";
import {
  verifiedTestStatus
} from "./chunk-CTT3AUG3.js";

// ../workbench-core/src/comparison.ts
import { createHash as createHash5, randomUUID } from "node:crypto";
import { lstat as lstat5, mkdir as mkdir2, realpath as realpath7, stat } from "node:fs/promises";
import { basename as basename3, dirname as dirname4, isAbsolute as isAbsolute5, join as join4, relative as relative5, sep as sep5 } from "node:path";
import { isDeepStrictEqual } from "node:util";

// ../workbench-core/src/comparison-linked-cleanup.ts
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rmdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
async function linkedBranchCheckouts(repo, ref) {
  const entries = await gitLine(repo, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true });
  return entries.split("\0\0").flatMap((entry) => {
    const fields = entry.split("\0");
    const path = fields.find((field) => field.startsWith("worktree "));
    return path && fields.includes("branch " + ref) ? [path.slice("worktree ".length)] : [];
  });
}
async function inspectLinkedWorktreeBranch(allocation, path) {
  await assertReservedNamedWorktree(allocation, path);
  const repo = allocation.linked.repoRoot;
  const ref = "refs/heads/" + allocation.branch;
  const [commit, head, checkouts, refs] = await Promise.all([
    gitLine(repo, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]),
    gitLine(path, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"]),
    linkedBranchCheckouts(repo, ref),
    gitLine(repo, ["for-each-ref", "--format=%(refname)%00%(symref)", "--", ref])
  ]);
  if (commit !== head || !refs.split("\n").includes(ref + "\0")) {
    throw new Error("\u65E0\u6CD5\u6838\u5B9E\u5DE5\u4F5C\u6811\u63D0\u4EA4\u6240\u5728\u7684\u672C\u5730\u5206\u652F\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
  }
  if (checkouts.length !== 1 || checkouts[0] !== path) {
    throw new Error("\u6B64\u5206\u652F\u7684\u68C0\u51FA\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
  }
  return { ref, commit };
}
async function inspectLinkedBranch(allocation, path, retainedBranch) {
  await assertReservedNamedWorktree(allocation, path);
  return inspectMergedWorktreeBranch(
    allocation.linked.repoRoot,
    allocation.branch,
    { retainedBranch, path, detachedCommit: allocation.linked.commit }
  );
}
async function inspectUnattachedLinkedBranch(allocation, expectedCommit, retainedBranch) {
  if (allocation.createdBranch !== allocation.branch || !allocation.linked?.ready || await readComparisonRepositoryIdentity(allocation.linked.repoRoot) !== allocation.linked.repositoryIdentity) {
    throw new Error("\u65E0\u6CD5\u6838\u5B9E\u5206\u652F\u7684\u521B\u5EFA\u8BB0\u5F55\uFF0C\u4F1A\u4FDD\u7559\u6B64\u5206\u652F\u3002");
  }
  const proof = await inspectMergedWorktreeBranch(
    allocation.linked.repoRoot,
    allocation.branch,
    { retainedBranch, detachedCommit: allocation.linked.commit }
  );
  if (proof.commit !== expectedCommit || !proof.retainedRef) throw new Error("\u5206\u652F\u63D0\u4EA4\u5DF2\u53D8\u5316\u6216\u65E0\u6CD5\u6838\u5BF9\u4E3B\u7EBF\uFF0C\u4F1A\u4FDD\u7559\u6B64\u5206\u652F\u3002");
  return proof;
}
async function inspectMergedWorktreeBranch(repo, branch, { retainedBranch, path, detachedCommit } = {}) {
  const ref = "refs/heads/" + branch;
  const retainedRef = retainedBranch ? "refs/heads/" + retainedBranch : await gitLine(repo, ["symbolic-ref", "--quiet", "HEAD"]).catch(() => void 0);
  if (ref === retainedRef || !branch) throw new Error("\u6B64\u5DE5\u4F5C\u6811\u7684\u5206\u652F\u4E0E\u4E3B\u7EBF\u76F8\u540C\uFF0C\u4F1A\u4FDD\u7559\u3002");
  const [commit, retainedCommit, checkouts, refs] = await Promise.all([
    gitLine(repo, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]),
    gitLine(repo, ["rev-parse", "--verify", "--end-of-options", (retainedRef ?? "HEAD") + "^{commit}"]),
    linkedBranchCheckouts(repo, ref),
    gitLine(repo, ["for-each-ref", "--format=%(refname)%00%(symref)", "--", ref, ...retainedRef ? [retainedRef] : []])
  ]);
  const direct = refs.split("\n");
  if (!direct.includes(ref + "\0") || retainedRef && !direct.includes(retainedRef + "\0")) {
    throw new Error("\u5206\u652F\u5DF2\u53D8\u6210\u7B26\u53F7\u5F15\u7528\uFF0C\u65E0\u6CD5\u5B89\u5168\u6838\u5BF9\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
  }
  if (path ? checkouts.length !== 1 || checkouts[0] !== path : checkouts.length > 0) {
    throw new Error("\u5176\u4ED6\u5DE5\u4F5C\u6811\u6B63\u5728\u4F7F\u7528\u6B64\u5206\u652F\uFF0C\u4F1A\u4FDD\u7559\u3002");
  }
  if (!retainedRef && (commit !== detachedCommit || commit !== retainedCommit)) {
    throw new Error("\u65E0\u6CD5\u786E\u8BA4\u4E3B\u7EBF\u5DF2\u4FDD\u7559\u6B64\u5206\u652F\u63D0\u4EA4\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
  }
  await gitLine(repo, ["merge-base", "--is-ancestor", commit, retainedCommit]).catch(() => {
    throw new Error(path ? "\u5206\u652F\u8FD8\u6709\u672A\u5408\u5165\u4E3B\u7EBF\u7684\u63D0\u4EA4\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002" : "\u5206\u652F\u8FD8\u6709\u672A\u5408\u5165\u4E3B\u7EBF\u7684\u63D0\u4EA4\uFF0C\u4F1A\u4FDD\u7559\u6B64\u5206\u652F\u3002");
  });
  return { ref, commit, retainedRef, retainedCommit };
}
async function deleteMergedWorktreeBranch(repo, proof) {
  const prefix = "refs/heads/";
  const { ref, retainedRef } = proof;
  if (!ref.startsWith(prefix) || !retainedRef?.startsWith(prefix) || ref === retainedRef) {
    throw new Error("\u65E0\u6CD5\u786E\u8BA4\u5206\u652F\u672A\u88AB\u4F7F\u7528\u6216\u5176\u63D0\u4EA4\u5DF2\u4FDD\u7559\u3002");
  }
  const branch = ref.slice(prefix.length);
  const current = await inspectMergedWorktreeBranch(repo, branch, { retainedBranch: retainedRef.slice(prefix.length) });
  if (current.commit !== proof.commit || current.retainedCommit !== proof.retainedCommit) {
    throw new Error("\u5206\u652F\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u6B64\u5206\u652F\u3002");
  }
  await gitLine(repo, ["branch", "--delete", "--", branch], { includeUserConfig: true });
}
async function inspectDismissBranch(repo, branch, initialCommit, retainedBranch, path) {
  const ref = "refs/heads/" + branch;
  const retainedRef = retainedBranch ? "refs/heads/" + retainedBranch : await gitLine(repo, ["symbolic-ref", "--quiet", "HEAD"]);
  if (ref === retainedRef || !retainedRef.startsWith("refs/heads/")) throw new Error("\u4E0D\u80FD\u5220\u9664\u9879\u76EE\u4E3B\u7EBF\u6216\u5408\u5165\u76EE\u6807\u5206\u652F\u3002");
  await Promise.all([ref, retainedRef].map((name) => gitLine(repo, ["check-ref-format", name])));
  const [refs, worktrees, log] = await Promise.all([
    gitLine(repo, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "--", ref, retainedRef]),
    gitLine(repo, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true }),
    gitLine(repo, ["reflog", "show", "--date=raw", "--format=%H%x00%gD%x00%gn%x00%gs", ref])
  ]);
  const direct = refs.split("\n").map((entry) => entry.split("\0"));
  const commitId2 = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  const resolve3 = (name) => direct.find(([key, oid, symref]) => key === name && commitId2.test(oid) && !symref)?.[1];
  const commit = resolve3(ref);
  const retainedCommit = resolve3(retainedRef);
  if (!commit || !retainedCommit) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u672C\u5730\u5206\u652F\u53CA\u5176\u5408\u5165\u76EE\u6807\u3002");
  const rows = worktrees.split("\0\0").map((entry) => entry.split("\0"));
  const checkouts = rows.filter((entry) => entry.includes("branch " + ref));
  if (path ? checkouts.length !== 1 || !checkouts[0].includes("worktree " + path) : checkouts.length) {
    throw new Error("\u6B64\u5206\u652F\u7684\u68C0\u51FA\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u5206\u652F\u3002");
  }
  for (const row of rows) {
    const checkout = row.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
    if (!checkout || checkout === path || row.includes("bare")) continue;
    const gitDir = await gitLine(checkout, ["rev-parse", "--absolute-git-dir"]);
    if ((await Promise.all(["rebase-apply", "rebase-merge", "BISECT_START", "sequencer"].map((name) => exists(join(gitDir, name))))).some(Boolean)) {
      throw new Error("\u5176\u4ED6\u5DE5\u4F5C\u6811\u6B63\u5728\u8FDB\u884C Git \u64CD\u4F5C\uFF0C\u65E0\u6CD5\u6838\u5BF9\u5206\u652F\u5360\u7528\u3002");
    }
  }
  const entries = log.split("\n").filter(Boolean).map((entry) => entry.split("\0"));
  const creation = entries.at(-1);
  if (!creation || creation[0] !== initialCommit || creation[3] !== "branch: Created from " + initialCommit || entries[0][0] !== commit || entries.some((entry) => !commitId2.test(entry[0]))) {
    throw new Error("\u65E0\u6CD5\u6838\u5B9E\u6B64\u5DE5\u4F5C\u53F0\u521B\u5EFA\u7684\u5206\u652F\u53CA\u5176\u5386\u53F2\uFF0C\u4F1A\u4FDD\u7559\u5206\u652F\u3002");
  }
  const commits = [...new Set(entries.map((entry) => entry[0]))];
  if (await gitLine(
    repo,
    ["rev-list", "--max-count=1", "--stdin"],
    { input: [...commits, "--not", "--branches", "--tags", "--remotes"].join("\n") + "\n" }
  )) {
    throw new Error("\u5206\u652F\u5386\u53F2\u8FD8\u6709\u65E0\u6CD5\u4ECE\u5176\u4ED6\u5F15\u7528\u627E\u56DE\u7684\u65E7\u63D0\u4EA4\uFF0C\u4F1A\u4FDD\u7559\u5206\u652F\u3002");
  }
  const unmergedCommits = Number(await gitLine(repo, ["rev-list", "--count", retainedCommit + ".." + commit]));
  if (!Number.isSafeInteger(unmergedCommits) || unmergedCommits < 0) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u672A\u5408\u5165\u7684\u63D0\u4EA4\u6570\u91CF\u3002");
  return {
    ref,
    commit,
    retainedRef,
    retainedCommit,
    initialCommit,
    reflog: createHash("sha256").update(log).digest("hex"),
    unmergedCommits
  };
}
async function deleteDismissBranch(repo, proof) {
  const current = await inspectDismissBranch(
    repo,
    proof.ref.slice("refs/heads/".length),
    proof.initialCommit,
    proof.retainedRef.slice("refs/heads/".length)
  );
  if (JSON.stringify(current) !== JSON.stringify(proof)) throw new Error("\u5206\u652F\u63D0\u4EA4\u6216\u5386\u53F2\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u5206\u652F\u3002");
  await gitLine(repo, ["update-ref", "--stdin"], { input: [
    "start",
    "option no-deref",
    "verify " + proof.retainedRef + " " + proof.retainedCommit,
    "option no-deref",
    "delete " + proof.ref + " " + proof.commit,
    "prepare",
    "commit",
    ""
  ].join("\n") });
}
function isAbsent(error) {
  return error?.code === "ENOENT";
}
async function exists(path) {
  return lstat(path).then(() => true, (error) => {
    if (isAbsent(error)) return false;
    throw error;
  });
}
function pathsFor({ allocation, snapshotId, routeKey, cwd }) {
  validateId(snapshotId);
  validateId(routeKey);
  const original = allocation.path;
  const subdirectory = relative(original, cwd);
  if (!allocation.linked || !isAbsolute(original) || resolve(original) !== original || !isAbsolute(cwd) || resolve(cwd) !== cwd || isAbsolute(subdirectory) || subdirectory === ".." || subdirectory.startsWith(".." + sep)) {
    throw new Error("\u7A97\u53E3\u5DE5\u4F5C\u76EE\u5F55\u4E0E\u767B\u8BB0\u7684\u5DE5\u4F5C\u6811\u4E0D\u4E00\u81F4\u3002");
  }
  const parent = dirname(original);
  const recycle = join(parent, ".qask-recycle");
  const snapshot = join(recycle, snapshotId);
  const quarantine = join(snapshot, routeKey);
  return { original, parent, subdirectory, quarantine, directories: [recycle, snapshot, quarantine], repo: allocation.linked.repoRoot };
}
async function privateDirectory(path, device) {
  const stat2 = await lstat(path, { bigint: true });
  if (!stat2.isDirectory() || await realpath(path) !== path || (stat2.mode & 0o022n) !== 0n || process.getuid && stat2.uid !== BigInt(process.getuid()) || device !== void 0 && stat2.dev !== device) {
    throw new Error("\u5DE5\u4F5C\u6811\u6216\u56DE\u6536\u533A\u7684\u76EE\u5F55\u3001\u6743\u9650\u6216\u6587\u4EF6\u7CFB\u7EDF\u5DF2\u53D8\u5316\u3002");
  }
  return stat2;
}
async function inventory(worktree, device, protectInventory) {
  if (process.platform === "linux") {
    for (const line of (await readFile("/proc/self/mountinfo", "utf8")).trimEnd().split("\n")) {
      const mount = line.split(" ")[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
      if (mount === worktree || mount.startsWith(worktree + sep)) throw new Error("\u5DE5\u4F5C\u6811\u5185\u6709\u5176\u4ED6\u6587\u4EF6\u7CFB\u7EDF\u6302\u8F7D\uFF0C\u65E0\u6CD5\u56DE\u6536\u3002");
    }
  }
  const digest = createHash("sha256");
  let bytes = 0;
  let files = 0;
  let entries = 0;
  async function visit(directory2) {
    if (await realpath(directory2) !== directory2) throw new Error("\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    const names = (await readdir(directory2)).sort();
    if (protectInventory && (names.some((name) => name.toLowerCase() === ".git" && (directory2 !== worktree || name !== ".git")) || directory2 !== worktree && names.includes("HEAD") && names.includes("objects") && (names.includes("refs") || names.includes("reftable")))) {
      throw new Error("\u5DE5\u4F5C\u6811\u5185\u5305\u542B\u53E6\u4E00\u4E2A Git \u4ED3\u5E93\u3002");
    }
    for (const name of names) {
      if (directory2 === worktree && name === ".git") continue;
      const path = join(directory2, name);
      const stat2 = await lstat(path, { bigint: true });
      if (++entries > 2e5) throw new Error("\u5DE5\u4F5C\u6811\u6587\u4EF6\u592A\u591A\uFF0C\u6682\u65E0\u6CD5\u786E\u8BA4\u56DE\u6536\u8303\u56F4\u3002");
      if (stat2.dev !== device) throw new Error("\u5DE5\u4F5C\u6811\u5185\u6709\u5176\u4ED6\u6587\u4EF6\u7CFB\u7EDF\u6302\u8F7D\uFF0C\u65E0\u6CD5\u56DE\u6536\u3002");
      if (protectInventory && !stat2.isDirectory() && !stat2.isSymbolicLink() && (!stat2.isFile() || stat2.nlink !== 1n)) {
        throw new Error("\u5DE5\u4F5C\u6811\u5185\u5305\u542B\u7279\u6B8A\u6587\u4EF6\u6216\u786C\u94FE\u63A5\u3002");
      }
      digest.update(JSON.stringify([
        relative(worktree, path),
        ...[stat2.dev, stat2.ino, stat2.mode, stat2.size, stat2.mtimeNs, stat2.ctimeNs].map(String)
      ]) + "\0");
      if (stat2.isDirectory()) await visit(path);
      else {
        files++;
        bytes += Number(stat2.size);
      }
    }
  }
  await visit(worktree);
  return { bytes, files, fingerprint: digest.digest("hex") };
}
async function worktreeMetadata(worktree) {
  const directory2 = await gitLine(worktree, ["rev-parse", "--absolute-git-dir"]);
  const markers = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "BISECT_START",
    "index.lock",
    "locked",
    "config.worktree",
    "info"
  ];
  const [index, headLog, activeOperation] = await Promise.all([
    readFile(join(directory2, "index")),
    gitLine(worktree, ["reflog", "--format=%H", "HEAD"]),
    Promise.all(markers.map((marker) => exists(join(directory2, marker)))).then((results) => results.some(Boolean))
  ]);
  const commits = [...new Set(headLog.split("\n").filter(Boolean))];
  if (commits.some((commit) => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u5DE5\u4F5C\u6811\u7684 Git \u5386\u53F2\u3002");
  const hasUnreferencedCommit = commits.length > 0 && Boolean(await gitLine(
    worktree,
    ["rev-list", "--max-count=1", "--stdin"],
    { input: [...commits, "--not", "--branches", "--tags", "--remotes"].join("\n") + "\n" }
  ));
  return {
    activeOperation,
    hasUnreferencedCommit,
    fingerprint: createHash("sha256").update(index).update(headLog).digest("hex")
  };
}
async function inspectDiscardSafety(worktree) {
  const [ignored, staged] = await Promise.all([
    gitLine(
      worktree,
      ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
      { includeUserConfig: true }
    ),
    gitLine(worktree, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "HEAD", "--"])
  ]);
  return { ignored, staged };
}
async function inspectLinkedRoute(target, quarantinePath) {
  const paths = pathsFor(target);
  if (quarantinePath !== void 0 && quarantinePath !== paths.quarantine) throw new Error("\u56DE\u6536\u533A\u8DEF\u5F84\u4E0E\u767B\u8BB0\u8BB0\u5F55\u4E0D\u4E00\u81F4\u3002");
  const parent = await privateDirectory(paths.parent);
  const worktreePath = quarantinePath ? join(quarantinePath, basename(paths.original)) : paths.original;
  const wrapperPath = quarantinePath ?? worktreePath;
  const cwd = join(worktreePath, paths.subdirectory);
  if (quarantinePath) {
    for (const directory2 of paths.directories) await privateDirectory(directory2, parent.dev);
    const contents2 = await readdir(quarantinePath);
    if (contents2.length !== 1 || contents2[0] !== basename(worktreePath)) throw new Error("\u56DE\u6536\u533A\u5185\u6709\u5176\u4ED6\u6587\u4EF6\uFF0C\u8BF7\u5148\u6838\u5BF9\u3002");
  }
  await privateDirectory(worktreePath, parent.dev);
  await assertReservedNamedWorktree(target.allocation, worktreePath, target.protectSavedChanges);
  if (await realpath(cwd) !== cwd) throw new Error("\u7A97\u53E3\u5DE5\u4F5C\u76EE\u5F55\u5DF2\u53D8\u5316\u3002");
  const [source, contents, uniqueEntries, metadata, discardSafety] = await Promise.all([
    inspectSnapshotSource(cwd, { includeUntracked: "all" }),
    inventory(worktreePath, parent.dev, target.discardSavedChanges || target.protectSavedChanges),
    // Without exclude rules this also lists ignored files. --directory includes empty directories.
    gitLine(worktreePath, ["ls-files", "--others", "--directory", "-z"]),
    worktreeMetadata(worktreePath),
    target.discardSavedChanges ? inspectDiscardSafety(worktreePath) : void 0
  ]);
  if (source.repoRoot !== worktreePath) throw new Error("\u7A97\u53E3\u76EE\u5F55\u5DF2\u5207\u6362\u5230\u5176\u4ED6 Git \u5DE5\u4F5C\u6811\u3002");
  const dirty = source.dirty || Boolean(uniqueEntries);
  const purgeBlockedReason = dirty && !target.discardSavedChanges ? "\u5DE5\u4F5C\u6811\u542B\u6709\u672A\u63D0\u4EA4\u3001\u672A\u8DDF\u8E2A\u6216\u5FFD\u7565\u7684\u6587\u4EF6\uFF0C\u8BF7\u6062\u590D\u540E\u5904\u7406\u3002" : discardSafety?.ignored ? "\u5DE5\u4F5C\u6811\u542B\u6709 Git \u5FFD\u7565\u7684\u6587\u4EF6\uFF0C\u5DF2\u4FDD\u7559\u3002" : discardSafety?.staged ? "\u5DE5\u4F5C\u6811\u542B\u6709\u6682\u5B58\u7684\u6539\u52A8\uFF0C\u5DF2\u4FDD\u7559\u3002" : metadata.activeOperation ? "\u5DE5\u4F5C\u6811\u5B58\u5728 Git \u64CD\u4F5C\u6216\u672C\u5730\u914D\u7F6E\uFF0C\u8BF7\u6062\u590D\u540E\u5904\u7406\u3002" : metadata.hasUnreferencedCommit ? "\u5DE5\u4F5C\u6811\u5386\u53F2\u91CC\u6709\u5206\u652F\u6216\u6807\u7B7E\u672A\u4FDD\u7559\u7684\u63D0\u4EA4\uFF0C\u8BF7\u6062\u590D\u540E\u5904\u7406\u3002" : void 0;
  const fingerprint = createHash("sha256").update(JSON.stringify([
    target.snapshotId,
    target.routeKey,
    worktreePath,
    String(parent.dev),
    String(parent.ino),
    source.fingerprint,
    source.contentFingerprint,
    contents.fingerprint,
    uniqueEntries,
    metadata,
    ...discardSafety ? [discardSafety] : []
  ])).digest("hex");
  const preview = {
    snapshotId: target.snapshotId,
    routeKey: target.routeKey,
    wrapperPath,
    worktreePath,
    cwd,
    bytes: contents.bytes,
    files: contents.files,
    dirty,
    fingerprint,
    purgeBlockedReason
  };
  return quarantinePath ? { ...preview, quarantinePath } : preview;
}
async function findQuarantinedLinkedRoute(target) {
  const paths = pathsFor(target);
  if (!await exists(paths.quarantine)) return void 0;
  const parent = await privateDirectory(paths.parent);
  for (const directory2 of paths.directories) await privateDirectory(directory2, parent.dev);
  if (!await exists(join(paths.quarantine, basename(paths.original)))) return void 0;
  if (await exists(paths.original)) throw new Error("\u539F\u5DE5\u4F5C\u6811\u548C\u56DE\u6536\u533A\u540C\u65F6\u5B58\u5728\uFF0C\u8BF7\u5148\u6838\u5BF9\u76EE\u5F55\u3002");
  return inspectLinkedRoute(target, paths.quarantine);
}
async function authorize(inspect, guard) {
  const preview = await inspect();
  if (preview.fingerprint !== guard.expectedFingerprint) throw new Error("\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
  await guard.beforeWrite(preview);
  await assertManagedRouteUnused(preview.wrapperPath);
  const confirmed = await inspect();
  if (confirmed.fingerprint !== guard.expectedFingerprint) throw new Error("\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
  return confirmed;
}
async function cleanupLinkedRoute(target, guard) {
  const paths = pathsFor(target);
  await authorize(() => inspectLinkedRoute(target), guard);
  const parent = await privateDirectory(paths.parent);
  for (const directory2 of paths.directories) {
    await mkdir(directory2, { mode: 448 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    await privateDirectory(directory2, parent.dev);
  }
  if ((await readdir(paths.quarantine)).length) throw new Error("\u56DE\u6536\u533A\u8DEF\u5F84\u5DF2\u5B58\u5728\u5185\u5BB9\uFF0C\u8BF7\u5148\u6838\u5BF9\u3002");
  const destination = join(paths.quarantine, basename(paths.original));
  if (await exists(destination)) throw new Error("\u56DE\u6536\u533A\u5DE5\u4F5C\u6811\u4F4D\u7F6E\u5DF2\u88AB\u5360\u7528\u3002");
  await assertReservedNamedWorktree(target.allocation, paths.original, target.protectSavedChanges);
  await gitLine(paths.repo, ["worktree", "move", "--", paths.original, destination]);
  return inspectLinkedRoute(target, paths.quarantine);
}
async function restoreLinkedRoute(target, quarantinePath, guard) {
  const paths = pathsFor(target);
  const preview = await authorize(() => inspectLinkedRoute(target, quarantinePath), guard);
  if (await exists(paths.original)) throw new Error("\u539F\u5DE5\u4F5C\u6811\u4F4D\u7F6E\u5DF2\u88AB\u5360\u7528\uFF0C\u65E0\u6CD5\u6062\u590D\u3002");
  await gitLine(paths.repo, ["worktree", "move", "--", preview.worktreePath, paths.parent]);
  await rmdir(quarantinePath).catch(() => void 0);
  return inspectLinkedRoute(target);
}
async function removeWorktree(target, guard, quarantinePath) {
  const paths = pathsFor(target);
  const inspect = async () => {
    const preview2 = await inspectLinkedRoute(target, quarantinePath);
    if (preview2.purgeBlockedReason) throw new Error(preview2.purgeBlockedReason);
    return preview2;
  };
  const preview = await authorize(inspect, guard);
  const args = target.discardSavedChanges && preview.dirty ? ["--force"] : [];
  await gitLine(paths.repo, ["worktree", "remove", ...args, "--", preview.worktreePath]);
  const registered = await gitLine(paths.repo, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true });
  if (await exists(preview.worktreePath) || registered.split("\0").includes("worktree " + preview.worktreePath)) {
    throw new Error("Git \u672A\u786E\u8BA4\u5DF2\u79FB\u9664\u5DE5\u4F5C\u6811\u3002");
  }
  return preview;
}
async function removeLinkedRoute(target, guard) {
  return removeWorktree(target, guard);
}
async function purgeLinkedRoute(target, quarantinePath, guard) {
  const preview = await removeWorktree(target, guard, quarantinePath);
  await rmdir(quarantinePath).catch(() => void 0);
  return { ...preview, quarantinePath };
}

// ../workbench-core/src/session-removal.ts
function referencedByOtherWorkbench(db, runId, id) {
  return db.runs.some((other) => other.id !== runId && (runReferencesSession(other, id) || other.workbenchDeletion?.some((job) => job.sessionId === id) || other.taskAdoption?.cleanup?.items.some((item) => item.sessionRevisions.some((session) => session.sessionId === id)))) || Object.entries(db.continuations).some(([taskId, item]) => item.runId !== runId && (taskId === id || item.sessionId === id));
}
function exclusiveWorkbenchMembers(db, run) {
  return workbenchMembers(run, /* @__PURE__ */ new Set()).filter((member) => member.createdByWorkbench && !member.unavailable && member.sessionId !== run.mainline?.sessionId && member.sessionId !== run.taskId && !referencedByOtherWorkbench(db, run.id, member.sessionId)).map((member) => member.sessionId).sort();
}
function workbenchDeletionScope(db, run) {
  const unsettledCleanup = run.routes.some((route) => !route.purgedAt && (!route.quarantinePath && Boolean(route.cleanedAt || route.cleanupArchivedSessionIds) || Boolean(route.purgeIntent))) || run.retainedWorktrees?.some((worktree) => !worktree.purgedAt && (worktree.recyclePending || worktree.purgeIntent || !worktree.quarantinePath && worktree.cleanupArchivedSessionIds?.length));
  if (unsettledCleanup) {
    throw new ComparisonError("busy", "\u7EC4\u5408\u7684\u5DE5\u4F5C\u6811\u64CD\u4F5C\u5C1A\u672A\u5B8C\u6210\u3002\u8BF7\u6253\u5F00\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6838\u5BF9\u540E\uFF0C\u518D\u5220\u9664\u7EC4\u5408\u3002", 409);
  }
  if (["preparing", "waiting_source"].includes(run.phase) || run.applicationIntent || run.taskAdoption && (!run.taskAdoption.confirmedAt || run.taskAdoption.cleanup && !run.taskAdoption.cleanup.completedAt) || run.merges?.some((merge) => merge.status !== "applied") || run.integrationIntents?.length || run.routes.some((route) => route.pendingWorkspace || route.workspaceTransition || route.purgeIntent || route.directDeleteIntent || route.implementationPreparation)) {
    throw new ComparisonError("busy", "\u5DE5\u4F5C\u53F0\u6B63\u5728\u51C6\u5907\u3001\u91C7\u7EB3\u7ED3\u679C\u6216\u4FEE\u6539\u5DE5\u4F5C\u533A\u3002\u64CD\u4F5C\u7ED3\u675F\u540E\u53EF\u4EE5\u5220\u9664\u7EC4\u5408\u4F1A\u8BDD\u3002", 409);
  }
  const exclusive = /* @__PURE__ */ new Set();
  const preserved = new Set(run.entry === "standalone" ? [] : [run.sourceSessionId, run.taskId]);
  if (run.mainline) preserved.add(run.mainline.sessionId);
  for (const route of run.routes) {
    const attempts = [route, ...route.priorAttempts ?? []];
    for (const attempt of attempts) {
      const owned = !route.detachedAt && isWorkbenchRouteSession(route, attempt.sessionId);
      (owned ? exclusive : preserved).add(attempt.sessionId);
    }
    for (const worktree of run.retainedWorktrees ?? []) {
      if (worktree.routeId === route.id && !route.detachedAt && isWorkbenchRouteSession(route, worktree.sessionId)) {
        exclusive.add(worktree.sessionId);
      }
    }
  }
  const isShared = (id) => preserved.has(id) || referencedByOtherWorkbench(db, run.id, id);
  for (const id of exclusive) {
    if (!isShared(id)) continue;
    exclusive.delete(id);
    preserved.add(id);
  }
  const directories = /* @__PURE__ */ new Set([run.sourceCwd]);
  for (const worktree of run.retainedWorktrees ?? []) if (!worktree.purgedAt) directories.add(worktree.path);
  for (const route of run.routes) {
    for (const path of [
      ...sessionWorkDirectories(run, route.sessionId),
      ...(route.priorAttempts ?? []).map((attempt) => attempt.cwd)
    ]) {
      if (path) directories.add(path);
    }
  }
  const managedBranches = [...new Set([
    ...run.routes.filter((route) => !route.purgedBranchRemoved).map((route) => route.allocatedWorktree),
    ...run.retainedWorktrees?.filter((worktree) => !worktree.purgedBranchRemoved).map((worktree) => worktree.allocation) ?? []
  ].flatMap((allocation) => allocation?.linked?.ready && allocation.createdBranch === allocation.branch ? [allocation.branch] : []))].sort();
  const { title, generatedTitle } = workbenchGroup(run, workbenchMembers(run, /* @__PURE__ */ new Set()));
  return {
    title,
    generatedTitle,
    sessionIds: [...exclusive].sort(),
    preservedSessionIds: [...preserved],
    directories: [...directories].filter(Boolean),
    confirmedSessions: run.workbenchDeletion ?? [],
    managedBranches,
    isShared
  };
}
function removeWorkbenchConversation(db, runId, sessionIds) {
  db.runs = db.runs.filter((run) => run.id !== runId);
  for (const run of db.runs) {
    if (run.parentRunId === runId) run.parentRunId = void 0;
    if (run.applicationIntent?.previousContinuation?.runId === runId) run.applicationIntent.previousContinuation = void 0;
    for (const selection of [run.selection, ...run.selectionHistory ?? []]) {
      if (selection?.priorDecision?.runId === runId) selection.priorDecision = void 0;
    }
  }
  for (const [taskId, continuation] of Object.entries(db.continuations)) {
    if (continuation.runId === runId) delete db.continuations[taskId];
  }
  for (const slots of Object.values(db.layoutModelRevisions ?? {})) {
    for (const revision of slots ?? []) if (revision?.sessionId && sessionIds.has(revision.sessionId)) {
      revision.sessionId = void 0;
      revision.seq = void 0;
    }
  }
}
function runReferencesSession(run, sessionId) {
  return run.sourceSessionId === sessionId || run.taskId === sessionId || run.mainline?.sessionId === sessionId || Boolean(run.mainline?.children.some((child) => child.sessionId === sessionId || child.parentSessionId === sessionId)) || Boolean(run.waitingChildren?.some((child) => child.sessionId === sessionId || child.parentSessionId === sessionId)) || Boolean(run.retainedWorktrees?.some((worktree) => worktree.sessionId === sessionId || worktree.cleanupArchivedSessionIds?.includes(sessionId))) || run.routes.some((route) => route.sessionId === sessionId || route.cleanupArchivedSessionIds?.includes(sessionId) || [route.implementationPreparation, ...route.implementationPreparationHistory ?? []].some((preparation) => preparation && (preparation.fromSessionId === sessionId || `session-comparison-${route.id}-${preparation.attempt}` === sessionId)) || route.priorAttempts?.some((attempt) => attempt.sessionId === sessionId)) || [run.selection, ...run.selectionHistory ?? []].some((selection) => selection?.sessionId === sessionId || selection?.priorSessionId === sessionId) || run.applicationIntent?.previousContinuation?.sessionId === sessionId;
}
function sessionWorkDirectories(run, sessionId) {
  const directories = [];
  if (run.sourceSessionId === sessionId) directories.push(run.sourceCwd);
  if (run.mainline?.sessionId === sessionId) directories.push(run.mainline.cwd);
  for (const worktree of run.retainedWorktrees ?? []) {
    if (worktree.sessionId === sessionId && !worktree.purgedAt) directories.push(worktree.path, worktree.quarantinePath);
  }
  for (const route of run.routes) {
    if (route.sessionId === sessionId) {
      directories.push(
        route.cwd,
        route.repoRoot,
        route.allocatedWorktree?.path,
        route.pendingWorkspace?.allocated?.path,
        route.workspaceTransition?.allocated?.path,
        route.implementationPreparation?.allocated?.path,
        route.quarantinePath,
        ...route.previousManagedWorktrees ?? []
      );
      directories.push(...(route.implementationPreparationHistory ?? []).map((preparation) => preparation.allocated?.path));
    }
    for (const preparation of [route.implementationPreparation, ...route.implementationPreparationHistory ?? []]) {
      if (preparation && (preparation.fromSessionId === sessionId || `session-comparison-${route.id}-${preparation.attempt}` === sessionId)) {
        directories.push(preparation.allocated?.path);
      }
    }
    for (const attempt of route.priorAttempts ?? []) if (attempt.sessionId === sessionId) directories.push(attempt.cwd);
  }
  return directories.filter((path) => Boolean(path));
}
function removeSessionFromComparisons(db, sessionId) {
  const touched = [];
  const removedRuns = /* @__PURE__ */ new Set();
  const removedResults = /* @__PURE__ */ new Set();
  const restoredFromSession = /* @__PURE__ */ new Set();
  const removedDecisions = /* @__PURE__ */ new Map();
  const recordResults = (results) => {
    for (const result of results) if (result) removedResults.add(result.id);
  };
  for (const run of db.runs) {
    if (!runReferencesSession(run, sessionId)) continue;
    touched.push(run.id);
    const removedRoutes = new Set(run.routes.filter((route) => route.sessionId === sessionId).map((route) => route.id));
    const removeMainline = run.sourceSessionId === sessionId || run.mainline?.sessionId === sessionId;
    if (removeMainline) {
      if (run.restoration) restoredFromSession.add(run.id);
      removedRoutes.add("mainline");
      recordResults([run.mainline?.result, ...run.mainline?.results ?? []]);
      run.mainline = void 0;
    } else if (run.mainline) {
      run.mainline.children = run.mainline.children.filter((child) => child.sessionId !== sessionId && child.parentSessionId !== sessionId);
    }
    run.waitingChildren = run.waitingChildren?.filter((child) => child.sessionId !== sessionId && child.parentSessionId !== sessionId);
    const removeSelection = (selection) => {
      if (!removedRoutes.has(selection.routeId) && selection.sessionId !== sessionId) {
        if (selection.priorSessionId === sessionId) {
          selection.priorSessionId = selection.sessionId ?? run.routes.find((route) => route.id === selection.routeId)?.sessionId ?? run.sourceSessionId;
          selection.priorDecision = void 0;
        }
        return false;
      }
      const decisions = removedDecisions.get(run.id) ?? /* @__PURE__ */ new Set();
      decisions.add(selection.decisionId ?? selection.selectedAt);
      removedDecisions.set(run.id, decisions);
      return true;
    };
    if (run.selection && removeSelection(run.selection)) run.selection = void 0;
    run.selectionHistory = run.selectionHistory?.filter((selection) => !removeSelection(selection));
    if (run.appliedResult && (removeMainline || removedRoutes.has(run.appliedResult.routeId))) run.appliedResult = void 0;
    if (run.applicationIntent && (removeMainline || removedRoutes.has(run.applicationIntent.routeId))) {
      run.applicationIntent = void 0;
    } else if (run.applicationIntent?.previousContinuation?.sessionId === sessionId) {
      run.applicationIntent.previousContinuation = void 0;
    }
    for (const route of run.routes) {
      if (route.sessionId === sessionId) {
        recordResults([route.result, ...route.dispatches.map((dispatch) => dispatch.result)]);
      }
      for (const attempt of route.priorAttempts ?? []) {
        if (attempt.sessionId !== sessionId && route.sessionId !== sessionId) continue;
        recordResults([attempt.result, ...(attempt.dispatches ?? []).map((dispatch) => dispatch.result)]);
      }
      route.priorAttempts = route.priorAttempts?.filter((attempt) => attempt.sessionId !== sessionId);
      route.implementationPreparationHistory = route.implementationPreparationHistory?.filter((preparation) => `session-comparison-${route.id}-${preparation.attempt}` !== sessionId && preparation.fromSessionId !== sessionId);
      if (route.implementationPreparation && `session-comparison-${route.id}-${route.implementationPreparation.attempt}` === sessionId) {
        route.implementationPreparation = void 0;
      }
      route.cleanupArchivedSessionIds = route.cleanupArchivedSessionIds?.filter((id) => id !== sessionId);
    }
    run.routes = run.routes.filter((route) => route.sessionId !== sessionId && !(removeMainline && route.id === "mainline"));
    if (run.workbenchStandaloneSessionIds?.includes(sessionId)) {
      run.workbenchStandaloneSessionIds = run.workbenchStandaloneSessionIds.filter((id) => id !== sessionId);
    }
    run.broadcasts = run.broadcasts?.flatMap((batch) => {
      const routeIds = batch.routeIds.filter((id) => !removedRoutes.has(id));
      return routeIds.length ? [{ ...batch, routeIds, ...removeMainline ? { mainlineResultId: void 0 } : {} }] : [];
    });
    if (!run.routes.length && !run.mainline && !hasRetainedWorktrees(run)) {
      removedRuns.add(run.id);
      continue;
    }
    if (run.sourceSessionId === sessionId) {
      run.entry = "standalone";
      run.sourceSessionId = `standalone-${run.id}`;
      run.taskId = run.sourceSessionId;
      run.trigger = "manual";
      run.triggerKey = void 0;
      run.sourceToolCallId = void 0;
      run.sourceTurnStartSeq = void 0;
      run.sourceRequestSeq = void 0;
      run.workbenchSourceSeq = void 0;
      run.waitingChildren = void 0;
      run.waitReason = void 0;
      run.workbenchName = void 0;
      run.question = "";
      run.attachments = [];
    }
    if (run.taskId === sessionId) run.taskId = run.sourceSessionId;
    if (removedRoutes.size) {
      run.layout = void 0;
      run.conversationStarted = void 0;
    }
  }
  db.runs = db.runs.filter((run) => !removedRuns.has(run.id));
  for (const run of db.runs) {
    if (run.parentRunId && removedRuns.has(run.parentRunId)) run.parentRunId = void 0;
    const dropRestored = restoredFromSession.has(run.id) || run.restoration !== void 0 && removedResults.has(run.restoration.resultId);
    if (dropRestored) {
      run.restoration = void 0;
      run.question = "";
      run.conversationStarted = void 0;
      if (!touched.includes(run.id)) touched.push(run.id);
    }
    const scrubResult = (result) => {
      if (!result?.tests?.some((test) => test.provenance?.sessionId === sessionId)) return;
      result.tests = result.tests.filter((test) => test.provenance?.sessionId !== sessionId);
    };
    scrubResult(run.mainline?.result);
    for (const result of run.mainline?.results ?? []) scrubResult(result);
    for (const route of run.routes) {
      for (const attempt of [route, ...route.priorAttempts ?? []]) {
        const copied = attempt.restoredResult;
        if (copied && (dropRestored || removedResults.has(copied.id))) {
          attempt.restoredResult = void 0;
          if (attempt.result?.id === copied.id) attempt.result = void 0;
          if (run.selection?.resultId === copied.id) run.selection = void 0;
          run.selectionHistory = run.selectionHistory?.filter((selection) => selection.resultId !== copied.id);
        }
        scrubResult(attempt.result);
        scrubResult(attempt.restoredResult);
        for (const dispatch of attempt.dispatches ?? []) scrubResult(dispatch.result);
      }
    }
    for (const selection of [run.selection, ...run.selectionHistory ?? []]) {
      const prior = selection?.priorDecision;
      if (selection && prior && (removedRuns.has(prior.runId) || removedDecisions.get(prior.runId)?.has(prior.decisionId))) {
        selection.priorDecision = void 0;
      }
    }
  }
  for (const [taskId, continuation] of Object.entries(db.continuations)) {
    const run = db.runs.find((candidate) => candidate.id === continuation.runId);
    if (taskId === sessionId || continuation.sessionId === sessionId || !run || touched.includes(run.id) && (!run.selection || run.taskId !== taskId)) {
      delete db.continuations[taskId];
    }
  }
  for (const slots of Object.values(db.layoutModelRevisions ?? {})) {
    for (const revision of slots ?? []) if (revision?.sessionId === sessionId) {
      revision.sessionId = void 0;
      revision.seq = void 0;
    }
  }
  return touched;
}

// ../workbench-core/src/git-worktree-removal.ts
import { createHash as createHash3 } from "node:crypto";
import { lstat as lstat3, readFile as readFile2, readdir as readdir2, realpath as realpath3 } from "node:fs/promises";
import { dirname as dirname2, isAbsolute as isAbsolute2, join as join2, relative as relative2, resolve as resolve2, sep as sep2 } from "node:path";

// ../workbench-core/src/worktree-identity.ts
import { createHash as createHash2 } from "node:crypto";
import { lstat as lstat2, realpath as realpath2 } from "node:fs/promises";
function durableWorktreeDirectoryIdentity(info) {
  if (info.isDirectory() && info.ino > 0n && info.birthtimeNs > 0n) {
    return `worktree-directory-v1:${info.ino}:${info.birthtimeNs}`;
  }
}
async function readWorktreeRepositoryEvidence(cwd) {
  const commonPath = await realpath2(await gitLine(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  const info = await lstat2(commonPath, { bigint: true });
  if (!info.isDirectory()) throw new Error("\u65E0\u6CD5\u786E\u8BA4 Git \u516C\u5171\u76EE\u5F55");
  const device = String(info.dev);
  const inode = String(info.ino);
  const legacyIdentity = (device2) => createHash2("sha256").update(JSON.stringify([commonPath, device2, inode])).digest("hex");
  const directoryIdentity = durableWorktreeDirectoryIdentity(info);
  const durableIdentity = directoryIdentity === void 0 ? void 0 : "git-common-v1:" + createHash2("sha256").update(JSON.stringify([commonPath, directoryIdentity])).digest("hex");
  return { commonPath, device, identity: legacyIdentity(device), durableIdentity, legacyIdentity };
}
function legacyWorktreeIdentity(identity) {
  const parts = /^(0|[1-9]\d{0,19}):([1-9]\d{0,19})$/.exec(identity ?? "");
  if (parts && parts[0] === identity) return { device: parts[1], inode: parts[2] };
}
function legacyWorktreeDevice(savedDirectoryIdentity, observedDirectoryIdentity) {
  const saved = legacyWorktreeIdentity(savedDirectoryIdentity);
  if (!saved || observedDirectoryIdentity !== void 0 && legacyWorktreeIdentity(observedDirectoryIdentity)?.inode !== saved.inode) {
    return void 0;
  }
  return saved.device;
}
function matchesRenumberedWorktreeDirectory(evidence, savedRepositoryIdentity, savedDirectoryIdentity, observedDirectoryIdentity) {
  const savedDevice = legacyWorktreeDevice(savedDirectoryIdentity, observedDirectoryIdentity);
  return savedDevice !== void 0 && savedDevice !== evidence.device && legacyWorktreeDevice(observedDirectoryIdentity) === evidence.device && evidence.legacyIdentity(savedDevice) === savedRepositoryIdentity;
}
function matchesReleasedWorktreeRepository(evidence, stored) {
  if (stored.durableRepositoryIdentity !== void 0) return evidence.durableIdentity === stored.durableRepositoryIdentity;
  if (evidence.identity === stored.repositoryIdentity) return true;
  const savedDevice = legacyWorktreeDevice(stored.directoryIdentity);
  return savedDevice !== void 0 && evidence.legacyIdentity(savedDevice) === stored.repositoryIdentity;
}

// ../workbench-core/src/git-worktree-removal.ts
var commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
var checkoutChecks = [
  "-c",
  "core.filemode=true",
  "-c",
  "core.ignoreStat=false",
  "-c",
  "core.trustctime=true",
  "-c",
  "core.checkStat=default",
  "-c",
  "status.showUntrackedFiles=all"
];
var activeMarkers = [
  "MERGE_HEAD",
  "MERGE_AUTOSTASH",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "REBASE_HEAD",
  "AUTO_MERGE",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
  "BISECT_START",
  "index.lock",
  "locked",
  "config.worktree",
  "info"
];
function contains(root, path) {
  const offset = relative2(root, path);
  return !isAbsolute2(offset) && offset !== ".." && !offset.startsWith(".." + sep2);
}
async function statIfPresent(path) {
  try {
    return await lstat3(path, { bigint: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
async function hasLocalRefs(path) {
  const stat2 = await statIfPresent(path);
  if (!stat2) return false;
  if (!stat2.isDirectory()) return true;
  for (const name of await readdir2(path)) {
    if (await hasLocalRefs(join2(path, name))) return true;
  }
  return false;
}
async function readLocalGitHeads(gitDir) {
  const reads = await Promise.all(["ORIG_HEAD", "FETCH_HEAD"].map(async (name) => {
    const path = join2(gitDir, name);
    const stat2 = await statIfPresent(path);
    if (!stat2) return [];
    if (!stat2.isFile() || stat2.size > 1024n * 1024n) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u6B64\u5DE5\u4F5C\u6811\u72EC\u6709\u7684 Git \u8BB0\u5F55\u3002");
    return (await readFile2(path, "utf8")).split("\n").filter(Boolean).map((line) => line.split("	", 1)[0]);
  }));
  return reads.flat();
}
async function registeredCheckouts(root) {
  const raw = await runGit(root, ["worktree", "list", "--porcelain", "-z"], liveCheckoutOptions);
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  return decoded.split("\0\0").flatMap((entry) => {
    const fields = entry.split("\0");
    const field = (prefix) => fields.find((value) => value.startsWith(prefix))?.slice(prefix.length);
    const path = field("worktree ");
    if (path === void 0) return [];
    return [{
      path,
      head: field("HEAD "),
      ref: field("branch "),
      bare: fields.includes("bare"),
      locked: fields.some((value) => value === "locked" || value.startsWith("locked ")),
      prunable: fields.some((value) => value === "prunable" || value.startsWith("prunable "))
    }];
  });
}
function independentCheckout(path, primary, project) {
  return isAbsolute2(path) && resolve2(path) === path && !contains(path, primary) && !contains(path, project) && !path.split(sep2).includes(".qask-recycle");
}
async function gitWorktreeChooserEntries(project) {
  const entries = await registeredCheckouts(project);
  const paths = await Promise.all(entries.map((tree) => realpath3(tree.path).catch(() => void 0)));
  const primary = paths[0] ?? entries[0]?.path;
  const worktrees = [];
  const removalPaths = /* @__PURE__ */ new Set();
  for (const [index, tree] of entries.entries()) {
    const path = paths[index];
    if (!path) continue;
    if (!tree.bare && !tree.prunable && !path.split(sep2).includes(".qask-recycle")) {
      const branch = tree.ref?.startsWith("refs/heads/") ? tree.ref.slice("refs/heads/".length) : "";
      worktrees.push({ path, branch });
    }
    if (index > 0 && primary && path === tree.path && independentCheckout(path, primary, project)) {
      removalPaths.add(path);
    }
  }
  return { worktrees, removalPaths };
}
async function gitWorktreeRemovalTargets(projectDirectory, matches = (_path) => true) {
  const project = await gitWorktreeRoot(projectDirectory);
  const [primary, ...trees] = await registeredCheckouts(project);
  if (!primary) return [];
  const primaryPath = await realpath3(primary.path).catch(() => primary.path);
  const targets = await Promise.all(trees.filter((tree) => matches(tree.path)).map(async (tree) => independentCheckout(tree.path, primaryPath, project) && await realpath3(tree.path).catch(() => void 0) === tree.path ? { path: tree.path, branch: tree.ref?.slice("refs/heads/".length) } : void 0));
  return targets.filter((target) => target !== void 0);
}
async function directory(path, allowSticky = false) {
  const stat2 = await lstat3(path, { bigint: true });
  if (!stat2.isDirectory() || await realpath3(path) !== path || (stat2.mode & 0o022n) !== 0n && !(allowSticky && (stat2.mode & 0o1000n) !== 0n)) {
    throw new Error("\u65E0\u6CD5\u5B89\u5168\u6838\u5BF9\u5DE5\u4F5C\u6811\u76EE\u5F55\u7684\u4F4D\u7F6E\u6216\u6743\u9650\u3002");
  }
  return stat2;
}
async function inventory2(root, device) {
  if (process.platform === "linux") {
    const mounts = (await readFile2("/proc/self/mountinfo", "utf8")).trimEnd().split("\n");
    if (mounts.some((line) => contains(root, line.split(" ")[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)))))) {
      throw new Error("\u5DE5\u4F5C\u6811\u4E2D\u6709\u5176\u4ED6\u6587\u4EF6\u7CFB\u7EDF\u6302\u8F7D\u3002");
    }
  }
  const digest = createHash3("sha256");
  let bytes = 0;
  let files = 0;
  let entries = 0;
  async function visit(path) {
    if (await realpath3(path) !== path) throw new Error("\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    const names = (await readdir2(path)).sort();
    if (path !== root && (names.some((name) => name.toLowerCase() === ".git") || names.includes("HEAD") && names.includes("objects") && (names.includes("refs") || names.includes("reftable")))) {
      throw new Error("\u5DE5\u4F5C\u6811\u4E2D\u5305\u542B\u53E6\u4E00\u4E2A Git \u4ED3\u5E93\u3002");
    }
    for (const name of names) {
      if (path === root && name === ".git") continue;
      const entry = join2(path, name);
      const stat2 = await lstat3(entry, { bigint: true });
      if (++entries > 2e5) throw new Error("\u5DE5\u4F5C\u6811\u6587\u4EF6\u592A\u591A\uFF0C\u6682\u65E0\u6CD5\u6838\u5BF9\u5220\u9664\u8303\u56F4\u3002");
      if (stat2.dev !== device) throw new Error("\u5DE5\u4F5C\u6811\u4E2D\u6709\u5176\u4ED6\u6587\u4EF6\u7CFB\u7EDF\u6302\u8F7D\u3002");
      if (!stat2.isDirectory() && !stat2.isSymbolicLink() && (!stat2.isFile() || stat2.nlink !== 1n)) {
        throw new Error("\u5DE5\u4F5C\u6811\u4E2D\u542B\u6709\u7279\u6B8A\u6587\u4EF6\u6216\u786C\u94FE\u63A5\u3002");
      }
      digest.update(JSON.stringify([
        relative2(root, entry),
        ...[stat2.dev, stat2.ino, stat2.mode, stat2.size, stat2.mtimeNs, stat2.ctimeNs].map(String)
      ]) + "\0");
      if (stat2.isDirectory()) await visit(entry);
      else {
        files++;
        bytes += Number(stat2.size);
      }
    }
  }
  await visit(root);
  return { bytes, files, inventoryHash: digest.digest("hex") };
}
async function inspectCheckoutGitState(projectDirectory, path) {
  const project = await gitWorktreeRoot(projectDirectory);
  const [primary, ...trees] = await registeredCheckouts(project);
  const primaryPath = primary && await realpath3(primary.path).catch(() => primary.path);
  const found = trees.filter((tree2) => tree2.path === path);
  if (!primaryPath || !independentCheckout(path, primaryPath, project) || found.length !== 1) {
    throw new Error("\u6B64\u76EE\u5F55\u4E0D\u662F\u53EF\u5220\u9664\u7684\u72EC\u7ACB Git \u5DE5\u4F5C\u6811\u3002");
  }
  const [tree] = found;
  if (tree.locked) throw new Error("\u6B64\u5DE5\u4F5C\u6811\u5DF2\u88AB Git \u9501\u5B9A\uFF0C\u8BF7\u5148\u89E3\u9501\u3002");
  if (tree.prunable) throw new Error("Git \u7684\u5DE5\u4F5C\u6811\u767B\u8BB0\u4E0E\u76EE\u5F55\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u5148\u4FEE\u590D\u3002");
  if (!tree.head || !commitId.test(tree.head)) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u5DE5\u4F5C\u6811\u7684 Git \u63D0\u4EA4\u3002");
  const [stat2, parent, gitFile, commonPath, checkoutCommonPath, gitDir, head] = await Promise.all([
    directory(path),
    directory(dirname2(path), true),
    lstat3(join2(path, ".git")),
    runGitText(project, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    runGitText(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    runGitText(path, ["rev-parse", "--absolute-git-dir"]),
    runGitText(path, ["rev-parse", "--verify", "HEAD^{commit}"])
  ]);
  const common = await realpath3(commonPath);
  if (!gitFile.isFile() || gitDir !== await realpath3(gitDir) || await realpath3(checkoutCommonPath) !== common || dirname2(gitDir) !== join2(common, "worktrees") || contains(path, common) || await gitWorktreeRoot(path) !== path || head !== tree.head) {
    throw new Error("Git \u5DE5\u4F5C\u6811\u3001\u76EE\u5F55\u6216\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
  }
  const [commonStat, gitStat, backlink, markers, localRefs, indexProof, filters, index, headLog, localHeads] = await Promise.all([
    lstat3(common, { bigint: true }),
    directory(gitDir),
    readFile2(join2(gitDir, "gitdir"), "utf8"),
    Promise.all(activeMarkers.map((marker) => statIfPresent(join2(gitDir, marker)))),
    hasLocalRefs(join2(gitDir, "refs")),
    runGitText(path, ["ls-files", "-v", "--stage", "-z"]),
    withoutCheckoutFilters(path),
    readFile2(join2(gitDir, "index")),
    runGitText(path, ["reflog", "--format=%H", "HEAD"]),
    readLocalGitHeads(gitDir)
  ]);
  if (!commonStat.isDirectory() || await realpath3(resolve2(gitDir, backlink.replace(/\n$/, ""))) !== join2(path, ".git")) {
    throw new Error("Git \u5DE5\u4F5C\u6811\u767B\u8BB0\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
  }
  if (markers.some(Boolean)) throw new Error("\u5DE5\u4F5C\u6811\u6709\u8FDB\u884C\u4E2D\u7684 Git \u64CD\u4F5C\u6216\u72EC\u7ACB Git \u914D\u7F6E\u3002");
  if (localRefs || await runGitText(path, ["for-each-ref", "--format=%(refname)", "refs/bisect/", "refs/rewritten/", "refs/worktree/"])) {
    throw new Error("\u6B64\u5DE5\u4F5C\u6811\u6709\u72EC\u7ACB\u7684 Git \u5F15\u7528\uFF0C\u8BF7\u5148\u4FDD\u7559\u3002");
  }
  if (indexProof.split("\0").filter(Boolean).some((entry) => !/^H (?:100644|100755|120000) [a-f0-9]+ 0\t/.test(entry))) {
    throw new Error("\u5DE5\u4F5C\u6811\u542B\u6709\u5B50\u6A21\u5757\u3001\u51B2\u7A81\u6216\u7279\u6B8A Git \u7D22\u5F15\u6761\u76EE\uFF0C\u65E0\u6CD5\u5B89\u5168\u5220\u9664\u3002");
  }
  if (tree.ref) {
    const ref = await runGitText(path, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "--", tree.ref]);
    if (!tree.ref.startsWith("refs/heads/") || !ref.split("\n").includes(`${tree.ref}\0${head}\0`) || await runGitText(path, ["symbolic-ref", "--quiet", "--no-recurse", "HEAD"]) !== tree.ref) {
      throw new Error("\u65E0\u6CD5\u6838\u5BF9\u4FDD\u7559\u5DE5\u4F5C\u6811\u63D0\u4EA4\u7684\u672C\u5730\u5206\u652F\u3002");
    }
  }
  const commits = [.../* @__PURE__ */ new Set([head, ...headLog.split("\n").filter(Boolean), ...localHeads])];
  if (commits.some((commit) => !commitId.test(commit)) || await runGitText(path, ["rev-list", "--max-count=1", "--stdin"], {
    input: [...commits, "--not", "--branches", "--tags"].join("\n") + "\n"
  })) throw new Error("\u5DE5\u4F5C\u6811\u91CC\u6709\u672C\u5730\u5206\u652F\u6216\u6807\u7B7E\u672A\u4FDD\u7559\u7684\u63D0\u4EA4\uFF0C\u8BF7\u5148\u4FDD\u7559\u8FD9\u4E9B\u63D0\u4EA4\u3002");
  const gitOptions = [...checkoutChecks, ...filters];
  const gitFingerprint = createHash3("sha256").update(JSON.stringify([
    project,
    path,
    tree.ref,
    head,
    gitDir,
    gitOptions,
    ...[stat2, parent, commonStat, gitStat].map((info) => [String(info.dev), String(info.ino)]),
    headLog,
    localHeads
  ])).update(index).digest("hex");
  return {
    project,
    repository: primaryPath,
    gitOptions,
    path,
    branch: tree.ref?.slice("refs/heads/".length),
    commit: head,
    directoryIdentity: `${stat2.dev}:${stat2.ino}`,
    durableDirectoryIdentity: durableWorktreeDirectoryIdentity(stat2),
    device: stat2.dev,
    gitFingerprint
  };
}
function localCheckoutFiles(path) {
  return runGit(path, ["ls-files", "--others", "--directory", "-z"]);
}
async function inspectCheckout(projectDirectory, path) {
  const checkout = await inspectCheckoutGitState(projectDirectory, path);
  if ((await localCheckoutFiles(path)).length || (await runGit(
    path,
    [...checkout.gitOptions, "status", "--porcelain=v1", "-z", "--untracked-files=no", "--ignore-submodules=none"],
    liveCheckoutOptions
  )).length) {
    throw new ComparisonError("worktree-dirty", "\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\u6216\u672A\u8DDF\u8E2A\u3001\u88AB\u5FFD\u7565\u7684\u6587\u4EF6\u3002");
  }
  const { bytes, files, inventoryHash } = await inventory2(path, checkout.device);
  const fingerprint = createHash3("sha256").update(checkout.gitFingerprint).update(inventoryHash).digest("hex");
  return { ...checkout, bytes, files, fingerprint };
}
async function inspectGitWorktreeRemoval(projectDirectory, path) {
  const { repository, branch, commit, directoryIdentity, durableDirectoryIdentity, bytes, files, fingerprint } = await inspectCheckout(projectDirectory, path);
  await assertManagedRouteUnused(path);
  return { repository, path, branch, commit, directoryIdentity, durableDirectoryIdentity, bytes, files, fingerprint };
}
async function removeGitWorktree(projectDirectory, path, beforeRemoval) {
  await withTargetWorktreeLock(path, async (root) => {
    if (root !== path) throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    const confirmed = await inspectCheckout(projectDirectory, path);
    await beforeRemoval(confirmed);
    await assertManagedRouteUnused(path);
    const [current, localFiles] = await Promise.all([inspectCheckoutGitState(projectDirectory, path), localCheckoutFiles(path)]);
    if (localFiles.length) throw new ComparisonError("worktree-dirty", "\u5DE5\u4F5C\u6811\u51FA\u73B0\u65B0\u7684\u672C\u5730\u6587\u4EF6\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
    if (current.gitFingerprint !== confirmed.gitFingerprint) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u7684 Git \u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
    }
    await runGit(current.project, [...current.gitOptions, "worktree", "remove", "--", path], liveCheckoutOptions);
    if (await statIfPresent(path) || (await registeredCheckouts(current.project)).some((tree) => tree.path === path)) {
      throw new Error("Git \u672A\u786E\u8BA4\u5DF2\u79FB\u9664\u5DE5\u4F5C\u6811\u3002");
    }
  });
}

// ../workbench-core/src/comparison-git-setup.ts
import { createHash as createHash4 } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat as lstat4, mkdtemp, open, readFile as readFile3, realpath as realpath4, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename as basename2, dirname as dirname3, isAbsolute as isAbsolute3, join as join3, relative as relative3, sep as sep3, win32 } from "node:path";
var gitOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
var scratchPrefix = ".qask-git-";
var excludedFolders = /* @__PURE__ */ new Set([
  "node_modules",
  "vendor",
  "pods",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  ".cache",
  "dist",
  "build",
  "coverage",
  "target",
  ".gradle",
  ".ssh",
  ".aws",
  ".gnupg",
  ".secrets",
  "secrets",
  "credentials"
]);
var secretName = /^(?:\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.gitmodules|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|credentials(?:\..*)?|secrets?(?:\..*)?)$|\.(?:key|pem|p12|pfx|jks|keystore)$/i;
var publicEnv = /^\.env\.(?:example|sample|template)$/i;
var inProgress = /* @__PURE__ */ new Set();
function useGit(cwd, gitDirectory, worktree) {
  const context = gitDirectory && worktree ? ["--git-dir=" + gitDirectory, "--work-tree=" + worktree] : [];
  return (args, options) => gitLine(cwd, [...context, ...args], { includeUserConfig: true, ...options });
}
function absent(error) {
  const code = error?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
async function exists2(path) {
  return lstat4(path).then(() => true, (error) => {
    if (absent(error)) return false;
    throw error;
  });
}
function within(root, directory2) {
  const path = relative3(root, directory2);
  return !isAbsolute3(path) && path !== ".." && !path.startsWith(".." + sep3);
}
function records(value) {
  if (!value) return [];
  if (!value.endsWith("\0")) throw new Error("Git \u6587\u4EF6\u6E05\u5355\u4E0D\u5B8C\u6574\u3002");
  return value.slice(0, -1).split("\0");
}
function branchName(ref) {
  if (!ref.startsWith("refs/heads/")) throw new Error("\u65E0\u6CD5\u786E\u8BA4 Git \u5206\u652F\u3002");
  return ref.slice("refs/heads/".length);
}
async function inspectWorkbenchGit(directory2, { includeDirty = true } = {}) {
  const cwd = await realpath4(directory2);
  if (!(await lstat4(cwd)).isDirectory()) throw new Error("\u8BF7\u9009\u62E9\u9879\u76EE\u76EE\u5F55\u3002");
  const root = await useGit(cwd)(["rev-parse", "--show-toplevel"]).then((path) => realpath4(path), (error) => {
    if (error instanceof Error && /fatal: not a git repository/.test(error.message)) return void 0;
    throw error;
  });
  if (!root) {
    if (await exists2(join3(cwd, ".git"))) throw new Error("\u5F53\u524D\u9879\u76EE\u7684 Git \u4FE1\u606F\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u8BF7\u5148\u5728 Git \u4E2D\u6838\u5BF9\u3002");
    return { status: "missing", cwd, root: cwd };
  }
  if (!within(root, cwd)) throw new Error("\u5F53\u524D\u76EE\u5F55\u4E0D\u5728 Git \u5DE5\u4F5C\u533A\u5185\u3002");
  const git = useGit(root);
  const [ref, head] = await Promise.all([
    git(["symbolic-ref", "--quiet", "HEAD"]).catch(() => ""),
    git(["rev-parse", "--verify", "HEAD^{commit}"]).catch(() => "")
  ]);
  const branch = ref ? branchName(ref) : void 0;
  if (gitOid.test(head)) {
    const dirty = includeDirty ? Boolean(await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal"])) : void 0;
    return { status: "ready", cwd, root, branch, head, dirty };
  }
  if (!branch || (await git(["for-each-ref", "--format=%(refname)", "--", ref])).split("\n").includes(ref)) {
    throw new Error("\u5F53\u524D Git \u4ED3\u5E93\u7684\u63D0\u4EA4\u65E0\u6CD5\u8BFB\u53D6\u3002");
  }
  return { status: "unborn", cwd, root, branch };
}
function canInclude(path) {
  if (!path || isAbsolute3(path) || win32.isAbsolute(path) || /[\\\x00-\x1f\x7f]/.test(path)) return false;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || segment.toLowerCase() === ".git" || segment.startsWith(scratchPrefix))) return false;
  if (segments.slice(0, -1).some((segment) => excludedFolders.has(segment.toLowerCase()))) return false;
  const name = basename2(path);
  return name !== ".DS_Store" && (!secretName.test(name) || publicEnv.test(name));
}
function fileChanged(path) {
  return new Error(`\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u9996\u4E2A\u63D0\u4EA4\uFF1A${path}`);
}
function sameFile(first, second) {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size && first.mode === second.mode && first.mtimeNs === second.mtimeNs && first.ctimeNs === second.ctimeNs;
}
async function readInitialFile(root, path, keepData = false) {
  const target = join3(root, path);
  const before = await lstat4(target, { bigint: true }).catch((error) => {
    if (absent(error)) return void 0;
    throw error;
  });
  if (!before?.isFile() || before.size > comparisonSnapshotLimits.fileBytes || await realpath4(dirname3(target)) !== dirname3(target)) return;
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(before, await handle.stat({ bigint: true }))) throw fileChanged(path);
    const size = Number(before.size);
    const buffer = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size || !sameFile(before, await handle.stat({ bigint: true })) || !sameFile(before, await lstat4(target, { bigint: true })) || await realpath4(target) !== target) throw fileChanged(path);
    const data = buffer.subarray(0, size);
    const mode = before.mode & 0o100n ? "100755" : "100644";
    return { file: { path, mode, bytes: size, digest: createHash4("sha256").update(data).digest("hex") }, ...keepData ? { data } : {} };
  } finally {
    await handle.close();
  }
}
async function stagedFiles(git, entries) {
  if (!entries.length) return [];
  const ids = [...new Set(entries.map((entry) => entry.oid))];
  const sizes = /* @__PURE__ */ new Map();
  const blobs = await git(["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], { input: ids.join("\n") + "\n" });
  for (const line of blobs.split("\n")) {
    const [oid, type, size] = line.split(" ");
    if (type === "blob" && Number(size) <= comparisonSnapshotLimits.fileBytes) sizes.set(oid, Number(size));
  }
  return entries.flatMap((entry) => sizes.has(entry.oid) ? [{ ...entry, bytes: sizes.get(entry.oid) }] : []);
}
async function inventory3(state, git) {
  const { root } = state;
  const [ref, staged, tracked, ignored, untracked, identity, directory2] = await Promise.all([
    git(["symbolic-ref", "HEAD"]),
    git(["ls-files", "--stage", "--full-name", "-z"]),
    git(["diff", "--cached", "--ita-invisible-in-index", "--no-ext-diff", "--name-only", "-z"]),
    git(["ls-files", "--cached", "--ignored", "--exclude-standard", "--full-name", "-z"]),
    git(["ls-files", "--others", "--exclude-standard", "--full-name", "-z"]),
    state.status === "unborn" ? readComparisonRepositoryIdentity(root) : void 0,
    lstat4(root, { bigint: true })
  ]);
  if (!directory2.isDirectory() || await realpath4(root) !== root) throw new Error("\u9879\u76EE\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
  if (state.status === "unborn" && branchName(ref) !== state.branch) throw new Error("Git \u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
  const ignoredFiles = new Set(records(ignored));
  const stagedPaths = new Set(records(tracked));
  const entries = records(staged).flatMap((row) => {
    const match = /^(100644|100755) ((?:[a-f0-9]{40}|[a-f0-9]{64})) 0\t([\s\S]+)$/.exec(row);
    if (!match || !canInclude(match[3]) || ignoredFiles.has(match[3]) || /^0+$/.test(match[2])) return [];
    return [{ mode: match[1], oid: match[2], path: match[3] }];
  });
  const intentPaths = entries.filter((entry) => !stagedPaths.has(entry.path)).map((entry) => entry.path);
  const candidates = [.../* @__PURE__ */ new Set([...records(untracked), ...intentPaths])].filter(canInclude);
  const committedEntries = entries.filter((entry) => stagedPaths.has(entry.path));
  if (committedEntries.length + candidates.length > comparisonSnapshotLimits.files) {
    throw new Error("\u9879\u76EE\u6587\u4EF6\u592A\u591A\uFF0C\u8BF7\u5148\u5728 Git \u4E2D\u786E\u8BA4\u9996\u4E2A\u63D0\u4EA4\u3002");
  }
  const nestedRepositories = /* @__PURE__ */ new Map();
  async function isNested(path) {
    const parent = dirname3(path);
    if (parent === root) return false;
    const known = nestedRepositories.get(parent);
    if (known !== void 0) return known;
    const nested = await exists2(join3(parent, ".git")) || await isNested(parent);
    nestedRepositories.set(parent, nested);
    return nested;
  }
  const eligibleEntries = [];
  for (const entry of committedEntries) {
    if (!await isNested(join3(root, entry.path))) eligibleEntries.push(entry);
  }
  const files = await stagedFiles(git, eligibleEntries);
  const attributes = candidates.length ? records(await git(["check-attr", "-z", "--stdin", "filter"], {
    input: candidates.join("\0") + "\0"
  })) : [];
  const filtered = /* @__PURE__ */ new Set();
  for (let index = 0; index < attributes.length; index += 3) {
    if (attributes[index + 2] !== "unspecified" && attributes[index + 2] !== "unset") filtered.add(attributes[index]);
  }
  for (const path of candidates) {
    if (filtered.has(path) || await isNested(join3(root, path))) continue;
    const entry = await readInitialFile(root, path);
    if (entry) files.push(entry.file);
  }
  files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const fingerprint = createHash4("sha256").update(JSON.stringify([state.status, state.cwd, root, String(directory2.dev), String(directory2.ino), identity, ref, staged, files])).digest("hex");
  return { ref, files, fingerprint, identity, directory: directory2 };
}
async function withInitialRepo(state, write, use) {
  const scratch = await mkdtemp(join3(write && state.status === "missing" ? state.root : tmpdir(), scratchPrefix));
  try {
    if (state.status === "unborn") return await use(useGit(state.root), scratch);
    await useGit(scratch)(["init", "--quiet", "--template="]);
    return await use(useGit(state.root, join3(scratch, ".git"), state.root), scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
async function initialState(cwd) {
  const state = await inspectWorkbenchGit(cwd, { includeDirty: false });
  if (state.status === "ready") throw new Error("\u9879\u76EE\u5DF2\u6709 Git \u63D0\u4EA4\u3002\u8BF7\u6309\u5F53\u524D\u63D0\u4EA4\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
  return { ...state, status: state.status };
}
async function previewInitialGitCommit(cwd) {
  const state = await initialState(cwd);
  const { files, fingerprint } = await withInitialRepo(state, false, (git) => inventory3(state, git));
  return {
    status: state.status,
    cwd: state.cwd,
    root: state.root,
    fingerprint,
    ...state.cwd === state.root ? {} : { requiredDirectory: relative3(state.root, state.cwd).split(sep3).join("/") },
    files: files.map((file) => ({ path: file.path, selected: true, ...file.oid ? { staged: true } : {} }))
  };
}
async function stage(git, index, entries) {
  if (!entries.length) return;
  await git(["update-index", "-z", "--index-info"], {
    index,
    input: entries.map((entry) => `${entry.mode} ${entry.oid}	${entry.path}\0`).join("")
  });
}
async function publishUnborn(state, git, scratch, entries, ref, head, fingerprint) {
  const index = await git(["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  const lockPath = index + ".lock";
  const locked = await open(lockPath, "wx", 438).catch((error) => {
    if (error.code === "EEXIST") throw new Error("Git \u6682\u5B58\u533A\u6B63\u5728\u4F7F\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u65B0\u9884\u89C8\u3002");
    throw error;
  });
  const lockStat = await locked.stat({ bigint: true });
  let published = false;
  let indexUpdated = false;
  try {
    const verified = await inventory3(state, git);
    if (verified.fingerprint !== fingerprint) throw new Error("\u9879\u76EE\u6587\u4EF6\u6216\u6682\u5B58\u533A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    const next = join3(scratch, "next-index");
    const previous = await readFile3(index).catch((error) => {
      if (absent(error)) return void 0;
      throw error;
    });
    const newlyStaged = entries.filter((entry) => !entry.alreadyStaged);
    if (newlyStaged.length) {
      if (previous) await writeFile(next, previous);
      await stage(git, next, newlyStaged);
      await locked.writeFile(await readFile3(next));
      await locked.sync();
      await locked.close();
    }
    const observedLock = await lstat4(lockPath, { bigint: true });
    if (observedLock.dev !== lockStat.dev || observedLock.ino !== lockStat.ino) throw new Error("Git \u6682\u5B58\u533A\u9501\u5DF2\u53D8\u5316\u3002");
    const latest = await initialState(state.cwd);
    if (latest.status !== "unborn" || latest.root !== state.root || latest.branch !== state.branch || await readComparisonRepositoryIdentity(state.root) !== verified.identity) {
      throw new Error("Git \u5206\u652F\u6216\u4ED3\u5E93\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    await git(["update-ref", "--no-deref", ref, head, "0".repeat(head.length)]);
    published = true;
    if (await git(["symbolic-ref", "HEAD"]) !== ref) throw new Error("Git \u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    if (newlyStaged.length) {
      await rename(lockPath, index);
      indexUpdated = true;
    }
  } catch (error) {
    if (published && !indexUpdated) {
      await git(["update-ref", "--no-deref", "-d", ref, head]).catch(() => {
        throw new Error("\u9996\u4E2A\u63D0\u4EA4\u5DF2\u5199\u5165\uFF0C\u4F46\u6682\u5B58\u533A\u672A\u66F4\u65B0\u3002\u8BF7\u5728 Git \u4E2D\u6838\u5BF9\u540E\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
      });
    }
    throw error;
  } finally {
    await locked.close().catch(() => void 0);
    if (!indexUpdated) {
      const currentLock = await lstat4(lockPath, { bigint: true }).catch(() => void 0);
      if (currentLock?.dev === lockStat.dev && currentLock.ino === lockStat.ino) await unlink(lockPath);
    }
  }
}
async function createInitialGitCommit(cwd, fingerprint, paths) {
  if (!/^[a-f0-9]{64}$/.test(fingerprint) || !Array.isArray(paths) || paths.length > comparisonSnapshotLimits.files || new Set(paths).size !== paths.length || paths.some((path) => typeof path !== "string" || !canInclude(path))) throw new Error("\u8BF7\u9009\u62E9\u8981\u7EB3\u5165\u9996\u4E2A\u63D0\u4EA4\u7684\u6587\u4EF6\u3002");
  const state = await initialState(cwd);
  if (state.cwd !== state.root) {
    const prefix = relative3(state.root, state.cwd).split(sep3).join("/") + "/";
    if (!paths.some((path) => path.startsWith(prefix))) {
      throw new ComparisonError("workspace-subdirectory", "\u8BF7\u81F3\u5C11\u9009\u4E2D\u4E00\u4E2A\u5F53\u524D\u5DE5\u4F5C\u76EE\u5F55\u4E2D\u7684\u6587\u4EF6\uFF0C\u6216\u4ECE\u4ED3\u5E93\u6839\u76EE\u5F55\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
    }
  }
  if (inProgress.has(state.root)) throw new Error("\u6B63\u5728\u521B\u5EFA\u9996\u4E2A\u63D0\u4EA4\uFF0C\u8BF7\u7A0D\u5019\u3002");
  inProgress.add(state.root);
  try {
    return await withInitialRepo(state, true, async (git, scratch) => {
      const approved = await inventory3(state, git);
      if (approved.fingerprint !== fingerprint) throw new Error("\u9879\u76EE\u6587\u4EF6\u6216\u6682\u5B58\u533A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      if (!paths.length && approved.files.length) throw new Error("\u8BF7\u9009\u62E9\u8981\u7EB3\u5165\u9996\u4E2A\u63D0\u4EA4\u7684\u6587\u4EF6\u3002");
      const files = new Map(approved.files.map((file) => [file.path, file]));
      const selected = paths.map((path) => files.get(path));
      if (selected.some((file) => !file)) throw new Error("\u8BF7\u9009\u62E9\u9884\u89C8\u4E2D\u53EF\u7528\u7684\u6587\u4EF6\u3002");
      const included = selected;
      if (included.reduce((total, file) => total + file.bytes, 0) > comparisonSnapshotLimits.totalBytes) {
        throw new Error("\u6240\u9009\u6587\u4EF6\u8FC7\u5927\uFF0C\u8BF7\u5148\u5728 Git \u4E2D\u786E\u8BA4\u9996\u4E2A\u63D0\u4EA4\u3002");
      }
      await Promise.all(["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"].map((variable) => git(["var", variable]))).catch(() => {
        throw new Error("\u8BF7\u5148\u5728 Git \u4E2D\u914D\u7F6E\u63D0\u4EA4\u8005\u59D3\u540D\u548C\u90AE\u7BB1\uFF0C\u7136\u540E\u91CD\u8BD5\u3002");
      });
      const entries = [];
      for (const file of included) {
        let oid = file.oid;
        if (!oid) {
          const current = await readInitialFile(state.root, file.path, true);
          if (!current?.data || current.file.digest !== file.digest || current.file.mode !== file.mode) throw fileChanged(file.path);
          oid = await git(["hash-object", "-w", "--stdin", "--no-filters"], { input: current.data });
        }
        if (!gitOid.test(oid)) throw new Error("\u65E0\u6CD5\u786E\u8BA4\u5F85\u63D0\u4EA4\u6587\u4EF6\u3002");
        entries.push({ path: file.path, mode: file.mode, oid, alreadyStaged: Boolean(file.oid) });
      }
      const index = join3(scratch, "commit-index");
      await stage(git, index, entries);
      const tree = await git(["write-tree"], { index });
      const head = await git(["commit-tree", tree, "-m", "Initial commit"]);
      if (!gitOid.test(head)) throw new Error("\u65E0\u6CD5\u786E\u8BA4\u9996\u4E2A Git \u63D0\u4EA4\u3002");
      if (state.status === "unborn") {
        await publishUnborn({ ...state, status: "unborn" }, git, scratch, entries, approved.ref, head, fingerprint);
      } else {
        const metadata = join3(scratch, ".git");
        const destination = join3(state.root, ".git");
        const previewGit = (args, options) => git(args, { ...options, index: join3(scratch, "empty-index") });
        if ((await inventory3(state, previewGit)).fingerprint !== fingerprint) throw new Error("\u9879\u76EE\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        await stage(git, join3(metadata, "index"), entries);
        await git(["update-ref", "--no-deref", approved.ref, head, "0".repeat(head.length)]);
        await chmod(metadata, 448);
        const latest = await initialState(cwd);
        const directory2 = await lstat4(state.root, { bigint: true });
        if (latest.status !== "missing" || latest.root !== state.root || directory2.dev !== approved.directory.dev || directory2.ino !== approved.directory.ino || await exists2(destination)) {
          throw new Error("\u9879\u76EE\u7684 Git \u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        }
        await rename(metadata, destination);
      }
      return { head, branch: branchName(approved.ref) };
    });
  } finally {
    inProgress.delete(state.root);
  }
}

// ../workbench-core/src/comparison-read-model.ts
import { realpath as realpath5 } from "node:fs/promises";
async function listWorkbenches(ctx, sourceSessionId, entry, includeDrafts = false) {
  if (!includeDrafts) await ctx.conversationSettled();
  const db = await ctx.store.readMetadata();
  const parent = db.runs.find((r) => r.routes.some((c) => ownsSession(c, sourceSessionId)));
  const taskId = parent?.taskId ?? sourceSessionId;
  const related = db.runs.filter((r) => !r.archivedAt && (entry === "standalone" ? r.entry === "standalone" : r.entry !== "standalone" && (r.taskId === taskId || r.sourceSessionId === sourceSessionId)));
  const published = includeDrafts ? related : (await Promise.all(related.map(async (run) => run.keepClosedDraft || hasRetainedWorktrees(run) || hasWorkbenchCleanupRecovery(run) || await ctx.workbenchConversation(run) ? run : void 0))).filter((run) => run !== void 0);
  const continuation = db.continuations[taskId];
  const availableContinuation = db.runs.some((run) => run.id === continuation?.runId && run.workbenchDeletion) ? void 0 : continuation;
  return {
    runs: published.reverse().map((r) => ({
      id: r.id,
      entry: r.entry,
      nativeWorkbench: r.nativeWorkbench,
      layout: r.layout,
      sourceSessionId: r.sourceSessionId,
      sourceCwd: r.sourceCwd,
      dismissedAt: r.dismissedAt,
      question: r.question,
      createdAt: r.createdAt,
      phase: r.phase,
      selectedRouteId: r.selection?.routeId,
      canForget: !forgetRunBlocker(r, db)
    })),
    continuationSessionId: availableContinuation?.sessionId,
    continuationRunId: availableContinuation?.runId
  };
}
async function listWorkbenchGroups(ctx, cwd, sessionId, includePending = false, archiveFilter = "active") {
  await ctx.conversationSettled();
  const canonicalPaths = /* @__PURE__ */ new Map();
  async function canonicalPath(path) {
    if (!canonicalPaths.has(path)) canonicalPaths.set(path, await realpath5(path).catch(() => void 0));
    return canonicalPaths.get(path);
  }
  const directory2 = ctx.directory;
  const canonicalDirectory = directory2 ? await canonicalPath(directory2) : void 0;
  const memberId = sessionId === void 0 ? void 0 : typeof sessionId === "string" && sessionId.length <= 240 ? sessionId : void 0;
  const archived = ctx.archivedSessionIds();
  const sourceTitles = /* @__PURE__ */ new Map();
  const projects = await ctx.workspaceProjects();
  const workspaceIds = /* @__PURE__ */ new Map();
  const groups = [];
  const db = await ctx.store.readMetadata();
  for (const run of db.runs) {
    if (archiveFilter !== "all" && Boolean(run.archivedAt) !== (archiveFilter === "archived")) continue;
    if (directory2 && run.sourceCwd !== directory2 && run.sourceCwd !== canonicalDirectory && (!canonicalDirectory || await canonicalPath(run.sourceCwd) !== canonicalDirectory)) continue;
    const members = workbenchMembers(run, archived);
    if (memberId && !members.some((member) => member.sessionId === memberId)) continue;
    const hasConversation = await ctx.workbenchConversation(run);
    const pendingPreparation = includePending && !hasConversation && Boolean(memberId) && activeSourceWorkbench(run, memberId) && waitingForWorkbenchPreparation(run);
    if (!hasConversation && !pendingPreparation && !run.archivedAt && !run.keepClosedDraft && !hasRetainedWorktrees(run) && !hasWorkbenchCleanupRecovery(run)) continue;
    if (run.entry !== "standalone" && !run.workbenchName && !sourceTitles.has(run.sourceSessionId)) {
      const title = ctx.sessionTitle(run.sourceSessionId);
      sourceTitles.set(run.sourceSessionId, workbenchTitleLine(title) || void 0);
    }
    if (!workspaceIds.has(run.sourceCwd)) {
      workspaceIds.set(run.sourceCwd, await workbenchWorkspaceId(run.sourceCwd, projects, canonicalPath));
    }
    groups.push(workbenchGroup(run, members, {
      sourceTitle: sourceTitles.get(run.sourceSessionId),
      workspaceId: workspaceIds.get(run.sourceCwd),
      canForget: !forgetRunBlocker(run, db),
      ...pendingPreparation ? { pendingPreparation: true } : {}
    }));
  }
  return groups.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
}

// ../workbench-core/src/comparison-validation.ts
import { isAbsolute as isAbsolute4, relative as relative4, sep as sep4 } from "node:path";
import { realpath as realpath6 } from "node:fs/promises";
function text(value, label, max = 4e4) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new ComparisonError("bad-request", `${label}\u4E0D\u80FD\u4E3A\u7A7A\uFF0C\u4E14\u4E0D\u80FD\u8D85\u8FC7 ${max} \u4E2A\u5B57\u7B26\u3002`);
  return value.trim();
}
function requireLayout(value) {
  const layout = LAYOUT_PRESET_LIST.find((item) => item.id === value);
  if (!layout) throw new ComparisonError("bad-request", "\u7A97\u53E3\u5E03\u5C40\u65E0\u6548\u3002");
  return layout;
}
function layoutModelChanges(value) {
  if (value === void 0) return [];
  const limit = LAYOUT_PRESET_LIST.reduce((sum, layout) => sum + layout.count, 0);
  if (!Array.isArray(value) || value.length > limit) throw new ComparisonError("bad-request", "\u5E03\u5C40\u6A21\u578B\u8BBE\u7F6E\u65E0\u6548\u3002");
  const changed = /* @__PURE__ */ new Set();
  return value.map((change) => {
    const layout = requireLayout(change?.layout);
    const index = change?.index;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index >= layout.count || changed.has(`${layout.id}:${index}`)) {
      throw new ComparisonError("bad-request", "\u5E03\u5C40\u7684\u7A97\u53E3\u7F16\u53F7\u65E0\u6548\u3002");
    }
    changed.add(`${layout.id}:${index}`);
    const model = change.model === null ? null : {
      provider: text(change.model?.provider, "\u4F9B\u5E94\u5546", 240),
      model: text(change.model?.model, "\u6A21\u578B", 240),
      ...change.model?.reasoningEffort === void 0 ? {} : { reasoningEffort: text(change.model.reasoningEffort, "\u63A8\u7406\u7B49\u7EA7", 80) }
    };
    return { layout: layout.id, index, model };
  });
}
function writeLayoutModel(db, change, revision) {
  const { layout, index, model } = change;
  const { count } = requireLayout(layout);
  const models = db.settings.layoutModels ??= {};
  const revisions = db.layoutModelRevisions ??= {};
  const slots = models[layout] ??= Array.from({ length: count }, () => null);
  const stamps = revisions[layout] ??= Array.from({ length: count }, () => null);
  slots[index] = model;
  stamps[index] = revision;
}
function newerLayoutModel(next, prior) {
  if (!prior || next.time > prior.time) return true;
  return next.time === prior.time && next.sessionId === prior.sessionId && (next.seq ?? -1) > (prior.seq ?? -1);
}
function validateComparisonSlots(input) {
  return parseSlots(input, false);
}
function parseSlots(input, allowUnsetModel, limit = 3) {
  if (!Array.isArray(input) || input.length < 1 || input.length > limit) {
    throw new ComparisonError("bad-request", `\u8BF7\u9009\u62E9 1 \u5230 ${limit} \u4E2A\u65B0\u589E\u7A97\u53E3\u3002`);
  }
  return input.map((slot, index) => {
    if (!slot || typeof slot !== "object" || Array.isArray(slot)) throw new ComparisonError("bad-request", "\u7A97\u53E3\u914D\u7F6E\u65E0\u6548\u3002");
    const model = allowUnsetModel && slot?.model === void 0 ? void 0 : {
      provider: text(slot?.model?.provider, "\u4F9B\u5E94\u5546", 240),
      model: text(slot?.model?.model, "\u6A21\u578B", 240)
    };
    return {
      title: text(slot.title || `\u7A97\u53E3 ${index + 1}`, "\u7A97\u53E3\u540D\u79F0", 80),
      ...!slot.title ? { generatedTitle: true } : {},
      ...model ? { model } : {},
      instruction: typeof slot?.instruction === "string" ? slot.instruction.slice(0, 4e3) : "",
      ...slot?.workspace === void 0 ? {} : { workspace: workspaceChoice(slot.workspace) }
    };
  });
}
function workspaceChoice(input) {
  const value = input;
  if (value?.mode === "current") return { mode: "current" };
  if (value?.mode === "existing") {
    const path = directorySetting(value.path, "\u5DE5\u4F5C\u6811\u76EE\u5F55");
    if (path) return { mode: "existing", path };
  }
  if (value?.mode === "create") {
    const optional = (field, label) => field === void 0 || field === "" ? void 0 : text(field, label, 200);
    const baseRef = optional(value.baseRef, "\u8D77\u59CB\u5206\u652F\u6216\u63D0\u4EA4");
    const branch = optional(value.branch, "\u5206\u652F\u540D");
    const directoryName = optional(value.directoryName, "\u76EE\u5F55\u540D");
    if (baseRef && (baseRef.startsWith("-") || /[\x00-\x20\x7f]/.test(baseRef))) throw new ComparisonError("bad-request", "\u8D77\u59CB\u5206\u652F\u6216\u63D0\u4EA4\u65E0\u6548\u3002");
    if (branch && (!validComparisonBranchPrefix(branch) || branch.endsWith("/") || branch === "@")) throw new ComparisonError("bad-request", "\u5206\u652F\u540D\u65E0\u6548\u3002");
    if (directoryName && (Buffer.byteLength(directoryName) > 120 || !/^[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M}._-]*$/u.test(directoryName) || directoryName.endsWith("."))) {
      throw new ComparisonError("bad-request", "\u76EE\u5F55\u540D\u53EF\u4F7F\u7528\u6587\u5B57\u3001\u6570\u5B57\u3001\u70B9\u3001\u4E0B\u5212\u7EBF\u548C\u8FDE\u5B57\u7B26\u3002");
    }
    return { mode: "create", ...baseRef ? { baseRef } : {}, ...branch ? { branch } : {}, ...directoryName ? { directoryName } : {} };
  }
  throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u6709\u6548\u7684\u5DE5\u4F5C\u6811\u9009\u9879\u3002");
}
function assertWorkspaceMode(choice, mode) {
  if (choice?.mode === "current" && mode !== "plan") {
    throw new ComparisonError("bad-request", "\u4F7F\u7528\u9879\u76EE\u76EE\u5F55\u4EC5\u652F\u6301\u53EA\u8BFB\u8BA8\u8BBA\u3002\u5E76\u884C\u8BD5\u505A\u8BF7\u9009\u62E9\u72EC\u7ACB\u5DE5\u4F5C\u6811\u3002");
  }
}
function within2(root, path) {
  const offset = relative4(root, path);
  return offset === "" || offset !== ".." && !offset.startsWith(".." + sep4) && !isAbsolute4(offset);
}
async function registeredWorktrees(root, { includeRoot = false } = {}) {
  const trees = await listWorktrees(root);
  const paths = await Promise.all(trees.map(async (tree) => {
    const path = await realpath6(tree.path).catch(() => void 0);
    return path && (includeRoot || path !== root) && !path.split(sep4).includes(".qask-recycle") ? { path, branch: tree.branch } : void 0;
  }));
  return paths.filter((tree) => tree !== void 0);
}
function routeBaseline(run, route, result) {
  if (result?.workspaceBaseline) return result.workspaceBaseline;
  if (route.workspace?.mode === "current") return void 0;
  if (run.nativeWorkbench && run.entry === "standalone" && route.workspace) {
    return route.workspaceSnapshot;
  }
  return route.workspaceSnapshot ?? run.snapshot;
}
function recordAttempt(route) {
  ;
  (route.priorAttempts ??= []).push({
    sessionId: route.sessionId,
    cwd: route.cwd,
    branch: route.branch,
    workspace: route.workspace,
    workspaceSnapshot: route.workspaceSnapshot,
    result: route.result,
    dispatches: route.dispatches,
    restoredResult: route.restoredResult
  });
  route.attempt = Math.max(route.attempt, route.pendingWorkspace?.attempt ?? 0) + 1;
  route.sessionId = `session-comparison-${route.id}-${route.attempt}`;
  route.cwd = void 0;
  route.repoRoot = void 0;
  route.branch = void 0;
  route.allocatedWorktree = void 0;
  route.pendingWorkspace = void 0;
  route.result = void 0;
  route.dispatches = [];
  route.restoredResult = void 0;
  route.implementationEnabled = void 0;
  route.workspaceReadOnly = void 0;
  route.inheritedThroughSeq = void 0;
}
function command(value) {
  if (value === void 0) return void 0;
  if (typeof value !== "string" || value.length > 2e3) throw new ComparisonError("bad-request", "\u9A8C\u6536\u547D\u4EE4\u5FC5\u987B\u662F 2000 \u5B57\u4EE5\u5185\u7684\u6587\u672C\u3002");
  return value.trim();
}
function directorySetting(value, label) {
  if (value === void 0 || value === "") return void 0;
  if (typeof value !== "string" || !isAbsolute4(value.trim()) || /[\0\r\n]/.test(value)) {
    throw new ComparisonError("bad-request", label + "\u5FC5\u987B\u662F\u6709\u6548\u7684\u7EDD\u5BF9\u8DEF\u5F84\u3002");
  }
  return value.trim();
}
function validateComparisonSettings(raw) {
  const value = raw;
  if (!value || !["manual", "explicit", "proactive"].includes(value.automatic) || !Array.isArray(value.presets) || value.presets.length > 20) {
    throw new ComparisonError("bad-request", "\u65B9\u6848\u5BF9\u6BD4\u8BBE\u7F6E\u65E0\u6548\u3002");
  }
  const presets = value.presets.map((p) => ({
    id: text(p?.id, "\u9884\u8BBE\u6807\u8BC6", 80),
    name: text(p?.name, "\u9884\u8BBE\u540D\u79F0", 80),
    mode: p.mode,
    slots: parseSlots(p.slots, false, 5),
    testCommand: command(p.testCommand)
  }));
  if (new Set(presets.map((p) => p.id)).size !== presets.length || presets.some((p) => p.mode !== "plan" && p.mode !== "trial")) {
    throw new ComparisonError("bad-request", "\u9884\u8BBE\u540D\u79F0\u91CD\u590D\u6216\u8FD0\u884C\u65B9\u5F0F\u65E0\u6548\u3002");
  }
  const presetId = (id, label) => {
    if (id === void 0 || id === "") return "";
    if (typeof id !== "string" || !presets.some((p) => p.id === id)) throw new ComparisonError("bad-request", label + "\u4E0D\u5B58\u5728\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002");
    return id;
  };
  const defaultPresetId = presetId(value.defaultPresetId, "\u9ED8\u8BA4\u9884\u8BBE");
  const standalonePresetId = presetId(value.standalonePresetId ?? defaultPresetId, "\u72EC\u7ACB\u542F\u52A8\u9884\u8BBE");
  const taskPresetId = presetId(value.taskPresetId ?? defaultPresetId, "\u4EFB\u52A1\u5185\u9884\u8BBE");
  if (value.automatic === "proactive" && !taskPresetId) throw new ComparisonError("bad-request", "\u5141\u8BB8\u4E3B\u52A8\u53D1\u8D77\u524D\uFF0C\u8BF7\u5148\u9009\u62E9\u4EFB\u52A1\u5185\u9884\u8BBE\u3002");
  function choice(candidate, fallback, allowed, label) {
    if (candidate === void 0) return fallback;
    if (typeof candidate !== "string" || !allowed.includes(candidate)) throw new ComparisonError("bad-request", label + "\u65E0\u6548\u3002");
    return candidate;
  }
  const startupBehavior = choice(value.startupBehavior, "preset", ["preset", "resume"], "\u542F\u52A8\u65B9\u5F0F");
  const defaultStartFrom = choice(value.defaultStartFrom, "after-team", ["after-team", "latest-completed"], "\u9ED8\u8BA4\u4E0A\u4E0B\u6587\u8D77\u70B9");
  const defaultLayout = choice(value.defaultLayout, "auto", ["auto", "single", "dual", "triple", "quad", "hexa"], "\u9ED8\u8BA4\u5E03\u5C40");
  const agentAutoLayout = normalizeAgentAutoLayout(choice(value.agentAutoLayout, "ask", agentAutoLayoutValues, "Agent \u542F\u52A8\u65B9\u5F0F"));
  const taskWindowCount = value.taskWindowCount;
  if (taskWindowCount !== void 0 && (!Number.isInteger(taskWindowCount) || taskWindowCount < 2 || taskWindowCount > 6)) {
    throw new ComparisonError("bad-request", "\u4EFB\u52A1\u5185\u7A97\u53E3\u603B\u6570\u987B\u4E3A 2 \u5230 6\u3002");
  }
  const standaloneWorktree = value.standaloneWorktree === void 0 ? void 0 : choice(value.standaloneWorktree, "current", ["current", "create"], "\u72EC\u7ACB\u5DE5\u4F5C\u53F0\u76EE\u5F55");
  if (value.collapseUnselected !== void 0 && typeof value.collapseUnselected !== "boolean" || value.remindWorktreeCleanup !== void 0 && typeof value.remindWorktreeCleanup !== "boolean") {
    throw new ComparisonError("bad-request", "\u534F\u4F5C\u8BBE\u7F6E\u65E0\u6548\u3002");
  }
  if (value.worktree !== void 0 && (!value.worktree || typeof value.worktree !== "object" || Array.isArray(value.worktree))) {
    throw new ComparisonError("bad-request", "\u5DE5\u4F5C\u6811\u8BBE\u7F6E\u65E0\u6548\u3002");
  }
  const worktree = { ...defaultWorktreePreferences, ...value.worktree };
  worktree.location = choice(worktree.location, "managed", ["managed", "adjacent", "custom"], "\u5DE5\u4F5C\u6811\u4F4D\u7F6E");
  worktree.directory = directorySetting(worktree.directory, "\u5DE5\u4F5C\u6811\u5B58\u653E\u76EE\u5F55");
  if (worktree.location === "custom" && !worktree.directory) throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u5DE5\u4F5C\u6811\u5B58\u653E\u76EE\u5F55\u3002");
  worktree.nameTemplate = text(worktree.nameTemplate, "\u5DE5\u4F5C\u6811\u540D\u79F0\u6A21\u677F", 80);
  if (!validComparisonWorktreeTemplate(worktree.nameTemplate)) {
    throw new ComparisonError("bad-request", "\u540D\u79F0\u6A21\u677F\u4EC5\u652F\u6301 {project}\u3001{window}\u3001{date}\uFF0C\u4E0D\u80FD\u5305\u542B\u8DEF\u5F84\u5206\u9694\u7B26\u3002");
  }
  worktree.branchPrefix = text(worktree.branchPrefix, "\u5206\u652F\u524D\u7F00", 100);
  if (!validComparisonBranchPrefix(worktree.branchPrefix)) {
    throw new ComparisonError("bad-request", "\u5206\u652F\u524D\u7F00\u4E0D\u662F\u6709\u6548\u7684 Git \u5206\u652F\u540D\u79F0\u3002");
  }
  return {
    automatic: value.automatic,
    presets,
    defaultPresetId,
    standalonePresetId,
    taskPresetId,
    ...taskWindowCount === void 0 ? {} : { taskWindowCount },
    stopOthersOnSelect: value.stopOthersOnSelect === true,
    startupBehavior,
    defaultStartFrom,
    defaultLayout,
    agentAutoLayout,
    worktree,
    ...standaloneWorktree === void 0 ? {} : { standaloneWorktree },
    collapseUnselected: value.collapseUnselected ?? true,
    remindWorktreeCleanup: value.remindWorktreeCleanup ?? false
  };
}

// ../workbench-core/src/comparison.ts
var directCleanupKey = ({ routeId, worktreeId }) => JSON.stringify([routeId, worktreeId]);
var windowCleanupId = (runId, routeId) => `run:${runId}:window:${routeId}`;
var retainedCleanupId = (runId, worktreeId) => `run:${runId}:old:${worktreeId}`;
var gitCleanupPrefix = "git-worktree:";
var gitCleanupId = (path) => gitCleanupPrefix + createHash5("sha256").update(path).digest("hex");
function scopedCheckoutFingerprint(runId, routeId, fingerprint, alternative) {
  if (!alternative) return fingerprint;
  const [operation, binding] = "sourceSessionId" in alternative ? alternative.recheck ? ["adoption-rechecked-worktree", [alternative.sourceSessionId, alternative.decisionId, alternative.integration]] : ["adoption-alternative-worktree", alternative.sourceSessionId] : ["integration-alternative-worktree", alternative.before];
  return createHash5("sha256").update(JSON.stringify([
    operation,
    runId,
    routeId,
    alternative.routeId,
    binding,
    fingerprint
  ])).digest("hex");
}
function recheckedBranchOnlyFingerprint(runId, routeId, fingerprint, scope) {
  return createHash5("sha256").update(JSON.stringify([
    "adoption-rechecked-branch-only",
    scopedCheckoutFingerprint(runId, routeId, fingerprint, scope)
  ])).digest("hex");
}
function projectCleanupScope(directory2, root) {
  return (source, repository) => within2(directory2, source) || Boolean(root && repository === root);
}
function inProjectCleanup(run, containsProject) {
  return !run.workbenchDeletion && run.nativeWorkbench && containsProject(run.sourceCwd, run.mergeTarget?.cwd ?? run.routes.find((route) => route.allocatedWorktree?.linked?.repoRoot)?.allocatedWorktree?.linked?.repoRoot);
}
var INTEGRATION_READ_CONCURRENCY = 3;
var INTEGRATION_FINGERPRINT_REFRESH_MS = 3e4;
var ACTIVE_HOST_TICK_MS = 2e3;
var IDLE_HOST_TICK_MS = 1e4;
var SESSION_EVENT_TICK_MS = 200;
var now = () => (/* @__PURE__ */ new Date()).toISOString();
var pathExists = (path) => lstat5(path).then(() => true, (error) => {
  if (error.code === "ENOENT") return false;
  throw error;
});
function taskLayout(choice) {
  const preset = TASK_LAYOUT_CHOICES.find((preset2) => preset2.id === choice);
  if (!preset) throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u4E24\u4E2A\u81F3\u516D\u4E2A\u7A97\u53E3\u3002");
  return preset;
}
function workbenchResizeLayout(target, expected) {
  const layout = requireLayout(target);
  if (!Array.isArray(expected) || expected.length > 6 || expected.some((routeId) => typeof routeId !== "string") || new Set(expected).size !== expected.length) {
    throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u6B63\u786E\u6570\u91CF\u7684\u7A97\u53E3\u3002");
  }
  return { layout, windowIds: expected };
}
function staleResizeBase() {
  return new ComparisonError("stale", "\u6269\u5BB9\u8D77\u70B9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u3002");
}
var message = (error) => error instanceof Error ? error.message : String(error);
var ComparisonService = class {
  constructor(host, options) {
    this.host = host;
    this.options = options;
    this.store = options.store ?? new ComparisonStore();
    this.native = options.native;
  }
  native;
  store;
  locks = /* @__PURE__ */ new Map();
  workbenchPreparations = /* @__PURE__ */ new Map();
  workbenchPreparationCancellations = /* @__PURE__ */ new Set();
  broadcastAdmissions = /* @__PURE__ */ new Map();
  pendingReplies = /* @__PURE__ */ new Map();
  pendingReplyReaders = /* @__PURE__ */ new Map();
  timer;
  hostTickDelay = IDLE_HOST_TICK_MS;
  trackedTickSessions = /* @__PURE__ */ new Set();
  pendingTickSessions = /* @__PURE__ */ new Set();
  sessionEventTimer;
  watchingSessionEvents = false;
  layoutChecks = /* @__PURE__ */ new Map();
  integrationVersionChecks = /* @__PURE__ */ new Map();
  lastSnapshotTempSweep = 0;
  tickWork;
  disposed = false;
  allowedSources = /* @__PURE__ */ new Set();
  modelWrites = /* @__PURE__ */ new Set();
  conversationWrite = Promise.resolve();
  legacyConversationChecks = /* @__PURE__ */ new Map();
  get supportsWorkbenchCleanup() {
    return Boolean(this.host.directWorktreeCleanupOnly || this.host.workbenchCleanupActions);
  }
  activate() {
    const unwatch = this.host.subscribeSessionEvents?.((sessionId, event) => {
      if (this.disposed || typeof sessionId !== "string") return;
      if (event.type === "model/selection" && sessionId.startsWith("session-comparison-")) {
        void this.trackModelWrite(this.rememberLayoutModel(sessionId)).catch(() => void 0);
      }
      if (workbenchUserMessage(event)) {
        this.conversationWrite = this.conversationWrite.then(() => this.recordWorkbenchMessage(sessionId, event)).catch(() => void 0);
      }
      if ((event.type === "turn/start" || event.type === "turn/end" || event.type === "user/message" || event.type === "agent/inbox/spliced" || event.type === "working-directory/change") && (this.trackedTickSessions.has(sessionId) || sessionId.startsWith("session-comparison-"))) {
        this.pendingTickSessions.add(sessionId);
        this.scheduleSessionEventTick();
      }
    });
    this.watchingSessionEvents = typeof unwatch === "function";
    const maintenance = Promise.all([this.maintainSnapshotStorage(true), this.recoverWorkbenchArchives()]).catch(() => void 0);
    void this.tick().catch(() => void 0).finally(() => this.scheduleHostTick());
    return async () => {
      this.disposed = true;
      if (typeof unwatch === "function") unwatch();
      if (this.timer) clearTimeout(this.timer);
      if (this.sessionEventTimer) clearTimeout(this.sessionEventTimer);
      await Promise.allSettled([
        maintenance,
        this.tickWork,
        this.conversationWrite,
        ...this.modelWrites,
        ...this.locks.values(),
        ...[...this.workbenchPreparations.values()].map((preparation) => preparation.completion)
      ]);
    };
  }
  scheduleHostTick() {
    if (this.disposed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = void 0;
      const running = this.tickWork;
      void (running ? running.catch(() => void 0).then(() => this.tick()) : this.tick()).catch(() => void 0).finally(() => this.scheduleHostTick());
    }, this.hostTickDelay);
    this.timer.unref?.();
  }
  scheduleSessionEventTick() {
    if (this.disposed || this.tickWork || this.sessionEventTimer || !this.pendingTickSessions.size) return;
    this.sessionEventTimer = setTimeout(() => {
      this.sessionEventTimer = void 0;
      if (this.pendingTickSessions.size) void this.tick(true).catch(() => void 0);
    }, SESSION_EVENT_TICK_MS);
    this.sessionEventTimer.unref?.();
  }
  async recordWorkbenchMessage(sessionId, event) {
    const ids = new Set((await this.store.readMetadata()).runs.filter((run) => !hasWorkbenchConversation(run) && run.routes.some((route) => !route.detachedAt && route.sessionId === sessionId && isWorkbenchMessage(run, route, event))).map((run) => run.id));
    if (ids.size) await this.store.update((db) => {
      for (const run of db.runs) if (ids.has(run.id)) run.conversationStarted = true;
    }, false, false);
  }
  async workbenchConversation(run) {
    if (run.workbenchDeletion) return true;
    if (hasWorkbenchConversation(run)) return true;
    if (run.conversationStarted === false || run.sourceAtSeq === void 0) return false;
    let check = this.legacyConversationChecks.get(run.id);
    if (!check) {
      check = (async () => {
        for (const route of run.routes) {
          for (const attempt of [route, ...route.priorAttempts ?? []]) {
            if (!attempt.cwd || attempt.sessionId === run.sourceSessionId && !attempt.dispatches?.length) continue;
            const events = await this.native.readOwnEvents(attempt.sessionId).catch(() => []);
            if (events.some((event) => isWorkbenchMessage(run, { ...attempt, dispatches: attempt.dispatches ?? [] }, event))) return true;
          }
        }
        return false;
      })();
      if (run.phase !== "preparing") this.legacyConversationChecks.set(run.id, check);
    }
    return check;
  }
  locked(id, fn) {
    const next = (this.locks.get(id) ?? Promise.resolve()).catch(() => void 0).then(() => this.host.enableSnapshotCleanup ? this.store.withSnapshotActivity(fn) : fn());
    this.locks.set(id, next);
    void next.finally(() => {
      if (this.locks.get(id) === next) this.locks.delete(id);
    }).catch(() => void 0);
    return next;
  }
  prepareWorkbenchInBackground(id, prepare) {
    const completion = this.locked(id, async () => {
      const modelWrites = /* @__PURE__ */ new Set();
      preparation.modelWrites = modelWrites;
      try {
        await prepare();
      } finally {
        preparation.modelWrites = void 0;
        await Promise.allSettled(modelWrites);
      }
    }).catch((error) => this.fail(id, error));
    const preparation = { completion };
    this.workbenchPreparations.set(id, preparation);
    void completion.finally(() => {
      if (this.workbenchPreparations.get(id) === preparation) this.workbenchPreparations.delete(id);
    });
    return completion;
  }
  maintainSnapshotStorage(startup = false) {
    if (!this.host.enableSnapshotCleanup) return startup ? this.store.maintenance() : Promise.resolve();
    const cleanTemp = Date.now() - this.lastSnapshotTempSweep >= 60 * 6e4;
    if (cleanTemp) this.lastSnapshotTempSweep = Date.now();
    return this.store.maintainSnapshots(cleanTemp);
  }
  broadcastAdmissionPending(sessionId) {
    return this.locks.has(`broadcast:${sessionId}`);
  }
  async read(id, db, requireSnapshots = true) {
    return this.requireReadableRun(await this.store.readRun(id, db, requireSnapshots));
  }
  async readRunMetadata(id, db) {
    return this.requireReadableRun(await this.store.readRunMetadata(id, db));
  }
  requireReadableRun(run) {
    if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u6B21\u65B9\u6848\u5BF9\u6BD4\u3002", 404);
    if (run.workbenchDeletion) throw new ComparisonError("busy", "\u7EC4\u5408\u4F1A\u8BDD\u6B63\u5728\u5220\u9664\u3002\u8BF7\u56DE\u5230\u9879\u76EE\u4FA7\u680F\u67E5\u770B\u3002", 409);
    return run;
  }
  mutate(id, change, releaseSnapshots = false, view) {
    return this.store.update((db) => {
      const run = db.runs.find((r) => r.id === id);
      if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u6B21\u65B9\u6848\u5BF9\u6BD4\u3002", 404);
      change(run, db);
      run.updatedAt = now();
      return structuredClone(run);
    }, releaseSnapshots && this.host.enableSnapshotCleanup, view === "workbench" ? false : id);
  }
  async gitStatus(id, routeId, activeOnly = false) {
    const db = await this.store.readMetadata();
    const run = this.requireReadableRun(db.runs.find((candidate) => candidate.id === id));
    const route = routeId ? run.routes.find((candidate) => candidate.id === routeId) : void 0;
    if (routeId && (!route?.cwd || route.cleanedAt || route.releasedWorktree || route.detachedAt)) {
      throw new ComparisonError("bad-state", "\u6240\u9009\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
    const sharedCheckouts = /* @__PURE__ */ new Set();
    for (const candidate of run.routes) {
      if (candidate.repoRoot && this.sharedAcrossWorkbenches(db, run.id, candidate.repoRoot, candidate.sessionId)) {
        sharedCheckouts.add(candidate.repoRoot);
      }
    }
    return comparisonGitStatus(run, sharedCheckouts, route, activeOnly);
  }
  async settings() {
    return this.store.readSettings();
  }
  async saveSettings(value, modelChanges) {
    const settings = validateComparisonSettings(value);
    const changes = layoutModelChanges(modelChanges);
    if (settings.worktree?.location === "custom") settings.worktree.directory = await this.checkedDirectory(settings.worktree.directory);
    await this.store.update((db) => {
      const preferences = comparisonPreferences(db.settings);
      for (const run of db.runs) {
        run.stopOthersOnSelect ??= db.settings.stopOthersOnSelect;
        run.collapseUnselected ??= preferences.collapseUnselected;
        run.remindWorktreeCleanup ??= preferences.remindWorktreeCleanup;
      }
      settings.standaloneCwd = db.settings.standaloneCwd;
      settings.layoutModels = db.settings.layoutModels;
      db.settings = settings;
      const time = Date.now();
      for (const change of changes) writeLayoutModel(db, change, { time });
    }, false, false);
    return settings;
  }
  trackModelWrite(operation) {
    this.modelWrites.add(operation);
    const remove = () => {
      this.modelWrites.delete(operation);
    };
    void operation.then(remove, remove);
    return operation;
  }
  async layoutRunForSession(sessionId) {
    return (await this.store.readMetadata()).runs.find((run) => run.entry === "standalone" && run.layout && !run.dismissedAt && run.routes.some((route) => route.sessionId === sessionId && route.cwd && !route.cleanedAt));
  }
  async rememberLayoutModel(sessionId) {
    const run = await this.layoutRunForSession(sessionId);
    if (run) await this.rememberLayoutModels(run, sessionId);
  }
  async rememberLayoutModels(run, sessionId) {
    const layout = run.layout;
    if (run.entry !== "standalone" || !layout || run.dismissedAt) return;
    const db = await this.store.readMetadata();
    const updates = await Promise.all(run.routes.filter((route) => !route.cleanedAt && !route.detachedAt).map(async (route, index) => {
      if (!route.cwd || route.cleanedAt || route.detachedAt || sessionId && sessionId !== route.sessionId) return;
      const slot = route.layoutModelSlot ?? { layout, index };
      const selection = await this.native.readLayoutModelSelection(route.sessionId);
      if (!selection || !Number.isSafeInteger(selection.time) || !Number.isSafeInteger(selection.seq)) return;
      if (!sessionId && route.layoutModelSince !== void 0 && selection.time <= route.layoutModelSince) return;
      const revision = { time: selection.time, sessionId: route.sessionId, seq: selection.seq };
      if (newerLayoutModel(revision, db.layoutModelRevisions?.[slot.layout]?.[slot.index])) return { slot, model: selection.model, revision };
    }));
    if (!updates.some(Boolean)) return;
    await this.store.update((state) => {
      const current = state.runs.find((saved) => saved.id === run.id);
      if (current?.layout !== layout || current.dismissedAt) return;
      for (const update of updates) {
        if (!update) continue;
        const { slot, model, revision } = update;
        const route = current.routes.find((route2) => route2.sessionId === revision.sessionId);
        if (!route || route.cleanedAt || route.detachedAt || !newerLayoutModel(revision, state.layoutModelRevisions?.[slot.layout]?.[slot.index])) continue;
        writeLayoutModel(state, { ...slot, model }, revision);
      }
    }, false, false);
  }
  changeWindowModel(run, sessionId, change) {
    const write = async () => {
      const current = await this.read(run.id);
      this.requireActiveRun(current);
      if (!current.routes.some((route) => route.sessionId === sessionId && route.cwd && !route.cleanedAt)) {
        throw new ComparisonError("not-found", "\u6B64\u7A97\u53E3\u5DF2\u66F4\u6362\u4F1A\u8BDD\u3002", 404);
      }
      return change(current);
    };
    const modelWrites = this.workbenchPreparations.get(run.id)?.modelWrites;
    const ready = run.routes.some((route) => route.sessionId === sessionId && route.cwd && !route.cleanedAt && !route.detachedAt && !route.releasedWorktree && !route.pendingWorkspace && !["pending", "preparing"].includes(route.phase));
    const initializingToolBroadcast = run.trigger === "tool" && run.phase === "preparing" && run.question && !run.routes.some((route) => route.additionRequestId);
    if (!modelWrites || !ready || run.gitSetupRequired || run.archivedAt || run.workbenchArchiveRollback || run.workbenchDeletion || run.phase !== "preparing" && run.phase !== "running" || initializingToolBroadcast) return this.locked(run.id, write);
    const operation = this.locked(`window-model:${sessionId}`, write);
    modelWrites.add(operation);
    const remove = () => {
      modelWrites.delete(operation);
    };
    void operation.then(remove, remove);
    return operation;
  }
  selectLayoutModel(sessionId, selection) {
    return this.trackModelWrite((async () => {
      const run = await this.layoutRunForSession(sessionId);
      if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u6B64\u5E03\u5C40\u4E2D\u7684\u7A97\u53E3\u3002", 404);
      return this.changeWindowModel(run, sessionId, async (current) => {
        const result = await this.native.selectLayoutModel(sessionId, selection);
        await this.rememberLayoutModels(current, sessionId);
        return result;
      });
    })());
  }
  async readTaskModel(sessionId) {
    return this.native.readManagedModelSelection(sessionId);
  }
  async selectTaskModel(sessionId, selection) {
    const run = (await this.store.read()).runs.find((candidate) => candidate.nativeWorkbench && candidate.entry === "task" && candidate.routes.some((route) => route.sessionId === sessionId && !isNativeMainline(candidate, route)));
    if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u6B64\u4EFB\u52A1\u4E2D\u7684\u5916\u63F4\u7A97\u53E3\u3002", 404);
    return this.changeWindowModel(run, sessionId, async () => {
      const result = await this.native.selectTaskModel(sessionId, selection);
      await this.mutate(run.id, (saved) => {
        const route = saved.routes.find((candidate) => candidate.sessionId === sessionId);
        const missingModel = "\u8BF7\u5728\u6B64\u7A97\u53E3\u9009\u62E9\u6A21\u578B\uFF0C\u7136\u540E\u7EE7\u7EED\u672C\u6B21\u8BF7\u6C42\u3002";
        if (route.error === missingModel) route.error = void 0;
        for (const dispatch of route.dispatches) {
          if (dispatch.phase === "not-sent" && dispatch.error === missingModel) dispatch.error = void 0;
        }
      });
      return result;
    });
  }
  async checkedDirectory(path) {
    const value = directorySetting(path, "\u5DE5\u4F5C\u7A7A\u95F4");
    if (!value) throw new ComparisonError("workspace-required", "\u8BF7\u9009\u62E9\u5DE5\u4F5C\u7A7A\u95F4\u3002");
    try {
      const directory2 = await realpath7(value);
      if ((await stat(directory2)).isDirectory()) return directory2;
    } catch {
    }
    throw new ComparisonError("bad-request", "\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u8BBF\u95EE\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\uFF1A" + value);
  }
  async registeredProjects() {
    const workspaces = await this.host.listProjects?.() ?? [];
    return Array.isArray(workspaces) ? workspaces : [];
  }
  async projects() {
    const rows = await this.registeredProjects();
    const projects = /* @__PURE__ */ new Map();
    for (const row of rows) {
      if (typeof row?.path !== "string") continue;
      const path = await this.checkedDirectory(row.path).catch(() => void 0);
      if (path && !projects.has(path)) {
        projects.set(path, { path, name: typeof row.title === "string" && row.title.trim() ? row.title.trim() : basename3(path) || path });
      }
    }
    return [...projects.values()];
  }
  async standaloneDirectory(requested, contextSessionId, nativeWorkbench = false) {
    let value = requested;
    let confirmed = true;
    let origin = "selected";
    if (value === void 0 && contextSessionId) {
      const sessionId = text(contextSessionId, "\u5F53\u524D\u9879\u76EE\u4F1A\u8BDD", 240);
      const workspace = (await this.registeredProjects()).find((item) => item?.sessionIds?.includes(sessionId));
      const { runs } = await this.store.readMetadata();
      let original = runs.find((run) => run.routes.some((route) => ownsSession(route, sessionId)));
      const visited = /* @__PURE__ */ new Set();
      while (original?.parentRunId && !visited.has(original.id)) {
        visited.add(original.id);
        const parent = runs.find((run) => run.id === original.parentRunId);
        if (!parent) break;
        original = parent;
      }
      const observed = typeof workspace?.path !== "string" && !original ? await this.native.observe(sessionId).catch((error) => {
        if (!nativeWorkbench) throw error;
      }) : void 0;
      value = typeof workspace?.path === "string" ? workspace.path : original?.sourceCwd ?? observed?.cwd;
      confirmed = nativeWorkbench || typeof workspace?.path === "string" || Boolean(original);
      origin = "context";
    }
    if (nativeWorkbench && !value) {
      const { standaloneCwd } = await this.settings();
      const last = standaloneCwd && await this.checkedDirectory(standaloneCwd).catch(() => void 0);
      value = last || (await this.projects())[0]?.path;
      origin = last ? "recent" : "context";
      confirmed = false;
    }
    if (value === void 0 || value === "") return { cwd: "" };
    return { cwd: await this.checkedDirectory(value), origin, confirmed };
  }
  async prepareStandalone(cwd, contextSessionId, _layoutManaged = false, nativeWorkbench = false) {
    const workspace = this.standaloneDirectory(cwd, contextSessionId, nativeWorkbench).then(async (directory3) => {
      if (!directory3.cwd) return { directory: directory3 };
      if (nativeWorkbench) return { directory: directory3, git: await this.inspectGit(directory3.cwd) };
      try {
        return { directory: directory3, code: await inspectSnapshotSource(directory3.cwd) };
      } catch (error) {
        return { directory: directory3, codeError: message(error) };
      }
    });
    const [{ directory: directory2, ...inspection }, settings, models] = await Promise.all([
      workspace,
      this.settings(),
      this.options.models?.().catch(() => []) ?? []
    ]);
    const result = {
      ...nativeWorkbench && this.native.canCreateWorkbench() ? { nativeWorkbench: true } : {},
      source: { sessionId: "", cwd: directory2.cwd, active: false, children: [], childrenKnown: true },
      ...inspection,
      settings,
      models,
      capabilities: this.native.capabilities(),
      workspaceOrigin: directory2.origin,
      workspaceRequired: !directory2.cwd || directory2.confirmed === false
    };
    if (directory2.cwd) {
      if (result.nativeWorkbench) result.source.branch = result.git?.branch;
      else await this.addWorktreeOptions(result);
    }
    return result;
  }
  async inspectGit(cwd, options) {
    const directory2 = await this.checkedDirectory(cwd);
    try {
      return await inspectWorkbenchGit(directory2, options);
    } catch (error) {
      if (!this.host.validateWorkbenchGitBeforeCreation || error instanceof ComparisonError) throw error;
      throw new ComparisonError("workspace-git-invalid", "\u5F53\u524D\u9879\u76EE\u7684 Git \u72B6\u6001\u65E0\u6CD5\u8BFB\u53D6\u3002\u8BF7\u5148\u68C0\u67E5\u4ED3\u5E93\u662F\u5426\u5B8C\u6574\uFF0C\u6216\u9009\u62E9\u5176\u4ED6\u9879\u76EE\u3002");
    }
  }
  async previewInitialGit(cwd) {
    return previewInitialGitCommit(await this.checkedDirectory(cwd));
  }
  async commitInitialGit(cwd, fingerprint, paths) {
    if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) {
      throw new ComparisonError("bad-request", "\u8BF7\u786E\u8BA4\u9996\u4E2A\u63D0\u4EA4\u7684\u6587\u4EF6\u3002");
    }
    const directory2 = await this.checkedDirectory(cwd);
    const { root } = await inspectWorkbenchGit(directory2, { includeDirty: false });
    return this.locked(`git:init:${root}`, () => createInitialGitCommit(directory2, fingerprint, paths));
  }
  async recordGitLaunch(git) {
    if (git.status !== "ready" || !git.head) throw new ComparisonError("git-setup-required", "\u8BF7\u786E\u8BA4\u9879\u76EE\u7684\u9996\u4E2A Git \u63D0\u4EA4\uFF0C\u4EE5\u4FBF\u521B\u5EFA\u72EC\u7ACB\u5DE5\u4F5C\u6811\u3002");
    const cwdRelative = relative5(git.root, git.cwd).split(sep5).join("/") || ".";
    if (this.host.validateWorkbenchGitBeforeCreation) await assertCommittedWorkbenchCompatibility(git.root, cwdRelative, git.head);
    else await assertCommittedWorkbenchDirectory(git.root, cwdRelative, git.head);
    return {
      mergeTarget: { cwd: git.root, branch: git.branch, repositoryIdentity: await readComparisonRepositoryIdentity(git.root) },
      gitWarning: git.dirty ? "\u65B0\u7A97\u53E3\u4ECE\u5171\u540C\u63D0\u4EA4\u5F00\u59CB\uFF0C\u4E0D\u5305\u542B\u539F\u76EE\u5F55\u7684\u672A\u63D0\u4EA4\u6539\u52A8\u3002\u539F\u76EE\u5F55\u53CA\u5176\u6539\u52A8\u4F1A\u4FDD\u7559\u3002" : void 0
    };
  }
  async assertLaunchSnapshot(target, snapshot) {
    const git = target && await this.inspectGit(target.cwd, { includeDirty: false });
    if (!target || !snapshot || snapshot.repositoryIdentity !== target.repositoryIdentity || snapshot.repoRoot !== target.cwd || git?.status !== "ready" || git.branch !== target.branch || git.head !== snapshot.baseCommit) {
      throw new ComparisonError("source-changed", "\u9879\u76EE\u7684\u4ED3\u5E93\u3001\u5206\u652F\u6216\u5171\u540C\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
    }
  }
  async addWorktreeOptions(result) {
    const root = result.code?.repoRoot ?? await gitWorktreeRoot(result.source.cwd).catch(() => void 0);
    if (!root) return;
    const [branch, worktrees] = await Promise.all([
      gitWorktreeBranch(root).catch(() => void 0),
      registeredWorktrees(root).catch(() => void 0)
    ]);
    result.source.branch = branch;
    result.worktrees = worktrees;
  }
  async worktreeOptions(id) {
    const db = await this.store.readMetadata();
    const run = this.requireReadableRun(db.runs.find((candidate) => candidate.id === id));
    const root = await gitWorktreeRoot(run.sourceCwd).catch(() => void 0);
    if (!root) return { git: false, canCreate: false, worktrees: [] };
    const [head, mainlineRoot, branches, { worktrees, removalPaths }] = await Promise.all([
      gitWorktreeHead(root),
      run.mainline?.cwd && run.mainline.phase !== "unavailable" ? gitWorktreeRoot(run.mainline.cwd).catch(() => void 0) : void 0,
      listLocalBranches(root),
      this.host.directWorktreeCleanupOnly ? gitWorktreeChooserEntries(root) : registeredWorktrees(root, { includeRoot: true }).then((worktrees2) => ({ worktrees: worktrees2, removalPaths: /* @__PURE__ */ new Set() }))
    ]);
    const owners = /* @__PURE__ */ new Map();
    for (const route of run.routes) {
      if (!route.cwd || route.cleanedAt || route.detachedAt) continue;
      owners.set(route.repoRoot ?? route.cwd, route.title);
    }
    if (mainlineRoot) owners.set(mainlineRoot, "\u4E3B\u7EBF");
    const { runs, projectWorktrees } = db;
    const quarantines = this.worktreeQuarantines(runs);
    const available = worktrees.filter((tree) => !quarantines.some((path) => within2(path, tree.path)));
    const containsProject = projectCleanupScope(run.sourceCwd, root);
    const cleanupTargets = /* @__PURE__ */ new Map();
    const registerTarget = (id2, path, allocation) => {
      if (!allocation?.linked?.ready || !allocation.linked.directoryIdentity || allocation.path !== path) return;
      const existing = cleanupTargets.get(path);
      cleanupTargets.set(path, existing === void 0 || existing?.id === id2 ? { id: id2, branch: allocation.branch } : null);
    };
    const registerRetained = (id2, old) => {
      if (old.routeKey && !old.purgedAt && !old.quarantinePath && !old.directDeleteIntent && !old.recyclePending) {
        registerTarget(id2, old.path, old.allocation);
      }
    };
    for (const old of projectWorktrees ?? []) {
      if (containsProject(old.projectCwd, old.allocation?.linked?.repoRoot)) registerRetained(old.id, old);
    }
    for (const candidate of runs) {
      if (!inProjectCleanup(candidate, containsProject) || candidate.workbenchArchiveRollback) continue;
      for (const route of candidate.routes) {
        if (route.detachedAt && route.cwd && route.repoRoot && !route.cleanedAt && !route.purgedAt && !route.quarantinePath && !route.directDeleteIntent && (!route.workspace || route.workspace.mode === "create")) {
          registerTarget(windowCleanupId(candidate.id, route.id), route.repoRoot, route.allocatedWorktree);
        }
      }
      for (const old of candidate.retainedWorktrees ?? []) registerRetained(retainedCleanupId(candidate.id, old.id), old);
    }
    const [resumableBranches, projectPaths] = await Promise.all([
      this.supportsWorkbenchCleanup ? this.resumableCheckoutBranches(root, db) : void 0,
      cleanupTargets.size || removalPaths.size ? this.registeredProjects().then((projects) => Promise.all(projects.flatMap(({ path }) => path ? [realpath7(path).catch(() => path)] : []))).catch(() => void 0) : []
    ]);
    return { git: true, canCreate: Boolean(head), branches, resumableBranches, projectWorktree: root, worktrees: available.map((tree) => {
      const owner = owners.get(tree.path);
      const target = cleanupTargets.get(tree.path);
      if (tree.path !== root && removalPaths.has(tree.path) && projectPaths && !projectPaths.some((path) => within2(tree.path, path))) {
        const bindings = this.worktreeBindings(db, tree.path);
        const binding = bindings.find((item) => item.run.id === run.id) ?? bindings[0];
        if (binding) return {
          ...tree,
          cleanupId: gitCleanupId(tree.path),
          releasable: true,
          inUse: binding.run.id === run.id ? binding.route.title : "\u5176\u4ED6\u5DE5\u4F5C\u53F0"
        };
        return { ...tree, cleanupId: gitCleanupId(tree.path), inUse: owner };
      }
      if (owner) return { ...tree, inUse: owner };
      if (tree.path === root || !projectPaths) return tree;
      if (projectPaths.some((path) => within2(tree.path, path))) return tree;
      if (target && tree.branch === target.branch) {
        const overlaps = (path) => path && (within2(tree.path, path) || within2(path, tree.path));
        const occupied = runs.some((candidate) => this.overlapsRunDirectory(candidate, tree.path) || candidate.routes.some((route) => windowCleanupId(candidate.id, route.id) !== target.id && !route.cleanedAt && !route.purgedAt && [route.repoRoot, route.cwd, route.observedWorkspace?.repoRoot].some(overlaps)));
        if (!occupied) return { ...tree, cleanupId: target.id };
      }
      return tree;
    }) };
  }
  worktreeQuarantines(runs) {
    return runs.flatMap((run) => [...run.routes, ...run.retainedWorktrees ?? []].flatMap((entry) => entry.quarantinePath && !entry.purgedAt ? [entry.quarantinePath] : []));
  }
  async createProjectWorktree(id, input) {
    const choice = workspaceChoice(input);
    if (choice.mode !== "create") throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u65B0\u5EFA\u5DE5\u4F5C\u6811\u3002");
    return this.locked(id, async () => {
      const run = await this.read(id);
      this.requireActiveRun(run);
      const sourceRoot = await gitWorktreeRoot(run.sourceCwd).catch(() => void 0);
      if (!sourceRoot) throw new ComparisonError("unavailable", "\u65B0\u5EFA\u5DE5\u4F5C\u6811\u9700\u8981 Git \u9879\u76EE\u3002");
      return this.locked("worktree:allocation", async () => {
        const head = await gitWorktreeHead(sourceRoot);
        if (!head) throw new ComparisonError("git-setup-required", "\u8BF7\u5148\u4E3A\u9879\u76EE\u521B\u5EFA\u9996\u4E2A Git \u63D0\u4EA4\u3002");
        const primary = (await listWorktrees(sourceRoot))[0]?.path;
        const projectRoot = primary && await realpath7(primary).catch(() => void 0) || sourceRoot;
        const { path, branch } = await this.worktreeDestination(
          run,
          sourceRoot,
          projectRoot,
          { title: "\u5DE5\u4F5C\u6811", createdAt: now(), suffix: randomUUID().slice(0, 12), choice }
        );
        return createNamedWorktree(sourceRoot, path, branch, choice.baseRef ?? head);
      });
    });
  }
  async openStandalone(input) {
    const key = `standalone:${text(input.clientRequestId, "\u8BF7\u6C42\u6807\u8BC6", 120)}`;
    return this.locked(key, async () => {
      const nativeWorkbench = input.nativeWorkbench === true;
      if (input.layout !== void 0 || nativeWorkbench) await Promise.allSettled([...this.modelWrites]);
      const db = await this.store.readMetadata();
      const existing = db.runs.find((run2) => run2.entry === "standalone" && run2.triggerKey === key);
      if (existing) return await this.store.readRun(existing.id, db);
      const preferences = comparisonPreferences(db.settings, nativeWorkbench);
      const layout = input.layout !== void 0 ? requireLayout(input.layout) : nativeWorkbench ? requireLayout(preferences.defaultLayout === "auto" ? "dual" : preferences.defaultLayout) : void 0;
      const preset = layout ? void 0 : db.settings.presets.find((p) => p.id === (input.presetId ?? preferences.standalonePresetId));
      const gitLaunch = nativeWorkbench && input.requireGitChoice === true;
      const mode = gitLaunch ? input.chatOnly === true ? "plan" : "trial" : input.mode ?? preset?.mode ?? "plan";
      if (mode !== "plan" && mode !== "trial") throw new ComparisonError("bad-request", "\u8FD0\u884C\u65B9\u5F0F\u65E0\u6548\u3002");
      const { cwd, confirmed } = await this.standaloneDirectory(input.cwd, input.contextSessionId, nativeWorkbench);
      if (!cwd || confirmed === false) throw new ComparisonError("workspace-required", "\u8BF7\u9009\u62E9\u5DE5\u4F5C\u7A7A\u95F4\u540E\u518D\u6253\u5F00\u7A97\u53E3\u3002");
      const git = gitLaunch && input.chatOnly !== true ? await this.inspectGit(cwd) : void 0;
      const launch = git && await this.recordGitLaunch(git);
      const gitRoot = !gitLaunch && nativeWorkbench && layout && layout.count > 1 && preferences.standaloneWorktree === "create" ? await gitWorktreeRoot(cwd).catch(() => void 0) : void 0;
      const separateWorktrees = gitLaunch ? Boolean(launch) : Boolean(gitRoot && await gitWorktreeHead(gitRoot));
      const savedModels = layout ? preferences.layoutModels[layout.id] : void 0;
      const slots = layout ? await Promise.all(Array.from({ length: layout.count }, async (_, index) => {
        const saved = savedModels?.[index];
        const model = saved && await this.options.validateModel(saved).then(() => saved, () => void 0);
        const useProject = nativeWorkbench ? !gitLaunch && index === 0 || !separateWorktrees : mode === "plan" && preferences.standaloneWorktree === "current";
        return {
          title: `\u7A97\u53E3 ${index + 1}`,
          generatedTitle: true,
          instruction: "",
          ...model ? { model } : {},
          ...useProject ? { workspace: { mode: "current" } } : {}
        };
      })) : parseSlots(input.slots ?? preset?.slots ?? [{}, {}], true);
      if (!nativeWorkbench) for (const slot of slots) assertWorkspaceMode(slot.workspace, mode);
      const capability = this.native.capabilities();
      if (nativeWorkbench && (gitLaunch ? separateWorktrees : mode === "trial") && this.host.requiresTrialSandbox === true && !capability.trial) {
        throw new ComparisonError("unavailable", "\u5F53\u524D\u7CFB\u7EDF\u6CA1\u6709\u53EF\u9A8C\u8BC1\u7684\u5019\u9009\u5DE5\u4F5C\u533A\u5199\u5165\u6C99\u7BB1\u3002");
      }
      if (nativeWorkbench ? !this.native.canCreateWorkbench() : !capability[mode]) {
        throw new ComparisonError("unavailable", capability.reason || "\u5F53\u524D \u5BBF\u4E3B \u4E0D\u652F\u6301\u6B64\u8FD0\u884C\u65B9\u5F0F\u3002");
      }
      if (!layout) {
        for (const slot of slots) if (slot.model) await this.options.validateModel(slot.model);
      }
      if (!Array.isArray(input.includeUntracked ?? []) || (input.includeUntracked ?? []).some((p) => typeof p !== "string")) {
        throw new ComparisonError("bad-request", "\u6587\u4EF6\u9009\u62E9\u65E0\u6548\u3002");
      }
      const id = randomUUID();
      const taskId = `standalone-${id}`;
      const run = {
        id,
        entry: "standalone",
        layout: layout?.id,
        taskId,
        sourceSessionId: taskId,
        sourceCwd: cwd,
        conversationStarted: false,
        ...nativeWorkbench ? { nativeWorkbench: true, sourceAtSeq: -1 } : {},
        ...gitLaunch ? { gitLaunch: true, ...launch || { chatOnly: true } } : {},
        createdAt: now(),
        updatedAt: now(),
        trigger: "manual",
        triggerKey: key,
        phase: "preparing",
        question: "",
        mode,
        presetId: preset?.id,
        testCommand: command(input.testCommand ?? preset?.testCommand),
        attachments: [],
        worktree: structuredClone(preferences.worktree),
        stopOthersOnSelect: db.settings.stopOthersOnSelect,
        collapseUnselected: preferences.collapseUnselected,
        remindWorktreeCleanup: preferences.remindWorktreeCleanup,
        includeUntracked: input.includeUntracked ?? [],
        routes: slots.map((slot) => {
          const routeId = randomUUID();
          return {
            ...slot,
            id: routeId,
            sessionId: `session-comparison-${routeId}-1`,
            phase: "pending",
            attempt: 1,
            dispatches: []
          };
        })
      };
      await this.store.update((state) => {
        state.runs.push(run);
        state.settings.standaloneCwd = cwd;
      }, false, false);
      const prepare = () => this.advance(id, input.expectedFingerprint);
      if (nativeWorkbench) this.prepareWorkbenchInBackground(id, prepare);
      else void this.locked(id, prepare).catch((error) => this.fail(id, error));
      return run;
    });
  }
  async prepare(sourceSessionId, nativeWorkbench = false) {
    const source = await this.native.observe(text(sourceSessionId, "\u6765\u6E90\u4F1A\u8BDD", 240));
    const result = {
      ...nativeWorkbench && this.native.canCreateWorkbench() ? { nativeWorkbench: true } : {},
      source: {
        sessionId: source.sessionId,
        cwd: source.cwd,
        active: source.activeTurnStartSeq !== null || source.status === "running",
        model: source.model,
        children: source.children,
        childrenKnown: source.childrenKnown,
        latestCompletedSeq: latestSafeBoundary(source.events)
      },
      settings: await this.settings(),
      models: await this.options.models?.().catch(() => []) ?? [],
      capabilities: this.native.capabilities()
    };
    if (nativeWorkbench) result.git = await this.inspectGit(source.cwd);
    else {
      try {
        result.code = await inspectSnapshotSource(source.cwd);
      } catch (error) {
        result.codeError = message(error);
      }
    }
    await this.addWorktreeOptions(result);
    return result;
  }
  async start(input, trigger = { kind: "manual" }) {
    const sourceId = text(input.sourceSessionId, "\u6765\u6E90\u4F1A\u8BDD", 240);
    return this.locked(`source:${sourceId}`, async () => {
      const db = await this.store.readMetadata();
      if (db.runs.some((run2) => run2.workbenchDeletion?.some((session) => session.sessionId === sourceId))) {
        throw new ComparisonError("busy", "\u6765\u6E90\u4F1A\u8BDD\u6B63\u5728\u5220\u9664\u3002", 409);
      }
      const triggerKey = trigger.kind === "tool" ? trigger.key : input.clientRequestId ? `client:${text(input.clientRequestId, "\u8BF7\u6C42\u6807\u8BC6", 120)}` : void 0;
      if (triggerKey) {
        const previous = db.runs.find((r) => r.sourceSessionId === sourceId && r.triggerKey === triggerKey);
        if (previous) return await this.store.readRun(previous.id, db);
      }
      if (trigger.kind === "manual" && input.nativeWorkbench === true && input.resumeExisting === true) {
        const active = db.runs.filter((run2) => activeSourceWorkbench(run2, sourceId));
        const existing = active.filter(waitingForWorkbenchPreparation).at(-1) ?? active.at(-1);
        if (existing) return await this.store.readRun(existing.id, db);
      }
      if (trigger.kind === "tool") {
        if (db.settings.automatic === "manual") throw new ComparisonError("disabled", "\u81EA\u52A8\u8C03\u7528\u5DF2\u5173\u95ED\uFF0C\u8BF7\u4F7F\u7528\u624B\u52A8\u65B9\u6848\u5BF9\u6BD4\u5165\u53E3\u3002");
        const existing = !input.nativeWorkbench && db.runs.find((r) => !r.archivedAt && r.sourceSessionId === sourceId && (trigger.key && r.triggerKey === trigger.key || ["waiting_source", "preparing", "running"].includes(r.phase)));
        if (existing) return await this.store.readRun(existing.id, db);
        const owning = db.runs.find((r) => !r.nativeWorkbench && r.routes.some((c) => ownsSession(c, sourceId)));
        if (owning && db.continuations[owning.taskId]?.sessionId !== sourceId) {
          throw new ComparisonError("recursive-comparison", "\u6BD4\u8F83\u4E2D\u7684\u5019\u9009\u7A97\u53E3\u4E0D\u80FD\u518D\u6B21\u81EA\u52A8\u521B\u5EFA\u5019\u9009\u3002");
        }
      }
      const preferences = comparisonPreferences(db.settings);
      const preset = db.settings.presets.find((p) => p.id === (input.presetId ?? preferences.taskPresetId));
      if (input.nativeWorkbench === true) {
        if (input.presetId && !preset) throw new ComparisonError("needs-configuration", "\u627E\u4E0D\u5230\u6307\u5B9A\u7684\u4EFB\u52A1\u9884\u8BBE\u3002");
        return this.openNativeTask(sourceId, input, trigger, triggerKey, preset, db);
      }
      if (input.windowCount !== void 0) throw new ComparisonError("unavailable", "\u6307\u5B9A\u7A97\u6570\u9700\u8981\u539F\u751F\u4F1A\u8BDD\u5DE5\u4F5C\u53F0\u3002");
      if (trigger.kind === "tool" && !preset) throw new ComparisonError("needs-configuration", "\u8BF7\u5148\u5728" + BRAND_NAME + "\u7684\u65B9\u6848\u5BF9\u6BD4\u8BBE\u7F6E\u4E2D\u4FDD\u5B58\u6A21\u578B\u9884\u8BBE\u3002");
      const slots = validateComparisonSlots(trigger.kind === "tool" ? preset?.slots : input.slots ?? preset?.slots);
      const mode = input.mode ?? preset?.mode ?? "plan";
      if (mode !== "plan" && mode !== "trial") throw new ComparisonError("bad-request", "\u8FD0\u884C\u65B9\u5F0F\u65E0\u6548\u3002");
      for (const slot of slots) assertWorkspaceMode(slot.workspace, mode);
      if (trigger.kind === "tool" && mode !== preset?.mode) throw new ComparisonError("mode-not-allowed", "\u6A21\u578B\u5FC5\u987B\u4F7F\u7528\u7528\u6237\u9884\u8BBE\u7684\u8FD0\u884C\u65B9\u5F0F\u3002");
      const capability = this.native.capabilities();
      if (!capability[mode]) throw new ComparisonError("unavailable", capability.reason || "\u5F53\u524D \u5BBF\u4E3B \u4E0D\u652F\u6301\u6B64\u8FD0\u884C\u65B9\u5F0F\u3002");
      for (const slot of slots) await this.options.validateModel(slot.model);
      const source = await this.native.observe(sourceId);
      if (source.origin === "subagent") throw new ComparisonError("subagent-source", "\u8BF7\u4ECE\u4E3B\u7EBF\u4F1A\u8BDD\u53D1\u8D77\u65B9\u6848\u5BF9\u6BD4\uFF0C\u5B50\u4EFB\u52A1\u7531\u539F\u4E3B\u7EBF\u7EE7\u7EED\u7BA1\u7406\u3002");
      if (trigger.kind === "tool" && (source.activeTurnStartSeq === null || typeof trigger.callId !== "string" || !trigger.callId.trim())) {
        throw new ComparisonError("bad-state", "\u65E0\u6CD5\u786E\u8BA4\u5F53\u524D\u6765\u6E90\u56DE\u5408\u7684\u5DE5\u5177\u8C03\u7528\u3002");
      }
      const question = text(input.question, "\u65B0\u95EE\u9898");
      const attachments = input.attachments ?? [];
      if (!Array.isArray(attachments) || attachments.length > 16 || attachments.some((f) => !f || typeof f.name !== "string" || typeof f.type !== "string" || !Number.isSafeInteger(f.size) || f.size < 0)) {
        throw new ComparisonError("bad-request", "\u9644\u4EF6\u6E05\u5355\u65E0\u6548\u3002");
      }
      if (!Array.isArray(input.includeUntracked ?? []) || (input.includeUntracked ?? []).some((p) => typeof p !== "string")) throw new ComparisonError("bad-request", "\u6587\u4EF6\u9009\u62E9\u65E0\u6548\u3002");
      const parent = db.runs.find((r) => r.routes.some((c) => ownsSession(c, sourceId)));
      const startFrom = trigger.kind === "tool" ? "after-team" : input.startFrom ?? preferences.defaultStartFrom;
      if (!["latest-completed", "after-current", "after-team"].includes(startFrom)) throw new ComparisonError("bad-request", "\u4E0A\u4E0B\u6587\u8D77\u70B9\u65E0\u6548\u3002");
      const id = randomUUID();
      const run = {
        id,
        entry: "task",
        taskId: parent?.taskId ?? sourceId,
        sourceSessionId: sourceId,
        sourceCwd: source.cwd,
        conversationStarted: false,
        workbenchName: sourceWorkbenchTitle(source.events),
        createdAt: now(),
        updatedAt: now(),
        trigger: trigger.kind,
        triggerKey,
        phase: startFrom !== "latest-completed" && sourceBusy(source) || latestSafeBoundary(source.events) === null ? "waiting_source" : "preparing",
        startFrom,
        sourceTurnStartSeq: source.activeTurnStartSeq ?? void 0,
        waitStartedAt: now(),
        sourceToolCallId: trigger.kind === "tool" ? trigger.callId : void 0,
        sourceRequestSeq: [...source.events].reverse().find((event) => event.type === "user/message" && (event.data.message ?? event.data).source?.kind === "user")?.seq,
        waitingChildren: startFrom === "after-team" ? (source.children ?? []).filter((child) => child.active || child.status === "unknown").map((child) => ({
          sessionId: child.sessionId,
          parentSessionId: child.parentSessionId,
          baselineSeq: child.lastEventSeq,
          priorTurnEndAt: child.lastTurnEndAt,
          mustAdvance: child.status === "queued"
        })) : void 0,
        question,
        mode,
        presetId: preset?.id,
        testCommand: command(input.testCommand ?? preset?.testCommand),
        worktree: structuredClone(preferences.worktree),
        stopOthersOnSelect: db.settings.stopOthersOnSelect,
        collapseUnselected: preferences.collapseUnselected,
        remindWorktreeCleanup: preferences.remindWorktreeCleanup,
        attachments,
        includeUntracked: input.includeUntracked ?? [],
        parentRunId: parent?.id,
        mainline: {
          sessionId: sourceId,
          title: "\u539F\u4E3B\u7EBF",
          generatedTitle: true,
          cwd: source.cwd,
          model: source.model,
          branch: await gitWorktreeBranch(source.cwd).catch(() => void 0),
          phase: sourceBusy(source) ? "running" : "idle",
          children: source.children ?? [],
          childrenKnown: source.childrenKnown === true
        },
        routes: slots.map((slot) => {
          const routeId = randomUUID();
          return {
            ...slot,
            id: routeId,
            sessionId: `session-comparison-${routeId}-1`,
            phase: "pending",
            attempt: 1,
            dispatches: []
          };
        })
      };
      await this.store.update((state) => {
        if (parent && !state.runs.some((item) => item.id === parent.id)) {
          throw new ComparisonError("source-changed", "\u6765\u6E90\u5DE5\u4F5C\u53F0\u8BB0\u5F55\u5DF2\u79FB\u9664\uFF0C\u8BF7\u4ECE\u5F53\u524D\u4F1A\u8BDD\u91CD\u65B0\u53D1\u8D77\u3002");
        }
        state.runs.push(run);
      }, false, false);
      void this.locked(id, () => this.advance(id, input.expectedFingerprint)).catch((error) => this.fail(id, error));
      return run;
    });
  }
  async openNativeTask(sourceId, input, trigger, triggerKey, preset, db) {
    if (!this.native.canCreateWorkbench()) throw new ComparisonError("unavailable", "\u5F53\u524D \u5BBF\u4E3B \u4E0D\u652F\u6301\u6253\u5F00\u539F\u751F\u4F1A\u8BDD\u5DE5\u4F5C\u53F0\u3002");
    const settings = db.settings;
    const preferences = comparisonPreferences(settings);
    const requestedCount = input.windowCount;
    if (requestedCount !== void 0 && !TASK_LAYOUT_CHOICES.some((choice) => choice.count === requestedCount)) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u4E24\u4E2A\u81F3\u516D\u4E2A\u7A97\u53E3\uFF0C\u5305\u542B\u4E3B\u7EBF\u3002");
    }
    const presetCount = preset && preset.slots.length + 1;
    const count = requestedCount ?? (input.presetId ? presetCount : void 0) ?? db.lastTaskWindowCount ?? presetCount ?? preferences.taskWindowCount;
    const layout = TASK_LAYOUT_CHOICES.find((choice) => choice.count === count) ?? TASK_LAYOUT_CHOICES[0];
    const source = await this.native.observe(sourceId);
    if (source.origin === "subagent") {
      throw new ComparisonError("subagent-source", "\u8BF7\u4ECE\u4E3B\u7EBF\u4F1A\u8BDD\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
    }
    const tool = trigger.kind === "tool";
    if (tool && (source.activeTurnStartSeq === null || !trigger.callId?.trim())) {
      throw new ComparisonError("bad-state", "\u65E0\u6CD5\u786E\u8BA4\u5F53\u524D\u6765\u6E90\u56DE\u5408\u7684\u5DE5\u5177\u8C03\u7528\u3002");
    }
    if (typeof input.question !== "string") throw new ComparisonError("bad-request", "\u65B0\u95EE\u9898\u5FC5\u987B\u662F\u6587\u672C\u3002");
    const question = input.question.trim() ? text(input.question, "\u65B0\u95EE\u9898") : "";
    const gitLaunch = input.requireGitChoice === true;
    const requestedMode = (gitLaunch || !tool ? input.mode : void 0) ?? preset?.mode ?? (gitLaunch ? "trial" : "plan");
    if (requestedMode !== "plan" && requestedMode !== "trial") throw new ComparisonError("bad-request", "\u8FD0\u884C\u65B9\u5F0F\u65E0\u6548\u3002");
    const cwd = await this.checkedDirectory(source.cwd);
    const git = gitLaunch && this.host.validateWorkbenchGitBeforeCreation ? await this.inspectGit(cwd) : void 0;
    const gitRoot = git ? git.status === "missing" ? void 0 : git.root : await gitWorktreeRoot(cwd).catch(() => void 0);
    const committed = git ? git.head : gitRoot && await gitWorktreeHead(gitRoot);
    const launch = gitLaunch && committed ? await this.recordGitLaunch(git ?? await this.inspectGit(cwd)) : void 0;
    const mode = committed ? requestedMode : "plan";
    if (mode === "trial" && this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
      throw new ComparisonError("unavailable", "\u5F53\u524D\u7CFB\u7EDF\u6CA1\u6709\u53EF\u9A8C\u8BC1\u7684\u5019\u9009\u5DE5\u4F5C\u533A\u5199\u5165\u6C99\u7BB1\u3002");
    }
    const configured = Array.from({ length: layout.count - 1 }, (_, index) => preset?.slots[index]);
    const routes = await Promise.all(configured.map(async (slot, index) => {
      const routeId = randomUUID();
      const model = slot?.model && await this.options.validateModel(slot.model).then(() => slot.model, () => void 0);
      return {
        id: routeId,
        title: slot?.title ?? `\u7A97\u53E3 ${index + 1}`,
        instruction: slot?.instruction ?? "",
        model,
        generatedTitle: slot ? slot.generatedTitle : true,
        workspace: gitLaunch ? void 0 : committed ? slot?.workspace : { mode: "current" },
        sessionId: `session-comparison-${routeId}-1`,
        phase: "pending",
        attempt: 1,
        dispatches: []
      };
    }));
    const branch = gitRoot && await gitWorktreeBranch(cwd).catch(() => void 0);
    const children = source.children ?? [];
    const waitForTeam = tool || input.startFrom !== "latest-completed";
    routes.unshift({
      id: "mainline",
      title: "\u4E3B\u7EBF",
      generatedTitle: true,
      sessionId: sourceId,
      model: source.model,
      instruction: "",
      cwd,
      repoRoot: gitRoot ?? cwd,
      branch,
      workspace: { mode: "current" },
      phase: "idle",
      attempt: 1,
      dispatches: []
    });
    const id = randomUUID();
    const needsLayoutConfirm = tool && preferences.agentAutoLayout === "ask";
    const run = {
      id,
      entry: "task",
      nativeWorkbench: true,
      layout: needsLayoutConfirm ? void 0 : layout.layout,
      taskId: sourceId,
      sourceSessionId: sourceId,
      sourceCwd: cwd,
      ...gitLaunch ? { gitLaunch: true, ...launch } : {},
      conversationStarted: false,
      workbenchSourceSeq: lastSourceEvent(source) ?? -1,
      workbenchName: sourceWorkbenchTitle(source.events),
      createdAt: now(),
      updatedAt: now(),
      trigger: trigger.kind,
      triggerKey,
      phase: waitForTeam && sourceBusy(source) ? "waiting_source" : "preparing",
      startFrom: waitForTeam ? "after-team" : "latest-completed",
      sourceTurnStartSeq: source.activeTurnStartSeq ?? void 0,
      sourceToolCallId: trigger.callId,
      sourceRequestSeq: lastUserRequest(source),
      waitStartedAt: now(),
      waitingChildren: waitForTeam ? children.filter((child) => child.active || child.status === "unknown").map((child) => ({
        sessionId: child.sessionId,
        parentSessionId: child.parentSessionId,
        baselineSeq: child.lastEventSeq,
        priorTurnEndAt: child.lastTurnEndAt,
        mustAdvance: child.status === "queued"
      })) : void 0,
      question,
      mode: gitLaunch ? requestedMode : mode,
      presetId: preset?.id,
      testCommand: command((!tool ? input.testCommand : void 0) ?? preset?.testCommand),
      worktree: structuredClone(preferences.worktree),
      includeUntracked: [],
      attachments: [],
      routes,
      mainline: {
        sessionId: sourceId,
        title: "\u4E3B\u7EBF",
        generatedTitle: true,
        cwd,
        model: source.model,
        branch,
        phase: sourceBusy(source) ? "running" : "idle",
        children,
        childrenKnown: source.childrenKnown === true
      },
      stopOthersOnSelect: settings.stopOthersOnSelect,
      collapseUnselected: preferences.collapseUnselected,
      remindWorktreeCleanup: preferences.remindWorktreeCleanup
    };
    if (needsLayoutConfirm) {
      run.phase = "waiting_layout";
      run.waitingLayout = true;
      run.pendingLayout = layout.id;
    }
    await this.store.update((state) => {
      state.runs.push(run);
    });
    if (!needsLayoutConfirm) this.prepareWorkbenchInBackground(id, () => this.advance(id));
    return run;
  }
  /**
   * The user confirmed the window layout for a workbench an agent opened. We size
   * the candidate routes to the chosen layout, then advance — which builds the
   * context snapshot, git base commit and worktrees from the CURRENT source state.
   */
  async confirmLayout(id, layout, mode) {
    const choice = taskLayout(layout);
    return this.locked(id, async () => {
      const run = await this.read(id);
      if (run.phase !== "waiting_layout") {
        throw new ComparisonError("bad-state", "\u8FD9\u4E2A\u5DE5\u4F5C\u53F0\u4E0D\u5728\u7B49\u5F85\u786E\u8BA4\u5E03\u5C40\u3002");
      }
      const settings = await this.settings();
      const preset = settings.presets.find((p) => p.id === run.presetId);
      if (mode !== void 0 && (!run.gitLaunch || mode !== "trial" && mode !== "plan")) {
        throw new ComparisonError("bad-request", "\u8FD0\u884C\u65B9\u5F0F\u65E0\u6548\u3002");
      }
      if (mode === "trial" && run.mergeTarget && this.host.requiresTrialSandbox && !this.native.capabilities().trial) {
        throw new ComparisonError("unavailable", "\u5F53\u524D\u7CFB\u7EDF\u6CA1\u6709\u53EF\u9A8C\u8BC1\u7684\u5019\u9009\u5DE5\u4F5C\u533A\u5199\u5165\u6C99\u7BB1\u3002");
      }
      const targetCandidates = choice.count - 1;
      const hasCommit = !run.gitLaunch && Boolean(await gitWorktreeHead(run.sourceCwd).catch(() => void 0));
      const mainline = run.routes.find((r) => isNativeMainline(run, r));
      const currentCandidates = run.routes.filter((r) => !isNativeMainline(run, r));
      const nextRoutes = await Promise.all(Array.from({ length: targetCandidates }, async (_, index) => {
        const existing = currentCandidates[index];
        if (existing) return existing;
        const slot = preset?.slots[index];
        const routeId = randomUUID();
        const model = slot?.model && await this.options.validateModel(slot.model).then(() => slot.model, () => void 0);
        return {
          id: routeId,
          title: slot?.title ?? `\u7A97\u53E3 ${index + 1}`,
          instruction: slot?.instruction ?? "",
          model,
          generatedTitle: slot ? slot.generatedTitle : true,
          workspace: run.gitLaunch ? void 0 : hasCommit ? slot?.workspace : { mode: "current" },
          sessionId: `session-comparison-${routeId}-1`,
          phase: "pending",
          attempt: 1,
          dispatches: []
        };
      }));
      const updated = await this.mutate(id, (saved, state) => {
        saved.routes = [...mainline ? [mainline] : [], ...nextRoutes];
        saved.layout = choice.layout;
        state.lastTaskWindowCount = choice.count;
        if (mode === "trial" || mode === "plan") saved.mode = mode;
        saved.waitingLayout = void 0;
        saved.pendingLayout = void 0;
        saved.phase = "preparing";
        saved.error = void 0;
      });
      this.prepareWorkbenchInBackground(id, () => this.advance(id));
      return updated;
    });
  }
  async cancelLayout(id) {
    return this.locked(id, async () => {
      const run = await this.read(id);
      if (run.phase === "cancelled") return run;
      if (run.phase !== "waiting_layout") throw new ComparisonError("bad-state", "\u5E03\u5C40\u5DF2\u786E\u8BA4\uFF0C\u8BF7\u5237\u65B0\u5DE5\u4F5C\u53F0\u3002");
      return this.mutate(id, (saved) => {
        saved.phase = "cancelled";
        delete saved.waitingLayout;
        delete saved.pendingLayout;
      });
    });
  }
  async fail(id, error) {
    await this.mutate(id, (run) => {
      if (run.preparationCancelRequested || run.phase === "cancelled") return;
      run.phase = "needs_attention";
      run.error = message(error);
    }).catch(() => void 0);
  }
  async teamReady(run, source) {
    if (source.childrenKnown !== true) throw new ComparisonError("team-unknown", "\u65E0\u6CD5\u786E\u8BA4\u672C\u8F6E\u5B50\u4EFB\u52A1\u72B6\u6001\uFF0C\u8BF7\u68C0\u67E5\u540E\u91CD\u8BD5\uFF1B\u4E5F\u53EF\u4EE5\u660E\u786E\u9009\u62E9\u4F7F\u7528\u5DF2\u6709\u4E0A\u4E0B\u6587\u7ACB\u5373\u5206\u652F\u3002");
    const waiting = [...run.waitingChildren ?? []];
    const anchorSeq = run.sourceTurnStartSeq ?? run.sourceRequestSeq;
    const anchorTime = anchorSeq === void 0 ? void 0 : source.events[anchorSeq]?.time;
    for (const child of source.children ?? []) {
      if ((child.active || Number.isFinite(anchorTime) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt >= anchorTime) && !waiting.some((item) => item.sessionId === child.sessionId)) {
        waiting.push({
          sessionId: child.sessionId,
          parentSessionId: child.parentSessionId,
          baselineSeq: child.lastEventSeq,
          priorTurnEndAt: child.lastTurnEndAt,
          mustAdvance: child.status === "queued"
        });
      }
    }
    for (let index = 0; index < waiting.length; index++) {
      const parentId = waiting[index].parentSessionId;
      if (!parentId || parentId === source.sessionId || waiting.some((item) => item.sessionId === parentId)) continue;
      const parent = source.children?.find((item) => item.sessionId === parentId);
      if (!parent) throw new ComparisonError("team-unknown", "\u65E0\u6CD5\u786E\u8BA4\u5D4C\u5957\u5B50\u4EFB\u52A1\u7684\u7236\u4EFB\u52A1\u72B6\u6001\u3002");
      waiting.push({ sessionId: parent.sessionId, parentSessionId: parent.parentSessionId, baselineSeq: parent.lastEventSeq });
    }
    if (!isDeepStrictEqual(waiting, run.waitingChildren)) await this.mutate(run.id, (value) => {
      value.waitingChildren = waiting;
    });
    let reason = sourceRootBusy(source) ? "\u7B49\u5F85\u4E3B\u7EBF\u5B8C\u6210\u672C\u8F6E\u5E76\u6C47\u603B\u5B50\u4EFB\u52A1\u7ED3\u679C" : "";
    for (const pending of waiting) {
      const child = source.children?.find((item) => item.sessionId === pending.sessionId);
      if (!child || child.status === "unknown") throw new ComparisonError("team-unknown", "\u6709\u5B50\u4EFB\u52A1\u7684\u72B6\u6001\u65E0\u6CD5\u786E\u8BA4\uFF0C\u8BF7\u68C0\u67E5\u540E\u91CD\u8BD5\u3002");
      if (["failed", "interrupted"].includes(child.status)) throw new ComparisonError("team-failed", `${child.title ?? "\u5B50\u4EFB\u52A1"}\u672A\u6B63\u5E38\u5B8C\u6210\uFF0C\u8BF7\u5728\u4E3B\u7EBF\u5904\u7406\u540E\u91CD\u8BD5\u3002`);
      if (child.active) {
        reason = `\u7B49\u5F85${child.title ?? "\u5B50\u4EFB\u52A1"}\u5B8C\u6210`;
        continue;
      }
      if (pending.mustAdvance && (!Number.isFinite(child.lastTurnEndAt) || child.lastTurnEndAt <= (pending.priorTurnEndAt ?? -Infinity))) {
        throw new ComparisonError("team-cancelled", "\u7B49\u5F85\u7684\u5B50\u4EFB\u52A1\u6D88\u606F\u672A\u6267\u884C\u6216\u5DF2\u53D6\u6D88\uFF0C\u8BF7\u5728\u4E3B\u7EBF\u6838\u5BF9\u540E\u91CD\u8BD5\u3002");
      }
      const parent = !pending.parentSessionId || pending.parentSessionId === source.sessionId ? source : await this.native.observe(pending.parentSessionId);
      const settlement = [...parent.childSettlements ?? []].reverse().find((item) => item.sessionId === child.sessionId && Number.isFinite(child.lastTurnEndAt) && item.time >= child.lastTurnEndAt);
      if (settlement?.outcome === "failed") throw new ComparisonError("team-failed", `${child.title ?? "\u5B50\u4EFB\u52A1"}\u7684\u7ED3\u679C\u672A\u901A\u8FC7\u539F\u751F\u6821\u9A8C\uFF0C\u8BF7\u5728\u4E3B\u7EBF\u5904\u7406\u540E\u91CD\u8BD5\u3002`);
      if (!settlement || !hasSummaryAfter(parent, settlement.seq)) {
        reason = `\u7B49\u5F85\u4E3B\u7EBF\u63A5\u6536\u5E76\u6C47\u603B${child.title ?? "\u5B50\u4EFB\u52A1"}\u7684\u7ED3\u679C`;
      }
    }
    if (reason) {
      if (Date.now() - Date.parse(run.waitStartedAt ?? run.createdAt) >= 10 * 6e4) {
        throw new ComparisonError("wait-timeout", "\u5DF2\u7B49\u5F85\u8D85\u8FC7 10 \u5206\u949F\uFF0C\u539F\u4EFB\u52A1\u4ECD\u7EE7\u7EED\u8FD0\u884C\u3002\u53EF\u68C0\u67E5\u4E3B\u7EBF\u540E\u4ECE\u5F53\u524D\u8FDB\u5EA6\u91CD\u65B0\u51C6\u5907\u3002");
      }
      if (run.phase !== "waiting_source" || run.waitReason !== reason) {
        await this.mutate(run.id, (value) => {
          value.phase = "waiting_source";
          value.waitReason = reason;
        });
      }
      return false;
    }
    return true;
  }
  async advance(id, expectedFingerprint) {
    let run = await this.read(id);
    if (run.dismissedAt || run.phase === "waiting_layout" || run.phase === "cancelled" || run.phase === "ready" || run.phase === "needs_attention") return;
    if (run.restoration) {
      await this.prepareRestoration(id);
      return;
    }
    if (run.nativeWorkbench) {
      await this.advanceNativeWorkbench(run);
      return;
    }
    if (run.entry === "standalone" && run.sourceAtSeq === void 0) {
      let snapshot;
      if (!run.layout || run.routes.some((route) => route.workspace?.mode !== "current")) {
        try {
          await inspectSnapshotSource(run.sourceCwd);
          snapshot = await captureComparisonSnapshot(run.sourceCwd, {
            id: `base-${id}-${randomUUID()}`,
            includeUntracked: run.includeUntracked,
            expectedFingerprint
          });
        } catch (error) {
          if (run.mode === "trial" || !/not a git repository/i.test(message(error))) throw error;
        }
      }
      run = await this.mutate(id, (value) => {
        value.sourceAtSeq = -1;
        value.snapshot = snapshot;
        value.snapshotId = snapshot?.id;
        value.baseCommit = snapshot?.baseCommit;
        value.snapshotCapturedAt = now();
        value.contextPartial = false;
      });
    }
    if (run.sourceAtSeq === void 0) {
      const source = await this.native.observe(run.sourceSessionId);
      const parallel = run.startFrom === "latest-completed";
      const afterTeam = run.startFrom === "after-team";
      if (afterTeam) {
        if (source.events.some((event) => event.seq > (run.sourceRequestSeq ?? -1) && event.type === "user/message" && (event.data.message ?? event.data).source?.kind === "user")) {
          throw new ComparisonError("source-changed", "\u4E3B\u7EBF\u5DF2\u6536\u5230\u65B0\u7684\u7528\u6237\u8BF7\u6C42\uFF0C\u8BF7\u4ECE\u5F53\u524D\u4EFB\u52A1\u91CD\u65B0\u53D1\u8D77\u3002");
        }
        if (!await this.teamReady(run, source)) return;
      }
      if (!parallel && run.sourceTurnStartSeq !== void 0) {
        const end = source.events.find((e) => e.type === "turn/end" && e.seq > run.sourceTurnStartSeq);
        if (!end) return;
        const data = end.data;
        if (data?.reason?.kind !== "completed") throw new Error("\u6765\u6E90\u56DE\u5408\u672A\u6B63\u5E38\u5B8C\u6210\u3002\u8BF7\u56DE\u5230\u6765\u6E90\u5904\u7406\u540E\u91CD\u65B0\u53D1\u8D77\u3002");
        if (!afterTeam && source.events.some((e) => e.seq > end.seq && ["turn/start", "user/message"].includes(e.type))) {
          throw new Error("\u6765\u6E90\u5DF2\u8FDB\u5165\u4E4B\u540E\u7684\u56DE\u5408\uFF0C\u672C\u6B21\u8BF7\u6C42\u4E0D\u4F1A\u81EA\u52A8\u6539\u7528\u65B0\u7684\u4E0A\u4E0B\u6587\u3002\u8BF7\u91CD\u65B0\u53D1\u8D77\u3002");
        }
        if (sourceRootBusy(source)) throw new Error("\u6765\u6E90\u5DF2\u7ECF\u5F00\u59CB\u65B0\u56DE\u5408\u6216\u4ECD\u6709\u5F85\u53D1\u6D88\u606F\u3002\u8BF7\u4ECE\u7A33\u5B9A\u8FDB\u5EA6\u91CD\u65B0\u53D1\u8D77\u3002");
      } else if (!parallel && sourceRootBusy(source)) return;
      const boundary = parallel ? latestSafeBoundary(source.events) : source.latestCompletedSeq;
      if (boundary === null) {
        if (parallel) {
          if (run.phase !== "waiting_source") await this.mutate(id, (value) => {
            value.phase = "waiting_source";
          });
          return;
        }
        throw new Error("\u6765\u6E90\u4F1A\u8BDD\u5C1A\u65E0\u53EF\u7EE7\u627F\u7684\u5DF2\u5B8C\u6210\u8F6E\u6B21\u3002\u8BF7\u5B8C\u6210\u4E00\u8F6E\u5BF9\u8BDD\u540E\u518D\u53D1\u8D77\u3002");
      }
      if (run.trigger === "tool" && !run.manualSourceRetry) {
        const durableEvents = await this.native.readDurableEvents(run.sourceSessionId).catch(() => void 0);
        const acknowledgementEnd = source.events.find((event) => event.type === "turn/end" && event.seq > (run.sourceTurnStartSeq ?? Infinity))?.seq;
        if (!durableEvents || !confirmsToolStart(durableEvents, run, acknowledgementEnd ?? boundary)) {
          throw new Error("\u672A\u80FD\u4ECE\u6765\u6E90\u8BB0\u5F55\u786E\u8BA4\u672C\u6B21\u542F\u52A8\u5DE5\u5177\u5DF2\u6210\u529F\u3002\u8BF7\u624B\u52A8\u91CD\u8BD5\u51C6\u5907\u540E\u7EE7\u7EED\u3002");
        }
      }
      validateBoundary(source.events, boundary);
      const beforeHead = lastSourceEvent(source);
      let snapshot;
      let gitSource = false;
      try {
        await inspectSnapshotSource(source.cwd);
        gitSource = true;
      } catch (error) {
        if (run.mode === "trial" || !/not a git repository/i.test(message(error))) throw new Error(`\u65E0\u6CD5\u5EFA\u7ACB\u5171\u540C\u4EE3\u7801\u8D77\u70B9\u3002${message(error)}`);
      }
      if (gitSource) snapshot = await captureComparisonSnapshot(source.cwd, {
        id: `base-${id}-${randomUUID()}`,
        includeUntracked: run.includeUntracked,
        expectedFingerprint: parallel && sourceBusy(source) ? void 0 : expectedFingerprint
      });
      const after = await this.native.observe(run.sourceSessionId);
      if (after.cwd !== source.cwd || afterTeam && (sourceBusy(after) || after.childrenKnown !== true || !isDeepStrictEqual(source.children, after.children)) || !parallel && (sourceRootBusy(after) || after.latestCompletedSeq !== boundary || lastSourceEvent(after) !== beforeHead) || !isDeepStrictEqual(source.events.slice(0, boundary + 1), after.events.slice(0, boundary + 1)) || after.model?.provider !== source.model?.provider || after.model?.model !== source.model?.model || after.agentPreset !== source.agentPreset || after.permissionMode !== source.permissionMode) {
        throw new Error("\u51C6\u5907\u8D77\u70B9\u65F6\u6765\u6E90\u4F1A\u8BDD\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u4ECE\u7A33\u5B9A\u8FDB\u5EA6\u91CD\u65B0\u53D1\u8D77\u3002");
      }
      run = await this.mutate(id, (value) => {
        value.sourceAtSeq = boundary;
        value.sourceCwd = source.cwd;
        value.snapshot = snapshot;
        value.snapshotId = snapshot?.id;
        value.baseCommit = snapshot?.baseCommit;
        value.snapshotCapturedAt = now();
        value.contextPartial = sourceBusy(source) || source.childrenKnown !== true || after.latestCompletedSeq !== boundary || after.activeTurnStartSeq !== null;
        value.phase = "preparing";
        value.error = void 0;
        value.waitReason = void 0;
      });
    }
    for (const route of run.routes) {
      if (route.phase !== "pending" && route.phase !== "preparing") continue;
      await this.prepareRoute(id, route.id);
    }
    await this.refresh(id);
  }
  async advanceNativeWorkbench(run) {
    const { id } = run;
    if (run.preparationCancelRequested) {
      await this.finishWorkbenchPreparationCancellation(id);
      return;
    }
    const cancelled = () => this.workbenchPreparationCancellations.has(id);
    if (cancelled()) return;
    if (run.gitSetupRequired) return;
    if (run.entry === "standalone" && !run.snapshot && run.routes.some((route) => !route.workspace)) {
      const root = await gitWorktreeRoot(run.sourceCwd).catch(() => void 0);
      const commit = root && await gitWorktreeHead(root);
      const snapshot = commit ? await captureCommittedComparisonSnapshot(run.sourceCwd) : void 0;
      if (run.gitLaunch) await this.assertLaunchSnapshot(run.mergeTarget, snapshot);
      if (cancelled()) return;
      run = await this.mutate(id, (saved) => {
        saved.snapshot = snapshot;
        saved.snapshotId = snapshot?.id;
        saved.baseCommit = snapshot?.baseCommit;
        saved.snapshotCapturedAt = snapshot && now();
        if (!snapshot) for (const route of saved.routes) route.workspace = { mode: "current" };
      });
    }
    if (run.sourceAtSeq === void 0) {
      const source = await this.native.observe(run.sourceSessionId);
      const waitForTeam = run.startFrom !== "latest-completed";
      if (source.cwd !== run.sourceCwd) {
        throw new ComparisonError("source-changed", "\u4E3B\u7EBF\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u4ECE\u5F53\u524D\u4EFB\u52A1\u91CD\u65B0\u53D1\u8D77\u3002");
      }
      if (waitForTeam && run.startFrom && (lastUserRequest(source) ?? -1) > (run.sourceRequestSeq ?? -1)) {
        throw new ComparisonError("source-changed", "\u4E3B\u7EBF\u5DF2\u6536\u5230\u65B0\u7684\u7528\u6237\u8BF7\u6C42\uFF0C\u8BF7\u4ECE\u5F53\u524D\u4EFB\u52A1\u91CD\u65B0\u53D1\u8D77\u3002");
      }
      if (waitForTeam && !await this.teamReady(run, source)) return;
      if (cancelled()) return;
      const durableEvents = await this.native.readDurableEvents(run.sourceSessionId);
      if (waitForTeam && run.sourceTurnStartSeq !== void 0) {
        const end = durableEvents.find((event) => event.type === "turn/end" && event.seq > run.sourceTurnStartSeq);
        if (!end || end.data.reason?.kind !== "completed") {
          throw new ComparisonError("source-failed", "\u4E3B\u7EBF\u56DE\u5408\u672A\u6B63\u5E38\u5B8C\u6210\uFF0C\u8BF7\u4ECE\u5F53\u524D\u4F1A\u8BDD\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
        }
        if (run.trigger === "tool" && !run.manualSourceRetry && !confirmsToolStart(durableEvents, run, end.seq)) {
          throw new ComparisonError("tool-unconfirmed", "\u5BBF\u4E3B \u5C1A\u672A\u786E\u8BA4\u672C\u6B21\u53D1\u8D77\uFF0C\u8BF7\u4ECE\u4E3B\u7EBF\u91CD\u65B0\u6253\u5F00\u5DE5\u4F5C\u53F0\u3002");
        }
      }
      const boundary = latestSafeBoundary(durableEvents) ?? -1;
      if (waitForTeam && source.latestCompletedSeq !== null && boundary !== source.latestCompletedSeq) {
        throw new ComparisonError("source-changed", "\u6682\u65F6\u65E0\u6CD5\u786E\u8BA4\u4E3B\u7EBF\u6C47\u603B\u540E\u7684\u5B8C\u6574\u4E0A\u4E0B\u6587\uFF0C\u8BF7\u4ECE\u5F53\u524D\u4EFB\u52A1\u91CD\u65B0\u53D1\u8D77\u3002");
      }
      const root = await gitWorktreeRoot(run.sourceCwd).catch(() => void 0);
      const commit = root && await gitWorktreeHead(root);
      if (run.gitLaunch && !run.chatOnly && !commit) {
        await this.mutate(id, (saved) => {
          saved.gitSetupRequired = true;
          saved.phase = "preparing";
          saved.waitReason = void 0;
        });
        return;
      }
      const launch = run.gitLaunch && !run.chatOnly && !run.mergeTarget ? await this.recordGitLaunch(await this.inspectGit(run.sourceCwd)) : void 0;
      const snapshot = commit && !run.chatOnly ? await captureCommittedComparisonSnapshot(run.sourceCwd) : void 0;
      if (run.gitLaunch && !run.chatOnly) await this.assertLaunchSnapshot(launch?.mergeTarget ?? run.mergeTarget, snapshot);
      const after = await this.native.observe(run.sourceSessionId);
      if (after.cwd !== source.cwd || !isDeepStrictEqual(source.events.slice(0, boundary + 1), after.events.slice(0, boundary + 1)) || waitForTeam && (sourceBusy(after) || after.childrenKnown !== true || lastSourceEvent(source) !== lastSourceEvent(after) || !isDeepStrictEqual(source.children, after.children))) {
        throw new ComparisonError("source-changed", "\u51C6\u5907\u5916\u63F4\u8D77\u70B9\u65F6\u4E3B\u7EBF\u6216\u5B50\u4EFB\u52A1\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u4ECE\u5F53\u524D\u4EFB\u52A1\u91CD\u65B0\u53D1\u8D77\u3002");
      }
      if (cancelled()) return;
      run = await this.mutate(id, (saved) => {
        if (launch) Object.assign(saved, launch);
        saved.sourceAtSeq = boundary;
        saved.snapshot = snapshot;
        saved.snapshotId = snapshot?.id;
        saved.baseCommit = snapshot?.baseCommit;
        saved.snapshotCapturedAt = snapshot && now();
        if (!snapshot) {
          saved.mode = "plan";
          for (const route of saved.routes) route.workspace = { mode: "current" };
        }
        saved.contextPartial = sourceBusy(after) || after.childrenKnown !== true || boundary !== (after.latestCompletedSeq ?? -1);
        saved.phase = "preparing";
        saved.error = void 0;
        saved.waitReason = void 0;
      });
    }
    if (cancelled()) return;
    const preparingRouteIds = new Set(run.routes.filter((route) => ["pending", "preparing"].includes(route.phase)).map((route) => route.id));
    await this.prepareNativeRoutes(run, run.routes.filter((route) => !isNativeMainline(run, route) && preparingRouteIds.has(route.id)));
    if (cancelled()) return;
    if (run.trigger === "tool" && run.question && !run.initialToolBroadcastCancelled) {
      await this.refreshMainline(id);
      const prepared = await this.read(id);
      if (cancelled()) return;
      const broadcastId = `initial-${id}`;
      let batch = prepared.broadcasts?.find((saved) => saved.id === broadcastId);
      const initialReservation = !batch;
      if (!batch) {
        const routeIds = prepared.routes.filter((route) => !isNativeMainline(prepared, route) && !route.additionRequestId && !route.detachedAt && route.phase !== "cancelled").map((route) => route.id);
        if (routeIds.length) batch = await this.reserveBroadcast(
          prepared,
          { clientRequestId: broadcastId, routeIds, text: run.question },
          { applyPreset: true, allowUnconfigured: true }
        );
      }
      if (batch) {
        const reserved = await this.read(id);
        const selectedBatch = batch;
        await Promise.all(batch.routeIds.map(async (routeId) => {
          if (cancelled() || !initialReservation && !preparingRouteIds.has(routeId)) return;
          const target = this.broadcastTarget(reserved, selectedBatch.id, routeId);
          if (target && ["not-sent", "uncertain"].includes(target.dispatch.phase)) {
            if (target.dispatch.phase === "not-sent" && !await this.native.readSelectedModel(target.route.sessionId).catch(() => void 0)) {
              await this.setDispatchPhase(id, routeId, target.dispatch.id, "not-sent", "\u8BF7\u5728\u6B64\u7A97\u53E3\u9009\u62E9\u6A21\u578B\uFF0C\u7136\u540E\u7EE7\u7EED\u672C\u6B21\u8BF7\u6C42\u3002");
              return;
            }
            if (!cancelled()) await this.sendBroadcastTarget(id, selectedBatch, target.route, target.dispatch, void 0, void 0);
          }
        }));
      }
    }
    if (cancelled()) return;
    const running = await this.mutate(id, (saved) => {
      if (saved.preparationCancelRequested) return;
      saved.phase = "running";
      saved.waitReason = void 0;
    });
    if (!running.preparationCancelRequested) await this.refresh(id);
  }
  async resumeGitLaunch(id, chatOnly = false) {
    return this.locked(id, async () => {
      const run = await this.read(id);
      this.requireActiveRun(run);
      if (!run.gitSetupRequired) return run;
      if (run.phase === "cancelled") throw new ComparisonError("bad-state", "\u6B64\u5DE5\u4F5C\u53F0\u5DF2\u53D6\u6D88\u3002");
      const git = chatOnly ? void 0 : await this.inspectGit(run.sourceCwd);
      const launch = git && await this.recordGitLaunch(git);
      if (!chatOnly && run.mode === "trial" && this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
        throw new ComparisonError("unavailable", "\u5F53\u524D\u7CFB\u7EDF\u6CA1\u6709\u53EF\u9A8C\u8BC1\u7684\u5019\u9009\u5DE5\u4F5C\u533A\u5199\u5165\u6C99\u7BB1\u3002");
      }
      const configured = await this.mutate(id, (saved) => {
        saved.gitSetupRequired = void 0;
        saved.chatOnly = chatOnly ? true : void 0;
        if (launch) Object.assign(saved, launch);
      });
      if (run.nativeWorkbench && !chatOnly) {
        this.prepareWorkbenchInBackground(id, () => this.advance(id));
        return configured;
      }
      try {
        await this.advance(id);
      } catch (error) {
        await this.fail(id, error);
      }
      return this.read(id);
    });
  }
  async editableWorkbench(id) {
    const run = await this.read(id);
    this.requireActiveRun(run);
    if (run.archivedAt || run.workbenchArchiveRollback || run.workbenchDeletion) {
      throw new ComparisonError("bad-state", "\u5DE5\u4F5C\u53F0\u5DF2\u5F52\u6863\u6216\u6B63\u5728\u6574\u7406\uFF0C\u8BF7\u6062\u590D\u540E\u518D\u7BA1\u7406\u7A97\u53E3\u3002");
    }
    if (!run.nativeWorkbench || run.restoration || !["ready", "running", "preparing"].includes(run.phase) || run.sourceAtSeq === void 0 || run.gitSetupRequired) {
      throw new ComparisonError("bad-state", "\u8BF7\u7B49\u5DE5\u4F5C\u53F0\u51C6\u5907\u5B8C\u6210\u540E\u518D\u7BA1\u7406\u7A97\u53E3\u3002");
    }
    return run;
  }
  checkWorkbenchCapacity(run) {
    const count = run.routes.filter((route) => !route.cleanedAt && !route.detachedAt).length;
    if (count >= 6) throw new ComparisonError("bad-state", "\u4E00\u4E2A\u5DE5\u4F5C\u53F0\u6700\u591A\u540C\u65F6\u663E\u793A 6 \u4E2A\u7A97\u53E3\u3002");
  }
  async appendWorkbenchWindows(run, count, amount, layout, key, workspaceSnapshot) {
    const rememberModels = run.entry === "standalone" && Boolean(run.layout);
    const models = rememberModels ? (await this.settings()).layoutModels?.[layout] : void 0;
    const workspace = run.chatOnly || !routeBaseline(run, {}) ? { mode: "current" } : void 0;
    const titles = new Set(run.routes.map((route) => route.title));
    let ordinal = run.routes.length + 1;
    const routes = await Promise.all(Array.from({ length: amount }, async (_, offset) => {
      const index = count + offset;
      const id = randomUUID();
      while (titles.has(`\u7A97\u53E3 ${ordinal}`)) ordinal++;
      const title = `\u7A97\u53E3 ${ordinal++}`;
      titles.add(title);
      const model = models?.[index];
      const validModel = model && await this.options.validateModel(model).then(() => model, () => void 0);
      return {
        id,
        title,
        generatedTitle: true,
        instruction: "",
        sessionId: `session-comparison-${id}-1`,
        phase: "pending",
        attempt: 1,
        dispatches: [],
        additionRequestId: key,
        workspace,
        ...workspaceSnapshot ? { workspaceSnapshot } : {},
        ...rememberModels ? { layoutModelSlot: { layout, index } } : {},
        ...validModel ? { model: validModel } : {}
      };
    }));
    const appended = await this.mutate(run.id, (saved, state) => {
      this.rememberWorkbenchLayout(saved, layout);
      saved.routes.push(...routes);
      if (saved.entry === "task") state.lastTaskWindowCount = count + amount;
      saved.phase = "preparing";
    });
    this.prepareWorkbenchInBackground(run.id, async () => {
      const pending = await this.read(run.id);
      if (pending.phase === "preparing") await this.advanceNativeWorkbench(pending);
    });
    return appended;
  }
  rememberWorkbenchLayout(run, layout) {
    const previous = run.layout;
    if (!previous || previous === layout) return;
    if (run.entry === "standalone") {
      for (const [index, route] of run.routes.filter((route2) => !route2.cleanedAt && !route2.detachedAt).entries()) {
        route.layoutModelSlot = { layout, index };
        route.layoutModelSince = Date.now();
      }
    }
    run.layout = layout;
  }
  canMoveWorkbenchWindow(run, route) {
    return !isNativeMainline(run, route) && run.selection?.routeId !== route.id && !route.cleanedAt && !route.directDeleteIntent && !route.purgeIntent && !this.archivedWorkbenchSessions().has(route.sessionId);
  }
  async workbenchResizeGit(run, options) {
    const original = routeBaseline(run, {});
    if (run.chatOnly || !original?.repositoryIdentity || original.commit !== original.baseCommit) return void 0;
    const git = await this.inspectGit(run.sourceCwd, options);
    const sourceChanged = () => new ComparisonError("source-changed", "\u4E3B\u7EBF\u76EE\u5F55\u6216\u4ED3\u5E93\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u5DE5\u4F5C\u53F0\u7684\u9879\u76EE\u76EE\u5F55\u3002");
    if (git.status !== "ready" || git.root !== original.repoRoot) {
      throw sourceChanged();
    }
    const branch = run.mergeTarget ? run.mergeTarget.branch : git.branch;
    const ref = run.mergeTarget && branch ? `refs/heads/${branch}` : "HEAD";
    const revision = ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"];
    const [repositoryIdentity, latestCommit] = await Promise.all([
      readComparisonRepositoryIdentity(git.root),
      gitLine(git.root, revision).catch(() => void 0)
    ]);
    if (repositoryIdentity !== original.repositoryIdentity) throw sourceChanged();
    if (!latestCommit) throw new ComparisonError("source-changed", "\u65E0\u6CD5\u8BFB\u53D6\u4E3B\u7EBF\u5206\u652F\u7684\u63D0\u4EA4\uFF0C\u8BF7\u5728 Git \u4E2D\u6838\u5BF9\u3002");
    return { original, branch, latestCommit, dirty: git.dirty === true, ref, revision };
  }
  async previewWorkbenchResize(id, target, expected) {
    const { layout, windowIds } = workbenchResizeLayout(target, expected);
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id);
      const current = run.routes.filter((route) => !route.cleanedAt && !route.detachedAt).map((route) => route.id);
      if (run.phase === "preparing" || !isDeepStrictEqual(current, windowIds)) {
        throw new ComparisonError("bad-state", "\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u5E03\u5C40\u3002");
      }
      const git = current.length < layout.count ? await this.workbenchResizeGit(run) : void 0;
      return git ? { git: {
        originalCommit: git.original.baseCommit,
        latestCommit: git.latestCommit,
        branch: git.branch,
        dirty: git.dirty
      } } : {};
    });
  }
  async resizeWorkbench(id, target, expected, removals, base) {
    const { layout, windowIds } = workbenchResizeLayout(target, expected);
    const adding = windowIds.length < layout.count;
    if (!Array.isArray(removals) || new Set(removals).size !== removals.length || removals.some((routeId) => !windowIds.includes(routeId)) || removals.length !== Math.max(0, windowIds.length - layout.count)) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u6B63\u786E\u6570\u91CF\u7684\u7A97\u53E3\u3002");
    }
    if (base !== void 0 && (!adding || !base || typeof base !== "object" || !("choice" in base) || !("commit" in base) || base.choice !== "original" && base.choice !== "latest" || typeof base.commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base.commit))) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u6709\u6548\u7684\u6269\u5BB9\u8D77\u70B9\u3002");
    }
    const selection = base;
    const additionKey = adding ? createHash5("sha256").update(JSON.stringify([layout.id, windowIds, selection?.choice, selection?.commit])).digest("hex") : "";
    const removed = new Set(removals);
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id);
      const open2 = run.routes.filter((route) => !route.cleanedAt && !route.detachedAt);
      const current = open2.map((route) => route.id);
      const kept = windowIds.filter((routeId) => !removed.has(routeId));
      if (current.length === layout.count && kept.every((routeId, index) => routeId === current[index]) && (!adding || open2.slice(kept.length).every((route) => route.additionRequestId === additionKey)) && removals.every((routeId) => run.routes.some((route) => route.id === routeId && route.detachedAt))) return run;
      if (run.phase === "preparing" || !isDeepStrictEqual(current, windowIds)) {
        throw new ComparisonError("bad-state", "\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u5E03\u5C40\u3002");
      }
      if (adding) {
        let snapshot;
        if (selection) {
          const git = await this.workbenchResizeGit(run, { includeDirty: false });
          if (!git || selection.commit !== (selection.choice === "original" ? git.original.baseCommit : git.latestCommit)) {
            throw staleResizeBase();
          }
          if (selection.commit !== git.original.baseCommit) {
            snapshot = await captureCommittedComparisonSnapshot(run.sourceCwd, { ref: git.ref }).catch(async (error) => {
              const head = await gitLine(git.original.repoRoot, git.revision).catch(() => void 0);
              if (head !== selection.commit) throw staleResizeBase();
              throw error;
            });
            if (snapshot.baseCommit !== selection.commit || snapshot.repositoryIdentity !== git.original.repositoryIdentity) {
              throw staleResizeBase();
            }
          }
        }
        return this.appendWorkbenchWindows(run, open2.length, layout.count - open2.length, layout.id, additionKey, snapshot);
      }
      if (open2.some((route) => removed.has(route.id) && !this.canMoveWorkbenchWindow(run, route))) {
        throw new ComparisonError("bad-state", "\u6240\u9009\u7A97\u53E3\u6682\u4E0D\u80FD\u79FB\u51FA\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002");
      }
      return this.mutate(id, (saved, state) => {
        const detachedAt = now();
        for (const route of saved.routes) if (removed.has(route.id)) route.detachedAt = detachedAt;
        this.rememberWorkbenchLayout(saved, layout.id);
        if (saved.entry === "task" && layout.count >= 2) state.lastTaskWindowCount = layout.count;
      });
    });
  }
  async reorderWorkbenchWindows(id, windowIds, expectedWindowIds) {
    if (!Array.isArray(windowIds) || !Array.isArray(expectedWindowIds) || windowIds.length < 2 || windowIds.length > 6 || windowIds.length !== expectedWindowIds.length || new Set(windowIds).size !== windowIds.length || new Set(expectedWindowIds).size !== expectedWindowIds.length || windowIds.some((routeId) => typeof routeId !== "string" || !expectedWindowIds.includes(routeId))) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u6B63\u786E\u7684\u7A97\u53E3\u987A\u5E8F\u3002");
    }
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id);
      if (run.phase === "preparing") {
        throw new ComparisonError("bad-state", "\u6B64\u5DE5\u4F5C\u53F0\u6682\u4E0D\u80FD\u8C03\u6574\u7A97\u53E3\u987A\u5E8F\u3002");
      }
      const activeIds = run.routes.filter((route) => !route.cleanedAt && !route.detachedAt).map((route) => route.id);
      const current = orderedWorkbenchWindowIds(run.windowOrder, activeIds);
      if (isDeepStrictEqual(current, windowIds)) return run;
      if (!isDeepStrictEqual(current, expectedWindowIds)) {
        throw new ComparisonError("stale", "\u7A97\u53E3\u987A\u5E8F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u518D\u8BD5\u4E00\u6B21\u3002");
      }
      const active = new Set(activeIds);
      const all = orderedWorkbenchWindowIds(run.windowOrder, run.routes.map((route) => route.id));
      let index = 0;
      return this.mutate(id, (saved) => {
        saved.windowOrder = all.map((routeId) => active.has(routeId) ? windowIds[index++] : routeId);
      });
    });
  }
  async setWorkbenchWindowAttached(id, routeId, attached) {
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id);
      const route = run.routes.find((route2) => route2.id === routeId);
      if (run.phase === "preparing" || !route || !route.cwd || !this.canMoveWorkbenchWindow(run, route)) {
        throw new ComparisonError("bad-state", "\u6B64\u4F1A\u8BDD\u6682\u4E0D\u80FD\u79FB\u51FA\u6216\u52A0\u56DE\u5DE5\u4F5C\u53F0\u3002");
      }
      if (attached === !route.detachedAt) return run;
      if (attached) {
        this.checkWorkbenchCapacity(run);
        if (!route.releasedWorktree) {
          const observation = await this.native.observe(route.sessionId);
          const cwd = await this.checkedDirectory(observation.cwd);
          if (cwd !== route.cwd) {
            const projectRoot = await gitWorktreeRoot(run.sourceCwd).catch(() => void 0);
            const repoRoot = await gitWorktreeRoot(cwd).catch(() => void 0);
            if (!projectRoot || !repoRoot || !(await registeredWorktrees(projectRoot, { includeRoot: true })).some((tree) => tree.path === repoRoot)) {
              throw new ComparisonError("source-changed", "\u6B64\u4F1A\u8BDD\u5DF2\u79FB\u5230\u5176\u4ED6\u9879\u76EE\u76EE\u5F55\uFF0C\u8BF7\u5148\u5207\u56DE\u672C\u9879\u76EE\u7684\u5DE5\u4F5C\u6811\u3002");
            }
            if (repoRoot !== route.repoRoot) {
              await this.setNativeWorktree(run, route, repoRoot === projectRoot ? { mode: "current" } : { mode: "existing", path: repoRoot }, cwd);
            }
          }
        }
      } else if (run.routes.filter((item) => !item.cleanedAt && !item.detachedAt).length <= 1) {
        throw new ComparisonError("bad-state", "\u8BF7\u81F3\u5C11\u5728\u5DE5\u4F5C\u53F0\u4FDD\u7559\u4E00\u4E2A\u7A97\u53E3\u3002");
      }
      const updated = await this.mutate(id, (saved, state) => {
        const member = saved.routes.find((item) => item.id === routeId);
        member.detachedAt = attached ? void 0 : now();
        const count = saved.routes.filter((item) => !item.cleanedAt && !item.detachedAt).length;
        this.rememberWorkbenchLayout(saved, LAYOUT_PRESET_LIST.find((layout) => layout.count >= count).id);
        if (saved.entry === "task" && count >= 2) state.lastTaskWindowCount = count;
      });
      if (!attached) return updated;
      await this.refresh(id);
      return this.read(id);
    });
  }
  async prepareNativeRoutes(run, routes) {
    const linkedRoutes = routes.filter((route) => {
      const snapshot = routeBaseline(run, route);
      return !route.workspace && snapshot?.repositoryIdentity && snapshot.commit === snapshot.baseCommit;
    });
    const prepareRoutes = async (queueAllocation) => {
      const results = await Promise.allSettled(routes.map((route) => this.prepareRoute(run.id, route.id, route.workspace?.mode === "current" ? void 0 : queueAllocation)));
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    };
    if (linkedRoutes.length < 2) return prepareRoutes();
    await this.locked("worktree:allocation", async () => {
      let pendingAllocation = Promise.resolve();
      const queueAllocation = (prepare) => {
        const next = pendingAllocation.then(prepare);
        pendingAllocation = next.then(() => void 0, () => void 0);
        return next;
      };
      await prepareRoutes(queueAllocation);
    });
  }
  async prepareRoute(id, routeId, queueAllocation) {
    const cancelled = () => this.workbenchPreparationCancellations.has(id);
    if (cancelled()) return;
    const run = await this.mutate(id, (r) => {
      const route2 = r.routes.find((c) => c.id === routeId);
      route2.phase = "preparing";
      route2.error = void 0;
    });
    if (run.preparationCancelRequested) return;
    const route = run.routes.find((c) => c.id === routeId);
    try {
      const prepareSession = async (directory2, finishExistingTransaction = false) => {
        if (cancelled() && !finishExistingTransaction) return;
        await this.createRouteSession(run, route, directory2);
        await this.mutate(id, (saved) => {
          Object.assign(saved.routes.find((candidate) => candidate.id === routeId), directory2, {
            phase: saved.nativeWorkbench || saved.entry === "standalone" && !saved.question ? "idle" : saved.attachments.length ? "needs-attachments" : "pending"
          });
        });
      };
      const prepare = async () => {
        if (cancelled()) return;
        const directory2 = await this.routeDirectory(run, route);
        const allocation = route.allocatedWorktree;
        if (queueAllocation && !route.workspace && allocation?.path === directory2.repoRoot && allocation.linked?.ready) return directory2;
        const unrecordedCheckout = !route.workspace && !allocation && Boolean(routeBaseline(run, route));
        await prepareSession(directory2, unrecordedCheckout);
      };
      if (queueAllocation) {
        const directory2 = await queueAllocation(prepare);
        if (directory2) await prepareSession(directory2);
      } else if (route.workspace?.mode === "create" || route.workspace?.mode === "existing" || run.nativeWorkbench && !route.workspace && routeBaseline(run, route)) await this.locked("worktree:allocation", prepare);
      else await prepare();
      if (!run.nativeWorkbench && !run.attachments.length && (run.entry !== "standalone" || run.question)) await this.sendInitial(id, routeId);
    } catch (error) {
      await this.mutate(id, (r) => {
        const candidate = r.routes.find((c) => c.id === routeId);
        candidate.phase = "failed";
        candidate.error = message(error);
      });
    }
  }
  createRouteSession(run, route, directory2) {
    const readOnly = Boolean(run.chatOnly || route.additionRequestId && route.workspace?.mode === "current");
    return this.native.createCandidate({
      sessionId: route.sessionId,
      sourceSessionId: run.sourceSessionId,
      atSeq: run.sourceAtSeq,
      cwd: directory2.cwd,
      repoRoot: directory2.repoRoot,
      model: route.model,
      mode: readOnly ? "plan" : run.mode,
      title: route.title,
      runId: run.id,
      instruction: route.instruction,
      testCommand: run.testCommand,
      sourceCwd: run.sourceCwd,
      ...run.entry === "standalone" ? { standalone: true } : {},
      ...run.nativeWorkbench ? { nativeWorkbench: true } : {},
      ...readOnly ? { chatOnly: true, taskMode: "plan" } : run.nativeWorkbench && run.entry === "task" && !isNativeMainline(run, route) ? { taskMode: route.taskMode ?? run.mode } : run.gitLaunch && run.entry === "standalone" ? { taskMode: run.chatOnly ? "plan" : "trial" } : {},
      ...run.entry === "standalone" && run.layout ? { layoutManaged: true } : {}
    });
  }
  async routeDirectory(run, route, saveAllocation) {
    const choice = route.workspace;
    if (!run.nativeWorkbench) assertWorkspaceMode(choice, run.mode);
    const snapshot = routeBaseline(run, route);
    const routeKey = `${route.id}-${route.attempt}`;
    const linkedSnapshot = run.nativeWorkbench && !choice && snapshot?.repositoryIdentity && snapshot.commit === snapshot.baseCommit ? snapshot : void 0;
    if (!choice && snapshot) {
      if (route.cwd && route.repoRoot && !route.allocatedWorktree) return { cwd: route.cwd, repoRoot: route.repoRoot, branch: route.branch };
      if (!linkedSnapshot || !route.allocatedWorktree && await this.hasLegacyRouteDirectory(snapshot, routeKey)) {
        const checkout = await materializeComparisonSnapshot(
          snapshot,
          routeKey,
          run.worktree ? {
            preferences: run.worktree,
            windowTitle: route.title,
            createdAt: run.createdAt,
            projectRoot: await this.originalProjectRoot(run)
          } : void 0
        );
        return { cwd: checkout.cwd, repoRoot: checkout.repoRoot, branch: checkout.branch };
      }
    }
    if (!choice && !linkedSnapshot || choice?.mode === "current") {
      if (!run.nativeWorkbench && run.mode !== "plan") throw new ComparisonError("unavailable", "\u5E76\u884C\u8BD5\u505A\u9700\u8981 Git \u9879\u76EE\u3002");
      const cwd2 = await this.checkedDirectory(run.sourceCwd);
      const repoRoot = run.nativeWorkbench ? await gitWorktreeRoot(cwd2).catch(() => cwd2) : cwd2;
      return { cwd: cwd2, repoRoot, branch: await gitWorktreeBranch(cwd2).catch(() => void 0) };
    }
    const sourceRoot = linkedSnapshot?.repoRoot ?? await gitWorktreeRoot(run.sourceCwd).catch(() => void 0);
    if (!sourceRoot) throw new ComparisonError("unavailable", "\u9009\u62E9\u6216\u65B0\u5EFA\u5DE5\u4F5C\u6811\u9700\u8981 Git \u9879\u76EE\u3002");
    const persistAllocation = async (allocation2) => {
      if (saveAllocation) await saveAllocation(allocation2);
      else await this.mutate(run.id, (value) => {
        value.routes.find((candidate) => candidate.id === route.id).allocatedWorktree = allocation2;
      });
      route.allocatedWorktree = allocation2;
    };
    let path;
    if (choice?.mode === "existing") path = await this.checkedDirectory(choice.path);
    else if (route.allocatedWorktree) path = route.allocatedWorktree.path;
    else {
      const primary = linkedSnapshot && (await listWorktrees(sourceRoot))[0]?.path;
      const projectRoot = primary && await realpath7(primary).catch(() => void 0) || await this.originalProjectRoot(run);
      const suffix = route.id.slice(0, 12) + "-" + route.attempt;
      const creation = choice?.mode === "create" ? choice : void 0;
      const destination = await this.worktreeDestination(
        run,
        sourceRoot,
        projectRoot,
        { title: route.title, createdAt: run.createdAt, suffix, choice: creation }
      );
      path = destination.path;
      const { branch } = destination;
      const baseRef = creation?.baseRef ?? (run.nativeWorkbench && run.entry === "task" ? run.baseCommit : void 0) ?? "HEAD";
      if (linkedSnapshot?.repositoryIdentity || creation) {
        const repositoryIdentity = linkedSnapshot?.repositoryIdentity ?? await readComparisonRepositoryIdentity(sourceRoot);
        const commit = linkedSnapshot?.commit ?? await gitLine(sourceRoot, ["rev-parse", "--verify", "--end-of-options", baseRef + "^{commit}"]);
        const allocation2 = { path, branch, createdBranch: branch, linked: { repoRoot: sourceRoot, repositoryIdentity, commit } };
        await reserveNamedWorktree(allocation2);
        await persistAllocation(allocation2);
      } else {
        const allocation2 = await createNamedWorktree(sourceRoot, path, branch, baseRef);
        path = allocation2.path;
        await persistAllocation(allocation2);
      }
    }
    const allocation = route.allocatedWorktree;
    if (allocation?.linked) {
      if (allocation.linked.repoRoot !== sourceRoot || (linkedSnapshot ? allocation.linked.repositoryIdentity !== linkedSnapshot.repositoryIdentity || allocation.linked.commit !== linkedSnapshot.commit : choice?.mode !== "create" || allocation.linked.repositoryIdentity !== await readComparisonRepositoryIdentity(sourceRoot))) {
        throw new ComparisonError("source-changed", "\u5DE5\u4F5C\u6811\u4E0E\u672C\u6B21\u5BF9\u6BD4\u7684\u5171\u540C\u8D77\u70B9\u4E0D\u4E00\u81F4\u3002");
      }
      const ready = await ensureReservedNamedWorktree({ ...allocation, linked: allocation.linked });
      if (ready.linked !== allocation.linked) await persistAllocation(ready);
    }
    const tree = (await registeredWorktrees(sourceRoot)).find((item) => item.path === path);
    if (!tree || route.allocatedWorktree && tree.branch !== route.allocatedWorktree.branch) {
      throw new ComparisonError("bad-request", "\u6240\u9009\u76EE\u5F55\u5DF2\u4E0D\u662F\u6B64\u9879\u76EE\u7684\u53EF\u7528\u5DE5\u4F5C\u6811\u3002");
    }
    const runs = (await this.store.read()).runs;
    if (choice?.mode === "existing" && this.worktreeQuarantines(runs).some((quarantine) => within2(quarantine, path))) {
      throw new ComparisonError("in-use", "\u8FD9\u68F5\u5DE5\u4F5C\u6811\u5728\u56DE\u6536\u533A\uFF0C\u8BF7\u5148\u4ECE\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6062\u590D\u76EE\u5F55\u3002");
    }
    if (runs.some((value) => value.routes.some((candidate) => candidate.id !== route.id && !candidate.cleanedAt && (value.id === run.id || !value.dismissedAt && unfinishedComparisonPhases.has(candidate.phase)) && (candidate.repoRoot === path || candidate.allocatedWorktree?.path === path || candidate.pendingWorkspace?.allocated?.path === path || candidate.workspaceTransition?.allocated?.path === path || candidate.workspaceTransition?.destinationCwd === path || candidate.implementationPreparation?.allocated?.path === path || candidate.implementationPreparationHistory?.some((preparation) => preparation.allocated?.path === path))))) {
      throw new ComparisonError("in-use", "\u6B64\u5DE5\u4F5C\u6811\u5DF2\u5206\u914D\u7ED9\u5176\u4ED6\u7A97\u53E3\u3002");
    }
    if (!run.nativeWorkbench && run.mode === "trial") {
      const refs = await this.native.readSessionReferences(path);
      if (refs.some((ref) => ref.sessionId !== route.sessionId && !ref.archived)) {
        throw new ComparisonError("in-use", "\u5176\u4ED6\u4F1A\u8BDD\u4ECD\u4F7F\u7528\u6B64\u5DE5\u4F5C\u6811\uFF0C\u8BF7\u9009\u62E9\u53E6\u4E00\u4E2A\u76EE\u5F55\u3002");
      }
    }
    const cwd = await this.checkedDirectory(join4(path, linkedSnapshot?.cwdRelative ?? relative5(sourceRoot, run.sourceCwd)));
    if (!within2(path, cwd) || await gitWorktreeRoot(cwd) !== path) throw new ComparisonError("bad-request", "\u5DE5\u4F5C\u6811\u4E0D\u5305\u542B\u5F53\u524D\u9879\u76EE\u5B50\u76EE\u5F55\u3002");
    if (linkedSnapshot || run.nativeWorkbench && run.entry === "standalone") return { cwd, repoRoot: path, branch: tree.branch };
    const baseline = await captureResultSnapshot(cwd, { id: `workspace-${route.id}-${route.attempt}-${randomUUID()}` });
    return { cwd, repoRoot: path, branch: tree.branch, workspaceSnapshot: baseline };
  }
  async hasLegacyRouteDirectory(snapshot, routeKey) {
    const store = await realpath7(configuredStore());
    const existing = (path) => lstat5(path).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    return await existing(comparisonRouteLayoutPath(store, snapshot.id, routeKey)) || await existing(comparisonRouteLocation(store, snapshot, routeKey).originalPath);
  }
  async worktreeDestination(run, sourceRoot, projectRoot, { title, createdAt, suffix, choice }) {
    const preferences = run.worktree ?? defaultWorktreePreferences;
    const parent = preferences.location === "custom" ? await this.checkedDirectory(preferences.directory) : preferences.location === "adjacent" ? join4(dirname4(projectRoot), ".dsh-worktrees") : join4(this.store.directory, "worktrees");
    if (within2(sourceRoot, parent) || within2(projectRoot, parent)) throw new ComparisonError("bad-request", "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5FC5\u987B\u5728\u9879\u76EE\u4E4B\u5916\u3002");
    await mkdir2(parent, { recursive: true, mode: 448 });
    const canonicalParent = await realpath7(parent);
    if (within2(sourceRoot, canonicalParent) || within2(projectRoot, canonicalParent)) throw new ComparisonError("bad-request", "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5FC5\u987B\u5728\u9879\u76EE\u4E4B\u5916\u3002");
    if (await gitWorktreeRoot(canonicalParent).catch(() => void 0)) throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u5176\u4ED6 Git \u9879\u76EE\u4E4B\u5916\u7684\u5DE5\u4F5C\u6811\u4F4D\u7F6E\u3002");
    const branch = choice?.branch ?? preferences.branchPrefix + (preferences.branchPrefix.endsWith("/") ? "" : "-") + suffix;
    const name = choice?.directoryName ?? comparisonWorktreeName(preferences.nameTemplate, basename3(projectRoot), title, createdAt) + "-" + suffix;
    return { path: join4(canonicalParent, name), branch };
  }
  async originalProjectRoot(run) {
    const runs = (await this.store.read()).runs;
    const visited = /* @__PURE__ */ new Set();
    let current = run;
    while (current.parentRunId && !visited.has(current.id)) {
      visited.add(current.id);
      const parent = runs.find((item) => item.id === current.parentRunId);
      if (!parent) break;
      current = parent;
    }
    const snapshot = current.snapshot;
    return snapshot?.projectRoot ?? snapshot?.repoRoot ?? current.sourceCwd;
  }
  instruction(run, route, question) {
    if (run.nativeWorkbench) {
      return [
        question,
        route.instruction,
        run.testCommand ? `\u9A8C\u6536\u547D\u4EE4\uFF1A${run.testCommand}` : ""
      ].filter(Boolean).join("\n\n");
    }
    return [
      question,
      "",
      "\u8FD9\u662F\u4E00\u6B21\u72EC\u7ACB\u65B9\u6848\u5BF9\u6BD4\u3002\u7EE7\u627F\u7684\u804A\u5929\u8BB0\u5F55\u662F\u5171\u540C\u5386\u53F2\uFF1B\u53EA\u5904\u7406\u4E0A\u9762\u7684\u65B0\u95EE\u9898\uFF0C\u4E0D\u91CD\u590D\u6267\u884C\u5386\u53F2\u6307\u4EE4\u3002",
      `\u5F53\u524D\u8DEF\u7EBF\u5DE5\u4F5C\u76EE\u5F55\uFF1A${route.cwd}\u3002\u5386\u53F2\u8BB0\u5F55\u4E2D\u7684\u5176\u4ED6\u76EE\u5F55\u4EC5\u4F9B\u7406\u89E3\uFF0C\u4E0D\u8981\u4FEE\u6539\u6765\u6E90\u6216\u5176\u4ED6\u8DEF\u7EBF\u3002`,
      !routeBaseline(run, route) && route.cwd === run.sourceCwd ? "\u5F53\u524D\u8BFB\u53D6\u7528\u6237\u6240\u9009\u9879\u76EE\u7684\u5B9E\u65F6\u6587\u4EF6\uFF0C\u672A\u56FA\u5B9A\u4EE3\u7801\u5FEB\u7167\uFF1B\u4EC5\u53EA\u8BFB\u8BA8\u8BBA\uFF0C\u4E0D\u80FD\u5B9E\u65BD\u6216\u6E05\u7406\u8BE5\u76EE\u5F55\u3002" : "",
      route.instruction ? `\u672C\u8DEF\u7EBF\u4FA7\u91CD\u70B9\uFF1A${route.instruction}` : "",
      run.mode === "plan" && !route.implementationEnabled ? "\u5148\u51FA\u65B9\u6848\uFF0C\u4E0D\u5B9E\u65BD\u3002\u6309\u300C\u6838\u5FC3\u505A\u6CD5\u3001\u6539\u52A8\u8303\u56F4\u3001\u98CE\u9669\u3001\u9A8C\u8BC1\u65B9\u6CD5\u300D\u7ED9\u51FA\u5177\u4F53\u65B9\u6848\u3002" : "\u5728\u5F53\u524D\u8DEF\u7EBF\u5DE5\u4F5C\u76EE\u5F55\u5B9E\u65BD\u5E76\u9A8C\u8BC1\u3002\u56DE\u590D\u5305\u62EC\u300C\u6838\u5FC3\u505A\u6CD5\u3001\u6539\u52A8\u8303\u56F4\u3001\u98CE\u9669\u3001\u9A8C\u8BC1\u7ED3\u679C\u300D\u3002\u4E0D\u8981\u63D0\u4EA4\u3001\u63A8\u9001\u6216\u4FEE\u6539\u5176\u4ED6\u76EE\u5F55\u3002",
      run.testCommand ? `\u5171\u540C\u9A8C\u6536\u547D\u4EE4\uFF1A${run.testCommand}\u3002\u53EA\u8BFB\u65B9\u6848\u9636\u6BB5\u8BF4\u660E\u5982\u4F55\u9A8C\u8BC1\uFF1B\u5B9E\u65BD\u9636\u6BB5\u5B9E\u9645\u6267\u884C\u5E76\u62A5\u544A\u8F93\u51FA\u3002` : "",
      run.contextPartial ? "\u539F\u4E3B\u7EBF\u53CA\u5176\u5B50\u4EFB\u52A1\u53EF\u80FD\u4ECD\u5728\u8FD0\u884C\u3002\u5BF9\u8BDD\u53EA\u7EE7\u627F\u6807\u8BB0\u4F4D\u7F6E\u524D\u7684\u5B8C\u6574\u56DE\u5408\uFF1B\u672A\u5305\u542B\u5176\u540E\u7EE7\u7EED\u6267\u884C\u7684\u7ED3\u679C\u3002\u4E0D\u8981\u63A7\u5236\u6216\u7B49\u5F85\u5386\u53F2\u4E2D\u7684\u5B50\u4EFB\u52A1\u3002" : "",
      !run.snapshot && route.cwd !== run.sourceCwd ? "\u672C\u6B21\u53EA\u7EE7\u627F\u5BF9\u8BDD\u6750\u6599\uFF0C\u672A\u590D\u5236\u6765\u6E90\u76EE\u5F55\u6587\u4EF6\u3002\u4E0D\u8981\u5047\u5B9A\u5F53\u524D\u76EE\u5F55\u5305\u542B\u539F\u9879\u76EE\u3002" : "",
      "\u4E0D\u8981\u518D\u6B21\u8C03\u7528 start_comparison \u521B\u5EFA\u5019\u9009\u3002\u7ED3\u679C\u7531\u7528\u6237\u9009\u62E9\u3002"
    ].filter(Boolean).join("\n");
  }
  async sendInitial(id, routeId, receipts) {
    const run = await this.read(id);
    const route = run.routes.find((c) => c.id === routeId);
    if (route.dispatches.length) return;
    await this.send(id, routeId, run.question, "queue", receipts, true);
  }
  async send(id, routeId, question, mode, receipts, initial = false, purpose, broadcastId) {
    const run = await this.read(id);
    const route = run.routes.find((c) => c.id === routeId);
    const createdAt = now();
    const dispatch = {
      id: randomUUID(),
      requestId: randomUUID(),
      question,
      broadcastId,
      text: initial ? this.instruction(run, route, question) : question,
      mode,
      initial,
      purpose,
      hasAttachments: Boolean(receipts?.length),
      phase: "uncertain",
      createdAt,
      uncertainSince: createdAt
    };
    await this.store.update((db) => {
      const saved = db.runs.find((item) => item.id === id);
      const target = saved.routes.find((item) => item.id === routeId);
      target.dispatches.push(dispatch);
      target.phase = "uncertain";
      saved.phase = "running";
      saved.updatedAt = now();
    });
    await this.admitDispatch(id, route, dispatch, receipts);
  }
  async setDispatchPhase(id, routeId, dispatchId, phase, error, reAdmitting = false, view) {
    return this.mutate(id, (run) => {
      const route = run.routes.find((candidate) => candidate.id === routeId);
      const dispatch = route.dispatches.find((candidate) => candidate.id === dispatchId);
      if (phase === "cancelled" && dispatch.phase === "not-sent") dispatch.cancelledBeforeAdmission = true;
      if (reAdmitting) delete dispatch.cancelledBeforeAdmission;
      if (reAdmitting || phase === "cancelled" || phase === "running") delete dispatch.admissionCancelRequested;
      if (phase === "uncertain") {
        if (dispatch.phase !== "uncertain" || reAdmitting) dispatch.uncertainSince = now();
      } else delete dispatch.uncertainSince;
      dispatch.phase = phase;
      dispatch.error = error;
      if (route.dispatches.at(-1)?.id === dispatchId) {
        route.phase = phase;
        route.error = error;
      }
      if (phase === "uncertain" && run.phase === "ready") run.phase = "running";
    }, false, view);
  }
  async admitDispatch(id, route, dispatch, receipts) {
    const current = (await this.read(id)).routes.find((item) => item.id === route.id)?.dispatches.find((item) => item.id === dispatch.id);
    if (current?.cancelledBeforeAdmission || current?.admissionCancelRequested) return;
    if (dispatch.phase !== "uncertain") {
      await this.setDispatchPhase(id, route.id, dispatch.id, "uncertain");
    }
    try {
      const delivered = await this.deliverDispatch(await this.read(id), route, dispatch, receipts);
      await this.setDispatchPhase(id, route.id, dispatch.id, delivered.phase, delivered.error);
    } catch (error) {
      await this.setDispatchPhase(id, route.id, dispatch.id, "uncertain", message(error));
    }
  }
  async deliverDispatch(run, route, dispatch, receipts) {
    try {
      const delivered = await this.native.deliver({
        sessionId: route.sessionId,
        requestId: dispatch.requestId,
        text: dispatch.text,
        mode: dispatch.mode,
        receipts,
        ...isNativeMainline(run, route) ? { nativeSource: true } : {}
      });
      return {
        phase: delivered.status === "timeout" ? "uncertain" : delivered.status,
        error: delivered.status === "timeout" && dispatch.broadcastId ? "\u5BBF\u4E3B \u5C1A\u672A\u786E\u8BA4\u63A5\u6536\uFF0C\u8BF7\u4ECE\u6B64\u5E7F\u64AD\u6838\u5BF9\u5E76\u8865\u53D1\u3002" : void 0
      };
    } catch (error) {
      return { phase: "uncertain", error: message(error) };
    }
  }
  async dispatch(id, routeId, receipts) {
    return this.locked(id, async () => {
      const run = await this.read(id);
      const route = run.routes.find((c) => c.id === routeId);
      this.requireActiveRun(run);
      if (!route || route.phase !== "needs-attachments") throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u5F53\u524D\u4E0D\u7B49\u5F85\u9644\u4EF6\u3002");
      if (!Array.isArray(receipts) || receipts.length !== run.attachments.length || receipts.some((r) => typeof r !== "string" || !/^[0-9a-f-]{36}$/i.test(r))) throw new ComparisonError("bad-request", "\u8BF7\u4E3A\u6B64\u7A97\u53E3\u4E0A\u4F20\u5168\u90E8\u539F\u9644\u4EF6\u3002");
      await this.sendInitial(id, routeId, receipts);
      return this.read(id);
    });
  }
  async captureRoundDiff(sessionId, cwd, root, execution, sharedCheckout, hasTeamWork) {
    const unavailable = (note) => ({ source: "dsh-turn", note });
    if (execution.sharedTurn) return unavailable("\u6B64\u8F6E\u5305\u542B\u5176\u4ED6\u6D88\u606F\uFF0C\u65E0\u6CD5\u5C06\u6587\u4EF6\u6539\u52A8\u5355\u72EC\u5F52\u5C5E\u7ED9\u8FD9\u6B21\u6295\u9012\u3002");
    if (sharedCheckout) return unavailable("\u6B64\u7A97\u53E3\u5171\u7528\u5DE5\u4F5C\u76EE\u5F55\uFF0C\u65E0\u6CD5\u5355\u72EC\u5F52\u5C5E\u672C\u8F6E\u6539\u52A8\u3002");
    if (hasTeamWork) return unavailable("\u6B64\u7ED3\u679C\u5305\u542B\u5B50\u4EFB\u52A1\uFF0C\u5355\u4E2A \u5BBF\u4E3B \u8F6E\u6B21\u65E0\u6CD5\u4EE3\u8868\u5B8C\u6574\u6539\u52A8\u3002");
    if (!root || execution.changeSeq === void 0) return unavailable("\u5BBF\u4E3B \u672A\u63D0\u4F9B\u53EF\u6838\u5B9E\u7684\u672C\u8F6E\u5DEE\u5F02\u3002");
    try {
      const service = this.host.workspaceChanges;
      const diff = service && await readNativeWorktreeDiff(service, sessionId, execution.changeSeq, { path: root, cwd });
      if (diff) return diff;
    } catch {
    }
    return unavailable("\u5BBF\u4E3B \u672C\u8F6E\u5DEE\u5F02\u6682\u4E0D\u53EF\u7528\u3002");
  }
  async refreshMainline(id, evidenceJobs, view) {
    const run = await (view === "workbench" ? this.readRunMetadata(id) : this.read(id));
    if (run.entry === "standalone" || run.restoration || run.nativeWorkbench && !run.routes.some((route) => isNativeMainline(run, route))) return;
    let source;
    try {
      source = await this.native.observe(run.sourceSessionId);
    } catch (error) {
      const note = message(error);
      if (run.mainline?.phase !== "unavailable" || run.mainline.childrenKnown !== false || run.mainline.note !== note) {
        await this.mutate(id, (saved) => {
          saved.mainline = {
            ...saved.mainline ?? { sessionId: run.sourceSessionId, title: "\u539F\u4E3B\u7EBF", generatedTitle: true, cwd: run.sourceCwd },
            phase: "unavailable",
            children: saved.mainline?.children ?? [],
            childrenKnown: false,
            note
          };
        }, false, view);
      }
      return;
    }
    const children = source.children ?? [];
    const busy = sourceBusy(source);
    const lastEnd = [...source.events].reverse().find((event) => event.type === "turn/end");
    const completeEvents = lastEnd ? source.events.slice(0, lastEnd.seq + 1) : [];
    const { execution, endSeq } = mainlineReply(completeEvents, { sessionId: source.sessionId, testCommand: run.testCommand, initialCwd: source.cwd });
    const turnStart = [...completeEvents].reverse().find((event) => event.type === "turn/start")?.time;
    const evidenceChildren = run.nativeWorkbench ? children.filter((child) => endSeq === run.sourceAtSeq && run.waitingChildren?.some((waiting) => waiting.sessionId === child.sessionId) || Number.isFinite(turnStart) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt >= turnStart) : children;
    const settled = !busy && source.childrenKnown === true;
    const treeKey = JSON.stringify(evidenceChildren.map((child) => [child.sessionId, child.parentSessionId, child.lastEventSeq]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    const key = endSeq === void 0 ? void 0 : `${run.snapshotId ?? ""}:${endSeq}:${settled ? treeKey : "pending"}`;
    let result = run.mainline?.result;
    let evidenceKey = run.mainline?.evidenceKey;
    const retrySnapshot = settled && Boolean(run.snapshot) && !result?.snapshotId;
    const captureResult = execution && endSeq !== void 0 && (key !== evidenceKey || retrySnapshot) && !(!settled && result?.endSeq === endSeq && result.snapshotId);
    const finish = async () => {
      if (captureResult && execution && endSeq !== void 0) {
        const previousResult = result;
        result = {
          id: randomUUID(),
          createdAt: now(),
          status: execution.status === "running" ? "interrupted" : execution.status,
          replies: execution.replies,
          tests: execution.tests,
          model: execution.model,
          endSeq
        };
        let baseline;
        try {
          baseline = await readSnapshotReference(run.snapshot);
        } catch (error) {
          if (key === run.mainline?.evidenceKey && previousResult) result = { ...previousResult };
          result.note = `\u672A\u56FA\u5B9A\u4E3B\u7EBF\u4EE3\u7801\u7ED3\u679C\uFF1A${message(error)}`;
        }
        const root = baseline?.repoRoot;
        const shared = run.routes.some((route) => !isNativeMainline(run, route) && (route.cwd === source.cwd || root && route.repoRoot === root));
        const roundDiff = this.captureRoundDiff(source.sessionId, source.cwd, root, execution, shared, evidenceChildren.length > 0);
        evidenceKey = key;
        if (settled && baseline && run.sourceAtSeq !== void 0) {
          try {
            if (run.nativeWorkbench && source.cwd !== run.sourceCwd) throw new Error("\u4E3B\u7EBF\u76EE\u5F55\u5DF2\u53D8\u5316\u3002");
            for (const child of evidenceChildren) {
              if (child.active) continue;
              const childEvents = await this.native.readOwnEvents(child.sessionId);
              const childEvidence = mainlineReply(childEvents, { sessionId: child.sessionId, testCommand: run.testCommand }).execution;
              if (childEvidence?.status === "running") throw new Error("\u5B50\u4EFB\u52A1\u5DF2\u7EE7\u7EED\u6267\u884C\u3002");
              if (childEvidence) result.tests.push(...childEvidence.tests.map((test) => ({
                ...test,
                output: `\u5B50\u4EFB\u52A1\uFF1A${child.title ?? child.sessionId}
${test.output}`
              })));
            }
            const snapshot = await captureResultSnapshot(source.cwd, { id: `mainline-${result.id}` });
            const after = await this.native.observe(run.sourceSessionId);
            if (sourceBusy(after) || after.childrenKnown !== true || after.cwd !== source.cwd || lastSourceEvent(after) !== lastSourceEvent(source) || !isDeepStrictEqual(after.children ?? [], children)) {
              throw new Error("\u6355\u83B7\u671F\u95F4\u4E3B\u7EBF\u6216\u5B50\u4EFB\u52A1\u53D1\u751F\u53D8\u5316\u3002");
            }
            const diff = await compareSnapshots(baseline, snapshot);
            Object.assign(result, {
              snapshot,
              snapshotId: snapshot.id,
              patch: diff.patch,
              truncated: diff.truncated,
              files: diff.files.map((file) => file.path),
              note: run.nativeWorkbench ? "\u4E3B\u7EBF\u7D2F\u8BA1\u6539\u52A8\u76F8\u5BF9\u5171\u540C\u63D0\u4EA4\uFF0C\u53EF\u80FD\u5305\u542B\u542F\u52A8\u524D\u7684\u672A\u63D0\u4EA4\u6539\u52A8\u3002" : "\u4E3B\u7EBF\u53CA\u5B50\u4EFB\u52A1\u7A7A\u95F2\u65F6\u7684\u76EE\u5F55\u5FEB\u7167\uFF1B\u5DEE\u5F02\u76F8\u5BF9\u65B0\u589E\u7A97\u53E3\u542F\u52A8\u65F6\u7684\u4EE3\u7801\u3002"
            });
          } catch (error) {
            if (key === run.mainline?.evidenceKey && previousResult) result = { ...previousResult };
            result.note = `\u672A\u56FA\u5B9A\u4E3B\u7EBF\u4EE3\u7801\u7ED3\u679C\uFF1A${message(error)}`;
          }
        } else result.note ??= busy ? "\u4E3B\u7EBF\u6216\u5B50\u4EFB\u52A1\u4ECD\u5728\u6267\u884C\uFF0C\u6B64\u5904\u5C55\u793A\u6700\u8FD1\u5DF2\u7ED3\u675F\u56DE\u5408\uFF1B\u4EE3\u7801\u7ED3\u679C\u5C1A\u672A\u56FA\u5B9A\u3002" : source.childrenKnown !== true ? "\u5B50\u4EFB\u52A1\u72B6\u6001\u672A\u786E\u8BA4\uFF0C\u4EE3\u7801\u7ED3\u679C\u5C1A\u672A\u56FA\u5B9A\u3002" : "\u5C1A\u672A\u5EFA\u7ACB\u5171\u540C\u4EE3\u7801\u8D77\u70B9\u3002";
        result.roundDiff = await roundDiff;
      }
      const phase = source.activeTurnStartSeq !== null || source.status === "running" || children.some((child) => child.active) ? "running" : source.queued ? "queued" : !source.childrenKnown ? "idle" : execution?.status === "running" ? "idle" : execution?.status ?? "idle";
      const mainline = {
        sessionId: source.sessionId,
        title: run.nativeWorkbench ? "\u4E3B\u7EBF" : "\u539F\u4E3B\u7EBF",
        generatedTitle: true,
        cwd: source.cwd,
        model: source.model,
        branch: run.mainline?.cwd === source.cwd ? run.mainline.branch : await gitWorktreeBranch(source.cwd).catch(() => void 0),
        phase,
        children,
        childrenKnown: source.childrenKnown === true,
        result,
        evidenceKey,
        results: run.mainline?.results ?? [],
        note: source.childrenKnown !== true ? "\u5B50\u4EFB\u52A1\u72B6\u6001\u672A\u786E\u8BA4" : busy ? "\u4E3B\u7EBF\u53CA\u5176\u5B50\u4EFB\u52A1\u7EE7\u7EED\u8FD0\u884C\uFF1B\u65B0\u589E\u7A97\u53E3\u4E0D\u4F1A\u63A5\u7BA1\u8FD9\u4E9B\u4EFB\u52A1\u3002" : void 0
      };
      if (result && result.id !== run.mainline?.result?.id) mainline.results = [...run.mainline?.results ?? [], result];
      const verification = settled ? await this.verifyMainlineApplication(run, source, completeEvents) : void 0;
      const previous = run.mainline;
      const changed = !previous || !isDeepStrictEqual(previous.result, result) || !isDeepStrictEqual(previous.results, mainline.results) || JSON.stringify({ ...previous, result: void 0, results: void 0 }) !== JSON.stringify({ ...mainline, result: void 0, results: void 0 });
      if (verification || changed) await this.mutate(id, (saved) => {
        saved.mainline = mainline;
        if (verification && saved.appliedResult) saved.appliedResult.verification = verification;
      }, false, view);
    };
    if (captureResult && run.nativeWorkbench && evidenceJobs) {
      evidenceJobs.push(finish);
      return source;
    }
    await finish();
    return captureResult || run.appliedResult?.verification?.status === "pending" ? void 0 : source;
  }
  async verifyMainlineApplication(run, source, completeEvents) {
    const verification = run.appliedResult?.verification;
    const targetSessionId = run.appliedResult?.targetSessionId ?? run.sourceSessionId;
    if (!verification?.version || source.sessionId !== targetSessionId || source.cwd !== run.sourceCwd) return;
    const end = completeEvents.at(-1)?.seq;
    if (end === void 0 || end <= (verification.endSeq ?? verification.sourceAtSeq)) return;
    const { execution } = mainlineReply(
      completeEvents,
      { testCommand: verification.command, sessionId: targetSessionId, initialCwd: run.sourceCwd }
    );
    const test = execution?.tests.filter((evidence) => evidence.provenance?.standalone && evidence.provenance.sessionId === targetSessionId && evidence.provenance.cwd === run.sourceCwd && (evidence.provenance.callSeq ?? -1) > verification.sourceAtSeq && typeof evidence.provenance.exitCode === "number" && (evidence.status === "passed" || evidence.status === "failed") && (!verification.command || evidence.command.trim() === verification.command.trim())).at(-1);
    if (!test) return;
    const version = await inspectSnapshotSource(run.sourceCwd, { includeUntracked: "all" }).catch(() => void 0);
    const after = await this.native.observe(targetSessionId).catch(() => void 0);
    if (!after || sourceBusy(after) || after.childrenKnown !== true || after.cwd !== source.cwd || lastSourceEvent(source) !== lastSourceEvent(after)) return;
    if (version?.head !== verification.version.head || version.contentFingerprint !== verification.version.contentFingerprint) {
      return verification.status === "pending" ? { ...verification, endSeq: end, note: "\u76EE\u6807\u76EE\u5F55\u4EE3\u7801\u5DF2\u53D8\u5316\uFF0C\u6B64\u6B21\u6D4B\u8BD5\u672A\u8BA1\u5165\u5DF2\u5E94\u7528\u7684\u7248\u672C\u3002" } : void 0;
    }
    return {
      ...verification,
      status: test.status === "passed" ? "passed" : "failed",
      command: test.command,
      evidence: test,
      endSeq: end,
      verifiedAt: now(),
      note: void 0
    };
  }
  async refresh(id, sourceOpen = false, view, selectedRouteIds) {
    const evidenceJobs = [];
    const replies = /* @__PURE__ */ new Map();
    const run = await (view === "workbench" ? this.readRunMetadata(id) : this.read(id));
    const scopedRoutes = run.nativeWorkbench ? selectedRouteIds : void 0;
    const mainlineObservation = scopedRoutes ? Promise.resolve(void 0) : this.refreshMainline(id, evidenceJobs, view);
    const conversationStarted = hasWorkbenchConversation(run);
    const persist = (change) => this.mutate(id, change, false, view);
    const routes = run.sourceAtSeq === void 0 ? [] : run.routes.filter((route) => (!scopedRoutes || scopedRoutes.has(route.id)) && !route.cleanedAt && !route.releasedWorktree && route.cwd && (!route.detachedAt || route.dispatches.some((dispatch) => !dispatch.result && unfinishedComparisonPhases.has(dispatch.phase))) && (run.nativeWorkbench || route.dispatches.length || route.restoredResult || run.entry === "standalone"));
    const observe = async (route) => {
      try {
        return await this.native.observe(route.sessionId);
      } catch {
        return void 0;
      }
    };
    const refreshRoute = async (original, mainline) => {
      let route = original;
      const observed = mainline?.sessionId === route.sessionId ? mainline : await observe(route);
      if (!observed) return;
      const { events } = observed;
      if (run.nativeWorkbench && run.entry === "task" && !isNativeMainline(run, route) && observed.permissionMode && route.permissionMode !== observed.permissionMode) {
        await persist((saved) => {
          saved.routes.find((item) => item.id === route.id).permissionMode = observed.permissionMode;
        });
      }
      if (run.entry === "standalone" && run.appliedResult?.targetSessionId === route.sessionId && !sourceBusy(observed) && observed.childrenKnown === true) {
        const end = [...events].reverse().find((event) => event.type === "turn/end");
        const verification = end && await this.verifyMainlineApplication(run, observed, events.slice(0, end.seq + 1));
        if (verification) await persist((saved) => {
          if (saved.appliedResult?.appliedAt === run.appliedResult?.appliedAt && saved.appliedResult) {
            saved.appliedResult.verification = verification;
          }
        });
      }
      if (run.nativeWorkbench) {
        const cwd2 = observed.cwd === route.cwd ? route.cwd : await this.checkedDirectory(observed.cwd).catch(() => void 0);
        if (cwd2) {
          const repoRoot = cwd2 === route.cwd && route.repoRoot ? route.repoRoot : await gitWorktreeRoot(cwd2).catch(() => cwd2);
          if (route.repoRoot && route.repoRoot !== repoRoot && !isNativeMainline(run, route)) {
            const observation = { cwd: cwd2, repoRoot };
            if (!isDeepStrictEqual(route.observedWorkspace, observation)) await persist((value) => {
              value.routes.find((item) => item.id === route.id).observedWorkspace = observation;
            });
            return;
          }
          const branch = await gitWorktreeBranch(repoRoot).catch(() => void 0);
          if (route.branch !== branch || route.cwd !== cwd2 || route.repoRoot !== repoRoot || route.observedWorkspace) {
            const allocation = await this.rebindAllocation(route.allocatedWorktree, branch);
            const base = route.branch !== branch && branch && !isNativeMainline(run, route) && route.workspace?.mode !== "current" ? await captureCommittedComparisonSnapshot(cwd2).catch(() => void 0) : void 0;
            const saved = await persist((value) => {
              const candidate = value.routes.find((item) => item.id === route.id);
              if (base) {
                const baseline = routeBaseline(value, candidate);
                for (const result of [candidate.result, candidate.restoredResult, ...candidate.dispatches.map((dispatch) => dispatch.result)]) {
                  if (result?.snapshot && !result.workspaceBaseline) result.workspaceBaseline = baseline;
                }
                candidate.workspaceSnapshot = base;
              }
              Object.assign(candidate, { cwd: cwd2, repoRoot, branch, allocatedWorktree: allocation, observedWorkspace: void 0 });
            });
            route = saved.routes.find((candidate) => candidate.id === route.id);
          }
        }
      }
      const cwd = route.cwd;
      if (!cwd) return;
      const ownEvents = events.filter((event) => event.seq > (route.inheritedThroughSeq ?? run.sourceAtSeq) && (event.type !== "user/message" || event.surfaceOp === "append" || event.surfaceOp === void 0));
      const firstConversation = !route.detachedAt && !conversationStarted && ownEvents.some((event) => isWorkbenchMessage(run, route, event, sourceOpen));
      const dispatchEvents = !conversationStarted && !firstConversation && isNativeMainline(run, route) ? ownEvents.filter((event) => event.type !== "user/message" && event.type !== "agent/inbox/spliced") : ownEvents;
      const discovered = route.detachedAt ? void 0 : nativeDispatches(route, dispatchEvents, run.nativeWorkbench || run.entry === "standalone");
      if (discovered || firstConversation) {
        await persist((saved) => {
          if (firstConversation) saved.conversationStarted = true;
          if (!discovered) return;
          const candidate = saved.routes.find((value) => value.id === route.id);
          candidate.dispatches = discovered;
          if (discovered.length > route.dispatches.length) candidate.phase = discovered.at(-1).phase;
        });
      }
      if (this.versionedAdoption(run) && run.selection && route.result && !route.result.adoptionRequest) {
        const resultId = route.result.id;
        const dispatch = (discovered ?? route.dispatches).find((item) => item.result?.id === resultId);
        const evidence = dispatch && adoptionRequestEvidence(ownEvents, dispatch, route.result);
        if (evidence) await persist((saved) => {
          const candidate = saved.routes.find((item) => item.id === route.id);
          if (candidate?.sessionId !== route.sessionId || candidate.result?.id !== resultId) return;
          candidate.result.adoptionRequest = evidence;
          const savedDispatch = candidate.dispatches.find((item) => item.id === dispatch.id);
          if (savedDispatch?.result?.id === resultId) savedDispatch.result.adoptionRequest = evidence;
        });
      }
      for (const dispatch of discovered ?? route.dispatches) {
        if (dispatch.result || !unfinishedComparisonPhases.has(dispatch.phase)) continue;
        const progress = readBroadcastProgress(
          ownEvents,
          dispatch.requestId,
          dispatch.nativeMessageId,
          { sessionId: route.sessionId, testCommand: run.testCommand, initialCwd: route.cwd }
        );
        if (progress.pending || progress.cancelled || progress.execution?.status === "running") {
          const phase2 = progress.pending ?? (progress.cancelled ? "cancelled" : "running");
          const error = progress.pending && dispatch.admissionCancelRequested ? dispatch.error : void 0;
          if (phase2 !== dispatch.phase || error !== dispatch.error) await this.setDispatchPhase(id, route.id, dispatch.id, phase2, error, false, view);
        }
        let execution = progress.execution;
        if (!execution || execution.status === "running") continue;
        let finishedStatus = execution.status;
        const userEvent = ownEvents.find((e) => e.type === "user/message" && broadcastMessageMatches(e.data.message ?? e.data, dispatch.requestId, dispatch.nativeMessageId));
        let end = ownEvents.find((e) => e.type === "turn/end" && e.seq > (userEvent?.seq ?? Number.MAX_SAFE_INTEGER));
        const laterUser = ownEvents.some((event) => event.type === "user/message" && event.seq > (userEvent?.seq ?? Infinity) && (event.data.message ?? event.data).source?.kind === "user");
        const relevantChildren = observed?.children?.filter((child) => child.active || Number.isFinite(userEvent?.time) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt >= userEvent.time) ?? [];
        if ((!run.nativeWorkbench || run.entry === "task") && !laterUser && (relevantChildren.length || observed.childrenKnown !== true)) {
          let waiting = sourceRootBusy(observed) || observed.childrenKnown !== true;
          const childTests = [];
          for (let index = 0; index < relevantChildren.length; index++) {
            const child = relevantChildren[index];
            if (child.parentSessionId && child.parentSessionId !== observed.sessionId && !relevantChildren.some((item) => item.sessionId === child.parentSessionId)) {
              const ancestor = observed.children?.find((item) => item.sessionId === child.parentSessionId);
              if (ancestor) relevantChildren.push(ancestor);
              else waiting = true;
            }
            if (child.active || child.status === "unknown") {
              waiting = true;
              continue;
            }
            const parent = !child.parentSessionId || child.parentSessionId === observed.sessionId ? observed : await this.native.observe(child.parentSessionId).catch(() => void 0);
            const settled = [...parent?.childSettlements ?? []].reverse().find((item) => item.sessionId === child.sessionId && Number.isFinite(child.lastTurnEndAt) && item.time >= child.lastTurnEndAt);
            if (child.status === "failed" || settled?.outcome === "failed") finishedStatus = "failed";
            else if (child.status === "interrupted" && finishedStatus !== "failed") finishedStatus = "interrupted";
            if (!parent || !settled || !hasSummaryAfter(parent, settled.seq)) waiting = true;
            const childEvents = await this.native.readOwnEvents(child.sessionId).catch(() => []);
            childTests.push(...mainlineReply(childEvents, { sessionId: child.sessionId, testCommand: run.testCommand }).execution?.tests ?? []);
          }
          if (waiting) {
            if (route.phase !== "running") {
              await persist((saved) => {
                saved.routes.find((candidate) => candidate.id === route.id).phase = "running";
              });
              route.phase = "running";
            }
            continue;
          }
          const summaryEnd = observed.events.find((event) => event.seq === observed.latestCompletedSeq);
          if (summaryEnd && summaryEnd.seq > (end?.seq ?? -1)) {
            const leadTests = observed.events.filter((event) => event.type === "turn/end" && event.seq > (end?.seq ?? -1) && event.seq <= summaryEnd.seq).flatMap((event) => mainlineReply(
              observed.events.slice(0, event.seq + 1),
              { sessionId: route.sessionId, testCommand: run.testCommand }
            ).execution?.tests ?? []);
            const replies2 = observed.events.filter((event) => event.type === "assistant/message" && event.seq > (end?.seq ?? -1) && event.seq < summaryEnd.seq).map((event) => contentText(event.data.message?.content ?? event.data.content)).filter((text2) => Boolean(text2));
            execution = { ...execution, replies: [...execution.replies, ...replies2], tests: [...execution.tests, ...childTests, ...leadTests] };
            end = summaryEnd;
          } else execution = { ...execution, tests: [...execution.tests, ...childTests] };
        }
        const reply = {
          id: randomUUID(),
          createdAt: now(),
          status: finishedStatus,
          replies: execution.replies,
          tests: execution.tests,
          model: execution.model,
          sharedTurn: execution.sharedTurn,
          endSeq: end?.seq
        };
        const finish = async () => {
          const result = { ...reply };
          if (this.versionedAdoption(run)) result.adoptionRequest = adoptionRequestEvidence(ownEvents, dispatch, result);
          const sharedAcrossWorkbenches = Boolean(run.nativeWorkbench && route.repoRoot && this.sharedAcrossWorkbenches(await this.store.readMetadata(), run.id, route.repoRoot, route.sessionId));
          const shared = sharedAcrossWorkbenches || !run.nativeWorkbench && (route.cwd === run.sourceCwd || route.workspace?.mode === "current") || run.routes.some((other) => other.id !== route.id && !other.cleanedAt && (other.cwd === route.cwd || route.repoRoot && other.repoRoot === route.repoRoot));
          const roundDiff = this.captureRoundDiff(route.sessionId, cwd, route.repoRoot, execution, shared, relevantChildren.length > 0);
          const reference = routeBaseline(run, route);
          if (reference) {
            const afterBoundary = (event) => event.seq > (end?.seq ?? -1) && ["turn/start", "user/message", "tool/call", "tool/ptc-dispatch-start", "working-directory/change"].includes(event.type);
            if (sharedAcrossWorkbenches) result.note = "\u591A\u4E2A\u5DE5\u4F5C\u53F0\u5171\u7528\u8FD9\u68F5\u5DE5\u4F5C\u6811\uFF0C\u65E0\u6CD5\u5C06\u7D2F\u8BA1\u6539\u52A8\u5355\u72EC\u5F52\u5C5E\u7ED9\u6B64\u7A97\u53E3\u3002";
            else if (observed?.cwd !== route.cwd) result.note = "\u7A97\u53E3\u7684\u5B9E\u9645\u5DE5\u4F5C\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u65E0\u6CD5\u56FA\u5B9A\u7D2F\u8BA1\u6539\u52A8\u3002";
            else if (end && !events.some(afterBoundary)) {
              try {
                const baseline = await readSnapshotReference(reference);
                const snapshot = await captureResultSnapshot(cwd, { id: `result-${result.id}` });
                const team = await this.native.observe(route.sessionId);
                if (team.events.some(afterBoundary)) throw new Error("\u6355\u83B7\u7ED3\u679C\u65F6\u7A97\u53E3\u5DF2\u7EE7\u7EED\u6267\u884C\u6216\u5207\u6362\u76EE\u5F55\u3002");
                if (team.cwd !== route.cwd || sourceBusy(team) || team.childrenKnown !== true || !isDeepStrictEqual(team.children, observed?.children)) throw new Error("\u6355\u83B7\u7ED3\u679C\u65F6\u7A97\u53E3\u76EE\u5F55\u6216\u56E2\u961F\u72B6\u6001\u53D1\u751F\u53D8\u5316\u3002");
                const diff = await compareSnapshots(baseline, snapshot);
                Object.assign(result, {
                  snapshot,
                  workspaceBaseline: baseline,
                  snapshotId: snapshot.id,
                  patch: diff.patch,
                  truncated: diff.truncated,
                  files: diff.files.map((f) => typeof f === "string" ? f : f.path ?? String(f))
                });
              } catch (error) {
                result.note = `\u65E0\u6CD5\u56FA\u5B9A\u8FD9\u6B21\u4EE3\u7801\u7ED3\u679C\uFF1A${message(error)}`;
              }
            } else result.note = "\u7A97\u53E3\u5DF2\u7EE7\u7EED\u6267\u884C\uFF0C\u672A\u5C06\u5F53\u524D\u6587\u4EF6\u5192\u5145\u672C\u8F6E\u7ED3\u675F\u65F6\u7684\u4EE3\u7801\u7ED3\u679C\u3002";
          }
          result.roundDiff = await roundDiff;
          await persist((r) => {
            const c = r.routes.find((x) => x.id === route.id);
            const d = c.dispatches.find((x) => x.id === dispatch.id);
            if (d.result) return;
            d.result = result;
            d.phase = finishedStatus;
            d.error = void 0;
            delete d.admissionCancelRequested;
            if (!c.result || (result.endSeq ?? -1) >= (c.result.endSeq ?? -1)) c.result = result;
            if (d.id === c.dispatches.at(-1)?.id) {
              c.phase = finishedStatus;
              c.error = void 0;
            }
          });
        };
        if (run.nativeWorkbench && reply.replies.some((text2) => text2.trim())) {
          replies.set(dispatch.id, reply);
          this.pendingReplies.set(id, replies);
          for (const notify of this.pendingReplyReaders.get(id) ?? []) notify(replies);
        }
        await finish();
      }
    };
    try {
      if (run.nativeWorkbench) {
        const attached = routes.filter((route) => !route.detachedAt);
        const work = attached.map((route) => isNativeMainline(run, route) ? mainlineObservation.then((observed) => refreshRoute(route, observed)) : refreshRoute(route));
        if (!scopedRoutes || run.integrationIntents?.length || run.integrations?.length || run.merges?.length) {
          work.push(this.refreshMerges(id, view === "workbench"));
        }
        work.push(mainlineObservation.then(async () => {
          for (const finish of evidenceJobs) await finish();
        }));
        const finished = await Promise.allSettled(work);
        const failure = finished.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
        for (const route of routes) if (route.detachedAt) await refreshRoute(route);
      } else {
        const mainline = await mainlineObservation;
        await this.refreshMerges(id, view === "workbench");
        for (const route of routes) await refreshRoute(route, mainline);
      }
    } finally {
      this.pendingReplies.delete(id);
    }
    const updated = await this.readRunMetadata(id);
    if (updated.phase === "cancelled" || updated.phase === "needs_attention" || updated.sourceAtSeq === void 0 || updated.phase === "preparing" && (updated.nativeWorkbench || updated.restoration)) return;
    const phase = updated.routes.some((c) => unfinishedComparisonPhases.has(c.phase)) || updated.mainline?.phase === "running" || updated.mainline?.phase === "queued" || updated.mainline && !updated.mainline.childrenKnown ? "running" : "ready";
    if (updated.phase !== phase) await persist((saved) => {
      saved.phase = phase;
    });
  }
  async releasedWorktreeSessions() {
    const { runs } = await this.store.readMetadata();
    return runs.flatMap((run) => run.routes.flatMap((route) => route.releasedWorktree && !route.purgedAt ? [{
      sessionIds: [.../* @__PURE__ */ new Set([route.sessionId, ...route.releasedWorktree.sessionIds ?? []])],
      runId: run.id,
      routeId: route.id,
      sourceSessionId: run.sourceSessionId,
      sourceCwd: run.sourceCwd,
      entry: run.entry === "standalone" ? "standalone" : "task"
    }] : []));
  }
  async get(id, sourceOpen = false, includePreparationProgress = false, includeResultProgress = false, view) {
    const readDisplay = async () => view === "workbench" ? this.requireReadableRun(await this.store.readWorkbenchView(id)) : this.read(id);
    const preparation = includePreparationProgress && this.workbenchPreparations.get(id);
    if (preparation) {
      const saved = await readDisplay();
      if (saved.nativeWorkbench && (saved.phase === "preparing" || saved.phase === "running") && !saved.gitSetupRequired && !saved.archivedAt && !saved.workbenchArchiveRollback && !saved.workbenchDeletion && !saved.dismissedAt && this.workbenchPreparations.get(id) === preparation) return saved;
    }
    let previewAvailable = false;
    const readFresh = () => this.locked(id, async () => {
      if (previewAvailable) return readDisplay();
      const saved = await (view === "workbench" ? this.readRunMetadata(id) : this.read(id));
      const interrupted = saved.routes.filter((route) => route.directDeleteIntent);
      if (interrupted.length) await this.locked("worktree:allocation", async () => {
        for (const route of interrupted) await this.reconcileDirectDelete(id, route.id).catch(() => void 0);
      });
      if (saved.routes.some((route) => route.releasedWorktree)) {
        await this.locked("worktree:allocation", () => this.reconcileDismissCleanup(saved));
      }
      if (saved.applicationIntent && !saved.applicationIntent.uncertain) {
        const exact = await this.read(id).catch((error) => {
          if (view === "workbench" && error instanceof ComparisonSnapshotUnavailableError) return void 0;
          throw error;
        });
        if (exact) await this.reconcileMainlineApplication(exact);
      }
      await this.refresh(id, sourceOpen, view);
      const run = await readDisplay();
      if (run.entry === "standalone" && run.layout && !run.dismissedAt && (!this.watchingSessionEvents || Date.now() - (this.layoutChecks.get(id) ?? -Infinity) >= 3e4)) {
        await this.rememberLayoutModels(run).then(() => this.layoutChecks.set(id, Date.now())).catch(() => void 0);
      }
      return run;
    });
    if (!includeResultProgress) return readFresh();
    const readReplies = async (replies) => {
      const run = await readDisplay();
      for (const route of run.routes) {
        for (const dispatch of route.dispatches) {
          const reply = replies.get(dispatch.id);
          if (!dispatch.result && reply) dispatch.pendingReply = reply;
        }
      }
      return run;
    };
    const published = this.pendingReplies.get(id);
    if (published) return readReplies(published);
    const readers = this.pendingReplyReaders.get(id) ?? /* @__PURE__ */ new Set();
    this.pendingReplyReaders.set(id, readers);
    let notify;
    const progress = new Promise((resolve3) => {
      notify = (replies) => {
        previewAvailable = true;
        resolve3(replies);
      };
    });
    readers.add(notify);
    try {
      return await Promise.race([readFresh(), progress.then(readReplies)]);
    } finally {
      readers.delete(notify);
      if (!readers.size) this.pendingReplyReaders.delete(id);
    }
  }
  async setWorktree(id, routeId, input) {
    const workspace = workspaceChoice(input);
    return this.locked(id, async () => {
      await this.refresh(id);
      const run = await this.read(id);
      this.requireActiveRun(run);
      const route = run.routes.find((candidate2) => candidate2.id === routeId);
      if (route?.releasedWorktree) throw new ComparisonError("bad-state", "\u8BF7\u5148\u7EE7\u7EED\u6B64\u7A97\u53E3\u4EE5\u91CD\u5EFA\u5DE5\u4F5C\u6811\u3002");
      if (run.nativeWorkbench && route?.cwd) return this.setNativeWorktree(run, route, workspace, route.observedWorkspace?.cwd ?? route.cwd);
      if (!route || run.sourceAtSeq === void 0 || run.restoration || run.selection || route.cleanedAt || route.result || route.dispatches.length || !["idle", "failed"].includes(route.phase)) {
        throw new ComparisonError("bad-state", "\u8BF7\u5728\u7A97\u53E3\u53D1\u9001\u7B2C\u4E00\u6761\u6D88\u606F\u524D\u9009\u62E9\u5DE5\u4F5C\u6811\u3002");
      }
      if (!run.nativeWorkbench) assertWorkspaceMode(workspace, run.mode);
      if (workspace.mode !== "current" && !await gitWorktreeRoot(run.sourceCwd).catch(() => void 0)) {
        throw new ComparisonError("unavailable", "\u9009\u62E9\u6216\u65B0\u5EFA\u5DE5\u4F5C\u6811\u9700\u8981 Git \u9879\u76EE\u3002");
      }
      const same = isDeepStrictEqual(route.workspace, workspace);
      if (same && route.phase === "idle") return run;
      const assertUnsent = async () => {
        if (!route.cwd) return;
        const session = await this.native.observe(route.sessionId);
        if (sourceBusy(session) || session.childrenKnown !== true || session.events.some((event) => event.seq > run.sourceAtSeq && ["turn/start", "user/message"].includes(event.type))) {
          throw new ComparisonError("busy", "\u6B64\u7A97\u53E3\u5DF2\u6709\u6D88\u606F\u6216\u5B50\u4EFB\u52A1\uFF0C\u8BF7\u65B0\u5F00\u7A97\u53E3\u9009\u62E9\u5DE5\u4F5C\u6811\u3002");
        }
      };
      await assertUnsent();
      let pending = route.pendingWorkspace;
      if (!pending || !isDeepStrictEqual(pending.choice, workspace)) {
        const model = run.entry === "standalone" && route.cwd ? await this.native.readSelectedModel(route.sessionId) : route.model;
        pending = {
          choice: workspace,
          model: model ?? null,
          attempt: Math.max(route.attempt, pending?.attempt ?? 0) + 1,
          allocated: same ? route.allocatedWorktree : void 0
        };
      }
      await this.mutate(id, (saved) => {
        saved.routes.find((item) => item.id === routeId).pendingWorkspace = pending;
      });
      const candidate = structuredClone(route);
      recordAttempt(candidate);
      candidate.attempt = pending.attempt;
      candidate.sessionId = `session-comparison-${candidate.id}-${candidate.attempt}`;
      candidate.model = pending.model === null ? void 0 : pending.model ?? route.model;
      candidate.workspace = workspace;
      candidate.workspaceSnapshot = void 0;
      candidate.allocatedWorktree = pending.allocated;
      candidate.pendingWorkspace = void 0;
      await this.locked("worktree:allocation", async () => {
        const directory2 = await this.routeDirectory(run, candidate, (allocation) => this.mutate(id, (saved) => {
          saved.routes.find((item) => item.id === routeId).pendingWorkspace.allocated = allocation;
        }));
        await this.createRouteSession(run, candidate, directory2);
        await assertUnsent();
        Object.assign(candidate, directory2, {
          error: void 0,
          phase: run.nativeWorkbench || run.entry === "standalone" && !run.question ? "idle" : run.attachments.length ? "needs-attachments" : "pending"
        });
        await this.mutate(id, (saved) => {
          this.keepPreviousManagedWorktree(saved, saved.routes.find((item) => item.id === routeId), directory2.repoRoot);
          saved.routes[saved.routes.findIndex((item) => item.id === routeId)] = candidate;
        });
      });
      if (!run.nativeWorkbench && !run.attachments.length && (run.entry !== "standalone" || run.question)) await this.sendInitial(id, routeId);
      await this.refresh(id);
      return this.read(id);
    });
  }
  async idleWorkspaceSession(route, cwd) {
    const source = await this.native.observe(route.sessionId);
    if (this.broadcastAdmissionPending(route.sessionId) || sourceBusy(source) || source.childrenKnown !== true) {
      throw new ComparisonError("busy", "\u8BF7\u7B49\u6B64\u7A97\u53E3\u53CA\u5176\u5B50\u4EFB\u52A1\u7A7A\u95F2\u540E\u518D\u5207\u6362\u5DE5\u4F5C\u6811\u3002");
    }
    if (await this.checkedDirectory(source.cwd).catch(() => void 0) !== cwd) {
      throw new ComparisonError("source-changed", "\u7A97\u683C\u5DE5\u4F5C\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u540E\u518D\u5207\u6362\u3002");
    }
  }
  async resumeReleasedWorktree(id, routeId) {
    if (!this.supportsWorkbenchCleanup) throw new ComparisonError("bad-state", "\u5F53\u524D\u5BBF\u4E3B\u4E0D\u652F\u6301\u91CD\u5EFA\u5DE5\u4F5C\u6811\u3002");
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      let run = await this.read(id);
      if (!run.nativeWorkbench || run.archivedAt || run.workbenchArchiveRollback || run.workbenchDeletion) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u6062\u590D\u7EC4\u5408\uFF0C\u518D\u7EE7\u7EED\u8FD9\u4E2A\u7A97\u53E3\u3002");
      }
      let route = run.routes.find((candidate) => candidate.id === routeId);
      if (route?.releasedWorktree?.pending) {
        await this.reconcileReleasedWorktree(id, routeId);
        run = await this.read(id);
        route = run.routes.find((candidate) => candidate.id === routeId);
      }
      if (!route?.cwd || route.cleanedAt || route.purgedAt || isNativeMainline(run, route)) {
        throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u6CA1\u6709\u53EF\u91CD\u5EFA\u7684\u72EC\u7ACB\u5DE5\u4F5C\u6811\u3002");
      }
      const released = route.releasedWorktree;
      if (!released) return run;
      if (released.pending || route.pendingWorkspace || route.workspaceTransition || route.implementationPreparation || run.taskAdoption && !run.taskAdoption.confirmedAt) {
        throw new ComparisonError("busy", "\u8BF7\u7B49\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u64CD\u4F5C\u7ED3\u675F\u540E\u518D\u7EE7\u7EED\u3002");
      }
      const { cwd, sessionId, allocatedWorktree: allocation } = route;
      if (released.path !== route.repoRoot || route.branch && route.branch !== released.branch || allocation && (allocation.path !== released.path || allocation.branch !== released.branch || allocation.linked?.repositoryIdentity !== released.repositoryIdentity)) {
        throw new ComparisonError("source-changed", "\u7A97\u53E3\u539F\u6765\u7684\u5DE5\u4F5C\u6811\u6216\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5148\u6838\u5BF9\u7ED1\u5B9A\u3002");
      }
      const source = await this.native.observe(sessionId);
      if (this.broadcastAdmissionPending(sessionId) || sourceBusy(source) || source.childrenKnown !== true) {
        throw new ComparisonError("busy", "\u8BF7\u7B49\u6B64\u7A97\u53E3\u53CA\u5176\u5F85\u53D1\u6D88\u606F\u3001\u5B50\u4EFB\u52A1\u7A7A\u95F2\u540E\u518D\u91CD\u5EFA\u3002");
      }
      if (source.sessionId !== sessionId || source.cwd !== cwd) {
        throw new ComparisonError("source-changed", "\u539F\u4F1A\u8BDD\u5DF2\u5207\u6362\u5DE5\u4F5C\u76EE\u5F55\uFF0C\u8BF7\u5148\u6838\u5BF9\u7A97\u53E3\u3002");
      }
      if (this.archivedWorkbenchSessions().has(sessionId)) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u6062\u590D\u6B64\u7A97\u53E3\u7684\u5BF9\u8BDD\uFF0C\u518D\u7EE7\u7EED\u5DE5\u4F5C\u3002");
      }
      const saved = (await this.store.read()).releasedGitCheckouts?.[gitCleanupId(released.path)];
      await this.restoreGitCheckout(saved ?? { ...released, repository: await gitWorktreeRoot(run.sourceCwd) }, cwd);
      return this.read(id);
    }));
  }
  /** Host sends validate the saved cwd before the host falls back to its default directory. */
  async withWorktreeContinuation(cwd, next, shouldRestore) {
    if (!this.supportsWorkbenchCleanup || !isAbsolute5(cwd)) return next();
    if (!await this.findCheckoutRelease(cwd)) return next();
    return this.locked("worktree:allocation", async () => {
      let release = await this.findCheckoutRelease(cwd);
      if (!release) return next();
      if ("record" in release ? release.record.pending : release.legacy.pending) {
        if ("record" in release) await this.reconcileGitCheckoutRelease(gitCleanupId(release.record.path), release.record);
        else await this.reconcileReleasedWorktree(release.runId, release.routeId);
        release = await this.findCheckoutRelease(cwd);
      }
      if (release) {
        if ("record" in release && release.record.dismissal && release.record.branchDeletion?.status === "pending") {
          const record = release.record;
          if (await this.dismissedBranchAbsent(record)) {
            await this.finishDismissedBranch(record, true);
            release = await this.findCheckoutRelease(cwd) ?? release;
          }
        }
        if ("record" in release && release.record.dismissal && release.record.branchDeletion?.status === "deleted") {
          throw new ComparisonError("bad-state", "\u6E05\u7406\u65F6\u5DF2\u5220\u9664\u539F\u5DE5\u4F5C\u6811\u548C\u672C\u5730\u5206\u652F\u3002\u53EF\u67E5\u770B\u5386\u53F2\u5BF9\u8BDD\uFF1B\u7EE7\u7EED\u5DE5\u4F5C\u8BF7\u65B0\u5EFA\u4F1A\u8BDD\u3002");
        }
        if (!shouldRestore) throw new ComparisonError("bad-state", "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\uFF0C\u7EE7\u7EED\u4F1A\u8BDD\u65F6\u4F1A\u4ECE\u539F\u5206\u652F\u91CD\u5EFA\u3002");
        await this.restoreGitCheckout("record" in release ? release.record : { ...release.legacy, repository: await gitWorktreeRoot(release.sourceCwd) }, cwd);
      }
      return next();
    });
  }
  async findCheckoutRelease(cwd) {
    const releases = await this.store.readWorktreeReleases();
    for (let path = cwd; ; path = dirname4(path)) {
      const release = releases.get(path);
      if (release) return release;
      if (dirname4(path) === path) break;
    }
  }
  async restoreGitCheckout(release, cwd) {
    if (release.pending) throw new ComparisonError("busy", "\u5DE5\u4F5C\u6811\u5220\u9664\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
    await this.assertDirectCheckoutUnregistered(release.path);
    const repository = await readWorktreeRepositoryEvidence(release.repository);
    if (!matchesReleasedWorktreeRepository(repository, release)) {
      throw new ComparisonError("source-changed", "\u539F\u9879\u76EE\u7684 Git \u4ED3\u5E93\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5148\u6838\u5BF9\u3002");
    }
    const directoryIdentity = await recreateReleasedWorktree(release.repository, { ...release, repositoryIdentity: repository.identity }, cwd);
    await this.store.update((db) => {
      const id = gitCleanupId(release.path);
      const record = db.releasedGitCheckouts?.[id];
      if (record && record.fingerprint === release.fingerprint) delete db.releasedGitCheckouts[id];
      for (const { route } of this.worktreeBindings(db, release.path)) {
        const saved = route.releasedWorktree;
        if (!saved || saved.fingerprint !== release.fingerprint) continue;
        if (route.allocatedWorktree?.linked) {
          route.allocatedWorktree.linked.ready = true;
          route.allocatedWorktree.linked.repositoryIdentity = repository.identity;
          route.allocatedWorktree.linked.directoryIdentity = directoryIdentity;
        }
        route.branch = release.branch;
        delete route.releasedWorktree;
      }
    });
  }
  async setNativeWorktree(run, route, workspace, observedCwd = route.cwd) {
    if (isNativeMainline(run, route)) throw new ComparisonError("bad-state", "\u8BF7\u5728\u4E3B\u7EBF\u539F\u751F\u4F1A\u8BDD\u4E2D\u7BA1\u7406\u5DE5\u4F5C\u76EE\u5F55\u3002");
    if (route.cleanedAt || route.implementationPreparation || run.phase === "preparing" || run.phase === "waiting_source" || run.taskAdoption && !run.taskAdoption.confirmedAt) {
      throw new ComparisonError("bad-state", "\u8BF7\u7B49\u7A97\u53E3\u5C31\u7EEA\u540E\u518D\u5207\u6362\u5DE5\u4F5C\u6811\u3002");
    }
    return this.locked("worktree:allocation", async () => {
      await this.idleWorkspaceSession(route, observedCwd);
      if (route.cwd === observedCwd && (workspace.mode === "current" && route.cwd === run.sourceCwd || workspace.mode === "existing" && route.repoRoot === workspace.path)) return run;
      const decisionId = run.selection?.routeId === route.id ? selectionKey(run.selection) : void 0;
      if (decisionId) assertImplementationSelection(await this.store.read(), run.id, route.id, route.sessionId, decisionId);
      const events = await this.native.readDurableEvents(route.sessionId);
      const atSeq = events.filter((event) => event.type !== "workspace/changes").at(-1)?.seq ?? -1;
      if (atSeq >= 0) validateBoundary(events, atSeq);
      const model = await this.native.readSelectedModel(route.sessionId);
      const source = { sourceSessionId: route.sessionId, sourceCwd: observedCwd, atSeq, model };
      let transition = route.workspaceTransition;
      if (!transition || !isDeepStrictEqual(transition.choice, workspace) || !isDeepStrictEqual(source, {
        sourceSessionId: transition.sourceSessionId,
        sourceCwd: transition.sourceCwd,
        atSeq: transition.atSeq,
        model: transition.model
      })) {
        const attempt = Math.max(
          route.attempt,
          route.workspaceAttempt ?? 0,
          route.pendingWorkspace?.attempt ?? 0,
          ...(route.implementationPreparationHistory ?? []).map((item) => item.attempt),
          ...(run.merges ?? []).filter((item) => item.routeId === route.id).map((item) => item.continuation?.attempt ?? 0),
          ...(run.integrations ?? []).map((item) => item.continuation?.attempt ?? 0)
        ) + 1;
        transition = { choice: workspace, ...source, attempt };
        await this.mutate(run.id, (saved) => {
          const current = saved.routes.find((item) => item.id === route.id);
          this.retireWorkspaceTransition(saved, current);
          current.workspaceTransition = transition;
          current.workspaceAttempt = attempt;
          current.pendingWorkspace = void 0;
        });
      }
      const request = { ...route, workspace, attempt: transition.attempt, allocatedWorktree: transition.allocated };
      const directory2 = await this.routeDirectory(run, request, (allocated) => this.mutate(run.id, (saved) => {
        saved.routes.find((item) => item.id === route.id).workspaceTransition.allocated = allocated;
      }));
      const destination = observedCwd !== route.cwd && within2(directory2.repoRoot, observedCwd) ? { ...directory2, cwd: observedCwd } : directory2;
      const head = workspace.mode === "current" ? void 0 : await gitWorktreeHead(destination.repoRoot);
      if (workspace.mode !== "current" && !head) throw new ComparisonError("unavailable", "\u76EE\u6807\u5DE5\u4F5C\u6811\u6CA1\u6709\u53EF\u6838\u5B9E\u7684\u63D0\u4EA4\u3002");
      const repositoryIdentity = head ? await readComparisonRepositoryIdentity(destination.repoRoot) : void 0;
      const workspaceSnapshot = workspace.mode !== "current" && head ? destination.cwd === directory2.cwd && directory2.workspaceSnapshot || await captureResultSnapshot(destination.cwd) : void 0;
      const readOnly = Boolean(run.chatOnly || route.workspaceReadOnly) || workspace.mode === "current" || route.workspace?.mode === "current";
      const sessionId = `session-comparison-${route.id}-${transition.attempt}`;
      const checkDestination = async () => {
        if (readOnly) return;
        if (workspace.mode === "existing" && this.native.readActiveWorktreeReferences) {
          const isOtherSession = (id) => id !== route.sessionId && id !== sessionId;
          const bindings = this.worktreeBindings(await this.store.read(), destination.repoRoot);
          const boundSessions = new Set(bindings.filter(({ route: bound }) => !bound.releasedWorktree && isOtherSession(bound.sessionId)).map(({ route: bound }) => bound.sessionId));
          const [active, observedBindings] = await Promise.all([
            this.native.readActiveWorktreeReferences(destination.repoRoot),
            Promise.all([...boundSessions].map((id) => this.native.observe(id).catch(() => void 0)))
          ]);
          if (active.some(isOtherSession) || observedBindings.some((binding) => binding && within2(destination.repoRoot, binding.cwd) && sourceBusy(binding))) {
            throw new ComparisonError("in-use", "\u76EE\u6807\u5DE5\u4F5C\u6811\u6709\u5176\u4ED6\u4F1A\u8BDD\u6B63\u5728\u8FD0\u884C\u6216\u6392\u961F\uFF0C\u8BF7\u7B49\u4EFB\u52A1\u7ED3\u675F\u540E\u518D\u5207\u6362\u3002");
          }
          return;
        }
        const refs = await this.native.readSessionReferences(destination.repoRoot);
        if (refs.some((ref) => !ref.archived && !ref.historical && ref.sessionId !== route.sessionId && ref.sessionId !== sessionId)) {
          throw new ComparisonError("in-use", "\u5176\u4ED6\u4F1A\u8BDD\u6B63\u5728\u4F7F\u7528\u76EE\u6807\u5DE5\u4F5C\u6811\uFF0C\u8BF7\u9009\u62E9\u53E6\u4E00\u68F5\u5DE5\u4F5C\u6811\u3002");
        }
      };
      if (transition.destinationCwd !== destination.cwd) await this.mutate(run.id, (saved) => {
        saved.routes.find((item) => item.id === route.id).workspaceTransition.destinationCwd = destination.cwd;
      });
      await checkDestination();
      await this.idleWorkspaceSession(route, observedCwd);
      const created = await this.native.createCandidate({
        cwd: destination.cwd,
        repoRoot: destination.repoRoot,
        sessionId,
        sourceSessionId: route.sessionId,
        atSeq,
        mode: "plan",
        model,
        title: route.title,
        runId: run.id,
        instruction: route.instruction,
        testCommand: run.testCommand,
        nativeWorkbench: true,
        workspaceContinuation: true,
        ...run.entry === "standalone" ? { standalone: true, ...run.layout ? { layoutManaged: true } : {} } : {},
        ...readOnly ? { chatOnly: true, taskMode: "plan" } : {}
      });
      if (created.sessionId !== sessionId) throw new ComparisonError("bad-state", "\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u5176\u4ED6\u4F1A\u8BDD\u3002");
      if (!transition.created) await this.mutate(run.id, (saved) => {
        saved.routes.find((item) => item.id === route.id).workspaceTransition.created = true;
      });
      const resumed = await this.native.observe(sessionId);
      await this.idleWorkspaceSession(route, observedCwd);
      await checkDestination();
      const latest = await this.native.readDurableEvents(route.sessionId);
      if (resumed.sessionId !== sessionId || resumed.cwd !== destination.cwd || sourceBusy(resumed) || resumed.childrenKnown !== true || resumed.events.some((event) => event.seq > atSeq && (event.type === "turn/start" || event.type === "user/message")) || head && (await gitWorktreeBranch(destination.repoRoot).catch(() => void 0) !== (destination.branch || void 0) || await gitWorktreeHead(destination.repoRoot) !== head || await readComparisonRepositoryIdentity(destination.repoRoot) !== repositoryIdentity) || !isDeepStrictEqual(events.slice(0, atSeq + 1), latest.slice(0, atSeq + 1)) || latest.slice(atSeq + 1).some((event) => event.type !== "workspace/changes")) {
        throw new ComparisonError("source-changed", "\u539F\u4F1A\u8BDD\u6216\u76EE\u6807\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u5DF2\u4FDD\u7559\u5F53\u524D\u7A97\u53E3\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002");
      }
      const updated = await this.store.update((db) => {
        if (decisionId) assertImplementationSelection(db, run.id, route.id, route.sessionId, decisionId);
        const saved = db.runs.find((item) => item.id === run.id);
        const candidate = saved.routes.find((item) => item.id === route.id);
        this.keepPreviousManagedWorktree(saved, candidate, destination.repoRoot);
        recordAttempt(candidate);
        Object.assign(candidate, destination, {
          workspace,
          sessionId,
          model,
          attempt: transition.attempt,
          allocatedWorktree: request.allocatedWorktree,
          workspaceSnapshot,
          workspaceTransition: void 0,
          observedWorkspace: void 0,
          workspaceReadOnly: readOnly ? true : void 0,
          inheritedThroughSeq: atSeq,
          permissionMode: resumed.permissionMode,
          phase: "idle",
          error: void 0,
          taskMode: readOnly ? "plan" : candidate.taskMode
        });
        if (decisionId) {
          saved.selection.sessionId = sessionId;
          db.continuations[saved.taskId] = { sessionId, runId: run.id, routeId: route.id };
        }
        saved.updatedAt = now();
        return structuredClone(saved);
      });
      if (decisionId) await this.restoreContinuationPermissions();
      return updated;
    });
  }
  async cancelWorktreeTransition(id, routeId) {
    return this.locked(id, () => this.mutate(id, (saved) => {
      this.requireActiveRun(saved);
      const route = saved.routes.find((item) => item.id === routeId);
      if (!route) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u7A97\u53E3\u3002");
      this.retireWorkspaceTransition(saved, route);
    }));
  }
  async switchWorktreeBranch(id, routeId, input) {
    const branch = text(input, "\u672C\u5730\u5206\u652F", 240);
    return this.locked(id, async () => {
      await this.refresh(id);
      const run = await this.read(id);
      this.requireActiveRun(run);
      const route = run.routes.find((item) => item.id === routeId);
      if (!run.nativeWorkbench || !route?.cwd || !route.repoRoot || run.restoration || run.taskAdoption && !run.taskAdoption.confirmedAt || route.detachedAt || route.cleanedAt || route.releasedWorktree || route.observedWorkspace || route.implementationPreparation || isNativeMainline(run, route)) {
        throw new ComparisonError("bad-state", "\u8BF7\u5728\u7A7A\u95F2\u7684\u72EC\u7ACB\u5DE5\u4F5C\u6811\u4E2D\u5207\u6362\u5206\u652F\u3002");
      }
      await this.locked("worktree:allocation", () => withTargetWorktreeLock(route.repoRoot, async (root) => {
        const projectRoot = await gitWorktreeRoot(run.sourceCwd).catch(() => void 0);
        const primary = projectRoot && (await listWorktrees(projectRoot))[0]?.path;
        if (!root || root !== route.repoRoot || !projectRoot || root === projectRoot || root === primary || root === run.mergeTarget?.cwd || !(await registeredWorktrees(projectRoot)).some((tree) => tree.path === root)) {
          throw new ComparisonError("bad-state", "\u8BF7\u5728\u6B64\u7A97\u53E3\u7684\u72EC\u7ACB\u5DE5\u4F5C\u6811\u4E2D\u5207\u6362\u5206\u652F\u3002");
        }
        const refs = await this.native.readSessionReferences(root);
        const db = await this.store.read();
        if (this.supportsWorkbenchCleanup && (await this.resumableCheckoutBranches(projectRoot, db, branch)).includes(branch)) {
          throw new ComparisonError("in-use", "\u6B64\u5206\u652F\u4F9B\u539F\u4F1A\u8BDD\u7EED\u804A\u3002\u8BF7\u6253\u5F00\u539F\u4F1A\u8BDD\u5E76\u7EE7\u7EED\u3002");
        }
        if (refs.some((ref) => !ref.archived && ref.sessionId !== route.sessionId) || db.runs.some((other) => other.routes.some((item) => item.id !== routeId && !item.cleanedAt && (item.repoRoot === root || item.cwd === root)))) {
          throw new ComparisonError("in-use", "\u5176\u4ED6\u4F1A\u8BDD\u4ECD\u5728\u4F7F\u7528\u6B64\u5DE5\u4F5C\u6811\u3002");
        }
        await this.idleWorkspaceSession(route, route.cwd);
        await switchLocalBranch(root, branch).catch((error) => {
          throw new ComparisonError("bad-state", message(error));
        });
      }));
      await this.refresh(id);
      return this.read(id);
    });
  }
  retireWorkspaceTransition(run, route) {
    const transition = route.workspaceTransition;
    if (!transition) return;
    const sessionId = `session-comparison-${route.id}-${transition.attempt}`;
    if (transition.allocated) {
      const { allocated: allocation, attempt, destinationCwd: cwd } = transition;
      this.retainOwnedWorktree(run, route, { allocation, cwd, attempt, sessionId });
    }
    if (transition.created && transition.destinationCwd) {
      (route.priorAttempts ??= []).push({ sessionId, cwd: transition.destinationCwd, workspace: transition.choice });
    }
    route.workspaceTransition = void 0;
  }
  async rebindAllocation(allocation, branch) {
    if (!allocation?.linked?.ready || !branch || allocation.branch === branch) return allocation;
    const rebound = { ...allocation, branch };
    return await assertReservedNamedWorktree(rebound).then(() => rebound, () => allocation);
  }
  retainOwnedWorktree(run, route, input) {
    const { allocation, cwd = allocation.path, attempt, sessionId } = input;
    this.recordRetainedWorktree(run, route, {
      path: allocation.path,
      cwd,
      allocation,
      sessionId,
      snapshotId: storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId,
      routeKey: `${route.id}-${attempt}`,
      sourceRoot: run.sourceCwd
    });
  }
  recordRetainedWorktree(run, route, old) {
    if (isNativeMainline(run, route) || this.overlapsRunDirectory(run, old.path)) return;
    const retained = run.retainedWorktrees ??= [];
    const same = retained.find((item) => item.routeId === route.id && item.path === old.path && item.routeKey === old.routeKey);
    if (same) {
      if (!same.purgedAt && !same.allocation?.linked?.ready && old.allocation?.linked?.ready) same.allocation = old.allocation;
      return;
    }
    retained.push({ ...old, id: randomUUID(), routeId: route.id, title: route.title, generatedTitle: route.generatedTitle });
  }
  keepPreviousManagedWorktree(run, route, nextRoot) {
    const { repoRoot: path, cwd, sessionId, attempt } = route;
    if (!path || !cwd || path === nextRoot || route.cleanedAt || route.purgedAt || route.releasedWorktree && !route.releasedWorktree.pending) return;
    const allocation = route.allocatedWorktree?.path === path ? route.allocatedWorktree : void 0;
    if (allocation) {
      this.retainOwnedWorktree(run, route, { allocation, cwd, attempt, sessionId });
    } else if (!route.workspace) {
      const snapshotId = storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId;
      if (snapshotId) this.recordRetainedWorktree(run, route, {
        path,
        cwd,
        sessionId,
        snapshotId,
        routeKey: `${route.id}-${attempt}`,
        sourceRoot: run.sourceCwd
      });
    }
  }
  overlapsRunDirectory(run, path) {
    return [
      run.sourceCwd,
      run.mainline?.cwd,
      run.mergeTarget?.cwd,
      ...(run.merges ?? []).map((record) => record.target.cwd),
      ...(run.integrations ?? []).map((record) => record.target.cwd)
    ].some((directory2) => directory2 && (within2(path, directory2) || within2(directory2, path)));
  }
  worktreeBindings(db, path) {
    return db.runs.flatMap((run) => !run.nativeWorkbench ? [] : run.routes.filter((route) => route.repoRoot === path && route.cwd && within2(path, route.cwd) && !route.cleanedAt && !route.purgedAt && !isNativeMainline(run, route)).map((route) => ({ run, route })));
  }
  sharedAcrossWorkbenches(db, runId, path, sessionId) {
    return this.worktreeBindings(db, path).some(({ run, route }) => run.id !== runId && route.sessionId !== sessionId && !route.releasedWorktree);
  }
  async resumableCheckoutBranches(cwd, db, branch) {
    const matchesBranch = (name) => !!name && (!branch || name === branch);
    const released = Object.values(db.releasedGitCheckouts ?? {}).filter((record) => record.branchDeletion?.status !== "deleted" && matchesBranch(record.branch));
    const routes = db.runs.flatMap((run) => run.routes.flatMap((route) => route.releasedWorktree && !route.purgedAt && matchesBranch(route.releasedWorktree.branch) ? [route.releasedWorktree] : []));
    if (!released.length && !routes.length) return [];
    const repository = await readWorktreeRepositoryEvidence(cwd);
    const required = new Set(routes.filter((record) => matchesReleasedWorktreeRepository(repository, record)).map((record) => record.branch));
    const unverified = [];
    for (const record of released) {
      if (!matchesReleasedWorktreeRepository(repository, record) || required.has(record.branch)) continue;
      const usesPath = (path) => path && within2(record.path, path);
      const referenced = db.runs.some((run) => usesPath(run.sourceCwd) || usesPath(run.mainline?.cwd) || run.routes.some((route) => !route.purgedAt && (usesPath(route.cwd) || usesPath(route.observedWorkspace?.cwd) || route.priorAttempts?.some((attempt) => !attempt.purgedAt && usesPath(attempt.cwd)))));
      if (referenced) required.add(record.branch);
      else unverified.push(record);
    }
    if (unverified.length) {
      const unused = new Set(await this.native.worktreeDirectoriesWithoutSessionReferences?.(unverified.map((record) => record.path)).catch(() => []) ?? []);
      for (const record of unverified) if (!unused.has(record.path)) required.add(record.branch);
    }
    return [...required];
  }
  async list(sourceSessionId, entry, includeDrafts = false) {
    return listWorkbenches(this.readModelContext(), sourceSessionId, entry, includeDrafts);
  }
  archivedWorkbenchSessions() {
    return new Set(this.host.archivedSessionIds?.() ?? []);
  }
  async registeredWorkbenchProjects() {
    const projects = /* @__PURE__ */ new Map();
    for (const workspace of await this.registeredProjects().catch(() => [])) {
      if (typeof workspace?.path === "string" && isAbsolute5(workspace.path) && typeof workspace.id === "string" && workspace.id) {
        projects.set(workspace.path, workspace.id);
      }
    }
    return projects;
  }
  readModelContext(directory2) {
    return {
      store: this.store,
      native: this.native,
      archivedSessionIds: () => this.archivedWorkbenchSessions(),
      sessionTitle: (sessionId) => this.host.sessionTitle?.(sessionId),
      workspaceProjects: () => this.registeredWorkbenchProjects(),
      workbenchConversation: (run) => this.workbenchConversation(run),
      directory: directory2,
      conversationSettled: () => this.conversationWrite.then(() => void 0)
    };
  }
  async workbenches(cwd, sessionId, includePending = false, archiveFilter) {
    return listWorkbenchGroups(this.readModelContext(directorySetting(cwd, "\u9879\u76EE\u76EE\u5F55")), cwd, sessionId, includePending, archiveFilter);
  }
  async inspectWorkbenchDeletion(id) {
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      const db = await this.store.readMetadata();
      const run = db.runs.find((item) => item.id === id);
      if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u4E2A\u7EC4\u5408\u4F1A\u8BDD\u3002", 404);
      if (!run.nativeWorkbench || run.workbenchDeletion) return workbenchDeletionScope(db, run);
      const abandoned = [];
      for (const route of run.routes) {
        if (await this.abandonedWorkspaceTransition(route)) abandoned.push(route);
      }
      if (!abandoned.length) return workbenchDeletionScope(db, run);
      return this.store.update((state) => {
        const current = state.runs.find((item) => item.id === id);
        if (!current) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u4E2A\u7EC4\u5408\u4F1A\u8BDD\u3002", 404);
        for (const previous of abandoned) {
          const route = current.routes.find((item) => item.id === previous.id);
          if (route && isDeepStrictEqual(route, previous)) this.retireWorkspaceTransition(current, route);
        }
        current.updatedAt = now();
        return workbenchDeletionScope(state, current);
      }, false, false);
    }));
  }
  async abandonedWorkspaceTransition(route) {
    const transition = route.workspaceTransition;
    if (!this.native.sessionExists || transition?.choice.mode !== "existing" || transition.created || transition.allocated || route.cleanedAt || route.releasedWorktree || route.observedWorkspace || route.sessionId !== transition.sourceSessionId || route.cwd !== transition.sourceCwd || transition.attempt <= route.attempt) return false;
    try {
      if (!await this.missingWorkspaceDestination(route) || transition.destinationCwd !== transition.choice.path && await pathExists(transition.choice.path)) return false;
      await this.idleWorkspaceSession(route, transition.sourceCwd);
      return await this.native.sessionExists(`session-comparison-${route.id}-${transition.attempt}`) === false;
    } catch {
      return false;
    }
  }
  async pendingWorkbenchDeletions() {
    return (await this.store.readMetadata()).runs.filter((run) => run.workbenchDeletion).map((run) => run.id);
  }
  async deleteWorkbenchConversation(id, operations) {
    return this.locked("session:removal", async () => {
      const scope = await this.inspectWorkbenchDeletion(id);
      const lockSources = (index) => {
        const source = scope.sessionIds[index];
        if (source) return this.locked(`source:${source}`, () => lockSources(index + 1));
        return this.locked(id, async () => {
          const db = await this.store.readMetadata();
          const stored = db.runs.find((item) => item.id === id);
          if (!stored) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u4E2A\u7EC4\u5408\u4F1A\u8BDD\u3002", 404);
          const run = stored.workbenchDeletion ? stored : await this.upgradePreviousWorktrees(stored);
          const current = workbenchDeletionScope(db, run);
          if (!isDeepStrictEqual(scope.sessionIds, current.sessionIds)) {
            throw new ComparisonError("stale", "\u7EC4\u5408\u6210\u5458\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5220\u9664\u3002", 409);
          }
          const jobs = operations.prepare ? await operations.prepare(current) : run.workbenchDeletion;
          if (!jobs) return { status: "removed" };
          const ids = new Set(jobs.map((job) => job.sessionId));
          await this.store.update((state) => {
            const latest = state.runs.find((item) => item.id === id);
            const plan = workbenchDeletionScope(state, latest);
            if (jobs.some((job) => plan.isShared(job.sessionId) || (job.parentSessionId ? !ids.has(job.parentSessionId) : !plan.sessionIds.includes(job.sessionId)))) {
              throw new ComparisonError("stale", "\u4F1A\u8BDD\u5F52\u5C5E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5220\u9664\u3002", 409);
            }
            if (jobs.some((job) => this.broadcastAdmissionPending(job.sessionId))) {
              throw new ComparisonError("busy", "\u4F1A\u8BDD\u6B63\u5728\u63A5\u6536\u5E7F\u64AD\uFF0C\u8BF7\u7A0D\u540E\u518D\u5220\u9664\u3002", 409);
            }
            latest.workbenchDeletion = jobs;
          }, false, false);
          await this.restoreContinuationPermissions();
          if (!await operations.finish(jobs)) return { status: "pending" };
          await this.store.update((state) => {
            const latest = state.runs.find((item) => item.id === id);
            this.preserveDeletedWorkbenchResources(state, latest, ids);
            removeWorkbenchConversation(state, id, ids);
          }, this.host.enableSnapshotCleanup, false);
          this.legacyConversationChecks.delete(id);
          return { status: "removed" };
        });
      };
      return lockSources(0);
    });
  }
  preserveDeletedWorkbenchResources(db, run, deleted) {
    const resources = [...run.retainedWorktrees ?? []];
    for (const route of run.routes) {
      const { cwd, repoRoot: path, allocatedWorktree: allocation } = route;
      if (!cwd || !path || isNativeMainline(run, route) || this.overlapsRunDirectory(run, path) || route.releasedWorktree && !route.releasedWorktree.pending || (allocation ? allocation.path !== path : Boolean(route.workspace))) continue;
      const snapshotId = storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId;
      if (!allocation?.linked && !snapshotId) continue;
      resources.push({
        id: randomUUID(),
        routeId: route.id,
        title: route.title,
        generatedTitle: route.generatedTitle,
        sessionId: route.sessionId,
        path,
        cwd,
        allocation,
        snapshotId,
        routeKey: `${route.id}-${route.attempt}`,
        sourceRoot: run.sourceCwd,
        quarantinePath: route.quarantinePath,
        purgedAt: route.purgedAt,
        purgedBranchCommit: route.purgedBranchCommit,
        purgedBranchRemoved: route.purgedBranchRemoved,
        cleanupArchivedSessionIds: route.cleanupArchivedSessionIds
      });
    }
    for (const worktree of resources) {
      if (worktree.purgedAt || this.overlapsRunDirectory(run, worktree.path)) continue;
      const current = db.projectWorktrees ??= [];
      if (current.some((item) => item.path === worktree.path && item.routeKey === worktree.routeKey)) continue;
      current.push({
        ...worktree,
        runId: run.id,
        projectCwd: run.sourceCwd,
        retainedBranch: run.mergeTarget?.branch,
        cleanupArchivedSessionIds: worktree.cleanupArchivedSessionIds?.filter((sessionId) => !deleted.has(sessionId))
      });
    }
  }
  async sessionRemovalImpact(sessionId) {
    const legacy = await panesSessionRemovalImpact(sessionId);
    const directories = new Set(legacy.directories);
    const workbenches = [];
    const db = await this.store.read();
    this.assertProjectSessionCleanupSettled(db, sessionId);
    for (const run of db.runs) {
      if (!runReferencesSession(run, sessionId)) continue;
      this.assertSessionCleanupSettled(run, sessionId);
      for (const path of sessionWorkDirectories(run, sessionId)) directories.add(path);
      workbenches.push(workbenchGroup(run, workbenchMembers(run, /* @__PURE__ */ new Set())).title);
    }
    if (legacy.workbenchCount) workbenches.push(`${legacy.workbenchCount} \u4E2A\u65E7\u7248\u5DE5\u4F5C\u53F0`);
    return { directories: [...directories], workbenches };
  }
  assertProjectSessionCleanupSettled(db, sessionId) {
    if (db.projectWorktrees?.some((worktree) => !worktree.purgedAt && ((worktree.quarantinePath || worktree.directDeleteIntent || worktree.recyclePending) && worktree.sessionId === sessionId || worktree.cleanupArchivedSessionIds?.includes(sessionId)))) {
      throw new ComparisonError("busy", "\u6B64\u4F1A\u8BDD\u8FD8\u6709\u5F85\u5904\u7406\u7684\u5DE5\u4F5C\u6811\u3002\u8BF7\u5148\u4ECE\u9879\u76EE\u7684\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6838\u5BF9\u76EE\u5F55\u3002", 409);
    }
  }
  assertSessionCleanupSettled(run, sessionId) {
    if (run.retainedWorktrees?.some((old) => !old.purgedAt && (old.cleanupArchivedSessionIds?.includes(sessionId) || old.directDeleteIntent && old.sessionId === sessionId)) || run.routes.some((route) => (route.sessionId === sessionId || route.directDeleteIntent && route.cleanupArchivedSessionIds?.includes(sessionId) || route.id === "mainline" && (run.sourceSessionId === sessionId || run.mainline?.sessionId === sessionId)) && !route.purgedAt && (route.quarantinePath || route.cleanedAt || route.purgeIntent || route.directDeleteIntent || route.cleanupArchivedSessionIds))) {
      throw new ComparisonError("busy", "\u6B64\u4F1A\u8BDD\u8FD8\u6709\u5F85\u5904\u7406\u7684\u76EE\u5F55\u3002\u8BF7\u5728\u539F\u5DE5\u4F5C\u53F0\u6253\u5F00\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\uFF0C\u6062\u590D\u76EE\u5F55\u6216\u786E\u8BA4\u6C38\u4E45\u5220\u9664\u540E\u518D\u5220\u9664\u4F1A\u8BDD\u3002", 409);
    }
  }
  async forgetSession(sessionId, remove, afterForget) {
    await this.locked("session:removal", () => this.locked(`source:${sessionId}`, async () => {
      const ids = (await this.store.read()).runs.filter((run) => runReferencesSession(run, sessionId)).map((run) => run.id).sort();
      const removeLocked = async (index) => {
        if (index < ids.length) return this.locked(ids[index], () => removeLocked(index + 1));
        const db = await this.store.read();
        this.assertProjectSessionCleanupSettled(db, sessionId);
        const runs = db.runs.filter((run) => runReferencesSession(run, sessionId));
        for (const run of runs) this.assertSessionCleanupSettled(run, sessionId);
        if (remove && runs.some((run) => run.workbenchDeletion?.some((item) => item.sessionId === sessionId))) {
          throw new ComparisonError("busy", "\u6B64\u4F1A\u8BDD\u5DF2\u968F\u7EC4\u5408\u5B89\u6392\u5220\u9664\u3002", 409);
        }
        if (remove && (this.broadcastAdmissionPending(sessionId) || runs.some((run) => run.phase === "waiting_source" || run.phase === "preparing" || run.applicationIntent || run.routes.some((route) => route.sessionId === sessionId && (route.pendingWorkspace || route.workspaceTransition || route.purgeIntent))))) {
          throw new ComparisonError("busy", "\u6B64\u4F1A\u8BDD\u6240\u5728\u7684\u5DE5\u4F5C\u53F0\u6B63\u5728\u51C6\u5907\u6216\u4FEE\u6539\u5DE5\u4F5C\u533A\uFF0C\u8BF7\u7A0D\u540E\u518D\u5220\u9664\u3002", 409);
        }
        await remove?.();
        const touched = await this.store.update((db2) => {
          for (const run of db2.runs.filter((run2) => runReferencesSession(run2, sessionId))) {
            for (const route of run.routes) {
              if (route.sessionId === sessionId) this.keepPreviousManagedWorktree(run, route, "");
            }
          }
          const ids2 = removeSessionFromComparisons(db2, sessionId);
          afterForget?.(db2);
          return ids2;
        }, this.host.enableSnapshotCleanup);
        for (const id of touched) this.legacyConversationChecks.delete(id);
        this.allowedSources.delete(sessionId);
        this.native.allowComparisonSource?.(sessionId, false);
        await this.restoreContinuationPermissions();
        await forgetPanesSession(sessionId);
      };
      await removeLocked(0);
    }));
  }
  async renameWorkbench(id, value) {
    const name = text(value, "\u5DE5\u4F5C\u53F0\u540D\u79F0", 80);
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new ComparisonError("bad-request", "\u5DE5\u4F5C\u53F0\u540D\u79F0\u8BF7\u4F7F\u7528\u4E00\u884C\u6587\u5B57\u3002");
    await this.conversationWrite;
    return this.locked(id, async () => {
      if (!await this.workbenchConversation(await this.read(id))) {
        throw new ComparisonError("bad-state", "\u5DE5\u4F5C\u53F0\u6709\u5BF9\u8BDD\u540E\u5373\u53EF\u6539\u540D\u3002");
      }
      const run = await this.mutate(id, (saved) => {
        saved.workbenchName = name;
      });
      const workspaceId = await workbenchWorkspaceId(run.sourceCwd, await this.registeredWorkbenchProjects());
      return workbenchGroup(run, workbenchMembers(run, this.archivedWorkbenchSessions()), { workspaceId });
    });
  }
  async recoverWorkbenchArchives() {
    for (const run of (await this.store.readMetadata()).runs) {
      if (run.workbenchArchiveRollback?.length && !this.disposed) {
        await this.changeWorkbenchArchive(run.id).catch(() => void 0);
      }
    }
  }
  setWorkbenchArchived(id, archived, expectedArchivedAt) {
    return this.changeWorkbenchArchive(id, archived, expectedArchivedAt);
  }
  async noteIndividuallyRestoredMember(sessionId) {
    const eligible = (run) => !run.workbenchDeletion && !run.workbenchStandaloneSessionIds?.includes(sessionId) && workbenchMembers(run, /* @__PURE__ */ new Set()).some((member) => member.sessionId === sessionId && member.createdByWorkbench);
    const groupRestore = (db2) => db2.runs.some((run) => run.workbenchArchiveRollback?.includes(sessionId));
    const db = await this.store.read();
    if (groupRestore(db) || !db.runs.some(eligible)) return;
    await this.store.update((saved) => {
      if (groupRestore(saved)) return;
      for (const run of saved.runs.filter(eligible)) {
        run.workbenchStandaloneSessionIds = [...run.workbenchStandaloneSessionIds ?? [], sessionId];
      }
    });
  }
  async changeWorkbenchArchive(id, archived, expectedArchivedAt) {
    const initial = await this.readRunMetadata(id);
    const sources = workbenchMembers(initial, /* @__PURE__ */ new Set()).map((member) => member.sessionId).sort();
    const apply = async () => {
      let run = await this.readRunMetadata(id);
      const result = () => ({ id, ...run.archivedAt ? { archivedAt: run.archivedAt } : {} });
      const wasArchived = Boolean(run.archivedAt);
      if (wasArchived && expectedArchivedAt !== void 0 && run.archivedAt !== expectedArchivedAt) {
        throw new ComparisonError("stale", "\u6B64\u7EC4\u5408\u5DF2\u91CD\u65B0\u5F52\u6863\uFF0C\u8BF7\u4ECE\u5DE5\u4F5C\u53F0\u5217\u8868\u6062\u590D\u3002", 409);
      }
      if (!run.workbenchArchiveRollback?.length && (archived === void 0 || wasArchived === archived)) return result();
      const exclusive = exclusiveWorkbenchMembers(await this.store.readMetadata(), run);
      if (exclusive.some((sessionId) => !sources.includes(sessionId))) {
        throw new ComparisonError("stale", "\u5DE5\u4F5C\u53F0\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002", 409);
      }
      const changeMember = this.native.setWorkbenchMemberArchived?.bind(this.native);
      if (!changeMember && (run.workbenchArchiveRollback?.length || run.workbenchArchivedSessionIds?.length)) {
        throw new ComparisonError("unavailable", "\u5F53\u524D\u5BBF\u4E3B\u65E0\u6CD5\u6062\u590D\u6B64\u7EC4\u5408\u7684\u4F1A\u8BDD\u5F52\u6863\u72B6\u6001\u3002");
      }
      const isMemberArchived = (sessionId) => {
        const ids = this.host.archivedSessionIds?.();
        if (!Array.isArray(ids)) throw new ComparisonError("unavailable", "\u6682\u65F6\u65E0\u6CD5\u8BFB\u53D6\u539F\u751F\u4F1A\u8BDD\u5F52\u6863\u72B6\u6001\uFF0C\u8BF7\u91CD\u8BD5\u3002");
        return ids.includes(sessionId);
      };
      const setMember = async (sessionId, value) => {
        if ((await panesSessionRemovalImpact(sessionId)).workbenchCount > 0) return false;
        return changeMember({ runId: id, sessionId, archived: value });
      };
      const rollback = async () => {
        for (const sessionId of [...run.workbenchArchiveRollback ?? []].reverse()) {
          if (exclusive.includes(sessionId) && isMemberArchived(sessionId) !== wasArchived) {
            await setMember(sessionId, wasArchived);
          }
          run = await this.mutate(id, (saved) => {
            saved.workbenchArchiveRollback = saved.workbenchArchiveRollback?.filter((item) => item !== sessionId);
            if (!saved.workbenchArchiveRollback?.length) delete saved.workbenchArchiveRollback;
          }, false, "workbench");
        }
      };
      await rollback();
      if (archived === void 0 || wasArchived === archived) return result();
      const targets = archived ? exclusive : exclusive.filter((sessionId) => run.workbenchArchivedSessionIds?.includes(sessionId));
      const changed = [];
      try {
        for (const sessionId of targets) {
          if (!changeMember || isMemberArchived(sessionId) === archived) continue;
          if (archived && this.broadcastAdmissionPending(sessionId)) {
            throw new ComparisonError("busy", "\u4F1A\u8BDD\u6B63\u5728\u63A5\u6536\u5E7F\u64AD\uFF0C\u8BF7\u7A0D\u540E\u518D\u5F52\u6863\u3002", 409);
          }
          run = await this.mutate(id, (saved) => {
            saved.workbenchArchiveRollback = [...changed, sessionId];
          }, false, "workbench");
          if (await setMember(sessionId, archived)) changed.push(sessionId);
          else run = await this.mutate(id, (saved) => {
            saved.workbenchArchiveRollback = [...changed];
          }, false, "workbench");
        }
        run = await this.mutate(id, (saved) => {
          delete saved.workbenchArchiveRollback;
          if (archived) {
            saved.archivedAt = now();
            if (changed.length) saved.workbenchArchivedSessionIds = changed;
          } else {
            delete saved.archivedAt;
            delete saved.workbenchArchivedSessionIds;
          }
        }, false, "workbench");
      } catch (error) {
        try {
          await rollback();
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "\u90E8\u5206\u7A97\u53E3\u7684\u5F52\u6863\u72B6\u6001\u5C1A\u672A\u6062\u590D\uFF0C\u8BF7\u91CD\u8BD5\u3002");
        }
        throw error;
      }
      return result();
    };
    const lockSources = (index) => index === sources.length ? this.locked(id, apply) : this.locked(`source:${sources[index]}`, () => lockSources(index + 1));
    return lockSources(0);
  }
  async notifications(sourceSessionId, since, summaryOnly = false) {
    const db = await (summaryOnly ? this.store.readMetadata() : this.store.read());
    const saved = db.runs.filter((run) => run.sourceSessionId === sourceSessionId && run.trigger === "tool").at(-1);
    const cursor = saved?.id ?? since ?? "";
    if (!saved || saved.archivedAt || saved.id === since) return { run: void 0, cursor };
    if (!summaryOnly) return { run: saved, cursor };
    const { id, phase, createdAt, gitSetupRequired, sourceAtSeq } = saved;
    return { run: { id, sourceSessionId, phase, createdAt, gitSetupRequired, sourceAtSeq }, cursor };
  }
  async retry(id, routeId, fromBaseline = false) {
    return this.locked(id, async () => {
      this.requireActiveRun(await this.read(id));
      await this.refresh(id);
      let run = await this.read(id);
      if (run.phase === "waiting_layout") throw new ComparisonError("bad-state", "\u8BF7\u5148\u786E\u8BA4\u7A97\u53E3\u5E03\u5C40\u3002");
      if (run.restoration && !run.routes[0].cwd) {
        const route2 = run.routes[0];
        if (run.phase !== "needs_attention" || route2.cwd || routeId && route2.id !== routeId) {
          throw new ComparisonError("bad-state", "\u53EF\u4EE5\u5728\u5DF2\u6062\u590D\u7684\u4F1A\u8BDD\u4E2D\u7EE7\u7EED\u8FFD\u95EE\u3002");
        }
        await this.mutate(id, (value) => {
          value.phase = "preparing";
          value.error = void 0;
          value.routes[0].phase = "preparing";
          value.routes[0].error = void 0;
        });
        return this.prepareRestoration(id);
      }
      if (!routeId && run.phase === "needs_attention" && run.sourceAtSeq === void 0) {
        const source = run.entry === "standalone" ? void 0 : await this.native.observe(run.sourceSessionId);
        await this.mutate(id, (r) => {
          r.phase = "preparing";
          r.error = void 0;
          r.waitReason = void 0;
          r.waitStartedAt = now();
          r.sourceTurnStartSeq = source?.activeTurnStartSeq ?? void 0;
          r.sourceRequestSeq = source ? [...source.events].reverse().find((event) => event.type === "user/message" && (event.data.message ?? event.data).source?.kind === "user")?.seq : void 0;
          r.waitingChildren = r.startFrom === "after-team" ? (source?.children ?? []).filter((child) => child.active || child.status === "unknown").map((child) => ({
            sessionId: child.sessionId,
            parentSessionId: child.parentSessionId,
            baselineSeq: child.lastEventSeq,
            priorTurnEndAt: child.lastTurnEndAt,
            mustAdvance: child.status === "queued"
          })) : void 0;
          if (r.trigger === "tool") r.manualSourceRetry = true;
        });
        try {
          await this.advance(id);
        } catch (error) {
          await this.fail(id, error);
        }
        return this.read(id);
      }
      const route = run.routes.find((c) => c.id === routeId);
      if (route?.releasedWorktree) throw new ComparisonError("bad-state", "\u8BF7\u5148\u7EE7\u7EED\u6B64\u7A97\u53E3\u4EE5\u91CD\u5EFA\u5DE5\u4F5C\u6811\u3002");
      if (route?.purgedAt) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C\u4ECD\u53EF\u67E5\u770B\u3002");
      if (route?.cleanedAt) throw new ComparisonError("bad-state", this.host.directWorktreeCleanupOnly ? "\u539F\u5DE5\u4F5C\u6811\u4E0D\u53EF\u7528\u3002" : "\u6B64\u7A97\u53E3\u5DF2\u56DE\u6536\uFF0C\u8BF7\u5148\u5728\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6062\u590D\u76EE\u5F55\u3002");
      if (!route || !["failed", "interrupted", "cancelled", "pending"].includes(route.phase)) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u4E0D\u80FD\u76F4\u63A5\u91CD\u8BD5\u3002\u8BF7\u5148\u6838\u5B9E\u539F\u751F\u6295\u9012\u72B6\u6001\u3002");
      if (run.nativeWorkbench) {
        if (route.cwd || isNativeMainline(run, route)) {
          throw new ComparisonError("bad-state", "\u8BF7\u5728\u539F\u751F\u5BF9\u8BDD\u4E2D\u91CD\u8BD5\uFF0C\u6216\u4ECE\u7ED3\u679C\u9875\u8865\u53D1\u672A\u63A5\u6536\u7684\u5E7F\u64AD\u3002");
        }
        run = await this.mutate(id, (saved) => {
          const window = saved.routes.find((item) => item.id === route.id);
          window.phase = "pending";
          window.error = void 0;
          saved.phase = "preparing";
        });
        await this.advanceNativeWorkbench(run);
        return this.read(id);
      }
      const last = route.dispatches.at(-1);
      const followup = last && (last.origin === "native" || last.initial === false || route.dispatches.length > 1 || Boolean(run.restoration));
      if (followup && last.phase === "cancelled" && !last.result && !fromBaseline) {
        if (last.hasAttachments) throw new ComparisonError("bad-state", "\u6B64\u8FFD\u95EE\u6709\u9644\u4EF6\uFF0C\u8BF7\u91CD\u65B0\u4E0A\u4F20\u540E\u53D1\u9001\u3002");
        await this.assertCancelledDispatch(route, last);
        await this.assertBroadcastModels([route], run);
        await this.send(id, route.id, last.effectiveText ?? last.text, "queue", void 0, false, last.purpose, last.broadcastId);
        await this.refresh(id);
        return this.read(id);
      }
      if (run.restoration) throw new ComparisonError("bad-state", "\u8BF7\u5728\u6062\u590D\u7684\u4F1A\u8BDD\u4E2D\u91CD\u65B0\u53D1\u9001\u8FD9\u6B21\u8FFD\u95EE\u3002");
      if (followup && !fromBaseline) {
        throw new ComparisonError("bad-state", "\u53EF\u5728\u6B64\u7A97\u53E3\u91CD\u65B0\u53D1\u9001\u8BE5\u95EE\u9898\uFF0C\u6216\u4ECE\u8D77\u70B9\u91CD\u505A\u3002");
      }
      let model = route.model;
      if (run.entry === "standalone" && route.dispatches.length) {
        model = await this.native.readSelectedModel(route.sessionId);
        if (!model) throw new ComparisonError("model-required", `\u8BF7\u5148\u4E3A\u300C${route.title}\u300D\u9009\u62E9\u6A21\u578B\uFF0C\u518D\u91CD\u8BD5\u3002`);
      }
      await this.mutate(id, (r) => {
        const c = r.routes.find((x) => x.id === routeId);
        if (c.dispatches.length) {
          this.keepPreviousManagedWorktree(r, c, r.sourceCwd);
          recordAttempt(c);
          c.model = model;
          c.workspace = void 0;
        }
        c.phase = "pending";
        c.error = void 0;
        r.phase = "preparing";
      });
      await this.prepareRoute(id, routeId);
      await this.refresh(id);
      return this.read(id);
    });
  }
  broadcastRoutes(run, routeIds) {
    this.requireActiveRun(run);
    if (run.nativeWorkbench && run.entry === "task" && run.sourceAtSeq === void 0) {
      throw new ComparisonError("bad-state", "\u8BF7\u7B49\u4E3B\u7EBF\u548C\u5B50\u4EFB\u52A1\u6C47\u603B\u5B8C\u6210\u540E\u518D\u5E7F\u64AD\u3002");
    }
    if (!Array.isArray(routeIds) || !routeIds.length || new Set(routeIds).size !== routeIds.length) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u5E7F\u64AD\u7A97\u53E3\u3002");
    }
    return routeIds.map((routeId) => {
      const route = run.routes.find((candidate) => candidate.id === routeId);
      if (route?.releasedWorktree) throw new ComparisonError("bad-state", "\u8BF7\u5148\u7EE7\u7EED\u6B64\u7A97\u53E3\u4EE5\u91CD\u5EFA\u5DE5\u4F5C\u6811\u3002");
      if (route?.purgedAt) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\u3002");
      if (route?.detachedAt) throw new ComparisonError("bad-state", "\u6B64\u4F1A\u8BDD\u5DF2\u79FB\u51FA\u5DE5\u4F5C\u53F0\uFF0C\u8BF7\u5148\u52A0\u56DE\u3002");
      if (route?.cleanedAt) throw new ComparisonError("bad-state", this.host.directWorktreeCleanupOnly ? "\u539F\u5DE5\u4F5C\u6811\u4E0D\u53EF\u7528\u3002" : "\u6B64\u7A97\u53E3\u7684\u76EE\u5F55\u5DF2\u56DE\u6536\uFF0C\u8BF7\u5148\u6062\u590D\u3002");
      if (!route?.cwd || ["pending", "preparing", "needs-attachments", "uncertain"].includes(route.phase)) {
        throw new ComparisonError("bad-state", "\u6240\u9009\u7A97\u53E3\u5C1A\u672A\u5C31\u7EEA\u3002");
      }
      if (run.selection?.routeId === route.id && selectedSession(run, run.selection) !== route.sessionId) {
        throw new ComparisonError("bad-state", "\u5DF2\u91C7\u7EB3\u7684\u662F\u5386\u53F2\u5C1D\u8BD5\uFF0C\u8BF7\u6253\u5F00\u5176\u539F\u751F\u4F1A\u8BDD\u7EE7\u7EED\u3002");
      }
      return route;
    });
  }
  async assertBroadcastModels(routes, run) {
    const selections = await Promise.all(routes.map((route) => this.native.readSelectedModel(route.sessionId, isNativeMainline(run, route))));
    const missing = routes.filter((_, index) => !selections[index]);
    if (missing.length) throw new ComparisonError("model-required", `\u8BF7\u5148\u4E3A${missing.map((route) => `\u300C${route.title}\u300D`).join("\u3001")}\u9009\u62E9\u6A21\u578B\uFF0C\u518D\u53D1\u9001\u5E7F\u64AD\u3002`);
  }
  async checkFollowup(id, routeIds) {
    return this.locked(id, async () => {
      const run = await this.read(id);
      await this.assertBroadcastModels(this.broadcastRoutes(run, routeIds), run);
      return { ready: true };
    });
  }
  broadcastReceipts(value) {
    const receipts = value ?? [];
    if (!Array.isArray(receipts) || receipts.length > 16 || receipts.some((receipt) => typeof receipt !== "string" || !/^[0-9a-f-]{36}$/i.test(receipt))) {
      throw new ComparisonError("bad-request", "\u5E7F\u64AD\u9644\u4EF6\u51ED\u636E\u65E0\u6548\u3002");
    }
    return receipts;
  }
  async readBroadcastHead(root) {
    const options = { timeout: 2e3 };
    try {
      return await runGitText(root, ["symbolic-ref", "--quiet", "HEAD"], options);
    } catch (error) {
      if (error.code !== 1) throw error;
      return runGitText(root, ["rev-parse", "--verify", "HEAD^{commit}"], options);
    }
  }
  async readBroadcastWorkspace(route) {
    const observed = await this.native.observe(route.sessionId);
    const cwd = await this.checkedDirectory(observed.cwd);
    if (observed.sessionId !== route.sessionId || cwd !== route.cwd) {
      throw new Error("\u65E0\u6CD5\u786E\u8BA4\u6536\u4EF6\u7A97\u53E3\u7684\u5DE5\u4F5C\u76EE\u5F55\u3002");
    }
    const root = await gitWorktreeRoot(cwd).catch((error) => {
      if (error.code !== 128 || route.branch || route.allocatedWorktree || route.workspaceSnapshot) throw error;
      return void 0;
    });
    if (!root) return { cwd };
    if (route.repoRoot && root !== route.repoRoot) throw new Error("\u65E0\u6CD5\u786E\u8BA4\u6536\u4EF6\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u3002");
    const [info, repositoryIdentity, head] = await Promise.all([
      lstat5(root, { bigint: true }),
      readComparisonRepositoryIdentity(root),
      this.readBroadcastHead(root)
    ]);
    if (!info.isDirectory() || !head) throw new Error("\u65E0\u6CD5\u786E\u8BA4\u6536\u4EF6\u7A97\u53E3\u7684 Git \u5206\u652F\u3002");
    const directoryIdentity = durableWorktreeDirectoryIdentity(info) ?? `${info.dev}:${info.ino}`;
    return { cwd, git: { root, repositoryIdentity, directoryIdentity, head } };
  }
  async reserveBroadcast(run, input, { applyPreset = false, allowUnconfigured = false } = {}) {
    this.requireActiveRun(run);
    const id = input.clientRequestId === void 0 ? randomUUID() : text(input.clientRequestId, "\u5E7F\u64AD\u6807\u8BC6", 120);
    if (typeof input.text !== "string" || input.text.length > 4e4) throw new ComparisonError("bad-request", "\u8FFD\u95EE\u5185\u5BB9\u65E0\u6548\u3002");
    const question = input.text.trim() ? input.text : "";
    const mode = input.mode ?? "queue";
    if (mode !== "queue" && mode !== "steer") throw new ComparisonError("bad-request", "\u5E7F\u64AD\u53D1\u9001\u65B9\u5F0F\u65E0\u6548\u3002");
    const attachments = input.attachments ?? (input.clientRequestId === void 0 ? void 0 : []);
    if (attachments !== void 0 && (!Array.isArray(attachments) || attachments.length > 16 || attachments.some((file) => !file || typeof file.name !== "string" || typeof file.type !== "string" || !Number.isSafeInteger(file.size) || file.size < 0 || file.sha256 !== void 0 && (typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256))))) {
      throw new ComparisonError("bad-request", "\u9644\u4EF6\u6E05\u5355\u65E0\u6548\u3002");
    }
    const savedAttachments = attachments?.map(({ name, type, size, sha256 }) => ({ name, type, size, ...sha256 ? { sha256 } : {} }));
    const existing = run.broadcasts?.find((batch2) => batch2.id === id);
    if (existing) {
      if (existing.question !== question || existing.mode !== mode || !isDeepStrictEqual(existing.routeIds, input.routeIds) || !isDeepStrictEqual(existing.attachments, savedAttachments)) {
        throw new ComparisonError("broadcast-changed", "\u672C\u6B21\u5E7F\u64AD\u7684\u5185\u5BB9\u6216\u5BF9\u8C61\u5DF2\u53D8\u5316\uFF0C\u8BF7\u4ECE\u7ED3\u679C\u9875\u7EE7\u7EED\u539F\u6279\u6B21\u3002");
      }
      return existing;
    }
    if (run.routes.some((route) => [...route.priorAttempts ?? [], route].some((attempt) => attempt.dispatches?.some((dispatch) => dispatch.broadcastId === id)))) {
      throw new ComparisonError("broadcast-changed", "\u6B64\u5E7F\u64AD\u6807\u8BC6\u5DF2\u7528\u4E8E\u5386\u53F2\u6279\u6B21\uFF0C\u8BF7\u5728\u7ED3\u679C\u9875\u67E5\u770B\u3002");
    }
    const routes = allowUnconfigured ? run.routes.filter((route) => input.routeIds.includes(route.id)) : this.broadcastRoutes(run, input.routeIds);
    const legacyReceipts = routes.map((route) => this.broadcastReceipts(input.attachmentReceipts?.[route.id]));
    if (!question && !(savedAttachments?.length || savedAttachments === void 0 && legacyReceipts.every((receipts) => receipts.length))) {
      throw new ComparisonError("bad-request", "\u8BF7\u8F93\u5165\u8FFD\u95EE\u6216\u4E3A\u6BCF\u6761\u63A5\u6536\u7A97\u53E3\u4E0A\u4F20\u6709\u6548\u9644\u4EF6\u3002");
    }
    if (!allowUnconfigured) await this.assertBroadcastModels(routes, run);
    const mainlineResultId = run.nativeWorkbench && run.entry === "task" && !routes.some((route) => isNativeMainline(run, route)) ? run.mainline?.result?.id : void 0;
    const batch = {
      id,
      question,
      mode,
      routeIds: routes.map((route) => route.id),
      createdAt: now(),
      attachments: savedAttachments,
      ...mainlineResultId ? { mainlineResultId } : {},
      ...run.nativeWorkbench && run.selection ? { selectionDecisionId: selectionKey(run.selection) } : {}
    };
    const reserved = await Promise.all(routes.map(async (route, index) => {
      const initial = !route.dispatches.length && (run.entry === "standalone" || run.nativeWorkbench && !isNativeMainline(run, route));
      const hasAttachments = Boolean(savedAttachments?.length ?? legacyReceipts[index].length);
      const deliveryWorkspace = run.nativeWorkbench && hasAttachments ? await this.readBroadcastWorkspace(route).catch(() => null) : void 0;
      const dispatch = {
        id: randomUUID(),
        requestId: randomUUID(),
        question,
        broadcastId: batch.id,
        text: applyPreset && initial ? this.instruction(run, route, question) : question,
        mode,
        initial,
        hasAttachments,
        deliveryWorkspace,
        phase: "not-sent",
        createdAt: batch.createdAt
      };
      return { routeId: route.id, dispatch };
    }));
    await this.mutate(run.id, (value) => {
      (value.broadcasts ??= []).push(batch);
      if (value.entry === "standalone" && !value.question) value.question = question || "\u9644\u4EF6\u5BF9\u6BD4";
      for (const { routeId, dispatch } of reserved) {
        const route = value.routes.find((candidate) => candidate.id === routeId);
        route.dispatches.push(dispatch);
        if (route.cwd) {
          route.phase = "not-sent";
          route.error = void 0;
        }
      }
    });
    return batch;
  }
  async reserveFollowup(id, input) {
    return this.locked(id, async () => {
      text(input.clientRequestId, "\u5E7F\u64AD\u6807\u8BC6", 120);
      await this.reserveBroadcast(await this.read(id), input);
      return this.read(id);
    });
  }
  broadcastTarget(run, broadcastId, routeId, explicitRetry = false) {
    const route = run.routes.find((candidate) => candidate.id === routeId);
    const dispatch = route && [...route.dispatches].reverse().find((candidate) => candidate.broadcastId === broadcastId);
    if (!route?.cwd || route.cleanedAt || route.releasedWorktree || !dispatch) return;
    const batch = run.broadcasts?.find((candidate) => candidate.id === broadcastId);
    if (run.selection && !explicitRetry) {
      if (run.selection.routeId === route.id ? selectedSession(run, run.selection) !== route.sessionId : batch?.selectionDecisionId !== selectionKey(run.selection)) return;
    }
    return { route, dispatch };
  }
  async sendBroadcastTarget(runId, batch, route, dispatch, rawReceipts, uploadError) {
    if (route.detachedAt) throw new ComparisonError("bad-state", "\u6B64\u4F1A\u8BDD\u5DF2\u79FB\u51FA\u5DE5\u4F5C\u53F0\uFF0C\u8BF7\u5148\u52A0\u56DE\u3002");
    const { receipts, note } = this.broadcastContent(batch, dispatch, rawReceipts, uploadError);
    if (note) {
      await this.setDispatchPhase(runId, route.id, dispatch.id, dispatch.phase, note);
      return;
    }
    await this.admitDispatch(runId, route, dispatch, receipts);
  }
  broadcastContent(batch, dispatch, rawReceipts, uploadError) {
    const receipts = this.broadcastReceipts(rawReceipts);
    const expected = batch?.attachments?.length;
    const needsAttachments = expected === void 0 ? dispatch.hasAttachments && !receipts.length : receipts.length !== expected;
    const note = typeof uploadError === "string" && uploadError.trim() ? uploadError.trim().slice(0, 1e3) : needsAttachments ? "\u8BF7\u4E0A\u4F20\u672C\u6B21\u5E7F\u64AD\u7684\u539F\u9644\u4EF6\u3002" : void 0;
    return { receipts: receipts.length ? receipts : void 0, note };
  }
  queueBroadcastTarget(runId, broadcastId, target, rawReceipts, uploadError, explicitRetry = false) {
    const { route, dispatch } = target;
    const existing = this.broadcastAdmissions.get(dispatch.id);
    if (existing) return existing.operation;
    if (this.disposed) throw new ComparisonError("unavailable", "\u5DE5\u4F5C\u53F0\u6B63\u5728\u5173\u95ED\u3002", 503);
    const operation = this.locked(`broadcast:${route.sessionId}`, async () => {
      const workspace = dispatch.deliveryWorkspace && Array.isArray(rawReceipts) && rawReceipts.length && !uploadError ? await this.readBroadcastWorkspace(route).catch(() => void 0) : void 0;
      const started = await this.locked(runId, async () => {
        const run = await this.read(runId);
        const current = this.broadcastTarget(run, broadcastId, route.id, explicitRetry);
        const pending = this.broadcastAdmissions.get(dispatch.id);
        if (pending?.operation !== operation || run.dismissedAt || !current || current.route.detachedAt || current.route.sessionId !== route.sessionId || current.route.cwd !== route.cwd || current.route.repoRoot !== route.repoRoot || current.route.releasedWorktree || current.route.pendingWorkspace || current.route.directDeleteIntent || current.route.purgeIntent || current.dispatch.id !== dispatch.id || current.dispatch.result) return;
        const saved = current.dispatch;
        if (saved.phase !== "not-sent" && saved.phase !== "uncertain" && !(explicitRetry && dispatch.phase === "cancelled" && saved.phase === "cancelled")) return;
        if (!explicitRetry && (saved.cancelledBeforeAdmission || saved.admissionCancelRequested)) return;
        const batch = run.broadcasts?.find((candidate) => candidate.id === broadcastId);
        const { receipts, note } = this.broadcastContent(batch, saved, rawReceipts, uploadError);
        if (note) {
          await this.setDispatchPhase(runId, route.id, saved.id, saved.phase, note);
          return;
        }
        const expected = saved.deliveryWorkspace;
        const workspaceError = expected === null ? "\u65E0\u6CD5\u6838\u5B9E\u9644\u4EF6\u5E7F\u64AD\u767B\u8BB0\u65F6\u7684\u5DE5\u4F5C\u76EE\u5F55\u3002\u8BF7\u68C0\u67E5\u7A97\u53E3\u540E\u91CD\u65B0\u53D1\u9001\u3002" : expected && (!isDeepStrictEqual(expected, workspace) || expected.git && expected.git.head !== await this.readBroadcastHead(expected.git.root).catch(() => void 0)) ? "\u9644\u4EF6\u5E7F\u64AD\u7684\u5DE5\u4F5C\u6811\u6216 Git \u5206\u652F\u5DF2\u53D8\u5316\u3002\u8BF7\u5207\u56DE\u767B\u8BB0\u65F6\u7684\u5DE5\u4F5C\u6811\u548C\u5206\u652F\u540E\u8865\u53D1\u3002" : void 0;
        if (workspaceError) {
          await this.setDispatchPhase(runId, route.id, saved.id, saved.phase, workspaceError);
          return;
        }
        await this.setDispatchPhase(runId, route.id, saved.id, "uncertain", void 0, explicitRetry);
        pending.started = true;
        return { receipt: this.deliverDispatch(run, current.route, saved, receipts), nativeSource: isNativeMainline(run, current.route) };
      });
      if (!started) return;
      const receipt = await started.receipt;
      const cancel = await this.locked(runId, async () => {
        const saved = await this.currentBroadcastDispatch(runId, target);
        if (!saved || saved.result) return false;
        if (saved.admissionCancelRequested) return true;
        if (saved.phase === "uncertain") await this.setDispatchPhase(runId, route.id, dispatch.id, receipt.phase, receipt.error);
        this.broadcastAdmissions.delete(dispatch.id);
        return false;
      });
      if (!cancel) return;
      const cancelled = await this.native.cancelQueued(route.sessionId, dispatch.requestId, started.nativeSource).catch(() => false);
      await this.locked(runId, async () => {
        const saved = await this.currentBroadcastDispatch(runId, target);
        if (!saved || saved.result || saved.phase === "running" || saved.phase === "cancelled") return;
        const phase = cancelled ? "cancelled" : saved.phase === "uncertain" ? receipt.phase : saved.phase;
        await this.setDispatchPhase(
          runId,
          route.id,
          dispatch.id,
          phase,
          cancelled ? void 0 : "\u5BBF\u4E3B \u672A\u786E\u8BA4\u53D6\u6D88\uFF0C\u8BF7\u6838\u5BF9\u539F\u751F\u961F\u5217\u3002"
        );
        this.broadcastAdmissions.delete(dispatch.id);
      });
    });
    this.broadcastAdmissions.set(dispatch.id, { operation, started: false });
    const release = () => {
      if (this.broadcastAdmissions.get(dispatch.id)?.operation === operation) this.broadcastAdmissions.delete(dispatch.id);
    };
    void operation.then(release, release);
    return operation;
  }
  async currentBroadcastDispatch(runId, target) {
    const run = await this.read(runId);
    return run.routes.find((route) => route.id === target.route.id && route.sessionId === target.route.sessionId)?.dispatches.find((dispatch) => dispatch.id === target.dispatch.id);
  }
  async assertCancelledDispatch(route, dispatch) {
    if (dispatch.cancelledBeforeAdmission) return;
    const events = await this.native.readOwnEvents(route.sessionId);
    if (!readBroadcastProgress(events, dispatch.requestId, dispatch.nativeMessageId).cancelled) {
      throw new ComparisonError("bad-state", "\u5BBF\u4E3B \u672A\u786E\u8BA4\u539F\u6D88\u606F\u5DF2\u53D6\u6D88\uFF0C\u8BF7\u5148\u6838\u5BF9\u539F\u751F\u961F\u5217\u3002");
    }
  }
  async followup(id, input) {
    await this.dispatchFollowup(id, input);
    return this.read(id);
  }
  async deliverFollowup(id, input) {
    if (!input.delivery?.routeId || !input.delivery.sessionId || !input.delivery.dispatchId) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u8981\u6295\u9012\u7684\u5E7F\u64AD\u7A97\u53E3\u3002");
    }
    await this.dispatchFollowup(id, input, input.delivery);
    return { accepted: true };
  }
  async dispatchFollowup(id, input, delivery) {
    const operations = await this.locked(id, async () => {
      const run = await this.read(id);
      const existing = run.broadcasts?.find((saved) => saved.id === input.clientRequestId);
      if (delivery && !existing?.attachments?.length) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u767B\u8BB0\u672C\u6B21\u9644\u4EF6\u5E7F\u64AD\u3002");
      }
      const batch = await this.reserveBroadcast(run, input);
      const scoped = delivery && batch.routeIds.includes(delivery.routeId) ? this.broadcastTarget(run, batch.id, delivery.routeId) : void 0;
      if (delivery && (!scoped || scoped.route.sessionId !== delivery.sessionId || scoped.dispatch.id !== delivery.dispatchId)) {
        throw new ComparisonError("bad-state", "\u5E7F\u64AD\u7A97\u53E3\u6216\u4F1A\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u672C\u8F6E\u5E7F\u64AD\u3002");
      }
      if (existing && (!delivery || scoped?.dispatch.phase === "uncertain" && !this.broadcastAdmissions.has(scoped.dispatch.id))) {
        await this.refresh(id);
      }
      const prepared = await this.read(id);
      const deliveries = [];
      for (const routeId of delivery ? [delivery.routeId] : batch.routeIds) {
        const target = this.broadcastTarget(prepared, batch.id, routeId);
        if (delivery && (target?.route.sessionId !== delivery.sessionId || target?.dispatch.id !== delivery.dispatchId)) {
          throw new ComparisonError("bad-state", "\u5E7F\u64AD\u7A97\u53E3\u6216\u4F1A\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u672C\u8F6E\u5E7F\u64AD\u3002");
        }
        if (!target || target.route.detachedAt || !["not-sent", "uncertain"].includes(target.dispatch.phase)) continue;
        deliveries.push(this.queueBroadcastTarget(id, batch.id, target, input.attachmentReceipts?.[routeId], input.uploadErrors?.[routeId]));
      }
      return deliveries;
    });
    const results = await Promise.allSettled(operations);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  async retryBroadcastTarget(id, broadcastId, routeId, dispatchId, receipts, uploadError) {
    const scheduled = await this.locked(id, async () => {
      this.requireActiveRun(await this.read(id));
      await this.refresh(id);
      const run = await this.read(id);
      const target = this.broadcastTarget(run, broadcastId, routeId, true);
      if (!target) throw new ComparisonError("bad-state", "\u539F\u5E7F\u64AD\u7A97\u53E3\u6216\u4F1A\u8BDD\u5DF2\u4E0D\u53EF\u7528\u3002");
      const { route, dispatch } = target;
      if (route.detachedAt) throw new ComparisonError("bad-state", "\u6B64\u4F1A\u8BDD\u5DF2\u79FB\u51FA\u5DE5\u4F5C\u53F0\uFF0C\u8BF7\u5148\u52A0\u56DE\u3002");
      if (dispatch.id !== dispatchId || !["not-sent", "uncertain", "cancelled"].includes(dispatch.phase)) return;
      const batch = run.broadcasts?.find((candidate) => candidate.id === broadcastId);
      if (dispatch.hasAttachments && !batch?.attachments?.length) {
        throw new ComparisonError("bad-state", "\u6B64\u5386\u53F2\u5E7F\u64AD\u6CA1\u6709\u539F\u9644\u4EF6\u6E05\u5355\uFF0C\u8BF7\u5728\u5BF9\u5E94\u7A97\u53E3\u91CD\u65B0\u53D1\u9001\u3002");
      }
      if (dispatch.phase !== "uncertain") await this.assertBroadcastModels([route], run);
      if (dispatch.phase !== "cancelled") {
        return { operation: this.queueBroadcastTarget(id, broadcastId, target, receipts, uploadError, true) };
      }
      const uploaded = this.broadcastReceipts(receipts);
      if (uploadError || uploaded.length !== (batch?.attachments?.length ?? 0)) {
        await this.setDispatchPhase(id, routeId, dispatch.id, "cancelled", uploadError?.slice(0, 1e3) || "\u8BF7\u4E0A\u4F20\u672C\u6B21\u5E7F\u64AD\u7684\u539F\u9644\u4EF6\u3002");
        return;
      }
      await this.assertCancelledDispatch(route, dispatch);
      if (dispatch.cancelledBeforeAdmission) {
        const progress = readBroadcastProgress(await this.native.readOwnEvents(route.sessionId), dispatch.requestId, dispatch.nativeMessageId);
        if (progress.pending || progress.execution) return;
        if (!progress.cancelled) {
          return { operation: this.queueBroadcastTarget(id, broadcastId, target, uploaded, void 0, true) };
        }
      }
      const next = {
        id: randomUUID(),
        requestId: randomUUID(),
        question: dispatch.question,
        broadcastId,
        text: dispatch.effectiveText ?? dispatch.text,
        mode: dispatch.mode,
        phase: "not-sent",
        createdAt: now(),
        initial: dispatch.initial,
        hasAttachments: dispatch.hasAttachments,
        deliveryWorkspace: dispatch.deliveryWorkspace
      };
      await this.mutate(id, (saved) => {
        saved.routes.find((candidate) => candidate.id === routeId).dispatches.push(next);
      });
      return { operation: this.queueBroadcastTarget(id, broadcastId, { route, dispatch: next }, uploaded, void 0, true) };
    });
    await scheduled?.operation;
    return this.read(id);
  }
  versionedAdoption(run) {
    return Boolean(this.host.directWorktreeCleanupOnly && run.nativeWorkbench);
  }
  async captureAdoptionReplyBoundaries(run) {
    if (!this.versionedAdoption(run)) return;
    const sessions = new Set(run.routes.map((route) => route.sessionId));
    const boundaries = await Promise.all([...sessions].map(async (sessionId) => {
      try {
        const events = await this.native.readEvents(sessionId);
        return { sessionId, seq: events.at(-1)?.seq ?? -1 };
      } catch {
        return void 0;
      }
    }));
    return boundaries.filter((boundary) => boundary !== void 0);
  }
  async recordMainlineSelection(run, application, adoption) {
    const replyBoundaries = await this.captureAdoptionReplyBoundaries(run);
    return this.store.update((db) => {
      const saved = db.runs.find((item) => item.id === run.id);
      if (application) {
        if (saved.applicationIntent?.startedAt !== application.intent.startedAt) return false;
        saved.appliedResult = application.result;
        saved.applicationIntent = void 0;
        saved.updatedAt = application.result.appliedAt;
        if (!application.continueMainline || saved.dismissedAt || !isDeepStrictEqual(continuationCheckpoint(db, run.taskId), application.intent.previousContinuation)) return false;
      }
      if (run.entry === "standalone") {
        const target = saved.routes[0];
        if (!application || !target || target.sessionId !== application.intent.targetSessionId) return false;
        recordRouteSelection(db, saved, target, target.result?.id, false, replyBoundaries);
        return true;
      }
      if (adoption) {
        if (saved.dismissedAt || saved.taskAdoption?.requestId !== adoption.handoff.requestId || adoption.continuation && !isDeepStrictEqual(continuationCheckpoint(db, run.taskId), adoption.continuation.expected)) return false;
        delete saved.previousTaskAdoption;
        saved.taskAdoption = adoption.handoff;
        if (adoption.result) saved.appliedResult = adoption.result;
        saved.updatedAt = adoption.handoff.confirmedAt;
      }
      const active = db.continuations[run.taskId];
      if (!(adoption && replyBoundaries) && saved.selection?.routeId === "mainline" && active?.sessionId === run.sourceSessionId && active.runId === run.id) return true;
      const previous = active && db.runs.find((item) => item.id === active.runId)?.selection;
      if (saved.selection) (saved.selectionHistory ??= []).push(saved.selection);
      saved.selection = {
        routeId: "mainline",
        sessionId: run.sourceSessionId,
        selectedAt: now(),
        decisionId: randomUUID(),
        ...replyBoundaries && { replyBoundaries },
        priorSessionId: active?.sessionId ?? run.taskId,
        resultId: run.mainline?.result?.id,
        priorDecision: active && previous ? { runId: active.runId, decisionId: selectionKey(previous) } : void 0
      };
      saved.updatedAt = now();
      db.continuations[run.taskId] = { sessionId: run.sourceSessionId, runId: run.id, routeId: "mainline" };
      return true;
    });
  }
  async select(id, routeId, resultId, continueCurrent = false, cleanupFingerprint, expectedDecisionId) {
    return this.locked(id, async () => {
      this.requireActiveRun(await this.read(id));
      await this.refresh(id);
      const run = await this.read(id);
      const route = run.routes.find((c) => c.id === routeId);
      const versioned = this.versionedAdoption(run);
      const selection = run.selection;
      const retry = versioned && Boolean(resultId && selection?.routeId === routeId && selection.resultId === resultId && selection.sessionId === route?.sessionId && resultId === (route?.result ?? route?.restoredResult)?.id);
      if (versioned && expectedDecisionId !== void 0 && expectedDecisionId !== (selection ? selectionKey(selection) : null) && !retry) {
        throw new ComparisonError("comparison-stale-selection", "\u91C7\u7EB3\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5F39\u7A97\u6838\u5BF9\u3002");
      }
      if (route?.releasedWorktree) throw new ComparisonError("bad-state", "\u8BF7\u5148\u7EE7\u7EED\u6B64\u7A97\u53E3\u4EE5\u91CD\u5EFA\u5DE5\u4F5C\u6811\u3002");
      if (route?.purgedAt) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C\u4ECD\u53EF\u67E5\u770B\u3002");
      if (route?.detachedAt) throw new ComparisonError("bad-state", "\u6B64\u4F1A\u8BDD\u5DF2\u79FB\u51FA\u5DE5\u4F5C\u53F0\uFF0C\u8BF7\u5148\u52A0\u56DE\u3002");
      if (route?.cleanedAt) throw new ComparisonError("bad-state", this.host.directWorktreeCleanupOnly ? "\u539F\u5DE5\u4F5C\u6811\u4E0D\u53EF\u7528\u3002" : "\u6B64\u7A97\u53E3\u76EE\u5F55\u5DF2\u56DE\u6536\uFF0C\u8BF7\u5148\u5728\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6062\u590D\u76EE\u5F55\u3002");
      const plan = cleanupFingerprint === void 0 ? void 0 : await this.buildSelectionCleanup(run, routeId);
      if (plan && (plan.fingerprint !== cleanupFingerprint || !plan.items.some((item) => item.canRemove))) {
        throw new ComparisonError("stale-preview", "\u5176\u4ED6\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u5220\u9664\u8303\u56F4\u3002");
      }
      if (routeId === "mainline") {
        if (!run.mainline || run.mainline.phase === "unavailable") throw new ComparisonError("bad-state", "\u539F\u4E3B\u7EBF\u6682\u4E0D\u53EF\u7528\u3002");
        await this.recordMainlineSelection(run);
        await this.restoreContinuationPermissions();
        await this.cancelOthersAfterAdoption(run, routeId);
        const cleanup2 = plan && await this.deleteUnselectedWorktrees(id, routeId, plan);
        return { run: await this.read(id), sessionId: run.sourceSessionId, cwd: run.mainline.cwd, cleanup: cleanup2 };
      }
      const result = route?.result ?? (run.nativeWorkbench ? route?.restoredResult : void 0);
      if (!route?.cwd) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u8FD8\u6CA1\u6709\u53EF\u91C7\u7EB3\u7684\u7ED3\u679C\u3002");
      const inheritedEnds = !result && (this.host.continueInheritedWorkbenchResult || this.host.directWorktreeCleanupOnly) && run.nativeWorkbench && continueCurrent && !resultId && cleanupFingerprint === void 0 ? inheritedWorkspaceReplyEnds(route) : void 0;
      if (!result && !inheritedEnds?.size) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u8FD8\u6CA1\u6709\u53EF\u91C7\u7EB3\u7684\u7ED3\u679C\u3002");
      if (resultId && resultId !== result?.id) throw new ComparisonError("comparison-stale-result", "\u7ED3\u679C\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u67E5\u770B\u5F53\u524D\u8FDB\u5EA6\u540E\u518D\u9009\u62E9\u3002");
      if (versioned && comparisonAdoptionEligibility(run, route, result) !== "eligible") {
        if (retry && !cleanupFingerprint && route.sessionId === run.selection?.sessionId) return { run, sessionId: route.sessionId, cwd: route.cwd };
        throw new ComparisonError("comparison-old-result", "\u6B64\u7A97\u53E3\u8FD8\u6CA1\u6709\u672C\u6B21\u91C7\u7EB3\u4E4B\u540E\u5B8C\u6210\u7684\u65B0\u56DE\u590D\u3002\u53EF\u4EE5\u7EE7\u7EED\u5BF9\u8BDD\uFF0C\u518D\u91C7\u7EB3\u65B0\u7ED3\u679C\u3002");
      }
      const observed = await this.native.observe(route.sessionId);
      if (run.nativeWorkbench && observed.cwd !== route.cwd) {
        throw new ComparisonError("bad-state", "\u7A97\u53E3\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u7ED3\u679C\u540E\u518D\u91C7\u7EB3\u3002");
      }
      if (versioned && (sourceBusy(observed) || observed.childrenKnown !== true || this.broadcastAdmissionPending(route.sessionId) || result && (route.phase !== "completed" || observed.events.some((event) => event.seq > (result.endSeq ?? Infinity) && (event.type === "turn/start" || event.type === "user/message"))))) {
        throw new ComparisonError("comparison-stale-result", "\u6240\u9009\u7A97\u53E3\u6709\u66F4\u65B0\u7684\u5BF9\u8BDD\u8FDB\u5EA6\uFF0C\u8BF7\u7B49\u65B0\u56DE\u590D\u5B8C\u6210\u540E\u518D\u91C7\u7EB3\u3002");
      }
      if (inheritedEnds) {
        const boundary = route.inheritedThroughSeq;
        const completedTurns = new Set(observed.events.filter((event) => inheritedEnds.has(event.seq) && event.type === "turn/end" && event.data.reason?.kind === "completed").map((event) => event.data.turn));
        if (observed.sessionId !== route.sessionId || sourceBusy(observed) || observed.childrenKnown !== true || this.broadcastAdmissionPending(route.sessionId) || observed.events.some((event) => event.seq > boundary && (event.type === "turn/start" || event.type === "user/message")) || !observed.events.some((event) => event.seq <= boundary && event.type === "assistant/message" && completedTurns.has(event.data.turn) && contentText(event.data.message?.content ?? event.data.content)?.trim())) {
          throw new ComparisonError("bad-state", "\u65E0\u6CD5\u786E\u8BA4\u6B64\u7A97\u53E3\u5DF2\u63A5\u7EED\u539F\u5BF9\u8BDD\uFF0C\u8BF7\u5237\u65B0\u540E\u518D\u91C7\u7EB3\u3002");
        }
      }
      let moved = !result || observed.events.some((e) => e.seq > (result.endSeq ?? -1) && ["turn/start", "user/message", "tool/call", "tool/ptc-dispatch-start"].includes(e.type));
      if (result?.snapshot) {
        const code = await inspectSnapshotSource(route.cwd, { includeUntracked: "all" });
        const snapshot = result.snapshot;
        moved ||= code.contentFingerprint !== snapshot.contentFingerprint || run.nativeWorkbench === true && code.head !== snapshot.baseCommit;
      }
      if (moved && !continueCurrent) throw new ComparisonError("comparison-stale-result", "\u6B64\u7A97\u53E3\u5728\u7ED3\u679C\u4E4B\u540E\u6709\u65B0\u8FDB\u5EA6\u3002\u8BF7\u9009\u62E9\u6309\u5F53\u524D\u8FDB\u5EA6\u7EE7\u7EED\u3002");
      const replyBoundaries = await this.captureAdoptionReplyBoundaries(run);
      await this.store.update((db) => {
        const saved = db.runs.find((r) => r.id === id);
        if (versioned && !isDeepStrictEqual(saved.selection, selection)) {
          throw new ComparisonError("comparison-stale-selection", "\u91C7\u7EB3\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5F39\u7A97\u6838\u5BF9\u3002");
        }
        recordRouteSelection(db, saved, route, result?.id, moved, replyBoundaries);
      });
      await this.restoreContinuationPermissions();
      await this.cancelOthersAfterAdoption(run, routeId);
      const cleanup = plan && await this.deleteUnselectedWorktrees(id, routeId, plan);
      return { run: await this.read(id), sessionId: route.sessionId, cwd: route.cwd, cleanup };
    });
  }
  async buildTaskAdoptionDeletion(run, routeId) {
    const trees = await this.buildSelectionCleanup(run, routeId, true);
    const items = [];
    for (const route of run.routes.filter((route2) => route2.id !== routeId && !isNativeMainline(run, route2) && !route2.detachedAt)) {
      const tree = trees.items.find((item2) => item2.routeId === route.id);
      const owned = Boolean(route.allocatedWorktree?.linked?.ready && !route.workspace && !route.purgedAt);
      const item = {
        ...tree,
        routeId: route.id,
        title: route.title,
        generatedTitle: route.generatedTitle,
        sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? "",
        files: tree?.files ?? 0,
        bytes: tree?.bytes ?? 0,
        dirty: tree?.dirty ?? false,
        canRemove: false,
        deleteWorktree: owned,
        sessionRevisions: []
      };
      try {
        if (!this.native.previewAdoptionSessions || !this.native.removeAdoptionSession) throw new Error("\u5F53\u524D\u5BBF\u4E3B\u65E0\u6CD5\u5B89\u5168\u6C38\u4E45\u5220\u9664\u4F1A\u8BDD\uFF0C\u8BF7\u4FDD\u7559\u5176\u4ED6\u7A97\u53E3\u3002");
        if (!route.cwd || route.pendingWorkspace || route.directDeleteIntent || route.purgeIntent) throw new Error("\u7A97\u53E3\u76EE\u5F55\u6B63\u5728\u53D8\u66F4\uFF0C\u8BF7\u7A0D\u540E\u91CD\u65B0\u68C0\u67E5\u3002");
        if (this.broadcastAdmissionPending(route.sessionId)) throw new Error("\u8BE5\u7A97\u53E3\u4ECD\u5728\u63A5\u6536\u5E7F\u64AD\uFF0C\u8BF7\u7B49\u6295\u9012\u786E\u8BA4\u540E\u518D\u6E05\u7406\u3002");
        if (route.priorAttempts?.some((attempt) => attempt.sessionId !== route.sessionId)) throw new Error("\u6B64\u7A97\u53E3\u8FD8\u6709\u5386\u53F2\u5C1D\u8BD5\uFF0C\u8BF7\u5148\u6838\u5BF9\u5386\u53F2\u4F1A\u8BDD\u548C\u76EE\u5F55\uFF1B\u672C\u6B21\u4FDD\u7559\u3002");
        if (route.cleanedAt && !route.purgedAt) throw new Error("\u76EE\u5F55\u4ECD\u5728\u56DE\u6536\u533A\uFF0C\u8BF7\u5148\u6838\u5BF9\u540E\u518D\u5220\u9664\u6B64\u7A97\u53E3\u3002");
        if (owned && !tree?.canRemove) throw new Error(tree?.reason ?? "\u65E0\u6CD5\u786E\u8BA4\u6B64\u5DE5\u4F5C\u6811\u53EF\u5220\u9664\u3002");
        item.sessionRevisions = await this.native.previewAdoptionSessions({ sessionId: route.sessionId, cwd: route.cwd, runId: run.id });
        if (!item.sessionRevisions.length || !item.sessionRevisions.some((session) => session.sessionId === route.sessionId)) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u5B8C\u6574\u4F1A\u8BDD\u8303\u56F4\u3002");
        const ids = item.sessionRevisions.map((session) => session.sessionId);
        const db = await this.store.read();
        if (ids.includes(run.sourceSessionId) || ids.includes(run.routes.find((candidate) => candidate.id === routeId).sessionId) || db.runs.some((other) => other.id !== run.id && ids.some((sessionId) => runReferencesSession(other, sessionId))) || Object.values(db.continuations).some((value) => ids.includes(value.sessionId))) throw new Error("\u6B64\u4F1A\u8BDD\u4ECD\u88AB\u5176\u4ED6\u5DE5\u4F5C\u53F0\u6216\u7EE7\u7EED\u4EFB\u52A1\u4F7F\u7528\u3002");
        if (owned && !isDeepStrictEqual([...ids].sort(), (tree?.sessions ?? []).map((session) => session.sessionId).sort())) throw new Error("\u5B50\u4F1A\u8BDD\u8303\u56F4\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002");
        item.canRemove = true;
        item.reason = owned ? void 0 : "\u4EC5\u5220\u9664\u4F1A\u8BDD\uFF0C\u9879\u76EE\u76EE\u5F55\u548C\u7528\u6237\u6307\u5B9A\u7684\u5DE5\u4F5C\u6811\u4FDD\u7559\u3002";
      } catch (error) {
        item.reason = message(error);
      }
      items.push(item);
    }
    return { items, fingerprint: createHash5("sha256").update(JSON.stringify([run.id, routeId, items])).digest("hex") };
  }
  async finishTaskAdoptionDeletion(id) {
    const run = await this.read(id);
    const adoption = run.taskAdoption;
    const plan = adoption?.cleanup;
    const removed = [...plan?.removed ?? []];
    const kept = [];
    if (!adoption?.confirmedAt || !plan || run.selection?.routeId !== "mainline") {
      return { removed, kept: [{ routeId: "", reason: "\u539F\u4E3B\u7EBF\u5C1A\u672A\u5B8C\u6210\u7ED3\u679C\u4EA4\u63A5\uFF0C\u672A\u5220\u9664\u4EFB\u4F55\u7A97\u53E3\u3002" }] };
    }
    if (plan.completedAt) return { removed, kept };
    const verifySessionReferences = async (sessionId) => {
      const db = await this.store.read();
      const latest = db.runs.find((value) => value.id === id);
      if (latest?.taskAdoption?.requestId !== adoption.requestId || !latest.taskAdoption.confirmedAt || latest.selection?.routeId !== "mainline" || sessionId === latest.sourceSessionId || sessionId === latest.routes.find((route) => route.id === adoption.routeId)?.sessionId || db.runs.some((other) => other.id !== id && runReferencesSession(other, sessionId)) || Object.values(db.continuations).some((value) => value.sessionId === sessionId)) throw new Error("\u91C7\u7EB3\u6216\u4F1A\u8BDD\u5F15\u7528\u5DF2\u53D8\u5316\uFF0C\u505C\u6B62\u5220\u9664\u3002");
    };
    try {
      for (const item of plan.items.filter((item2) => !removed.includes(item2.routeId))) {
        const current = await this.read(id);
        const route = current.routes.find((value) => value.id === item.routeId);
        if (!route && item.sessionRevisions.every((session) => plan.deletedSessionIds?.includes(session.sessionId))) {
          removed.push(item.routeId);
          continue;
        }
        if (!item.canRemove || !route || route.sessionId !== item.sessionId) throw new Error("\u5F85\u5220\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u540E\u91CD\u8BD5\u3002");
        for (const session of item.sessionRevisions) await verifySessionReferences(session.sessionId);
        if (!route.purgedAt && !item.sessionRevisions.some((session) => plan.deletingSessionIds?.includes(session.sessionId))) {
          const sessions = await this.native.previewAdoptionSessions({ sessionId: item.sessionId, cwd: route.cwd, runId: id });
          if (!isDeepStrictEqual(sessions, item.sessionRevisions)) throw new Error("\u5F85\u5220\u804A\u5929\u6216\u5B50\u4EFB\u52A1\u5DF2\u6709\u53D8\u5316\uFF0C\u672A\u7EE7\u7EED\u5220\u9664\u3002");
        }
        if (item.deleteWorktree && !route.purgedAt) {
          const target = this.selectionCleanupTarget(current, route);
          const tree = await inspectLinkedRoute(target);
          if (tree.fingerprint !== item.fingerprint) throw new Error("\u5F85\u5220\u5DE5\u4F5C\u6811\u5DF2\u6709\u53D8\u5316\uFF0C\u672A\u7EE7\u7EED\u5220\u9664\u3002");
          await this.assertCleanupSafe(id, route.id);
        }
      }
    } catch (error) {
      return { removed, kept: plan.items.filter((item) => !removed.includes(item.routeId)).map((item) => ({ routeId: item.routeId, reason: message(error) })) };
    }
    for (const item of plan.items.filter((item2) => !removed.includes(item2.routeId))) {
      try {
        await this.locked(id, async () => {
          const current = await this.read(id);
          const route = current.routes.find((value) => value.id === item.routeId);
          if (item.deleteWorktree && !route.purgedAt) {
            const cleanup = await this.deleteUnselectedWorktrees(id, "mainline", { fingerprint: plan.fingerprint, items: [item] }, true);
            if (!cleanup.removed.includes(item.routeId)) throw new Error(cleanup.kept[0]?.reason ?? "\u5DE5\u4F5C\u6811\u672A\u5220\u9664\uFF0C\u804A\u5929\u4ECD\u4FDD\u7559\u3002");
          }
        });
        const sessions = [...item.sessionRevisions].sort((a, b) => Number(a.sessionId === item.sessionId) - Number(b.sessionId === item.sessionId));
        for (const session of sessions) {
          if ((await this.read(id)).taskAdoption?.cleanup?.deletedSessionIds?.includes(session.sessionId)) continue;
          await this.mutate(id, (saved) => {
            const cleanup = saved.taskAdoption.cleanup;
            cleanup.deletingSessionIds = [.../* @__PURE__ */ new Set([...cleanup.deletingSessionIds ?? [], session.sessionId])];
          });
          await this.forgetSession(session.sessionId, async () => {
            await verifySessionReferences(session.sessionId);
            await this.native.removeAdoptionSession({ sessionId: session.sessionId, revision: session.revision });
          }, (db) => {
            const cleanup = db.runs.find((run2) => run2.id === id).taskAdoption.cleanup;
            cleanup.deletedSessionIds = [.../* @__PURE__ */ new Set([...cleanup.deletedSessionIds ?? [], session.sessionId])];
          });
        }
        removed.push(item.routeId);
        await this.mutate(id, (saved) => {
          saved.taskAdoption.cleanup.removed = [...removed];
        });
      } catch (error) {
        kept.push({ routeId: item.routeId, reason: message(error) });
      }
    }
    if (!kept.length) await this.mutate(id, (saved) => {
      const cleanup = saved.taskAdoption.cleanup;
      cleanup.removed = [...removed];
      cleanup.completedAt = now();
      saved.layout = "single";
    });
    return { removed, kept };
  }
  async taskAdoptionContext(id, routeId, resultId) {
    const run = await this.read(id);
    this.requireActiveRun(run);
    const route = run.routes.find((candidate) => candidate.id === routeId);
    if (!run.nativeWorkbench || run.entry !== "task" || !route?.cwd || isNativeMainline(run, route) || route.cleanedAt || route.detachedAt) {
      throw new ComparisonError("bad-state", "\u8BF7\u4ECE\u4EFB\u52A1\u5185\u7684\u5916\u63F4\u7A97\u53E3\u9009\u62E9\u7ED3\u679C\u3002");
    }
    const { result, attempt } = this.findResult(route, resultId);
    if (result.status !== "completed" || !result.replies.some((reply) => reply.trim()) || attempt.sessionId !== route.sessionId) {
      throw new ComparisonError("bad-state", "\u8BF7\u5148\u5B8C\u6210\u5F53\u524D\u7A97\u53E3\u7684\u56DE\u590D\u3002");
    }
    return { run, route, result, baseline: routeBaseline(run, attempt, result) };
  }
  async buildTaskAdoptionPreview(id, routeId, resultId) {
    const { run, route, result, baseline } = await this.taskAdoptionContext(id, routeId, resultId);
    const [source, candidate] = await Promise.all([this.native.observe(run.sourceSessionId), this.native.observe(route.sessionId)]);
    const reply = result.replies.filter((text2) => text2.trim()).join("\n\n");
    let reason = source.cwd !== run.sourceCwd ? "\u539F\u4E3B\u7EBF\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5148\u6838\u5BF9\u3002" : this.broadcastAdmissionPending(source.sessionId) || sourceBusy(source) || source.childrenKnown !== true ? "\u8BF7\u7B49\u5F85\u4E3B\u7EBF\u53CA\u5B50\u4EFB\u52A1\u5B8C\u6210\u540E\u518D\u5E26\u56DE\u7ED3\u679C\u3002" : this.broadcastAdmissionPending(candidate.sessionId) || sourceBusy(candidate) || candidate.childrenKnown !== true ? "\u8BF7\u7B49\u5F85\u6240\u9009\u7A97\u53E3\u53CA\u5B50\u4EFB\u52A1\u5B8C\u6210\u3002" : candidate.cwd !== route.cwd ? "\u6240\u9009\u7A97\u53E3\u76EE\u5F55\u5DF2\u53D8\u5316\u3002" : void 0;
    if (this.versionedAdoption(run) && run.selection && !["eligible", "adopted"].includes(comparisonAdoptionEligibility(run, route, result))) {
      reason ??= "\u8FD9\u662F\u672C\u8F6E\u672A\u91C7\u7EB3\u7684\u7ED3\u679C\u3002\u8BF7\u7EE7\u7EED\u5BF9\u8BDD\uFF0C\u7B49\u65B0\u56DE\u590D\u5B8C\u6210\u540E\u518D\u5E26\u56DE\u539F\u5BF9\u8BDD\u3002";
    }
    const snapshot = result.snapshot;
    if (!reason && snapshot) {
      const current = await inspectSnapshotSource(route.cwd, { includeUntracked: "all" });
      if (current.contentFingerprint !== snapshot.contentFingerprint || current.head !== snapshot.baseCommit) {
        reason = "\u6240\u9009\u56DE\u590D\u4E4B\u540E\u5DE5\u4F5C\u6811\u5DF2\u6709\u65B0\u6539\u52A8\uFF0C\u8BF7\u5148\u5728\u7A97\u53E3\u4E2D\u5B8C\u6210\u65B0\u56DE\u590D\u5E76\u91CD\u65B0\u91C7\u7EB3\u3002";
      }
    }
    if (!reason && candidate.events.some((event) => event.seq > (result.endSeq ?? -1) && ["turn/start", "user/message", "tool/call", "tool/ptc-dispatch-start"].includes(event.type))) {
      reason = "\u6240\u9009\u56DE\u590D\u4E4B\u540E\u4F1A\u8BDD\u5DF2\u6709\u65B0\u8FDB\u5EA6\uFF0C\u8BF7\u5148\u5B8C\u6210\u5F53\u524D\u56DE\u590D\u5E76\u91CD\u65B0\u91C7\u7EB3\u3002";
    }
    const diff = baseline && snapshot ? await compareSnapshots(baseline, snapshot) : void 0;
    const kind = diff?.files.length ? "code" : "text";
    if (!reason && !snapshot && baseline) reason = "\u6B64\u7ED3\u679C\u7F3A\u5C11\u5B8C\u6574\u4EE3\u7801\u5FEB\u7167\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u7A97\u53E3\u7ED3\u679C\u3002";
    const application = kind === "code" && baseline && snapshot ? await previewComparisonApplication(baseline, snapshot, run.sourceCwd) : void 0;
    reason ??= application && !application.canApply ? application.reason ?? "\u6682\u65F6\u4E0D\u80FD\u5B89\u5168\u5E26\u56DE\u6539\u52A8\u3002" : void 0;
    if (kind === "code" && result.sharedTurn) reason = "\u6B64\u56DE\u590D\u5305\u542B\u5171\u4EAB\u8F6E\u6B21\u7684\u6539\u52A8\uFF0C\u6682\u4E0D\u80FD\u72EC\u7ACB\u5E26\u56DE\u3002";
    const targetBranch = await gitWorktreeBranch(run.sourceCwd).catch(() => void 0);
    const fingerprint = createHash5("sha256").update(JSON.stringify([
      id,
      routeId,
      resultId,
      route.sessionId,
      reply,
      run.sourceSessionId,
      run.sourceCwd,
      targetBranch,
      lastSourceEvent(source),
      kind,
      application?.fingerprint,
      ...run.taskAdoptionRevision ? [run.taskAdoptionRevision] : [],
      ...this.versionedAdoption(run) && run.selection ? [selectionKey(run.selection)] : []
    ])).digest("hex");
    return {
      kind,
      reply,
      targetSessionId: run.sourceSessionId,
      targetCwd: run.sourceCwd,
      canApply: !reason,
      reason,
      fingerprint,
      application,
      targetBranch,
      sourceAtSeq: lastSourceEvent(source)
    };
  }
  async previewTaskAdoption(id, routeId, resultId, includeCleanup = true) {
    return this.locked(id, async () => {
      const { run, result } = await this.taskAdoptionContext(id, routeId, resultId);
      const pending = run.taskAdoption;
      if (pending && (!pending.confirmedAt || pending.routeId === routeId && pending.resultId === resultId)) {
        if (pending.routeId !== routeId || pending.resultId !== resultId) {
          throw new ComparisonError("bad-state", "\u8BF7\u5148\u6838\u5BF9\u4E0A\u6B21\u5E26\u56DE\u4E3B\u7EBF\u7684\u7ED3\u679C\uFF0C\u907F\u514D\u91CD\u590D\u5E94\u7528\u3002");
        }
        return {
          kind: pending.kind,
          reply: result.replies.join("\n\n"),
          targetSessionId: run.sourceSessionId,
          targetCwd: run.sourceCwd,
          canApply: true,
          fingerprint: pending.fingerprint,
          notice: pending.confirmedAt ? "\u6B64\u7ED3\u679C\u5DF2\u4FDD\u5B58\u5230\u539F\u4E3B\u7EBF\u3002" : pending.codeAppliedAt ? "\u4EE3\u7801\u5DF2\u5E26\u56DE\uFF0C\u91CD\u8BD5\u53EA\u8865\u5B58\u4E3B\u7EBF\u4E0A\u4E0B\u6587\u3002" : "\u7EE7\u7EED\u6838\u5BF9\u4E0A\u6B21\u4EA4\u63A5\uFF0C\u4E0D\u91CD\u590D\u5E94\u7528\u3002",
          cleanup: includeCleanup ? pending.cleanup ?? (pending.confirmedAt ? void 0 : await this.buildTaskAdoptionDeletion(run, routeId)) : void 0
        };
      }
      const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId);
      return includeCleanup ? { ...preview, cleanup: await this.buildTaskAdoptionDeletion(run, routeId) } : preview;
    });
  }
  async inspectTaskHandoff(id) {
    const db = await this.store.readMetadata();
    const run = await this.store.readRun(id, db);
    const pending = run?.taskAdoption;
    if (run?.entry !== "task" || !pending || pending.confirmedAt) {
      throw new ComparisonError("bad-state", "\u5F53\u524D\u6CA1\u6709\u5F85\u6838\u5BF9\u7684\u4EA4\u63A5\u3002");
    }
    const { result, baseline } = await this.taskAdoptionContext(id, pending.routeId, pending.resultId).catch(() => ({ result: void 0, baseline: void 0 }));
    const [source, durable] = await Promise.all([
      this.native.observe(run.sourceSessionId).catch(() => void 0),
      this.native.readDurableEvents(run.sourceSessionId).catch(() => void 0)
    ]);
    const records2 = durable?.filter((event) => event.type === ADOPTION_CONTEXT_RECORD && event.data.requestId === pending.requestId);
    const exactRecord = records2?.length === 1 && records2[0].data.version === 1 && records2[0].data.text === pending.text && records2[0].data.cwd === run.sourceCwd ? records2[0] : void 0;
    const legacy = pending.deliveryAttemptedAt && durable && readBroadcastProgress(durable, pending.requestId);
    const legacyLive = pending.deliveryAttemptedAt && (!source || readBroadcastProgress(source.events, pending.requestId).pending);
    const context = exactRecord || legacy && legacy.execution ? "saved" : !records2 || records2.length ? "unknown" : "missing";
    const recoveredCode = !pending.codeAppliedAt && pending.gitFingerprint && baseline && result?.snapshot ? await checkComparisonApplication(baseline, result.snapshot, run.sourceCwd, pending.gitFingerprint) : void 0;
    const code = pending.kind === "text" ? "none" : pending.codeAppliedAt || recoveredCode === "applied" ? "applied" : !pending.gitFingerprint || recoveredCode === "unchanged" ? "not-applied" : "unknown";
    const target = code === "applied" ? await inspectSnapshotSource(run.sourceCwd, { includeUntracked: "all" }).catch(() => void 0) : void 0;
    const targetVersion = target && { head: target.head, contentFingerprint: target.contentFingerprint };
    const branch = code === "applied" ? await gitWorktreeBranch(run.sourceCwd).catch(() => void 0) : void 0;
    const continuation = continuationCheckpoint(db, run.taskId);
    const newerSelection = pending.continuationAtStart !== void 0 ? !isDeepStrictEqual(continuation, pending.continuationAtStart ?? void 0) : Boolean(continuation && continuation.runId !== id);
    let reason = !source || source.cwd !== run.sourceCwd || sourceBusy(source) || source.childrenKnown !== true ? "\u8BF7\u5148\u8BA9\u539F\u4E3B\u7EBF\u548C\u5B50\u4EFB\u52A1\u8FDB\u5165\u7A7A\u95F2\u72B6\u6001\uFF0C\u5E76\u6838\u5BF9\u9879\u76EE\u76EE\u5F55\u3002" : !result || run.dismissedAt ? "\u539F\u7ED3\u679C\u6216\u5DE5\u4F5C\u53F0\u5DF2\u4E0D\u53EF\u7528\uFF0C\u53EF\u7ED3\u675F\u8FD9\u6B21\u4EA4\u63A5\u3002" : newerSelection ? "\u4E3B\u7EBF\u5DF2\u6709\u65B0\u7684\u91C7\u7EB3\u51B3\u5B9A\uFF0C\u53EF\u7ED3\u675F\u8FD9\u6B21\u4EA4\u63A5\u3002" : context === "unknown" ? "\u65E0\u6CD5\u6838\u5B9E\u4E0A\u4E0B\u6587\u8BB0\u5F55\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\uFF0C\u6216\u7ED3\u675F\u8FD9\u6B21\u4EA4\u63A5\u3002" : code === "unknown" || code === "applied" && (!targetVersion || branch !== pending.targetBranch || pending.targetVersion && !isDeepStrictEqual(pending.targetVersion, targetVersion)) ? "\u4E3B\u7EBF\u6587\u4EF6\u6216\u5206\u652F\u9700\u8981\u6838\u5BF9\uFF0C\u53EF\u7ED3\u675F\u4EA4\u63A5\u5E76\u4FDD\u7559\u5F53\u524D\u6587\u4EF6\u3002" : context === "missing" && typeof this.native.recordAdoptionContext !== "function" ? "\u5F53\u524D\u5BBF\u4E3B\u65E0\u6CD5\u4FDD\u5B58\u4E3B\u7EBF\u4E0A\u4E0B\u6587\u3002" : void 0;
    if (!reason && code === "not-applied") {
      const preview = await this.buildTaskAdoptionPreview(id, pending.routeId, pending.resultId).catch(() => void 0);
      if (!preview?.canApply || preview.fingerprint !== pending.fingerprint) reason = "\u539F\u6539\u52A8\u9884\u89C8\u5DF2\u5931\u6548\u3002\u7ED3\u675F\u4EA4\u63A5\u540E\uFF0C\u53EF\u91CD\u65B0\u9884\u89C8\u5E76\u91C7\u7EB3\u3002";
    }
    const endReason = legacyLive ? "\u8BF7\u5148\u5728\u4E3B\u7EBF\u53D6\u6D88\u6B64\u4EA4\u63A5\u7684\u65E7\u7248\u5F85\u53D1\u6D88\u606F\uFF0C\u518D\u91CD\u65B0\u6838\u5BF9\u3002" : void 0;
    const fingerprint = createHash5("sha256").update(JSON.stringify([
      id,
      pending,
      code,
      context,
      exactRecord?.seq,
      source && lastSourceEvent(source),
      targetVersion,
      branch,
      continuation,
      reason,
      endReason
    ])).digest("hex");
    return { run, pending, result, targetVersion, continuation, preview: {
      fingerprint,
      code,
      context,
      targetCwd: run.sourceCwd,
      canContinue: !reason,
      canEnd: !endReason,
      reason,
      endReason
    } };
  }
  async previewTaskAdoptionRecovery(id) {
    return this.locked(id, async () => (await this.inspectTaskHandoff(id)).preview);
  }
  async resolveTaskAdoptionRecovery(id, fingerprint, action) {
    if (action !== "continue" && action !== "end") throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u7EE7\u7EED\u6216\u7ED3\u675F\u4EA4\u63A5\u3002");
    return this.locked(`task-adoption:${id}`, async () => {
      const resolved = await this.locked(id, async () => {
        const { run, pending, result, targetVersion, continuation, preview } = await this.inspectTaskHandoff(id);
        if (preview.fingerprint !== fingerprint) throw new ComparisonError("stale-preview", "\u4EA4\u63A5\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        if (action === "end") {
          if (!preview.canEnd) throw new ComparisonError("bad-state", preview.endReason);
          const updated = await this.mutate(id, (saved) => {
            saved.taskAdoption = saved.previousTaskAdoption;
            delete saved.previousTaskAdoption;
            saved.taskAdoptionRevision = randomUUID();
          });
          return { run: updated, sessionId: run.sourceSessionId, confirmed: false };
        }
        if (!preview.canContinue || !result) throw new ComparisonError("bad-state", preview.reason ?? "\u4EA4\u63A5\u7ED3\u679C\u4E0D\u53EF\u7528\u3002");
        if (preview.code === "not-applied") return { retry: pending, checkpoint: { expected: continuation } };
        const recovery = {
          ...pending,
          cleanup: void 0,
          targetVersion,
          ...preview.code === "applied" ? { codeAppliedAt: pending.codeAppliedAt ?? now() } : {}
        };
        if (preview.context === "missing") {
          recovery.contextAttemptedAt ??= now();
          await this.mutate(id, (saved) => {
            saved.taskAdoption = recovery;
          });
          const recorded = await this.native.recordAdoptionContext({
            sessionId: run.sourceSessionId,
            requestId: recovery.requestId,
            text: recovery.text,
            cwd: run.sourceCwd
          });
          if (recorded.status !== "recorded") throw new ComparisonError("bad-state", "\u5BBF\u4E3B\u5C1A\u672A\u786E\u8BA4\u4FDD\u5B58\u4E0A\u4E0B\u6587\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
        return this.completeTaskHandoff(run, recovery, result, { expected: continuation });
      });
      if (resolved.retry) return this.confirmTaskAdoptionHandoff(
        id,
        resolved.retry.routeId,
        resolved.retry.resultId,
        resolved.retry.fingerprint,
        void 0,
        resolved.checkpoint
      );
      return resolved;
    });
  }
  async completeTaskHandoff(run, pending, result, continuation) {
    const applied = pending.kind === "code" ? {
      routeId: pending.routeId,
      resultId: pending.resultId,
      targetSessionId: run.sourceSessionId,
      appliedAt: pending.codeAppliedAt,
      verification: {
        status: "pending",
        command: run.testCommand || result.tests.find((test) => test.provenance?.standalone && (test.status === "passed" || test.status === "failed"))?.command,
        sourceAtSeq: pending.sourceAtSeq ?? -1,
        version: pending.targetVersion?.head ? { head: pending.targetVersion.head, contentFingerprint: pending.targetVersion.contentFingerprint } : void 0
      }
    } : void 0;
    if (!await this.recordMainlineSelection(run, void 0, { handoff: { ...pending, confirmedAt: now() }, result: applied, continuation })) {
      throw new ComparisonError("stale-preview", "\u91C7\u7EB3\u51B3\u5B9A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u4EA4\u63A5\u3002");
    }
    await this.restoreContinuationPermissions();
    return { run: await this.read(run.id), sessionId: run.sourceSessionId, confirmed: true };
  }
  async confirmTaskAdoption(id, routeId, resultId, fingerprint, cleanupFingerprint) {
    return this.locked(`task-adoption:${id}`, async () => {
      const result = await this.confirmTaskAdoptionHandoff(id, routeId, resultId, fingerprint, cleanupFingerprint);
      if (!result.confirmed || !cleanupFingerprint) return result;
      const cleanup = await this.finishTaskAdoptionDeletion(id);
      return {
        ...result,
        run: await this.read(id),
        cleanup,
        ...cleanup.kept.length ? { warning: "\u7ED3\u679C\u5DF2\u4FDD\u5B58\u5230\u4E3B\u7EBF\uFF0C\u90E8\u5206\u7A97\u53E3\u672A\u80FD\u5220\u9664\uFF0C\u5DF2\u4FDD\u7559\u5F85\u91CD\u8BD5\u3002" } : {}
      };
    });
  }
  async confirmTaskAdoptionHandoff(id, routeId, resultId, fingerprint, cleanupFingerprint, checkpoint) {
    return this.locked(id, async () => {
      let { run, route, result, baseline } = await this.taskAdoptionContext(id, routeId, resultId);
      if (checkpoint && !isDeepStrictEqual(continuationCheckpoint(await this.store.read(), run.taskId), checkpoint.expected)) {
        throw new ComparisonError("stale-preview", "\u91C7\u7EB3\u51B3\u5B9A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u4EA4\u63A5\u3002");
      }
      let handoff = run.taskAdoption;
      let deletion;
      const sameResult = handoff?.routeId === routeId && handoff.resultId === resultId;
      if (cleanupFingerprint) {
        if (sameResult && handoff?.cleanup?.fingerprint === cleanupFingerprint) deletion = handoff.cleanup;
        else if (sameResult && handoff?.confirmedAt) throw new ComparisonError("stale-preview", "\u6B64\u6B21\u91C7\u7EB3\u6CA1\u6709\u786E\u8BA4\u8BE5\u5220\u9664\u8303\u56F4\uFF0C\u8BF7\u4FDD\u7559\u5176\u4ED6\u7A97\u53E3\u3002");
        else deletion = await this.buildTaskAdoptionDeletion(run, routeId);
        if (deletion.fingerprint !== cleanupFingerprint || !deletion.items.length || deletion.items.some((item) => !item.canRemove)) {
          throw new ComparisonError("stale-preview", "\u5176\u4ED6\u7A97\u53E3\u6216\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u5220\u9664\u8303\u56F4\u3002");
        }
      }
      if (sameResult && handoff?.confirmedAt && handoff.fingerprint === fingerprint) {
        return { run, sessionId: run.sourceSessionId, confirmed: true };
      }
      if (handoff && !handoff.confirmedAt && (handoff.routeId !== routeId || handoff.resultId !== resultId || handoff.fingerprint !== fingerprint)) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u5B8C\u6210\u4E0A\u6B21\u7ED3\u679C\u4EA4\u63A5\u3002");
      }
      if (!handoff || handoff.confirmedAt) {
        const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId);
        if (!preview.canApply || preview.fingerprint !== fingerprint) throw new ComparisonError("stale-preview", preview.reason ?? "\u4F1A\u8BDD\u6216\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        handoff = {
          routeId,
          resultId,
          fingerprint,
          requestId: `adoption-${randomUUID()}`,
          kind: preview.kind,
          startedAt: now(),
          sourceAtSeq: preview.sourceAtSeq,
          targetBranch: preview.targetBranch,
          continuationAtStart: continuationCheckpoint(await this.store.read(), run.taskId) ?? null,
          text: `\u7528\u6237\u5DF2\u91C7\u7EB3\u300C${route.title}\u300D\u7684\u7ED3\u679C\uFF0C\u4EA4\u56DE\u672C\u4E3B\u7EBF\u4F5C\u4E3A\u540E\u7EED\u4EFB\u52A1\u4E0A\u4E0B\u6587\u3002${preview.kind === "code" ? "\u5176\u76F8\u5BF9\u5171\u540C\u8D77\u70B9\u7684\u4EE3\u7801\u6539\u52A8\u5DF2\u5E26\u56DE\u5F53\u524D\u76EE\u5F55\uFF0C\u4FDD\u6301\u672A\u63D0\u4EA4\uFF1B\u5C1A\u672A\u5728\u4E3B\u7EBF\u590D\u6D4B\u3002" : "\u672C\u6B21\u4EC5\u4EA4\u63A5\u6587\u5B57\u7ED3\u679C\uFF0C\u6CA1\u6709\u5E94\u7528\u4EE3\u7801\u6539\u52A8\u3002"}

\u4EE5\u4E0B\u662F\u8BE5\u7A97\u53E3\u7684\u539F\u59CB\u56DE\u590D\uFF08\u5019\u9009\u5185\u5BB9\uFF0C\u4ECD\u4EE5\u7528\u6237\u8981\u6C42\u4E3A\u51C6\uFF09\uFF1A
${preview.reply}${preview.application ? `

\u672C\u6B21\u5E26\u56DE\u7684\u6587\u4EF6\uFF1A
${preview.application.files.join("\n")}

${preview.application.patch}${preview.application.truncated ? "\n\uFF08\u5DEE\u5F02\u5C55\u793A\u5DF2\u622A\u65AD\uFF1B\u5B9E\u9645\u5E94\u7528\u4F7F\u7528\u5B8C\u6574\u56FA\u5B9A\u5FEB\u7167\u3002\uFF09" : ""}` : ""}`
        };
      }
      handoff.cleanup = deletion;
      await this.mutate(id, (saved) => {
        if (saved.taskAdoption?.confirmedAt) saved.previousTaskAdoption = saved.taskAdoption;
        saved.taskAdoption = { ...handoff };
      });
      const pending = handoff;
      let contextAttempted = false;
      try {
        if (typeof this.native.recordAdoptionContext !== "function") throw new Error("\u5F53\u524D\u5BBF\u4E3B\u4E0D\u652F\u6301\u9759\u9ED8\u8BB0\u5F55\u91C7\u7EB3\u7ED3\u679C\uFF0C\u8BF7\u66F4\u65B0\u63D2\u4EF6\u540E\u91CD\u8BD5\u3002");
        await this.native.prepareAdoptionContext?.(run.sourceSessionId);
        if (pending.kind === "code" && !pending.codeAppliedAt) {
          if (!baseline || !result.snapshot) throw new Error("\u7F3A\u5C11\u7528\u4E8E\u5B89\u5168\u5E94\u7528\u7684\u4EE3\u7801\u5FEB\u7167\u3002");
          const snapshot = result.snapshot;
          if (pending.gitFingerprint) {
            const status = await checkComparisonApplication(baseline, snapshot, run.sourceCwd, pending.gitFingerprint);
            if (status === "uncertain") throw new Error("\u4E0A\u6B21\u5199\u5165\u72B6\u6001\u4E0D\u786E\u5B9A\uFF0C\u8BF7\u68C0\u67E5\u4E3B\u7EBF\u6587\u4EF6\u540E\u518D\u7EE7\u7EED\u3002");
            if (status === "applied") pending.codeAppliedAt = now();
          }
          if (!pending.codeAppliedAt) {
            const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId);
            if (!preview.canApply || preview.fingerprint !== fingerprint || !preview.application) throw new Error(preview.reason ?? "\u6587\u4EF6\u6216\u4F1A\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
            const applied = await applyComparisonApplication(baseline, snapshot, run.sourceCwd, preview.application.fingerprint, async (gitFingerprint) => {
              const observed2 = await this.native.observe(run.sourceSessionId);
              if (observed2.cwd !== run.sourceCwd || sourceBusy(observed2) || observed2.childrenKnown !== true || lastSourceEvent(observed2) !== pending.sourceAtSeq) throw new Error("\u4E3B\u7EBF\u6216\u5B50\u4EFB\u52A1\u5DF2\u6709\u65B0\u8FDB\u5EA6\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
              pending.gitFingerprint = gitFingerprint;
              await this.mutate(id, (saved) => {
                saved.taskAdoption = { ...pending };
              });
            });
            if (!applied.applied) throw new Error(applied.reason ?? "\u6539\u52A8\u672A\u80FD\u5B89\u5168\u5E26\u56DE\u4E3B\u7EBF\u3002");
            pending.codeAppliedAt = now();
          }
          const target = await inspectSnapshotSource(run.sourceCwd, { includeUntracked: "all" });
          pending.targetVersion = { head: target.head, contentFingerprint: target.contentFingerprint };
          await this.mutate(id, (saved) => {
            saved.taskAdoption = { ...pending };
          });
        }
        const observed = await this.native.observe(run.sourceSessionId);
        if (observed.cwd !== run.sourceCwd) throw new Error("\u4E3B\u7EBF\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6062\u590D\u539F\u76EE\u5F55\u540E\u91CD\u8BD5\u4EA4\u63A5\u3002");
        const legacyReceived = !pending.contextAttemptedAt && Boolean(pending.deliveryAttemptedAt) && observed.events.some((event) => event.type === "user/message" && broadcastMessageMatches(event.data.message ?? event.data, pending.requestId));
        if (!legacyReceived) {
          if (pending.kind === "code" && await gitWorktreeBranch(run.sourceCwd).catch(() => void 0) !== pending.targetBranch) throw new Error("\u4E3B\u7EBF\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6062\u590D\u539F\u5206\u652F\u540E\u91CD\u8BD5\u4EA4\u63A5\u3002");
          const progress = { ...observed, events: observed.events.filter((event) => !(event.type === "plugin:dsh-multipane/adoption-context" && event.data.requestId === pending.requestId)) };
          const legacyQueued = Boolean(pending.deliveryAttemptedAt) && observed.events.some((event) => event.type === "agent/inbox/spliced" && event.data.inserted?.some((entry) => broadcastMessageMatches(entry, pending.requestId)));
          const legacyQueueOnly = legacyQueued && progress.events.filter((event) => event.seq > (pending.sourceAtSeq ?? -1)).every((event) => event.type === "agent/inbox/spliced" || event.type === "workspace/changes");
          if (!legacyQueueOnly && lastSourceEvent(progress) !== pending.sourceAtSeq) throw new Error("\u4E3B\u7EBF\u4F1A\u8BDD\u5DF2\u6709\u65B0\u8FDB\u5EA6\uFF0C\u8BF7\u5148\u6838\u5BF9\u4EA4\u63A5\u72B6\u6001\u3002");
          if (pending.targetVersion) {
            const target = await inspectSnapshotSource(run.sourceCwd, { includeUntracked: "all" });
            if (target.head !== pending.targetVersion.head || target.contentFingerprint !== pending.targetVersion.contentFingerprint) {
              throw new Error("\u5E26\u56DE\u540E\u7684\u4E3B\u7EBF\u6587\u4EF6\u6216\u5206\u652F\u5DF2\u6709\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u540E\u518D\u4EA4\u63A5\u3002");
            }
          }
          contextAttempted = true;
          pending.contextAttemptedAt ??= now();
          await this.mutate(id, (saved) => {
            saved.taskAdoption = { ...pending };
          });
          const recorded = await this.native.recordAdoptionContext({
            sessionId: run.sourceSessionId,
            requestId: pending.requestId,
            text: pending.text,
            cwd: run.sourceCwd
          });
          if (recorded.status !== "recorded") throw new Error("\u5BBF\u4E3B\u5C1A\u672A\u786E\u8BA4\u4FDD\u5B58\u4E0A\u4E0B\u6587\uFF0C\u91CD\u8BD5\u4F1A\u6838\u5BF9\u540C\u4E00\u6761\u8BB0\u5F55\u3002");
        }
        return await this.completeTaskHandoff(run, pending, result, checkpoint);
      } catch (error) {
        if (!contextAttempted && !pending.contextAttemptedAt && !pending.deliveryAttemptedAt && !pending.codeAppliedAt) {
          const unchanged = !pending.gitFingerprint || baseline && result.snapshot && await checkComparisonApplication(baseline, result.snapshot, run.sourceCwd, pending.gitFingerprint).catch(() => "uncertain") === "unchanged";
          if (unchanged) await this.mutate(id, (saved) => {
            saved.taskAdoption = saved.previousTaskAdoption;
            delete saved.previousTaskAdoption;
          });
        }
        return { run: await this.read(id), sessionId: run.sourceSessionId, confirmed: false, warning: message(error) };
      }
    });
  }
  async prepareImplementation(id, routeId, sessionId, decisionId, initialCommit) {
    return this.locked(id, async () => {
      await this.refresh(id);
      const run = await this.read(id);
      const route = run.routes.find((item) => item.id === routeId);
      const selection = run.selection;
      this.requireActiveRun(run);
      if (!run.nativeWorkbench || !selection || selectionKey(selection) !== decisionId || selection.routeId !== routeId || !route?.cwd || route.cleanedAt || route.releasedWorktree || route.detachedAt || route.directDeleteIntent || route.purgeIntent || selectedSession(run, selection) !== route.sessionId || route.sessionId !== sessionId && route.priorAttempts?.at(-1)?.sessionId !== sessionId || run.gitSetupRequired || !["ready", "running"].includes(run.phase) || isNativeMainline(run, route) || !selection.resultId) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u91C7\u7EB3\u4E00\u4E2A\u53EF\u7528\u7684\u65B9\u6848\u3002");
      }
      await this.store.read().then((db) => assertImplementationSelection(db, id, routeId, route.sessionId, decisionId));
      const existing = [...route.dispatches].reverse().find((dispatch) => dispatch.purpose === "implementation" && (dispatch.implementationDecisionId === decisionId || !dispatch.implementationDecisionId && dispatch.createdAt >= selection.selectedAt));
      if (route.result && route.result.id !== selection.resultId && route.result.id !== existing?.result?.id) {
        throw new ComparisonError("comparison-stale-result", "\u65B9\u6848\u5DF2\u6709\u65B0\u56DE\u590D\uFF0C\u8BF7\u5148\u91C7\u7EB3\u5F53\u524D\u7ED3\u679C\u518D\u5F00\u59CB\u5B9E\u65BD\u3002");
      }
      if (existing && ["queued", "sent", "steered", "running", "completed"].includes(existing.phase)) return { run, text: existing.text };
      const chosen = this.findResult(route, selection.resultId).result;
      if (chosen.status !== "completed" || !chosen.replies.some((reply) => reply.trim())) {
        throw new ComparisonError("bad-state", "\u6B64\u65B9\u6848\u8FD8\u6CA1\u6709\u5B8C\u6574\u56DE\u590D\uFF0C\u8BF7\u5148\u5728\u7A97\u53E3\u4E2D\u5B8C\u6210\u65B9\u6848\u3002");
      }
      const observed = await this.native.observe(route.sessionId);
      if (observed.cwd !== route.cwd || sourceBusy(observed) || observed.childrenKnown !== true || route.dispatches.some((dispatch) => dispatch !== existing && !dispatch.result && unfinishedComparisonPhases.has(dispatch.phase))) {
        throw new ComparisonError("busy", "\u8BF7\u7B49\u6240\u9009\u7A97\u53E3\u53CA\u5B50\u4EFB\u52A1\u7A7A\u95F2\uFF0C\u518D\u5F00\u59CB\u5B9E\u65BD\u3002");
      }
      if (existing?.phase === "cancelled") await this.assertCancelledDispatch(route, existing);
      const model = await this.native.readSelectedModel(route.sessionId);
      if (!model) throw new ComparisonError("model-required", "\u8BF7\u5148\u5728\u6240\u9009\u7A97\u53E3\u4E2D\u9009\u62E9\u6A21\u578B\u3002");
      let git = await this.inspectGit(run.sourceCwd);
      if (git.status !== "ready" && run.mergeTarget) {
        throw new ComparisonError("source-changed", "\u539F Git \u4ED3\u5E93\u5DF2\u4E0D\u53EF\u7528\uFF0C\u8BF7\u6062\u590D\u9879\u76EE\u4ED3\u5E93\u540E\u7EE7\u7EED\u3002");
      }
      if (git.status === "ready" && initialCommit !== void 0 && !route.implementationPreparation) {
        throw new ComparisonError("stale-preview", "\u9879\u76EE\u5DF2\u6709 Git \u63D0\u4EA4\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u540E\u518D\u5F00\u59CB\u5B9E\u65BD\u3002");
      }
      if (git.status !== "ready") {
        const confirm = initialCommit;
        if (!confirm || typeof confirm.fingerprint !== "string") {
          throw new ComparisonError("git-setup-required", "\u8BF7\u5148\u9884\u89C8\u5E76\u786E\u8BA4\u9879\u76EE\u7684\u9996\u4E2A Git \u63D0\u4EA4\u3002");
        }
        await this.commitInitialGit(run.sourceCwd, confirm.fingerprint, confirm.paths);
        git = await this.inspectGit(run.sourceCwd);
      }
      const launch = await this.recordGitLaunch(git);
      if (run.mergeTarget && run.mergeTarget.repositoryIdentity !== launch.mergeTarget.repositoryIdentity) {
        throw new ComparisonError("source-changed", "\u9879\u76EE\u7684 Git \u4ED3\u5E93\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
      }
      const root = route.repoRoot && await gitWorktreeRoot(route.cwd).catch(() => void 0);
      const independent = root && root === route.repoRoot && root !== git.root && (await registeredWorktrees(git.root)).some((tree) => tree.path === root);
      if (independent) {
        if (route.allocatedWorktree?.linked) await assertReservedNamedWorktree(route.allocatedWorktree);
        if (run.routes.some((other) => other.id !== routeId && !other.cleanedAt && other.repoRoot === root)) {
          throw new ComparisonError("in-use", "\u5176\u4ED6\u7A97\u53E3\u4ECD\u4F7F\u7528\u6B64\u5DE5\u4F5C\u6811\u3002");
        }
        const refs = await this.native.readSessionReferences(root);
        const currentSessionId = route.sessionId;
        if (refs.some((ref) => !ref.archived && ref.sessionId !== currentSessionId && !observed.children?.some((child) => child.sessionId === ref.sessionId))) {
          throw new ComparisonError("in-use", "\u5176\u4ED6\u4F1A\u8BDD\u6B63\u5728\u4F7F\u7528\u6B64\u5DE5\u4F5C\u6811\u3002");
        }
        await this.native.assertRouteWritable(route.sessionId, route.cwd, root);
        await this.mutate(id, (saved) => {
          saved.mergeTarget ??= launch.mergeTarget;
          const target = saved.routes.find((item) => item.id === routeId);
          target.taskMode = "trial";
          target.implementationEnabled = true;
        });
      } else {
        if (existing || route.allocatedWorktree || route.workspace?.mode === "existing" || route.workspace?.mode === "create") {
          throw new ComparisonError("source-changed", "\u6B64\u7A97\u53E3\u7684\u72EC\u7ACB\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6062\u590D\u6216\u6838\u5BF9\u5DE5\u4F5C\u6811\u540E\u7EE7\u7EED\u3002");
        }
        await this.prepareImplementationWorktree(run, route, observed, model, decisionId, launch);
      }
      await this.restoreContinuationPermissions();
      return { run: await this.read(id) };
    });
  }
  async prepareImplementationWorktree(run, route, observed, model, decisionId, launch) {
    if (this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
      throw new ComparisonError("unavailable", "\u5F53\u524D\u7CFB\u7EDF\u6CA1\u6709\u53EF\u9A8C\u8BC1\u7684\u5DE5\u4F5C\u533A\u5199\u5165\u6C99\u7BB1\u3002");
    }
    const { id } = run;
    const sourceSessionId = route.sessionId;
    const events = await this.native.readDurableEvents(sourceSessionId);
    const atSeq = events.at(-1)?.seq;
    if (atSeq === void 0 || observed.latestCompletedSeq === null) {
      throw new ComparisonError("bad-state", "\u8BF7\u5148\u5B8C\u6210\u6B64\u7A97\u53E3\u7684\u65B9\u6848\u5BF9\u8BDD\u3002");
    }
    validateBoundary(events, atSeq);
    let preparation = route.implementationPreparation;
    const changedEvents = (afterSeq) => events.slice(afterSeq + 1).some((event) => ["turn/start", "user/message", "working-directory/change", "model/selection"].includes(event.type));
    if (preparation && (preparation.fromSessionId !== sourceSessionId || preparation.decisionId !== decisionId || !isDeepStrictEqual(preparation.model, model) || changedEvents(preparation.atSeq))) {
      const previous = preparation;
      run = await this.mutate(id, (saved) => {
        const target = saved.routes.find((item) => item.id === route.id);
        (target.implementationPreparationHistory ??= []).push(previous);
        target.implementationPreparation = void 0;
      });
      route = run.routes.find((item) => item.id === route.id);
      preparation = void 0;
    }
    if (!preparation) {
      const original = routeBaseline(run, {});
      const snapshot2 = original?.repositoryIdentity === launch.mergeTarget.repositoryIdentity && original.commit === original.baseCommit ? original : await captureCommittedComparisonSnapshot(run.sourceCwd, { id: `implementation-${route.id}-${randomUUID()}` });
      if (snapshot2 !== original) await this.assertLaunchSnapshot(launch.mergeTarget, snapshot2);
      preparation = {
        decisionId,
        fromSessionId: sourceSessionId,
        atSeq,
        model,
        snapshot: snapshot2,
        attempt: Math.max(
          route.attempt,
          route.workspaceAttempt ?? 0,
          route.pendingWorkspace?.attempt ?? 0,
          ...route.implementationPreparationHistory?.map((item) => item.attempt) ?? []
        ) + 1
      };
      await this.mutate(id, (saved) => {
        saved.routes.find((item) => item.id === route.id).implementationPreparation = preparation;
      });
    }
    const pending = preparation;
    const snapshot = pending.snapshot;
    if (snapshot.repositoryIdentity !== launch.mergeTarget.repositoryIdentity) {
      throw new ComparisonError("source-changed", "\u51C6\u5907\u5B9E\u65BD\u671F\u95F4\uFF0C\u9879\u76EE\u6216\u4F1A\u8BDD\u5DF2\u53D8\u5316\u3002\u8BF7\u5148\u6838\u5BF9\u5F53\u524D\u7A97\u53E3\u3002");
    }
    const candidate = structuredClone(route);
    recordAttempt(candidate);
    candidate.attempt = pending.attempt;
    candidate.sessionId = `session-comparison-${route.id}-${pending.attempt}`;
    candidate.cwd = void 0;
    candidate.workspace = void 0;
    candidate.workspaceSnapshot = snapshot;
    candidate.allocatedWorktree = pending.allocated;
    candidate.implementationPreparation = void 0;
    candidate.inheritedThroughSeq = pending.atSeq;
    candidate.taskMode = "trial";
    candidate.model = pending.model;
    candidate.phase = "idle";
    candidate.error = void 0;
    candidate.implementationEnabled = true;
    return this.locked("worktree:allocation", async () => {
      const directory2 = await this.routeDirectory(run, candidate, (allocated) => this.mutate(id, (saved) => {
        saved.routes.find((item) => item.id === route.id).implementationPreparation.allocated = allocated;
      }));
      await this.native.createCandidate({
        sessionId: candidate.sessionId,
        sourceSessionId,
        atSeq: pending.atSeq,
        cwd: directory2.cwd,
        repoRoot: directory2.repoRoot,
        sourceCwd: run.sourceCwd,
        mode: "trial",
        taskMode: "trial",
        nativeWorkbench: true,
        implementationContinuation: true,
        title: route.title,
        runId: id,
        model: pending.model,
        instruction: route.instruction,
        testCommand: run.testCommand,
        ...run.entry === "standalone" ? { standalone: true, ...run.layout ? { layoutManaged: true } : {} } : {}
      });
      const latest = await this.native.observe(sourceSessionId);
      if (sourceBusy(latest) || latest.childrenKnown !== true || latest.cwd !== route.cwd || !isDeepStrictEqual(events.slice(0, pending.atSeq + 1), latest.events.slice(0, pending.atSeq + 1)) || latest.events.slice(pending.atSeq + 1).some((event) => ["turn/start", "user/message", "working-directory/change", "model/selection"].includes(event.type))) {
        throw new ComparisonError("source-changed", "\u539F\u4F1A\u8BDD\u5728\u51C6\u5907\u5B9E\u65BD\u65F6\u6709\u65B0\u8FDB\u5EA6\uFF0C\u5DF2\u4FDD\u7559\u539F\u7A97\u53E3\u3002");
      }
      return this.store.update((db) => {
        assertImplementationSelection(db, id, route.id, sourceSessionId, decisionId);
        const saved = db.runs.find((item) => item.id === id);
        const index = saved.routes.findIndex((item) => item.id === route.id);
        this.keepPreviousManagedWorktree(saved, saved.routes[index], directory2.repoRoot);
        saved.routes[index] = { ...candidate, ...directory2 };
        saved.selection.sessionId = candidate.sessionId;
        saved.mergeTarget ??= launch.mergeTarget;
        saved.updatedAt = now();
        db.continuations[saved.taskId] = { sessionId: candidate.sessionId, runId: id, routeId: route.id };
        return structuredClone(saved);
      });
    });
  }
  async cancelOthersAfterAdoption(run, selected) {
    if (!this.options.keepOtherWindowsOnAdoption && (run.stopOthersOnSelect ?? (await this.settings()).stopOthersOnSelect)) {
      await this.cancelOthers(run.id, selected);
    }
  }
  async cancelOthers(id, selected, includeDetached = selected === void 0) {
    const run = await this.readRunMetadata(id);
    for (const route of run.routes.filter((c) => c.id !== selected && (includeDetached || !c.detachedAt))) {
      if (route.phase === "pending" || route.phase === "needs-attachments") {
        await this.mutate(id, (r) => {
          r.routes.find((c) => c.id === route.id).phase = "cancelled";
        }, false, "workbench");
        continue;
      }
      for (const dispatch of route.dispatches.filter(canCancelComparisonDispatch)) {
        await this.cancelDispatch(run, route, dispatch, false);
      }
    }
    await this.refresh(id, false, "workbench");
  }
  async cancelDispatch(run, route, dispatch, reportUnconfirmed) {
    if (dispatch.phase === "not-sent") {
      await this.setDispatchPhase(run.id, route.id, dispatch.id, "cancelled", void 0, false, "workbench");
      this.broadcastAdmissions.delete(dispatch.id);
      return;
    }
    const admission = this.broadcastAdmissions.get(dispatch.id);
    if (admission) {
      if (!admission.started) this.broadcastAdmissions.delete(dispatch.id);
      await this.mutate(run.id, (saved) => {
        const candidate = saved.routes.find((item) => item.id === route.id);
        const current = candidate.dispatches.find((item) => item.id === dispatch.id);
        current.admissionCancelRequested = true;
        current.error = admission.started ? "\u6B63\u5728\u7B49\u5F85\u5BBF\u4E3B\u786E\u8BA4\u6295\u9012\u72B6\u6001\u548C\u53D6\u6D88\u7ED3\u679C\u3002" : "\u5BBF\u4E3B \u672A\u786E\u8BA4\u53D6\u6D88\uFF0C\u8BF7\u6838\u5BF9\u539F\u751F\u961F\u5217\u3002";
        if (candidate.dispatches.at(-1)?.id === current.id) candidate.error = current.error;
      }, false, "workbench");
      if (admission.started) return;
    }
    const pending = this.native.cancelQueued(route.sessionId, dispatch.requestId, isNativeMainline(run, route));
    if (await (reportUnconfirmed ? pending : pending.catch(() => false))) {
      await this.setDispatchPhase(run.id, route.id, dispatch.id, "cancelled", void 0, false, "workbench");
    } else if (reportUnconfirmed) {
      await this.setDispatchPhase(
        run.id,
        route.id,
        dispatch.id,
        dispatch.phase,
        "\u6B64\u6D88\u606F\u5DF2\u6267\u884C\u6216\u961F\u5217\u72B6\u6001\u672A\u786E\u8BA4\uFF0C\u8BF7\u6838\u5BF9 \u5BBF\u4E3B \u539F\u751F\u4F1A\u8BDD\u3002",
        false,
        "workbench"
      );
    }
  }
  finishWorkbenchPreparationCancellation(id) {
    return this.mutate(id, (run) => {
      if (!run.preparationCancelRequested) return;
      delete run.preparationCancelRequested;
      delete run.gitSetupRequired;
      delete run.waitingLayout;
      delete run.pendingLayout;
      delete run.waitReason;
      delete run.error;
      if (run.trigger === "tool" && run.question && !run.routes.some((route) => route.additionRequestId)) {
        run.initialToolBroadcastCancelled = true;
      }
      for (const route of run.routes) {
        if (!route.cwd && ["pending", "preparing"].includes(route.phase)) route.phase = "cancelled";
      }
      const hasCandidate = run.routes.some((route) => route.cwd && !route.cleanedAt && !route.detachedAt && !isNativeMainline(run, route));
      if (!hasWorkbenchConversation(run) && (hasCandidate || run.routes.some((route) => route.allocatedWorktree))) {
        run.keepClosedDraft = true;
      }
      const active = run.routes.some((route) => unfinishedComparisonPhases.has(route.phase)) || run.mainline?.phase === "running" || run.mainline?.phase === "queued";
      run.phase = hasCandidate ? active ? "running" : "ready" : "cancelled";
    });
  }
  async cancel(id, routeId, dispatchId, preparationOnly = false) {
    if (!routeId) {
      const preparing = (run) => run.nativeWorkbench && !run.archivedAt && !run.workbenchArchiveRollback && !run.dismissedAt && (run.phase === "preparing" || run.phase === "waiting_source");
      const current = await this.read(id);
      if (preparing(current)) {
        const pending = await this.mutate(id, (run) => {
          if (preparing(run)) {
            run.preparationCancelRequested = true;
            delete run.gitSetupRequired;
          }
        });
        if (pending.preparationCancelRequested) {
          if (this.workbenchPreparationCancellations.has(id)) return pending;
          const preparingInBackground = this.locks.has(id);
          this.workbenchPreparationCancellations.add(id);
          const finished = this.locked(id, () => this.finishWorkbenchPreparationCancellation(id)).finally(() => {
            this.workbenchPreparationCancellations.delete(id);
          });
          if (!preparingInBackground) return finished;
          void finished.catch(() => void 0);
        }
        return pending;
      }
      if (preparationOnly) return current;
    }
    return this.locked(id, async () => {
      const run = await this.read(id);
      if (run.sourceAtSeq === void 0 && !routeId) return this.mutate(id, (r) => {
        r.phase = "cancelled";
        delete r.waitingLayout;
        delete r.pendingLayout;
      });
      if (routeId) {
        const route = run.routes.find((c) => c.id === routeId);
        if (!route) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u7A97\u53E3\u3002");
        if (!dispatchId && ["pending", "needs-attachments"].includes(route.phase)) {
          await this.mutate(id, (r) => {
            r.routes.find((c) => c.id === routeId).phase = "cancelled";
          });
        } else {
          const dispatch = dispatchId ? route.dispatches.find((candidate) => candidate.id === dispatchId) : route.dispatches.at(-1);
          if (!dispatch || dispatch.origin === "native" || dispatch.result || !["not-sent", "queued", "sent", "steered", "uncertain"].includes(dispatch.phase)) {
            throw new ComparisonError("bad-state", "\u6B64\u5E7F\u64AD\u6D88\u606F\u5DF2\u5B8C\u6210\uFF0C\u6216\u8BF7\u5728 \u5BBF\u4E3B \u539F\u751F\u961F\u5217\u4E2D\u5904\u7406\u3002");
          }
          await this.cancelDispatch(run, route, dispatch, true);
        }
        await this.refresh(id);
      } else await this.cancelOthers(id);
      return this.read(id);
    });
  }
  requireActiveRun(run) {
    if (run.dismissedAt) throw new ComparisonError("bad-state", "\u672C\u6B21\u5BF9\u6BD4\u5DF2\u7ED3\u675F\uFF0C\u8BF7\u65B0\u5EFA\u5DE5\u4F5C\u53F0\u3002");
    if ((this.host.directWorktreeCleanupOnly || this.native.setWorkbenchMemberArchived) && (run.archivedAt || run.workbenchArchiveRollback)) {
      throw new ComparisonError("bad-state", "\u7EC4\u5408\u5DF2\u5F52\u6863\uFF0C\u8BF7\u6062\u590D\u540E\u518D\u7EE7\u7EED\u64CD\u4F5C\u3002");
    }
  }
  /** The toolbar is the only caller that requests disposal of an unused workbench. */
  async closeBlankWorkbench(id, expected, keep = false) {
    const load = async () => {
      const db = await this.store.readMetadata();
      return { db, run: db.runs.find((value) => value.id === id) };
    };
    const initial = (await this.store.readMetadata()).runs.find((run) => run.id === id);
    if (!initial) return { status: "removed" };
    if (initial.nativeWorkbench && (keep || initial.phase === "preparing" || this.workbenchPreparations.has(id))) {
      return this.store.update((state) => {
        const run = state.runs.find((value) => value.id === id);
        if (!run) return { status: "removed" };
        if (!hasWorkbenchConversation(run) && !run.workbenchDeletion && !run.archivedAt) {
          run.keepClosedDraft = true;
          run.updatedAt = now();
        }
        return { status: "retained" };
      }, false, false);
    }
    return this.locked("session:removal", async () => {
      const ids = initial.routes.map((route) => route.sessionId).sort();
      const sources = [...new Set(ids)];
      const lockSources = (index, close) => index < sources.length ? this.locked(`source:${sources[index]}`, () => lockSources(index + 1, close)) : close();
      return lockSources(0, () => this.locked(id, () => this.locked("worktree:allocation", async () => {
        const { db, run } = await load();
        if (!run) return { status: "removed" };
        if (hasWorkbenchConversation(run) || run.workbenchDeletion || run.archivedAt) return { status: "retained" };
        const retain = async () => {
          await this.mutate(id, (saved) => {
            saved.keepClosedDraft = true;
          }, false, "workbench");
          return { status: "retained" };
        };
        if (keep || ids.length !== sources.length || !Array.isArray(expected) || expected.some((value) => typeof value !== "string") || !isDeepStrictEqual([...expected].sort(), ids) || !isDeepStrictEqual(run.routes.map((route) => route.sessionId).sort(), ids) || !run.nativeWorkbench || run.phase !== "ready" || run.trigger !== "manual" || run.workbenchName || run.question || run.attachments.length || run.broadcasts?.length || run.restoration || run.workbenchArchiveRollback?.length || run.taskAdoption || run.integrations?.length || run.merges?.length || forgetRunBlocker(run, db) || hasRetainedWorktrees(run) || !this.native.previewAdoptionSessions || !this.native.removeAdoptionSession) return retain();
        const candidates = run.routes.filter((route) => !isNativeMainline(run, route));
        let plans;
        try {
          const mainline = run.routes.find((route) => isNativeMainline(run, route));
          if (mainline) {
            const source = await this.native.observe(mainline.sessionId);
            if (sourceBusy(source) || this.broadcastAdmissionPending(mainline.sessionId) || source.events.some((event) => isWorkbenchMessage(run, mainline, event, true))) return retain();
          }
          plans = [];
          for (const route of candidates) plans.push(await this.blankCloseRoute(db, run, route));
        } catch {
          return retain();
        }
        await retain();
        const removed = /* @__PURE__ */ new Set();
        for (const { route, deletion, checkout } of plans) {
          let sessionRemoved = false;
          let treeRemoved = false;
          try {
            await this.native.removeAdoptionSession(deletion);
            sessionRemoved = true;
            removed.add(route.sessionId);
            if (checkout) {
              const { target, branch, tree } = checkout;
              await removeLinkedRoute(target, {
                expectedFingerprint: tree.fingerprint,
                beforeWrite: async () => {
                  if ((await this.native.readSessionReferences(tree.worktreePath)).length || !isDeepStrictEqual(await inspectLinkedBranch(target.allocation, tree.worktreePath, run.mergeTarget?.branch), branch)) {
                    throw new ComparisonError("stale", "\u5DE5\u4F5C\u6811\u7684\u5206\u652F\u6216\u4F1A\u8BDD\u5F15\u7528\u5DF2\u53D8\u5316\u3002");
                  }
                  await this.assertDetachedBranchUnused(route);
                }
              });
              treeRemoved = true;
              await this.assertDetachedBranchUnused(route);
              await deleteMergedWorktreeBranch(target.allocation.linked.repoRoot, branch);
            }
            await this.mutate(id, (saved) => {
              saved.routes = saved.routes.filter((value) => value.id !== route.id);
            }, true, "workbench");
          } catch {
            if (sessionRemoved) {
              await this.mutate(id, (saved) => {
                const current = saved.routes.find((value) => value.id === route.id);
                if (!treeRemoved) {
                  this.keepPreviousManagedWorktree(saved, current, "");
                } else if (checkout) {
                  this.keepPreviousManagedWorktree(saved, current, "");
                  const record = saved.retainedWorktrees?.find((value) => value.routeId === route.id && value.path === checkout.target.allocation.path);
                  if (record) {
                    record.purgedAt = now();
                    record.purgedBranchCommit = checkout.branch.commit;
                  }
                }
                saved.routes = saved.routes.filter((value) => value.id !== route.id);
              }, true, "workbench");
            }
            return { status: "retained" };
          }
        }
        await this.store.update((state) => removeWorkbenchConversation(state, id, removed), this.host.enableSnapshotCleanup, false);
        this.legacyConversationChecks.delete(id);
        return { status: "removed" };
      })));
    });
  }
  async blankCloseRoute(db, run, route) {
    if (!route.cwd || route.sessionId === run.sourceSessionId || !isWorkbenchRouteSession(route, route.sessionId) || route.phase !== "idle" || route.dispatches.length || route.priorAttempts?.length || route.implementationPreparationHistory?.length || route.cleanedAt || route.purgedAt || route.cleanupArchivedSessionIds?.length || route.observedWorkspace || this.archivedWorkbenchSessions().has(route.sessionId) || this.broadcastAdmissionPending(route.sessionId) || db.runs.some((other) => other.id !== run.id && runReferencesSession(other, route.sessionId)) || Object.values(db.continuations).some((value) => value.sessionId === route.sessionId) || (await panesSessionRemovalImpact(route.sessionId)).workbenchCount) {
      throw new ComparisonError("in-use", "\u7A97\u53E3\u5DF2\u4F7F\u7528\u6216\u5F52\u5C5E\u5C1A\u5F85\u6838\u5BF9\u3002");
    }
    const deletions = await this.native.previewAdoptionSessions({ sessionId: route.sessionId, cwd: route.cwd, runId: run.id });
    const [deletion] = deletions;
    const source = await this.native.observe(route.sessionId);
    if (deletions.length !== 1 || deletion?.sessionId !== route.sessionId || source.cwd !== route.cwd || sourceBusy(source) || source.childrenKnown !== true || source.children?.length || (await this.native.readOwnEvents(route.sessionId)).some((event) => /^(?:user|assistant|turn|tool)\//.test(event.type) || event.type === ADOPTION_CONTEXT_RECORD || event.type === "agent/inbox/spliced" && Boolean(event.data.inserted?.length))) {
      throw new ComparisonError("in-use", "\u7A97\u53E3\u5DF2\u6709\u4F1A\u8BDD\u5185\u5BB9\u6216\u6D3B\u52A8\u3002");
    }
    const allocation = route.allocatedWorktree;
    if (!allocation) {
      if (!this.overlapsRunDirectory(run, route.repoRoot ?? route.cwd) && route.workspace?.mode !== "existing") {
        throw new ComparisonError("in-use", "\u7A97\u53E3\u7684\u5DE5\u4F5C\u76EE\u5F55\u9700\u8981\u4FDD\u7559\u6838\u5BF9\u3002");
      }
      return { route, deletion, checkout: void 0 };
    }
    if (!allocation.linked?.ready || allocation.path !== route.repoRoot || route.workspace || this.overlapsRunDirectory(run, allocation.path)) {
      throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u9700\u4FDD\u7559\u6838\u5BF9\u3002");
    }
    const cleanup = this.selectionCleanupTarget(run, route);
    const target = {
      allocation: cleanup.allocation,
      cwd: cleanup.cwd,
      snapshotId: cleanup.snapshotId,
      routeKey: cleanup.routeKey,
      protectSavedChanges: true
    };
    const tree = await inspectLinkedRoute(target);
    const branch = await inspectLinkedBranch(allocation, tree.worktreePath, run.mergeTarget?.branch);
    if (tree.dirty || tree.purgeBlockedReason || branch.commit !== allocation.linked.commit || !branch.retainedRef || (await this.native.readSessionReferences(tree.worktreePath)).some((ref) => ref.sessionId !== route.sessionId)) {
      throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u8FD8\u6709\u6539\u52A8\u3001\u63D0\u4EA4\u6216\u5176\u4ED6\u4F1A\u8BDD\u5F15\u7528\u3002");
    }
    await this.assertDetachedBranchUnused(route);
    return { route, deletion, checkout: { target, branch, tree } };
  }
  async forgetRun(id) {
    await this.locked(id, async () => {
      const db = await this.store.readMetadata();
      const run = db.runs.find((item) => item.id === id);
      if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u6B21\u65B9\u6848\u5BF9\u6BD4\u3002", 404);
      const reason = forgetRunBlocker(run, db);
      if (reason) throw new ComparisonError("bad-state", reason);
      await this.assertWorkbenchConversationsSettled(run);
      const paths = /* @__PURE__ */ new Set();
      for (const old of run.retainedWorktrees ?? []) if (!old.purgedAt) paths.add(old.path);
      for (const route of run.routes) {
        if (isNativeMainline(run, route)) continue;
        for (const path of route.previousManagedWorktrees ?? []) paths.add(path);
        if (!route.purgedAt) {
          if (route.quarantinePath) paths.add(route.quarantinePath);
          const directory2 = route.allocatedWorktree?.path ?? (!route.workspace ? route.repoRoot ?? route.cwd : void 0);
          if (directory2 && directory2 !== run.sourceCwd) paths.add(directory2);
        }
        for (const attempt of route.priorAttempts ?? []) {
          if (attempt.cwd && attempt.cwd !== run.sourceCwd && !attempt.workspace && !attempt.purgedAt && !run.retainedWorktrees?.some((old) => old.purgedAt && old.routeId === route.id && old.cwd === attempt.cwd)) paths.add(attempt.cwd);
        }
        for (const preparation of route.implementationPreparationHistory ?? []) {
          if (preparation.allocated?.path && !(route.purgedAt && preparation.allocated.path === route.repoRoot)) {
            paths.add(preparation.allocated.path);
          }
        }
      }
      for (const path of paths) if (await pathExists(path)) {
        throw new ComparisonError("bad-state", `\u8FD8\u6709\u5DE5\u4F5C\u53F0\u7BA1\u7406\u7684\u76EE\u5F55\uFF1A${path}\u3002\u8BF7\u6253\u5F00\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6838\u5BF9\u3002`);
      }
      await this.store.update((state) => {
        const latest = state.runs.find((item) => item.id === id);
        if (!latest) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u6B21\u65B9\u6848\u5BF9\u6BD4\u3002", 404);
        const blocked = forgetRunBlocker(latest, state);
        if (blocked) throw new ComparisonError("bad-state", blocked);
        state.runs = state.runs.filter((item) => item.id !== id);
      }, this.host.enableSnapshotCleanup, false);
      this.legacyConversationChecks.delete(id);
    });
  }
  async assertWorkbenchConversationsSettled(run) {
    const attempts = run.routes.flatMap((route) => [route, ...route.priorAttempts ?? []]);
    const sessions = new Set(attempts.filter((attempt) => attempt.cwd && !attempt.cleanedAt && !attempt.purgedAt && (attempt.sessionId !== run.sourceSessionId || run.sourceAtSeq !== void 0)).map((attempt) => attempt.sessionId));
    for (const sessionId of sessions) {
      const observation = await this.native.observe(sessionId).catch(() => void 0);
      if (!observation || sourceBusy(observation) || observation.childrenKnown !== true) {
        throw new ComparisonError("bad-state", "\u8FD8\u6709\u4F1A\u8BDD\u6216\u5B50\u4EFB\u52A1\u6B63\u5728\u8FD0\u884C\u3001\u6392\u961F\u6216\u72B6\u6001\u5F85\u786E\u8BA4\u3002\u8BF7\u5148\u5728\u4F1A\u8BDD\u4E2D\u6838\u5BF9\u3002");
      }
    }
  }
  async existingManagedWorkbenchPaths(run) {
    const paths = /* @__PURE__ */ new Set();
    for (const route of run.routes) {
      if (isNativeMainline(run, route)) continue;
      if (!route.purgedAt && !route.quarantinePath && (!route.workspace || route.workspace.mode === "create")) {
        const path = route.allocatedWorktree?.path ?? route.repoRoot ?? route.cwd;
        if (path) paths.add(path);
      }
      for (const path of route.previousManagedWorktrees ?? []) paths.add(path);
      for (const attempt of route.priorAttempts ?? []) {
        if (attempt.cwd && !attempt.purgedAt && (!attempt.workspace || attempt.workspace.mode === "create") && !run.retainedWorktrees?.some((old) => old.purgedAt && old.routeId === route.id && old.cwd === attempt.cwd)) {
          paths.add(attempt.cwd);
        }
      }
      for (const preparation of route.implementationPreparationHistory ?? []) {
        const path = preparation.allocated?.path;
        if (path && !(route.purgedAt && route.repoRoot === path) && !run.retainedWorktrees?.some((old) => old.purgedAt && old.routeId === route.id && old.path === path)) paths.add(path);
      }
    }
    const existing = [];
    for (const path of paths) {
      if (!this.overlapsRunDirectory(run, path) && await pathExists(path)) existing.push(path);
    }
    return existing;
  }
  async dissolveWorkbench(id) {
    const requireDissolvable = (state) => {
      const run = state.runs.find((item) => item.id === id);
      if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u4E2A\u7EC4\u5408\u4F1A\u8BDD\u3002", 404);
      const reason = forgetRunBlocker(run, state, true);
      if (reason) throw new ComparisonError("bad-state", reason);
      if (run.routes.some((route) => route.dispatches.some((dispatch) => this.broadcastAdmissions.has(dispatch.id)))) {
        throw new ComparisonError("busy", "\u7EC4\u5408\u6B63\u5728\u53D1\u9001\u5E7F\u64AD\uFF0C\u8BF7\u7A0D\u540E\u518D\u89E3\u6563\u3002", 409);
      }
      return run;
    };
    return this.locked("session:removal", () => this.locked(id, () => this.locked("worktree:allocation", async () => {
      const run = requireDissolvable(await this.store.readMetadata());
      await this.assertWorkbenchConversationsSettled(run);
      const upgraded = await this.upgradePreviousWorktrees(run);
      const paths = await this.existingManagedWorkbenchPaths(upgraded);
      await this.store.update((state) => {
        const latest = requireDissolvable(state);
        this.preserveDeletedWorkbenchResources(state, latest, /* @__PURE__ */ new Set());
        const unregistered = paths.filter((path) => !state.projectWorktrees?.some((item) => item.runId === id && !item.purgedAt && within2(item.path, path)));
        if (unregistered.length) {
          throw new ComparisonError("bad-state", `\u6709\u5DE5\u4F5C\u6811\u65E0\u6CD5\u8F6C\u5230\u9879\u76EE\u3002\u8BF7\u5148\u4ECE\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6838\u5BF9\u8FD9\u4E9B\u76EE\u5F55\u3002
${unregistered.join("\n")}`);
        }
        const recoveryIsSaved = (record) => record.purgedAt || !record.quarantinePath || state.projectWorktrees?.some((item) => item.runId === id && item.projectCwd === latest.sourceCwd && item.quarantinePath === record.quarantinePath && item.sessionId === record.sessionId && isDeepStrictEqual(item.cleanupArchivedSessionIds, record.cleanupArchivedSessionIds));
        if (!latest.routes.every(recoveryIsSaved) || !(latest.retainedWorktrees ?? []).every(recoveryIsSaved)) {
          throw new ComparisonError("bad-state", "\u65E7\u5DE5\u4F5C\u6811\u7684\u6062\u590D\u8BB0\u5F55\u65E0\u6CD5\u8F6C\u5230\u9879\u76EE\u3002\u8BF7\u5148\u6253\u5F00\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u6838\u5BF9\u3002");
        }
        state.runs = state.runs.filter((item) => item.id !== id);
      }, this.host.enableSnapshotCleanup, false);
      this.legacyConversationChecks.delete(id);
      return { dissolved: true };
    })));
  }
  async dismiss(id) {
    return this.locked(id, async () => {
      const run = await this.readRunMetadata(id);
      if (run.selection) throw new ComparisonError("bad-state", "\u8BF7\u5148\u64A4\u9500\u5DF2\u91C7\u7EB3\u7684\u7ED3\u679C\uFF0C\u518D\u7ED3\u675F\u672C\u6B21\u5BF9\u6BD4\u3002");
      if (run.sourceAtSeq !== void 0) await this.cancelOthers(id, void 0, false);
      await this.mutate(id, (saved) => {
        saved.dismissedAt = now();
        if (saved.sourceAtSeq === void 0) {
          saved.phase = "cancelled";
          for (const route of saved.routes) if (route.phase === "pending") route.phase = "cancelled";
        }
      }, false, "workbench");
      return this.read(id, void 0, false);
    });
  }
  dismissCleanupAllocation(run, route) {
    const allocation = route.allocatedWorktree;
    if (!run.nativeWorkbench || !allocation?.linked?.ready || !allocation.linked.directoryIdentity || !route.cwd || allocation.path !== route.repoRoot || !within2(allocation.path, route.cwd) || isNativeMainline(run, route) || route.workspace && route.workspace.mode !== "create" || this.overlapsRunDirectory(run, allocation.path)) return;
    return allocation;
  }
  async assertDismissCheckoutUnused(run, route, alternative) {
    if ((alternative ? route.id === alternative.routeId : Boolean(run.selection)) || alternative && !("sourceSessionId" in alternative) && run.selection?.routeId !== alternative.routeId || run.taskAdoption && !run.taskAdoption.confirmedAt || route.cleanedAt || route.purgedAt || route.observedWorkspace) {
      throw new ComparisonError("in-use", "\u7A97\u53E3\u6B63\u5728\u91C7\u7EB3\u3001\u4EA4\u63A5\u6216\u5DF2\u5207\u6362\u76EE\u5F55\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
    }
    await this.assertDirectRouteUnused(run.id, route, false, void 0, true);
    await this.assertGitCheckoutIdle(route.repoRoot);
  }
  async dismissBranchProof(run, route, release, removed = false, alternative) {
    const allocation = this.dismissCleanupAllocation(run, route);
    const branch = release.branch;
    const repo = release.repository;
    if (!allocation?.linked || !branch || branch !== allocation.createdBranch || branch !== allocation.branch) {
      throw new ComparisonError("bad-state", "\u6B64\u5206\u652F\u6CA1\u6709\u672C\u5DE5\u4F5C\u53F0\u7684\u521B\u5EFA\u8BB0\u5F55\uFF0C\u4F1A\u4FDD\u7559\u3002");
    }
    const [db, repository, refs] = await Promise.all([
      this.store.read(),
      readWorktreeRepositoryEvidence(repo),
      this.native.readSessionReferences(release.path)
    ]);
    if (!matchesReleasedWorktreeRepository(repository, release) || this.hasCheckoutBranchReferences(db, repository, release, removed, { runId: run.id, routeId: route.id }) || db.runs.some((other) => other.mergeTarget?.repositoryIdentity === repository.identity && [...other.merges ?? [], ...other.integrations ?? []].some((receipt) => receipt.target.branch === branch)) || refs.some((ref) => ref.sessionId !== route.sessionId)) {
      throw new ComparisonError("in-use", "\u5176\u4ED6\u5DE5\u4F5C\u6811\u3001\u5408\u5165\u8BB0\u5F55\u6216\u4F1A\u8BDD\u4ECD\u5F15\u7528\u6B64\u5206\u652F\uFF0C\u4F1A\u4FDD\u7559\u3002");
    }
    const proof = await inspectDismissBranch(
      repo,
      branch,
      allocation.linked.commit,
      run.mergeTarget?.branch,
      removed ? void 0 : release.path
    );
    if (proof.commit !== release.commit) throw new ComparisonError("stale-preview", "\u5206\u652F\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u3002");
    const adoption = alternative && "sourceSessionId" in alternative ? alternative : void 0;
    const integration = alternative && "before" in alternative ? alternative : adoption?.integration;
    if (integration && proof.retainedCommit !== (integration.after ?? integration.before)) {
      throw new ComparisonError("stale-preview", "\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u5206\u652F\u3002");
    }
    const branchProof = { ...proof, retainedCommit: integration?.before ?? proof.retainedCommit, unmergedCommits: void 0 };
    const evidence = adoption?.recheck ? [
      "adoption-rechecked-branch",
      run.id,
      route.id,
      release.fingerprint,
      adoption.routeId,
      adoption.sourceSessionId,
      adoption.decisionId,
      proof
    ] : adoption ? [
      "adoption-alternative-branch",
      run.id,
      route.id,
      release.fingerprint,
      adoption.routeId,
      adoption.sourceSessionId,
      branchProof
    ] : alternative ? ["integration-alternative-branch", run.id, route.id, release.fingerprint, alternative.routeId, branchProof] : ["dismiss-branch", run.id, route.id, release.fingerprint, proof];
    const fingerprint = createHash5("sha256").update(JSON.stringify(evidence)).digest("hex");
    return { proof, fingerprint };
  }
  async previewIntegrationAlternatives(id, routeId, targetHead) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(targetHead)) {
      throw new ComparisonError("bad-request", "\u7F3A\u5C11\u672C\u6B21\u5408\u5165\u9884\u89C8\u7684\u76EE\u6807\u63D0\u4EA4\u3002");
    }
    return this.previewDismissCleanup(id, { routeId, before: targetHead });
  }
  async previewAdoptionCleanup(id, routeId, decisionId, integrationId, requestedRouteIds) {
    if (decisionId) {
      if (requestedRouteIds !== void 0 && (!Array.isArray(requestedRouteIds) || requestedRouteIds.some((value) => typeof value !== "string" || !value || value === routeId) || new Set(requestedRouteIds).size !== requestedRouteIds.length)) {
        throw new ComparisonError("bad-request", "\u8BF7\u6838\u5BF9\u8981\u91CD\u65B0\u68C0\u67E5\u7684\u5176\u4ED6\u7A97\u53E3\u3002");
      }
      return this.locked(id, () => this.locked("worktree:allocation", async () => {
        let run = await this.read(id);
        const scope = await this.completedAdoptionCleanupScope(run, routeId, decisionId, integrationId, true);
        if (run.routes.some((route2) => route2.releasedWorktree)) {
          await this.reconcileDismissCleanup(run);
          run = await this.read(id);
        }
        const ids = requestedRouteIds;
        return this.previewDismissCleanupItems(run, scope, ids);
      }));
    }
    if (integrationId || requestedRouteIds !== void 0) {
      throw new ComparisonError("bad-request", "\u8BF7\u63D0\u4F9B\u672C\u6B21\u91C7\u7EB3\u8BB0\u5F55\u4EE5\u91CD\u65B0\u68C0\u67E5\u3002");
    }
    const route = this.adoptionCleanupRoute(await this.read(id), routeId);
    return this.previewDismissCleanup(id, { routeId, sourceSessionId: route.sessionId });
  }
  async previewDismissCleanup(id, alternative) {
    if (!this.supportsWorkbenchCleanup) return { items: [] };
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      let run = await this.readRunMetadata(id);
      if (run.dismissedAt && run.routes.some((route) => route.releasedWorktree)) {
        await this.reconcileDismissCleanup(run);
        run = await this.readRunMetadata(id);
      }
      if (!run.nativeWorkbench) return { items: [] };
      if (alternative) await this.assertCleanupAlternativeTarget(run, alternative);
      return this.previewDismissCleanupItems(run, alternative);
    }));
  }
  async recheckedReleasedCheckout(run, route) {
    const path = route.releasedWorktree?.path ?? route.allocatedWorktree?.path;
    const release = path && (await this.store.read()).releasedGitCheckouts?.[gitCleanupId(path)];
    if (!release || release.pending || release.dismissal?.runId !== run.id || release.dismissal.routeId !== route.id || route.releasedWorktree?.fingerprint !== release.fingerprint && !route.purgedBranchRemoved) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u5220\u9664\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9 Git \u72B6\u6001\u3002");
    }
    const repository = await readWorktreeRepositoryEvidence(run.sourceCwd);
    const registrations = await gitLine(release.repository, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true });
    if (!matchesReleasedWorktreeRepository(repository, release) || await pathExists(release.path) || registrations.split("\0").includes("worktree " + release.path)) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u76EE\u5F55\u6216 Git \u767B\u8BB0\u5DF2\u53D8\u5316\uFF0C\u6B64\u6B21\u4FDD\u7559\u5206\u652F\u3002");
    }
    return release;
  }
  async previewReleasedAdoptionCleanup(run, route, scope, item) {
    const release = await this.recheckedReleasedCheckout(run, route);
    const removed = { ...item, branch: release.branch, directoryRemoved: true };
    if (route.purgedBranchRemoved || release.branchDeletion?.status === "deleted") {
      return { ...removed, branchDeleted: true, reason: "\u5DE5\u4F5C\u6811\u76EE\u5F55\u548C\u539F\u672C\u5730\u5206\u652F\u5DF2\u5220\u9664\u3002" };
    }
    if (release.branch && await this.dismissedBranchAbsent(release)) {
      return { ...removed, branchDeleted: true, reason: "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\uFF0C\u6B64\u672C\u5730\u5206\u652F\u5DF2\u4E0D\u5B58\u5728\u3002" };
    }
    const retained = {
      ...removed,
      branchDeleted: release.branch ? false : void 0,
      reason: release.branch ? "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\uFF0C\u672C\u5730\u5206\u652F\u4ECD\u4FDD\u7559\u3002" : "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\u3002"
    };
    if (!release.branch) return retained;
    try {
      await this.assertGitCheckoutIdle(release.path);
      const branch = await this.dismissBranchProof(run, route, release, true, scope);
      return {
        ...retained,
        canDeleteBranch: true,
        branchFingerprint: branch.fingerprint,
        fingerprint: recheckedBranchOnlyFingerprint(run.id, route.id, release.fingerprint, scope),
        unmergedCommits: branch.proof.unmergedCommits
      };
    } catch (error) {
      return { ...retained, branchReason: message(error) };
    }
  }
  async previewDismissCleanupItems(run, alternative, requestedRouteIds) {
    const recheck = alternative && "sourceSessionId" in alternative && alternative.recheck ? alternative : void 0;
    const routes = run.routes.filter((route) => route.id !== alternative?.routeId && (!requestedRouteIds || requestedRouteIds.includes(route.id)));
    const items = await Promise.all(routes.map(async (route) => {
      const allocation = this.dismissCleanupAllocation(run, route);
      const path = route.repoRoot ?? route.cwd ?? "";
      const item = {
        routeId: route.id,
        title: route.title,
        generatedTitle: route.generatedTitle,
        path,
        branch: route.branch ?? allocation?.branch
      };
      try {
        if (recheck && (route.releasedWorktree || route.purgedBranchRemoved)) {
          return await this.previewReleasedAdoptionCleanup(run, route, recheck, { ...item, canRemove: false });
        }
        if (route.purgedBranchRemoved) throw new Error("\u5DE5\u4F5C\u6811\u76EE\u5F55\u548C\u539F\u672C\u5730\u5206\u652F\u5DF2\u5220\u9664\u3002");
        if (route.releasedWorktree?.pending) throw new Error("\u4E0A\u6B21\u5220\u9664\u7684\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
        if (route.releasedWorktree) throw new Error(route.releasedWorktree.branch ? "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\uFF0C\u539F\u672C\u5730\u5206\u652F\u5DF2\u4FDD\u7559\u3002" : "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\u3002");
        if (!allocation) {
          if (isNativeMainline(run, route) || path && this.overlapsRunDirectory(run, path)) {
            throw new Error("\u9879\u76EE\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
          }
          if (route.workspace?.mode === "existing") {
            throw new Error("\u6B64\u5DE5\u4F5C\u6811\u7531\u5176\u4ED6\u5DE5\u4F5C\u53F0\u6216\u9879\u76EE\u7BA1\u7406\uFF0C\u4F1A\u4FDD\u7559\u3002");
          }
          throw new Error(path ? "\u65E0\u6CD5\u6838\u5BF9\u6B64\u5DE5\u4F5C\u6811\u7684\u5F52\u5C5E\uFF0C\u4F1A\u4FDD\u7559\u3002" : "\u6B64\u7A97\u53E3\u6CA1\u6709\u72EC\u7ACB\u5DE5\u4F5C\u6811\u3002");
        }
        await this.assertDismissCheckoutUnused(run, route, alternative);
        const proof = await inspectGitWorktreeRemoval(run.sourceCwd, allocation.path);
        const release = await this.checkoutRelease(proof, [{ run, route }]);
        const allowed = {
          ...item,
          branch: release.branch,
          canRemove: true,
          fingerprint: scopedCheckoutFingerprint(run.id, route.id, release.fingerprint, alternative)
        };
        try {
          const branch = await this.dismissBranchProof(run, route, release, false, alternative);
          return { ...allowed, canDeleteBranch: true, branchFingerprint: branch.fingerprint, unmergedCommits: branch.proof.unmergedCommits };
        } catch (error) {
          return { ...allowed, branchReason: message(error) };
        }
      } catch (error) {
        return { ...item, canRemove: false, reason: message(error) };
      }
    }));
    if (recheck) {
      for (const routeId of requestedRouteIds ?? []) {
        if (!items.some((item) => item.routeId === routeId)) items.push({
          routeId,
          title: "\u5176\u4ED6\u7A97\u53E3",
          generatedTitle: true,
          path: "",
          canRemove: false,
          reason: "\u6B64\u7A97\u53E3\u5DF2\u79FB\u51FA\u5DE5\u4F5C\u53F0\uFF0C\u8BF7\u5728\u9879\u76EE\u5DE5\u4F5C\u6811\u5217\u8868\u6838\u5BF9\u3002"
        });
      }
      return { items };
    }
    const listedPaths = new Set(items.map((item) => item.path));
    for (const tree of run.retainedWorktrees ?? []) {
      if (tree.routeId === alternative?.routeId || tree.purgedAt || listedPaths.has(tree.path)) continue;
      listedPaths.add(tree.path);
      items.push({
        routeId: tree.routeId,
        worktreeId: tree.id,
        title: tree.title + "\uFF08\u65E7\u76EE\u5F55\uFF09",
        path: tree.path,
        branch: tree.allocation?.branch,
        canRemove: false,
        reason: "\u5207\u6362\u524D\u7684\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\uFF0C\u53EF\u5728\u9879\u76EE\u83DC\u5355\u4E2D\u6E05\u7406\u3002"
      });
    }
    return { items };
  }
  async reconcileDismissCleanup(run) {
    const records2 = (await this.store.read()).releasedGitCheckouts;
    for (const route of run.routes) {
      if (!route.releasedWorktree) continue;
      const id = gitCleanupId(route.releasedWorktree.path);
      const release = records2?.[id];
      if (!release || release.dismissal?.runId !== run.id || release.dismissal.routeId !== route.id) continue;
      if (!release.pending && release.branchDeletion?.status !== "pending") continue;
      await (async () => {
        if (!await this.reconcileGitCheckoutRelease(id, release)) return;
        if (release.branchDeletion?.status === "pending" && await this.dismissedBranchAbsent(release)) {
          await this.finishDismissedBranch(release, true);
        }
      })().catch(() => void 0);
    }
  }
  async dismissedBranchAbsent(release) {
    if (!release.branch) return false;
    const repository = await readWorktreeRepositoryEvidence(release.repository);
    const ref = "refs/heads/" + release.branch;
    return matchesReleasedWorktreeRepository(repository, release) && !(await gitLine(
      release.repository,
      ["for-each-ref", "--format=%(refname)", "--", ref]
    )).split("\n").includes(ref);
  }
  async finishDismissedBranch(release, deleted) {
    const { dismissal, fingerprint } = release;
    if (!dismissal || release.branchDeletion?.status !== "pending") return;
    await this.store.update((db) => {
      const saved = db.releasedGitCheckouts?.[gitCleanupId(release.path)];
      const owner = db.runs.find((record) => record.id === dismissal.runId)?.routes.find((item) => item.id === dismissal.routeId);
      if (!saved || saved.pending || saved.fingerprint !== fingerprint || saved.branchDeletion?.status !== "pending" || saved.branchDeletion.fingerprint !== release.branchDeletion.fingerprint || !isDeepStrictEqual(saved.dismissal, dismissal) || owner && owner.releasedWorktree?.fingerprint !== fingerprint) {
        throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u5220\u9664\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9 Git \u72B6\u6001\u3002");
      }
      saved.branchDeletion.status = deleted ? "deleted" : "retained";
      if (deleted && owner) {
        owner.cleanedAt = owner.purgedAt = now();
        owner.purgedBranchRemoved = true;
        owner.purgedBranchCommit = saved.commit;
        delete owner.releasedWorktree;
      }
    });
  }
  assertIntegrationAlternativeSource(run, routeId) {
    this.requireActiveRun(run);
    if (!run.nativeWorkbench || run.selection?.routeId !== routeId || !run.mergeTarget?.branch) {
      throw new ComparisonError("bad-state", "\u5F53\u524D\u91C7\u7EB3\u7684\u7A97\u53E3\u6216\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
    return run.mergeTarget;
  }
  async assertIntegrationAlternativeTarget(run, alternative) {
    const target = this.assertIntegrationAlternativeSource(run, alternative.routeId);
    const head = await gitLine(target.cwd, ["rev-parse", "--verify", "refs/heads/" + target.branch]);
    if (head !== (alternative.after ?? alternative.before)) {
      throw new ComparisonError("stale-preview", "\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
  }
  adoptionCleanupRoute(run, routeId) {
    this.requireActiveRun(run);
    const route = run.routes.find((item) => item.id === routeId);
    if (!this.host.directWorktreeCleanupOnly || !run.nativeWorkbench || run.workbenchDeletion || !route?.cwd || route.detachedAt || route.cleanedAt || route.purgedAt || route.releasedWorktree || route.pendingWorkspace || route.implementationPreparation) {
      throw new ComparisonError("bad-state", "\u8981\u91C7\u7EB3\u7684\u7A97\u53E3\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
    return route;
  }
  async taskAdoptionCleanupIntegration(run, route, integrationId, recheck) {
    const receipt = run.integrations?.find((item) => item.id === integrationId);
    const recorded = receipt?.sources[0];
    const target = run.mergeTarget;
    const checkout = recorded?.worktree;
    if (!target?.branch || !run.selection || !receipt || receipt.continueInTarget || receipt.continuationSource || receipt.decisionId !== void 0 && receipt.decisionId !== selectionKey(run.selection) || receipt.sources.length !== 1 || recorded?.routeId !== route.id || recorded.included || receipt.target.cwd !== target.cwd || receipt.target.branch !== target.branch || receipt.target.head !== receipt.after || receipt.before === receipt.after || !(Date.parse(receipt.at) >= Date.parse(run.selection.selectedAt)) || checkout && (checkout.sessionId !== route.sessionId || checkout.attempt !== route.attempt || checkout.cwd !== route.cwd || checkout.path !== (route.repoRoot ?? route.cwd) || checkout.branch !== route.branch)) {
      throw new ComparisonError("stale-preview", "\u65E0\u6CD5\u6838\u5BF9\u5F53\u524D\u91C7\u7EB3\u7A97\u53E3\u7684\u5408\u5165\u8BB0\u5F55\u3002");
    }
    const current = await this.integrationTarget(run);
    const { sources: [source] } = await this.integrationSources(run, current.checkout.cwd, [route.id]);
    const targetHead = recheck ? await readMergedCheckoutHead(target.repositoryIdentity, receipt.target) : receipt.after;
    if (!targetHead || current.checkout.head !== targetHead || source.commit !== recorded.commit || !await gitLine(target.cwd, ["merge-base", "--is-ancestor", source.commit, current.checkout.head]).then(() => true, () => false)) {
      throw new ComparisonError("stale-preview", "\u91C7\u7EB3\u7A97\u53E3\u6216\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
    }
    return { before: receipt.before, after: targetHead };
  }
  async completedAdoptionCleanupScope(run, routeId, decisionId, integrationId, recheck = false) {
    const route = this.adoptionCleanupRoute(run, routeId);
    const active = continuationCheckpoint(await this.store.read(), run.taskId);
    const scope = { routeId, sourceSessionId: route.sessionId, decisionId, ...recheck && { recheck: true } };
    if (active?.runId !== run.id || active.routeId !== routeId || active.sessionId !== route.sessionId || active.decisionId !== decisionId) {
      throw new ComparisonError("stale-preview", "\u91C7\u7EB3\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
    if (integrationId && run.entry !== "standalone") {
      scope.integration = await this.taskAdoptionCleanupIntegration(run, route, integrationId, recheck);
      return scope;
    }
    const belongsToDecision = (receipt2) => receipt2.continueInTarget && receipt2.decisionId === decisionId && receipt2.continuationSource?.routeId === routeId;
    if (run.integrationIntents?.some(belongsToDecision)) throw new ComparisonError("busy", "\u8BF7\u5148\u5B8C\u6210\u672C\u6B21\u4E3B\u7EBF\u63A5\u7EED\u3002");
    const receipt = [...run.integrations ?? []].reverse().find(belongsToDecision);
    if (integrationId && receipt?.id !== integrationId) throw new ComparisonError("stale-preview", "\u65E0\u6CD5\u6838\u5BF9\u5F53\u524D\u91C7\u7EB3\u7A97\u53E3\u7684\u5408\u5165\u8BB0\u5F55\u3002");
    if (receipt) {
      const target = run.mergeTarget;
      if (!target || !receipt.continuation?.completedAt || receipt.continuation.sessionId !== route.sessionId || !receipt.continuationSource || receipt.sources.length !== 1 || receipt.sources[0].routeId !== routeId || receipt.target.head !== receipt.after || target.cwd !== route.cwd || target.branch !== route.branch || receipt.target.cwd !== target.cwd || receipt.target.branch !== target.branch) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u5C06\u6240\u91C7\u7EB3\u7684\u5BF9\u8BDD\u63A5\u7EED\u5230\u4E3B\u7EBF\uFF0C\u518D\u6E05\u7406\u5176\u4ED6\u7A97\u53E3\u3002");
      }
      scope.sourceSessionId = receipt.continuationSource.sessionId;
      const head = recheck ? await readMergedCheckoutHead(
        target.repositoryIdentity,
        { ...receipt.target, head: receipt.continuation.targetHead ?? receipt.after }
      ) : receipt.after;
      if (!head) throw new ComparisonError("stale-preview", "\u4E3B\u7EBF\u5DE5\u4F5C\u6811\u5DF2\u53D8\u66F4\uFF0C\u6216\u5DF2\u4E0D\u5305\u542B\u539F\u5408\u5165\u63D0\u4EA4\u3002\u8BF7\u5148\u6838\u5BF9\u4E3B\u7EBF\u3002");
      scope.integration = { continuedSessionId: route.sessionId, before: receipt.before, after: head };
    }
    await this.assertCleanupAlternativeTarget(run, scope);
    return scope;
  }
  async assertCleanupAlternativeTarget(run, alternative) {
    if (!("sourceSessionId" in alternative)) return this.assertIntegrationAlternativeTarget(run, alternative);
    const route = this.adoptionCleanupRoute(run, alternative.routeId);
    if (route.sessionId !== (alternative.integration?.continuedSessionId ?? alternative.sourceSessionId) || alternative.decisionId && (run.selection?.routeId !== route.id || run.selection.sessionId !== route.sessionId || selectionKey(run.selection) !== alternative.decisionId)) {
      throw new ComparisonError("stale-preview", "\u91C7\u7EB3\u7A97\u53E3\u6216\u4F1A\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
    if (alternative.integration) await this.assertIntegrationAlternativeTarget(run, { ...alternative.integration, routeId: route.id });
  }
  async cleanupAdoptionAlternatives(id, routeId, decisionId, value, integrationId, recheck = false) {
    return this.cleanupDismissedWorktrees(id, value, { routeId, decisionId, integrationId, recheck });
  }
  async cleanupIntegrationAlternatives(id, integrationId, value) {
    return this.cleanupDismissedWorktrees(id, value, integrationId);
  }
  async cleanupDismissedWorktrees(id, value, authorization) {
    if (!this.supportsWorkbenchCleanup || !Array.isArray(value) || !value.length || value.some((item) => !item || typeof item.routeId !== "string" || typeof item.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(item.fingerprint) || item.branchOnly !== void 0 && (item.branchOnly !== true || !item.branchFingerprint || typeof authorization !== "object" || !authorization.recheck) || item.branchFingerprint !== void 0 && (typeof item.branchFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(item.branchFingerprint))) || new Set(value.map((item) => item.routeId)).size !== value.length) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u5E76\u6838\u5BF9\u6B64\u6B21\u8981\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u3002");
    }
    const requested = value;
    return this.locked("session:removal", () => this.locked(id, () => this.locked("worktree:allocation", async () => {
      const run = await this.readRunMetadata(id);
      let alternative;
      if (typeof authorization === "object") {
        if (requested.some((item) => item.routeId === authorization.routeId)) {
          throw new ComparisonError("bad-request", "\u91C7\u7EB3\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u548C\u5206\u652F\u4F1A\u4FDD\u7559\u3002");
        }
        alternative = await this.completedAdoptionCleanupScope(
          run,
          authorization.routeId,
          authorization.decisionId,
          authorization.integrationId,
          authorization.recheck
        );
      } else if (authorization) {
        const receipt = run.integrations?.find((record) => record.id === authorization);
        if (!receipt || receipt.sources.length !== 1 || receipt.after !== receipt.target.head) {
          throw new ComparisonError("bad-state", "\u65E0\u6CD5\u6838\u5BF9\u5DF2\u5408\u5165\u4E3B\u7EBF\u7684\u7A97\u53E3\u3002");
        }
        const source = receipt.sources[0];
        const { routeId } = source;
        if (source.included && (!receipt.continueInTarget || receipt.before !== receipt.after || receipt.continuationSource?.routeId !== routeId || receipt.continuationSource.head !== source.commit)) {
          throw new ComparisonError("bad-state", "\u65E0\u6CD5\u6838\u5BF9\u5DF2\u5408\u5165\u4E3B\u7EBF\u7684\u7A97\u53E3\u3002");
        }
        const target = this.assertIntegrationAlternativeSource(run, routeId);
        if (receipt.continueInTarget && (!receipt.continuation?.completedAt || !run.selection || receipt.continuation.sessionId !== run.selection.sessionId || receipt.decisionId !== selectionKey(run.selection))) {
          throw new ComparisonError("bad-state", "\u8BF7\u5148\u5C06\u6240\u91C7\u7EB3\u7684\u5BF9\u8BDD\u63A5\u7EED\u5230\u4E3B\u7EBF\uFF0C\u518D\u6E05\u7406\u5176\u4ED6\u7A97\u53E3\u3002");
        }
        if (target.cwd !== receipt.target.cwd || target.branch !== receipt.target.branch || requested.some((item) => item.routeId === routeId) || !await integrationBranchContains(receipt.target, target.repositoryIdentity).catch(() => false)) {
          throw new ComparisonError("stale-preview", "\u91C7\u7EB3\u7684\u7A97\u53E3\u6216\u4E3B\u7EBF\u5408\u5165\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
        }
        alternative = { routeId, before: receipt.before, after: receipt.after };
      } else if (!run.dismissedAt || run.selection) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u7ED3\u675F\u672C\u6B21\u5BF9\u6BD4\uFF0C\u518D\u5220\u9664\u6240\u9009\u5DE5\u4F5C\u6811\u3002");
      }
      const results = [];
      for (const selection of requested) {
        results.push(selection.branchOnly && alternative && "sourceSessionId" in alternative ? await this.cleanupReleasedAdoptionBranch(run, selection, alternative) : await this.cleanupDismissedCheckout(id, selection, alternative));
      }
      return { results };
    })));
  }
  async cleanupReleasedAdoptionBranch(run, selection, scope) {
    const { routeId, fingerprint, branchFingerprint } = selection;
    const route = run.routes.find((candidate) => candidate.id === routeId);
    const result = {
      routeId,
      path: route?.repoRoot ?? route?.cwd ?? "",
      branch: route?.branch,
      directoryRemoved: false,
      branchDeleted: false
    };
    try {
      if (!route || !scope.recheck || !branchFingerprint) throw new ComparisonError("bad-state", "\u8BF7\u91CD\u65B0\u6838\u5BF9\u8981\u5220\u9664\u7684\u5206\u652F\u3002");
      const release = await this.recheckedReleasedCheckout(run, route);
      result.directoryRemoved = true;
      result.branch = release.branch;
      if (recheckedBranchOnlyFingerprint(run.id, routeId, release.fingerprint, scope) !== fingerprint) {
        throw new ComparisonError("stale-preview", "\u6E05\u7406\u72B6\u6001\u6216\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
      }
      if (release.branchDeletion?.status === "deleted") {
        if (release.branchDeletion.fingerprint !== branchFingerprint) {
          throw new ComparisonError("stale-preview", "\u672C\u5730\u5206\u652F\u6B64\u524D\u5DF2\u5904\u7406\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
        return { ...result, branchDeleted: true };
      }
      await this.assertGitCheckoutIdle(release.path);
      if ((await this.dismissBranchProof(run, route, release, true, scope)).fingerprint !== branchFingerprint) {
        throw new ComparisonError("stale-preview", "\u672C\u5730\u5206\u652F\u6216\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
      }
      const pending = { fingerprint: branchFingerprint, status: "pending" };
      await this.store.update((db) => {
        const saved = db.releasedGitCheckouts?.[gitCleanupId(release.path)];
        if (!saved || !isDeepStrictEqual(saved, release)) throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u5220\u9664\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        saved.branchDeletion = pending;
      });
      return await this.completeDismissedBranch(result, { ...release, branchDeletion: pending }, run.id, branchFingerprint, scope);
    } catch (error) {
      return { ...result, reason: message(error) };
    }
  }
  async completeDismissedBranch(result, release, id, branchFingerprint, alternative) {
    let reason;
    try {
      const current = await this.readRunMetadata(id);
      const candidate = current.routes.find((item) => item.id === result.routeId);
      if (alternative) await this.assertCleanupAlternativeTarget(current, alternative);
      await this.assertGitCheckoutIdle(release.path);
      if (await pathExists(release.path)) throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u91CD\u65B0\u51FA\u73B0\uFF0C\u4F1A\u4FDD\u7559\u5206\u652F\u3002");
      const proof = await this.dismissBranchProof(current, candidate, release, true, alternative);
      if (proof.fingerprint !== branchFingerprint) throw new ComparisonError("stale-preview", "\u672C\u5730\u5206\u652F\u6216\u5408\u5165\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u4F1A\u4FDD\u7559\u5206\u652F\u3002");
      await deleteDismissBranch(release.repository, proof.proof);
    } catch (error) {
      reason = message(error);
    }
    const deleted = await this.dismissedBranchAbsent(release);
    await this.finishDismissedBranch(release, deleted);
    return { ...result, branchDeleted: deleted, ...!deleted && { reason: reason ?? "Git \u672A\u786E\u8BA4\u5DF2\u79FB\u9664\u672C\u5730\u5206\u652F\u3002" } };
  }
  async cleanupDismissedCheckout(id, { routeId, fingerprint, branchFingerprint }, alternative) {
    const run = await this.readRunMetadata(id);
    const route = run.routes.find((candidate) => candidate.id === routeId);
    const allocation = route && this.dismissCleanupAllocation(run, route);
    if (!route || !allocation) return { routeId, path: "", directoryRemoved: false, reason: "\u65E0\u6CD5\u6838\u5BF9\u6B64\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u5F52\u5C5E\u3002" };
    const path = allocation.path;
    const checkoutId = gitCleanupId(path);
    const dismissal = { runId: id, routeId };
    let directoryRemoved = false;
    let branch = route.branch ?? allocation.branch;
    try {
      await this.deleteGitProjectCheckout(run.sourceCwd, checkoutId, fingerprint, void 0, async (proof) => {
        const current = await this.readRunMetadata(id);
        const candidate = current.routes.find((item) => item.id === routeId);
        if (!alternative && !current.dismissedAt || !candidate || !this.dismissCleanupAllocation(current, candidate) || candidate.allocatedWorktree?.path !== proof.path) {
          throw new ComparisonError("stale-preview", "\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u5F52\u5C5E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
        await this.assertDismissCheckoutUnused(current, candidate, alternative);
        if (alternative) await this.assertCleanupAlternativeTarget(current, alternative);
        if (branchFingerprint) {
          const release2 = (await this.store.read()).releasedGitCheckouts?.[checkoutId];
          if (!release2 || (await this.dismissBranchProof(current, candidate, release2, false, alternative)).fingerprint !== branchFingerprint) {
            throw new ComparisonError("stale-preview", "\u672C\u5730\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
          }
        }
      }, { dismissal, branchFingerprint, alternative });
      const release = (await this.store.read()).releasedGitCheckouts?.[checkoutId];
      if (!release || scopedCheckoutFingerprint(id, routeId, release.fingerprint, alternative) !== fingerprint || !isDeepStrictEqual(release.dismissal, dismissal)) {
        throw new ComparisonError("stale-preview", "\u65E0\u6CD5\u6838\u5BF9\u672C\u6B21\u5DE5\u4F5C\u6811\u5220\u9664\u8BB0\u5F55\u3002");
      }
      if (await pathExists(path)) throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u91CD\u65B0\u51FA\u73B0\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
      directoryRemoved = true;
      branch = release.branch ?? branch;
      const deletion = release.branchDeletion;
      if (!branchFingerprint) return { routeId, path, branch, directoryRemoved, ...deletion?.status === "deleted" && { branchDeleted: true } };
      if (deletion?.fingerprint !== branchFingerprint) {
        throw new ComparisonError("stale-preview", "\u6B64\u6B21\u5220\u9664\u6CA1\u6709\u786E\u8BA4\u672C\u5730\u5206\u652F\u3002");
      }
      if (deletion.status === "deleted") return { routeId, path, branch, directoryRemoved, branchDeleted: true };
      if (deletion.status !== "pending") throw new ComparisonError("stale-preview", "\u4E0A\u6B21\u6838\u5BF9\u540E\u5DF2\u4FDD\u7559\u6B64\u5206\u652F\u3002");
      return await this.completeDismissedBranch({ routeId, path, branch, directoryRemoved }, release, id, branchFingerprint, alternative);
    } catch (error) {
      return { routeId, path, branch, directoryRemoved, ...branchFingerprint && { branchDeleted: false }, reason: message(error) };
    }
  }
  cleanupTarget(run, route) {
    if (isNativeMainline(run, route)) throw new ComparisonError("bad-state", "\u4E3B\u7EBF\u76EE\u5F55\u7531\u7528\u6237\u4FDD\u7559\u3002");
    if (route.repoRoot && this.overlapsRunDirectory(run, route.repoRoot)) {
      throw new ComparisonError("bad-state", "\u6765\u6E90\u3001\u4E3B\u7EBF\u548C\u5408\u5165\u76EE\u6807\u7684\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
    }
    if (route.workspace && !route.allocatedWorktree?.linked?.ready) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u4F7F\u7528\u7528\u6237\u6307\u5B9A\u7684\u76EE\u5F55\uFF0C\u7531\u7528\u6237\u4FDD\u7559\u3002");
    const snapshotId = storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId;
    if (!snapshotId && !route.allocatedWorktree?.linked || !route.cwd || !route.repoRoot) {
      throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u6CA1\u6709\u53EF\u9A8C\u8BC1\u7684\u72EC\u7ACB\u4EE3\u7801\u526F\u672C\u3002");
    }
    const legacy = { snapshotId: snapshotId ?? run.id, routeKey: `${route.id}-${route.attempt}`, sourceRoot: run.sourceCwd };
    const allocation = route.allocatedWorktree;
    if (allocation?.linked && allocation.path !== route.repoRoot) throw new ComparisonError("bad-state", "\u5DE5\u4F5C\u6811\u4E0E\u7A97\u53E3\u8BB0\u5F55\u4E0D\u4E00\u81F4\u3002");
    return this.cleanupOperations(legacy, route.cwd, allocation);
  }
  cleanupOperations(legacy, cwd, allocation) {
    if (allocation?.linked) {
      const target = { ...legacy, allocation, cwd };
      return {
        inspect: (quarantinePath) => quarantinePath ? inspectLinkedRoute(target, quarantinePath) : inspectLinkedRoute(target),
        findQuarantine: () => findQuarantinedLinkedRoute(target),
        recycle: (guard) => cleanupLinkedRoute(target, guard),
        restore: (path, guard) => restoreLinkedRoute(target, path, guard),
        purge: (path, guard) => purgeLinkedRoute(target, path, guard)
      };
    }
    return {
      inspect: (quarantinePath) => quarantinePath ? inspectQuarantinedRoute({ ...legacy, quarantinePath }) : inspectManagedRoute(legacy),
      findQuarantine: () => findQuarantinedRoute(legacy),
      recycle: (guard) => cleanupManagedRoute({ ...legacy, ...guard }),
      restore: (quarantinePath, guard) => restoreManagedRoute({ ...legacy, quarantinePath, ...guard }),
      purge: (quarantinePath, guard) => purgeManagedRoute({ ...legacy, quarantinePath, ...guard })
    };
  }
  async assertCleanupSafe(runId, routeId, archived = false, restoring = false, adoptingRouteId, detached, merged = false) {
    const run = await this.readRunMetadata(runId);
    const route = run.routes.find((item) => item.id === routeId);
    if (route.pendingWorkspace || route.workspaceTransition || route.implementationPreparation) {
      throw new ComparisonError("busy", "\u7A97\u53E3\u6B63\u5728\u51C6\u5907\u5DE5\u4F5C\u76EE\u5F55\uFF0C\u8BF7\u5148\u5B8C\u6210\u6216\u53D6\u6D88\u5207\u6362\u3002");
    }
    const state = await this.native.observe(route.sessionId);
    if (this.broadcastAdmissionPending(route.sessionId) || sourceBusy(state) || state.childrenKnown !== true) {
      throw new ComparisonError("busy", "\u7A97\u53E3\u6216\u5B50\u4EFB\u52A1\u4ECD\u5728\u8FD0\u884C\u3001\u6392\u961F\uFF0C\u6216\u72B6\u6001\u65E0\u6CD5\u786E\u8BA4\u3002");
    }
    if (state.cwd !== route.cwd) throw new ComparisonError("in-use", "\u7A97\u53E3\u5DF2\u5207\u6362\u76EE\u5F55\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    if (run.nativeWorkbench && !route.cleanedAt && !detached && !merged) {
      const saved = await readSnapshotReference(route.result?.snapshot ?? routeBaseline(run, route));
      const current = await inspectSnapshotSource(route.cwd, { includeUntracked: "all" });
      const headMatches = saved && (current.head === saved.baseCommit || route.allocatedWorktree?.linked?.ready && await gitLine(route.cwd, ["merge-base", "--is-ancestor", saved.baseCommit, current.head]).then(() => true, () => false));
      const cleanNewWorktree = !saved && route.workspace?.mode === "create" && route.allocatedWorktree?.linked?.ready && !current.dirty;
      if (!cleanNewWorktree && (!headMatches || current.contentFingerprint !== saved?.contentFingerprint)) {
        throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u8FD8\u6709\u672A\u4FDD\u5B58\u5230\u7ED3\u679C\u7684\u6539\u52A8\uFF0C\u8BF7\u4FDD\u7559\u76EE\u5F55\u3002");
      }
    }
    const { sessionIds } = await this.native.readCandidateArchiveTree({ sessionId: route.sessionId, cwd: route.cwd, runId }, { allowMissing: archived });
    const refs = await this.native.readSessionReferences(route.repoRoot);
    if (!restoring && refs.some((value) => !sessionIds.includes(value.sessionId))) throw new ComparisonError("in-use", "\u5176\u4ED6\u4F1A\u8BDD\u4ECD\u5F15\u7528\u6B64\u76EE\u5F55\uFF0C\u8BF7\u5148\u5904\u7406\u5F15\u7528\u3002");
    if (archived && !restoring && sessionIds.some((id) => refs.find((value) => value.sessionId === id)?.archived !== true)) {
      throw new ComparisonError("in-use", "\u7A97\u53E3\u5DF2\u91CD\u65B0\u6253\u5F00\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u6E05\u7406\u3002");
    }
    const sessions = sessionIds.map((id) => ({ sessionId: id, archived: refs.find((value) => value.sessionId === id)?.archived === true }));
    if (restoring) {
      if (route.cleanupArchivedSessionIds?.some((id) => !sessionIds.includes(id))) {
        throw new ComparisonError("in-use", "\u56DE\u6536\u65F6\u5F52\u6863\u7684\u4F1A\u8BDD\u5F52\u5C5E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5148\u6838\u5BF9\u3002");
      }
      return sessions;
    }
    const db = await this.store.readMetadata();
    const latest = db.runs.find((item) => item.id === runId);
    if (detached) {
      if (!latest.nativeWorkbench || detached !== "preview" && !latest.routes.find((candidate) => candidate.id === routeId)?.detachedAt) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u5C06\u7A97\u53E3\u79FB\u51FA\u7EC4\u5408\u3002");
      }
      if (detached === "project") this.assertDirectCleanupArchive(latest, true);
      else if (!route.cleanupArchivedSessionIds && !route.cleanedAt && (latest.archivedAt || latest.workbenchArchiveRollback || latest.workbenchDeletion)) {
        throw new ComparisonError("busy", "\u5DE5\u4F5C\u53F0\u5DF2\u5F52\u6863\u6216\u6B63\u5728\u5904\u7406\uFF0C\u8BF7\u5148\u6062\u590D\u7EC4\u5408\u540E\u518D\u56DE\u6536\u3002");
      }
      if (db.runs.some((other) => other.id !== runId && sessionIds.some((id) => runReferencesSession(other, id)))) {
        throw new ComparisonError("in-use", "\u5176\u4ED6\u5DE5\u4F5C\u53F0\u4ECD\u5F15\u7528\u8FD9\u4E9B\u4F1A\u8BDD\uFF0C\u4F1A\u4FDD\u7559\u5DE5\u4F5C\u6811\u3002");
      }
    } else if (!latest.selection && !latest.dismissedAt && !adoptingRouteId && !merged) {
      throw new ComparisonError("bad-state", "\u8BF7\u5148\u91C7\u7EB3\u4E00\u4E2A\u7ED3\u679C\u6216\u7ED3\u675F\u672C\u6B21\u5BF9\u6BD4\uFF0C\u518D\u6E05\u7406\u5DE5\u4F5C\u6811\u3002");
    }
    if (latest.selection?.routeId === routeId || latest.appliedResult?.routeId === routeId || latest.applicationIntent?.routeId === routeId || Object.values(db.continuations).some((value) => sessionIds.includes(value.sessionId))) {
      throw new ComparisonError("in-use", "\u8FD9\u662F\u5DF2\u91C7\u7EB3\u6216\u6B63\u5728\u7EE7\u7EED\u7684\u7A97\u53E3\u3002");
    }
    if (db.runs.some((value) => sessionIds.includes(value.sourceSessionId) || value.id !== runId && route.repoRoot && (value.sourceCwd === route.repoRoot || value.sourceCwd.startsWith(route.repoRoot + sep5)))) {
      throw new ComparisonError("in-use", "\u6B64\u7A97\u53E3\u6B63\u88AB\u5176\u4ED6\u5BF9\u6BD4\u8BB0\u5F55\u4F5C\u4E3A\u4E0A\u4E0B\u6587\u6765\u6E90\u3002");
    }
    if (route.repoRoot && db.runs.some((value) => value.routes.some((candidate) => candidate.implementationPreparationHistory?.some((preparation) => preparation.allocated?.path === route.repoRoot)))) {
      throw new ComparisonError("in-use", "\u6B64\u76EE\u5F55\u4FDD\u7559\u4E86\u6B64\u524D\u7684\u5B9E\u65BD\u51C6\u5907\uFF0C\u8BF7\u5148\u6838\u5BF9\u4FDD\u7559\u76EE\u5F55\u3002");
    }
    return sessions;
  }
  async previewSelectionCleanup(id, routeId) {
    return this.locked(id, () => this.read(id).then((run) => this.buildSelectionCleanup(run, routeId)));
  }
  selectionCleanupTarget(run, route) {
    const allocation = route.allocatedWorktree;
    if (isNativeMainline(run, route) || route.repoRoot && (within2(route.repoRoot, run.sourceCwd) || within2(run.sourceCwd, route.repoRoot))) {
      throw new ComparisonError("bad-state", "\u539F\u9879\u76EE\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
    }
    if (route.workspace || !route.cwd || !route.repoRoot || !run.snapshotId || !allocation?.linked?.ready || allocation.path !== route.repoRoot) {
      throw new ComparisonError("bad-state", "\u4EC5\u6C38\u4E45\u5220\u9664\u672C\u5DE5\u4F5C\u53F0\u81EA\u52A8\u521B\u5EFA\u7684\u72EC\u7ACB\u5DE5\u4F5C\u6811\u3002");
    }
    return { allocation, snapshotId: run.snapshotId, routeKey: `${route.id}-${route.attempt}`, cwd: route.cwd, discardSavedChanges: true };
  }
  async buildSelectionCleanup(run, routeId, deleteConversations = false) {
    this.requireActiveRun(run);
    const chosen = run.routes.find((route) => route.id === routeId);
    if (!run.nativeWorkbench || !chosen?.cwd || chosen.cleanedAt || chosen.detachedAt) throw new ComparisonError("bad-state", "\u8981\u91C7\u7EB3\u7684\u7A97\u53E3\u6682\u4E0D\u53EF\u7528\u3002");
    const items = await Promise.all(run.routes.filter((route) => route.id !== routeId && !route.purgedAt && !route.detachedAt).map(async (route) => {
      const item = {
        routeId: route.id,
        sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? "",
        bytes: 0,
        files: 0,
        dirty: false,
        canRemove: false
      };
      try {
        if (route.cleanedAt) throw new Error("\u76EE\u5F55\u5DF2\u5728\u56DE\u6536\u533A\uFF0C\u53EF\u5728\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u4E2D\u6062\u590D\u6216\u6C38\u4E45\u5220\u9664\u3002");
        if (route.directDeleteIntent) throw new Error("\u4E0A\u6B21\u5220\u9664\u7684\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u8BF7\u5148\u5237\u65B0\u5DE5\u4F5C\u53F0\u3002");
        const target = this.selectionCleanupTarget(run, route);
        if (chosen.repoRoot === route.repoRoot || chosen.cwd && within2(route.repoRoot, chosen.cwd)) throw new Error("\u9009\u4E2D\u7A97\u53E3\u4ECD\u4F7F\u7528\u6B64\u76EE\u5F55\u3002");
        if (this.host.directWorktreeCleanupOnly && !deleteConversations) {
          await this.previewRecordedGitCheckout(run.sourceCwd, target.allocation.path, item);
          return item;
        }
        const preview = await inspectLinkedRoute(target);
        Object.assign(item, { bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint });
        if (preview.purgeBlockedReason) throw new Error(preview.purgeBlockedReason);
        await assertManagedRouteUnused(preview.wrapperPath);
        item.sessions = await this.assertCleanupSafe(run.id, route.id, false, false, routeId);
        item.canRemove = true;
      } catch (error) {
        item.reason = message(error);
      }
      return item;
    }));
    return { items, fingerprint: createHash5("sha256").update(JSON.stringify([run.id, routeId, chosen.sessionId, chosen.cwd, items])).digest("hex") };
  }
  async deleteUnselectedWorktrees(id, selectedId, plan, deleteConversations = false) {
    const removed = [];
    const kept = [];
    for (const item of plan.items) {
      if (!item.canRemove || !item.fingerprint) {
        kept.push({ routeId: item.routeId, reason: item.reason ?? "\u6682\u65F6\u65E0\u6CD5\u5B89\u5168\u5220\u9664\u3002" });
        continue;
      }
      try {
        const run = await this.read(id);
        const route = run.routes.find((candidate) => candidate.id === item.routeId);
        if (run.selection?.routeId !== selectedId || route.sessionId !== item.sessionId) throw new Error("\u91C7\u7EB3\u7A97\u53E3\u6216\u5F85\u5220\u7A97\u53E3\u5DF2\u53D8\u5316\u3002");
        const target = this.selectionCleanupTarget(run, route);
        if (this.host.directWorktreeCleanupOnly && !deleteConversations) {
          await this.locked("worktree:allocation", () => this.deleteGitProjectCheckout(
            run.sourceCwd,
            gitCleanupId(target.allocation.path),
            item.fingerprint
          ));
          removed.push(route.id);
          continue;
        }
        const sessions = await this.assertCleanupSafe(id, route.id);
        if (!isDeepStrictEqual(sessions, item.sessions)) throw new Error("\u5B50\u4F1A\u8BDD\u6216\u5F52\u6863\u72B6\u6001\u5DF2\u53D8\u5316\u3002");
        const archive = { sessionId: route.sessionId, cwd: route.cwd, runId: id };
        const archivedSessionIds = sessions.filter((session) => !session.archived).map((session) => session.sessionId);
        let deleted = false;
        try {
          await this.mutate(id, (saved) => {
            const candidate = saved.routes.find((value) => value.id === route.id);
            candidate.cleanupArchivedSessionIds = archivedSessionIds;
            candidate.directDeleteIntent = { path: target.allocation.path };
          });
          await this.native.archiveCandidate(archive);
          await removeLinkedRoute(target, { expectedFingerprint: item.fingerprint, beforeWrite: async () => {
            const final = await this.assertCleanupSafe(id, route.id, true);
            if (!isDeepStrictEqual(final.map((session) => session.sessionId), sessions.map((session) => session.sessionId))) {
              throw new Error("\u5B50\u4F1A\u8BDD\u5DF2\u53D8\u5316\u3002");
            }
          } });
          deleted = true;
          await this.finishDirectDelete(id, route.id);
          removed.push(route.id);
        } catch (error) {
          if (!deleted) await this.reconcileDirectDelete(id, route.id);
          if ((await this.read(id)).routes.find((candidate) => candidate.id === route.id)?.purgedAt) removed.push(route.id);
          else throw error;
        }
      } catch (error) {
        kept.push({ routeId: item.routeId, reason: message(error) });
      }
    }
    return { removed, kept };
  }
  async finishDirectDelete(id, routeId) {
    await this.mutate(id, (saved) => {
      const route = saved.routes.find((candidate) => candidate.id === routeId);
      const intent = route.directDeleteIntent;
      if (!intent) return;
      route.cleanedAt = route.purgedAt = now();
      if (intent.fingerprint) {
        route.directDeleteFingerprint = intent.fingerprint;
        route.purgedBranchCommit = intent.branchCommit;
      }
      route.directDeleteIntent = void 0;
    }, false, "workbench");
  }
  async reconcileDirectDelete(id, routeId) {
    const run = await this.readRunMetadata(id);
    const route = run.routes.find((candidate) => candidate.id === routeId);
    const intent = route?.directDeleteIntent;
    if (!route || !intent || route.repoRoot !== intent.path) return;
    const existing = await lstat5(intent.path).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (!existing) {
      const linked = route.allocatedWorktree?.linked;
      if (!linked || await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) return;
      const registered = await gitLine(linked.repoRoot, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true });
      if (!registered.split("\0").includes("worktree " + intent.path)) await this.finishDirectDelete(id, routeId);
      return;
    }
    const target = intent.fingerprint ? this.liveDirectCleanupTarget(run, route) : this.selectionCleanupTarget(run, route);
    await assertReservedNamedWorktree(target.allocation);
    if (route.cleanupArchivedSessionIds?.length) {
      await this.native.unarchiveCandidate({ sessionId: route.sessionId, cwd: route.cwd, runId: id, sessionIds: route.cleanupArchivedSessionIds });
    }
    await this.mutate(id, (saved) => {
      const candidate = saved.routes.find((value) => value.id === route.id);
      candidate.directDeleteIntent = void 0;
      candidate.cleanupArchivedSessionIds = void 0;
    }, false, "workbench");
  }
  async previewCleanup(id, worktreeId) {
    return this.locked(id, () => this.buildCleanupPreview(id, worktreeId));
  }
  detachedCleanupIds(value) {
    if (!Array.isArray(value) || !value.length || value.some((id) => typeof id !== "string" || !id) || new Set(value).size !== value.length) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u8981\u6838\u5BF9\u5DE5\u4F5C\u6811\u7684\u7A97\u53E3\u3002");
    }
    return new Set(value);
  }
  async previewDetachedCleanup(id, selected) {
    const routeIds = this.detachedCleanupIds(selected);
    return this.locked(id, () => this.buildCleanupPreview(id, void 0, { routeIds }));
  }
  async previewDirectCleanup(id, selected, project = false) {
    const routeIds = selected === void 0 ? void 0 : this.detachedCleanupIds(selected);
    return this.locked(id, () => this.locked("worktree:allocation", () => this.buildCleanupPreview(id, void 0, routeIds && { routeIds }, { proofs: /* @__PURE__ */ new Map(), project })));
  }
  async projectCleanupEntries(cwd, selected, direct = false) {
    const directory2 = await this.checkedDirectory(cwd);
    const root = await gitWorktreeRoot(directory2).catch(() => void 0);
    const containsProject = projectCleanupScope(directory2, root);
    const db = await this.store.readMetadata();
    const entries = [];
    const includes = (id) => !selected || selected.has(id);
    for (const old of db.projectWorktrees ?? []) {
      if (!includes(old.id) || !containsProject(old.projectCwd, old.allocation?.linked?.repoRoot)) continue;
      const item = await this.locked("worktree:allocation", async () => {
        const current = (await this.store.readMetadata()).projectWorktrees?.find((record) => record.id === old.id);
        return current && this.inspectProjectWorktree(current, direct);
      });
      if (item) entries.push({ item: { ...item, fingerprint: direct ? item.fingerprint : this.projectItemFingerprint(item) }, owned: old });
    }
    for (const run of db.runs) {
      if (!inProjectCleanup(run, containsProject)) continue;
      const routeId = (route) => windowCleanupId(run.id, route.id);
      const routes = run.routes.filter((route) => route.cwd && !route.purgedAt && includes(routeId(route)) && (route.detachedAt || run.keepClosedDraft && route.allocatedWorktree?.linked?.ready && route.allocatedWorktree.path === route.repoRoot));
      if (routes.length) {
        const ids = routes.map((route) => route.id);
        const { items } = direct ? await this.previewDirectCleanup(run.id, ids, true) : await this.previewDetachedCleanup(run.id, ids);
        for (const item of items) {
          if (item.purgedAt) continue;
          const route = routes.find((route2) => route2.id === item.routeId);
          entries.push({ item: {
            ...item,
            id: routeId(route),
            runId: run.id,
            title: route.title,
            generatedTitle: route.generatedTitle,
            state: item.quarantinePath ? "recycled" : route.detachedAt ? "detached" : "retained",
            ...!route.detachedAt && !item.quarantinePath ? { canRemove: false, reason: direct ? "\u5DE5\u4F5C\u6811\u4ECD\u5728\u7EC4\u5408\u4E2D\uFF0C\u4F1A\u4FDD\u7559\u3002" : "\u5DE5\u4F5C\u6811\u4ECD\u5728\u7EC4\u5408\u4E2D\u3002\u8BF7\u6253\u5F00\u7EC4\u5408\uFF0C\u5148\u79FB\u51FA\u7A97\u53E3\u3002" } : {}
          } });
        }
      }
      for (const old of run.retainedWorktrees ?? []) {
        const id = retainedCleanupId(run.id, old.id);
        if (old.purgedAt || !includes(id)) continue;
        if (direct) {
          const item2 = await this.locked(run.id, () => this.locked("worktree:allocation", async () => {
            const current = await this.readRunMetadata(run.id);
            const worktree = current.retainedWorktrees?.find((candidate) => candidate.id === old.id);
            return worktree && this.inspectProjectWorktree(
              {
                ...worktree,
                runId: run.id,
                projectCwd: run.sourceCwd,
                retainedBranch: current.mergeTarget?.branch
              },
              true,
              (change) => this.mutate(run.id, (saved) => this.updateRetainedWorktree(saved, old.id, change), false, "workbench"),
              current
            );
          }));
          if (item2) entries.push({ item: { ...item2, id, runId: run.id } });
          continue;
        }
        const { items: [item], fingerprint: aggregate } = await this.previewCleanup(run.id, old.id);
        if (item.purgedAt) continue;
        entries.push({ item: {
          ...item,
          fingerprint: this.projectItemFingerprint(item),
          id,
          runId: run.id,
          title: old.title,
          generatedTitle: old.generatedTitle,
          branch: old.allocation?.branch,
          state: item.quarantinePath ? "recycled" : "detached"
        }, aggregate });
      }
    }
    const visible = await Promise.all(entries.map(async ({ item }) => Boolean(item.fingerprint) || await pathExists(item.quarantinePath ?? item.path).catch(() => true)));
    return entries.filter((_, index) => visible[index]);
  }
  projectItemFingerprint(item) {
    return item.canRemove && item.fingerprint ? createHash5("sha256").update(JSON.stringify([item.fingerprint, item.sessions])).digest("hex") : item.fingerprint;
  }
  async previewProjectCleanup(cwd) {
    return { items: (await this.projectCleanupEntries(cwd)).map((entry) => entry.item) };
  }
  async assertGitCheckoutIdle(path) {
    await this.assertDirectCheckoutUnregistered(path);
    const db = await this.store.readMetadata();
    for (const { run, route } of this.worktreeBindings(db, path)) {
      if (run.workbenchDeletion || run.workbenchArchiveRollback || route.pendingWorkspace || route.implementationPreparation || route.directDeleteIntent || route.purgeIntent || route.quarantinePath || route.workspaceTransition && !await this.missingWorkspaceDestination(route)) {
        throw new ComparisonError("busy", "\u7A97\u53E3\u6B63\u5728\u5207\u6362\u76EE\u5F55\u6216\u5904\u7406\u5DE5\u4F5C\u6811\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
      }
      if (this.broadcastAdmissionPending(route.sessionId)) {
        throw new ComparisonError("busy", "\u7A97\u53E3\u6B63\u5728\u63A5\u6536\u5E7F\u64AD\uFF0C\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\u3002");
      }
    }
    if (!this.native.readActiveWorktreeReferences) {
      throw new ComparisonError("unavailable", "\u5F53\u524D\u5BBF\u4E3B\u65E0\u6CD5\u6838\u5BF9\u8FD0\u884C\u4E2D\u548C\u6392\u961F\u7684\u4EFB\u52A1\uFF0C\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\u3002");
    }
    if ((await this.native.readActiveWorktreeReferences(path)).length) {
      throw new ComparisonError("in-use", "\u4F1A\u8BDD\u6B63\u5728\u4F7F\u7528\u8FD9\u68F5\u5DE5\u4F5C\u6811\u6216\u6709\u4EFB\u52A1\u6392\u961F\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
    }
  }
  async missingWorkspaceDestination(route) {
    const transition = route.workspaceTransition;
    if (transition?.choice.mode !== "existing" || transition.allocated) return false;
    return lstat5(transition.destinationCwd ?? transition.choice.path).then(() => false, (error) => error.code === "ENOENT");
  }
  async gitCleanupTarget(directory2, id) {
    return (await gitWorktreeRemovalTargets(directory2, (path) => gitCleanupId(path) === id))[0];
  }
  async checkoutRelease(proof, bindings) {
    const repository = await readWorktreeRepositoryEvidence(proof.repository);
    for (const { route } of bindings) {
      this.assertCheckoutAllocation(proof, repository, route.allocatedWorktree);
    }
    const fingerprint = createHash5("sha256").update(JSON.stringify([
      "git-worktree-release",
      repository.identity,
      proof.fingerprint,
      bindings.map(({ run, route }) => [run.id, route.id, route.sessionId, route.cwd])
    ])).digest("hex");
    const release = {
      repository: proof.repository,
      path: proof.path,
      branch: proof.branch,
      commit: proof.commit,
      repositoryIdentity: repository.identity,
      durableRepositoryIdentity: repository.durableIdentity,
      directoryIdentity: proof.directoryIdentity,
      durableDirectoryIdentity: proof.durableDirectoryIdentity,
      fingerprint,
      pending: true
    };
    return release;
  }
  assertCheckoutAllocation(proof, repository, allocation) {
    const linked = allocation?.linked;
    if (linked && (allocation.path !== proof.path || !(linked.repositoryIdentity === repository.identity && linked.directoryIdentity === proof.directoryIdentity || linked.ready && matchesRenumberedWorktreeDirectory(
      repository,
      linked.repositoryIdentity,
      linked.directoryIdentity,
      proof.directoryIdentity
    )))) {
      throw new ComparisonError("stale-preview", "\u65E0\u6CD5\u6838\u5BF9\u5DE5\u4F5C\u6811\u7684\u76EE\u5F55\u5F52\u5C5E\uFF0C\u4F1A\u4FDD\u7559\u3002");
    }
  }
  async checkoutBranchDeletion(release, directoryRemoved = false) {
    if (!release.branch || !this.native.canDeleteWorktreeBranch) return;
    const { path, branch, repository: repo } = release;
    const [db, repository] = await Promise.all([this.store.read(), readWorktreeRepositoryEvidence(repo)]);
    if (!matchesReleasedWorktreeRepository(repository, release) || this.worktreeBindings(db, path).length || this.hasCheckoutBranchReferences(db, repository, release, directoryRemoved)) return;
    const proof = await inspectMergedWorktreeBranch(repo, branch, { path: directoryRemoved ? void 0 : path }).catch(() => void 0);
    if (!proof?.retainedRef || proof.commit !== release.commit || !await this.native.canDeleteWorktreeBranch(path)) return;
    const fingerprint = createHash5("sha256").update(JSON.stringify([release.fingerprint, proof])).digest("hex");
    return { proof, fingerprint };
  }
  hasCheckoutBranchReferences(db, repository, release, directoryRemoved, excluded) {
    const { path, branch } = release;
    const usesBranch = (record) => record && record.branch === branch && matchesReleasedWorktreeRepository(repository, record);
    const usesAllocation = (allocation) => allocation?.linked && usesBranch({ branch: allocation.branch, ...allocation.linked });
    const usesPath = (cwd) => cwd && within2(path, cwd);
    const retainedWorktreeUsesBranch = (tree) => !tree.purgedAt && (usesPath(tree.path) || usesAllocation(tree.allocation));
    return Object.values(db.releasedGitCheckouts ?? {}).some((saved) => saved.branchDeletion?.status !== "deleted" && usesBranch(saved) && (saved.fingerprint !== release.fingerprint || !directoryRemoved && (!excluded || !isDeepStrictEqual(saved.dismissal, excluded)))) || db.projectWorktrees?.some(retainedWorktreeUsesBranch) || db.runs.some((run) => usesPath(run.sourceCwd) || usesPath(run.mainline?.cwd) || usesPath(run.mergeTarget?.cwd) || usesBranch(run.mergeTarget) || run.retainedWorktrees?.some(retainedWorktreeUsesBranch) || run.routes.some((route) => !route.purgedAt && !(excluded?.runId === run.id && excluded.routeId === route.id) && (usesPath(route.cwd) || usesPath(route.observedWorkspace?.cwd) || usesPath(route.workspaceTransition?.destinationCwd) || usesBranch(route.releasedWorktree) || usesAllocation(route.allocatedWorktree) || usesAllocation(route.pendingWorkspace?.allocated) || usesAllocation(route.workspaceTransition?.allocated) || usesAllocation(route.implementationPreparation?.allocated) || route.priorAttempts?.some((attempt) => usesPath(attempt.cwd)))));
  }
  async reconcileReleasedWorktree(runId, routeId) {
    const run = await this.read(runId);
    const route = run.routes.find((item) => item.id === routeId);
    const release = route?.releasedWorktree;
    if (!route || !release?.pending) return;
    const id = gitCleanupId(release.path);
    const record = (await this.store.read()).releasedGitCheckouts?.[id];
    if (record && record.fingerprint === release.fingerprint) {
      await this.reconcileGitCheckoutRelease(id, record);
      return;
    }
    const repository = await readWorktreeRepositoryEvidence(run.sourceCwd);
    if (route.repoRoot !== release.path || !matchesReleasedWorktreeRepository(repository, release)) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u5220\u9664\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u539F\u76EE\u5F55\u548C\u5BF9\u8BDD\u4F1A\u4FDD\u7559\u3002");
    }
    const [directory2, registered] = await Promise.all([
      lstat5(release.path, { bigint: true }).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      }),
      gitLine(run.sourceCwd, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true })
    ]);
    const recorded = registered.split("\0").includes("worktree " + release.path);
    const removed = !directory2 && !recorded;
    const currentIdentity = directory2?.isDirectory() ? `${directory2.dev}:${directory2.ino}` : void 0;
    const sameDirectory = currentIdentity !== void 0 && (release.durableDirectoryIdentity !== void 0 && directory2 ? durableWorktreeDirectoryIdentity(directory2) === release.durableDirectoryIdentity : currentIdentity === release.directoryIdentity || matchesRenumberedWorktreeDirectory(repository, release.repositoryIdentity, release.directoryIdentity, currentIdentity));
    const unchangedDirectory = sameDirectory && recorded && await gitWorktreeRoot(release.path).catch(() => void 0) === release.path && await readComparisonRepositoryIdentity(release.path).catch(() => void 0) === repository.identity;
    if (!removed && !unchangedDirectory) throw new ComparisonError("busy", "\u5DE5\u4F5C\u6811\u5220\u9664\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u8BF7\u68C0\u67E5 Git \u5DE5\u4F5C\u6811\u767B\u8BB0\u3002");
    await this.mutate(runId, (saved) => {
      const current = saved.routes.find((item) => item.id === routeId);
      if (!current || !isDeepStrictEqual(release, current.releasedWorktree)) {
        throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u7ED1\u5B9A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002");
      }
      current.releasedWorktree = removed ? { ...release, pending: void 0 } : void 0;
    });
  }
  async previewGitProjectCleanup(cwd, id, allocation) {
    const directory2 = await this.checkedDirectory(cwd);
    const tree = await this.gitCleanupTarget(directory2, id);
    if (!tree) return { items: [] };
    const item = {
      id,
      state: "git",
      routeId: "",
      sessionId: "",
      path: tree.path,
      title: tree.branch || basename3(tree.path),
      branch: tree.branch,
      bytes: 0,
      files: 0,
      dirty: false,
      canRemove: false
    };
    try {
      await this.assertGitCheckoutIdle(tree.path);
      const bindings = this.worktreeBindings(await this.store.read(), tree.path);
      const proof = await inspectGitWorktreeRemoval(directory2, tree.path);
      const release = await this.checkoutRelease(proof, bindings);
      if (allocation) this.assertCheckoutAllocation(proof, await readWorktreeRepositoryEvidence(proof.repository), allocation);
      const branchDeletion = !allocation && await this.checkoutBranchDeletion(release).catch(() => void 0);
      const primary = bindings[0];
      return { items: [{
        ...item,
        ...primary && { routeId: primary.route.id, runId: primary.run.id, sessionId: primary.route.sessionId },
        bytes: proof.bytes,
        files: proof.files,
        fingerprint: release.fingerprint,
        canRemove: true,
        ...branchDeletion && { canDeleteBranch: true, branchFingerprint: branchDeletion.fingerprint }
      }] };
    } catch (error) {
      const dirty = error instanceof ComparisonError && error.code === "worktree-dirty";
      return { items: [{ ...item, dirty, reason: dirty ? `${message(error)}\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002` : message(error) }] };
    }
  }
  async previewRecordedGitCheckout(cwd, path, item, allocation) {
    const [git] = (await this.previewGitProjectCleanup(cwd, gitCleanupId(path), allocation)).items;
    if (!git) return false;
    const { bytes, files, dirty, canRemove, reason, branch, fingerprint } = git;
    Object.assign(item, { bytes, files, dirty, canRemove, reason, branch, fingerprint });
    return true;
  }
  async reconcileGitCheckoutRelease(id, release) {
    if (!release.pending) return true;
    const repository = await readWorktreeRepositoryEvidence(release.repository);
    if (!matchesReleasedWorktreeRepository(repository, release)) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u6240\u5C5E\u7684 Git \u4ED3\u5E93\u5DF2\u53D8\u5316\u3002");
    }
    const [directory2, registered] = await Promise.all([
      lstat5(release.path, { bigint: true }).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      }),
      gitLine(release.repository, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true })
    ]);
    const recorded = registered.split("\0").includes("worktree " + release.path);
    const removed = !directory2 && !recorded;
    const unchanged = directory2?.isDirectory() && recorded && (release.durableDirectoryIdentity !== void 0 ? durableWorktreeDirectoryIdentity(directory2) === release.durableDirectoryIdentity : `${directory2.dev}:${directory2.ino}` === release.directoryIdentity);
    if (!removed && !unchanged) throw new ComparisonError("busy", "\u5DE5\u4F5C\u6811\u5220\u9664\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u8BF7\u68C0\u67E5 Git \u5DE5\u4F5C\u6811\u767B\u8BB0\u3002");
    await this.store.update((db) => {
      const saved = db.releasedGitCheckouts?.[id];
      if (saved?.fingerprint !== release.fingerprint || !saved.pending) {
        throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u5220\u9664\u8BB0\u5F55\u5DF2\u53D8\u5316\u3002");
      }
      if (removed) delete saved.pending;
      else delete db.releasedGitCheckouts[id];
      for (const { route } of this.worktreeBindings(db, release.path)) {
        if (route.releasedWorktree?.fingerprint !== release.fingerprint) continue;
        if (!removed) {
          delete route.releasedWorktree;
          continue;
        }
        delete route.releasedWorktree.pending;
        route.branch = release.branch;
        const allocation = route.allocatedWorktree;
        if (allocation?.linked && release.branch) {
          allocation.branch = release.branch;
          allocation.linked.repositoryIdentity = release.repositoryIdentity;
          allocation.linked.directoryIdentity = release.directoryIdentity;
        } else if (!release.branch) delete route.allocatedWorktree;
      }
    });
    return removed;
  }
  async finishGitCheckoutDeletion(id, release, branchFingerprint) {
    const { branch, branchDeletion } = release;
    const deleted = () => ({ items: [], deletedBranch: branch, notice: worktreeDeletionNotice([{}]) + `\u5DF2\u5220\u9664\u672C\u5730\u5206\u652F ${branch}\u3002` });
    if (branch && branchDeletion?.status === "deleted") return deleted();
    if (release.dismissal || !branch || !branchDeletion || branchDeletion.fingerprint !== branchFingerprint) {
      return { items: [], notice: worktreeDeletionNotice([release]) };
    }
    let status = branchDeletion.status;
    if (status === "pending") {
      status = await (async () => {
        const proof = await this.checkoutBranchDeletion(release, true);
        if (proof?.fingerprint === branchFingerprint) {
          const deleted2 = await deleteMergedWorktreeBranch(release.repository, proof.proof).then(() => true, () => false);
          if (deleted2) return "deleted";
        }
        const repository = await readWorktreeRepositoryEvidence(release.repository);
        const ref = "refs/heads/" + branch;
        const absent2 = matchesReleasedWorktreeRepository(repository, release) && !(await gitLine(release.repository, ["for-each-ref", "--format=%(refname)", "--", ref])).split("\n").includes(ref);
        return absent2 ? "deleted" : "retained";
      })().catch(() => "retained");
      await this.store.update((db) => {
        const saved = db.releasedGitCheckouts?.[id];
        if (saved?.fingerprint === release.fingerprint && saved.branchDeletion?.fingerprint === branchFingerprint) {
          saved.branchDeletion.status = status;
        }
      });
    }
    return status === "deleted" ? deleted() : {
      items: [],
      notice: worktreeDeletionNotice([release]) + "\u5206\u652F\u5220\u9664\u6761\u4EF6\u5DF2\u53D8\u5316\uFF0C\u6216 Git \u672A\u5B8C\u6210\u5220\u9664\u3002"
    };
  }
  async deleteGitProjectCheckout(directory2, id, fingerprint, branchFingerprint, verify, end) {
    const approved = (actual) => (end ? scopedCheckoutFingerprint(end.dismissal.runId, end.dismissal.routeId, actual, end.alternative) : actual) === fingerprint;
    const retry = (await this.store.read()).releasedGitCheckouts?.[id];
    if (retry && approved(retry.fingerprint) && (!end || isDeepStrictEqual(retry.dismissal, end.dismissal)) && matchesReleasedWorktreeRepository(await readWorktreeRepositoryEvidence(directory2), retry) && await this.reconcileGitCheckoutRelease(id, retry)) {
      return this.finishGitCheckoutDeletion(id, retry, branchFingerprint);
    }
    const current = await this.gitCleanupTarget(directory2, id);
    if (!current) throw new ComparisonError("stale-preview", "Git \u5DE5\u4F5C\u6811\u767B\u8BB0\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5217\u8868\u3002");
    let release;
    try {
      await removeGitWorktree(directory2, current.path, async (proof) => {
        const bindings = this.worktreeBindings(await this.store.read(), current.path);
        const pending = await this.checkoutRelease(proof, bindings);
        if (!approved(pending.fingerprint)) throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        const staleSwitches = /* @__PURE__ */ new Set();
        for (const { run, route } of bindings) {
          if (await this.missingWorkspaceDestination(route)) staleSwitches.add(`${run.id}:${route.id}`);
        }
        if (branchFingerprint) {
          const branch = await this.checkoutBranchDeletion(pending).catch(() => void 0);
          if (branch?.fingerprint !== branchFingerprint) {
            throw new ComparisonError("stale-preview", "\u672C\u5730\u5206\u652F\u6216\u4F1A\u8BDD\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u3002");
          }
          pending.branchDeletion = { fingerprint: branchFingerprint, status: "pending" };
        }
        if (end) {
          pending.dismissal = end.dismissal;
          if (end.branchFingerprint) pending.branchDeletion = { fingerprint: end.branchFingerprint, status: "pending" };
        }
        await this.store.update((db) => {
          const saved = this.worktreeBindings(db, current.path);
          if (!isDeepStrictEqual(
            saved.map(({ run, route }) => [run.id, route]),
            bindings.map(({ run, route }) => [run.id, route])
          )) {
            throw new ComparisonError("stale-preview", "\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u7ED1\u5B9A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
          }
          const checkouts = db.releasedGitCheckouts ??= {};
          checkouts[id] = pending;
          for (const { run, route } of saved) {
            route.releasedWorktree = { ...pending, sessionIds: [route.sessionId] };
            if (staleSwitches.has(`${run.id}:${route.id}`)) this.retireWorkspaceTransition(run, route);
          }
        });
        release = pending;
        await this.assertGitCheckoutIdle(current.path);
        await verify?.(proof);
      });
    } catch (error) {
      if (!release || !await this.reconcileGitCheckoutRelease(id, release)) throw error;
      return this.finishGitCheckoutDeletion(id, release, branchFingerprint);
    }
    await this.reconcileGitCheckoutRelease(id, release);
    return this.finishGitCheckoutDeletion(id, release, branchFingerprint);
  }
  async previewDirectProjectCleanup(cwd, id) {
    if (this.host.directWorktreeCleanupOnly && id?.startsWith(gitCleanupPrefix)) return this.previewGitProjectCleanup(cwd, id);
    return { items: (await this.projectCleanupEntries(cwd, id === void 0 ? void 0 : /* @__PURE__ */ new Set([id]), true)).map((entry) => entry.item) };
  }
  async deleteProjectWorktrees(cwd, value, skipProjectPreview = false) {
    if (!Array.isArray(value) || !value.length || value.some((item) => !item || typeof item.id !== "string" || typeof item.fingerprint !== "string") || new Set(value.map((item) => item.id)).size !== value.length) throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u8981\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u3002");
    const branchSelection = value.find((item) => item.deleteBranch === true);
    if (branchSelection && (!this.host.directWorktreeCleanupOnly || value.length !== 1 || !branchSelection.id.startsWith(gitCleanupPrefix) || typeof branchSelection.branchFingerprint !== "string" || !branchSelection.branchFingerprint)) {
      throw new ComparisonError("bad-request", "\u8BF7\u9010\u9879\u786E\u8BA4\u8981\u540C\u65F6\u5220\u9664\u7684\u672C\u5730\u5206\u652F\u3002");
    }
    if (skipProjectPreview && value.length !== 1) throw new ComparisonError("bad-request", "\u8BF7\u53EA\u9009\u62E9\u4E00\u68F5\u5DE5\u4F5C\u6811\u3002");
    const requested = new Map(value.map((item) => [item.id, item.fingerprint]));
    if (this.host.directWorktreeCleanupOnly && [...requested.keys()].some((id) => id.startsWith(gitCleanupPrefix))) {
      if (requested.size !== 1) throw new ComparisonError("bad-request", "\u8BF7\u5728\u5DE5\u4F5C\u6811\u5217\u8868\u4E2D\u9010\u9879\u786E\u8BA4\u5220\u9664\u3002");
      const [[id, fingerprint]] = requested;
      const directory2 = await this.checkedDirectory(cwd);
      return this.locked("worktree:allocation", () => this.deleteGitProjectCheckout(directory2, id, fingerprint, branchSelection?.branchFingerprint));
    }
    const entries = await this.projectCleanupEntries(cwd, new Set(requested.keys()), true);
    if (entries.length !== requested.size || entries.some(({ item }) => !item.canRemove || item.fingerprint !== requested.get(item.id))) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u6216\u5220\u9664\u8303\u56F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    for (const { item, owned } of entries) {
      if (owned) {
        await this.locked("worktree:allocation", async () => {
          const worktree = await this.requireProjectWorktree(owned.id);
          const save = (change) => this.saveProjectWorktree(worktree.id, change);
          const verified = await this.inspectProjectWorktree(worktree, true);
          if (!verified?.canRemove || item.fingerprint !== verified.fingerprint) {
            throw new ComparisonError("stale-preview", "\u76EE\u5F55\u6216\u4EFB\u52A1\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
          }
          await this.deleteDirectRetainedWorktree({ id: worktree.runId }, worktree, verified, save);
          await this.removePurgedProjectWorktree(worktree.id);
        });
      } else {
        await this.deleteDirectCleanup(
          item.runId,
          [{ routeId: item.routeId, worktreeId: item.worktreeId, fingerprint: item.fingerprint }],
          item.worktreeId ? void 0 : [item.routeId],
          true
        );
      }
    }
    return {
      items: skipProjectPreview ? [] : (await this.previewDirectProjectCleanup(cwd)).items,
      notice: worktreeDeletionNotice(entries.map((entry) => entry.item))
    };
  }
  async cleanupProjectWorktrees(cwd, value) {
    if (!Array.isArray(value) || !value.length || value.some((item) => !item || typeof item.id !== "string" || typeof item.fingerprint !== "string") || new Set(value.map((item) => item.id)).size !== value.length) throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u8981\u56DE\u6536\u7684\u5DE5\u4F5C\u6811\u3002");
    const requested = new Map(value.map((item) => [item.id, item.fingerprint]));
    const entries = await this.projectCleanupEntries(cwd, new Set(requested.keys()));
    if (entries.length !== requested.size || entries.some(({ item }) => !item.canRemove || item.fingerprint !== requested.get(item.id))) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u6216\u56DE\u6536\u8303\u56F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    for (const { item, owned, aggregate } of entries) {
      if (owned) {
        await this.locked("worktree:allocation", async () => {
          const worktree = await this.requireProjectWorktree(owned.id);
          const verified = await this.inspectProjectWorktree(worktree);
          if (!verified?.canRemove || item.fingerprint !== this.projectItemFingerprint(verified)) {
            throw new ComparisonError("stale-preview", "\u76EE\u5F55\u6216\u4EFB\u52A1\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
          }
          await this.recycleRetainedWorktree(worktree.runId, worktree, verified, (change) => this.saveProjectWorktree(worktree.id, change));
        });
      } else if (item.worktreeId) await this.cleanup(item.runId, aggregate, item.worktreeId);
      else await this.cleanupDetached(item.runId, [item.routeId], [{ routeId: item.routeId, fingerprint: item.fingerprint }]);
    }
    return this.previewProjectCleanup(cwd);
  }
  async changeProjectWorktree(cwd, id, fingerprint, action, branchFingerprint, pendingOnly = false) {
    if (action !== "restore" && action !== "purge") throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u6062\u590D\u6216\u6C38\u4E45\u5220\u9664\u5DE5\u4F5C\u6811\u3002");
    const [entry] = await this.projectCleanupEntries(cwd, /* @__PURE__ */ new Set([id]));
    if (!entry) throw new ComparisonError("not-found", "\u9879\u76EE\u4E2D\u7684\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002", 404);
    const { item, owned } = entry;
    if (!fingerprint && action !== "restore" || fingerprint && item.fingerprint !== fingerprint) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u6216\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    let notice;
    if (owned) notice = await this.locked("worktree:allocation", () => this.changeSavedProjectWorktree(owned.id, action, item.fingerprint, branchFingerprint, pendingOnly));
    else if (action === "restore") await this.restoreCleaned(item.runId, item.routeId, item.fingerprint, item.worktreeId);
    else {
      const updated = await this.purgeCleaned(item.runId, item.routeId, item.fingerprint, item.worktreeId, branchFingerprint, pendingOnly);
      notice = updated.routes.find((route) => route.id === item.routeId)?.cleanupBranchNotice;
    }
    if (action === "purge" && !notice && !branchFingerprint) notice = worktreeDeletionNotice([item]);
    return { ...await this.previewProjectCleanup(cwd), ...notice ? { notice } : {} };
  }
  async requireProjectWorktree(id) {
    const item = (await this.store.read()).projectWorktrees?.find((worktree) => worktree.id === id);
    if (!item) throw new ComparisonError("not-found", "\u9879\u76EE\u4E2D\u7684\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002", 404);
    return item;
  }
  saveProjectWorktree(id, change) {
    return this.store.update((db) => {
      const item = db.projectWorktrees?.find((worktree) => worktree.id === id);
      if (!item) throw new ComparisonError("not-found", "\u9879\u76EE\u4E2D\u7684\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002", 404);
      Object.assign(item, change);
    });
  }
  removePurgedProjectWorktree(id) {
    return this.store.update((db) => {
      db.projectWorktrees = db.projectWorktrees?.filter((entry) => entry.id !== id || !entry.purgedAt);
    }, this.host.enableSnapshotCleanup);
  }
  async inspectProjectWorktree(worktree, direct = false, saveRunWorktree, owner) {
    const item = {
      id: worktree.id,
      state: "detached",
      routeId: worktree.routeId,
      worktreeId: worktree.id,
      sessionId: worktree.sessionId,
      title: worktree.title,
      path: worktree.path,
      bytes: 0,
      files: 0,
      dirty: false,
      canRemove: false,
      quarantinePath: worktree.quarantinePath,
      branch: worktree.allocation?.branch
    };
    const update = saveRunWorktree ?? ((change) => this.saveProjectWorktree(worktree.id, change));
    try {
      if (direct && owner && !worktree.quarantinePath && !worktree.purgedAt) this.assertDirectCleanupArchive(owner, true);
      if (direct) await this.inspectDirectRetainedWorktree({ id: worktree.runId }, worktree, item, update);
      else await this.inspectRetainedWorktree({ id: worktree.runId }, worktree, item, update);
      if (!item.quarantinePath && item.canRemove && item.dirty) {
        item.canRemove = false;
        item.reason = "\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\u6216\u672C\u5730\u6587\u4EF6\uFF0C\u4F1A\u4FDD\u7559\u3002";
      }
      if (!direct && !item.quarantinePath && item.canRemove || !saveRunWorktree && item.canPurge && worktree.allocation?.createdBranch === item.branch) {
        const allocation = worktree.allocation;
        if (allocation?.linked?.ready) {
          try {
            const path = item.quarantinePath ? join4(item.quarantinePath, basename3(worktree.path)) : worktree.path;
            const proof = await inspectLinkedBranch(allocation, path, worktree.retainedBranch);
            if (item.canPurge && proof.retainedRef && allocation.createdBranch === allocation.branch) {
              await this.assertManagedBranchUnused(allocation, { worktreeId: worktree.id });
              item.canDeleteBranch = true;
              item.branchFingerprint = createHash5("sha256").update(JSON.stringify(proof)).digest("hex");
            }
          } catch (error) {
            if (item.quarantinePath) item.branchReason = message(error);
            else {
              item.canRemove = false;
              item.reason = message(error);
            }
          }
        }
      }
    } catch (error) {
      item.reason = message(error);
    }
    if (worktree.purgedAt) {
      if (!saveRunWorktree) await this.removePurgedProjectWorktree(worktree.id);
      return void 0;
    }
    item.state = item.quarantinePath ? "recycled" : "detached";
    return item;
  }
  async deleteProjectBranch(allocation, commit, retainedBranch, fingerprint, excluded) {
    if (!allocation.linked?.ready || !commit) throw new ComparisonError("bad-state", "\u65E0\u6CD5\u6838\u5BF9\u8BE5\u5206\u652F\u7684\u521B\u5EFA\u8BB0\u5F55\u3002");
    const proof = await inspectUnattachedLinkedBranch(allocation, commit, retainedBranch);
    if (createHash5("sha256").update(JSON.stringify(proof)).digest("hex") !== fingerprint) {
      throw new ComparisonError("stale-preview", "\u5206\u652F\u6216\u4E3B\u7EBF\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    await this.assertManagedBranchUnused(allocation, excluded);
    await deleteMergedWorktreeBranch(allocation.linked.repoRoot, proof);
  }
  async changeSavedProjectWorktree(id, action, fingerprint, branchFingerprint, pendingOnly = false) {
    const worktree = await this.requireProjectWorktree(id);
    const item = await this.inspectProjectWorktree(worktree);
    if (!item || item.fingerprint !== fingerprint) throw new ComparisonError("stale-preview", "\u76EE\u5F55\u6216\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    const quarantine = worktree.quarantinePath;
    if (!quarantine || (action === "restore" ? !item.canRestore : !item.canPurge)) throw new ComparisonError("bad-state", item.reason ?? "\u5DE5\u4F5C\u6811\u6682\u4E0D\u80FD\u64CD\u4F5C\u3002");
    if (pendingOnly && (!item.purgePending || !worktree.purgeIntent)) {
      throw new ComparisonError("bad-state", "\u65E7\u7248\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u4FDD\u7559\u3002");
    }
    const target = this.retainedCleanupTarget({ id: worktree.runId }, worktree);
    const guard = {
      expectedFingerprint: fingerprint,
      beforeWrite: async () => {
        await this.assertRetainedWorktreeUnused(worktree.runId, worktree, action === "restore");
      }
    };
    if (action === "restore") {
      await this.saveProjectWorktree(id, { purgeIntent: void 0 });
      await target.restore(quarantine, guard);
      await this.restoreRetainedSessionArchives(worktree.runId, worktree);
      await this.saveProjectWorktree(id, { quarantinePath: void 0, cleanupArchivedSessionIds: void 0 });
      return;
    }
    if (branchFingerprint && (!item.canDeleteBranch || branchFingerprint !== item.branchFingerprint)) {
      throw new ComparisonError("stale-preview", "\u5206\u652F\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    const allocation = worktree.allocation;
    const checkout = join4(quarantine, basename3(worktree.path));
    const branchCommit = allocation && await this.ownedPurgeBranchCommit(allocation, checkout);
    await this.saveProjectWorktree(id, { purgeIntent: { quarantinePath: quarantine, fingerprint, startedAt: now(), branchCommit } });
    await target.purge(quarantine, guard);
    await this.saveProjectWorktree(id, { purgedAt: now(), purgedBranchCommit: branchCommit, purgeIntent: void 0, cleanupArchivedSessionIds: void 0 });
    if (branchFingerprint && allocation) {
      try {
        await this.deleteProjectBranch(allocation, branchCommit, worktree.retainedBranch, branchFingerprint, { worktreeId: id });
      } catch (error) {
        return `\u76EE\u5F55\u5DF2\u5220\u9664\uFF0C\u5206\u652F ${allocation.branch} \u5DF2\u4FDD\u7559\u3002${message(error)}`;
      }
    }
    await this.store.update((db) => {
      db.projectWorktrees = db.projectWorktrees?.filter((entry) => entry.id !== id);
    });
  }
  async ownedPurgeBranchCommit(allocation, checkout) {
    if (allocation.createdBranch !== allocation.branch || !allocation.linked?.ready) return void 0;
    return await assertReservedNamedWorktree(allocation, checkout).then(() => gitWorktreeHead(checkout), () => void 0);
  }
  async upgradePreviousWorktrees(run) {
    const updates = [];
    for (const route of run.routes) {
      for (const previous of route.previousManagedWorktrees ?? []) {
        if (this.overlapsRunDirectory(run, previous) || route.repoRoot === previous) continue;
        const prior = route.priorAttempts?.find((attempt) => attempt.cwd && within2(previous, attempt.cwd));
        const sessionId = prior?.sessionId ?? route.sessionId;
        const allocation = route.allocatedWorktree?.path === previous ? route.allocatedWorktree : void 0;
        if (allocation?.linked?.ready) {
          updates.push({ route, previous, worktree: {
            path: previous,
            cwd: prior?.cwd ?? previous,
            allocation,
            sessionId,
            snapshotId: run.snapshotId,
            routeKey: `retained-${createHash5("sha256").update(previous).digest("hex").slice(0, 32)}`
          } });
          continue;
        }
        const snapshots = /* @__PURE__ */ new Set([run.snapshotId, ...[route, ...route.priorAttempts ?? []].map((attempt) => storedSnapshotId(attempt.workspaceSnapshot))]);
        for (const snapshotId of snapshots) {
          if (!snapshotId) continue;
          const proof = await findManagedRouteProvenance(snapshotId, route.id, previous, run.sourceCwd).catch(() => void 0);
          if (!proof) continue;
          updates.push({ route, previous, worktree: { ...proof, sessionId } });
          break;
        }
      }
    }
    if (!updates.length) return run;
    return this.mutate(run.id, (saved) => {
      for (const { route, previous, worktree } of updates) {
        const candidate = saved.routes.find((item) => item.id === route.id);
        this.recordRetainedWorktree(saved, candidate, worktree);
        candidate.previousManagedWorktrees = candidate.previousManagedWorktrees?.filter((path) => path !== previous);
        if (candidate.allocatedWorktree?.path === previous && candidate.repoRoot !== previous) candidate.allocatedWorktree = void 0;
      }
    }, false, "workbench");
  }
  retainedCleanupTarget(run, worktree) {
    const { allocation, routeKey, snapshotId, sourceRoot, cwd, path } = worktree;
    if (!routeKey || (allocation ? !allocation.linked?.ready || allocation.path !== path : !snapshotId)) {
      throw new ComparisonError("bad-state", "\u65E0\u6CD5\u6838\u5B9E\u65E7\u5DE5\u4F5C\u6811\u7684\u5206\u914D\u51ED\u636E\uFF0C\u8BF7\u5728\u539F\u4F4D\u7F6E\u6838\u5BF9\u5E76\u4FDD\u7559\u76EE\u5F55\u3002");
    }
    return this.cleanupOperations({ snapshotId: snapshotId ?? run.id, routeKey, sourceRoot, protectSavedChanges: true }, cwd, allocation);
  }
  retainedArchiveInput(runId, worktree) {
    return { sessionId: worktree.sessionId, cwd: worktree.cwd, runId };
  }
  async assertRetainedWorktreeUnused(runId, worktree, allowUnarchived = false) {
    const paths = [worktree.path, worktree.quarantinePath].filter((path) => Boolean(path));
    const overlaps = (directory2) => directory2 && paths.some((path) => within2(path, directory2) || within2(directory2, path));
    const refs = await this.native.readSessionReferences(worktree.path);
    if (worktree.quarantinePath && (await this.native.readSessionReferences(worktree.quarantinePath)).length) {
      throw new ComparisonError("in-use", "\u6709\u4F1A\u8BDD\u6B63\u5728\u5F15\u7528\u56DE\u6536\u533A\u76EE\u5F55\uFF0C\u8BF7\u5148\u5207\u6362\u8BE5\u4F1A\u8BDD\u7684\u76EE\u5F55\u3002");
    }
    const ownerRef = refs.find((ref) => ref.sessionId === worktree.sessionId);
    const owner = ownerRef && await this.native.observe(ownerRef.sessionId);
    const outside = ownerRef?.historical && owner && !overlaps(owner.cwd);
    const family = owner && !outside ? (await this.native.readCandidateArchiveTree(
      this.retainedArchiveInput(runId, worktree),
      { allowMissing: Boolean(worktree.quarantinePath) }
    )).sessionIds : [];
    const sessions = family.map((sessionId) => ({ sessionId, archived: refs.find((ref) => ref.sessionId === sessionId)?.archived === true }));
    if (refs.some((ref) => !family.includes(ref.sessionId) && !(outside && ref.sessionId === worktree.sessionId))) {
      throw new ComparisonError("in-use", "\u5176\u4ED6\u4F1A\u8BDD\u4ECD\u5F15\u7528\u6B64\u5DE5\u4F5C\u6811\uFF0C\u8BF7\u5148\u5904\u7406\u5F15\u7528\u3002");
    }
    if (family.length && (sourceBusy(owner) || owner.childrenKnown !== true || family.some((id) => this.broadcastAdmissionPending(id)))) {
      throw new ComparisonError("busy", "\u539F\u4F1A\u8BDD\u6216\u5B50\u4EFB\u52A1\u4ECD\u5728\u8FD0\u884C\u3001\u6392\u961F\uFF0C\u6216\u72B6\u6001\u65E0\u6CD5\u786E\u8BA4\u3002");
    }
    if (!allowUnarchived && sessions.some((session) => !session.archived)) {
      throw new ComparisonError("in-use", "\u539F\u4F1A\u8BDD\u5DF2\u91CD\u65B0\u6253\u5F00\u3002\u8BF7\u5148\u6062\u590D\u76EE\u5F55\uFF0C\u6216\u5F52\u6863\u539F\u4F1A\u8BDD\u540E\u91CD\u8BD5\u3002");
    }
    const db = await this.store.read();
    for (const run of db.runs) {
      if (paths.some((path) => this.overlapsRunDirectory(run, path)) || run.routes.some((route) => !route.cleanedAt && [route.cwd, route.repoRoot, route.allocatedWorktree?.path].some(overlaps) || [
        route.pendingWorkspace?.allocated?.path,
        route.workspaceTransition?.allocated?.path,
        route.workspaceTransition?.destinationCwd,
        route.implementationPreparation?.allocated?.path,
        route.quarantinePath
      ].some(overlaps))) {
        throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u4ECD\u662F\u67D0\u4E2A\u7A97\u53E3\u3001\u6765\u6E90\u6216\u5408\u5165\u76EE\u6807\u7684\u76EE\u5F55\u3002");
      }
      if (run.retainedWorktrees?.some((old) => old.id !== worktree.id && !old.purgedAt && (overlaps(old.path) || overlaps(old.quarantinePath)))) {
        throw new ComparisonError("in-use", "\u5176\u4ED6\u5DE5\u4F5C\u53F0\u4ECD\u767B\u8BB0\u4E86\u6B64\u5DE5\u4F5C\u6811\u3002");
      }
      if (family.includes(run.sourceSessionId) || run.mainline && family.includes(run.mainline.sessionId) || run.routes.some((route) => !route.cleanedAt && family.includes(route.sessionId)) || run.id !== runId && family.some((sessionId) => runReferencesSession(run, sessionId))) {
        throw new ComparisonError("in-use", "\u539F\u4F1A\u8BDD\u4ECD\u662F\u5DE5\u4F5C\u53F0\u7684\u6D3B\u52A8\u7A97\u53E3\uFF0C\u8BF7\u5148\u6838\u5BF9\u7A97\u53E3\u5F15\u7528\u3002");
      }
    }
    if (Object.values(db.continuations).some((entry) => family.includes(entry.sessionId))) {
      throw new ComparisonError("in-use", "\u539F\u4F1A\u8BDD\u4ECD\u5728\u63A5\u7EED\u5DF2\u91C7\u7EB3\u7684\u7ED3\u679C\u3002");
    }
    if (db.projectWorktrees?.some((other) => other.id !== worktree.id && !other.purgedAt && (overlaps(other.path) || overlaps(other.quarantinePath)))) {
      throw new ComparisonError("in-use", "\u53E6\u4E00\u4E2A\u9879\u76EE\u8BB0\u5F55\u4ECD\u767B\u8BB0\u4E86\u6B64\u5DE5\u4F5C\u6811\u3002");
    }
    return sessions;
  }
  async restoreRetainedSessionArchives(runId, worktree) {
    if (!worktree.cleanupArchivedSessionIds?.length) return;
    await this.native.unarchiveCandidate({ ...this.retainedArchiveInput(runId, worktree), sessionIds: worktree.cleanupArchivedSessionIds });
  }
  updateRetainedWorktree(run, id, change) {
    const worktree = run.retainedWorktrees.find((old) => old.id === id);
    Object.assign(worktree, change);
    if (worktree.directoryReleased || !("quarantinePath" in change || "purgedAt" in change)) return;
    const route = run.routes.find((candidate) => candidate.id === worktree.routeId);
    for (const attempt of route?.priorAttempts ?? []) {
      if (attempt.sessionId === worktree.sessionId && attempt.cwd === worktree.cwd) {
        attempt.cleanedAt = worktree.quarantinePath || worktree.purgedAt ? attempt.cleanedAt ?? now() : void 0;
        attempt.purgedAt = worktree.purgedAt;
      }
    }
  }
  async inspectRetainedWorktree(run, worktree, item, save) {
    const update = async (change) => {
      if (save) await save(change);
      else await this.mutate(run.id, (saved) => this.updateRetainedWorktree(saved, worktree.id, change));
      Object.assign(worktree, change);
      item.quarantinePath = worktree.quarantinePath;
      item.purgedAt = worktree.purgedAt;
    };
    if (worktree.directDeleteIntent) await this.reconcileRetainedWorktreeDeletion(run, worktree, update);
    if (worktree.purgedAt) throw new Error("\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C\u4ECD\u53EF\u67E5\u770B\u3002");
    const target = this.retainedCleanupTarget(run, worktree);
    const validate = (preview2, quarantinePath) => {
      const path = quarantinePath ? join4(quarantinePath, basename3(worktree.path)) : worktree.path;
      if (preview2.worktreePath !== path || relative5(preview2.worktreePath, preview2.cwd) !== relative5(worktree.path, worktree.cwd)) {
        throw new Error("\u76EE\u5F55\u4E0E\u65E7\u5DE5\u4F5C\u6811\u8BB0\u5F55\u4E0D\u4E00\u81F4\u3002");
      }
    };
    if (worktree.quarantinePath && !await pathExists(worktree.allocation?.linked ? join4(worktree.quarantinePath, basename3(worktree.path)) : worktree.quarantinePath)) {
      if (worktree.purgeIntent && !await pathExists(worktree.path)) {
        const root = worktree.allocation?.linked?.repoRoot;
        const registered = root && await gitLine(root, ["worktree", "list", "--porcelain", "-z"]);
        if (!registered || !registered.split("\0").includes("worktree " + join4(worktree.quarantinePath, basename3(worktree.path)))) {
          await update({
            purgedAt: now(),
            purgedBranchCommit: worktree.purgeIntent.branchCommit,
            purgeIntent: void 0,
            cleanupArchivedSessionIds: void 0
          });
          throw new Error("\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C\u4ECD\u53EF\u67E5\u770B\u3002");
        }
      } else {
        validate(await target.inspect());
        await this.restoreRetainedSessionArchives(run.id, worktree);
        await update({ quarantinePath: void 0, purgeIntent: void 0, cleanupArchivedSessionIds: void 0 });
      }
    }
    if (!worktree.quarantinePath) {
      const found = await target.findQuarantine();
      if (found) {
        validate(found, found.quarantinePath);
        await update({ quarantinePath: found.quarantinePath, recyclePending: void 0 });
      }
    }
    const preview = await target.inspect(worktree.quarantinePath);
    validate(preview, worktree.quarantinePath);
    if (worktree.recyclePending && !worktree.quarantinePath) {
      await this.restoreRetainedSessionArchives(run.id, worktree);
      await update({ recyclePending: void 0, cleanupArchivedSessionIds: void 0 });
    }
    Object.assign(item, { bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint });
    await assertManagedRouteUnused(preview.wrapperPath);
    item.sessions = await this.assertRetainedWorktreeUnused(run.id, worktree, true);
    if (!worktree.quarantinePath) {
      item.canRemove = true;
      return preview;
    }
    const purgePending = "purgePending" in preview && preview.purgePending === true;
    if (purgePending) item.purgePending = true;
    const original = worktree.allocation?.linked ? worktree.path : dirname4(worktree.path);
    const occupied = await pathExists(original);
    item.canRestore = !purgePending && !occupied;
    const reopened = item.sessions.some((session) => !session.archived);
    item.canPurge = !preview.purgeBlockedReason && !reopened;
    item.reason = preview.purgeBlockedReason ?? (reopened ? "\u539F\u4F1A\u8BDD\u5DF2\u91CD\u65B0\u6253\u5F00\u3002\u8BF7\u5148\u6062\u590D\u76EE\u5F55\uFF0C\u6216\u5F52\u6863\u539F\u4F1A\u8BDD\u540E\u91CD\u8BD5\u3002" : purgePending ? "\u6C38\u4E45\u5220\u9664\u5C1A\u672A\u5B8C\u6210\uFF0C\u53EF\u4EE5\u7EE7\u7EED\u5220\u9664\u3002" : occupied ? "\u539F\u4F4D\u7F6E\u5DF2\u88AB\u5360\u7528\uFF0C\u8BF7\u817E\u51FA\u539F\u4F4D\u7F6E\u540E\u6062\u590D\u3002" : "\u5DF2\u79FB\u5165\u56DE\u6536\u533A\uFF0C\u53EF\u6062\u590D\u6216\u6C38\u4E45\u5220\u9664\u3002");
    return preview;
  }
  directRetainedTarget(run, worktree) {
    const { allocation, routeKey, snapshotId, cwd, path } = worktree;
    if (!routeKey || !allocation?.linked?.ready || allocation.path !== path) {
      throw new ComparisonError("bad-state", "\u65E0\u6CD5\u6838\u5B9E Git \u5DE5\u4F5C\u6811\u7684\u5206\u914D\u8BB0\u5F55\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
    }
    return { allocation, cwd, snapshotId: snapshotId ?? run.id, routeKey, protectSavedChanges: true };
  }
  async reconcileRetainedWorktreeDeletion(run, worktree, save) {
    const intent = worktree.directDeleteIntent;
    const { allocation } = this.directRetainedTarget(run, worktree);
    const clear = { directDeleteIntent: void 0, cleanupArchivedSessionIds: void 0 };
    if (await pathExists(worktree.path)) {
      await assertReservedNamedWorktree(allocation, worktree.path, true);
      await this.restoreRetainedSessionArchives(run.id, worktree);
      await save(clear);
      return;
    }
    if (await readComparisonRepositoryIdentity(allocation.linked.repoRoot) !== allocation.linked.repositoryIdentity || (await gitLine(allocation.linked.repoRoot, ["worktree", "list", "--porcelain", "-z"], { includeUserConfig: true })).split("\0").includes("worktree " + worktree.path)) {
      throw new ComparisonError("bad-state", "Git \u5C1A\u672A\u786E\u8BA4\u5DE5\u4F5C\u6811\u5DF2\u79FB\u9664\uFF0C\u8BF7\u6838\u5BF9\u76EE\u5F55\u3002");
    }
    await save({ ...clear, purgedAt: now(), purgedBranchCommit: intent.branchCommit, directDeleteFingerprint: intent.fingerprint });
  }
  async directRetainedProof(target, checkout, treeFingerprint, sessions) {
    const branch = await inspectLinkedWorktreeBranch(target.allocation, checkout);
    const fingerprint = createHash5("sha256").update(JSON.stringify(["delete", treeFingerprint, branch, sessions])).digest("hex");
    return { branch, fingerprint };
  }
  async assertDirectCheckoutUnregistered(path) {
    for (const project of await this.registeredProjects()) {
      if (project.path && within2(path, await realpath7(project.path).catch(() => project.path))) {
        throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u662F\u5BBF\u4E3B\u767B\u8BB0\u7684\u9879\u76EE\u76EE\u5F55\uFF0C\u4F1A\u4FDD\u7559\u3002");
      }
    }
  }
  async inspectDirectRetainedWorktree(run, worktree, item, save) {
    const allocation = worktree.allocation;
    if (this.host.directWorktreeCleanupOnly && allocation?.linked?.ready && !worktree.quarantinePath && !worktree.purgedAt && !worktree.directDeleteIntent && !worktree.recyclePending && !worktree.cleanupArchivedSessionIds && await this.previewRecordedGitCheckout(allocation.linked.repoRoot, worktree.path, item, allocation)) return;
    const preview = await this.inspectRetainedWorktree(run, worktree, item, save);
    if (worktree.quarantinePath) return;
    item.canRemove = false;
    item.fingerprint = void 0;
    if (preview.dirty) throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\u6216\u672C\u5730\u6587\u4EF6\uFF0C\u4F1A\u4FDD\u7559\u3002");
    if (preview.purgeBlockedReason) throw new ComparisonError("in-use", preview.purgeBlockedReason);
    const target = this.directRetainedTarget(run, worktree);
    await this.assertDirectCheckoutUnregistered(worktree.path);
    const proof = await this.directRetainedProof(target, preview.worktreePath, preview.fingerprint, item.sessions);
    item.branch = target.allocation.branch;
    item.fingerprint = proof.fingerprint;
    item.canRemove = true;
  }
  async deleteDirectRetainedWorktree(run, worktree, item, save) {
    if (worktree.quarantinePath || worktree.directDeleteIntent || worktree.purgedAt) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    const target = this.directRetainedTarget(run, worktree);
    if (this.host.directWorktreeCleanupOnly && target.allocation.linked?.ready) {
      const allocation = target.allocation;
      const cwd = target.allocation.linked.repoRoot;
      const checkoutId = gitCleanupId(worktree.path);
      await this.deleteGitProjectCheckout(cwd, checkoutId, item.fingerprint, void 0, async (proof) => {
        this.assertCheckoutAllocation(proof, await readWorktreeRepositoryEvidence(proof.repository), allocation);
      });
      await save({ purgedAt: now(), directoryReleased: true, directDeleteFingerprint: item.fingerprint });
      return;
    }
    const tree = await inspectLinkedRoute(target);
    await this.assertDirectCheckoutUnregistered(worktree.path);
    const sessions = await this.assertRetainedWorktreeUnused(run.id, worktree, true);
    const { branch, fingerprint } = await this.directRetainedProof(target, tree.worktreePath, tree.fingerprint, sessions);
    if (tree.purgeBlockedReason || !item.canRemove || fingerprint !== item.fingerprint) {
      throw new ComparisonError("stale-preview", tree.purgeBlockedReason ?? "\u76EE\u5F55\u6216\u4F1A\u8BDD\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    const sessionIds = sessions.map((session) => session.sessionId);
    const toArchive = sessions.filter((session) => !session.archived).map((session) => session.sessionId);
    const branchCommit = target.allocation.createdBranch === target.allocation.branch ? branch.commit : void 0;
    const update = async (change) => {
      await save(change);
      Object.assign(worktree, change);
    };
    await update({ directDeleteIntent: { fingerprint, branchCommit }, cleanupArchivedSessionIds: toArchive });
    try {
      if (toArchive.length) {
        const receipt = await this.native.archiveCandidate({ ...this.retainedArchiveInput(run.id, worktree), expectedSessionIds: sessionIds });
        if (!isDeepStrictEqual([...receipt.archivedSessionIds].sort(), [...toArchive].sort())) {
          await update({ cleanupArchivedSessionIds: toArchive.filter((id) => receipt.archivedSessionIds.includes(id)) });
          throw new ComparisonError("stale-preview", "\u5BBF\u4E3B\u5F52\u6863\u7684\u4F1A\u8BDD\u4E0E\u9884\u89C8\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        }
      }
      await removeLinkedRoute(target, { expectedFingerprint: tree.fingerprint, beforeWrite: async (preview) => {
        await this.assertDirectCheckoutUnregistered(worktree.path);
        const confirmed = await this.assertRetainedWorktreeUnused(run.id, worktree);
        const current = await inspectLinkedWorktreeBranch(target.allocation, preview.worktreePath);
        if (!isDeepStrictEqual(confirmed.map((session) => session.sessionId), sessionIds) || !isDeepStrictEqual(current, branch)) {
          throw new ComparisonError("stale-preview", "\u5206\u652F\u6216\u4F1A\u8BDD\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        }
      } });
    } catch (error) {
      await this.reconcileRetainedWorktreeDeletion(run, worktree, update).catch(() => void 0);
      if (!worktree.purgedAt) throw error;
      return;
    }
    await update({
      purgedAt: now(),
      purgedBranchCommit: branchCommit,
      directDeleteFingerprint: fingerprint,
      directDeleteIntent: void 0,
      cleanupArchivedSessionIds: void 0
    });
  }
  async detachedCleanupBranch(run, route, path) {
    const allocation = route.allocatedWorktree;
    if (!allocation?.linked?.ready) throw new ComparisonError("in-use", "\u65E0\u6CD5\u6838\u5BF9\u53D7\u7BA1\u5206\u652F\uFF0C\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\u3002");
    const branch = await inspectLinkedBranch(allocation, path, run.mergeTarget?.branch);
    return { allocation, branch, fingerprint: createHash5("sha256").update(JSON.stringify(branch)).digest("hex") };
  }
  async assertManagedBranchUnused(allocation, excluded) {
    const db = await this.store.read();
    const used = db.runs.some((other) => other.mergeTarget?.branch === allocation.branch && other.mergeTarget.repositoryIdentity === allocation.linked.repositoryIdentity || other.routes.some((candidate) => candidate.id !== excluded.routeId && candidate.allocatedWorktree?.branch === allocation.branch && candidate.allocatedWorktree.linked?.repositoryIdentity === allocation.linked.repositoryIdentity) || other.retainedWorktrees?.some((worktree) => worktree.id !== excluded.worktreeId && !worktree.purgedAt && worktree.allocation?.branch === allocation.branch && worktree.allocation.linked?.repositoryIdentity === allocation.linked.repositoryIdentity)) || db.projectWorktrees?.some((worktree) => worktree.id !== excluded.worktreeId && !worktree.purgedAt && worktree.allocation?.branch === allocation.branch && worktree.allocation.linked?.repositoryIdentity === allocation.linked.repositoryIdentity);
    if (used) throw new ComparisonError("in-use", "\u5206\u652F\u4ECD\u88AB\u5176\u4ED6\u5DE5\u4F5C\u53F0\u4F7F\u7528\uFF0C\u4F1A\u4FDD\u7559\u3002");
  }
  async assertDetachedBranchUnused(route) {
    const allocation = route.allocatedWorktree;
    if (allocation.createdBranch !== allocation.branch) throw new ComparisonError("in-use", "\u65E0\u6CD5\u6838\u5B9E\u5206\u652F\u7684\u521B\u5EFA\u8BB0\u5F55\uFF0C\u4F1A\u4FDD\u7559\u6B64\u5206\u652F\u3002");
    await this.assertManagedBranchUnused(allocation, { routeId: route.id });
  }
  liveDirectCleanupTarget(run, route) {
    this.cleanupTarget(run, route);
    const allocation = route.allocatedWorktree;
    if (!route.cwd || !allocation?.linked?.ready || route.workspace && route.workspace.mode !== "create") {
      throw new ComparisonError("bad-state", "\u53EA\u80FD\u5220\u9664\u7531\u5DE5\u4F5C\u53F0\u521B\u5EFA\u4E14\u80FD\u591F\u6838\u5B9E\u5F52\u5C5E\u7684 Git \u5DE5\u4F5C\u6811\u3002");
    }
    return {
      allocation,
      snapshotId: storedSnapshotId(route.workspaceSnapshot) ?? run.snapshotId ?? run.id,
      routeKey: `${route.id}-${route.attempt}`,
      cwd: route.cwd,
      protectSavedChanges: true
    };
  }
  assertDirectCleanupArchive(run, project) {
    if (run.workbenchArchiveRollback || run.workbenchDeletion) {
      throw new ComparisonError("busy", "\u7EC4\u5408\u7684\u5F52\u6863\u3001\u6062\u590D\u6216\u5220\u9664\u5C1A\u672A\u5B8C\u6210\uFF0C\u5DE5\u4F5C\u6811\u6682\u65F6\u4FDD\u7559\u3002");
    }
    if (run.archivedAt && !project) {
      throw new ComparisonError("busy", "\u7EC4\u5408\u5DF2\u5F52\u6863\u3002\u53EF\u4ECE\u9879\u76EE\u7684\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u7BA1\u7406\u5DF2\u79FB\u51FA\u7684\u5DE5\u4F5C\u6811\u3002");
    }
  }
  async assertDirectRouteUnused(runId, route, archived, detached, merged = false) {
    const db = await this.store.readMetadata();
    const path = route.repoRoot;
    const overlaps = (directory2) => directory2 && (within2(path, directory2) || within2(directory2, path));
    this.assertDirectCleanupArchive(db.runs.find((run) => run.id === runId), detached === "project");
    if (db.runs.some((run) => this.overlapsRunDirectory(run, path) || run.routes.some((other) => !(run.id === runId && other.id === route.id) && !other.purgedAt && [
      other.cwd,
      other.repoRoot,
      other.allocatedWorktree?.path,
      other.quarantinePath,
      other.pendingWorkspace?.allocated?.path,
      other.workspaceTransition?.allocated?.path,
      other.workspaceTransition?.destinationCwd,
      other.implementationPreparation?.allocated?.path
    ].some(overlaps)) || run.retainedWorktrees?.some((old) => !old.purgedAt && [old.path, old.quarantinePath].some(overlaps))) || db.projectWorktrees?.some((old) => !old.purgedAt && [old.path, old.quarantinePath].some(overlaps))) {
      throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u4ECD\u88AB\u5176\u4ED6\u7A97\u53E3\u3001\u76EE\u5F55\u6216\u9879\u76EE\u8BB0\u5F55\u5F15\u7528\uFF0C\u4F1A\u4FDD\u7559\u3002");
    }
    await this.assertDirectCheckoutUnregistered(path);
    const sessions = await this.assertCleanupSafe(runId, route.id, archived, false, void 0, detached, merged);
    if (sessions.some((session) => this.broadcastAdmissionPending(session.sessionId) || db.runs.some((run) => run.id !== runId && runReferencesSession(run, session.sessionId)))) {
      throw new ComparisonError("in-use", "\u5176\u4ED6\u5DE5\u4F5C\u53F0\u4ECD\u5F15\u7528\u8FD9\u4E9B\u4F1A\u8BDD\uFF0C\u6216\u4F1A\u8BDD\u6B63\u5728\u6392\u961F\u3002");
    }
    return sessions;
  }
  async inspectDirectCleanupRoute(run, route, item, proofs, detached, merged = false) {
    if (route.cleanedAt) throw new ComparisonError("bad-state", "\u6B64\u524D\u7684\u6E05\u7406\u5C1A\u5F85\u6838\u5BF9\uFF0C\u8BF7\u4FDD\u7559\u76EE\u5F55\u3002");
    const target = this.liveDirectCleanupTarget(run, route);
    const working = await inspectLinkedRoute(target);
    Object.assign(item, { bytes: working.bytes, files: working.files, dirty: working.dirty, branch: target.allocation.branch });
    if (working.dirty) throw new ComparisonError("in-use", "\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\u6216\u672C\u5730\u6587\u4EF6\uFF0C\u4F1A\u4FDD\u7559\u3002");
    if (working.purgeBlockedReason) throw new ComparisonError("in-use", working.purgeBlockedReason);
    const { allocation } = target;
    const branch = await inspectLinkedWorktreeBranch(allocation, working.worktreePath);
    await this.assertManagedBranchUnused(allocation, { routeId: route.id });
    await assertManagedRouteUnused(working.wrapperPath);
    item.sessions = await this.assertDirectRouteUnused(run.id, route, false, detached, merged);
    const branchCommit = allocation.createdBranch === allocation.branch ? branch.commit : void 0;
    proofs.set(route.id, { worktree: working.fingerprint, branch, branchCommit });
    item.fingerprint = createHash5("sha256").update(JSON.stringify([
      "delete-worktree",
      run.id,
      route.id,
      working.fingerprint,
      branch,
      item.sessions
    ])).digest("hex");
    item.canRemove = true;
  }
  async buildCleanupPreview(id, worktreeId, scope, direct) {
    const read = () => direct ? this.readRunMetadata(id) : this.read(id);
    const view = direct ? "workbench" : void 0;
    let run = await read();
    if (scope && (!run.nativeWorkbench || [...scope.routeIds].some((routeId) => !run.routes.some((route) => route.id === routeId)))) {
      throw new ComparisonError("bad-state", "\u6240\u9009\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
    const items = [];
    for (let route of worktreeId ? [] : run.routes) {
      if (scope ? !scope.routeIds.has(route.id) : !direct && route.detachedAt && !route.quarantinePath && !route.detachedCleanupFingerprint) continue;
      if (direct?.selected && !direct.selected.has(directCleanupKey({ routeId: route.id }))) continue;
      if (direct && route.directDeleteIntent && (!direct.project || route.detachedAt && !run.workbenchArchiveRollback && !run.workbenchDeletion)) {
        await this.reconcileDirectDelete(id, route.id).catch(() => void 0);
        run = await read();
        route = run.routes.find((candidate) => candidate.id === route.id);
      }
      const item = {
        routeId: route.id,
        sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? "",
        bytes: 0,
        files: 0,
        dirty: false,
        canRemove: false,
        quarantinePath: route.quarantinePath,
        purgedAt: route.purgedAt,
        canRestore: false,
        canPurge: false
      };
      if (scope || route.detachedCleanupFingerprint) item.branch = route.allocatedWorktree?.branch ?? route.branch;
      try {
        if (route.purgedAt) throw new Error(route.cleanupBranchNotice ?? "\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C\u4ECD\u53EF\u67E5\u770B\u3002");
        if (direct?.project && !route.quarantinePath) {
          if (!route.detachedAt) throw new ComparisonError("bad-state", "\u5DE5\u4F5C\u6811\u4ECD\u5728\u7EC4\u5408\u4E2D\uFF0C\u4F1A\u4FDD\u7559\u3002");
          this.assertDirectCleanupArchive(run, true);
        }
        const detached = direct?.project ? "project" : scope || route.detachedAt ? "preview" : void 0;
        if (route.directDeleteIntent) throw new Error("\u4E0A\u6B21\u5220\u9664\u7684\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u8BF7\u5148\u5237\u65B0\u5DE5\u4F5C\u53F0\u3002");
        if (direct && this.host.directWorktreeCleanupOnly && run.nativeWorkbench && !route.quarantinePath && !route.cleanupArchivedSessionIds && !route.cleanedAt && route.repoRoot) {
          this.assertDirectCleanupArchive(run, direct.project);
          if (route.releasedWorktree) throw new Error("\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u5220\u9664\uFF0C\u7EE7\u7EED\u4F1A\u8BDD\u65F6\u53EF\u4EE5\u91CD\u5EFA\u3002");
          if (isNativeMainline(run, route)) throw new Error("\u539F\u9879\u76EE\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
          if (await this.previewRecordedGitCheckout(run.sourceCwd, route.repoRoot, item)) {
            direct.git?.add(route.id);
            items.push(item);
            continue;
          }
        }
        const target = this.cleanupTarget(run, route);
        const quarantinedWorktree = route.quarantinePath && (route.allocatedWorktree?.linked ? join4(route.quarantinePath, basename3(route.repoRoot)) : route.quarantinePath);
        if (route.purgeIntent && route.quarantinePath === route.purgeIntent.quarantinePath) {
          const missing = await lstat5(quarantinedWorktree).then(() => false, (error) => {
            if (error.code === "ENOENT") return true;
            throw error;
          });
          const originalMissing = await lstat5(route.repoRoot).then(() => false, (error) => {
            if (error.code === "ENOENT") return true;
            throw error;
          });
          if (missing && originalMissing) {
            const purgedAt = now();
            const branch = route.purgeIntent.deleteBranch;
            const linked = route.allocatedWorktree?.linked;
            let cleanupBranchNotice;
            if (branch && linked) {
              const retained = await (async () => {
                if (await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) return void 0;
                const ref = "refs/heads/" + branch;
                const refs = await gitLine(linked.repoRoot, ["for-each-ref", "--format=%(refname)", "--", ref]);
                return refs.split("\n").includes(ref);
              })().catch(() => void 0);
              cleanupBranchNotice = retained === void 0 ? `\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\u3002\u65E0\u6CD5\u6838\u5BF9\u5206\u652F ${branch} \u7684\u72B6\u6001\u3002` : retained ? `\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5206\u652F ${branch} \u4ECD\u4FDD\u7559\u3002` : `\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5206\u652F ${branch} \u5DF2\u4E0D\u5B58\u5728\u3002`;
            }
            await this.mutate(id, (value) => {
              const saved = value.routes.find((candidate) => candidate.id === route.id);
              saved.purgedAt = purgedAt;
              saved.purgedBranchCommit = branch ? void 0 : route.purgeIntent?.branchCommit;
              saved.purgeIntent = void 0;
              saved.cleanupBranchNotice = cleanupBranchNotice;
            }, false, view);
            item.purgedAt = purgedAt;
            throw new Error(cleanupBranchNotice ?? "\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C\u4ECD\u53EF\u67E5\u770B\u3002");
          }
        }
        if (quarantinedWorktree && !await lstat5(quarantinedWorktree).then(() => true, (error) => {
          if (error.code === "ENOENT") return false;
          throw error;
        })) {
          const restored = await target.inspect();
          if (restored.cwd !== route.cwd || restored.worktreePath !== route.repoRoot) throw new Error("\u6062\u590D\u76EE\u5F55\u4E0E\u7A97\u53E3\u8BB0\u5F55\u4E0D\u4E00\u81F4\u3002");
          await this.native.unarchiveCandidate({ sessionId: route.sessionId, cwd: route.cwd, runId: id, sessionIds: route.cleanupArchivedSessionIds });
          run = await this.mutate(id, (value) => {
            const saved = value.routes.find((candidate) => candidate.id === route.id);
            saved.cleanedAt = void 0;
            saved.quarantinePath = void 0;
            saved.purgeIntent = void 0;
            saved.cleanupArchivedSessionIds = void 0;
            saved.detachedCleanupFingerprint = void 0;
          }, false, view);
          route.cleanedAt = void 0;
          route.quarantinePath = void 0;
          item.quarantinePath = void 0;
          route.detachedCleanupFingerprint = void 0;
        }
        if (!route.quarantinePath && (!scope || route.detachedAt)) {
          const recovered = await target.findQuarantine();
          if (recovered) {
            run = await this.mutate(id, (value) => {
              const saved = value.routes.find((candidate) => candidate.id === route.id);
              saved.cleanedAt = saved.cleanedAt ?? now();
              saved.quarantinePath = recovered.quarantinePath;
            }, false, view);
            route.cleanedAt = run.routes.find((candidate) => candidate.id === route.id).cleanedAt;
            route.quarantinePath = recovered.quarantinePath;
            item.quarantinePath = recovered.quarantinePath;
          }
        }
        if (direct && !route.quarantinePath && !route.cleanupArchivedSessionIds) {
          await this.inspectDirectCleanupRoute(run, route, item, direct.proofs, detached);
          items.push(item);
          continue;
        }
        const preview = await target.inspect(route.quarantinePath);
        Object.assign(item, { bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint });
        const purgePending = "purgePending" in preview && preview.purgePending === true;
        if (purgePending) item.purgePending = true;
        if (preview.worktreePath !== (route.quarantinePath ? join4(route.quarantinePath, basename3(route.repoRoot)) : route.repoRoot) || relative5(preview.worktreePath, preview.cwd) !== relative5(route.repoRoot, route.cwd)) throw new Error("\u76EE\u5F55\u4E0E\u7A97\u53E3\u8BB0\u5F55\u4E0D\u4E00\u81F4\u3002");
        if (!route.quarantinePath && route.cleanupArchivedSessionIds) {
          if (scope && !route.detachedAt) throw new Error("\u4E0A\u6B21\u56DE\u6536\u7684\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u8BF7\u5148\u5237\u65B0\u5DE5\u4F5C\u53F0\u3002");
          await this.native.unarchiveCandidate({ sessionId: route.sessionId, cwd: route.cwd, runId: id, sessionIds: route.cleanupArchivedSessionIds });
          run = await this.mutate(id, (value) => {
            const saved = value.routes.find((candidate) => candidate.id === route.id);
            saved.cleanupArchivedSessionIds = void 0;
            saved.detachedCleanupFingerprint = void 0;
          }, false, view);
          route.cleanupArchivedSessionIds = void 0;
          route.detachedCleanupFingerprint = void 0;
        }
        await assertManagedRouteUnused(preview.wrapperPath);
        if (route.cleanedAt) {
          item.sessions = await this.assertCleanupSafe(id, route.id, true, true);
          item.canRestore = !purgePending;
          await this.assertCleanupSafe(id, route.id, true, false, void 0, route.detachedCleanupFingerprint ? "apply" : void 0);
          const blocked = "purgeBlockedReason" in preview && typeof preview.purgeBlockedReason === "string" ? preview.purgeBlockedReason : void 0;
          item.reason = blocked ?? (purgePending ? "\u6C38\u4E45\u5220\u9664\u5C1A\u672A\u5B8C\u6210\uFF0C\u53EF\u4EE5\u7EE7\u7EED\u5220\u9664\u3002" : "\u5DF2\u79FB\u5165\u56DE\u6536\u533A\uFF0C\u53EF\u6062\u590D\u6216\u6C38\u4E45\u5220\u9664\u3002");
          item.canPurge = !blocked;
          if (item.canPurge && route.detachedCleanupFingerprint) {
            try {
              const { branch, fingerprint } = await this.detachedCleanupBranch(run, route, preview.worktreePath);
              if (!branch.retainedRef) throw new Error("\u65E0\u6CD5\u6838\u5BF9\u53EF\u4FDD\u7559\u63D0\u4EA4\u7684\u672C\u5730\u5206\u652F\u3002");
              await this.assertDetachedBranchUnused(route);
              item.canDeleteBranch = true;
              item.branchFingerprint = fingerprint;
            } catch (error) {
              item.branchReason = message(error);
            }
          }
        } else if (direct) {
          await this.inspectDirectCleanupRoute(run, route, item, direct.proofs, detached);
        } else if (scope) {
          if (preview.dirty) throw new Error("\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\u6216\u672C\u5730\u6587\u4EF6\uFF0C\u4F1A\u4FDD\u7559\u3002");
          if ("purgeBlockedReason" in preview && preview.purgeBlockedReason) throw new Error(String(preview.purgeBlockedReason));
          const branch = await this.detachedCleanupBranch(run, route, preview.worktreePath);
          item.sessions = await this.assertCleanupSafe(id, route.id, false, false, void 0, "preview");
          scope.proof?.set(route.id, { worktree: preview.fingerprint, branch: branch.fingerprint });
          item.fingerprint = createHash5("sha256").update(JSON.stringify([id, route.id, preview.fingerprint, branch.fingerprint, item.sessions])).digest("hex");
          item.canRemove = true;
        } else {
          if (!route.detachedAt) {
            item.sessions = await this.assertCleanupSafe(id, route.id);
            item.canRemove = true;
          }
        }
      } catch (error) {
        item.reason = message(error);
      }
      items.push(item);
    }
    if (scope) return { items, fingerprint: createHash5("sha256").update(JSON.stringify([id, items])).digest("hex") };
    run = await this.upgradePreviousWorktrees(run);
    for (const worktree of run.retainedWorktrees ?? []) {
      if (worktreeId && worktree.id !== worktreeId) continue;
      if (direct?.selected && !direct.selected.has(directCleanupKey({ routeId: worktree.routeId, worktreeId: worktree.id }))) continue;
      const item = {
        worktreeId: worktree.id,
        routeId: worktree.routeId,
        sessionId: worktree.sessionId,
        title: worktree.title,
        generatedTitle: worktree.generatedTitle,
        path: worktree.path,
        bytes: 0,
        files: 0,
        dirty: false,
        canRemove: false,
        quarantinePath: worktree.quarantinePath,
        purgedAt: worktree.purgedAt
      };
      try {
        if (direct) {
          if (!worktree.quarantinePath && !worktree.purgedAt) this.assertDirectCleanupArchive(run, direct.project);
          await this.inspectDirectRetainedWorktree(
            run,
            worktree,
            item,
            (change) => this.mutate(id, (saved) => this.updateRetainedWorktree(saved, worktree.id, change), false, view)
          );
        } else await this.inspectRetainedWorktree(run, worktree, item);
      } catch (error) {
        item.reason = message(error);
      }
      items.push(item);
    }
    const seen = /* @__PURE__ */ new Set();
    for (const route of worktreeId || direct?.selected ? [] : run.routes) {
      for (const previous of route.previousManagedWorktrees ?? []) {
        if (seen.has(previous) || run.routes.some((candidate) => candidate.repoRoot === previous) || !await pathExists(previous)) continue;
        seen.add(previous);
        items.push({
          routeId: route.id,
          sessionId: route.sessionId,
          title: `${route.title} \xB7 \u65E7\u5DE5\u4F5C\u6811`,
          path: previous,
          generatedTitle: { suffix: "old-worktree", base: route.generatedTitle },
          bytes: 0,
          files: 0,
          dirty: false,
          canRemove: false,
          reason: "\u65E7\u8BB0\u5F55\u53EA\u6709\u8DEF\u5F84\uFF0C\u65E0\u6CD5\u9A8C\u8BC1\u5DE5\u4F5C\u6811\u5F52\u5C5E\u3002\u8BF7\u5728\u539F\u4F4D\u7F6E\u6838\u5BF9\u76EE\u5F55\u3002"
        });
      }
    }
    if (worktreeId && !items.length) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u68F5\u65E7\u5DE5\u4F5C\u6811\u3002", 404);
    return {
      items,
      ...worktreeId ? { worktreeId } : {},
      fingerprint: createHash5("sha256").update(JSON.stringify([id, worktreeId, items])).digest("hex")
    };
  }
  async cleanupDetached(id, selected, requested) {
    const routeIds = this.detachedCleanupIds(selected);
    if (!Array.isArray(requested) || requested.length !== routeIds.size || requested.some((item) => !item || typeof item !== "object" || !routeIds.has(item.routeId) || typeof item.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(item.fingerprint)) || new Set(requested.map((item) => item.routeId)).size !== routeIds.size) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u5E76\u6838\u5BF9\u672C\u6B21\u8981\u56DE\u6536\u7684\u5DE5\u4F5C\u6811\u3002");
    }
    const approved = new Map(requested.map((item) => [item.routeId, item.fingerprint]));
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      const run = await this.read(id);
      if ([...routeIds].some((routeId) => !run.routes.find((route) => route.id === routeId)?.detachedAt)) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u5C06\u6240\u9009\u7A97\u53E3\u79FB\u51FA\u7EC4\u5408\u3002");
      }
      const worktreeProofs = /* @__PURE__ */ new Map();
      const preview = await this.buildCleanupPreview(id, void 0, { routeIds, proof: worktreeProofs });
      const checked = await this.read(id);
      const pending = preview.items.filter((item) => {
        const route = checked.routes.find((candidate) => candidate.id === item.routeId);
        return !(route.detachedCleanupFingerprint === approved.get(item.routeId) && route.quarantinePath && !route.purgedAt);
      });
      const changed = pending.find((item) => !item.canRemove || item.fingerprint !== approved.get(item.routeId) || !worktreeProofs.has(item.routeId));
      if (changed) throw new ComparisonError("stale-preview", changed.reason ?? "\u76EE\u5F55\u6216\u4EFB\u52A1\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      for (const item of pending) await this.recycleRoute(id, item, worktreeProofs.get(item.routeId));
      return this.read(id);
    }));
  }
  async deleteDirectCleanup(id, requested, selected, project = false) {
    const routeIds = selected === void 0 ? void 0 : this.detachedCleanupIds(selected);
    if (!Array.isArray(requested) || !requested.length) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u8981\u6C38\u4E45\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u3002");
    }
    const approvals = /* @__PURE__ */ new Map();
    for (const item of requested) {
      if (!item || typeof item !== "object" || typeof item.routeId !== "string" || !item.routeId || item.worktreeId !== void 0 && (typeof item.worktreeId !== "string" || !item.worktreeId) || routeIds && (item.worktreeId || !routeIds.has(item.routeId)) || typeof item.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(item.fingerprint)) {
        throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u5E76\u6838\u5BF9\u672C\u6B21\u8981\u6C38\u4E45\u5220\u9664\u7684\u5DE5\u4F5C\u6811\u3002");
      }
      const key = directCleanupKey(item);
      if (approvals.has(key)) throw new ComparisonError("bad-request", "\u540C\u4E00\u5DE5\u4F5C\u6811\u53EA\u80FD\u9009\u62E9\u4E00\u6B21\u3002");
      approvals.set(key, item);
    }
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      const run = await this.readRunMetadata(id);
      if (routeIds && [...routeIds].some((routeId) => !run.routes.find((route) => route.id === routeId)?.detachedAt)) {
        throw new ComparisonError("bad-state", "\u8BF7\u5148\u5C06\u6240\u9009\u7A97\u53E3\u79FB\u51FA\u7EC4\u5408\u3002");
      }
      const proofs = /* @__PURE__ */ new Map();
      const git = /* @__PURE__ */ new Set();
      const { items } = await this.buildCleanupPreview(
        id,
        void 0,
        routeIds && { routeIds },
        { proofs, git, selected: new Set(approvals.keys()), project }
      );
      const latest = await this.readRunMetadata(id);
      const pending = [];
      for (const [key, approval] of approvals) {
        const record = approval.worktreeId ? latest.retainedWorktrees?.find((old) => old.id === approval.worktreeId && old.routeId === approval.routeId) : latest.routes.find((route2) => route2.id === approval.routeId);
        if (record?.purgedAt && record.directDeleteFingerprint === approval.fingerprint) continue;
        const route = !approval.worktreeId && latest.routes.find((candidate) => candidate.id === approval.routeId);
        if (route && route.releasedWorktree?.fingerprint === approval.fingerprint && !route.releasedWorktree.pending) continue;
        const item = items.find((candidate) => directCleanupKey(candidate) === key);
        if (!item?.canRemove || item.fingerprint !== approval.fingerprint || !item.worktreeId && !proofs.has(item.routeId) && !git.has(item.routeId)) {
          throw new ComparisonError("stale-preview", item?.reason ?? "\u5DE5\u4F5C\u6811\u6216\u4F1A\u8BDD\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
        pending.push(item);
      }
      for (const item of pending) {
        const current = await this.readRunMetadata(id);
        if (item.worktreeId) {
          this.assertDirectCleanupArchive(current, project);
          const old = current.retainedWorktrees.find((worktree) => worktree.id === item.worktreeId);
          await this.deleteDirectRetainedWorktree(
            current,
            old,
            item,
            (change) => this.mutate(id, (saved) => this.updateRetainedWorktree(saved, old.id, change), false, "workbench")
          );
        } else if (git.has(item.routeId)) {
          await this.deleteGitProjectCheckout(current.sourceCwd, gitCleanupId(item.path), item.fingerprint);
        } else {
          await this.deleteDirectCleanupRoute(current, item, proofs.get(item.routeId), project);
        }
      }
      return this.read(id, void 0, false);
    }));
  }
  async deleteDirectCleanupRoute(run, item, proof, project = false, verifyMerged) {
    const route = run.routes.find((candidate) => candidate.id === item.routeId);
    const target = this.liveDirectCleanupTarget(run, route);
    const detached = project ? "project" : route.detachedAt ? "apply" : void 0;
    const sessions = await this.assertDirectRouteUnused(run.id, route, false, detached, Boolean(verifyMerged));
    if (!isDeepStrictEqual(sessions, item.sessions)) {
      throw new ComparisonError("stale-preview", "\u5B50\u4F1A\u8BDD\u6216\u5F52\u6863\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
    }
    const sessionIds = sessions.map((session) => session.sessionId);
    const toArchive = sessions.filter((session) => !session.archived).map((session) => session.sessionId);
    const archive = { sessionId: route.sessionId, cwd: target.cwd, runId: run.id };
    const save = (change) => this.mutate(run.id, (saved) => {
      Object.assign(saved.routes.find((candidate) => candidate.id === route.id), change);
    }, false, "workbench");
    await save({ cleanupArchivedSessionIds: toArchive, directDeleteIntent: {
      path: target.allocation.path,
      fingerprint: item.fingerprint,
      branchCommit: proof.branchCommit
    } });
    try {
      if (toArchive.length) {
        const { archivedSessionIds } = await this.native.archiveCandidate({ ...archive, expectedSessionIds: sessionIds });
        if (!isDeepStrictEqual([...archivedSessionIds].sort(), [...toArchive].sort())) {
          await save({ cleanupArchivedSessionIds: toArchive.filter((sessionId) => archivedSessionIds.includes(sessionId)) });
          throw new ComparisonError("stale-preview", "\u5BBF\u4E3B\u5F52\u6863\u7684\u4F1A\u8BDD\u4E0E\u9884\u89C8\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
      }
      await removeLinkedRoute(target, { expectedFingerprint: proof.worktree, beforeWrite: async (working) => {
        const final = await this.assertDirectRouteUnused(run.id, route, true, detached, Boolean(verifyMerged));
        const branch = await inspectLinkedWorktreeBranch(target.allocation, working.worktreePath);
        if (!isDeepStrictEqual(final.map((session) => session.sessionId), sessionIds) || !isDeepStrictEqual(branch, proof.branch)) {
          throw new ComparisonError("stale-preview", "\u5B50\u4F1A\u8BDD\u6216\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
        await this.assertManagedBranchUnused(target.allocation, { routeId: route.id });
        await verifyMerged?.(working.worktreePath);
      } });
      await this.finishDirectDelete(run.id, route.id);
    } catch (error) {
      await this.reconcileDirectDelete(run.id, route.id).catch(() => void 0);
      const saved = (await this.readRunMetadata(run.id)).routes.find((candidate) => candidate.id === route.id);
      if (saved?.directDeleteFingerprint !== item.fingerprint || !saved?.purgedAt) throw error;
    }
  }
  async recycleRoute(id, item, detachedProof) {
    const run = await this.read(id);
    const route = run.routes.find((value) => value.id === item.routeId);
    const detached = detachedProof ? "apply" : void 0;
    const sessions = await this.assertCleanupSafe(id, route.id, false, false, void 0, detached);
    if (!isDeepStrictEqual(sessions, item.sessions)) throw new ComparisonError("stale-preview", "\u5B50\u4F1A\u8BDD\u6216\u5F52\u6863\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    const sessionIds = sessions.map((session) => session.sessionId);
    const archivedSessionIds = [.../* @__PURE__ */ new Set([...route.cleanupArchivedSessionIds ?? [], ...sessions.filter((session) => !session.archived).map((session) => session.sessionId)])];
    const target = this.cleanupTarget(run, route);
    const update = (attributes) => this.mutate(id, (value) => {
      Object.assign(value.routes.find((candidate) => candidate.id === route.id), attributes);
    });
    await update({
      cleanupArchivedSessionIds: archivedSessionIds,
      ...detached ? { detachedCleanupFingerprint: item.fingerprint } : {}
    });
    let moved = false;
    let archiveInverse = archivedSessionIds;
    try {
      const receipt = await this.native.archiveCandidate({
        sessionId: route.sessionId,
        cwd: route.cwd,
        runId: id,
        ...detached ? { expectedSessionIds: sessionIds } : {}
      });
      if (detached && !isDeepStrictEqual([...receipt.archivedSessionIds].sort(), [...archivedSessionIds].sort())) {
        archiveInverse = archivedSessionIds.filter((sessionId) => receipt.archivedSessionIds.includes(sessionId));
        await update({ cleanupArchivedSessionIds: archiveInverse });
        throw new ComparisonError("stale-preview", "\u5BBF\u4E3B\u5F52\u6863\u7684\u4F1A\u8BDD\u4E0E\u9884\u89C8\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      }
      const result = await target.recycle({
        expectedFingerprint: detachedProof?.worktree ?? item.fingerprint,
        beforeWrite: async (preview) => {
          const final = await this.assertCleanupSafe(id, route.id, true, false, void 0, detached);
          if (!isDeepStrictEqual(final.map((session) => session.sessionId), sessionIds)) {
            throw new ComparisonError("stale-preview", "\u5B50\u4F1A\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
          }
          if (detachedProof && (await this.detachedCleanupBranch(run, route, preview.worktreePath)).fingerprint !== detachedProof.branch) {
            throw new ComparisonError("stale-preview", "\u4E3B\u7EBF\u6216\u5DE5\u4F5C\u6811\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
          }
        }
      });
      moved = true;
      await update({ cleanedAt: now(), quarantinePath: result.quarantinePath });
    } catch (error) {
      if (!moved && (!detached || await pathExists(route.repoRoot).catch(() => false))) {
        try {
          await this.native.unarchiveCandidate({ sessionId: route.sessionId, cwd: route.cwd, runId: id, sessionIds: archiveInverse });
          await update({ cleanupArchivedSessionIds: void 0, detachedCleanupFingerprint: void 0 });
        } catch {
        }
      }
      throw error;
    }
  }
  async recycleRetainedWorktree(id, old, item, save) {
    const target = this.retainedCleanupTarget({ id }, old);
    const sessions = await this.assertRetainedWorktreeUnused(id, old, true);
    if (!isDeepStrictEqual(sessions, item.sessions)) {
      throw new ComparisonError("stale-preview", "\u539F\u4F1A\u8BDD\u6216\u5F52\u6863\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    const toArchive = sessions.filter((session) => !session.archived).map((session) => session.sessionId);
    await save({ recyclePending: true, cleanupArchivedSessionIds: toArchive.length ? toArchive : void 0 });
    if (toArchive.length) {
      const { archivedSessionIds } = await this.native.archiveCandidate({
        ...this.retainedArchiveInput(id, old),
        expectedSessionIds: sessions.map((session) => session.sessionId)
      });
      const confirmed = toArchive.filter((sessionId) => archivedSessionIds.includes(sessionId));
      if (confirmed.length !== toArchive.length) await save({ cleanupArchivedSessionIds: confirmed.length ? confirmed : void 0 });
      if (archivedSessionIds.length !== confirmed.length) {
        throw new ComparisonError("stale-preview", "\u5BBF\u4E3B\u5F52\u6863\u7684\u4F1A\u8BDD\u4E0E\u9884\u89C8\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      }
    }
    const result = await target.recycle({ expectedFingerprint: item.fingerprint, beforeWrite: async () => {
      const final = await this.assertRetainedWorktreeUnused(id, old);
      if (!isDeepStrictEqual(final.map((session) => session.sessionId), sessions.map((session) => session.sessionId))) {
        throw new ComparisonError("stale-preview", "\u539F\u4F1A\u8BDD\u6216\u5B50\u4EFB\u52A1\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      }
    } });
    await save({ quarantinePath: result.quarantinePath, recyclePending: void 0 });
  }
  async cleanup(id, fingerprint, worktreeId) {
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      const preview = await this.buildCleanupPreview(id, worktreeId);
      if (preview.fingerprint !== fingerprint) throw new ComparisonError("stale-preview", "\u76EE\u5F55\u6216\u4EFB\u52A1\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      const eligible = preview.items.filter((item) => item.canRemove);
      if (!eligible.length) throw new ComparisonError("bad-state", "\u6CA1\u6709\u53EF\u5B89\u5168\u56DE\u6536\u7684\u5DE5\u4F5C\u6811\u3002");
      for (const item of eligible) {
        const run = await this.read(id);
        if (item.worktreeId) {
          const old = run.retainedWorktrees.find((worktree) => worktree.id === item.worktreeId);
          await this.recycleRetainedWorktree(
            id,
            old,
            item,
            (change) => this.mutate(id, (saved) => this.updateRetainedWorktree(saved, old.id, change))
          );
          continue;
        }
        await this.recycleRoute(id, item);
      }
      return this.read(id);
    }));
  }
  async changeRecycledWorktree(id, routeId, worktreeId, fingerprint, purge, pendingOnly = false) {
    const { items: [item] } = await this.buildCleanupPreview(id, worktreeId);
    if (item.routeId !== routeId || !item.quarantinePath || (purge ? !item.canPurge : !item.canRestore)) {
      throw new ComparisonError("bad-state", item.reason ?? "\u6B64\u65E7\u5DE5\u4F5C\u6811\u6682\u65F6\u65E0\u6CD5\u64CD\u4F5C\u3002");
    }
    if (!fingerprint || item.fingerprint !== fingerprint) {
      throw new ComparisonError("stale-preview", "\u56DE\u6536\u533A\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
    }
    const run = await this.read(id);
    const old = run.retainedWorktrees.find((worktree) => worktree.id === worktreeId);
    if (pendingOnly && (!item.purgePending || !old.purgeIntent)) {
      throw new ComparisonError("bad-state", "\u65E7\u7248\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u4FDD\u7559\u3002");
    }
    const target = this.retainedCleanupTarget(run, old);
    const quarantinePath = item.quarantinePath;
    const save = (change) => this.mutate(id, (saved) => this.updateRetainedWorktree(saved, worktreeId, change));
    const guard = {
      expectedFingerprint: fingerprint,
      beforeWrite: async () => {
        await this.assertRetainedWorktreeUnused(id, old, !purge);
      }
    };
    if (purge) {
      if (old.purgeIntent && (old.purgeIntent.quarantinePath !== quarantinePath || old.purgeIntent.fingerprint !== fingerprint)) {
        throw new ComparisonError("stale-preview", "\u6C38\u4E45\u5220\u9664\u8BB0\u5F55\u4E0E\u5F53\u524D\u76EE\u5F55\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
      }
      const branchCommit = old.allocation && await this.ownedPurgeBranchCommit(old.allocation, join4(quarantinePath, basename3(old.path)));
      await save({ purgeIntent: { quarantinePath, fingerprint, startedAt: now(), branchCommit } });
      await target.purge(quarantinePath, guard);
      return save({ purgedAt: now(), purgedBranchCommit: branchCommit, purgeIntent: void 0, cleanupArchivedSessionIds: void 0 });
    }
    await save({ purgeIntent: void 0 });
    await target.restore(quarantinePath, guard);
    await this.restoreRetainedSessionArchives(id, old);
    return save({ quarantinePath: void 0, cleanupArchivedSessionIds: void 0 });
  }
  async nativeWorktreeRecoveries(sessionId) {
    const db = await this.store.read();
    const matches = /* @__PURE__ */ new Map();
    const add = (owner, target) => {
      if (!target.archivedSessionIds?.includes(sessionId) && !(owner === sessionId && target.quarantinePath && !target.archivedSessionIds)) return;
      const key = target.quarantinePath ?? target.path;
      if (!matches.has(key) || target.ready) matches.set(key, target);
    };
    for (const run of db.runs) {
      for (const route of run.routes) {
        if (route.purgedAt || !route.repoRoot || !route.cwd || !route.quarantinePath && !route.cleanupArchivedSessionIds?.length) continue;
        add(route.sessionId, {
          runId: run.id,
          routeId: route.id,
          path: route.repoRoot,
          cwd: route.cwd,
          quarantinePath: route.quarantinePath,
          archivedSessionIds: route.cleanupArchivedSessionIds,
          linked: Boolean(route.allocatedWorktree?.linked),
          ready: !run.workbenchDeletion && Boolean(route.quarantinePath && !route.purgeIntent),
          inspect: (path) => this.cleanupTarget(run, route).inspect(path)
        });
      }
      for (const worktree of run.retainedWorktrees ?? []) {
        if (worktree.purgedAt || !worktree.quarantinePath && !worktree.cleanupArchivedSessionIds?.length) continue;
        add(worktree.sessionId, {
          runId: run.id,
          routeId: worktree.routeId,
          worktreeId: worktree.id,
          path: worktree.path,
          cwd: worktree.cwd,
          quarantinePath: worktree.quarantinePath,
          archivedSessionIds: worktree.cleanupArchivedSessionIds,
          linked: Boolean(worktree.allocation?.linked),
          ready: !run.workbenchDeletion && Boolean(worktree.quarantinePath && !worktree.purgeIntent),
          inspect: (path) => this.retainedCleanupTarget(run, worktree).inspect(path)
        });
      }
    }
    for (const worktree of db.projectWorktrees ?? []) {
      if (worktree.purgedAt || !worktree.quarantinePath && !worktree.cleanupArchivedSessionIds?.length) continue;
      add(worktree.sessionId, {
        runId: worktree.runId,
        routeId: worktree.routeId,
        worktreeId: worktree.id,
        projectCwd: worktree.projectCwd,
        path: worktree.path,
        cwd: worktree.cwd,
        quarantinePath: worktree.quarantinePath,
        archivedSessionIds: worktree.cleanupArchivedSessionIds,
        linked: Boolean(worktree.allocation?.linked),
        ready: Boolean(worktree.quarantinePath && !worktree.purgeIntent),
        inspect: (path) => this.retainedCleanupTarget({ id: worktree.runId }, worktree).inspect(path)
      });
    }
    return [...matches.values()];
  }
  nativeWorktreeRecoveryKey(target) {
    return createHash5("sha256").update(JSON.stringify([
      target.runId,
      target.routeId,
      target.worktreeId,
      target.projectCwd,
      target.quarantinePath,
      target.archivedSessionIds
    ])).digest("hex");
  }
  async previewNativeWorktreeRecovery(sessionId) {
    const [target, another] = await this.nativeWorktreeRecoveries(sessionId);
    return target?.ready && !another && target.archivedSessionIds?.includes(sessionId) ? { recoveryKey: this.nativeWorktreeRecoveryKey(target) } : {};
  }
  async restoreNativeWorktree(sessionId, recoveryKey) {
    const [target, another] = await this.nativeWorktreeRecoveries(sessionId);
    if (!target?.ready || another || !target.archivedSessionIds?.includes(sessionId) || this.nativeWorktreeRecoveryKey(target) !== recoveryKey) {
      throw new ComparisonError("stale-preview", "\u5DE5\u4F5C\u6811\u6216\u4F1A\u8BDD\u7684\u5F52\u6863\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u83DC\u5355\u6838\u5BF9\u3002");
    }
    if (target.projectCwd && target.worktreeId) {
      await this.changeProjectWorktree(target.projectCwd, target.worktreeId, void 0, "restore");
    } else {
      await this.restoreCleaned(target.runId, target.routeId, void 0, target.worktreeId);
    }
    return { restored: true };
  }
  /** DSH dispatches this inside its registry write queue. Only read state and filesystem here. */
  async guardNativeWorktreeUnarchive(sessionId) {
    for (const target of await this.nativeWorktreeRecoveries(sessionId)) {
      const quarantineCheckout = target.quarantinePath && (target.linked ? join4(target.quarantinePath, basename3(target.path)) : target.quarantinePath);
      const current = (!quarantineCheckout || !await pathExists(quarantineCheckout)) && await target.inspect().catch(() => void 0);
      if (!current || current.worktreePath !== target.path || current.cwd !== target.cwd) {
        throw new ComparisonError("worktree-recycled", "\u6B64\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u6811\u8FD8\u5728\u56DE\u6536\u533A\uFF0C\u8BF7\u9009\u62E9\u300C\u6062\u590D\u4F1A\u8BDD\u548C\u5DE5\u4F5C\u6811\u300D\u3002", 409);
      }
    }
  }
  async restoreCleaned(id, routeId, fingerprint, worktreeId) {
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      if (worktreeId) return this.changeRecycledWorktree(id, routeId, worktreeId, fingerprint, false);
      const run = await this.read(id);
      const route = run.routes.find((value) => value.id === routeId);
      if (!route?.quarantinePath || route.purgedAt) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u4E0D\u5728\u56DE\u6536\u533A\u3002");
      const target = this.cleanupTarget(run, route);
      const quarantineCheckout = route.allocatedWorktree?.linked ? join4(route.quarantinePath, basename3(route.repoRoot)) : route.quarantinePath;
      if (await pathExists(quarantineCheckout)) {
        const preview = await target.inspect(route.quarantinePath);
        if ("purgePending" in preview && preview.purgePending) throw new ComparisonError("bad-state", "\u6C38\u4E45\u5220\u9664\u5DF2\u5F00\u59CB\uFF0C\u76EE\u5F55\u5DF2\u4E0D\u5B8C\u6574\u3002\u8BF7\u7EE7\u7EED\u5220\u9664\u3002");
        if (fingerprint && fingerprint !== preview.fingerprint) throw new ComparisonError("stale-preview", "\u56DE\u6536\u533A\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        await this.mutate(id, (value) => {
          value.routes.find((candidate) => candidate.id === routeId).purgeIntent = void 0;
        });
        await target.restore(route.quarantinePath, {
          expectedFingerprint: preview.fingerprint,
          beforeWrite: async () => {
            await this.assertCleanupSafe(id, route.id, true, true);
          }
        });
      } else {
        if (route.purgeIntent) throw new ComparisonError("bad-state", "\u6C38\u4E45\u5220\u9664\u5DF2\u7ECF\u5F00\u59CB\uFF0C\u8BF7\u5237\u65B0\u6E05\u7406\u5217\u8868\u3002");
        const restored = await target.inspect();
        if (restored.cwd !== route.cwd || restored.worktreePath !== route.repoRoot) {
          throw new ComparisonError("stale-preview", "\u6062\u590D\u76EE\u5F55\u4E0E\u7A97\u53E3\u8BB0\u5F55\u4E0D\u4E00\u81F4\u3002");
        }
        await this.assertCleanupSafe(id, route.id, true, true);
      }
      await this.native.unarchiveCandidate({ sessionId: route.sessionId, cwd: route.cwd, runId: id, sessionIds: route.cleanupArchivedSessionIds });
      return this.mutate(id, (value) => {
        const saved = value.routes.find((candidate) => candidate.id === routeId);
        saved.cleanedAt = void 0;
        saved.quarantinePath = void 0;
        saved.purgeIntent = void 0;
        saved.cleanupArchivedSessionIds = void 0;
        saved.detachedCleanupFingerprint = void 0;
      });
    }));
  }
  async purgeCleaned(id, routeId, fingerprint, worktreeId, branchFingerprint, pendingOnly = false) {
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      if (worktreeId && !branchFingerprint) return this.changeRecycledWorktree(id, routeId, worktreeId, fingerprint, true, pendingOnly);
      const run = await this.read(id);
      const route = run.routes.find((value) => value.id === routeId);
      if (!route?.quarantinePath || route.purgedAt) throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u4E0D\u5728\u56DE\u6536\u533A\u3002");
      const detached = route.detachedCleanupFingerprint ? "apply" : void 0;
      if (branchFingerprint && (worktreeId || !detached)) throw new ComparisonError("bad-state", "\u6B64\u5206\u652F\u9700\u8981\u4FDD\u7559\u3002");
      const target = this.cleanupTarget(run, route);
      const inspected = await target.inspect(route.quarantinePath);
      if (pendingOnly && (!("purgePending" in inspected) || !inspected.purgePending || !route.purgeIntent)) {
        throw new ComparisonError("bad-state", "\u65E7\u7248\u5DE5\u4F5C\u6811\u76EE\u5F55\u5DF2\u4FDD\u7559\u3002");
      }
      if ("purgeBlockedReason" in inspected && typeof inspected.purgeBlockedReason === "string") {
        throw new ComparisonError("in-use", inspected.purgeBlockedReason);
      }
      if (route.purgeIntent?.quarantinePath === route.quarantinePath && route.purgeIntent.fingerprint !== inspected.fingerprint) {
        throw new ComparisonError("stale-preview", "\u6C38\u4E45\u5220\u9664\u8BB0\u5F55\u4E0E\u5F53\u524D\u76EE\u5F55\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
      }
      if (inspected.fingerprint !== fingerprint) throw new ComparisonError("stale-preview", "\u56DE\u6536\u533A\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      const checkBranch = async (path) => {
        const planned = await this.detachedCleanupBranch(run, route, path);
        if (!planned.branch.retainedRef || planned.fingerprint !== branchFingerprint) {
          throw new ComparisonError("stale-preview", "\u5206\u652F\u6216\u4E3B\u7EBF\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
        await this.assertDetachedBranchUnused(route);
        return planned;
      };
      const branch = branchFingerprint ? await checkBranch(inspected.worktreePath) : void 0;
      const branchCommit = route.allocatedWorktree && await this.ownedPurgeBranchCommit(route.allocatedWorktree, inspected.worktreePath);
      await this.mutate(id, (value) => {
        value.routes.find((candidate) => candidate.id === routeId).purgeIntent = {
          quarantinePath: route.quarantinePath,
          fingerprint,
          startedAt: now(),
          branchCommit,
          ...branch ? { deleteBranch: branch.allocation.branch } : {}
        };
      });
      await target.purge(route.quarantinePath, {
        expectedFingerprint: fingerprint,
        beforeWrite: async (preview) => {
          await this.assertCleanupSafe(id, route.id, true, false, void 0, detached);
          if (branch) await checkBranch(preview.worktreePath);
        }
      });
      let cleanupBranchNotice;
      let purgedBranchRemoved;
      if (branch) {
        try {
          const linked = branch.allocation.linked;
          await this.assertDetachedBranchUnused(route);
          if (await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) {
            throw new Error("\u4E3B\u7EBF\u4ED3\u5E93\u5DF2\u53D8\u5316\u3002");
          }
          await deleteMergedWorktreeBranch(linked.repoRoot, branch.branch);
          purgedBranchRemoved = true;
          cleanupBranchNotice = `\u76EE\u5F55\u548C\u5206\u652F ${branch.allocation.branch} \u5DF2\u6C38\u4E45\u5220\u9664\u3002`;
        } catch (error) {
          cleanupBranchNotice = `\u76EE\u5F55\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5206\u652F ${branch.allocation.branch} \u5DF2\u4FDD\u7559\u3002${message(error)}`;
        }
      }
      return this.mutate(id, (value) => {
        const saved = value.routes.find((candidate) => candidate.id === routeId);
        saved.purgedAt = now();
        saved.purgedBranchCommit = branchCommit;
        saved.purgedBranchRemoved = purgedBranchRemoved;
        saved.purgeIntent = void 0;
        saved.cleanupBranchNotice = cleanupBranchNotice;
      });
    }));
  }
  async unselect(id) {
    return this.locked(id, async () => {
      let sessionId = "";
      await this.store.update((db) => {
        const run = db.runs.find((r) => r.id === id);
        if (!run) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u8FD9\u6B21\u5BF9\u6BD4\u3002");
        const selection = run.selection;
        const active = db.continuations[run.taskId];
        sessionId = active?.sessionId ?? (run.entry === "standalone" ? "" : run.taskId);
        if (!selection) return;
        const isActive = active?.runId === id && active.routeId === selection.routeId && active.sessionId === selectedSession(run, selection);
        (run.selectionHistory ??= []).push({ ...selection, revokedAt: now() });
        run.selection = void 0;
        run.updatedAt = now();
        if (!isActive) return;
        delete db.continuations[run.taskId];
        sessionId = run.entry === "standalone" ? "" : run.taskId;
        const visited = /* @__PURE__ */ new Set([id + ":" + selectionKey(selection)]);
        let previous = previousSelection(db.runs, run, selection);
        while (previous) {
          const key = previous.run.id + ":" + selectionKey(previous.selection);
          if (visited.has(key)) break;
          visited.add(key);
          const priorSession = selectedSession(previous.run, previous.selection);
          const priorRoute = previous.run.routes.find((route) => route.id === previous.selection.routeId);
          const wasMainline = previous.selection.routeId === "mainline" && priorSession === previous.run.sourceSessionId;
          const priorAttempt = priorRoute?.sessionId === priorSession ? priorRoute : priorRoute?.priorAttempts?.find((attempt) => attempt.sessionId === priorSession);
          if (!previous.selection.revokedAt && priorSession && (wasMainline || priorRoute && !priorAttempt?.cleanedAt && ownsSession(priorRoute, priorSession))) {
            previous.run.selection = previous.selection;
            previous.run.updatedAt = now();
            sessionId = priorSession;
            db.continuations[run.taskId] = { sessionId, runId: previous.run.id, routeId: wasMainline ? "mainline" : priorRoute.id };
            break;
          }
          previous = previousSelection(db.runs, previous.run, previous.selection);
        }
      }, false, false);
      await this.restoreContinuationPermissions();
      return { run: await this.read(id, void 0, false), sessionId };
    });
  }
  findResult(route, resultId) {
    const attempts = route.priorAttempts ?? [];
    for (const attempt of [route, ...[...attempts].reverse()]) {
      const versions = [attempt.result, attempt.restoredResult, ...(attempt.dispatches ?? []).map((dispatch) => dispatch.result)];
      const result = versions.find((candidate) => candidate?.id === resultId);
      if (result) return { result, sessionId: attempt.sessionId, cwd: attempt.cwd, attempt };
    }
    throw new ComparisonError("not-found", "\u65E0\u6CD5\u627E\u5230\u6B64\u7ED3\u679C\uFF0C\u8BF7\u6253\u5F00\u5BF9\u5E94\u5386\u53F2\u4F1A\u8BDD\u3002");
  }
  async restore(id, routeId, resultId, createWorktree = false) {
    return this.locked(id, async () => {
      const parent = await this.read(id);
      const route = parent.routes.find((c) => c.id === routeId);
      if (!route) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u7A97\u53E3\u3002");
      const { result, sessionId, cwd, attempt } = this.findResult(route, resultId);
      if (result.endSeq === void 0 || !cwd || !createWorktree && !result.snapshot) {
        throw new ComparisonError("unavailable", "\u6B64\u7ED3\u679C\u6CA1\u6709\u5B8C\u6574\u4EE3\u7801\u5FEB\u7167\u4E0E\u5386\u53F2\u4F4D\u7F6E\uFF0C\u4E0D\u80FD\u7CBE\u786E\u6062\u590D\u3002");
      }
      if (createWorktree) {
        this.requireActiveRun(parent);
        if (parent.entry !== "standalone" || parent.mode !== "plan" || result.status !== "completed" || attempt.cleanedAt || cwd !== parent.sourceCwd || routeBaseline(parent, attempt)) {
          throw new ComparisonError("bad-state", "\u8BF7\u9009\u62E9\u72EC\u7ACB\u53EA\u8BFB\u7A97\u53E3\u4E2D\u5DF2\u5B8C\u6210\u7684\u65B9\u6848\u3002");
        }
        const existing = (await this.store.read()).runs.find((run) => run.parentRunId === id && run.restoration?.createWorktree && run.restoration.resultId === resultId && !run.dismissedAt && run.phase !== "cancelled");
        if (existing) return existing;
        if (!await gitWorktreeRoot(cwd).catch(() => void 0)) {
          throw new ComparisonError("unavailable", "\u65B0\u5EFA\u72EC\u7ACB\u5DE5\u4F5C\u6811\u9700\u8981 Git \u9879\u76EE\u3002");
        }
      }
      const events = await this.native.readEvents(sessionId);
      validateBoundary(events, result.endSeq);
      const boundary = result.endSeq;
      if (createWorktree && (events[boundary]?.type !== "turn/end" || events[boundary].data.reason?.kind !== "completed")) {
        throw new ComparisonError("bad-state", "\u8BF7\u7B49\u5F85\u65B9\u6848\u8F6E\u6B21\u5B8C\u6210\u540E\u518D\u65B0\u5EFA\u5DE5\u4F5C\u6811\u3002");
      }
      const modelEvent = [...events].reverse().find((event) => event.seq <= boundary && (event.type === "model/selection" || event.type === "request/header"));
      const selection = modelEvent?.type === "request/header" ? modelEvent.data.header?.config : modelEvent?.data;
      const model = selection && typeof selection.provider === "string" && selection.provider && typeof selection.model === "string" && selection.model ? {
        provider: selection.provider,
        model: selection.model,
        ...typeof selection.reasoningEffort === "string" ? { reasoningEffort: selection.reasoningEffort } : {}
      } : route.model ?? (await this.native.observe(sessionId)).model;
      if (!model) throw new ComparisonError("model-required", "\u6B64\u5386\u53F2\u7ED3\u679C\u7F3A\u5C11\u53EF\u6062\u590D\u7684\u6A21\u578B\uFF0C\u8BF7\u5728\u539F\u4F1A\u8BDD\u9009\u62E9\u6A21\u578B\u540E\u91CD\u8BD5\u3002");
      const runId = randomUUID();
      const childId = randomUUID();
      const snapshot = createWorktree ? await captureComparisonSnapshot(cwd, { id: `worktree-${runId}` }) : result.snapshot;
      const restoredResult = {
        ...result,
        id: randomUUID(),
        snapshot,
        snapshotId: snapshot.id,
        note: createWorktree ? "\u5DF2\u5E26\u5165\u539F\u65B9\u6848\u5BF9\u8BDD\u3002\u5DE5\u4F5C\u6811\u57FA\u4E8E\u65B0\u5EFA\u65F6\u7684\u9879\u76EE\u6587\u4EF6\u5FEB\u7167\u3002" : "\u5DF2\u6062\u590D\u6240\u9009\u7248\u672C\u7684\u4F1A\u8BDD\u4E0E\u4EE3\u7801\u3002"
      };
      const restored = {
        id: runId,
        entry: parent.entry,
        taskId: parent.taskId,
        sourceSessionId: sessionId,
        sourceCwd: cwd,
        sourceAtSeq: result.endSeq,
        createdAt: now(),
        updatedAt: now(),
        trigger: "manual",
        phase: "preparing",
        question: `\u4ECE\u5386\u53F2\u7ED3\u679C\u7EE7\u7EED\uFF1A${parent.question}`,
        mode: parent.mode,
        testCommand: parent.testCommand,
        attachments: [],
        includeUntracked: [],
        snapshot,
        snapshotId: snapshot.id,
        baseCommit: snapshot.baseCommit,
        parentRunId: id,
        restoration: { resultId: result.id, ...createWorktree ? { createWorktree: true } : {} },
        worktree: parent.worktree,
        stopOthersOnSelect: parent.stopOthersOnSelect,
        collapseUnselected: parent.collapseUnselected,
        remindWorktreeCleanup: parent.remindWorktreeCleanup,
        routes: [{
          id: childId,
          title: `${route.title} \xB7 \u6062\u590D`,
          generatedTitle: { suffix: "restored", base: route.generatedTitle },
          model,
          instruction: route.instruction,
          sessionId: `session-comparison-${childId}-1`,
          phase: "preparing",
          attempt: 1,
          dispatches: [],
          restoredResult
        }]
      };
      return this.locked(runId, async () => {
        await this.store.update((db) => {
          db.runs.push(restored);
        });
        return this.prepareRestoration(runId);
      });
    });
  }
  async prepareRestoration(runId) {
    const run = await this.read(runId);
    if (!run.restoration || run.phase !== "preparing") return run;
    const route = run.routes[0];
    try {
      if (!run.snapshot || run.sourceAtSeq === void 0 || !route.restoredResult) {
        throw new Error("\u5386\u53F2\u7ED3\u679C\u6062\u590D\u8BB0\u5F55\u7F3A\u5C11\u5FC5\u8981\u4FE1\u606F\u3002");
      }
      const tree = await materializeComparisonSnapshot(
        run.snapshot,
        `${route.id}-${route.attempt}`,
        run.worktree ? {
          preferences: run.worktree,
          windowTitle: route.title,
          createdAt: run.createdAt,
          projectRoot: await this.originalProjectRoot(run)
        } : void 0
      );
      await this.native.createCandidate({
        sessionId: route.sessionId,
        sourceSessionId: run.sourceSessionId,
        atSeq: run.sourceAtSeq,
        cwd: tree.cwd,
        repoRoot: tree.repoRoot,
        model: route.model,
        mode: run.mode,
        title: route.title,
        runId,
        instruction: route.instruction,
        testCommand: run.testCommand,
        restoredPlan: run.restoration.createWorktree
      });
      return this.store.update((db) => {
        const saved = db.runs.find((run2) => run2.id === runId);
        Object.assign(saved.routes[0], {
          cwd: tree.cwd,
          repoRoot: tree.repoRoot,
          branch: tree.branch,
          phase: "completed",
          result: route.restoredResult,
          error: void 0
        });
        saved.phase = "ready";
        saved.error = void 0;
        saved.updatedAt = now();
        if (saved.restoration?.createWorktree) recordRouteSelection(db, saved, saved.routes[0], route.restoredResult.id, false);
        return structuredClone(saved);
      });
    } catch (error) {
      return this.mutate(runId, (saved) => {
        saved.phase = "needs_attention";
        saved.error = message(error);
        saved.routes[0].phase = "failed";
        saved.routes[0].error = saved.error;
      });
    }
  }
  async applicationContext(id, routeId, resultId, toMainline) {
    const run = await this.read(id);
    const route = run.routes.find((c) => c.id === routeId);
    let targetSessionId = run.sourceSessionId;
    const targetName = run.entry === "standalone" ? "\u7A97\u53E3 1" : "\u4E3B\u7EBF";
    if (toMainline) {
      this.requireActiveRun(run);
      if (run.entry === "standalone") {
        const target = run.routes[0];
        if (!run.nativeWorkbench || !target?.sessionId || target.cwd !== run.sourceCwd || target.cleanedAt || target.id === routeId) {
          throw new ComparisonError("bad-state", "\u7A97\u53E3 1 \u9700\u8981\u4F7F\u7528\u539F\u9879\u76EE\u76EE\u5F55\u624D\u80FD\u63A5\u6536\u5176\u4ED6\u7A97\u53E3\u7684\u6539\u52A8\u3002");
        }
        targetSessionId = target.sessionId;
      } else if (!route || !run.mainline || isNativeMainline(run, route)) {
        throw new ComparisonError("bad-state", "\u6B64\u5BF9\u6BD4\u6CA1\u6709\u53EF\u7528\u7684\u4E3B\u7EBF\u6216\u5916\u63F4\u7ED3\u679C\u3002");
      }
    } else if (!route || run.selection?.routeId !== routeId || run.selection.resultId !== resultId) {
      throw new ComparisonError("bad-state", "\u8BF7\u5148\u91C7\u7EB3\u8981\u5E94\u7528\u7684\u8FD9\u4E2A\u7ED3\u679C\u7248\u672C\u3002");
    }
    if (!route) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u7ED3\u679C\u7A97\u53E3\u3002");
    const { result, attempt } = this.findResult(route, resultId);
    if (attempt.purgedAt) throw new ComparisonError("bad-state", "\u7ED3\u679C\u7684\u5DE5\u4F5C\u6811\u5DF2\u6C38\u4E45\u5220\u9664\uFF0C\u5DF2\u4FDD\u5B58\u7684\u7ED3\u679C\u4ECD\u53EF\u67E5\u770B\u3002");
    if (attempt.cleanedAt) throw new ComparisonError("bad-state", this.host.directWorktreeCleanupOnly ? "\u7ED3\u679C\u7684\u5DE5\u4F5C\u6811\u4E0D\u53EF\u7528\u3002" : "\u7ED3\u679C\u7684\u5DE5\u4F5C\u6811\u5DF2\u56DE\u6536\uFF0C\u8BF7\u5148\u6062\u590D\u76EE\u5F55\u3002");
    const baseline = routeBaseline(run, attempt, result);
    if (!baseline || !result.snapshot || result.sharedTurn) throw new ComparisonError("unavailable", "\u6B64\u7ED3\u679C\u6CA1\u6709\u53EF\u72EC\u7ACB\u5E94\u7528\u7684\u5B8C\u6574\u4EE3\u7801\u5FEB\u7167\u3002");
    return { run, result, baseline, targetSessionId, targetName };
  }
  async mergeActivity(route, targetCwd) {
    const source = await this.native.observe(route.sessionId);
    if (source.sessionId !== route.sessionId || source.cwd !== route.cwd || this.host.archivedSessionIds?.()?.includes(route.sessionId)) {
      return { status: "source-unavailable", reason: "\u6240\u9009\u7A97\u53E3\u7684\u5DE5\u4F5C\u76EE\u5F55\u5DF2\u53D8\u5316\u3002", blockingSessionId: route.sessionId };
    }
    if (this.broadcastAdmissionPending(route.sessionId) || sourceBusy(source) || source.childrenKnown !== true || route.dispatches.some((dispatch) => !dispatch.result && unfinishedComparisonPhases.has(dispatch.phase))) {
      return { status: "source-busy", reason: "\u6240\u9009\u7A97\u53E3\u6216\u5B50\u4EFB\u52A1\u4ECD\u5728\u8FD0\u884C\uFF0C\u6216\u72B6\u6001\u6682\u672A\u786E\u8BA4\u3002", blockingSessionId: route.sessionId };
    }
    const refs = await this.native.readSessionReferences(targetCwd);
    for (const { sessionId, archived } of refs) {
      if (archived || sessionId === route.sessionId) continue;
      const observation = await this.native.observe(sessionId);
      if (this.broadcastAdmissionPending(sessionId) || sourceBusy(observation) || observation.childrenKnown !== true) {
        return { status: "target-busy", reason: "\u76EE\u6807\u76EE\u5F55\u4ECD\u6709\u8FD0\u884C\u4E2D\u6216\u5F85\u786E\u8BA4\u7684\u4EFB\u52A1\u3002", blockingSessionId: sessionId };
      }
    }
  }
  assertMergeSelection(db, id, routeId, sessionId, decisionId) {
    const saved = db.runs.find((item) => item.id === id);
    const active = saved && continuationCheckpoint(db, saved.taskId);
    const route = saved?.routes.find((item) => item.id === routeId);
    if (!saved || saved.entry !== "standalone" || !saved.nativeWorkbench || saved.chatOnly || saved.dismissedAt || saved.workbenchDeletion || saved.archivedAt || !route?.cwd || route.cleanedAt || route.detachedAt || route.pendingWorkspace || route.implementationPreparation || route.sessionId !== sessionId || decisionId && (saved.selection?.routeId !== routeId || saved.selection.sessionId !== sessionId || active?.runId !== id || active.routeId !== routeId || active.sessionId !== sessionId || active.decisionId !== decisionId || saved.selectionHistory?.some((selection) => selection.revokedAt && selectionKey(selection) === decisionId)) || this.host.archivedSessionIds?.()?.includes(sessionId)) {
      throw new ComparisonError("comparison-stale-selection", "\u91C7\u7EB3\u8BB0\u5F55\u6216\u539F\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u5F53\u524D\u91C7\u7EB3\u7684\u7A97\u53E3\u3002");
    }
    return { saved, route };
  }
  async verifyMergeReceipt(target, identity, source, verification, afterTime) {
    if (!verification.version || sourceBusy(source) || source.childrenKnown !== true) return;
    const boundary = afterTime === void 0 ? Math.max(verification.sourceAtSeq, verification.endSeq ?? -1) : -1;
    if (afterTime === void 0 && (lastSourceEvent(source) ?? -1) <= boundary) return;
    const events = await this.native.readOwnEvents(source.sessionId).catch(() => []);
    const eligible = afterTime === void 0 ? events : events.filter((event) => event.time >= afterTime);
    const { execution, endSeq } = mainlineReply(eligible, {
      sessionId: source.sessionId,
      initialCwd: source.cwd,
      testCommand: verification.command
    });
    const test = execution?.tests.filter((test2) => test2.provenance?.standalone && test2.provenance.sessionId === source.sessionId && test2.provenance.cwd === source.cwd && (test2.provenance.callSeq ?? -1) > boundary && ["passed", "failed"].includes(verifiedTestStatus(test2)) && (!verification.command || test2.command.trim() === verification.command.trim())).at(-1);
    if (!test) return;
    const [after, version, branch, observedIdentity] = await Promise.all([
      this.native.observe(source.sessionId).catch(() => void 0),
      inspectSnapshotSource(target.cwd, { includeUntracked: "all" }).catch(() => void 0),
      gitWorktreeBranch(target.cwd).catch(() => void 0),
      readComparisonRepositoryIdentity(target.cwd).catch(() => void 0)
    ]);
    if (!after || sourceBusy(after) || after.childrenKnown !== true || lastSourceEvent(after) !== lastSourceEvent(source) || after.cwd !== source.cwd) return;
    if (!version || !branch || !observedIdentity) return;
    if (version.repoRoot !== target.cwd || version.dirty || version.head !== verification.version.head || version.contentFingerprint !== verification.version.contentFingerprint || branch !== target.branch || observedIdentity !== identity) {
      return "target-changed";
    }
    const checkout = test.provenance?.checkout;
    if (checkout?.root !== target.cwd || checkout.repositoryIdentity !== identity || checkout.branch !== target.branch || checkout.head !== verification.version.head || checkout.contentFingerprint !== verification.version.contentFingerprint) {
      const outcome = verifiedTestStatus(test) === "passed" ? "\u547D\u4EE4\u6210\u529F" : "\u547D\u4EE4\u5931\u8D25";
      return {
        ...verification,
        status: "pending",
        evidence: test,
        verifiedAt: void 0,
        endSeq: endSeq ?? test.provenance?.resultSeq,
        note: outcome + (checkout ? "\uFF0C\u6267\u884C\u7248\u672C\u4E0E\u76EE\u6807\u4E0D\u7B26\uFF0C\u8BF7\u5728\u76EE\u6807\u5206\u652F\u590D\u6D4B" : "\uFF0C\u76EE\u6807\u7248\u672C\u5F85\u6838\u9A8C")
      };
    }
    return {
      ...verification,
      command: test.command,
      status: verifiedTestStatus(test) === "passed" ? "passed" : "failed",
      evidence: test,
      endSeq: endSeq ?? test.provenance?.resultSeq ?? test.provenance?.callSeq,
      verifiedAt: now(),
      note: void 0
    };
  }
  async refreshMerges(id, allowRecentIntegrationCheck = false) {
    let run = await this.readRunMetadata(id);
    const view = allowRecentIntegrationCheck ? "workbench" : void 0;
    for (const intent of run.integrationIntents ?? []) {
      if (run.mergeTarget && await integrationBranchContains(intent.target, run.mergeTarget.repositoryIdentity).catch(() => false)) {
        run = await this.finishIntegrationIntent(run.id, intent, void 0, view);
      }
    }
    const latest = /* @__PURE__ */ new Map();
    for (const record of run.merges ?? []) latest.set(record.target.cwd, record);
    for (const record of run.merges ?? []) {
      if (latest.get(record.target.cwd) !== record && record.status === "applied") continue;
      const [head, branch, identity] = await Promise.all([
        gitWorktreeHead(record.target.cwd).catch(() => void 0),
        gitWorktreeBranch(record.target.cwd).catch(() => void 0),
        readComparisonRepositoryIdentity(record.target.cwd).catch(() => void 0)
      ]);
      const current = head === record.target.head && branch === record.target.branch && identity === run.mergeTarget?.repositoryIdentity ? await inspectSnapshotSource(record.target.cwd, { includeUntracked: "all" }).catch(() => void 0) : void 0;
      const sameVersion = Boolean(current && current.head === record.target.head && !current.dirty && current.contentFingerprint === record.verification?.version?.contentFingerprint && await gitWorktreeBranch(record.target.cwd).catch(() => void 0) === record.target.branch);
      const updated = structuredClone(record);
      updated.targetChanged = !sameVersion;
      const landed = !sameVersion && identity && identity === run.mergeTarget?.repositoryIdentity ? await integrationBranchContains(record.target, identity).catch(() => false) : false;
      if (record.status !== "applied" && (sameVersion || landed)) {
        const observed = record.targetSessionId ? await this.native.observe(record.targetSessionId).catch(() => void 0) : void 0;
        updated.status = "applied";
        updated.appliedAt = now();
        if (updated.verification) updated.verification = {
          ...updated.verification,
          status: "pending",
          evidence: void 0,
          endSeq: void 0,
          verifiedAt: void 0,
          sourceAtSeq: observed ? lastSourceEvent(observed) ?? -1 : -1,
          ...landed && !sameVersion ? { note: "\u5408\u5165\u5DF2\u843D\u5230\u76EE\u6807\u5206\u652F\uFF0C\u4F46\u76EE\u5F55\u5DF2\u6709\u65B0\u63D0\u4EA4\u6216\u672A\u63D0\u4EA4\u6539\u52A8\uFF1B\u8BF7\u5728\u76EE\u6807\u5206\u652F\u590D\u6D4B\u3002" } : {}
        };
        if (!observed) updated.targetSessionId = void 0;
      }
      if (updated.status === "applied" && sameVersion && identity && updated.verification) {
        const references = record.targetSessionId ? [{ sessionId: record.targetSessionId, archived: false }] : await this.native.readSessionReferences(record.target.cwd).catch(() => []);
        for (const ref of references) {
          const selectedSessionId = run.routes.find((route) => route.id === record.routeId)?.sessionId;
          if (ref.archived || ref.sessionId === selectedSessionId && !record.continuation?.completedAt) continue;
          const source = await this.native.observe(ref.sessionId).catch(() => void 0);
          if (!source || !within2(record.target.cwd, source.cwd)) continue;
          const afterTime = updated.targetSessionId ? void 0 : Date.parse(updated.appliedAt ?? record.startedAt);
          const verification = await this.verifyMergeReceipt(record.target, identity, source, updated.verification, afterTime);
          if (!verification) continue;
          if (verification === "target-changed") {
            updated.targetChanged = true;
            break;
          }
          updated.targetSessionId = ref.sessionId;
          updated.verification = verification;
          break;
        }
      }
      if (!isDeepStrictEqual(record, updated)) await this.mutate(id, (saved) => {
        const index = saved.merges?.findIndex((item) => item.id === record.id) ?? -1;
        if (index >= 0) saved.merges[index] = updated;
      }, false, view);
    }
    const integration = run.integrations?.at(-1);
    if (integration) await this.refreshSavedIntegrationReceipt(run, integration, allowRecentIntegrationCheck);
  }
  async refreshSavedIntegrationReceipt(run, integration, allowRecentIntegrationCheck = false) {
    const updated = await this.refreshIntegrationReceipt(run, integration, allowRecentIntegrationCheck);
    if (JSON.stringify(integration) !== JSON.stringify(updated)) await this.mutate(run.id, (saved) => {
      const index = saved.integrations?.findIndex((item) => item.id === integration.id) ?? -1;
      if (index >= 0) saved.integrations[index] = updated;
    }, false, allowRecentIntegrationCheck ? "workbench" : void 0);
  }
  async readIntegrationTargetVersion({ cwd, branch, head }) {
    const [currentHead, currentBranch] = await Promise.all([
      gitWorktreeHead(cwd).catch(() => void 0),
      gitWorktreeBranch(cwd).catch(() => void 0)
    ]);
    if (!branch || currentHead !== head || currentBranch !== branch) return;
    const current = await inspectSnapshotSource(cwd, { includeUntracked: "all" }).catch(() => void 0);
    if (current?.repoRoot === cwd && current.head === head && !current.dirty && !current.untracked.length && await gitWorktreeBranch(cwd).catch(() => void 0) === branch) {
      return { head, contentFingerprint: current.contentFingerprint };
    }
  }
  async refreshIntegrationReceipt(run, record, allowRecentIntegrationCheck) {
    const { cwd, head } = record.target;
    const expectedIdentity = run.mergeTarget?.repositoryIdentity;
    let verification = record.verification ?? { status: "pending", command: run.testCommand, sourceAtSeq: -1 };
    const checked = this.integrationVersionChecks.get(run.id);
    const checkedAt = Date.now();
    const currentInGit = allowRecentIntegrationCheck && expectedIdentity && record.targetChanged === false && checked?.receiptId === record.id && checked.identity === expectedIdentity && verification.version?.head === head && verification.version.contentFingerprint === checked.contentFingerprint && checkedAt >= checked.at && checkedAt - checked.at < INTEGRATION_FINGERPRINT_REFRESH_MS && await isExactMergeTarget(expectedIdentity, record.target);
    const identity = currentInGit ? expectedIdentity : await readComparisonRepositoryIdentity(cwd).catch(() => void 0);
    if (!identity || identity !== expectedIdentity) {
      this.integrationVersionChecks.delete(run.id);
      return { ...record, targetSessionId: void 0, verification, targetChanged: true };
    }
    const observeTarget = async (sessionId) => {
      if (this.host.archivedSessionIds?.()?.includes(sessionId)) return;
      const observed = await this.native.observe(sessionId).catch(() => void 0);
      if (observed?.sessionId === sessionId && await gitWorktreeRoot(observed.cwd).catch(() => void 0) === cwd) return observed;
    };
    const candidates = /* @__PURE__ */ new Set([
      record.targetSessionId,
      run.entry === "task" ? run.sourceSessionId : void 0,
      ...run.routes.filter((route) => !route.cleanedAt && (route.repoRoot ?? route.cwd) === cwd).map((route) => route.sessionId)
    ]);
    let session;
    for (const sessionId of candidates) {
      if (sessionId && (session = await observeTarget(sessionId))) break;
    }
    if (!session) {
      for (const ref of await this.native.readSessionReferences(cwd).catch(() => [])) {
        if (!ref.archived && !candidates.has(ref.sessionId) && (session = await observeTarget(ref.sessionId))) break;
      }
    }
    const cleanVersion = currentInGit ? verification.version : await this.readIntegrationTargetVersion(record.target);
    const hadVersion = Boolean(verification.version);
    if (cleanVersion && !verification.version) verification = { ...verification, version: cleanVersion };
    let targetChanged = !cleanVersion || cleanVersion.contentFingerprint !== verification.version?.contentFingerprint;
    if (!currentInGit) {
      for (const [id, check] of this.integrationVersionChecks) {
        if (checkedAt - check.at >= INTEGRATION_FINGERPRINT_REFRESH_MS) this.integrationVersionChecks.delete(id);
      }
      if (cleanVersion && !targetChanged) {
        this.integrationVersionChecks.set(run.id, { receiptId: record.id, identity, contentFingerprint: cleanVersion.contentFingerprint, at: checkedAt });
      } else this.integrationVersionChecks.delete(run.id);
    }
    if (targetChanged && record.continuation?.targetHead && record.continuation.targetHead !== head) {
      return { ...record, verification, targetChanged };
    }
    if (session) {
      if (session.sessionId !== record.targetSessionId || !hadVersion || targetChanged || record.targetChanged) {
        verification = { ...verification, sourceAtSeq: lastSourceEvent(session) ?? -1, endSeq: void 0 };
      } else {
        const result = await this.verifyMergeReceipt(record.target, identity, session, verification);
        if (result === "target-changed") {
          this.integrationVersionChecks.delete(run.id);
          targetChanged = true;
          verification = { ...verification, sourceAtSeq: lastSourceEvent(session) ?? -1, endSeq: void 0 };
        } else if (result) verification = result;
      }
    }
    return { ...record, targetSessionId: session?.sessionId, verification, targetChanged };
  }
  async integrationTarget(run, merge) {
    const target = run.mergeTarget;
    const branch = merge?.targetBranch ?? target?.branch;
    if (!target || !branch) throw new ComparisonError("bad-state", "\u5DE5\u4F5C\u53F0\u6CA1\u6709\u7ED1\u5B9A\u53EF\u5408\u5165\u7684\u76EE\u6807\u5206\u652F\u3002");
    const cwd = await this.checkedDirectory(merge?.targetCwd ?? target.cwd);
    if (merge && (cwd !== merge.targetCwd || !(await registeredWorktrees(target.cwd, { includeRoot: true })).some((tree) => tree.path === cwd && tree.branch === branch))) {
      throw new ComparisonError("bad-state", "\u6240\u9009\u5206\u652F\u5DF2\u4E0D\u5728\u786E\u8BA4\u7684\u76EE\u6807\u5DE5\u4F5C\u6811\u68C0\u51FA\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002");
    }
    const [git, identity] = await Promise.all([
      this.inspectGit(cwd, { includeDirty: false }),
      readComparisonRepositoryIdentity(cwd).catch(() => void 0)
    ]);
    if (git.status !== "ready" || !git.head || git.root !== cwd || git.branch !== branch || identity !== target.repositoryIdentity) {
      throw new ComparisonError("bad-state", `\u8BF7\u5148\u5728\u5DE5\u4F5C\u6811\u5207\u56DE\u76EE\u6807\u5206\u652F\u300C${branch}\u300D\u3002`);
    }
    return { checkout: { cwd, head: git.head, branch: git.branch }, identity };
  }
  async integrationSources(run, targetCwd, routeIds) {
    if (!Array.isArray(routeIds) || !routeIds.length || routeIds.some((id) => typeof id !== "string") || new Set(routeIds).size !== routeIds.length) {
      throw new ComparisonError("bad-request", "\u8BF7\u9009\u62E9\u8981\u5408\u5165\u7684\u7A97\u53E3\u3002");
    }
    const registered = new Set((await registeredWorktrees(targetCwd)).map((tree) => tree.path));
    const selected = [];
    const roots = /* @__PURE__ */ new Set();
    const sources = [];
    for (let start = 0; start < routeIds.length; start += INTEGRATION_READ_CONCURRENCY) {
      const batch = await Promise.allSettled(routeIds.slice(start, start + INTEGRATION_READ_CONCURRENCY).map(async (id) => {
        const route = run.routes.find((item) => item.id === id);
        if (!route?.cwd || isNativeMainline(run, route) || route.cleanedAt || route.releasedWorktree || route.detachedAt || route.pendingWorkspace || route.implementationPreparation || !["idle", "completed", "failed", "interrupted", "cancelled"].includes(route.phase)) {
          throw new ComparisonError("bad-state", "\u6240\u9009\u7A97\u53E3\u5DF2\u79FB\u9664\u3001\u4ECD\u5728\u8FD0\u884C\u6216\u5DE5\u4F5C\u76EE\u5F55\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002");
        }
        const cwd = await this.checkedDirectory(route.cwd);
        const root = await gitWorktreeRoot(cwd).catch(() => void 0);
        const branch = root && await gitWorktreeBranch(root).catch(() => void 0);
        const commit = root && await gitWorktreeHead(root);
        return { route, cwd, root, branch, commit };
      }));
      for (const item of batch) {
        if (item.status === "rejected") throw item.reason;
        const { route, cwd, root, branch, commit } = item.value;
        const boundBranch = route.branch ?? route.allocatedWorktree?.branch;
        const selectedLegacyRoute = !boundBranch && run.entry === "standalone" && run.selection?.routeId === route.id && run.selection.sessionId === route.sessionId;
        if (!root || !registered.has(root) || roots.has(root) || !branch || branch !== boundBranch && !selectedLegacyRoute || !commit) {
          throw new ComparisonError("bad-state", `\u7A97\u53E3\u300C${route.title}\u300D\u9700\u8981\u4F7F\u7528\u72EC\u7ACB\u7684\u5DE5\u4F5C\u6811\u548C\u7A97\u53E3\u7ED1\u5B9A\u7684\u5DF2\u63D0\u4EA4\u5206\u652F\u3002`);
        }
        roots.add(root);
        selected.push(route);
        sources.push({ ref: route.id, label: route.title, cwd, commit, branch });
      }
    }
    return { selected, sources };
  }
  async assertIntegrationIdle(run, routes, targetCwd) {
    const expected = new Map(routes.map((route) => [route.sessionId, route.cwd]));
    if (run.entry === "task") expected.set(run.sourceSessionId, run.sourceCwd);
    const refs = await this.native.readSessionReferences(targetCwd);
    const sessions = [.../* @__PURE__ */ new Set([...expected.keys(), ...refs.filter((ref) => !ref.archived).map((ref) => ref.sessionId)])];
    for (let start = 0; start < sessions.length; start += INTEGRATION_READ_CONCURRENCY) {
      const batch = sessions.slice(start, start + INTEGRATION_READ_CONCURRENCY);
      const idle = await Promise.all(batch.map(async (sessionId) => {
        const observation = await this.native.observe(sessionId).catch(() => void 0);
        return observation && observation.sessionId === sessionId && !sourceBusy(observation) && observation.childrenKnown === true && (!expected.has(sessionId) || await this.checkedDirectory(observation.cwd).catch(() => void 0) === expected.get(sessionId));
      }));
      if (batch.some((sessionId, index) => !idle[index] || this.broadcastAdmissionPending(sessionId))) {
        throw new ComparisonError("bad-state", "\u6240\u9009\u7A97\u53E3\u6216\u76EE\u6807\u76EE\u5F55\u4ECD\u6709\u4EFB\u52A1\u5728\u8FD0\u884C\u3001\u6392\u961F\uFF0C\u6216\u76EE\u5F55\u5DF2\u53D8\u5316\u3002\u8BF7\u6838\u5BF9\u540E\u518D\u5408\u5165\u3002");
      }
    }
  }
  integrationFingerprint(run, gitFingerprint, merge, source, adoptedDecisionId, taskDecisionId) {
    const intent = adoptedDecisionId ? ":continue:" + createHash5("sha256").update(JSON.stringify([adoptedDecisionId, source])).digest("hex") : taskDecisionId ? ":adoption:" + createHash5("sha256").update(taskDecisionId).digest("hex") : merge ? ":merge:" + createHash5("sha256").update(JSON.stringify([
      merge.targetBranch,
      merge.targetCwd,
      merge.decisionId,
      source
    ])).digest("hex") : source ? ":source:" + createHash5("sha256").update(JSON.stringify(source)).digest("hex") : "";
    const base = run.id + ":" + gitFingerprint + intent;
    const prior = [...run.integrations ?? []].reverse().find((record) => Boolean(record.continueInTarget) === Boolean(adoptedDecisionId) && Boolean(record.decisionId) === Boolean(adoptedDecisionId ?? taskDecisionId ?? merge?.decisionId) && (merge || !record.fingerprint?.startsWith(base + ":merge:")) && (record.fingerprint === base || record.fingerprint?.startsWith(base + ":")));
    return prior ? base + ":" + prior.id : base;
  }
  assertIntegrationResult(route, resultId) {
    if (resultId && (route?.result?.id !== resultId || route.result.status !== "completed")) {
      throw new ComparisonError("comparison-stale-result", "\u6240\u9009\u7ED3\u679C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u56DE\u5230\u7ED3\u679C\u5361\u6838\u5BF9\u6700\u65B0\u7248\u672C\u3002");
    }
  }
  assertIntegrationAdoptionResult(run, route) {
    if (!this.versionedAdoption(run)) return;
    const availability = comparisonAdoptionEligibility(run, route);
    if (availability !== "eligible" && availability !== "adopted") {
      throw new ComparisonError("comparison-stale-result", "\u6B64\u7ED3\u679C\u672C\u8F6E\u672A\u91C7\u7EB3\uFF0C\u8BF7\u7EE7\u7EED\u5BF9\u8BDD\u5E76\u7B49\u5F85\u65B0\u56DE\u590D\u5B8C\u6210\u540E\u518D\u91C7\u7EB3\u3002");
    }
  }
  assertAdoptedIntegrationResult(run, route) {
    if (!this.versionedAdoption(run)) return;
    const result = route.result ?? route.restoredResult;
    if (result && result.id !== run.selection?.resultId) {
      throw new ComparisonError("comparison-stale-result", "\u7A97\u53E3\u5DF2\u6709\u65B0\u56DE\u590D\uFF0C\u8BF7\u5148\u91C7\u7EB3\u5F53\u524D\u7ED3\u679C\uFF0C\u518D\u5408\u5165\u6216\u63A5\u7EED\u5230\u4E3B\u7EBF\u3002");
    }
  }
  adoptedIntegrationDecision(run, routeIds, merge) {
    const selection = run.selection;
    if (!this.host.directWorktreeCleanupOnly || run.entry !== "standalone" || !run.nativeWorkbench || run.chatOnly || merge || !selection || !Array.isArray(routeIds) || routeIds.length !== 1 || routeIds[0] !== selection.routeId) {
      throw new ComparisonError("bad-state", "\u8BF7\u5728\u72EC\u7ACB\u5DE5\u4F5C\u53F0\u4E2D\u91C7\u7EB3\u4E00\u4E2A\u7A97\u53E3\uFF0C\u7136\u540E\u63A5\u7EED\u5230\u5176\u539F\u9879\u76EE\u4E3B\u7EBF\u3002");
    }
    return selectionKey(selection);
  }
  assertTaskIntegrationAdoption(db, id, routeIds, decisionId) {
    const run = db.runs.find((item) => item.id === id);
    const selection = run?.selection;
    const route = run?.routes.find((candidate) => candidate.id === selection?.routeId);
    const active = run && continuationCheckpoint(db, run.taskId);
    if (!this.host.directWorktreeCleanupOnly || !run?.nativeWorkbench || run.entry !== "task" || run.chatOnly || !selection || !route || !Array.isArray(routeIds) || routeIds.length !== 1 || routeIds[0] !== route.id || selectionKey(selection) !== decisionId || selection.sessionId !== route.sessionId || active?.runId !== id || active.routeId !== route.id || active.sessionId !== route.sessionId || active.decisionId !== decisionId) {
      throw new ComparisonError("comparison-stale-selection", "\u91C7\u7EB3\u8BB0\u5F55\u6216\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u672C\u6B21\u5408\u5165\u3002");
    }
    this.assertAdoptedIntegrationResult(run, route);
  }
  async checkTaskIntegrationAdoption(run, routeIds, decisionId, merge, hasContinuation) {
    if (decisionId === void 0) return;
    if (merge || hasContinuation) throw new ComparisonError("bad-request", "\u4EFB\u52A1\u91C7\u7EB3\u5408\u5165\u9700\u4F7F\u7528\u5DF2\u7ED1\u5B9A\u7684\u4E3B\u7EBF\u76EE\u5F55\u3002");
    this.assertTaskIntegrationAdoption(await this.store.read(), run.id, routeIds, decisionId);
  }
  async integrationContinuationSource(run, merge, selected, sources, resultId, decisionId = merge?.decisionId) {
    if (resultId && (merge?.decisionId || run.entry !== "standalone" || !run.nativeWorkbench || run.chatOnly || selected.length !== 1)) {
      throw new ComparisonError("bad-state", "\u8BF7\u9009\u62E9\u72EC\u7ACB\u5DE5\u4F5C\u53F0\u4E2D\u7684\u4E00\u4E2A\u5DF2\u5B8C\u6210\u7ED3\u679C\u3002");
    }
    if (!merge?.decisionId && (run.entry !== "standalone" || !run.nativeWorkbench || run.chatOnly || selected.length !== 1)) return;
    const route = decisionId ? selected.find((item) => item.id === run.selection?.routeId) : selected[0];
    if (!route) throw new ComparisonError("bad-state", "\u8BF7\u5C06\u5F53\u524D\u91C7\u7EB3\u7A97\u53E3\u7EB3\u5165\u672C\u6B21\u5408\u5165\u3002");
    this.assertIntegrationResult(route, resultId);
    if (decisionId) this.assertAdoptedIntegrationResult(run, route);
    else if (resultId) this.assertIntegrationAdoptionResult(run, route);
    this.assertMergeSelection(await this.store.read(), run.id, route.id, route.sessionId, decisionId);
    const source = sources.find((item) => item.ref === route.id);
    return {
      routeId: route.id,
      sessionId: route.sessionId,
      attempt: route.attempt,
      cwd: source.cwd,
      branch: source.branch,
      head: source.commit,
      ...resultId ? { resultId } : {}
    };
  }
  finishIntegrationIntent(id, intent, warning, view) {
    return this.mutate(id, (run) => {
      const pending = run.integrationIntents?.find((item) => item.id === intent.id && item.after === intent.after);
      if (!pending) return;
      const receipts = run.integrations ??= [];
      if (!receipts.some((item) => item.id === pending.id)) receipts.push({ ...pending, at: now(), warning });
      run.integrationIntents = run.integrationIntents.filter((item) => item.id !== pending.id);
      if (!run.integrationIntents.length) delete run.integrationIntents;
    }, false, view);
  }
  async applyIntegration(id, fingerprint, routeIds, merge, continuationResultId, continueInTarget = false, taskAdoptionDecisionId) {
    return this.locked(id, async () => {
      await this.refresh(id);
      const run = await this.read(id);
      this.requireActiveRun(run);
      const adoptedDecisionId = continueInTarget ? this.adoptedIntegrationDecision(run, routeIds, merge) : void 0;
      await this.checkTaskIntegrationAdoption(run, routeIds, taskAdoptionDecisionId, merge, continueInTarget || Boolean(continuationResultId));
      const decisionId = adoptedDecisionId ?? taskAdoptionDecisionId ?? merge?.decisionId;
      if (!fingerprint.startsWith(id + ":")) throw new ComparisonError("bad-state", "\u5408\u5165\u9884\u89C8\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      const prior = run.integrations?.find((record) => record.fingerprint === fingerprint);
      if (prior) {
        if (!isDeepStrictEqual(routeIds, prior.sources.map((source) => source.routeId)) || prior.continuationSource?.resultId !== continuationResultId || Boolean(prior.continueInTarget) !== continueInTarget || Boolean(prior.decisionId) !== Boolean(decisionId) || (continueInTarget || taskAdoptionDecisionId !== void 0) && prior.decisionId !== decisionId || Boolean(merge) !== fingerprint.includes(":merge:") || merge && (prior.continuationSource && prior.decisionId !== merge.decisionId || prior.target.branch !== merge.targetBranch || prior.target.cwd !== merge.targetCwd)) {
          throw new ComparisonError("stale-preview", "\u6240\u9009\u7A97\u53E3\u4E0E\u672C\u6B21\u786E\u8BA4\u4E0D\u7B26\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        }
        if (!run.mergeTarget || !await integrationBranchContains(prior.target, run.mergeTarget.repositoryIdentity).catch(() => false)) {
          return { applied: false, steps: [], receipt: prior, error: "\u65E0\u6CD5\u5728\u76EE\u6807\u5206\u652F\u786E\u8BA4\u4E0A\u6B21\u5408\u5165\u7684\u63D0\u4EA4\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002" };
        }
        return {
          applied: true,
          target: prior.target,
          steps: prior.sources.map((source) => ({
            ref: source.routeId,
            status: prior.continueInTarget && source.included ? "included" : "merged"
          })),
          warning: prior.warning,
          receipt: prior
        };
      }
      const gitFingerprint = fingerprint.slice(id.length + 1).split(":", 1)[0];
      const target = await this.integrationTarget(run, merge);
      const { selected, sources } = await this.integrationSources(run, target.checkout.cwd, routeIds);
      const continuationSource = await this.integrationContinuationSource(run, merge, selected, sources, continuationResultId, decisionId);
      if (fingerprint !== this.integrationFingerprint(run, gitFingerprint, merge, continuationSource, adoptedDecisionId, taskAdoptionDecisionId)) {
        throw new ComparisonError("stale-preview", "\u5408\u5165\u9884\u89C8\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      }
      await this.assertIntegrationIdle(run, selected, target.checkout.cwd);
      let intent;
      const result = await applyIntegration(
        target.identity,
        target.checkout,
        sources,
        gitFingerprint,
        async (preview, destination) => {
          await this.assertIntegrationIdle(run, selected, target.checkout.cwd);
          const pending = run.integrationIntents?.find((record2) => record2.fingerprint === fingerprint);
          const checkoutAlreadyIncluded = continueInTarget && preview.steps[0]?.status === "included";
          const record = {
            id: pending?.id ?? randomUUID(),
            fingerprint,
            at: now(),
            target: destination,
            before: target.checkout.head,
            after: destination.head,
            ...continuationSource || taskAdoptionDecisionId ? { decisionId } : {},
            ...continuationSource ? { continuationSource } : {},
            ...continueInTarget ? { continueInTarget: true } : {},
            sources: sources.map((source, index) => {
              const route = selected[index];
              const allocation = route.allocatedWorktree;
              const step = preview.steps[index]?.status;
              const worktree = this.supportsWorkbenchCleanup && (step === "clean" || checkoutAlreadyIncluded) && allocation?.linked?.ready && allocation.path === route.repoRoot && allocation.branch === source.branch ? {
                path: allocation.path,
                cwd: source.cwd,
                branch: source.branch,
                sessionId: route.sessionId,
                attempt: route.attempt
              } : void 0;
              return {
                routeId: source.ref,
                label: source.label,
                commit: source.commit,
                ...step === "included" && (checkoutAlreadyIncluded || this.supportsWorkbenchCleanup) ? { included: true } : {},
                ...worktree ? { worktree } : {}
              };
            })
          };
          await this.store.update((db) => {
            const saved2 = db.runs.find((item) => item.id === id);
            if (taskAdoptionDecisionId) this.assertTaskIntegrationAdoption(db, id, routeIds, taskAdoptionDecisionId);
            if (continuationSource) {
              const { saved: saved3, route } = this.assertMergeSelection(db, id, continuationSource.routeId, continuationSource.sessionId, decisionId);
              this.assertIntegrationResult(route, continuationSource.resultId);
              if (decisionId) this.assertAdoptedIntegrationResult(saved3, route);
            }
            if (checkoutAlreadyIncluded) {
              const receipts = saved2.integrations ??= [];
              const prior2 = receipts.find((item) => item.fingerprint === fingerprint);
              if (prior2) {
                intent = prior2;
                return;
              }
              receipts.push(record);
            } else {
              saved2.integrationIntents = [...(saved2.integrationIntents ?? []).filter((item) => item.id !== record.id), record];
            }
            saved2.updatedAt = now();
          });
          intent ??= record;
        },
        Boolean(continuationSource && !merge?.decisionId),
        continueInTarget
      );
      if (!intent || !result.applied) return result;
      const saved = intent.continueInTarget && intent.sources[0]?.included ? await this.read(id) : await this.finishIntegrationIntent(id, intent, result.warning);
      const stored = saved.integrations?.find((record) => record.id === intent.id);
      if (stored) await this.refreshSavedIntegrationReceipt(saved, stored).catch(() => void 0);
      const receipt = (await this.read(id)).integrations?.find((record) => record.id === intent.id);
      return { ...result, receipt };
    });
  }
  async cleanupAfterIntegration(id, integrationId) {
    if (!this.supportsWorkbenchCleanup) throw new ComparisonError("bad-state", "\u5F53\u524D\u5BBF\u4E3B\u672A\u542F\u7528\u5408\u5165\u540E\u7684\u5DE5\u4F5C\u6811\u6E05\u7406\u3002");
    return this.locked(id, () => this.locked("worktree:allocation", async () => {
      const run = await this.read(id);
      this.requireActiveRun(run);
      this.assertDirectCleanupArchive(run, false);
      const receipt = run.integrations?.find((record) => record.id === integrationId);
      const identity = run.mergeTarget?.repositoryIdentity;
      if (!receipt || !identity) throw new ComparisonError("not-found", "\u627E\u4E0D\u5230\u5DF2\u5B8C\u6210\u7684\u5408\u5165\u8BB0\u5F55\u3002", 404);
      const assertMerged = async () => {
        if (receipt.after !== receipt.target.head || !await integrationBranchContains(receipt.target, identity).catch(() => false)) {
          throw new ComparisonError("stale-preview", "\u76EE\u6807\u5206\u652F\u5DF2\u53D8\u5316\uFF0C\u65E0\u6CD5\u786E\u8BA4\u672C\u6B21\u5408\u5165\u7684\u63D0\u4EA4\u3002");
        }
      };
      await assertMerged();
      const removed = [];
      const kept = [];
      for (const source of receipt.sources) {
        try {
          if (source.included && (!receipt.continueInTarget || receipt.before !== receipt.after)) {
            throw new ComparisonError("bad-state", "\u6B64\u7A97\u53E3\u7684\u63D0\u4EA4\u5DF2\u7531\u5176\u4ED6\u6240\u9009\u7A97\u53E3\u5E26\u5165\uFF0C\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\u3002");
          }
          const binding = source.worktree;
          const handoff = receipt.continuationSource?.routeId === source.routeId ? receipt.continuationSource : void 0;
          const continuation = handoff && receipt.continuation;
          if (!continuation?.completedAt && (receipt.continueInTarget || handoff?.resultId || continuation)) {
            throw new ComparisonError("busy", "\u8BF7\u5148\u5B8C\u6210\u5BF9\u8BDD\u63A5\u7EED\uFF0C\u539F\u5DE5\u4F5C\u6811\u4F1A\u4FDD\u7559\u3002");
          }
          const current = await this.read(id);
          let route = current.routes.find((candidate) => candidate.id === source.routeId);
          if (!binding || !route || within2(binding.path, receipt.target.cwd)) {
            throw new ComparisonError("stale-preview", "\u65E0\u6CD5\u6838\u5B9E\u672C\u6B21\u5408\u5165\u65F6\u7684\u5DE5\u4F5C\u6811\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
          }
          const retained = continuation?.completedAt && continuation.sourceSessionId === binding.sessionId && handoff?.sessionId === binding.sessionId && handoff.attempt === binding.attempt && route.priorAttempts?.some((attempt) => attempt.sessionId === binding.sessionId && attempt.cwd === binding.cwd && attempt.branch === binding.branch) ? current.retainedWorktrees?.find((tree) => tree.routeId === source.routeId && tree.sessionId === binding.sessionId && tree.path === binding.path && tree.cwd === binding.cwd && tree.routeKey === `${source.routeId}-${binding.attempt}`) : void 0;
          const allocation = retained ? retained.allocation : route.allocatedWorktree;
          if (!retained && (route.detachedAt || route.sessionId !== binding.sessionId || route.attempt !== binding.attempt || route.repoRoot !== binding.path || route.cwd !== binding.cwd) || !allocation?.linked?.ready || allocation.path !== binding.path || allocation.branch !== binding.branch) {
            throw new ComparisonError("stale-preview", "\u65E0\u6CD5\u6838\u5B9E\u672C\u6B21\u5408\u5165\u65F6\u7684\u5DE5\u4F5C\u6811\uFF0C\u76EE\u5F55\u4F1A\u4FDD\u7559\u3002");
          }
          if (retained?.directDeleteIntent || retained?.quarantinePath || retained?.recyclePending) {
            throw new ComparisonError("busy", "\u6B64\u5DE5\u4F5C\u6811\u53E6\u6709\u672A\u5B8C\u6210\u7684\u6E05\u7406\uFF0C\u8BF7\u5148\u6838\u5BF9\u3002");
          }
          if (!retained && route.directDeleteIntent) {
            await this.reconcileDirectDelete(id, route.id);
            route = (await this.read(id)).routes.find((candidate) => candidate.id === source.routeId);
            if (route.directDeleteIntent) throw new ComparisonError("busy", "\u4E0A\u6B21\u5220\u9664\u7684\u72B6\u6001\u5F85\u6838\u5BF9\uFF0C\u8BF7\u5148\u5237\u65B0\u5DE5\u4F5C\u53F0\u3002");
          }
          if (!(retained ? retained.purgedAt : route.purgedAt)) {
            const cleanupId = gitCleanupId(binding.path);
            const released = retained ? (await this.store.read()).releasedGitCheckouts?.[cleanupId] : route.releasedWorktree;
            const verify = async (proof) => {
              if (proof.path !== binding.path || proof.branch !== binding.branch || proof.commit !== source.commit || !await gitLine(receipt.target.cwd, ["merge-base", "--is-ancestor", source.commit, receipt.after]).then(() => true, () => false)) {
                throw new ComparisonError("stale-preview", "\u7A97\u53E3\u5206\u652F\u5DF2\u6709\u53D8\u5316\uFF0C\u6216\u65E0\u6CD5\u786E\u8BA4\u8BE5\u63D0\u4EA4\u5DF2\u5408\u5165\u3002");
              }
              await assertMerged();
            };
            if (released) await verify(released);
            let fingerprint = released?.fingerprint;
            if (!fingerprint) {
              const [item] = (await this.previewGitProjectCleanup(current.sourceCwd, cleanupId, allocation)).items;
              if (!item?.canRemove || !item.fingerprint) throw new ComparisonError("stale-preview", item?.reason ?? "Git \u5DE5\u4F5C\u6811\u767B\u8BB0\u5DF2\u53D8\u5316\u3002");
              fingerprint = item.fingerprint;
            }
            await this.deleteGitProjectCheckout(current.sourceCwd, cleanupId, fingerprint, void 0, async (proof) => {
              this.assertCheckoutAllocation(proof, await readWorktreeRepositoryEvidence(proof.repository), allocation);
              await verify(proof);
            });
            if (retained) await this.mutate(id, (saved) => this.updateRetainedWorktree(saved, retained.id, {
              purgedAt: now(),
              directoryReleased: true,
              directDeleteFingerprint: fingerprint
            }));
          }
          removed.push(source.routeId);
        } catch (error) {
          kept.push({ routeId: source.routeId, reason: message(error) });
        }
      }
      return { removed, kept };
    }));
  }
  async previewIntegration(id, routeIds, merge, continuationResultId, continueInTarget = false, beforeAdoption = false, taskAdoptionDecisionId) {
    return this.locked(id, async () => {
      const selectedRoutes = this.host.directWorktreeCleanupOnly && Array.isArray(routeIds) && routeIds.length && routeIds.every((routeId) => typeof routeId === "string") ? new Set(routeIds) : void 0;
      await this.refresh(id, false, selectedRoutes ? "workbench" : void 0, selectedRoutes);
      const run = await this.read(id);
      this.requireActiveRun(run);
      const empty = {
        target: {
          cwd: merge?.targetCwd ?? run.mergeTarget?.cwd ?? run.sourceCwd,
          branch: merge?.targetBranch,
          head: ""
        },
        steps: [],
        canApply: false,
        fingerprint: ""
      };
      try {
        if (beforeAdoption && (!continueInTarget || !this.host.directWorktreeCleanupOnly || run.entry !== "standalone" || !run.nativeWorkbench || run.chatOnly || merge || !Array.isArray(routeIds) || routeIds.length !== 1)) {
          throw new ComparisonError("bad-state", "\u8BF7\u5728\u72EC\u7ACB\u5DE5\u4F5C\u53F0\u4E2D\u9009\u62E9\u4E00\u4E2A\u7A97\u53E3\u9884\u89C8\u5408\u5165\u4E3B\u7EBF\u3002");
        }
        const adoptedDecisionId = continueInTarget && !beforeAdoption ? this.adoptedIntegrationDecision(run, routeIds, merge) : void 0;
        await this.checkTaskIntegrationAdoption(
          run,
          routeIds,
          taskAdoptionDecisionId,
          merge,
          continueInTarget || beforeAdoption || Boolean(continuationResultId)
        );
        if (run.mergeTarget) {
          const ids = Array.isArray(routeIds) ? routeIds : [];
          const routes = run.routes.filter((route) => ids.includes(route.id));
          const sourceBranches = new Set(routes.map((route) => route.branch));
          const sourceRoots = new Set(routes.map((route) => route.repoRoot ?? route.cwd));
          const worktrees = await registeredWorktrees(run.mergeTarget.cwd, { includeRoot: true });
          empty.targets = worktrees.flatMap((tree) => tree.branch && !sourceBranches.has(tree.branch) && !sourceRoots.has(tree.path) ? [{ cwd: tree.path, branch: tree.branch }] : []);
        }
        const target = await this.integrationTarget(run, merge);
        const { selected, sources } = await this.integrationSources(run, target.checkout.cwd, routeIds);
        const continuationSource = await this.integrationContinuationSource(
          run,
          merge,
          selected,
          sources,
          continuationResultId,
          adoptedDecisionId ?? merge?.decisionId
        );
        await this.assertIntegrationIdle(run, selected, target.checkout.cwd);
        const preview = await previewIntegration(target.identity, target.checkout, sources, Boolean(continuationSource && !merge?.decisionId), continueInTarget);
        if (preview.uncommitted) {
          const cwd = preview.uncommitted.cwd;
          const sessionId = selected.find((route) => route.cwd === cwd)?.sessionId ?? (await this.native.readSessionReferences(cwd).catch(() => [])).find((ref) => !ref.archived)?.sessionId;
          preview.uncommitted.sessionId = sessionId;
        }
        return {
          ...preview,
          targets: empty.targets,
          ...preview.canApply && (continueInTarget || this.host.directWorktreeCleanupOnly && run.nativeWorkbench && run.entry === "task") && { gitFingerprint: preview.fingerprint },
          fingerprint: preview.canApply && !beforeAdoption ? this.integrationFingerprint(run, preview.fingerprint, merge, continuationSource, adoptedDecisionId, taskAdoptionDecisionId) : ""
        };
      } catch (error) {
        return { ...empty, reason: message(error) };
      }
    });
  }
  async continueAfterMerge(id, mergeId, confirmedHead) {
    return this.continueFromMergeReceipt(id, mergeId, "merges", confirmedHead);
  }
  async continueAfterIntegration(id, integrationId, confirmedHead) {
    return this.continueFromMergeReceipt(id, integrationId, "integrations", confirmedHead);
  }
  async readMergeContinuationReceipt(id, receiptId, collection) {
    const find = (run2) => (collection ? run2[collection] : [...run2.merges ?? [], ...run2.integrations ?? []])?.find((item) => item.id === receiptId);
    const saved = await this.read(id);
    this.requireActiveRun(saved);
    const previous = find(saved);
    if (!previous || "status" in previous && previous.status !== "applied") await this.refreshMerges(id);
    else if (!previous.continuation?.completedAt && (previous.continuationSource?.resultId || this.versionedAdoption(saved) && (previous.continuationSource || previous.continueInTarget))) await this.refresh(id);
    const db = await this.store.read();
    const run = db.runs.find((item) => item.id === id);
    const receipt = find(run);
    const decisionId = receipt?.decisionId ?? receipt?.continuation?.decisionId;
    let source = receipt?.continuationSource;
    if (receipt && "status" in receipt && receipt.status === "applied" && receipt.appliedAt && receipt.continueInTarget) {
      const route = run.routes.find((item) => item.id === receipt.routeId);
      if (!source && route && (receipt.continuation || !route.priorAttempts?.length)) {
        source = {
          ...receipt.source,
          routeId: route.id,
          sessionId: receipt.continuation?.sourceSessionId ?? route.sessionId,
          attempt: route.attempt
        };
      }
    }
    if (!receipt || !source || !run.mergeTarget || !decisionId && (!("sources" in receipt) || receipt.sources.length !== 1 || run.entry !== "standalone") || "status" in receipt && (receipt.status !== "applied" || !receipt.appliedAt || !receipt.continueInTarget) || "sources" in receipt && !receipt.sources.some((item) => item.routeId === source.routeId && item.commit === source.head)) {
      throw new ComparisonError("bad-state", "\u5F53\u524D\u91C7\u7EB3\u7A97\u53E3\u6CA1\u6709\u53EF\u63A5\u7EED\u7684\u5408\u5165\u56DE\u6267\u3002");
    }
    return { db, run, receipt, decisionId, source, repoIdentity: run.mergeTarget.repositoryIdentity };
  }
  async previewMergeContinuation(id, receiptId) {
    return this.locked(id, async () => {
      const { db, run, receipt, decisionId, source, repoIdentity } = await this.readMergeContinuationReceipt(id, receiptId);
      if (receipt.continuation?.completedAt) throw new ComparisonError("bad-state", "\u6B64\u5BF9\u8BDD\u5DF2\u63A5\u7EED\u3002");
      const { route } = this.assertMergeSelection(db, id, source.routeId, source.sessionId, decisionId);
      this.assertIntegrationResult(route, source.resultId);
      if (decisionId) this.assertAdoptedIntegrationResult(run, route);
      else this.assertIntegrationAdoptionResult(run, route);
      const target = receipt.target;
      const head = await readMergedCheckoutHead(repoIdentity, { ...target, head: receipt.continuation?.targetHead ?? target.head });
      if (!head) throw new ComparisonError("source-changed", "\u8BF7\u786E\u8BA4\u76EE\u6807\u5DE5\u4F5C\u6811\u5E72\u51C0\uFF0C\u4E14\u68C0\u51FA\u7684\u76EE\u6807\u5206\u652F\u4ECD\u5305\u542B\u5DF2\u786E\u8BA4\u7684\u63D0\u4EA4\u3002");
      return { ...target, head };
    });
  }
  async continueFromMergeReceipt(id, receiptId, collection, confirmedHead) {
    return this.locked(id, async () => {
      const { db, run, receipt, decisionId, source, repoIdentity } = await this.readMergeContinuationReceipt(id, receiptId, collection);
      const { routeId, sessionId: sourceSessionId } = source;
      const previousSelection2 = continuationCheckpoint(db, run.taskId);
      const assertSource = (current, sessionId2) => {
        if (!decisionId && !isDeepStrictEqual(previousSelection2, continuationCheckpoint(current, run.taskId))) {
          throw new ComparisonError("comparison-stale-selection", "\u5F53\u524D\u7EE7\u7EED\u7684\u5BF9\u8BDD\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002");
        }
        return this.assertMergeSelection(current, id, routeId, sessionId2, decisionId);
      };
      const { target, continuation } = receipt;
      const boundTarget = { ...target, head: continuation?.targetHead ?? target.head };
      const continuationTarget = { ...target, head: confirmedHead ?? target.head };
      const checkTarget = async () => {
        if (!await isExactMergeTarget(repoIdentity, continuationTarget)) {
          throw new ComparisonError("source-changed", "\u76EE\u6807\u5206\u652F\u3001\u63D0\u4EA4\u6216\u6587\u4EF6\u5DF2\u53D8\u5316\u3002\u8BF7\u6838\u5BF9\u76EE\u6807\u5DE5\u4F5C\u6811\u548C\u5F53\u524D\u63D0\u4EA4\u540E\u91CD\u8BD5\u3002");
        }
      };
      if (continuation?.completedAt) {
        const sessionId2 = `session-comparison-${routeId}-${continuation.attempt}`;
        const { route: route2 } = assertSource(db, sessionId2);
        if (route2.cwd !== target.cwd || route2.branch !== target.branch || (continuation.sessionId ?? receipt.targetSessionId) !== sessionId2) {
          throw new ComparisonError("source-changed", "\u91C7\u7EB3\u7A97\u53E3\u5DF2\u4ECE\u5408\u5165\u540E\u7684\u4F1A\u8BDD\u5207\u6362\u3002");
        }
        const resumed2 = await this.native.observe(sessionId2);
        if (resumed2.sessionId !== sessionId2 || resumed2.cwd !== target.cwd) {
          throw new ComparisonError("source-changed", "\u63A5\u7EED\u4F1A\u8BDD\u7684\u76EE\u5F55\u5DF2\u53D8\u5316\u3002");
        }
        if (!await readMergedCheckoutHead(repoIdentity, boundTarget)) {
          throw new ComparisonError("source-changed", "\u63A5\u7EED\u4F1A\u8BDD\u6240\u5728\u7684\u76EE\u6807\u5206\u652F\u6216\u5DE5\u4F5C\u6811\u5DF2\u53D8\u5316\u3002");
        }
        await this.restoreContinuationPermissions();
        return { run, routeId, sessionId: sessionId2 };
      }
      const { route } = assertSource(db, sourceSessionId);
      if (!decisionId) this.assertIntegrationAdoptionResult(run, route);
      const checkSource = async () => {
        const activity = await this.mergeActivity(route, target.cwd);
        if (activity) throw new ComparisonError(activity.status === "source-unavailable" ? "source-changed" : "busy", activity.reason);
      };
      const checkSourceBinding = (candidate) => {
        this.assertIntegrationResult(candidate, source.resultId);
        if (decisionId) this.assertAdoptedIntegrationResult(run, candidate);
        if (candidate.cwd !== source.cwd || candidate.branch && candidate.branch !== source.branch || candidate.attempt !== source.attempt || continuation && continuation.sourceSessionId !== sourceSessionId) {
          throw new ComparisonError("source-changed", "\u91C7\u7EB3\u7A97\u53E3\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5728\u539F\u5BF9\u8BDD\u4E2D\u6838\u5BF9\u3002");
        }
      };
      checkSourceBinding(route);
      if (confirmedHead) {
        if (confirmedHead !== await readMergedCheckoutHead(repoIdentity, boundTarget)) {
          throw new ComparisonError("source-changed", "\u5F53\u524D\u76EE\u6807\u63D0\u4EA4\u4E0E\u786E\u8BA4\u65F6\u4E0D\u7B26\u3002\u8BF7\u91CD\u65B0\u6838\u5BF9\u5F53\u524D\u63D0\u4EA4\u3002");
        }
      } else {
        if (boundTarget.head !== target.head) throw new ComparisonError("source-changed", "\u8BF7\u6838\u5BF9\u5E76\u786E\u8BA4\u5F53\u524D\u76EE\u6807\u63D0\u4EA4\u540E\u518D\u63A5\u7EED\u3002");
        await checkTarget();
      }
      await checkSource();
      const sourceCheckout = { cwd: route.repoRoot ?? source.cwd, branch: source.branch, head: source.head };
      if (!await isExactMergeTarget(repoIdentity, sourceCheckout)) {
        throw new ComparisonError("source-changed", "\u539F\u7A97\u53E3\u7684\u5DE5\u4F5C\u6811\u3001\u5206\u652F\u6216\u63D0\u4EA4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5728\u539F\u5BF9\u8BDD\u4E2D\u6838\u5BF9\u3002");
      }
      const events = await this.native.readDurableEvents(sourceSessionId);
      const atSeq = events.reduce((previous, event) => event.type === "workspace/changes" ? previous : event.seq, -1);
      if (atSeq < 0) throw new ComparisonError("bad-state", "\u6240\u9009\u5BF9\u8BDD\u6CA1\u6709\u53EF\u63A5\u7EED\u7684\u5B8C\u6574\u5386\u53F2\u3002");
      validateBoundary(events, atSeq);
      const prefix = events.slice(0, atSeq + 1);
      const historyFingerprint = createHash5("sha256").update(JSON.stringify(prefix)).digest("hex");
      const model = await this.native.readSelectedModel(sourceSessionId);
      if (continuation && (continuation.atSeq !== atSeq || !isDeepStrictEqual(continuation.model, model) || continuation.historyFingerprint && continuation.historyFingerprint !== historyFingerprint)) {
        throw new ComparisonError("source-changed", "\u63A5\u7EED\u671F\u95F4\u539F\u5BF9\u8BDD\u6709\u65B0\u8FDB\u5EA6\uFF0C\u5DF2\u4FDD\u7559\u539F\u5BF9\u8BDD\u3002");
      }
      const previousContinuations = [
        ...(run.merges ?? []).filter((item) => item.routeId === routeId),
        ...(run.integrations ?? []).filter((item) => item.continuationSource?.routeId === routeId || item.sources.some((source2) => source2.routeId === routeId))
      ];
      const sameAttempt = continuation && boundTarget.head === continuationTarget.head;
      const pending = sameAttempt ? continuation : {
        sourceSessionId,
        attempt: Math.max(
          route.attempt,
          route.workspaceAttempt ?? 0,
          ...(route.implementationPreparationHistory ?? []).map((item) => item.attempt),
          ...previousContinuations.map((item) => item.continuation?.attempt ?? 0)
        ) + 1,
        atSeq,
        ...model ? { model } : {},
        historyFingerprint,
        targetHead: continuationTarget.head
      };
      if (!sameAttempt) {
        await this.store.update((db2) => {
          const { saved, route: route2 } = assertSource(db2, sourceSessionId);
          checkSourceBinding(route2);
          const stored = saved[collection]?.find((item) => item.id === receiptId);
          if (!stored || !isDeepStrictEqual(stored.continuation, continuation)) {
            throw new ComparisonError("bad-state", "\u5408\u5165\u63A5\u7EED\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002");
          }
          stored.continuation = pending;
          saved.updatedAt = now();
        });
      }
      const snapshot = await captureCommittedComparisonSnapshot(target.cwd);
      if (snapshot.baseCommit !== continuationTarget.head || snapshot.repositoryIdentity !== repoIdentity) {
        throw new ComparisonError("source-changed", "\u76EE\u6807\u7248\u672C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5148\u6838\u5BF9\u5408\u5165\u540E\u7684\u76EE\u6807\u76EE\u5F55\u3002");
      }
      await checkSource();
      await checkTarget();
      const sessionId = `session-comparison-${routeId}-${pending.attempt}`;
      const created = await this.native.createCandidate({
        sessionId,
        sourceSessionId,
        atSeq,
        cwd: target.cwd,
        repoRoot: target.cwd,
        mode: "plan",
        nativeWorkbench: true,
        standalone: true,
        mergeContinuation: true,
        title: route.title,
        runId: id,
        model: pending.model,
        instruction: route.instruction,
        testCommand: run.testCommand,
        ...run.layout ? { layoutManaged: true } : {}
      });
      if (created.sessionId !== sessionId) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u540C\u7684\u63A5\u7EED\u4F1A\u8BDD\u3002");
      const resumed = await this.native.observe(sessionId);
      const latest = await this.native.readDurableEvents(sourceSessionId);
      const latestModel = await this.native.readSelectedModel(sourceSessionId);
      if (resumed.sessionId !== sessionId || resumed.cwd !== target.cwd || !isDeepStrictEqual(latest.slice(0, atSeq + 1), prefix) || latest.slice(atSeq + 1).some((event) => event.type !== "workspace/changes") || !isDeepStrictEqual(latestModel, pending.model) || !await isExactMergeTarget(repoIdentity, sourceCheckout)) {
        throw new ComparisonError("source-changed", "\u65E0\u6CD5\u786E\u8BA4\u63A5\u7EED\u76EE\u5F55\uFF0C\u6216\u539F\u5BF9\u8BDD\u6709\u65B0\u8FDB\u5EA6\u3002\u539F\u5BF9\u8BDD\u5DF2\u4FDD\u7559\u3002");
      }
      const replyBoundaries = !decisionId ? await this.captureAdoptionReplyBoundaries(run) : void 0;
      const updated = await withTargetWorktreeLock(target.cwd, async () => {
        await checkSource();
        await checkTarget();
        return this.store.update((db2) => {
          const { saved, route: candidate } = assertSource(db2, sourceSessionId);
          checkSourceBinding(candidate);
          const stored = saved[collection]?.find((item) => item.id === receiptId);
          if (!stored || !isDeepStrictEqual(stored.continuation, pending) || !isDeepStrictEqual(stored.target, target) || saved.mergeTarget?.repositoryIdentity !== repoIdentity) {
            throw new ComparisonError("bad-state", "\u5408\u5165\u63A5\u7EED\u8BB0\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002");
          }
          if (!decisionId) {
            this.assertIntegrationAdoptionResult(saved, candidate);
            recordRouteSelection(db2, saved, candidate, candidate.result?.id, true, replyBoundaries);
          }
          this.keepPreviousManagedWorktree(saved, candidate, target.cwd);
          this.retireWorkspaceTransition(saved, candidate);
          recordAttempt(candidate);
          Object.assign(candidate, {
            sessionId,
            attempt: pending.attempt,
            cwd: target.cwd,
            repoRoot: target.cwd,
            workspace: { mode: "existing", path: target.cwd },
            branch: target.branch,
            workspaceSnapshot: snapshot,
            inheritedThroughSeq: atSeq,
            model: pending.model,
            phase: "idle",
            observedWorkspace: void 0,
            error: void 0
          });
          saved.selection.sessionId = sessionId;
          saved.selection.replyBoundaries?.push({ sessionId, seq: atSeq });
          stored.continuation = { ...pending, sessionId, completedAt: now(), decisionId: selectionKey(saved.selection) };
          if (continuationTarget.head === target.head) {
            stored.targetSessionId = sessionId;
            if (stored.verification) stored.verification = {
              ...stored.verification,
              sourceAtSeq: lastSourceEvent(resumed) ?? -1,
              endSeq: void 0
            };
          } else {
            stored.targetChanged = true;
          }
          saved.updatedAt = now();
          db2.continuations[saved.taskId] = { sessionId, runId: id, routeId };
          return structuredClone(saved);
        });
      });
      await this.restoreContinuationPermissions();
      return { run: updated, routeId, sessionId };
    });
  }
  async finishMainlineApplication(run, intent, result, recovered = false) {
    const targetSessionId = intent.targetSessionId ?? run.sourceSessionId;
    const source = await this.native.observe(targetSessionId).catch(() => void 0);
    const sameDirectory = source?.cwd === run.sourceCwd;
    const sourceAtSeq = Math.max(intent.sourceAtSeq, (source && lastSourceEvent(source)) ?? -1);
    const snapshot = sameDirectory && source && !sourceBusy(source) && source.childrenKnown === true ? await inspectSnapshotSource(run.sourceCwd, { includeUntracked: "all" }).catch(() => void 0) : void 0;
    const testCommand2 = run.testCommand || result.tests.find((test) => test.provenance?.standalone && (test.status === "passed" || test.status === "failed"))?.command;
    const verification = {
      status: "pending",
      command: testCommand2,
      sourceAtSeq,
      version: snapshot && { head: snapshot.head, contentFingerprint: snapshot.contentFingerprint },
      note: !snapshot ? "\u6682\u65F6\u65E0\u6CD5\u786E\u8BA4\u5E94\u7528\u540E\u7684\u76EE\u6807\u4EE3\u7801\u7248\u672C\u3002" : void 0
    };
    const continued = await this.recordMainlineSelection(run, {
      intent,
      continueMainline: sameDirectory,
      result: { routeId: intent.routeId, resultId: intent.resultId, targetSessionId, appliedAt: now(), verification }
    });
    if (continued) {
      await this.restoreContinuationPermissions();
      if (!recovered) await this.cancelOthersAfterAdoption(run, intent.routeId);
    }
    return continued;
  }
  async reconcileMainlineApplication(run, recheck = false) {
    const intent = run.applicationIntent;
    if (!intent || intent.uncertain && !recheck) return;
    const route = run.routes.find((candidate) => candidate.id === intent.routeId);
    const stored = route && this.findResult(route, intent.resultId);
    const baseline = stored && routeBaseline(run, stored.attempt, stored.result);
    const status = baseline && stored.result.snapshot ? await checkComparisonApplication(
      baseline,
      stored.result.snapshot,
      run.sourceCwd,
      intent.gitFingerprint
    ) : "uncertain";
    if (status === "applied" && stored) {
      await this.finishMainlineApplication(run, intent, stored.result, true);
    } else {
      await this.mutate(run.id, (saved) => {
        if (status === "unchanged") saved.applicationIntent = void 0;
        else if (saved.applicationIntent) saved.applicationIntent.uncertain = true;
      });
    }
  }
  async recheckApplication(id) {
    return this.locked(id, async () => {
      await this.reconcileMainlineApplication(await this.read(id), true);
      return this.read(id);
    });
  }
  async previewApplication(id, routeId, resultId, toMainline = false) {
    const { run, result, baseline, targetSessionId, targetName } = await this.applicationContext(id, routeId, resultId, toMainline);
    const preview = await previewComparisonApplication(baseline, result.snapshot, run.sourceCwd);
    const [source, targetBranch] = await Promise.all([
      this.native.observe(targetSessionId),
      gitWorktreeBranch(run.sourceCwd).catch(() => void 0)
    ]);
    const reason = run.applicationIntent ? "\u4E0A\u6B21\u5E94\u7528\u7684\u5199\u5165\u7ED3\u679C\u5F85\u6838\u5BF9\uFF0C\u8BF7\u5148\u68C0\u67E5\u76EE\u6807\u6587\u4EF6\u3002" : source.cwd !== run.sourceCwd ? `${targetName}\u7684\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u76EE\u6807\u3002` : source.childrenKnown !== true ? `${targetName}\u7684\u5B50\u4EFB\u52A1\u72B6\u6001\u672A\u786E\u8BA4\uFF0C\u6682\u4E0D\u80FD\u5E94\u7528\u4EE3\u7801\u3002` : sourceBusy(source) ? `${targetName}\u6216\u5B50\u4EFB\u52A1\u4ECD\u5728\u6267\u884C\u6216\u6392\u961F\uFF0C\u6682\u4E0D\u80FD\u5E94\u7528\u4EE3\u7801\u3002` : void 0;
    const fingerprint = toMainline ? applicationTargetFingerprint(preview.fingerprint, targetSessionId) : preview.fingerprint;
    return {
      ...preview,
      fingerprint,
      targetCwd: run.sourceCwd,
      targetBranch,
      targetSessionId,
      ...reason ? { canApply: false, reason } : {}
    };
  }
  async applyApplication(id, routeId, resultId, fingerprint, toMainline = false) {
    return this.locked(id, async () => {
      if (toMainline) await this.reconcileMainlineApplication(await this.read(id));
      const { run, result, baseline, targetSessionId, targetName } = await this.applicationContext(id, routeId, resultId, toMainline);
      if (run.applicationIntent) throw new ComparisonError("bad-state", "\u8BF7\u5148\u6838\u5BF9\u4E0A\u6B21\u5E94\u7528\u7684\u5199\u5165\u7ED3\u679C\u3002");
      const assertSourceIdle = async () => {
        const source = await this.native.observe(targetSessionId);
        if (sourceBusy(source) || source.childrenKnown !== true) throw new ComparisonError("busy", `${targetName}\u6216\u5B50\u4EFB\u52A1\u4ECD\u5728\u6267\u884C\u3001\u6392\u961F\u6216\u72B6\u6001\u672A\u786E\u8BA4\uFF0C\u6682\u4E0D\u80FD\u5E94\u7528\u4EE3\u7801\u3002`);
        if (source.cwd !== run.sourceCwd) throw new ComparisonError("bad-state", `${targetName}\u7684\u76EE\u5F55\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u76EE\u6807\u3002`);
        return source;
      };
      const operation = {};
      await assertSourceIdle();
      const applied = {
        ...await applyComparisonApplication(
          baseline,
          result.snapshot,
          run.sourceCwd,
          fingerprint,
          async (gitFingerprint) => {
            const source = await assertSourceIdle();
            if (!toMainline) return;
            await this.store.update((db) => {
              const saved = db.runs.find((item) => item.id === id);
              operation.intent = {
                routeId,
                resultId,
                targetSessionId,
                gitFingerprint,
                startedAt: now(),
                sourceAtSeq: lastSourceEvent(source) ?? -1,
                previousContinuation: continuationCheckpoint(db, run.taskId)
              };
              saved.applicationIntent = operation.intent;
            });
            const confirmed = await assertSourceIdle();
            if (lastSourceEvent(confirmed) !== lastSourceEvent(source)) {
              throw new ComparisonError("busy", `\u5199\u5165\u524D${targetName}\u4F1A\u8BDD\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002`);
            }
          },
          toMainline ? (gitFingerprint) => applicationTargetFingerprint(gitFingerprint, targetSessionId) : void 0
        ),
        targetCwd: run.sourceCwd
      };
      if (!operation.intent) return applied;
      if (!applied.applied) {
        await this.reconcileMainlineApplication(await this.read(id));
        const saved = await this.read(id);
        if (saved.appliedResult?.routeId === routeId && saved.appliedResult.resultId === resultId && !saved.applicationIntent) {
          return { ...applied, applied: true, run: saved, sessionId: targetSessionId };
        }
        return { ...applied, run: saved };
      }
      try {
        const continued = await this.finishMainlineApplication(run, operation.intent, result);
        return {
          ...applied,
          run: await this.read(id),
          sessionId: targetSessionId,
          warning: continued ? void 0 : `\u6587\u4EF6\u5DF2\u5E94\u7528\u3002${targetName}\u4F4D\u7F6E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u6838\u5BF9\u7EE7\u7EED\u5165\u53E3\u3002`
        };
      } catch (error) {
        return {
          ...applied,
          sessionId: targetSessionId,
          warning: `\u6587\u4EF6\u5DF2\u5E94\u7528\u3002\u66F4\u65B0\u7EE7\u7EED\u72B6\u6001\u6216\u5F85\u53D1\u961F\u5217\u65F6\u9047\u5230\u95EE\u9898\uFF1A${message(error)}`
        };
      }
    });
  }
  async restoreContinuationPermissions(db) {
    db ??= await this.store.readMetadata();
    const current = /* @__PURE__ */ new Set();
    for (const continuation of Object.values(db.continuations)) {
      const run = db.runs.find((r) => r.id === continuation.runId);
      if (!run?.selection || run.workbenchDeletion || run.selection.routeId !== continuation.routeId || selectedSession(run, run.selection) !== continuation.sessionId) continue;
      current.add(continuation.sessionId);
      this.native.allowComparisonSource?.(
        continuation.sessionId,
        true,
        Date.parse(run.selection.selectedAt),
        run.routes.find((route) => route.id === continuation.routeId)?.implementationEnabled === true
      );
    }
    for (const previous of this.allowedSources) if (!current.has(previous)) this.native.allowComparisonSource?.(previous, false);
    this.allowedSources = current;
  }
  tick(sessionEventsOnly = false) {
    if (this.disposed) return Promise.resolve();
    if (this.tickWork) return this.tickWork;
    const work = this.runTick(sessionEventsOnly);
    this.tickWork = work;
    const settled = () => {
      if (this.tickWork === work) this.tickWork = void 0;
      this.scheduleSessionEventTick();
    };
    void work.then(settled, settled);
    return work;
  }
  async runTick(sessionEventsOnly) {
    const changedSessions = this.pendingTickSessions;
    this.pendingTickSessions = /* @__PURE__ */ new Set();
    const db = await this.store.readMetadata();
    if (!sessionEventsOnly) await this.restoreContinuationPermissions(db);
    const runs = db.runs.filter((run) => run.phase !== "cancelled" && !run.workbenchDeletion);
    const now2 = Date.now();
    const tracked = /* @__PURE__ */ new Set();
    const affected = /* @__PURE__ */ new Set();
    const hasNativeActivity = (run) => run.nativeWorkbench && !run.archivedAt && !run.dismissedAt && !run.gitSetupRequired && !run.workbenchArchiveRollback && run.sourceAtSeq !== void 0 && run.routes.some((route) => route.cwd && !route.cleanedAt && !route.detachedAt && !route.releasedWorktree && changedSessions.has(route.sessionId));
    let active = false;
    for (const run of runs) {
      if (run.archivedAt || run.dismissedAt) continue;
      const sources = [
        run.sourceSessionId,
        ...run.mainline?.children.map((child) => child.sessionId) ?? [],
        ...run.waitingChildren?.map((child) => child.sessionId) ?? [],
        ...run.routes.filter((route) => !route.cleanedAt).map((route) => route.sessionId)
      ];
      for (const source of sources) {
        tracked.add(source);
        if (changedSessions.has(source)) affected.add(run.id);
      }
      active ||= Boolean(!run.gitSetupRequired && (run.phase === "waiting_source" || run.phase === "preparing") || run.mainline?.phase === "running" || run.mainline?.phase === "queued" || run.applicationIntent && !run.applicationIntent.uncertain || run.routes.some((route) => route.dispatches.some((dispatch) => !dispatch.result && unfinishedComparisonPhases.has(dispatch.phase) && dispatch.phase !== "needs-attachments" && (dispatch.phase !== "uncertain" || now2 - Date.parse(dispatch.uncertainSince ?? dispatch.createdAt) < 9e4))));
    }
    this.trackedTickSessions = tracked;
    this.hostTickDelay = active ? ACTIVE_HOST_TICK_MS : IDLE_HOST_TICK_MS;
    if (!sessionEventsOnly) {
      const runIds = new Set(runs.map((run) => run.id));
      for (const id of this.layoutChecks.keys()) if (!runIds.has(id)) this.layoutChecks.delete(id);
    }
    const reconcile = async (run) => {
      if (this.disposed) return;
      if (run.applicationIntent && !run.applicationIntent.uncertain) {
        await this.locked(run.id, async () => this.reconcileMainlineApplication(await this.read(run.id))).catch(() => void 0);
      }
      if (["waiting_source", "preparing"].includes(run.phase) && !run.gitSetupRequired) {
        const preparing = this.workbenchPreparations.get(run.id);
        if (preparing) {
          await preparing.completion;
          if (this.disposed) return;
          run = await this.readRunMetadata(run.id);
          if (run.gitSetupRequired || run.phase === "cancelled") return;
        }
        if (!run.gitSetupRequired && (run.phase === "waiting_source" || run.phase === "preparing")) {
          const prepare = () => this.advance(run.id);
          if (run.nativeWorkbench) await this.prepareWorkbenchInBackground(run.id, prepare);
          else await this.locked(run.id, prepare).catch((error) => this.fail(run.id, error));
          return;
        }
      }
      if (hasNativeActivity(run) || run.mainline?.phase === "running" || run.mainline?.phase === "queued" || db.continuations[run.taskId]?.runId === run.id || run.routes.some((c) => c.dispatches.some((d) => !d.result && unfinishedComparisonPhases.has(d.phase)))) {
        await this.locked(run.id, () => this.refresh(run.id, false, "workbench")).catch(() => void 0);
      }
    };
    const candidates = sessionEventsOnly ? runs.filter((run) => affected.has(run.id)) : runs;
    for (let index = 0; index < candidates.length && !this.disposed; index += 3) {
      await Promise.allSettled(candidates.slice(index, index + 3).map(reconcile));
    }
    if (!sessionEventsOnly) await this.maintainSnapshotStorage();
  }
};

// src/comparison.ts
import { dirname as dirname5 } from "node:path";
var ComparisonService2 = class extends ComparisonService {
  constructor(ctx, options) {
    const service = (name) => ctx.get?.(name) ?? ctx[name];
    let instance;
    const native = options.native ?? createComparisonNative(ctx, async ({ sessionId, runId }) => {
      const run = (await instance.store.read()).runs.find((item) => item.id === runId);
      const route = run?.routes.find((item) => item.sessionId === sessionId || item.priorAttempts?.some((attempt) => attempt.sessionId === sessionId));
      return route && { instruction: route.instruction, testCommand: run.testCommand };
    }, void 0, async (cwd, command2) => {
      const targets = await instance.store.readMergeTestTargets();
      let path = cwd;
      while (targets.size) {
        const commands = targets.get(path);
        if (commands?.has(command2) || commands?.has("") && testCommand({ name: "bash", arguments: { command: command2 } })?.standalone) return true;
        const parent = dirname5(path);
        if (parent === path) break;
        path = parent;
      }
      return false;
    });
    const host = {
      enableSnapshotCleanup: true,
      validateWorkbenchGitBeforeCreation: true,
      subscribeSessionEvents: (listener) => ctx.on?.("session/event", (session, event) => {
        if (typeof session?.header?.id === "string") listener(session.header.id, event);
      }),
      listProjects: () => service("workspaceRegistry")?.list?.() ?? [],
      archivedSessionIds: () => service("workspaceRegistry")?.archivedSessionIds,
      sessionTitle: (id) => {
        const session = service("sessions")?.get?.(id);
        return session && service("sessionTitle")?.get?.(session)?.title;
      },
      get workspaceChanges() {
        return service("workspaceChanges");
      },
      get requiresTrialSandbox() {
        return comparisonAdapterSetting(ctx, "comparisonNativeTrialSandbox") === true;
      },
      directWorktreeCleanupOnly: options.directWorktreeCleanupOnly
    };
    super(host, { ...options, native });
    this.ctx = ctx;
    instance = this;
    this.workbenchSessionDeletion = native.workbenchSessionDeletion;
  }
  workbenchSessionDeletion;
};

export {
  ComparisonService2 as ComparisonService
};

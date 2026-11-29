import {
  gitWorktreeBranch
} from "./chunk-MC2ZPSCV.js";
import {
  gitLine,
  inspectSnapshotSource,
  readComparisonRepositoryIdentity
} from "./chunk-TSOCDJCC.js";
import {
  testCommand
} from "./chunk-QNHZTMLL.js";
import {
  TEST_CHECKOUT_RECORD
} from "./chunk-CTT3AUG3.js";

// src/merge-test-execution.ts
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
async function inspectTestCheckout(cwd) {
  const [snapshot, branch, repositoryIdentity, log] = await Promise.all([
    inspectSnapshotSource(cwd, { includeUntracked: "all" }),
    gitWorktreeBranch(cwd),
    readComparisonRepositoryIdentity(cwd),
    gitLine(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD"])
  ]);
  if (!branch || snapshot.dirty || snapshot.untracked.length) return;
  const revision = await stat(log, { bigint: true });
  return { checkout: {
    root: snapshot.repoRoot,
    repositoryIdentity,
    branch,
    head: snapshot.head,
    contentFingerprint: snapshot.contentFingerprint
  }, reflog: [revision.dev, revision.ino, revision.size, revision.ctimeNs] };
}
function mergeTestExecution(eligible, append) {
  return async (exec, next) => {
    const session = exec.agent?.session;
    const args = exec.arguments;
    if (exec.name !== "bash" && exec.name !== "pwsh" || !session?.header?.id || !exec.callId || !args || args.run_in_background || typeof args.command !== "string") return next();
    const command = args.command.trim();
    if (!testCommand({ name: exec.name, arguments: args }, command)?.standalone) return next();
    const cwd = await (async () => {
      const current = exec.agent.ctx.get("workingDirectory")?.get(session);
      if (!current || !isAbsolute(current)) return;
      const path = await realpath(resolve(current, args.workdir ?? "."));
      return await eligible(path, command) ? path : void 0;
    })().catch(() => void 0);
    const before = cwd && await inspectTestCheckout(cwd).catch(() => void 0);
    const result = await next();
    const value = result?.value;
    if (!cwd || !before || result?.isError || value?.kind !== "foreground" || value.timedOut || value.aborted || value.signal || value.stopped || value.sandbox?.denied || value.sandbox?.runnerFailed || !Number.isSafeInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 255) return result;
    try {
      if (await realpath(value.cwd) === cwd && isDeepStrictEqual(before, await inspectTestCheckout(cwd))) {
        await append(session, TEST_CHECKOUT_RECORD, {
          sessionId: session.header.id,
          callId: exec.callId,
          command,
          cwd: value.cwd,
          exitCode: value.exitCode,
          checkout: before.checkout
        });
      }
    } catch {
    }
    return result;
  };
}

export {
  mergeTestExecution
};

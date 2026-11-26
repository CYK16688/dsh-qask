import {realpath, stat} from 'node:fs/promises'
import {isAbsolute, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {comparisonStorageGit, inspectSnapshotSource, readComparisonRepositoryIdentity} from '../../workbench-core/src/comparison-snapshot.js'
import {gitWorktreeBranch} from '../../workbench-core/src/worktree.js'
import {testCommand} from '../../workbench-core/src/broadcast-results.js'
import {TEST_CHECKOUT_RECORD} from '../../workbench-core/src/test-evidence.js'

async function inspectTestCheckout(cwd: string) {
  const [snapshot, branch, repositoryIdentity, log] = await Promise.all([
    inspectSnapshotSource(cwd, {includeUntracked: 'all'}), gitWorktreeBranch(cwd), readComparisonRepositoryIdentity(cwd),
    comparisonStorageGit(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD']),
  ])
  if (!branch || snapshot.dirty || snapshot.untracked.length) return
  const revision = await stat(log, {bigint: true})
  return {checkout: {root: snapshot.repoRoot, repositoryIdentity, branch, head: snapshot.head,
    contentFingerprint: snapshot.contentFingerprint}, reflog: [revision.dev, revision.ino, revision.size, revision.ctimeNs]}
}

/** Observe the DSH foreground shell dispatch inside its normal approval and sandbox policies. */
export function mergeTestExecution(
  eligible: (cwd: string, command: string) => Promise<boolean>,
  append: (session: any, type: string, data: unknown) => Promise<void>,
) {
  return async (exec: any, next: () => Promise<any>) => {
    const session = exec.agent?.session
    const args = exec.arguments
    if ((exec.name !== 'bash' && exec.name !== 'pwsh') || !session?.header?.id || !exec.callId || !args || args.run_in_background ||
        typeof args.command !== 'string') return next()
    const command = args.command.trim()
    if (!testCommand({name: exec.name, arguments: args}, command)?.standalone) return next()
    const cwd = await (async () => {
      const current = exec.agent.ctx.get('workingDirectory')?.get(session)
      if (!current || !isAbsolute(current)) return
      const path = await realpath(resolve(current, args.workdir ?? '.'))
      return await eligible(path, command) ? path : undefined
    })().catch(() => undefined)
    const before = cwd && await inspectTestCheckout(cwd).catch(() => undefined)
    const result = await next()
    const value = result?.value
    if (!cwd || !before || result?.isError || value?.kind !== 'foreground' || value.timedOut || value.aborted ||
        value.signal || value.stopped || value.sandbox?.denied || value.sandbox?.runnerFailed ||
        !Number.isSafeInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 255) return result
    // Evidence collection must never change the tool's original result.
    try {
      if (await realpath(value.cwd) === cwd && isDeepStrictEqual(before, await inspectTestCheckout(cwd))) {
        await append(session, TEST_CHECKOUT_RECORD, {sessionId: session.header.id, callId: exec.callId, command,
          cwd: value.cwd, exitCode: value.exitCode, checkout: before.checkout})
      }
    } catch { /* Unsupported records or an unreadable checkout leave the receipt pending. */ }
    return result
  }
}

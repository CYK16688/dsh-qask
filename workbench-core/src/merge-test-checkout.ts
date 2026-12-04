import {stat} from 'node:fs/promises'
import {dirname} from 'node:path'
import {comparisonStorageGit, inspectSnapshotSource, readComparisonRepositoryIdentity} from './comparison-snapshot.js'
import {gitWorktreeBranch} from './worktree.js'
import {testCommand} from './broadcast-results.js'

export function pendingCheckoutTest(targets: ReadonlyMap<string, ReadonlySet<string>>, cwd: string, command: string) {
  let path = cwd
  while (targets.size) {
    const commands = targets.get(path)
    if (commands?.has(command) || (commands?.has('') && testCommand({name: 'bash', arguments: {command}})?.standalone)) return true
    const parent = dirname(path)
    if (parent === path) break
    path = parent
  }
  return false
}

export async function inspectTestCheckout(cwd: string) {
  const [snapshot, branch, repositoryIdentity, log] = await Promise.all([
    inspectSnapshotSource(cwd, {includeUntracked: 'all'}), gitWorktreeBranch(cwd), readComparisonRepositoryIdentity(cwd),
    comparisonStorageGit(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD']),
  ])
  if (!branch || snapshot.dirty || snapshot.untracked.length) return
  const revision = await stat(log, {bigint: true})
  return {checkout: {root: snapshot.repoRoot, repositoryIdentity, branch, head: snapshot.head,
    contentFingerprint: snapshot.contentFingerprint}, reflog: [revision.dev, revision.ino, revision.size, revision.ctimeNs]}
}

import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { comparisonStorageGit } from './comparison-snapshot.js'

export function durableWorktreeDirectoryIdentity(info: BigIntStats): string | undefined {
  if (info.isDirectory() && info.ino > 0n && info.birthtimeNs > 0n) {
    return `worktree-directory-v1:${info.ino}:${info.birthtimeNs}`
  }
}

export async function readWorktreeRepositoryEvidence(cwd: string) {
  const commonPath = await realpath(await comparisonStorageGit(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  const info = await lstat(commonPath, {bigint: true})
  if (!info.isDirectory()) throw new Error('无法确认 Git 公共目录')

  const device = String(info.dev)
  const inode = String(info.ino)
  const legacyIdentity = (device: string) => createHash('sha256')
    .update(JSON.stringify([commonPath, device, inode])).digest('hex')
  const directoryIdentity = durableWorktreeDirectoryIdentity(info)
  const durableIdentity = directoryIdentity === undefined ? undefined :
    'git-common-v1:' + createHash('sha256').update(JSON.stringify([commonPath, directoryIdentity])).digest('hex')
  return {commonPath, device, identity: legacyIdentity(device), durableIdentity, legacyIdentity}
}

function legacyWorktreeIdentity(identity: string | undefined): {device: string; inode: string} | undefined {
  const parts = /^(0|[1-9]\d{0,19}):([1-9]\d{0,19})$/.exec(identity ?? '')
  if (parts && parts[0] === identity) return {device: parts[1], inode: parts[2]}
}

export function legacyWorktreeDevice(savedDirectoryIdentity: string | undefined, observedDirectoryIdentity?: string): string | undefined {
  const saved = legacyWorktreeIdentity(savedDirectoryIdentity)
  if (!saved || (observedDirectoryIdentity !== undefined && legacyWorktreeIdentity(observedDirectoryIdentity)?.inode !== saved.inode)) {
    return undefined
  }
  return saved.device
}

export function matchesRenumberedWorktreeDirectory(
  evidence: Awaited<ReturnType<typeof readWorktreeRepositoryEvidence>>,
  savedRepositoryIdentity: string,
  savedDirectoryIdentity: string | undefined,
  observedDirectoryIdentity: string,
): boolean {
  const savedDevice = legacyWorktreeDevice(savedDirectoryIdentity, observedDirectoryIdentity)
  return savedDevice !== undefined && savedDevice !== evidence.device &&
    legacyWorktreeDevice(observedDirectoryIdentity) === evidence.device &&
    evidence.legacyIdentity(savedDevice) === savedRepositoryIdentity
}

export function matchesReleasedWorktreeRepository(
  evidence: Awaited<ReturnType<typeof readWorktreeRepositoryEvidence>>,
  stored: {repositoryIdentity: string; durableRepositoryIdentity?: string; directoryIdentity?: string},
): boolean {
  if (stored.durableRepositoryIdentity !== undefined) return evidence.durableIdentity === stored.durableRepositoryIdentity
  if (evidence.identity === stored.repositoryIdentity) return true
  const savedDevice = legacyWorktreeDevice(stored.directoryIdentity)
  return savedDevice !== undefined && evidence.legacyIdentity(savedDevice) === stored.repositoryIdentity
}

/**
 * WorktreeManager：给每个窗格一个独立工作目录。
 *
 * 约定：
 * - 只用 `git worktree` 的官方子命令，不碰用户已有分支；
 * - 自动新建的分支使用工作台的命名偏好；
 * - 删除窗格**不自动删除** worktree，只解绑；清理是显式动作。
 */
import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { comparisonStorageGit, readComparisonRepositoryIdentity } from './comparison-snapshot.js'
import type { ComparisonRoute } from './comparison-types.js'

const exec = promisify(execFile)

export interface WorktreeInfo {
  path: string
  branch: string
}

type Allocation = NonNullable<ComparisonRoute['allocatedWorktree']>
type LinkedAllocation = WorktreeInfo & {linked: NonNullable<Allocation['linked']>}

async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false
    throw error
  })
}

async function assertWorktreeParent(path: string): Promise<void> {
  if (await realpath(dirname(path)) !== dirname(path)) throw new Error('工作树父目录已变化。')
}

async function assertSourceRepository({linked}: LinkedAllocation): Promise<void> {
  if (await realpath(linked.repoRoot) !== linked.repoRoot ||
      await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) {
    throw new Error('工作树所属的 Git 仓库已变化。')
  }
}

export async function gitWorktreeRoot(cwd: string): Promise<string> {
  const { stdout } = await exec('git', ['rev-parse', '--show-toplevel'], { cwd })
  return realpath(stdout.replace(/\r?\n$/, ''))
}

export async function gitWorktreeBranch(cwd: string): Promise<string> {
  const { stdout } = await exec('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd })
  return stdout.trim()
}

export async function gitWorktreeHead(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await exec('git', ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd })
    return stdout.trim()
  } catch (error) {
    if ((error as { code?: number }).code === 1) return undefined
    throw error
  }
}

export async function createNamedWorktree(cwd: string, path: string, branch: string, baseRef: string): Promise<WorktreeInfo> {
  await assertWorktreeParent(path)
  if (await pathExists(path)) throw new Error('工作树目录已存在，请改用其他名称。')
  await exec('git', ['check-ref-format', 'refs/heads/' + branch], { cwd })
  const { stdout } = await exec('git', ['rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}'], { cwd })
  const commit = stdout.trim()
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('无法解析工作树起点。')
  await exec('git', ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-b', branch, '--', path, commit], { cwd })
  return {path: await realpath(path), branch}
}

export async function reserveNamedWorktree(allocation: LinkedAllocation): Promise<void> {
  const {path, branch, linked} = allocation
  await assertSourceRepository(allocation)
  await assertWorktreeParent(path)
  if (await pathExists(path)) throw new Error('工作树目录已存在，请改用其他名称。')
  const ref = 'refs/heads/' + branch
  await comparisonStorageGit(linked.repoRoot, ['check-ref-format', ref])
  const refs = await comparisonStorageGit(linked.repoRoot, ['for-each-ref', '--format=%(refname)', '--', ref])
  if (refs.split('\n').includes(ref)) throw new Error('工作树分支已存在，请改用其他名称。')
}

async function registeredDirectoryIdentity(allocation: LinkedAllocation, path: string): Promise<string> {
  const {branch, linked} = allocation
  await assertSourceRepository(allocation)
  const directory = await lstat(path, {bigint: true})
  if (!directory.isDirectory() || await realpath(path) !== path || !(await lstat(join(path, '.git'))).isFile() ||
      !(await listWorktrees(linked.repoRoot)).some(tree => tree.path === path && tree.branch === branch) ||
      await readComparisonRepositoryIdentity(path) !== linked.repositoryIdentity ||
      await comparisonStorageGit(path, ['symbolic-ref', '--quiet', 'HEAD']) !== 'refs/heads/' + branch) {
    throw new Error('工作树已移动或不再属于原来的窗口。')
  }
  return `${directory.dev}:${directory.ino}`
}

/** Verify a plugin-owned linked worktree, including after Git moves it to quarantine. */
export async function assertReservedNamedWorktree(allocation: Allocation, path = allocation.path): Promise<void> {
  if (!allocation.linked?.ready || !allocation.linked.directoryIdentity ||
      await registeredDirectoryIdentity({...allocation, linked: allocation.linked}, path) !== allocation.linked.directoryIdentity) {
    throw new Error('无法核实此窗口对工作树的所有权。')
  }
}

export async function ensureReservedNamedWorktree(allocation: LinkedAllocation): Promise<LinkedAllocation> {
  const {path, branch, linked} = allocation
  if (linked.ready) {
    await assertReservedNamedWorktree(allocation)
    return allocation
  }
  if (!await pathExists(path)) {
    await reserveNamedWorktree(allocation)
    const commit = await comparisonStorageGit(linked.repoRoot, ['rev-parse', '--verify', '--end-of-options', linked.commit + '^{commit}'])
    if (commit !== linked.commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('无法解析工作树起点。')
    await comparisonStorageGit(linked.repoRoot, ['worktree', 'add', '-b', branch, '--', path, commit], {includeUserConfig: true})
  }
  const directoryIdentity = await registeredDirectoryIdentity(allocation, path)
  if (await comparisonStorageGit(path, ['rev-parse', '--verify', 'HEAD^{commit}']) !== linked.commit ||
      await comparisonStorageGit(path, ['status', '--porcelain=v1', '--untracked-files=all'], {includeUserConfig: true})) {
    throw new Error('工作树已偏离本次对比的共同起点。')
  }
  return {...allocation, linked: {...linked, ready: true, directoryIdentity}}
}

export async function listWorktrees(repoRoot: string): Promise<WorktreeInfo[]> {
  const stdout = await comparisonStorageGit(repoRoot, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true})
  const items: WorktreeInfo[] = []
  for (const entry of stdout.split('\0\0')) {
    const fields = entry.split('\0')
    const worktree = fields.find((field) => field.startsWith('worktree '))
    if (worktree === undefined || fields.some((field) => field === 'bare' || field.startsWith('prunable'))) continue
    const branch = fields.find((field) => field.startsWith('branch refs/heads/'))
    items.push({ path: worktree.slice('worktree '.length), branch: branch?.slice('branch refs/heads/'.length) ?? '' })
  }
  return items
}

export async function createWorktree(
  repoRoot: string,
  paneId: string,
  baseRef = 'HEAD',
): Promise<WorktreeInfo> {
  const { stdout } = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: repoRoot })
  const branch = `multipane/${paneId}`
  const path = join(stdout.replace(/\r?\n$/, ''), '.worktrees', paneId)
  await exec('git', ['worktree', 'add', '-b', branch, '--', path, baseRef], { cwd: repoRoot })
  return { path, branch }
}

/** Roll back a checkout created by a failed request. Git refuses to remove changes. */
export async function discardNewWorktree(repoRoot: string, worktree: WorktreeInfo): Promise<void> {
  await exec('git', ['worktree', 'remove', '--', worktree.path], { cwd: repoRoot })
  await exec('git', ['branch', '-d', '--', worktree.branch], { cwd: repoRoot })
}

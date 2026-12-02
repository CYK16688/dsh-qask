/**
 * WorktreeManager：给每个窗格一个独立工作目录。
 *
 * 约定：
 * - 只用 `git worktree` 的官方子命令，不碰用户已有分支；
 * - 自动新建的分支使用工作台的命名偏好；
 * - 删除窗格**不自动删除** worktree，只解绑；清理是显式动作。
 */
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { assertCommittedWorkbenchDirectory, comparisonStorageGit, readComparisonRepositoryIdentity } from './comparison-snapshot.js'
import type { ComparisonRoute } from './comparison-types.js'
import { liveCheckoutOptions, withoutCheckoutFilters } from './git-checkout.js'
import { runGitText, runGitWithCode } from './safe-git.js'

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

async function assertUnusedWorktreePath(path: string): Promise<void> {
  await assertWorktreeParent(path)
  if (await pathExists(path)) throw new Error('工作树目录已存在，请改用其他名称。')
}

async function assertSourceRepository({linked}: LinkedAllocation): Promise<void> {
  if (await realpath(linked.repoRoot) !== linked.repoRoot ||
      await readComparisonRepositoryIdentity(linked.repoRoot) !== linked.repositoryIdentity) {
    throw new Error('工作树所属的 Git 仓库已变化。')
  }
}

export async function gitWorktreeRoot(cwd: string, options?: {timeout?: number}): Promise<string> {
  return realpath(await runGitText(cwd, ['rev-parse', '--show-toplevel'], options))
}

export async function gitWorktreeBranch(cwd: string): Promise<string> {
  const ref = await runGitText(cwd, ['symbolic-ref', '--quiet', 'HEAD'])
  const prefix = 'refs/heads/'
  if (!ref.startsWith(prefix)) throw new Error('无法确认 Git 分支。')
  return ref.slice(prefix.length)
}

export async function gitWorktreeHead(cwd: string): Promise<string | undefined> {
  try {
    return await runGitText(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  } catch (error) {
    if ((error as { code?: number }).code === 1) return undefined
    throw error
  }
}

export async function listLocalBranches(cwd: string): Promise<string[]> {
  const refs = await runGitText(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads/'])
  return refs.split('\n').filter(ref => ref.startsWith('refs/heads/')).map(ref => ref.slice('refs/heads/'.length))
}

async function hasLocalBranch(cwd: string, branch: string): Promise<boolean> {
  const {code} = await runGitWithCode(cwd, ['show-ref', '--verify', '--quiet', '--', 'refs/heads/' + branch])
  if (code !== 0 && code !== 1) throw new Error('无法读取所选本地分支。')
  return code === 0
}

export async function switchLocalBranch(cwd: string, branch: string): Promise<void> {
  if (branch.startsWith('-')) throw new Error('所选本地分支已不存在。')
  const [exists, current] = await Promise.all([
    hasLocalBranch(cwd, branch), gitWorktreeBranch(cwd).catch(() => undefined),
  ])
  if (!exists) throw new Error('所选本地分支已不存在。')
  if (current === branch) return
  const args = await withoutCheckoutFilters(cwd)
  if (args.some(option => /\.(?:clean|smudge|process)=$/.test(option))) {
    throw new Error('此仓库配置了 Git 文件过滤器，请在原生 Git 客户端中切换分支。')
  }
  if (await runGitText(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'])) {
    throw new Error('当前工作树有未提交改动，请先提交或用 Git stash 保存后再切换。')
  }
  await runGitText(cwd, [...args, 'switch', '--no-guess', '--no-overwrite-ignore', '--', branch], liveCheckoutOptions)
}

export async function createNamedWorktree(cwd: string, path: string, branch: string, baseRef: string): Promise<WorktreeInfo> {
  const [, commit] = await Promise.all([
    runGitText(cwd, ['check-ref-format', 'refs/heads/' + branch]),
    runGitText(cwd, ['rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}']),
  ])
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('无法解析工作树起点。')
  await assertUnusedWorktreePath(path)
  await runGitText(cwd, ['worktree', 'add', '-b', branch, '--', path, commit])
  return {path: await realpath(path), branch}
}

export async function reserveNamedWorktree(allocation: LinkedAllocation): Promise<void> {
  const {path, branch, linked} = allocation
  const [, , , exists] = await Promise.all([
    assertSourceRepository(allocation),
    assertUnusedWorktreePath(path),
    comparisonStorageGit(linked.repoRoot, ['check-ref-format', 'refs/heads/' + branch]),
    hasLocalBranch(linked.repoRoot, branch),
  ])
  if (exists) throw new Error('工作树分支已存在，请改用其他名称。')
}

async function registeredDirectoryIdentity(allocation: LinkedAllocation, path: string, allowBranchChange = false): Promise<string> {
  const {branch, linked} = allocation
  const [directory, canonicalPath, metadata] = await Promise.all([
    lstat(path, {bigint: true}), realpath(path), lstat(join(path, '.git')),
  ])
  if (!directory.isDirectory() || canonicalPath !== path || !metadata.isFile()) {
    throw new Error('工作树已移动或不再属于原来的窗口。')
  }
  const [, trees, repository, headRef] = await Promise.all([
    assertSourceRepository(allocation), listWorktrees(linked.repoRoot), readComparisonRepositoryIdentity(path),
    allowBranchChange ? undefined : comparisonStorageGit(path, ['symbolic-ref', '--quiet', 'HEAD']),
  ])
  if (!trees.some(tree => tree.path === path && (allowBranchChange || tree.branch === branch)) ||
      repository !== linked.repositoryIdentity || (!allowBranchChange && headRef !== 'refs/heads/' + branch)) {
    throw new Error('工作树已移动或不再属于原来的窗口。')
  }
  return `${directory.dev}:${directory.ino}`
}

/** Verify a plugin-owned linked worktree, including after Git moves it to quarantine. */
export async function assertReservedNamedWorktree(allocation: Allocation, path = allocation.path, allowBranchChange = false): Promise<void> {
  if (!allocation.linked?.ready || !allocation.linked.directoryIdentity ||
      await registeredDirectoryIdentity({...allocation, linked: allocation.linked}, path, allowBranchChange) !== allocation.linked.directoryIdentity) {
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
    const [, commit] = await Promise.all([
      assertSourceRepository(allocation),
      comparisonStorageGit(linked.repoRoot, ['rev-parse', '--verify', '--end-of-options', linked.commit + '^{commit}']),
    ])
    if (commit !== linked.commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('无法解析工作树起点。')
    await assertUnusedWorktreePath(path)
    // Git checks the branch name and reserves the new ref when adding the worktree.
    await comparisonStorageGit(linked.repoRoot, ['worktree', 'add', '-b', branch, '--', path, commit], liveCheckoutOptions)
  }
  const directoryIdentity = await registeredDirectoryIdentity(allocation, path)
  const [head, changes] = await Promise.all([
    comparisonStorageGit(path, ['rev-parse', '--verify', 'HEAD^{commit}']),
    comparisonStorageGit(path, ['status', '--porcelain=v1', '--untracked-files=normal'], liveCheckoutOptions),
  ])
  if (head !== linked.commit || changes) {
    throw new Error('工作树已偏离本次对比的共同起点。')
  }
  return {...allocation, linked: {...linked, ready: true, directoryIdentity}}
}

/** Rebuilds the named branch in its former directory without changing either ref or session binding. */
export async function recreateReleasedWorktree(repoRoot: string,
  {path, branch, commit, repositoryIdentity}: {path: string; branch?: string; commit: string; repositoryIdentity: string}, cwd: string,
): Promise<string> {
  const cwdRelative = relative(path, cwd)
  const isCommit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
  if (!isAbsolute(path) || !isAbsolute(cwd) || cwdRelative === '..' || cwdRelative.startsWith('..' + sep) ||
      isAbsolute(cwdRelative) || branch?.startsWith('-') || !isCommit.test(commit)) {
    throw new Error('无法核实窗口原来的工作树。')
  }
  const allocation = {path, branch: branch ?? '', linked: {repoRoot, repositoryIdentity, commit}}
  const [, , trees] = await Promise.all([
    assertSourceRepository(allocation), assertWorktreeParent(path), listWorktrees(repoRoot),
  ])
  let head = commit
  if (branch) {
    const ref = 'refs/heads/' + branch
    const refs = await runGitText(repoRoot, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', '--', ref])
    const parts = refs.split('\n').map(line => line.split('\0')).find(entry => entry[0] === ref)
    if (!parts || !isCommit.test(parts[1]) || parts[2]) throw new Error(`原分支「${branch}」已不存在或无法核实。请先检查 Git 分支。`)
    head = parts[1]
    const {code} = await runGitWithCode(repoRoot, ['merge-base', '--is-ancestor', commit, head])
    if (code === 1) throw new Error(`原分支「${branch}」已改写。请先检查 Git 分支。`)
    if (code !== 0) throw new Error(`无法核实原分支「${branch}」删除工作树前的提交。请先检查 Git 仓库。`)
  }
  if (branch && trees.some(tree => tree.branch === branch && tree.path !== path)) {
    throw new Error(`原分支「${branch}」已在其他工作树检出。请先切换该工作树的分支。`)
  }
  await assertCommittedWorkbenchDirectory(repoRoot, cwdRelative.split(sep).join('/'), head)
  const current = trees.find(tree => tree.path === path)
  if (await pathExists(path)) {
    if (!current || current.branch !== (branch ?? '')) throw new Error('原工作树路径已被占用。请先检查该目录。')
  } else {
    if (current) throw new Error('原工作树仍有 Git 登记。请先检查 Git 工作树列表。')
    if (branch === 'HEAD') throw new Error('Git 无法直接检出名为 HEAD 的分支，请先在 Git 客户端检查该分支。')
    const filters = await withoutCheckoutFilters(repoRoot)
    if (filters.some(option => /\.(?:clean|smudge|process)=$/.test(option))) {
      throw new Error('仓库配置了 Git 文件过滤器，请先在 Git 客户端重建原工作树。')
    }
    await assertWorktreeParent(path)
    if (await pathExists(path)) throw new Error('原工作树路径已被占用。请先检查该目录。')
    const checkout = branch ? ['--', path, branch] : ['--detach', '--', path, commit]
    await runGitText(repoRoot, [...filters, '-c', 'submodule.recurse=false', 'worktree', 'add', '--no-guess-remote', ...checkout], liveCheckoutOptions)
  }
  const directoryIdentity = await registeredDirectoryIdentity(allocation, path, !branch)
  const [currentHead, currentDirectory] = await Promise.all([
    gitWorktreeHead(path), realpath(cwd).catch(() => undefined),
  ])
  if (currentHead !== head || currentDirectory !== cwd) {
    throw new Error('重建后的分支提交或工作目录已变化，请先检查工作树。')
  }
  return directoryIdentity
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

/**
 * Create a fresh linked worktree for a pane. Every git call runs through
 * safe-git, so a repository's own hooks/fsmonitor and ambient GIT_* variables
 * cannot run code on our behalf when a pane points repoRoot at a repo that
 * sets core.hooksPath. 'worktree add' takes '--' (not --end-of-options).
 */
export async function createWorktree(
  repoRoot: string,
  paneId: string,
  baseRef = 'HEAD',
): Promise<WorktreeInfo> {
  const top = await runGitText(repoRoot, ['rev-parse', '--show-toplevel'])
  const branch = `multipane/${paneId}`
  const path = join(top, '.worktrees', paneId)
  await runGitText(repoRoot, ['worktree', 'add', '-b', branch, '--', path, baseRef])
  return { path, branch }
}

/** Roll back a checkout created by a failed request. Git refuses to remove changes. */
export async function discardNewWorktree(repoRoot: string, worktree: WorktreeInfo): Promise<void> {
  await runGitText(repoRoot, ['worktree', 'remove', '--', worktree.path])
  await runGitText(repoRoot, ['branch', '-d', '--', worktree.branch])
}

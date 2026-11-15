import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { withTargetWorktreeLock } from './comparison-apply.js'
import { comparisonStorageGit, readComparisonRepositoryIdentity } from './comparison-snapshot.js'
import { listWorktrees } from './worktree.js'

export interface WorkbenchMergeTarget {
  cwd: string
  branch?: string
  repositoryIdentity: string
}

export interface WorkbenchMergeSource {
  cwd: string
  branch?: string
}

type MergeCheckout = { cwd: string; branch?: string; head?: string }
type MergeStatus = 'ready' | 'source-dirty' | 'target-dirty' | 'source-busy' | 'target-busy' | 'diverged' | 'already-merged' | 'target-unavailable' | 'source-unavailable'

export interface WorkbenchMergePreview {
  source: MergeCheckout
  target: MergeCheckout
  targets: Array<{cwd: string; branch: string}>
  commits: Array<{id: string; subject: string}>
  files: string[]
  truncated: boolean
  canApply: boolean
  status: MergeStatus
  uncommitted?: { files: string[]; truncated: boolean }
  reason?: string
  fingerprint: string
}

export interface WorkbenchMergeResult extends WorkbenchMergePreview {
  applied: boolean
}

const gitOptions = { includeUserConfig: true }
const maxCommits = 100
const maxFiles = 300

function git(cwd: string, args: string[]): Promise<string> {
  return comparisonStorageGit(cwd, args, gitOptions)
}

function records(output: string): string[] {
  return output ? output.split('\0').slice(0, -1) : []
}

function uncommittedFiles(output: string) {
  const changes = records(output)
  const files: string[] = []
  for (let index = 0; index < changes.length; index++) {
    const entry = changes[index]
    if (files.length === maxFiles) return { files, truncated: true }
    files.push(entry.slice(3))
    // Porcelain v1 emits the old name in the following NUL-delimited record.
    if (/[RC]/.test(entry.slice(0, 2))) index++
  }
  return { files, truncated: false }
}

async function worktreeRoot(cwd: string): Promise<string> {
  return realpath(await git(cwd, ['rev-parse', '--show-toplevel']))
}

async function inspectCheckout(root: string, repositoryIdentity: string) {
  if (await readComparisonRepositoryIdentity(root) !== repositoryIdentity) throw new Error('工作目录所属的 Git 仓库已变化。')
  const [head, ref, metadata, stat, changes, index] = await Promise.all([
    git(root, ['rev-parse', '--verify', 'HEAD^{commit}']),
    git(root, ['rev-parse', '--symbolic-full-name', 'HEAD']),
    git(root, ['rev-parse', '--absolute-git-dir']),
    lstat(root, { bigint: true }),
    git(root, ['-c', 'core.ignoreStat=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']),
    git(root, ['ls-files', '-v', '-z']),
  ])
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) throw new Error('无法核对当前提交。')
  const branch = ref.startsWith('refs/heads/') ? ref.slice(11) : undefined
  const markers = ['index.lock', 'HEAD.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer', 'BISECT_START']
    .map(marker => join(metadata, marker))
  if (branch) markers.push((await git(root, ['rev-parse', '--path-format=absolute', '--git-path', ref])) + '.lock')
  const busy = (await Promise.all(markers.map(path => lstat(path).then(() => true, error => {
    if (error.code === 'ENOENT') return false
    throw error
  })))).some(Boolean)
  return { head, branch, directoryIdentity: `${stat.dev}:${stat.ino}`, changes, dirty: Boolean(changes), busy,
    hiddenFiles: records(index).some(entry => /^[a-zS] /.test(entry)) }
}

function stop(preview: WorkbenchMergePreview, status: MergeStatus, reason: string): WorkbenchMergePreview {
  return { ...preview, status, reason, canApply: false, fingerprint: '' }
}

export async function previewWorkbenchMerge(source: WorkbenchMergeSource, target: WorkbenchMergeTarget,
  targetBranch?: string): Promise<WorkbenchMergePreview> {
  const preview: WorkbenchMergePreview = { source: { ...source }, target: { cwd: target.cwd, branch: targetBranch ?? target.branch },
    targets: [], commits: [], files: [], truncated: false, canApply: false, status: 'target-unavailable', fingerprint: '' }
  let sourceRoot: string
  let sourceState: Awaited<ReturnType<typeof inspectCheckout>>
  try {
    sourceRoot = await worktreeRoot(source.cwd)
    sourceState = await inspectCheckout(sourceRoot, target.repositoryIdentity)
    preview.source = { cwd: await realpath(source.cwd), branch: sourceState.branch, head: sourceState.head }
    if (!sourceState.branch || (source.branch && source.branch !== sourceState.branch)) {
      return stop(preview, 'source-unavailable', '已采用窗口的分支已变化，请在会话中核对当前分支。')
    }
    preview.targets = (await listWorktrees(sourceRoot)).filter(tree => tree.branch && tree.branch !== sourceState.branch &&
      !tree.path.split(sep).includes('.qask-recycle'))
      .map(tree => ({ cwd: tree.path, branch: tree.branch }))
  } catch (error) {
    return stop(preview, 'source-unavailable', error instanceof Error ? error.message : '无法读取已采用窗口的工作目录。')
  }

  const destination = targetBranch ? preview.targets.find(tree => tree.branch === targetBranch) : target
  if (!destination?.branch) return stop(preview, 'target-unavailable', '请选择已在本地工作树检出的目标分支。')
  let targetState: Awaited<ReturnType<typeof inspectCheckout>>
  try {
    const targetRoot = await worktreeRoot(destination.cwd)
    if (targetRoot !== await realpath(destination.cwd)) return stop(preview, 'target-unavailable', '目标工作树的位置已变化，请重新选择。')
    targetState = await inspectCheckout(targetRoot, target.repositoryIdentity)
    preview.target = { cwd: targetRoot, branch: destination.branch, head: targetState.head }
    if (targetState.branch !== destination.branch) return stop(preview, 'target-unavailable', '目标目录已切换分支，请重新选择。')
  } catch (error) {
    return stop(preview, 'target-unavailable', error instanceof Error ? error.message : '无法读取目标工作树。')
  }

  const { head: from } = sourceState
  const { head: to } = targetState
  const range = `${to}...${from}`
  const [counts, history, changes] = await Promise.all([
    git(sourceRoot, ['rev-list', '--left-right', '--count', range]),
    git(sourceRoot, ['log', '-z', '--format=%H%x00%s', `--max-count=${maxCommits + 1}`, `${to}..${from}`, '--']),
    git(sourceRoot, ['diff', '--raw', '-z', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none', to, from, '--']),
  ])
  const [targetOnly, sourceOnly] = counts.split(/\s+/).map(Number)
  const fields = records(history)
  for (let index = 0; index < fields.length && preview.commits.length < maxCommits; index += 2) {
    preview.commits.push({ id: fields[index], subject: fields[index + 1] })
  }
  const changedFiles = records(changes)
  let changesSubmodules = false
  for (let index = 0; index < changedFiles.length; index += 2) {
    const [oldMode, newMode] = changedFiles[index].slice(1).split(' ', 2)
    if (oldMode === '160000' || newMode === '160000') changesSubmodules = true
    if (preview.files.length < maxFiles) preview.files.push(changedFiles[index + 1])
  }
  preview.truncated = changedFiles.length > 2 * maxFiles || fields.length > 2 * maxCommits

  if (sourceState.busy || sourceState.hiddenFiles) return stop(preview, 'source-unavailable', '请在 DSH 完成当前 Git 操作，并检查隐藏的索引改动。')
  if (sourceState.dirty) return stop({ ...preview, uncommitted: uncommittedFiles(sourceState.changes) }, 'source-dirty',
    '请先审阅并提交所选窗口的改动。')
  if (sourceOnly === 0) return stop(preview, 'already-merged', '目标分支已包含所选提交。')
  if (targetState.busy || targetState.hiddenFiles) return stop(preview, 'target-unavailable', '请在目标目录完成当前 Git 操作，并检查隐藏的索引改动。')
  if (targetState.dirty) return stop({ ...preview, uncommitted: uncommittedFiles(targetState.changes) }, 'target-dirty',
    '目标目录有未提交改动，请先打开目标分支处理。')
  if (targetOnly > 0) return stop(preview, 'diverged', '目标分支有独立提交，请先在 DSH 或 PR 中审阅和整合。')
  if (changesSubmodules) return stop(preview, 'target-unavailable', '提交包含 Git 子模块改动，请在 DSH 或 PR 中审阅和整合。')

  const fingerprint = createHash('sha256').update(JSON.stringify([
    target.repositoryIdentity, preview.source, sourceRoot, sourceState.directoryIdentity,
    preview.target, targetState.directoryIdentity,
  ])).digest('hex')
  return { ...preview, canApply: true, status: 'ready', fingerprint }
}

export async function applyWorkbenchMerge(source: WorkbenchMergeSource, target: WorkbenchMergeTarget, fingerprint: string,
  targetBranch?: string, beforeApply?: (preview: WorkbenchMergePreview) => Promise<void>): Promise<WorkbenchMergeResult> {
  const preview = await previewWorkbenchMerge(source, target, targetBranch)
  if (!preview.canApply) return { ...preview, applied: false }
  const stale = (): WorkbenchMergeResult => ({ ...stop(preview, 'target-unavailable', '分支或目录状态已变化，请重新预览合入。'), applied: false })
  if (preview.fingerprint !== fingerprint) return stale()

  return withTargetWorktreeLock(preview.target.cwd, async root => {
    if (root !== preview.target.cwd) return stale()
    await beforeApply?.(preview)
    const checked = await previewWorkbenchMerge(source, target, targetBranch)
    if (!checked.canApply || checked.fingerprint !== fingerprint || !checked.source.head) return stale()
    try {
      await git(root, ['-c', 'submodule.recurse=false', 'merge', '--ff-only', '--no-autostash', '--no-squash', '--no-edit',
        '--no-stat', '--no-overwrite-ignore', '--end-of-options', checked.source.head])
      const current = await inspectCheckout(root, target.repositoryIdentity)
      if (current.head !== checked.source.head || current.branch !== checked.target.branch || current.dirty || current.busy) {
        throw new Error('目标目录或分支在合入期间发生变化。')
      }
      return { ...checked, target: { ...checked.target, head: current.head }, applied: true }
    } catch (error) {
      const reason = error instanceof Error ? error.message : '无法确认合入结果。'
      return { ...stop(checked, 'target-unavailable', `请在 DSH 核对目标分支和文件。${reason}`), applied: false }
    }
  })
}

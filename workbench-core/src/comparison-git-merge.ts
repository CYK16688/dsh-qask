import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { withTargetWorktreeLock } from './comparison-apply.js'
import type { ComparisonIntegrationRecord } from './comparison-types.js'
import { comparisonStorageGit, readComparisonRepositoryIdentity } from './comparison-snapshot.js'
import { liveCheckoutOptions as gitOptions } from './git-checkout.js'
import { platformName } from './platform.js'
import { runGit, runGitWithCode } from './safe-git.js'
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
  /** A ready-to-copy command to publish the branch, when a remote exists. */
  pushHint?: string
}

export interface WorkbenchMergeResult extends WorkbenchMergePreview {
  applied: boolean
  warning?: string
}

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

async function fastForward(root: string, repositoryIdentity: string, branch: string, head: string) {
  await runGit(root, ['-c', 'submodule.recurse=false', 'merge', '--ff-only', '--no-autostash', '--no-squash',
    '--no-edit', '--no-stat', '--no-overwrite-ignore', '--end-of-options', head], {...gitOptions,
    // The key and value are separate so branch names containing '=' are safe.
    env: {GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `branch.${branch}.mergeOptions`, GIT_CONFIG_VALUE_0: ''},
  })
  const current = await inspectCheckout(root, repositoryIdentity)
  if (current.head !== head || current.branch !== branch) {
    throw new Error('合入后检出的分支或提交与预期不符。')
  }
  // A concurrent write can change the checkout after Git advanced the branch.
  // Report the confirmed ref update separately from the checkout's readiness.
  if (current.busy || current.hiddenFiles || records(current.changes).some(entry => !entry.startsWith('?? '))) {
    return { warning: '分支已更新，工作区需要核对。请检查暂存区和已跟踪文件，再复测。' }
  }
  if (current.dirty) return { warning: '目标目录在合入期间出现了未跟踪文件，请按需检查。' }
  return {}
}

function stop(preview: WorkbenchMergePreview, status: MergeStatus, reason: string): WorkbenchMergePreview {
  return { ...preview, status, reason, canApply: false, fingerprint: '' }
}

interface MergeConflictPreview {
  status: 'clean' | 'conflict' | 'unavailable'
  /** Paths that conflict (bounded); empty when the merge is clean. */
  files: string[]
  truncated: boolean
  /** The merged tree when the merge is clean; lets callers chain another merge. */
  tree?: string
  reason?: string
}

const maxConflictFiles = 300
const commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

/**
 * Dry-run a merge between two commits and report what would conflict.
 *
 * `git merge-tree --write-tree` computes the merged tree without touching the
 * worktree, the index, HEAD or any branch, so this is safe to call while the
 * user is still deciding. It does write one unreachable tree object into the
 * object store (normal git behaviour, later garbage-collected).
 */
export async function inspectMergeConflicts(repositoryIdentity: string,
  ours: {cwd: string; commit: string}, theirs: {cwd: string; commit: string}): Promise<MergeConflictPreview> {
  const unavailable = (reason: string): MergeConflictPreview => ({ status: 'unavailable', files: [], truncated: false, reason })
  if (!commitPattern.test(ours.commit) || !commitPattern.test(theirs.commit)) return unavailable('无法核对要比较的提交。')
  let root: string
  try {
    root = await worktreeRoot(ours.cwd)
    if (await readComparisonRepositoryIdentity(root) !== repositoryIdentity) return unavailable('工作目录所属的 Git 仓库已变化。')
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : '无法读取工作目录。')
  }
  let result: {stdout: Buffer; code: number}
  try {
    result = await runGitWithCode(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z',
      ours.commit, theirs.commit], {timeout: 120_000})
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : '无法预演合并。')
  }
  // 0 = clean merge, 1 = conflicts. Anything else is a real failure.
  if (result.code !== 0 && result.code !== 1) return unavailable('无法预演合并（Git 返回 ' + result.code + '）。')
  const fields = result.stdout.toString('utf8').split('\0')
  fields.pop() // trailing NUL leaves an empty tail
  const [tree, ...paths] = fields // first field is the resulting tree oid
  const files = paths.slice(0, maxConflictFiles)
  if (result.code === 0) return tree && commitPattern.test(tree)
    ? {status: 'clean', files: [], truncated: false, tree}
    : unavailable('无法核对预演得到的文件快照。')
  return {status: 'conflict', files, truncated: paths.length > maxConflictFiles, tree}
}

export interface IntegrationStep {
  /** Stable id: a route id, or 'mainline'. */
  ref: string
  label: string
  branch?: string
  commit: string
  status: 'clean' | 'included' | 'conflict' | 'unavailable'
  files: string[]
  truncated: boolean
  commits?: Array<{id: string; subject: string}>
  reason?: string
}

export interface IntegrationPreview {
  target: {cwd: string; branch?: string; head: string}
  targets?: Array<{cwd: string; branch: string}>
  fastForward?: boolean
  pushHint?: string
  uncommitted?: {cwd: string; files: string[]; truncated: boolean; sessionId?: string}
  steps: IntegrationStep[]
  canApply: boolean
  fingerprint: string
  /** Git evidence shared by the reviews before and after recording an adoption. */
  gitFingerprint?: string
  /** Set when the whole preview is unusable (bad repository, no sources…). */
  reason?: string
}

type IntegrationTarget = IntegrationPreview['target']
type IntegrationSource = {ref: string; label: string; cwd: string; commit: string; branch?: string}

class DirtyMergeCheckout extends Error {
  readonly uncommitted: NonNullable<IntegrationPreview['uncommitted']>
  constructor(message: string, cwd: string, changes: string) {
    super(message)
    this.uncommitted = {cwd, ...uncommittedFiles(changes)}
  }
}

async function inspectIntegrationDirectory(cwd: string, identity: string) {
  const requested = await realpath(cwd)
  const root = await worktreeRoot(requested)
  const offset = relative(root, requested)
  if (isAbsolute(offset) || offset === '..' || offset.startsWith('..' + sep)) {
    throw new Error('工作目录不在对应的 Git 工作树中。')
  }
  const [state, stat] = await Promise.all([inspectCheckout(root, identity), lstat(requested, {bigint: true})])
  return {
    root, state,
    binding: [requested, root, `${stat.dev}:${stat.ino}`, state.directoryIdentity, state.branch, state.head] as const,
  }
}

async function inspectIntegrationTarget(identity: string, target: IntegrationTarget, {allowHeadAdvance = false} = {}) {
  const checkout = await inspectIntegrationDirectory(target.cwd, identity)
  const {state} = checkout
  if (!state.branch) throw new Error('目标目录未检出分支，请先切换到要合入的分支。')
  if ((!allowHeadAdvance && state.head !== target.head) || (target.branch !== undefined && state.branch !== target.branch)) {
    throw new Error('目标分支或提交已变化，请重新预览。')
  }
  if (state.busy || state.hiddenFiles) throw new Error('目标目录正在执行 Git 操作，或有未能核验的索引项。')
  if (state.dirty) throw new DirtyMergeCheckout('目标目录有未提交改动，请先处理后再合入。', target.cwd, state.changes)
  return checkout
}

export async function isExactMergeTarget(identity: string, target: IntegrationTarget): Promise<boolean> {
  if (!target.branch) return false
  const checkout = await inspectIntegrationTarget(identity, target).catch(() => undefined)
  return checkout?.root === target.cwd && checkout.binding[0] === target.cwd
}

export async function readMergedCheckoutHead(identity: string, target: IntegrationTarget): Promise<string | undefined> {
  if (!target.branch || !commitPattern.test(target.head)) return
  const checkout = await inspectIntegrationTarget(identity, target, {allowHeadAdvance: true}).catch(() => undefined)
  if (!checkout || checkout.root !== target.cwd || checkout.binding[0] !== target.cwd) return
  const {head} = checkout.state
  if (head === target.head) return head
  const witness = await runGitWithCode(checkout.root, ['merge-base', '--is-ancestor', target.head, head]).catch(() => undefined)
  if (witness?.code === 0 && await isExactMergeTarget(identity, {...target, head})) return head
}

async function inspectIntegrationSource(identity: string, source: IntegrationSource, targetRoot: string) {
  if (!commitPattern.test(source.commit)) throw new Error('无法核对窗口提交。')
  const checkout = await inspectIntegrationDirectory(source.cwd, identity)
  const {state} = checkout
  if (checkout.root === targetRoot || !state.branch || state.head !== source.commit ||
      (source.branch !== undefined && state.branch !== source.branch)) {
    throw new Error('窗口的工作树、分支或提交不匹配。')
  }
  if (state.busy || state.hiddenFiles) throw new Error('窗口正在执行 Git 操作，或有未能核验的索引项。')
  if (state.dirty) throw new DirtyMergeCheckout('窗口有未提交改动，请先审阅并提交。', source.cwd, state.changes)
  return checkout
}

// Preview commits never leave the object store. The real commits use the
// user's identity and the same trees, with one parent for each side of a merge.
const previewIdentity = {
  GIT_AUTHOR_NAME: 'Qask', GIT_AUTHOR_EMAIL: 'qask@preview.invalid', GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Qask', GIT_COMMITTER_EMAIL: 'qask@preview.invalid', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
} as const

async function createMergeCommit(root: string, tree: string, parents: [string, string], label?: string): Promise<string> {
  const preview = label === undefined
  const args = ['commit-tree', '--no-gpg-sign', tree, '-p', parents[0], '-p', parents[1],
    '-m', preview ? 'qask merge preview' : 'Merge window: ' + label]
  const {stdout, code} = await runGitWithCode(root, args, {includeUserConfig: !preview,
    env: preview ? {...previewIdentity} : undefined, timeout: 30_000})
  const commit = stdout.toString('utf8').trim()
  if (code !== 0 || !commitPattern.test(commit)) throw new Error(preview ? '无法模拟合并结果。' : '无法创建 Git 合并提交。')
  return commit
}

async function changedFiles(root: string, from: string, to: string) {
  const changes = records(await git(root, ['diff', '--raw', '-z', '--no-ext-diff', '--no-textconv',
    '--no-renames', '--ignore-submodules=none', from, to, '--']))
  const files: string[] = []
  let submodules = false
  for (let index = 0; index < changes.length; index += 2) {
    const [oldMode, newMode] = changes[index].slice(1).split(' ', 2)
    if (oldMode === '160000' || newMode === '160000') submodules = true
    if (files.length < maxFiles) files.push(changes[index + 1])
  }
  return {files, truncated: changes.length > 2 * maxFiles, submodules}
}

async function incomingCommits(root: string, from: string, to: string) {
  const fields = records(await git(root, ['log', '-z', '--format=%H%x00%s', '--max-count=' + (maxCommits + 1), from + '..' + to, '--']))
  const commits: WorkbenchMergePreview['commits'] = []
  for (let index = 0; index < fields.length && commits.length < maxCommits; index += 2) {
    commits.push({id: fields[index], subject: fields[index + 1]})
  }
  return {commits, truncated: fields.length > 2 * maxCommits}
}

/**
 * Fold each selected source into a virtual commit. Only Git objects are written;
 * the target ref, its index and its files are untouched until apply.
 */
async function prepareIntegration(repositoryIdentity: string, target: IntegrationTarget,
  sources: ReadonlyArray<IntegrationSource>, preferFastForward: boolean, allowIncluded: boolean) {
  const preview: IntegrationPreview = {target, steps: [], canApply: false, fingerprint: ''}
  let destination: Awaited<ReturnType<typeof inspectIntegrationTarget>> | undefined
  const execution: Array<{source: IntegrationSource; binding: readonly unknown[]; tree?: string}> = []
  if (!commitPattern.test(target.head)) preview.reason = '无法核对目标分支的提交。'
  else if (!sources.length) preview.reason = '没有选择要合入的窗口分支。'
  else {
    try {
      destination = await inspectIntegrationTarget(repositoryIdentity, target)
      preview.target = {cwd: destination.binding[0], branch: destination.state.branch, head: destination.state.head}
    } catch (error) {
      if (error instanceof DirtyMergeCheckout) preview.uncommitted = error.uncommitted
      preview.reason = error instanceof Error ? error.message : '无法读取目标目录。'
    }
  }
  if (!destination) return {preview, destination, execution}

  const {root} = destination
  let cursor = destination.state.head
  let stopped = false
  for (const source of sources) {
    const step: IntegrationStep = {ref: source.ref, label: source.label, branch: source.branch, commit: source.commit,
      status: 'unavailable', files: [], truncated: false}
    preview.steps.push(step)
    if (stopped) {
      step.reason = '前一路未通过，未继续预演。'
      continue
    }
    try {
      const checkout = await inspectIntegrationSource(repositoryIdentity, source, root)
      step.branch = checkout.state.branch
      const {code} = await runGitWithCode(root, ['merge-base', '--is-ancestor', source.commit, cursor])
      if (code === 0) {
        if (allowIncluded && sources.length === 1) {
          step.reason = '目标分支已包含此窗口的提交。'
        } else if (!execution.length || (await runGitWithCode(root, ['merge-base', '--is-ancestor', source.commit, destination.state.head])).code !== 1) {
          throw new Error('合入结果已包含该窗口的提交。')
        }
        // The target or an earlier selected branch already carries this commit.
        step.status = 'included'
        execution.push({source, binding: checkout.binding})
        continue
      }
      if (code !== 1) throw new Error('无法核对窗口提交的历史。')
      const fastForward = preferFastForward && sources.length === 1 &&
        (await runGitWithCode(root, ['merge-base', '--is-ancestor', cursor, source.commit])).code === 0
      const result: MergeConflictPreview = fastForward
        ? {status: 'clean', files: [], truncated: false, tree: await git(root, ['rev-parse', '--verify', source.commit + '^{tree}'])}
        : await inspectMergeConflicts(repositoryIdentity, {cwd: root, commit: cursor}, {cwd: checkout.root, commit: source.commit})
      if (result.status === 'conflict') {
        Object.assign(step, {status: result.status, files: result.files, truncated: result.truncated})
        stopped = true
        continue
      }
      if (result.status !== 'clean' || !result.tree) throw new Error(result.reason ?? '无法预演合并。')
      if (!fastForward && result.tree === await git(root, ['rev-parse', '--verify', cursor + '^{tree}'])) {
        // Choosing the target's contents can resolve a real conflict without changing its tree.
        const mergedHistory = await git(root, ['rev-list', '--merges', '--max-count=1', cursor + '..' + source.commit])
        if (!mergedHistory) throw new Error('该窗口没有可带入的文件改动。')
        step.reason = '文件内容相同，仅合入分支历史'
      }
      const [changes, history] = await Promise.all([changedFiles(root, cursor, result.tree), incomingCommits(root, cursor, source.commit)])
      if (changes.submodules) throw new Error('提交包含 Git 子模块改动，请在 ' + platformName() + ' 或 PR 中审阅和整合。')
      step.files = changes.files
      step.commits = history.commits
      step.truncated = changes.truncated || history.truncated
      if (fastForward) preview.fastForward = true
      cursor = fastForward ? source.commit : await createMergeCommit(root, result.tree, [cursor, source.commit])
      execution.push({source, binding: checkout.binding, tree: result.tree})
      step.status = 'clean'
    } catch (error) {
      if (error instanceof DirtyMergeCheckout) preview.uncommitted = error.uncommitted
      step.reason = error instanceof Error ? error.message : '无法核对窗口提交。'
      stopped = true
    }
  }

  if (!stopped) {
    preview.canApply = true
    preview.fingerprint = createHash('sha256').update(JSON.stringify([
      repositoryIdentity, destination.binding,
      execution.map(({source, binding, tree}) => [source.ref, binding, tree]),
      ...(preview.fastForward ? ['ff'] : []),
      ...(allowIncluded ? ['allow-included'] : []),
    ])).digest('hex')
  }
  return {preview, destination, execution}
}

export async function previewIntegration(repositoryIdentity: string, target: IntegrationTarget,
  sources: ReadonlyArray<IntegrationSource>, preferFastForward = false, allowIncluded = false): Promise<IntegrationPreview> {
  const {preview, execution} = await prepareIntegration(repositoryIdentity, target, sources, preferFastForward, allowIncluded)
  if (preview.canApply && execution.some(item => item.tree)) preview.pushHint = await pushHintFor(target.cwd, target.branch)
  return preview
}

export interface IntegrationApplyResult {
  applied: boolean
  /** Steps actually completed, in order. */
  steps: Array<{ref: string; status: 'merged' | 'included' | 'failed' | 'skipped'}>
  target?: IntegrationTarget
  error?: string
  warning?: string
  /** The stored receipt for a completed integration, used to continue a conversation into the target. */
  receipt?: ComparisonIntegrationRecord
}

/** A later commit can advance the same branch before a lost response is recovered. */
export async function integrationBranchContains(target: IntegrationTarget, identity: string): Promise<boolean> {
  if (!target.branch || !commitPattern.test(target.head) || await readComparisonRepositoryIdentity(target.cwd) !== identity) return false
  const {code} = await runGitWithCode(target.cwd, ['merge-base', '--is-ancestor', target.head, 'refs/heads/' + target.branch])
  return code === 0
}

async function committerReady(root: string): Promise<boolean> {
  try {
    return Boolean((await git(root, ['var', 'GIT_COMMITTER_IDENT'])).trim())
  } catch {
    return false
  }
}

export async function applyIntegration(repositoryIdentity: string, target: IntegrationTarget,
  sources: ReadonlyArray<IntegrationSource>, fingerprint: string,
  beforeApply?: (preview: IntegrationPreview, destination: IntegrationTarget) => Promise<void>,
  preferFastForward = false, allowIncluded = false): Promise<IntegrationApplyResult> {
  return withTargetWorktreeLock(target.cwd, async root => {
    const fail = (error: string): IntegrationApplyResult => ({applied: false, steps: [], error})
    if (!root) return fail('目标工作树不可用，请重新预览。')
    const {preview, destination, execution} = await prepareIntegration(repositoryIdentity, target, sources, preferFastForward, allowIncluded)
    if (!destination || root !== destination.root || !preview.canApply || preview.fingerprint !== fingerprint) {
      return fail(preview.reason ?? preview.steps.find(step => step.status === 'unavailable')?.reason ??
        '分支、目录或合入结果已变化，请重新预览。')
    }
    const writesCommit = execution.some(item => item.tree)
    if (writesCommit && !preview.fastForward && !await committerReady(root)) {
      return fail('需要先配置 Git 的 user.name 和 user.email，才能创建合并提交。')
    }
    let merged = destination.state.head
    try {
      for (const {source, tree} of execution) {
        if (tree) merged = preview.fastForward ? source.commit : await createMergeCommit(root, tree, [merged, source.commit], source.label)
      }
      const appliedTarget = {cwd: root, branch: destination.state.branch, head: merged}
      if (writesCommit) await beforeApply?.(preview, appliedTarget)
      for (const {source, binding} of execution) {
        const checkedSource = await inspectIntegrationSource(repositoryIdentity, source, root)
        if (JSON.stringify(checkedSource.binding) !== JSON.stringify(binding)) {
          return fail('窗口分支或目录已变化，请重新预览。')
        }
      }
      const checkedTarget = await inspectIntegrationTarget(repositoryIdentity, target)
      if (!checkedTarget.state.branch || JSON.stringify(checkedTarget.binding) !== JSON.stringify(destination.binding)) {
        return fail('目标分支或目录已变化，请重新预览。')
      }
      if (!writesCommit) {
        // The verified checkout already contains the source. No Git command will advance its ref.
        await beforeApply?.(preview, appliedTarget)
        return {applied: true, steps: execution.map(({source}) => ({ref: source.ref, status: 'included'})), target: appliedTarget}
      }
      let verification: Awaited<ReturnType<typeof fastForward>>
      try {
        verification = await fastForward(root, repositoryIdentity, checkedTarget.state.branch, merged)
      } catch (error) {
        const reason = error instanceof Error ? error.message : ''
        return fail(`无法确认合入成功，请在 ${platformName()} 核对目标分支和文件。${reason}`)
      }
      return {applied: true, ...verification, steps: execution.map(({source}) => ({ref: source.ref, status: 'merged'})),
        target: appliedTarget}
    } catch (error) {
      return fail(error instanceof Error ? error.message : '无法核对合入结果，请检查目标分支。')
    }
  })
}

/**
 * A copy-pasteable command to publish the target branch, if this repository has
 * a remote. We deliberately never run it: pushing is an outward action that
 * belongs to the user, not to a local workbench.
 */
async function pushHintFor(root: string, branch: string | undefined): Promise<string | undefined> {
  if (!branch) return undefined
  const shellWord = (value: string) => /^[\w./-]+$/.test(value) ? value : "'" + value.replace(/'/g, "'\\''") + "'"
  const command = (remote: string) => `git push -- ${shellWord(remote)} ${shellWord(branch)}`
  try {
    const upstream = await git(root, ['rev-parse', '--symbolic-full-name', '@{u}'])
    const remote = await git(root, ['config', '--get', `branch.${branch}.remote`])
    if (remote && remote !== '.' && upstream.startsWith(`refs/remotes/${remote}/`)) {
      return remote === 'origin' ? 'git push' : command(remote)
    }
  } catch { /* no upstream yet */ }
  try {
    const remote = (await git(root, ['remote'])).split('\n').map(name => name.trim()).filter(Boolean)[0]
    return remote ? command(remote) : undefined
  } catch {
    return undefined
  }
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
      return stop(preview, 'source-unavailable', '已采纳窗口的分支已变化，请在会话中核对当前分支。')
    }
    preview.targets = (await listWorktrees(sourceRoot)).filter(tree => tree.branch && tree.branch !== sourceState.branch &&
      !tree.path.split(sep).includes('.qask-recycle'))
      .map(tree => ({ cwd: tree.path, branch: tree.branch }))
  } catch (error) {
    return stop(preview, 'source-unavailable', error instanceof Error ? error.message : '无法读取已采纳窗口的工作目录。')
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
    incomingCommits(sourceRoot, to, from),
    changedFiles(sourceRoot, to, from),
  ])
  const [targetOnly, sourceOnly] = counts.split(/\s+/).map(Number)
  preview.commits = history.commits
  preview.files = changes.files
  preview.truncated = changes.truncated || history.truncated

  if (sourceState.busy || sourceState.hiddenFiles) return stop(preview, 'source-unavailable', '请在 ' + platformName() + ' 完成当前 Git 操作，并检查隐藏的索引改动。')
  if (sourceState.dirty) return stop({ ...preview, uncommitted: uncommittedFiles(sourceState.changes) }, 'source-dirty',
    '请先审阅并提交所选窗口的改动。')
  if (sourceOnly === 0) return stop(preview, 'already-merged', '目标分支已包含所选提交。')
  if (targetState.busy || targetState.hiddenFiles) return stop(preview, 'target-unavailable', '请在目标目录完成当前 Git 操作，并检查隐藏的索引改动。')
  if (targetState.dirty) return stop({ ...preview, uncommitted: uncommittedFiles(targetState.changes) }, 'target-dirty',
    '目标目录有未提交改动，请先打开目标分支处理。')
  if (targetOnly > 0) {
    // The common case: another parallel window was merged into this branch first,
    // or the user committed to it directly. Two sibling branches can never
    // fast-forward into each other, so we stop and explain instead of merging.
    return stop(preview, 'diverged',
      '目标分支已有其他提交（例如另一路窗口已合入，或你自己提交过）。一次只能合入一路；' +
      '其余窗口请依次合入，或到 ' + platformName() + ' / PR 中合并。')
  }
  if (changes.submodules) return stop(preview, 'target-unavailable', '提交包含 Git 子模块改动，请在 ' + platformName() + ' 或 PR 中审阅和整合。')

  const fingerprint = createHash('sha256').update(JSON.stringify([
    target.repositoryIdentity, preview.source, sourceRoot, sourceState.directoryIdentity,
    preview.target, targetState.directoryIdentity,
  ])).digest('hex')
  const pushHint = await pushHintFor(preview.target.cwd, preview.target.branch)
  return { ...preview, canApply: true, status: 'ready', fingerprint, ...(pushHint ? { pushHint } : {}) }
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
    if (!checked.canApply || checked.fingerprint !== fingerprint || !checked.source.head || !checked.target.branch) return stale()
    try {
      const verification = await fastForward(root, target.repositoryIdentity, checked.target.branch, checked.source.head)
      return { ...checked, ...verification, target: { ...checked.target, head: checked.source.head }, applied: true }
    } catch (error) {
      const reason = error instanceof Error ? error.message : '无法确认合入结果。'
      return { ...stop(checked, 'target-unavailable', `请在 ${platformName()} 核对目标分支和文件。${reason}`), applied: false }
    }
  })
}

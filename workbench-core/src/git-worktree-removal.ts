import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { withTargetWorktreeLock } from './comparison-apply.js'
import { assertManagedRouteUnused, readCleanupEntries } from './comparison-cleanup.js'
import { ComparisonError } from './comparison-helpers.js'
import { liveCheckoutOptions, withoutCheckoutFilters } from './git-checkout.js'
import { runGit, runGitText } from './safe-git.js'
import { gitWorktreeRoot, type WorktreeInfo } from './worktree.js'
import { durableWorktreeDirectoryIdentity } from './worktree-identity.js'

interface RegisteredCheckout {
  path: string
  head?: string
  ref?: string
  bare: boolean
  locked: boolean
  prunable: boolean
}

const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const checkoutChecks = [
  '-c', 'core.filemode=true', '-c', 'core.ignoreStat=false', '-c', 'core.trustctime=true',
  '-c', 'core.checkStat=default', '-c', 'status.showUntrackedFiles=all',
]
const activeMarkers = [
  'MERGE_HEAD', 'MERGE_AUTOSTASH', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'AUTO_MERGE',
  'rebase-apply', 'rebase-merge', 'sequencer', 'BISECT_START', 'index.lock', 'locked', 'config.worktree', 'info',
]

function contains(root: string, path: string): boolean {
  const offset = relative(root, path)
  return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep)
}

async function statIfPresent(path: string) {
  try { return await lstat(path, {bigint: true}) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function hasLocalRefs(path: string): Promise<boolean> {
  const stat = await statIfPresent(path)
  if (!stat) return false
  if (!stat.isDirectory()) return true
  for (const name of await readdir(path)) {
    if (await hasLocalRefs(join(path, name))) return true
  }
  return false
}

async function readLocalGitHeads(gitDir: string): Promise<string[]> {
  const reads = await Promise.all(['ORIG_HEAD', 'FETCH_HEAD'].map(async name => {
    const path = join(gitDir, name)
    const stat = await statIfPresent(path)
    if (!stat) return []
    if (!stat.isFile() || stat.size > 1024n * 1024n) throw new Error('无法核对此工作树独有的 Git 记录。')
    return (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => line.split('\t', 1)[0])
  }))
  return reads.flat()
}

export async function registeredCheckouts(root: string): Promise<RegisteredCheckout[]> {
  const raw = await runGit(root, ['worktree', 'list', '--porcelain', '-z'], liveCheckoutOptions)
  const decoded = new TextDecoder('utf-8', {fatal: true}).decode(raw)
  return decoded.split('\0\0').flatMap(entry => {
    const fields = entry.split('\0')
    const field = (prefix: string) => fields.find(value => value.startsWith(prefix))?.slice(prefix.length)
    const path = field('worktree ')
    if (path === undefined) return []
    return [{path, head: field('HEAD '), ref: field('branch '), bare: fields.includes('bare'),
      locked: fields.some(value => value === 'locked' || value.startsWith('locked ')),
      prunable: fields.some(value => value === 'prunable' || value.startsWith('prunable '))}]
  })
}

function independentCheckout(path: string, primary: string, project: string): boolean {
  return isAbsolute(path) && resolve(path) === path && !contains(path, primary) && !contains(path, project) &&
    !path.split(sep).includes('.qask-recycle')
}

/** Read display entries and deletion candidates from the same live Git listing. */
export async function gitWorktreeChooserEntries(project: string): Promise<{worktrees: WorktreeInfo[]; removalPaths: Set<string>}> {
  const entries = await registeredCheckouts(project)
  const paths = await Promise.all(entries.map(tree => realpath(tree.path).catch(() => undefined)))
  const primary = paths[0] ?? entries[0]?.path
  const worktrees: WorktreeInfo[] = []
  const removalPaths = new Set<string>()
  for (const [index, tree] of entries.entries()) {
    const path = paths[index]
    if (!path) continue
    if (!tree.bare && !tree.prunable && !path.split(sep).includes('.qask-recycle')) {
      const branch = tree.ref?.startsWith('refs/heads/') ? tree.ref.slice('refs/heads/'.length) : ''
      worktrees.push({path, branch})
    }
    if (index > 0 && primary && path === tree.path && independentCheckout(path, primary, project)) {
      removalPaths.add(path)
    }
  }
  return {worktrees, removalPaths}
}

async function readCheckoutGroup(projectDirectory: string) {
  const project = await gitWorktreeRoot(projectDirectory)
  const registered = await registeredCheckouts(project)
  const [primary, ...trees] = registered
  const primaryPath = primary && await realpath(primary.path).catch(() => primary.path)
  return {project, primaryPath, trees, registered}
}

type CheckoutGroup = Awaited<ReturnType<typeof readCheckoutGroup>>

/** Find removal candidates from one Git registration listing for the current preview. */
export function createGitWorktreeRemovalLookup(projectDirectory: string) {
  let registrations: Promise<CheckoutGroup> | undefined
  const group = () => registrations ??= readCheckoutGroup(projectDirectory)
  async function find(matches: (path: string) => boolean) {
    const observed = await group()
    const {project, primaryPath, trees} = observed
    if (!primaryPath) return []
    const targets = await Promise.all(trees.filter(tree => matches(tree.path)).map(async tree =>
      independentCheckout(tree.path, primaryPath, project) &&
      await realpath(tree.path).catch(() => undefined) === tree.path
        ? {path: tree.path, branch: tree.ref?.slice('refs/heads/'.length),
          inspect: () => inspectRemovalCandidate(projectDirectory, tree.path, observed)} : undefined))
    return targets.filter((target): target is NonNullable<typeof target> => target !== undefined)
  }
  return {find, registrations: async () => (await group()).registered,
    inspect: async (path: string) => inspectRemovalCandidate(projectDirectory, path, await group())}
}

async function directory(path: string, allowSticky = false) {
  const stat = await lstat(path, {bigint: true})
  if (!stat.isDirectory() || await realpath(path) !== path ||
    ((stat.mode & 0o022n) !== 0n && !(allowSticky && (stat.mode & 0o1000n) !== 0n))) {
    throw new Error('无法安全核对工作树目录的位置或权限。')
  }
  return stat
}

async function inventory(root: string, device: bigint) {
  if (process.platform === 'linux') {
    const mounts = (await readFile('/proc/self/mountinfo', 'utf8')).trimEnd().split('\n')
    if (mounts.some(line => contains(root, line.split(' ')[4].replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)))))) {
      throw new Error('工作树中有其他文件系统挂载。')
    }
  }
  const digest = createHash('sha256')
  let bytes = 0
  let files = 0
  let entries = 0
  async function visit(path: string) {
    if (await realpath(path) !== path) throw new Error('工作树目录已变化，请重新核对。')
    const names = (await readdir(path)).sort()
    if (path !== root && (names.some(name => name.toLowerCase() === '.git') ||
      (names.includes('HEAD') && names.includes('objects') && (names.includes('refs') || names.includes('reftable'))))) {
      throw new Error('工作树中包含另一个 Git 仓库。')
    }
    const candidates = path === root ? names.filter(name => name !== '.git') : names
    for await (const {path: entry, stat} of readCleanupEntries(path, candidates)) {
      if (++entries > 200_000) throw new Error('工作树文件太多，暂无法核对删除范围。')
      if (stat.dev !== device) throw new Error('工作树中有其他文件系统挂载。')
      if (!stat.isDirectory() && !stat.isSymbolicLink() && (!stat.isFile() || stat.nlink !== 1n)) {
        throw new Error('工作树中含有特殊文件或硬链接。')
      }
      digest.update(JSON.stringify([relative(root, entry),
        ...[stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)]) + '\0')
      if (stat.isDirectory()) await visit(entry)
      else { files++; bytes += Number(stat.size) }
    }
  }
  await visit(root)
  return {bytes, files, inventoryHash: digest.digest('hex')}
}

async function inspectCheckoutGitState(projectDirectory: string, path: string, observed?: CheckoutGroup) {
  const {project, primaryPath, trees} = observed ?? await readCheckoutGroup(projectDirectory)
  const found = trees.filter(tree => tree.path === path)
  if (!primaryPath || !independentCheckout(path, primaryPath, project) || found.length !== 1) {
    throw new Error('此目录不是可删除的独立 Git 工作树。')
  }
  const [tree] = found
  if (tree.locked) throw new Error('此工作树已被 Git 锁定，请先解锁。')
  if (tree.prunable) throw new Error('Git 的工作树登记与目录不一致，请先修复。')
  if (!tree.head || !commitId.test(tree.head)) throw new Error('无法核对工作树的 Git 提交。')

  const [stat, parent, gitFile, commonPath, checkoutCommonAndHead, gitDir, checkoutRoot, sourceRoot, symbolicHead] = await Promise.all([
    directory(path), directory(dirname(path), true), lstat(join(path, '.git')),
    runGitText(project, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    runGitText(path, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--verify', '--end-of-options', 'HEAD^{commit}']),
    runGitText(path, ['rev-parse', '--absolute-git-dir']),
    gitWorktreeRoot(path),
    observed ? gitWorktreeRoot(projectDirectory) : project,
    runGitText(path, ['symbolic-ref', '--quiet', '--no-recurse', 'HEAD']).catch(error => {
      if (error.code === 1) return undefined
      throw error
    }),
  ])
  const checkoutState = checkoutCommonAndHead.split('\n')
  const head = checkoutState.pop()!
  const [common, checkoutCommon, canonicalGitDir] = await Promise.all([
    realpath(commonPath), realpath(checkoutState.join('\n')), realpath(gitDir),
  ])
  if (!gitFile.isFile() || gitDir !== canonicalGitDir || checkoutCommon !== common ||
    dirname(gitDir) !== join(common, 'worktrees') || contains(path, common) || checkoutRoot !== path ||
    sourceRoot !== project || head !== tree.head || symbolicHead !== tree.ref) {
    throw new Error('Git 工作树、目录或提交已变化，请重新核对。')
  }
  const [commonStat, gitStat, backlink, markers, localRefs, indexProof, filters, index, headLog, localHeads] = await Promise.all([
    lstat(common, {bigint: true}), directory(gitDir), readFile(join(gitDir, 'gitdir'), 'utf8'),
    Promise.all(activeMarkers.map(marker => statIfPresent(join(gitDir, marker)))),
    hasLocalRefs(join(gitDir, 'refs')),
    runGitText(path, ['ls-files', '-v', '--stage', '-z']), withoutCheckoutFilters(path),
    readFile(join(gitDir, 'index')), runGitText(path, ['reflog', '--format=%H', 'HEAD']), readLocalGitHeads(gitDir),
  ])
  if (!commonStat.isDirectory() || await realpath(resolve(gitDir, backlink.replace(/\n$/, ''))) !== join(path, '.git')) {
    throw new Error('Git 工作树登记已变化，请重新核对。')
  }
  if (markers.some(Boolean)) throw new Error('工作树有进行中的 Git 操作或独立 Git 配置。')
  if (localRefs || await runGitText(path, ['for-each-ref', '--format=%(refname)', 'refs/bisect/', 'refs/rewritten/', 'refs/worktree/'])) {
    throw new Error('此工作树有独立的 Git 引用，请先保留。')
  }
  if (indexProof.split('\0').filter(Boolean).some(entry => !/^H (?:100644|100755|120000) [a-f0-9]+ 0\t/.test(entry))) {
    throw new Error('工作树含有子模块、冲突或特殊 Git 索引条目，无法安全删除。')
  }

  if (tree.ref) {
    const ref = await runGitText(path, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', '--', tree.ref])
    if (!tree.ref.startsWith('refs/heads/') || !ref.split('\n').includes(`${tree.ref}\0${head}\0`)) {
      throw new Error('无法核对保留工作树提交的本地分支。')
    }
  }
  const commits = [...new Set([head, ...headLog.split('\n').filter(Boolean), ...localHeads])]
  if (commits.some(commit => !commitId.test(commit)) || await runGitText(path, ['rev-list', '--max-count=1', '--stdin'], {
    input: [...commits, '--not', '--branches', '--tags'].join('\n') + '\n',
  })) throw new Error('工作树里有本地分支或标签未保留的提交，请先保留这些提交。')

  const gitOptions = [...checkoutChecks, ...filters]
  const gitFingerprint = createHash('sha256').update(JSON.stringify([project, path, tree.ref, head, gitDir, gitOptions,
    ...[stat, parent, commonStat, gitStat].map(info => [String(info.dev), String(info.ino)]),
    headLog, localHeads])).update(index).digest('hex')
  return {project, repository: primaryPath, gitOptions, path, branch: tree.ref?.slice('refs/heads/'.length),
    commit: head, directoryIdentity: `${stat.dev}:${stat.ino}`, durableDirectoryIdentity: durableWorktreeDirectoryIdentity(stat),
    device: stat.dev, gitFingerprint}
}

function localCheckoutFiles(path: string) {
  // No exclude rules: ignored files and empty untracked directories count as local files.
  return runGit(path, ['ls-files', '--others', '--directory', '-z'])
}

async function inspectCheckout(projectDirectory: string, path: string, observed?: CheckoutGroup) {
  const checkout = await inspectCheckoutGitState(projectDirectory, path, observed)
  const [localFiles, status] = await Promise.all([
    localCheckoutFiles(path),
    runGit(path, [...checkout.gitOptions, 'status', '--porcelain=v1', '-z', '--untracked-files=no', '--ignore-submodules=none'], liveCheckoutOptions),
  ])
  if (localFiles.length || status.length) {
    throw new ComparisonError('worktree-dirty', '工作树有未提交改动或未跟踪、被忽略的文件。')
  }
  const {bytes, files, inventoryHash} = await inventory(path, checkout.device)
  const fingerprint = createHash('sha256').update(checkout.gitFingerprint).update(inventoryHash).digest('hex')
  return {...checkout, bytes, files, fingerprint}
}

type GitWorktreeRemovalProof = Pick<Awaited<ReturnType<typeof inspectCheckout>>,
  'path' | 'repository' | 'branch' | 'commit' | 'directoryIdentity' | 'durableDirectoryIdentity' | 'bytes' | 'files' | 'fingerprint'>

async function inspectRemovalCandidate(projectDirectory: string, path: string, observed?: CheckoutGroup): Promise<GitWorktreeRemovalProof> {
  const {repository, branch, commit, directoryIdentity, durableDirectoryIdentity, bytes, files, fingerprint} = await inspectCheckout(projectDirectory, path, observed)
  await assertManagedRouteUnused(path)
  return {repository, path, branch, commit, directoryIdentity, durableDirectoryIdentity, bytes, files, fingerprint}
}

export function inspectGitWorktreeRemoval(projectDirectory: string, path: string): Promise<GitWorktreeRemovalProof> {
  return inspectRemovalCandidate(projectDirectory, path)
}

export async function removeGitWorktree(projectDirectory: string, path: string,
  beforeRemoval: (proof: GitWorktreeRemovalProof) => Promise<void>): Promise<void> {
  await withTargetWorktreeLock(path, async root => {
    if (root !== path) throw new ComparisonError('stale-preview', '工作树目录已变化，请重新核对。')
    const confirmed = await inspectCheckout(projectDirectory, path)
    await beforeRemoval(confirmed)
    await assertManagedRouteUnused(path)
    const [current, localFiles] = await Promise.all([inspectCheckoutGitState(projectDirectory, path), localCheckoutFiles(path)])
    if (localFiles.length) throw new ComparisonError('worktree-dirty', '工作树出现新的本地文件，目录会保留。')
    if (current.gitFingerprint !== confirmed.gitFingerprint) {
      throw new ComparisonError('stale-preview', '工作树的 Git 状态已变化，目录会保留。')
    }
    await runGit(current.project, [...current.gitOptions, 'worktree', 'remove', '--', path], liveCheckoutOptions)
    const [remaining, registered] = await Promise.all([statIfPresent(path), registeredCheckouts(current.project)])
    if (remaining || registered.some(tree => tree.path === path)) {
      throw new Error('Git 未确认已移除工作树。')
    }
  })
}

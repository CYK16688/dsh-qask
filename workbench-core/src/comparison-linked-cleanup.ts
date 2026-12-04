import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assertManagedRouteUnused, readCleanupEntries, type ManagedRoutePreview, type QuarantinedRoute } from './comparison-cleanup.js'
import { comparisonStorageGit, inspectSnapshotSource, readComparisonRepositoryIdentity, validateComparisonStorageId } from './comparison-snapshot.js'
import type { ComparisonRoute } from './comparison-types.js'
import { assertReservedNamedWorktree } from './worktree.js'
import { registeredCheckouts } from './git-worktree-removal.js'

export interface LinkedRouteTarget {
  allocation: NonNullable<ComparisonRoute['allocatedWorktree']>
  snapshotId: string
  routeKey: string
  cwd: string
  discardSavedChanges?: true
  protectSavedChanges?: true
}

interface WriteGuard {
  expectedFingerprint: string
  beforeWrite: (preview: ManagedRoutePreview) => Promise<void>
}

type LinkedRoutePreview = ManagedRoutePreview & { purgeBlockedReason?: string }
type QuarantinedLinkedRoute = QuarantinedRoute & { purgeBlockedReason?: string }

interface LinkedWorktreeBranchProof {
  ref: string
  commit: string
}

export interface LinkedBranchProof extends LinkedWorktreeBranchProof {
  retainedRef?: string
  retainedCommit: string
}

async function linkedBranchCheckouts(repo: string, ref: string): Promise<string[]> {
  const entries = await comparisonStorageGit(repo, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true})
  return entries.split('\0\0').flatMap(entry => {
    const fields = entry.split('\0')
    const path = fields.find(field => field.startsWith('worktree '))
    return path && fields.includes('branch ' + ref) ? [path.slice('worktree '.length)] : []
  })
}

/** Verify the local branch that will retain the checkout's current commit after removal. */
export async function inspectLinkedWorktreeBranch(allocation: LinkedRouteTarget['allocation'], path: string): Promise<LinkedWorktreeBranchProof> {
  await assertReservedNamedWorktree(allocation, path)
  const repo = allocation.linked!.repoRoot
  const ref = 'refs/heads/' + allocation.branch
  const [commit, head, checkouts, refs] = await Promise.all([
    comparisonStorageGit(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']),
    comparisonStorageGit(path, ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}']),
    linkedBranchCheckouts(repo, ref),
    comparisonStorageGit(repo, ['for-each-ref', '--format=%(refname)%00%(symref)', '--', ref]),
  ])
  if (commit !== head || !refs.split('\n').includes(ref + '\0')) {
    throw new Error('无法核实工作树提交所在的本地分支，目录会保留。')
  }
  if (checkouts.length !== 1 || checkouts[0] !== path) {
    throw new Error('此分支的检出目录已变化，会保留工作树。')
  }
  return {ref, commit}
}

/** Identify the plugin-created branch and the source ref that independently retains its commits. */
export async function inspectLinkedBranch(allocation: LinkedRouteTarget['allocation'], path: string,
  retainedBranch?: string): Promise<LinkedBranchProof> {
  await assertReservedNamedWorktree(allocation, path)
  return inspectMergedWorktreeBranch(allocation.linked!.repoRoot, allocation.branch,
    {retainedBranch, path, detachedCommit: allocation.linked!.commit})
}

export async function inspectUnattachedLinkedBranch(allocation: LinkedRouteTarget['allocation'], expectedCommit: string,
  retainedBranch?: string): Promise<LinkedBranchProof> {
  if (allocation.createdBranch !== allocation.branch || !allocation.linked?.ready ||
      await readComparisonRepositoryIdentity(allocation.linked.repoRoot) !== allocation.linked.repositoryIdentity) {
    throw new Error('无法核实分支的创建记录，会保留此分支。')
  }
  const proof = await inspectMergedWorktreeBranch(allocation.linked.repoRoot, allocation.branch,
    {retainedBranch, detachedCommit: allocation.linked.commit})
  if (proof.commit !== expectedCommit || !proof.retainedRef) throw new Error('分支提交已变化或无法核对主线，会保留此分支。')
  return proof
}

export async function inspectMergedWorktreeBranch(repo: string, branch: string,
  {retainedBranch, path, detachedCommit}: {retainedBranch?: string; path?: string; detachedCommit?: string} = {}): Promise<LinkedBranchProof> {
  const ref = 'refs/heads/' + branch
  const retainedRef = retainedBranch ? 'refs/heads/' + retainedBranch
    : await comparisonStorageGit(repo, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => undefined)
  if (ref === retainedRef || !branch) throw new Error('此工作树的分支与主线相同，会保留。')
  const [commit, retainedCommit, checkouts, refs] = await Promise.all([
    comparisonStorageGit(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']),
    comparisonStorageGit(repo, ['rev-parse', '--verify', '--end-of-options', (retainedRef ?? 'HEAD') + '^{commit}']),
    linkedBranchCheckouts(repo, ref),
    comparisonStorageGit(repo, ['for-each-ref', '--format=%(refname)%00%(symref)', '--', ref, ...(retainedRef ? [retainedRef] : [])]),
  ])
  const direct = refs.split('\n')
  if (!direct.includes(ref + '\0') || (retainedRef && !direct.includes(retainedRef + '\0'))) {
    throw new Error('分支已变成符号引用，无法安全核对，会保留工作树。')
  }
  if (path ? checkouts.length !== 1 || checkouts[0] !== path : checkouts.length > 0) {
    throw new Error('其他工作树正在使用此分支，会保留。')
  }
  if (!retainedRef && (commit !== detachedCommit || commit !== retainedCommit)) {
    throw new Error('无法确认主线已保留此分支提交，会保留工作树。')
  }
  await comparisonStorageGit(repo, ['merge-base', '--is-ancestor', commit, retainedCommit]).catch(() => {
    throw new Error(path ? '分支还有未合入主线的提交，会保留工作树。' : '分支还有未合入主线的提交，会保留此分支。')
  })
  return {ref, commit, retainedRef, retainedCommit}
}

export async function deleteMergedWorktreeBranch(repo: string, proof: LinkedBranchProof): Promise<void> {
  const prefix = 'refs/heads/'
  const {ref, retainedRef} = proof
  if (!ref.startsWith(prefix) || !retainedRef?.startsWith(prefix) || ref === retainedRef) {
    throw new Error('无法确认分支未被使用或其提交已保留。')
  }
  const branch = ref.slice(prefix.length)
  const current = await inspectMergedWorktreeBranch(repo, branch, {retainedBranch: retainedRef.slice(prefix.length)})
  if (current.commit !== proof.commit || current.retainedCommit !== proof.retainedCommit) {
    throw new Error('分支提交已变化，会保留此分支。')
  }
  // Let Git check all worktrees again at deletion, including branches in use by rebase or bisect.
  await comparisonStorageGit(repo, ['branch', '--delete', '--', branch], {includeUserConfig: true})
}

interface DismissBranchProof extends LinkedWorktreeBranchProof {
  retainedRef: string
  retainedCommit: string
  initialCommit: string
  reflog: string
  unmergedCommits: number
}

/** Other windows may share the same occupancy checks within a read-only preview. */
export function createDismissBranchCheckoutCheck(read: () => ReturnType<typeof registeredCheckouts>) {
  const operations = new Map<string, Promise<void>>()
  let linkedGitDirs: Promise<Map<string, string>> | undefined
  async function readLinkedGitDirs(primary: string) {
    const directory = await comparisonStorageGit(primary, ['rev-parse', '--path-format=absolute', '--git-path', 'worktrees'])
    const byCheckout = new Map<string, string>()
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const gitDir = join(directory, entry.name)
      const backlink = await readFile(join(gitDir, 'gitdir'), 'utf8').catch(error => {
        if (!isAbsent(error)) throw error
      })
      if (!backlink) continue
      const checkout = dirname(resolve(gitDir, backlink.replace(/\n$/, '')))
      if (byCheckout.has(checkout)) throw new Error('无法核对 Git 工作树登记，会保留分支。')
      byCheckout.set(checkout, gitDir)
    }
    return byCheckout
  }
  async function checkOperations(checkout: string, prunable: boolean, primary: string) {
    // Git keeps the operation state even when the checkout directory disappears.
    const gitDir = prunable
      ? (await (linkedGitDirs ??= readLinkedGitDirs(primary))).get(checkout)
      : await comparisonStorageGit(checkout, ['rev-parse', '--absolute-git-dir'])
    if (!gitDir) throw new Error('无法核对 Git 工作树登记，会保留分支。')
    // Rebase, bisect and sequencer operations may reserve a ref with a detached HEAD.
    if ((await Promise.all(['rebase-apply', 'rebase-merge', 'BISECT_START', 'sequencer']
      .map(name => exists(join(gitDir, name))))).some(Boolean)) {
      throw new Error('其他工作树正在进行 Git 操作，无法核对分支占用。')
    }
  }
  return async (ref: string, path?: string) => {
    const entries = await read()
    const checkedOut = entries.filter(tree => tree.ref === ref)
    if (path ? checkedOut.length !== 1 || checkedOut[0].path !== path || checkedOut[0].prunable : checkedOut.length) {
      throw new Error('此分支的检出目录已变化，会保留分支。')
    }
    const others = entries.filter(tree => tree.path !== path && !tree.bare)
    for (let offset = 0; offset < others.length; offset += 4) {
      await Promise.all(others.slice(offset, offset + 4).map(({path, prunable}) => {
        const existing = operations.get(path)
        if (existing) return existing
        const checking = checkOperations(path, prunable, entries[0].path)
        operations.set(path, checking)
        return checking
      }))
    }
  }
}

/** This proof is only for the explicitly discarded branch of an ended comparison. */
export async function inspectDismissBranch(repo: string, branch: string, initialCommit: string,
  retainedBranch?: string, path?: string, checkCheckouts = createDismissBranchCheckoutCheck(() => registeredCheckouts(repo))): Promise<DismissBranchProof> {
  const ref = 'refs/heads/' + branch
  const retainedRef = retainedBranch ? 'refs/heads/' + retainedBranch : await comparisonStorageGit(repo, ['symbolic-ref', '--quiet', 'HEAD'])
  if (ref === retainedRef || !retainedRef.startsWith('refs/heads/')) throw new Error('不能删除项目主线或合入目标分支。')
  await Promise.all([ref, retainedRef].map(name => comparisonStorageGit(repo, ['check-ref-format', name])))
  const [refs, log] = await Promise.all([
    comparisonStorageGit(repo, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', '--', ref, retainedRef]),
    comparisonStorageGit(repo, ['reflog', 'show', '--date=raw', '--format=%H%x00%gD%x00%gn%x00%gs', ref]),
    checkCheckouts(ref, path),
  ])
  const direct = refs.split('\n').map(entry => entry.split('\0'))
  const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
  const resolve = (name: string) => direct.find(([key, oid, symref]) => key === name && commitId.test(oid) && !symref)?.[1]
  const commit = resolve(ref)
  const retainedCommit = resolve(retainedRef)
  if (!commit || !retainedCommit) throw new Error('无法核对本地分支及其合入目标。')
  const entries = log.split('\n').filter(Boolean).map(entry => entry.split('\0'))
  const creation = entries.at(-1)
  if (!creation || creation[0] !== initialCommit || creation[3] !== 'branch: Created from ' + initialCommit ||
      entries[0][0] !== commit || entries.some(entry => !commitId.test(entry[0]))) {
    throw new Error('无法核实此工作台创建的分支及其历史，会保留分支。')
  }
  const commits = [...new Set(entries.map(entry => entry[0]))]
  const [unreferenced, unmerged] = await Promise.all([
    comparisonStorageGit(repo, ['rev-list', '--max-count=1', '--stdin'],
      {input: [...commits, '--not', '--branches', '--tags', '--remotes'].join('\n') + '\n'}),
    comparisonStorageGit(repo, ['rev-list', '--count', retainedCommit + '..' + commit]),
  ])
  if (unreferenced) {
    throw new Error('分支历史还有无法从其他引用找回的旧提交，会保留分支。')
  }
  const unmergedCommits = Number(unmerged)
  if (!Number.isSafeInteger(unmergedCommits) || unmergedCommits < 0) throw new Error('无法核对未合入的提交数量。')
  return {ref, commit, retainedRef, retainedCommit, initialCommit,
    reflog: createHash('sha256').update(log).digest('hex'), unmergedCommits}
}

export async function deleteDismissBranch(repo: string, proof: DismissBranchProof): Promise<void> {
  const current = await inspectDismissBranch(repo, proof.ref.slice('refs/heads/'.length), proof.initialCommit,
    proof.retainedRef.slice('refs/heads/'.length))
  if (JSON.stringify(current) !== JSON.stringify(proof)) throw new Error('分支提交或历史已变化，会保留分支。')
  await comparisonStorageGit(repo, ['update-ref', '--stdin'], {input: [
    'start', 'option no-deref', 'verify ' + proof.retainedRef + ' ' + proof.retainedCommit,
    'option no-deref', 'delete ' + proof.ref + ' ' + proof.commit, 'prepare', 'commit', '',
  ].join('\n')})
}

function isAbsent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, error => {
    if (isAbsent(error)) return false
    throw error
  })
}

function pathsFor({allocation, snapshotId, routeKey, cwd}: LinkedRouteTarget) {
  validateComparisonStorageId(snapshotId)
  validateComparisonStorageId(routeKey)
  const original = allocation.path
  const subdirectory = relative(original, cwd)
  if (!allocation.linked || !isAbsolute(original) || resolve(original) !== original ||
      !isAbsolute(cwd) || resolve(cwd) !== cwd || isAbsolute(subdirectory) || subdirectory === '..' || subdirectory.startsWith('..' + sep)) {
    throw new Error('窗口工作目录与登记的工作树不一致。')
  }
  const parent = dirname(original)
  const recycle = join(parent, '.qask-recycle')
  const snapshot = join(recycle, snapshotId)
  const quarantine = join(snapshot, routeKey)
  return {original, parent, subdirectory, quarantine, directories: [recycle, snapshot, quarantine], repo: allocation.linked.repoRoot}
}

async function privateDirectory(path: string, device?: bigint) {
  const stat = await lstat(path, {bigint: true})
  if (!stat.isDirectory() || await realpath(path) !== path || (stat.mode & 0o022n) !== 0n ||
      (process.getuid && stat.uid !== BigInt(process.getuid())) || (device !== undefined && stat.dev !== device)) {
    throw new Error('工作树或回收区的目录、权限或文件系统已变化。')
  }
  return stat
}

async function inventory(worktree: string, device: bigint, protectInventory?: true) {
  if (process.platform === 'linux') {
    for (const line of (await readFile('/proc/self/mountinfo', 'utf8')).trimEnd().split('\n')) {
      const mount = line.split(' ')[4].replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)))
      if (mount === worktree || mount.startsWith(worktree + sep)) throw new Error('工作树内有其他文件系统挂载，无法回收。')
    }
  }
  const digest = createHash('sha256')
  let bytes = 0
  let files = 0
  let entries = 0
  async function visit(directory: string) {
    if (await realpath(directory) !== directory) throw new Error('工作树目录已变化，请重新预览。')
    const names = (await readdir(directory)).sort()
    if (protectInventory && (
      names.some(name => name.toLowerCase() === '.git' && (directory !== worktree || name !== '.git')) ||
      (directory !== worktree && names.includes('HEAD') && names.includes('objects') &&
        (names.includes('refs') || names.includes('reftable')))
    )) {
      throw new Error('工作树内包含另一个 Git 仓库。')
    }
    const candidates = directory === worktree ? names.filter(name => name !== '.git') : names
    for await (const {path, stat} of readCleanupEntries(directory, candidates)) {
      if (++entries > 200_000) throw new Error('工作树文件太多，暂无法确认回收范围。')
      if (stat.dev !== device) throw new Error('工作树内有其他文件系统挂载，无法回收。')
      if (protectInventory && !stat.isDirectory() && !stat.isSymbolicLink() && (!stat.isFile() || stat.nlink !== 1n)) {
        throw new Error('工作树内包含特殊文件或硬链接。')
      }
      digest.update(JSON.stringify([relative(worktree, path),
        ...[stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)]) + '\0')
      if (stat.isDirectory()) await visit(path)
      else { files++; bytes += Number(stat.size) }
    }
  }
  await visit(worktree)
  return {bytes, files, fingerprint: digest.digest('hex')}
}

async function worktreeMetadata(worktree: string) {
  const [directory, headLog] = await Promise.all([
    comparisonStorageGit(worktree, ['rev-parse', '--absolute-git-dir']),
    comparisonStorageGit(worktree, ['reflog', '--format=%H', 'HEAD']),
  ])
  const markers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge',
    'sequencer', 'BISECT_START', 'index.lock', 'locked', 'config.worktree', 'info']
  const commits = [...new Set(headLog.split('\n').filter(Boolean))]
  if (commits.some(commit => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))) throw new Error('无法核对工作树的 Git 历史。')
  const [index, activeOperation, unreferenced] = await Promise.all([
    readFile(join(directory, 'index')),
    Promise.all(markers.map(marker => exists(join(directory, marker)))).then(results => results.some(Boolean)),
    commits.length > 0 && comparisonStorageGit(worktree, ['rev-list', '--max-count=1', '--stdin'],
      {input: [...commits, '--not', '--branches', '--tags', '--remotes'].join('\n') + '\n'}),
  ])
  return {activeOperation, hasUnreferencedCommit: Boolean(unreferenced),
    fingerprint: createHash('sha256').update(index).update(headLog).digest('hex')}
}

async function inspectDiscardSafety(worktree: string) {
  const [ignored, staged] = await Promise.all([
    comparisonStorageGit(worktree, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      {includeUserConfig: true}),
    comparisonStorageGit(worktree, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--name-only', '-z', 'HEAD', '--']),
  ])
  return {ignored, staged}
}

export async function inspectLinkedRoute(target: LinkedRouteTarget): Promise<LinkedRoutePreview>
export async function inspectLinkedRoute(target: LinkedRouteTarget, quarantinePath: string): Promise<QuarantinedLinkedRoute>
export async function inspectLinkedRoute(target: LinkedRouteTarget, quarantinePath?: string): Promise<LinkedRoutePreview | QuarantinedLinkedRoute>
export async function inspectLinkedRoute(target: LinkedRouteTarget, quarantinePath?: string): Promise<LinkedRoutePreview | QuarantinedLinkedRoute> {
  const paths = pathsFor(target)
  if (quarantinePath !== undefined && quarantinePath !== paths.quarantine) throw new Error('回收区路径与登记记录不一致。')
  const parent = await privateDirectory(paths.parent)
  const worktreePath = quarantinePath ? join(quarantinePath, basename(paths.original)) : paths.original
  const wrapperPath = quarantinePath ?? worktreePath
  const cwd = join(worktreePath, paths.subdirectory)
  if (quarantinePath) {
    for (const directory of paths.directories) await privateDirectory(directory, parent.dev)
    const contents = await readdir(quarantinePath)
    if (contents.length !== 1 || contents[0] !== basename(worktreePath)) throw new Error('回收区内有其他文件，请先核对。')
  }
  const [canonicalCwd] = await Promise.all([
    realpath(cwd), privateDirectory(worktreePath, parent.dev),
    assertReservedNamedWorktree(target.allocation, worktreePath, target.protectSavedChanges),
  ])
  if (canonicalCwd !== cwd) throw new Error('窗口工作目录已变化。')
  const [source, contents, uniqueEntries, metadata, discardSafety] = await Promise.all([
    inspectSnapshotSource(cwd, {includeUntracked: 'all'}), inventory(worktreePath, parent.dev, target.discardSavedChanges || target.protectSavedChanges),
    // Without exclude rules this also lists ignored files. --directory includes empty directories.
    comparisonStorageGit(worktreePath, ['ls-files', '--others', '--directory', '-z']), worktreeMetadata(worktreePath),
    target.discardSavedChanges ? inspectDiscardSafety(worktreePath) : undefined,
  ])
  if (source.repoRoot !== worktreePath) throw new Error('窗口目录已切换到其他 Git 工作树。')
  const dirty = source.dirty || Boolean(uniqueEntries)
  const purgeBlockedReason = dirty && !target.discardSavedChanges ? '工作树含有未提交、未跟踪或忽略的文件，请恢复后处理。'
    : discardSafety?.ignored ? '工作树含有 Git 忽略的文件，已保留。'
    : discardSafety?.staged ? '工作树含有暂存的改动，已保留。'
    : metadata.activeOperation ? '工作树存在 Git 操作或本地配置，请恢复后处理。'
    : metadata.hasUnreferencedCommit ? '工作树历史里有分支或标签未保留的提交，请恢复后处理。' : undefined
  const fingerprint = createHash('sha256').update(JSON.stringify([target.snapshotId, target.routeKey, worktreePath,
    String(parent.dev), String(parent.ino), source.fingerprint, source.contentFingerprint, contents.fingerprint, uniqueEntries, metadata,
    ...(discardSafety ? [discardSafety] : [])])).digest('hex')
  const preview = {snapshotId: target.snapshotId, routeKey: target.routeKey, wrapperPath, worktreePath, cwd,
    bytes: contents.bytes, files: contents.files, dirty, fingerprint, purgeBlockedReason}
  return quarantinePath ? {...preview, quarantinePath} : preview
}

export async function findQuarantinedLinkedRoute(target: LinkedRouteTarget): Promise<QuarantinedLinkedRoute | undefined> {
  const paths = pathsFor(target)
  if (!await exists(paths.quarantine)) return undefined
  const parent = await privateDirectory(paths.parent)
  for (const directory of paths.directories) await privateDirectory(directory, parent.dev)
  if (!await exists(join(paths.quarantine, basename(paths.original)))) return undefined
  if (await exists(paths.original)) throw new Error('原工作树和回收区同时存在，请先核对目录。')
  return inspectLinkedRoute(target, paths.quarantine)
}

async function authorize(inspect: () => Promise<LinkedRoutePreview>, guard: WriteGuard): Promise<LinkedRoutePreview> {
  const preview = await inspect()
  if (preview.fingerprint !== guard.expectedFingerprint) throw new Error('工作树已变化，请重新预览。')
  await guard.beforeWrite(preview)
  await assertManagedRouteUnused(preview.wrapperPath)
  const confirmed = await inspect()
  if (confirmed.fingerprint !== guard.expectedFingerprint) throw new Error('工作树已变化，请重新预览。')
  return confirmed
}

export async function cleanupLinkedRoute(target: LinkedRouteTarget, guard: WriteGuard): Promise<QuarantinedLinkedRoute> {
  const paths = pathsFor(target)
  await authorize(() => inspectLinkedRoute(target), guard)
  const parent = await privateDirectory(paths.parent)
  for (const directory of paths.directories) {
    await mkdir(directory, {mode: 0o700}).catch(error => { if (error.code !== 'EEXIST') throw error })
    await privateDirectory(directory, parent.dev)
  }
  if ((await readdir(paths.quarantine)).length) throw new Error('回收区路径已存在内容，请先核对。')
  const destination = join(paths.quarantine, basename(paths.original))
  if (await exists(destination)) throw new Error('回收区工作树位置已被占用。')
  await assertReservedNamedWorktree(target.allocation, paths.original, target.protectSavedChanges)
  await comparisonStorageGit(paths.repo, ['worktree', 'move', '--', paths.original, destination])
  return inspectLinkedRoute(target, paths.quarantine)
}

export async function restoreLinkedRoute(target: LinkedRouteTarget, quarantinePath: string, guard: WriteGuard): Promise<LinkedRoutePreview> {
  const paths = pathsFor(target)
  const preview = await authorize(() => inspectLinkedRoute(target, quarantinePath), guard)
  if (await exists(paths.original)) throw new Error('原工作树位置已被占用，无法恢复。')
  await comparisonStorageGit(paths.repo, ['worktree', 'move', '--', preview.worktreePath, paths.parent])
  await rmdir(quarantinePath).catch(() => undefined)
  return inspectLinkedRoute(target)
}

async function removeWorktree(target: LinkedRouteTarget, guard: WriteGuard, quarantinePath?: string): Promise<LinkedRoutePreview> {
  const paths = pathsFor(target)
  const inspect = async () => {
    const preview = await inspectLinkedRoute(target, quarantinePath)
    if (preview.purgeBlockedReason) throw new Error(preview.purgeBlockedReason)
    return preview
  }
  const preview = await authorize(inspect, guard)
  // The caller rechecks the saved result through beforeWrite. A single force also leaves Git's worktree lock protection intact.
  const args = target.discardSavedChanges && preview.dirty ? ['--force'] : []
  await comparisonStorageGit(paths.repo, ['worktree', 'remove', ...args, '--', preview.worktreePath])
  const [registered, remaining] = await Promise.all([
    comparisonStorageGit(paths.repo, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true}),
    exists(preview.worktreePath),
  ])
  if (remaining || registered.split('\0').includes('worktree ' + preview.worktreePath)) {
    throw new Error('Git 未确认已移除工作树。')
  }
  return preview
}

/** Delete the live checkout after verifying its approved fingerprint and current owner. */
export async function removeLinkedRoute(target: LinkedRouteTarget, guard: WriteGuard): Promise<LinkedRoutePreview> {
  return removeWorktree(target, guard)
}

export async function purgeLinkedRoute(target: LinkedRouteTarget, quarantinePath: string, guard: WriteGuard): Promise<QuarantinedLinkedRoute> {
  const preview = await removeWorktree(target, guard, quarantinePath)
  await rmdir(quarantinePath).catch(() => undefined)
  return {...preview, quarantinePath}
}

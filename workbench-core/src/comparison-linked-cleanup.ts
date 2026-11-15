import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assertManagedRouteUnused, type ManagedRoutePreview, type QuarantinedRoute } from './comparison-cleanup.js'
import { comparisonStorageGit, inspectSnapshotSource, validateComparisonStorageId } from './comparison-snapshot.js'
import type { ComparisonRoute } from './comparison-types.js'
import { assertReservedNamedWorktree } from './worktree.js'

export interface LinkedRouteTarget {
  allocation: NonNullable<ComparisonRoute['allocatedWorktree']>
  snapshotId: string
  routeKey: string
  cwd: string
  discardSavedChanges?: true
}

interface WriteGuard {
  expectedFingerprint: string
  beforeWrite: (preview: ManagedRoutePreview) => Promise<void>
}

type LinkedRoutePreview = ManagedRoutePreview & { purgeBlockedReason?: string }
type QuarantinedLinkedRoute = QuarantinedRoute & { purgeBlockedReason?: string }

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

async function inventory(worktree: string, device: bigint, discardSavedChanges?: true) {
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
    if (discardSavedChanges && (
      names.some(name => name.toLowerCase() === '.git' && (directory !== worktree || name !== '.git')) ||
      (directory !== worktree && names.includes('HEAD') && names.includes('objects') &&
        (names.includes('refs') || names.includes('reftable')))
    )) {
      throw new Error('工作树内包含另一个 Git 仓库。')
    }
    for (const name of names) {
      if (directory === worktree && name === '.git') continue
      const path = join(directory, name)
      const stat = await lstat(path, {bigint: true})
      if (++entries > 200_000) throw new Error('工作树文件太多，暂无法确认回收范围。')
      if (stat.dev !== device) throw new Error('工作树内有其他文件系统挂载，无法回收。')
      if (discardSavedChanges && !stat.isDirectory() && !stat.isSymbolicLink() && (!stat.isFile() || stat.nlink !== 1n)) {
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
  const directory = await comparisonStorageGit(worktree, ['rev-parse', '--absolute-git-dir'])
  const markers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge',
    'sequencer', 'BISECT_START', 'index.lock', 'locked', 'config.worktree', 'info']
  const [index, headLog, activeOperation] = await Promise.all([
    readFile(join(directory, 'index')),
    comparisonStorageGit(worktree, ['reflog', '--format=%H', 'HEAD']),
    Promise.all(markers.map(marker => exists(join(directory, marker)))).then(results => results.some(Boolean)),
  ])
  const commits = [...new Set(headLog.split('\n').filter(Boolean))]
  if (commits.some(commit => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))) throw new Error('无法核对工作树的 Git 历史。')
  const hasUnreferencedCommit = commits.length > 0 && Boolean(await comparisonStorageGit(worktree,
    ['rev-list', '--max-count=1', '--stdin'], {input: [...commits, '--not', '--branches', '--tags', '--remotes'].join('\n') + '\n'}))
  return {activeOperation, hasUnreferencedCommit,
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
  await privateDirectory(worktreePath, parent.dev)
  await assertReservedNamedWorktree(target.allocation, worktreePath)
  if (await realpath(cwd) !== cwd) throw new Error('窗口工作目录已变化。')
  const [source, contents, uniqueEntries, metadata, discardSafety] = await Promise.all([
    inspectSnapshotSource(cwd, {includeUntracked: 'all'}), inventory(worktreePath, parent.dev, target.discardSavedChanges),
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
  await assertReservedNamedWorktree(target.allocation)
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
  const registered = await comparisonStorageGit(paths.repo, ['worktree', 'list', '--porcelain', '-z'], {includeUserConfig: true})
  if (await exists(preview.worktreePath) || registered.split('\0').includes('worktree ' + preview.worktreePath)) {
    throw new Error('Git 未确认已移除工作树。')
  }
  return preview
}

/** Delete the live checkout after explicit approval and a beforeWrite check against the saved result. */
export async function removeLinkedRoute(target: LinkedRouteTarget & {discardSavedChanges: true}, guard: WriteGuard): Promise<LinkedRoutePreview> {
  return removeWorktree(target, guard)
}

export async function purgeLinkedRoute(target: LinkedRouteTarget, quarantinePath: string, guard: WriteGuard): Promise<QuarantinedLinkedRoute> {
  const preview = await removeWorktree(target, guard, quarantinePath)
  await rmdir(quarantinePath).catch(() => undefined)
  return {...preview, quarantinePath}
}

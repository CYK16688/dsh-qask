import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import { runGit as safeRunGit } from './safe-git.js'
import { lfFromCrlf, liveCheckoutOptions, readCheckoutPolicy, withoutCheckoutFilters } from './git-checkout.js'
import { comparisonResultFiles, comparisonSnapshotLimits, compareSnapshots, readComparisonRepositoryIdentity, readComparisonSnapshotPatch,
  readStoredComparisonSnapshot, type ComparisonSnapshot, type SnapshotFile } from './comparison-snapshot.js'

export interface ComparisonApplicationPreview {
  fingerprint: string
  patch: string
  files: string[]
  truncated: boolean
  canApply: boolean
  reason?: string
}

export interface ComparisonApplicationResult extends ComparisonApplicationPreview {
  applied: boolean
}

interface FileChange {
  path: string
  before?: SnapshotFile
  after?: SnapshotFile
}

type ExpectedFiles = Map<string, SnapshotFile>
type ExpectedDirectories = Map<string, Set<string>>

interface TargetState {
  root: string
  fingerprint: string
  gitFingerprint: string
}

const targetLocks = new Map<string, Promise<unknown>>()
const readLimit = 32 * 1024 * 1024

function runGit(cwd: string, args: string[], input?: Buffer): Promise<Buffer> {
  return safeRunGit(cwd, args, { input, maxBytes: readLimit, timeout: 120_000 })
}

async function gitLine(cwd: string, args: string[]): Promise<string> {
  return (await runGit(cwd, args)).toString('utf8').replace(/\n$/, '')
}

async function targetRoot(cwd: string): Promise<string> {
  return realpath(await gitLine(cwd, ['rev-parse', '--show-toplevel']))
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function statIfPresent(path: string): Promise<Stats | undefined> {
  try { return await lstat(path) }
  catch (error) { if (!absent(error)) throw error }
}

function validatePath(path: string): void {
  if (!path || isAbsolute(path) || win32.parse(path).root || /[\\\0]/.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..' || /^\.git$/i.test(part))) {
    throw new Error('不支持的应用路径：' + path)
  }
}

function fileChanges(base: ComparisonSnapshot, result: ComparisonSnapshot): FileChange[] {
  const before = new Map(base.files.map((file) => [file.path, file]))
  const after = new Map(comparisonResultFiles(base, result).map((file) => [file.path, file]))
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((path) => {
    const old = before.get(path)
    const updated = after.get(path)
    if (old?.oid === updated?.oid && old?.mode === updated?.mode) return []
    validatePath(path)
    return [{ path, before: old, after: updated }]
  })
}

function statIdentity(stat: Stats): number[] {
  return [stat.dev, stat.ino, stat.size, stat.mode, stat.mtimeMs, stat.ctimeMs]
}

function sameFile(expected: Stats, actual: Stats): boolean {
  const actualFields = statIdentity(actual)
  return statIdentity(expected).every((field, i) => field === actualFields[i])
}

async function readStableFile(path: string, initial: Stats): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!sameFile(initial, await handle.stat())) throw new Error('读取期间目标文件发生变化：' + path)
    const data = Buffer.allocUnsafe(initial.size + 1)
    let count = 0
    while (count < data.length) {
      const { bytesRead } = await handle.read(data, count, data.length - count, count)
      if (!bytesRead) break
      count += bytesRead
    }
    if (count !== initial.size || !sameFile(initial, await handle.stat()) || !sameFile(initial, await lstat(path))) {
      throw new Error('读取期间目标文件发生变化：' + path)
    }
    return data.subarray(0, count)
  } finally {
    await handle.close()
  }
}

function expectedPaths(changes: FileChange[], side: 'before' | 'after') {
  const files: ExpectedFiles = new Map()
  const directories: ExpectedDirectories = new Map()
  for (const change of changes) {
    const file = change[side]
    if (!file) continue
    files.set(change.path, file)
    const parts = change.path.split('/')
    for (let count = 1; count < parts.length; count++) {
      const directory = parts.slice(0, count).join('/')
      const children = directories.get(directory) ?? new Set()
      children.add(parts[count])
      directories.set(directory, children)
    }
  }
  return { files, directories }
}

// When a patch replaces a directory with a file, every item it will remove
// must be in the approved snapshot. Git's patch check does not ensure this.
async function verifyReplacementDirectory(root: string, path: string, directories: ExpectedDirectories): Promise<unknown> {
  const target = join(root, path)
  const stat = await lstat(target)
  if (!stat.isDirectory() || await realpath(target) !== target) throw new Error('目标目录已变化：' + path)
  const names = (await readdir(target)).sort()
  const expected = directories.get(path)!
  if (names.length !== expected.size || names.some((name) => !expected.has(name))) {
    throw new Error('将替换的目标目录包含补丁之外的文件或目录：' + path)
  }
  const nested = []
  for (const name of names) {
    const child = path + '/' + name
    if (directories.has(child)) nested.push(await verifyReplacementDirectory(root, child, directories))
  }
  if (!sameFile(stat, await lstat(target))) throw new Error('读取期间目标目录发生变化：' + path)
  return [path, statIdentity(stat), nested]
}

async function verifyFile(root: string, path: string, files: ExpectedFiles, directories: ExpectedDirectories,
  format: ComparisonSnapshot['objectFormat'], normalizes: boolean): Promise<unknown> {
  const expected = files.get(path)
  const segments = path.split('/')
  const parentIdentity: number[][] = []
  let directory = root
  for (let index = 0; index < segments.length - 1; index++) {
    directory = join(directory, segments[index])
    const parent = await statIfPresent(directory)
    if (!parent) {
      if (expected) throw new Error('目标中缺少原文件：' + path)
      return [path, parentIdentity, null]
    }
    if (!parent.isDirectory()) {
      if (!expected && parent.isFile() && files.has(segments.slice(0, index + 1).join('/'))) {
        return [path, parentIdentity, statIdentity(parent)]
      }
      throw new Error('目标路径经过非目录或符号链接：' + path)
    }
    if (await statIfPresent(join(directory, '.git'))) throw new Error('目标路径属于嵌套 Git 工作区：' + path)
    parentIdentity.push([parent.dev, parent.ino])
  }

  const target = join(root, path)
  const state = await statIfPresent(target)
  if (!expected) {
    if (directories.has(path)) return [path, parentIdentity, await verifyReplacementDirectory(root, path, directories)]
    if (state) throw new Error('目标新增路径已存在：' + path)
    return [path, parentIdentity, null]
  }
  if (!state?.isFile() || state.size > comparisonSnapshotLimits.fileBytes ||
      (state.size !== expected.bytes && !normalizes) ||
      (state.mode & 0o100 ? '100755' : '100644') !== expected.mode) {
    throw new Error('目标文件内容、类型或模式与共同起点不同：' + path)
  }
  if (state.nlink !== 1) throw new Error('目标文件存在硬链接：' + path)
  const data = await readStableFile(target, state)
  const delta = relative(root, await realpath(target))
  if (delta === '..' || delta.startsWith('..' + sep) || isAbsolute(delta)) {
    throw new Error('读取期间目标文件发生变化：' + path)
  }
  const oid = createHash(format).update(`blob ${data.length}\0`).update(data).digest('hex')
  if (oid !== expected.oid) {
    const lf = normalizes ? lfFromCrlf(data) : undefined
    if (!lf || lf.length !== expected.bytes ||
        createHash(format).update(`blob ${lf.length}\0`).update(lf).digest('hex') !== expected.oid) {
      throw new Error('目标文件内容与共同起点不同：' + path)
    }
  }
  return [path, parentIdentity, statIdentity(state), oid]
}

async function indexFingerprint(path: string): Promise<string> {
  const initial = await statIfPresent(path)
  if (!initial) return 'missing'
  if (!initial.isFile() || initial.size > readLimit) throw new Error('目标 Git 暂存区无法安全验证')
  const data = await readStableFile(path, initial)
  return createHash('sha256').update(data).digest('hex')
}

async function targetState(base: ComparisonSnapshot, result: ComparisonSnapshot,
  targetCwd: string, changes: FileChange[], expectedSide: 'before' | 'after' = 'before'): Promise<TargetState> {
  const root = await targetRoot(targetCwd)
  const [head, branch, format, indexPath, indexEntries, repositoryIdentity, checkout] = await Promise.all([
    gitLine(root, ['rev-parse', '--verify', 'HEAD^{commit}']),
    gitLine(root, ['rev-parse', '--symbolic-full-name', 'HEAD']),
    gitLine(root, ['rev-parse', '--show-object-format']),
    gitLine(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index']),
    runGit(root, ['ls-files', '-v', '--stage', '-z']),
    readComparisonRepositoryIdentity(root),
    readCheckoutPolicy(root, changes.map(change => change.path)),
  ])
  const expectedRepository = base.repositoryIdentity ?? (root === base.repoRoot ? repositoryIdentity
    : await readComparisonRepositoryIdentity(base.repoRoot).catch(() => undefined))
  if (repositoryIdentity !== expectedRepository) throw new Error('应用目标与共同起点不属于同一 Git 仓库')
  if (head !== base.baseCommit || format !== base.objectFormat) throw new Error('目标工作区的 Git 起点已变化')
  const affected = new Set(changes.map((change) => change.path))
  for (const entry of indexEntries.toString('utf8').split('\0').filter(Boolean)) {
    const separator = entry.indexOf('\t')
    const [flag, , , stage] = entry.slice(0, separator).split(' ')
    if (stage !== '0') throw new Error('请先解决目标工作区中的 Git 冲突')
    if (flag.toUpperCase() === 'S' && affected.has(entry.slice(separator + 1))) {
      throw new Error('目标路径受稀疏检出限制：' + entry.slice(separator + 1))
    }
  }
  const index = await indexFingerprint(indexPath)
  const gitFingerprint = createHash('sha256').update(JSON.stringify([root, repositoryIdentity, head, branch, format, indexPath, index])).digest('hex')
  const expected = expectedPaths(changes, expectedSide)
  const files = []
  for (const change of changes) {
    files.push(await verifyFile(root, change.path, expected.files, expected.directories, format,
      (expectedSide === 'after' || base.commit === base.baseCommit) && checkout.normalizes(change.path)))
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([base.id, result.id, gitFingerprint, checkout.fingerprint, files])).digest('hex')
  return { root, fingerprint, gitFingerprint }
}

async function withTargetLock<T>(target: string, operation: () => Promise<T>): Promise<T> {
  const next = (targetLocks.get(target) ?? Promise.resolve()).catch(() => undefined).then(operation)
  targetLocks.set(target, next)
  try { return await next }
  finally { if (targetLocks.get(target) === next) targetLocks.delete(target) }
}

export function withTargetWorktreeLock<T>(cwd: string, operation: (root: string | undefined) => Promise<T>): Promise<T> {
  // Serialize callers using the same directory before asynchronous root lookup,
  // then share the actual worktree lock with callers in another subdirectory.
  return withTargetLock('cwd:' + cwd, async () => {
    const root = await targetRoot(cwd).catch(() => undefined)
    return root ? withTargetLock('root:' + root, () => operation(root)) : operation(undefined)
  })
}

interface PreparedApplication {
  preview: ComparisonApplicationPreview
  base: ComparisonSnapshot
  result: ComparisonSnapshot
  changes: FileChange[]
  patch?: Buffer
  state?: TargetState
}

const applyFlags = ['apply', '--no-index', '--binary', '--whitespace=nowarn']

async function runApply(root: string, patch: Buffer, check = false): Promise<void> {
  const guards = await withoutCheckoutFilters(root)
  await safeRunGit(root, [...guards, ...applyFlags, ...(check ? ['--check'] : []), '-'], {
    ...liveCheckoutOptions, input: patch, maxBytes: readLimit, timeout: 120_000,
  })
}

function blocked(preview: ComparisonApplicationPreview, reason: string): ComparisonApplicationPreview {
  return { ...preview, canApply: false, reason }
}

/** Name the files a partial or unverifiable apply may have touched, so a user knows exactly what to inspect. */
function fileList(files: readonly string[]): string {
  if (!files.length) return '（无文件）'
  const shown = files.slice(0, 10).join('、')
  return files.length > 10 ? shown + ` 等 ${files.length} 个文件` : shown
}

async function prepare(baseRequest: ComparisonSnapshot, resultRequest: ComparisonSnapshot,
  targetCwd: string): Promise<PreparedApplication> {
  const [base, result] = await Promise.all([readStoredComparisonSnapshot(baseRequest), readStoredComparisonSnapshot(resultRequest)])
  const diff = await compareSnapshots(base, result)
  const changes = fileChanges(base, result)
  const preview: ComparisonApplicationPreview = { fingerprint: '', patch: diff.patch,
    files: changes.map((change) => change.path), truncated: diff.truncated, canApply: false }
  const prepared: PreparedApplication = { preview, base, result, changes }
  if (!changes.length) {
    preview.reason = '所选路线相对共同起点没有代码改动'
    return prepared
  }
  try {
    const diffPaths = new Set(diff.files.flatMap(({ path, oldPath }) => oldPath ? [path, oldPath] : [path]))
    if (diffPaths.size !== changes.length || changes.some(({ path }) => !diffPaths.has(path))) {
      throw new Error('固定的文件清单与 Git 差异不一致')
    }
    if (changes.some(({ before, after }) => before?.mode === '120000' || after?.mode === '120000')) {
      throw new Error('暂不支持自动应用含有符号链接改动的结果')
    }
    for (const change of changes) {
      if ([change.before, change.after].some((file) => file && (
        !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > comparisonSnapshotLimits.fileBytes))) {
        throw new Error('快照文件大小无法安全验证：' + change.path)
      }
    }
    const patch = await readComparisonSnapshotPatch(base, result)
    if (!patch.length) throw new Error('未能生成用于应用的补丁')
    const state = await targetState(base, result, targetCwd, changes)
    await runApply(state.root, patch, true)
    const confirmed = await targetState(base, result, targetCwd, changes)
    if (confirmed.fingerprint !== state.fingerprint) throw new Error('预检期间目标工作区发生变化')
    return { ...prepared, preview: { ...preview, canApply: true, fingerprint: state.fingerprint }, state, patch }
  } catch (error) {
    return { ...prepared, preview: blocked(preview, text(error)) }
  }
}

export async function previewComparisonApplication(base: ComparisonSnapshot, result: ComparisonSnapshot,
  targetCwd: string): Promise<ComparisonApplicationPreview> {
  return (await prepare(base, result, targetCwd)).preview
}

export async function applyComparisonApplication(base: ComparisonSnapshot, result: ComparisonSnapshot,
  targetCwd: string, expectedFingerprint: string, beforeWrite?: (gitFingerprint: string) => Promise<void>,
  bindFingerprint?: (fingerprint: string) => string): Promise<ComparisonApplicationResult> {
  return withTargetWorktreeLock(targetCwd, async (root) => {
    const prepared = await prepare(base, result, targetCwd)
    const { state, patch, changes } = prepared
    const preview = bindFingerprint && prepared.preview.fingerprint
      ? {...prepared.preview, fingerprint: bindFingerprint(prepared.preview.fingerprint)} : prepared.preview
    const unchanged = (reason: string): ComparisonApplicationResult => ({ ...blocked(preview, reason), applied: false })
    if (!preview.canApply || !state || !patch) return { ...preview, applied: false }
    if (!expectedFingerprint || expectedFingerprint !== preview.fingerprint || state.root !== root) {
      return unchanged('目标工作区已变化，请重新预览')
    }

    // Recheck the native task tree after the expensive Git/file preflight, immediately before mutation.
    // This is not a transaction with DSH or a lock against external worktree writers.
    await beforeWrite?.(state.gitFingerprint)
    if (beforeWrite) {
      const confirmed = await targetState(prepared.base, prepared.result, targetCwd, changes).catch(() => undefined)
      if (confirmed?.fingerprint !== state.fingerprint) return unchanged('应用前目标工作区已变化，请重新预览')
    }
    // Git rechecks the entire patch before writing. This does not lock out external worktree writers.
    try {
      await runApply(state.root, patch)
    } catch (error) {
      try {
        const afterFailure = await targetState(prepared.base, prepared.result, targetCwd, changes)
        if (afterFailure.fingerprint === state.fingerprint) return unchanged('Git 未能应用补丁：' + text(error))
      } catch { /* The original preimage can no longer be verified. */ }
      return unchanged('应用失败，目标可能已部分写入，请核对文件：' + fileList(preview.files) + '（详情：' + text(error) + '）')
    }
    try {
      const after = await targetState(prepared.base, prepared.result, targetCwd, changes, 'after')
      if (after.gitFingerprint !== state.gitFingerprint) throw new Error('目标 Git 分支或暂存区在应用期间发生变化')
      return { ...preview, applied: true }
    } catch (error) {
      return unchanged('补丁已写入但结果核验失败，请检查文件：' + fileList(preview.files) + '（详情：' + text(error) + '）')
    }
  })
}

export async function checkComparisonApplication(baseRequest: ComparisonSnapshot, resultRequest: ComparisonSnapshot,
  targetCwd: string, gitFingerprint: string): Promise<'applied' | 'unchanged' | 'uncertain'> {
  if (!gitFingerprint) return 'uncertain'
  return withTargetWorktreeLock(targetCwd, async (root) => {
    if (!root) return 'uncertain'
    try {
      const [base, result] = await Promise.all([readStoredComparisonSnapshot(baseRequest), readStoredComparisonSnapshot(resultRequest)])
      const changes = fileChanges(base, result)
      if (!changes.length) return 'uncertain'
      const [after, before] = await Promise.allSettled([
        targetState(base, result, targetCwd, changes, 'after'), targetState(base, result, targetCwd, changes),
      ])
      const matches = (state: PromiseSettledResult<TargetState>) =>
        state.status === 'fulfilled' && state.value.root === root && state.value.gitFingerprint === gitFingerprint
      const afterMatches = matches(after)
      if (afterMatches === matches(before)) return 'uncertain'
      return afterMatches ? 'applied' : 'unchanged'
    } catch { return 'uncertain' }
  })
}

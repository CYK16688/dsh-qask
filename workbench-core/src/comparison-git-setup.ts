import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep, win32 } from 'node:path'
import { comparisonSnapshotLimits, comparisonStorageGit, readComparisonRepositoryIdentity } from './comparison-snapshot.js'
import { ComparisonError } from './comparison-helpers.js'

export interface WorkbenchGitState {
  status: 'ready' | 'missing' | 'unborn'
  cwd: string
  root: string
  branch?: string
  head?: string
  dirty?: boolean
}

export interface InitialGitPreview {
  status: 'missing' | 'unborn'
  cwd: string
  root: string
  requiredDirectory?: string
  files: Array<{path: string; selected: boolean; staged?: boolean}>
  fingerprint: string
}

type GitOptions = Parameters<typeof comparisonStorageGit>[2]
type Git = (args: string[], options?: GitOptions) => Promise<string>
type FileMode = '100644' | '100755'
type IndexEntry = {path: string; mode: FileMode; oid: string}
type InitialFile = {path: string; mode: FileMode; bytes: number; oid?: string; digest?: string}

const gitOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const scratchPrefix = '.qask-git-'
const excludedFolders = new Set([
  'node_modules', 'vendor', 'pods', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.cache', 'dist', 'build', 'coverage',
  'target', '.gradle', '.ssh', '.aws', '.gnupg', '.secrets', 'secrets', 'credentials',
])
const secretName = /^(?:\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.gitmodules|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|credentials(?:\..*)?|secrets?(?:\..*)?)$|\.(?:key|pem|p12|pfx|jks|keystore)$/i
const publicEnv = /^\.env\.(?:example|sample|template)$/i
const inProgress = new Set<string>()
const initialFileConcurrency = 8

function useGit(cwd: string, gitDirectory?: string, worktree?: string): Git {
  const context = gitDirectory && worktree ? ['--git-dir=' + gitDirectory, '--work-tree=' + worktree] : []
  return (args, options) => comparisonStorageGit(cwd, [...context, ...args], {includeUserConfig: true, ...options})
}

function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, error => {
    if (absent(error)) return false
    throw error
  })
}

function within(root: string, directory: string): boolean {
  const path = relative(root, directory)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

function records(value: string): string[] {
  if (!value) return []
  if (!value.endsWith('\0')) throw new Error('Git 文件清单不完整。')
  return value.slice(0, -1).split('\0')
}

function branchName(ref: string): string {
  if (!ref.startsWith('refs/heads/')) throw new Error('无法确认 Git 分支。')
  return ref.slice('refs/heads/'.length)
}

export async function inspectWorkbenchGit(directory: string, {includeDirty = true}: {includeDirty?: boolean} = {}): Promise<WorkbenchGitState> {
  const cwd = await realpath(directory)
  if (!(await lstat(cwd)).isDirectory()) throw new Error('请选择项目目录。')
  const root = await useGit(cwd)(['rev-parse', '--show-toplevel']).then(path => realpath(path), error => {
    if (error instanceof Error && /fatal: not a git repository/.test(error.message)) return undefined
    throw error
  })
  if (!root) {
    if (await exists(join(cwd, '.git'))) throw new Error('当前项目的 Git 信息无法读取，请先在 Git 中核对。')
    return {status: 'missing', cwd, root: cwd}
  }
  if (!within(root, cwd)) throw new Error('当前目录不在 Git 工作区内。')
  const git = useGit(root)
  const [ref, head] = await Promise.all([
    git(['symbolic-ref', '--quiet', 'HEAD']).catch(() => ''),
    git(['rev-parse', '--verify', 'HEAD^{commit}']).catch(() => ''),
  ])
  const branch = ref ? branchName(ref) : undefined
  if (gitOid.test(head)) {
    const dirty = includeDirty ? Boolean(await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal'])) : undefined
    return {status: 'ready', cwd, root, branch, head, dirty}
  }
  if (!branch || (await git(['for-each-ref', '--format=%(refname)', '--', ref])).split('\n').includes(ref)) {
    throw new Error('当前 Git 仓库的提交无法读取。')
  }
  return {status: 'unborn', cwd, root, branch}
}

function canInclude(path: string): boolean {
  if (!path || isAbsolute(path) || win32.isAbsolute(path) || /[\\\x00-\x1f\x7f]/.test(path)) return false
  const segments = path.split('/')
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.toLowerCase() === '.git' ||
      segment.startsWith(scratchPrefix))) return false
  if (segments.slice(0, -1).some(segment => excludedFolders.has(segment.toLowerCase()))) return false
  const name = basename(path)
  return name !== '.DS_Store' && (!secretName.test(name) || publicEnv.test(name))
}

function fileChanged(path: string): Error {
  return new Error(`文件已变化，请重新预览首个提交：${path}`)
}

function sameFile(first: BigIntStats, second: BigIntStats): boolean {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size &&
    first.mode === second.mode && first.mtimeNs === second.mtimeNs && first.ctimeNs === second.ctimeNs
}

async function readInitialFile(root: string, path: string, keepData = false): Promise<{
  file: InitialFile; data?: Buffer
} | undefined> {
  const target = join(root, path)
  const before = await lstat(target, {bigint: true}).catch(error => {
    if (absent(error)) return undefined
    throw error
  })
  if (!before?.isFile() || before.size > comparisonSnapshotLimits.fileBytes || await realpath(dirname(target)) !== dirname(target)) return
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!sameFile(before, await handle.stat({bigint: true}))) throw fileChanged(path)
    const size = Number(before.size)
    const buffer = Buffer.allocUnsafe(size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const {bytesRead} = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== size || !sameFile(before, await handle.stat({bigint: true})) ||
        !sameFile(before, await lstat(target, {bigint: true})) || await realpath(target) !== target) throw fileChanged(path)
    const data = buffer.subarray(0, size)
    const mode = before.mode & 0o100n ? '100755' : '100644'
    return {file: {path, mode, bytes: size, digest: createHash('sha256').update(data).digest('hex')}, ...(keepData ? {data} : {})}
  } finally {
    await handle.close()
  }
}

async function mapInitialFiles<T, R>(files: T[], read: (file: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let start = 0; start < files.length; start += initialFileConcurrency) {
    const batch = await Promise.allSettled(files.slice(start, start + initialFileConcurrency)
      .map((file, offset) => read(file, start + offset)))
    for (const result of batch) {
      if (result.status === 'rejected') throw result.reason
      results.push(result.value)
    }
  }
  return results
}

async function stagedFiles(git: Git, entries: IndexEntry[]): Promise<InitialFile[]> {
  if (!entries.length) return []
  const ids = [...new Set(entries.map(entry => entry.oid))]
  const sizes = new Map<string, number>()
  const blobs = await git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], {input: ids.join('\n') + '\n'})
  for (const line of blobs.split('\n')) {
    const [oid, type, size] = line.split(' ')
    if (type === 'blob' && Number(size) <= comparisonSnapshotLimits.fileBytes) sizes.set(oid, Number(size))
  }
  return entries.flatMap(entry => sizes.has(entry.oid) ? [{...entry, bytes: sizes.get(entry.oid)!}] : [])
}

async function inventory(state: WorkbenchGitState & {status: 'missing' | 'unborn'}, git: Git) {
  const {root} = state
  const [ref, staged, tracked, ignored, untracked, identity, directory] = await Promise.all([
    git(['symbolic-ref', 'HEAD']),
    git(['ls-files', '--stage', '--full-name', '-z']),
    git(['diff', '--cached', '--ita-invisible-in-index', '--no-ext-diff', '--name-only', '-z']),
    git(['ls-files', '--cached', '--ignored', '--exclude-standard', '--full-name', '-z']),
    git(['ls-files', '--others', '--exclude-standard', '--full-name', '-z']),
    state.status === 'unborn' ? readComparisonRepositoryIdentity(root) : undefined,
    lstat(root, {bigint: true}),
  ])
  if (!directory.isDirectory() || await realpath(root) !== root) throw new Error('项目目录已变化，请重新预览。')
  if (state.status === 'unborn' && branchName(ref) !== state.branch) throw new Error('Git 分支已变化，请重新预览。')
  const ignoredFiles = new Set(records(ignored))
  const stagedPaths = new Set(records(tracked))
  const entries = records(staged).flatMap(row => {
    const match = /^(100644|100755) ((?:[a-f0-9]{40}|[a-f0-9]{64})) 0\t([\s\S]+)$/.exec(row)
    if (!match || !canInclude(match[3]) || ignoredFiles.has(match[3]) || /^0+$/.test(match[2])) return []
    return [{mode: match[1] as FileMode, oid: match[2], path: match[3]}]
  })
  const intentPaths = entries.filter(entry => !stagedPaths.has(entry.path)).map(entry => entry.path)
  const candidates = [...new Set([...records(untracked), ...intentPaths])].filter(canInclude)
  const committedEntries = entries.filter(entry => stagedPaths.has(entry.path))
  if (committedEntries.length + candidates.length > comparisonSnapshotLimits.files) {
    throw new Error('项目文件太多，请先在 Git 中确认首个提交。')
  }
  const nestedRepositories = new Map<string, Promise<boolean>>()
  async function isNested(path: string): Promise<boolean> {
    const parent = dirname(path)
    if (parent === root) return false
    const known = nestedRepositories.get(parent)
    if (known !== undefined) return known
    const nested = exists(join(parent, '.git')).then(found => found || isNested(parent))
    nestedRepositories.set(parent, nested)
    return nested
  }
  const [files, attributes] = await Promise.all([
    mapInitialFiles(committedEntries, async entry => await isNested(join(root, entry.path)) ? undefined : entry)
      .then(eligible => stagedFiles(git, eligible.filter(entry => entry !== undefined))),
    candidates.length ? git(['check-attr', '-z', '--stdin', 'filter'], {
      input: candidates.join('\0') + '\0',
    }).then(records) : [],
  ])
  const filtered = new Set<string>()
  for (let index = 0; index < attributes.length; index += 3) {
    if (attributes[index + 2] !== 'unspecified' && attributes[index + 2] !== 'unset') filtered.add(attributes[index])
  }
  const extra = await mapInitialFiles(candidates.filter(path => !filtered.has(path)), async path =>
    await isNested(join(root, path)) ? undefined : (await readInitialFile(root, path))?.file)
  for (const file of extra) if (file) files.push(file)
  files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([state.status, state.cwd, root, String(directory.dev), String(directory.ino), identity, ref, staged, files]))
    .digest('hex')
  return {ref, files, fingerprint, identity, directory}
}

async function withInitialRepo<T>(state: WorkbenchGitState & {status: 'missing' | 'unborn'}, write: boolean,
  use: (git: Git, scratch: string) => Promise<T>): Promise<T> {
  const scratch = await mkdtemp(join(write && state.status === 'missing' ? state.root : tmpdir(), scratchPrefix))
  try {
    if (state.status === 'unborn') return await use(useGit(state.root), scratch)
    await useGit(scratch)(['init', '--quiet', '--template='])
    return await use(useGit(state.root, join(scratch, '.git'), state.root), scratch)
  } finally {
    await rm(scratch, {recursive: true, force: true})
  }
}

async function initialState(cwd: string): Promise<WorkbenchGitState & {status: 'missing' | 'unborn'}> {
  const state = await inspectWorkbenchGit(cwd, {includeDirty: false})
  if (state.status === 'ready') throw new Error('项目已有 Git 提交。请按当前提交打开工作台。')
  return {...state, status: state.status}
}

export async function previewInitialGitCommit(cwd: string): Promise<InitialGitPreview> {
  const state = await initialState(cwd)
  const {files, fingerprint} = await withInitialRepo(state, false, git => inventory(state, git))
  return {
    status: state.status, cwd: state.cwd, root: state.root, fingerprint,
    ...(state.cwd === state.root ? {} : {requiredDirectory: relative(state.root, state.cwd).split(sep).join('/')}),
    files: files.map(file => ({path: file.path, selected: true, ...(file.oid ? {staged: true} : {})})),
  }
}

async function stage(git: Git, index: string, entries: IndexEntry[]): Promise<void> {
  if (!entries.length) return
  await git(['update-index', '-z', '--index-info'], {
    index, input: entries.map(entry => `${entry.mode} ${entry.oid}\t${entry.path}\0`).join(''),
  })
}

async function prepareInitialEntries(root: string, git: Git, scratch: string, files: InitialFile[]) {
  const unstaged = files.filter(file => !file.oid)
  const newObjects = new Map<string, string>()
  if (unstaged.length) {
    const staging = join(scratch, 'blobs')
    await mkdir(staging, {mode: 0o700})
    try {
      // Hash only privately copied bytes that still match the user's preview.
      const paths = await mapInitialFiles(unstaged, async (file, index) => {
        const current = await readInitialFile(root, file.path, true)
        if (!current?.data || current.file.digest !== file.digest || current.file.mode !== file.mode) throw fileChanged(file.path)
        const path = join(staging, String(index))
        await writeFile(path, current.data, {flag: 'wx', mode: 0o600})
        return path
      })
      const input = paths.map(path => '"' + path.replace(/["\\\r\n]/g, char => JSON.stringify(char).slice(1, -1)) + '"').join('\n') + '\n'
      const ids = (await git(['hash-object', '-w', '--no-filters', '--stdin-paths'], {input})).split('\n')
      if (ids.length !== unstaged.length) throw new Error('无法确认待提交文件。')
      for (const [index, file] of unstaged.entries()) newObjects.set(file.path, ids[index])
    } finally {
      await rm(staging, {recursive: true, force: true})
    }
  }
  return files.map(file => {
    const oid = file.oid ?? newObjects.get(file.path)
    if (!oid || !gitOid.test(oid)) throw new Error('无法确认待提交文件。')
    return {path: file.path, mode: file.mode, oid, alreadyStaged: Boolean(file.oid)}
  })
}

async function publishUnborn(state: WorkbenchGitState & {status: 'unborn'}, git: Git, scratch: string,
  entries: Array<IndexEntry & {alreadyStaged?: boolean}>, ref: string, head: string, fingerprint: string): Promise<void> {
  const index = await git(['rev-parse', '--path-format=absolute', '--git-path', 'index'])
  const lockPath = index + '.lock'
  const locked = await open(lockPath, 'wx', 0o666).catch(error => {
    if (error.code === 'EEXIST') throw new Error('Git 暂存区正在使用，请稍后重新预览。')
    throw error
  })
  const lockStat = await locked.stat({bigint: true})
  let published = false
  let indexUpdated = false
  try {
    const verified = await inventory(state, git)
    if (verified.fingerprint !== fingerprint) throw new Error('项目文件或暂存区已变化，请重新预览。')
    const next = join(scratch, 'next-index')
    const previous = await readFile(index).catch(error => {
      if (absent(error)) return undefined
      throw error
    })
    const newlyStaged = entries.filter(entry => !entry.alreadyStaged)
    if (newlyStaged.length) {
      if (previous) await writeFile(next, previous)
      await stage(git, next, newlyStaged)
      await locked.writeFile(await readFile(next))
      await locked.sync()
      await locked.close()
    }
    const observedLock = await lstat(lockPath, {bigint: true})
    if (observedLock.dev !== lockStat.dev || observedLock.ino !== lockStat.ino) throw new Error('Git 暂存区锁已变化。')
    const latest = await initialState(state.cwd)
    if (latest.status !== 'unborn' || latest.root !== state.root || latest.branch !== state.branch ||
        await readComparisonRepositoryIdentity(state.root) !== verified.identity) {
      throw new Error('Git 分支或仓库已变化，请重新预览。')
    }
    await git(['update-ref', '--no-deref', ref, head, '0'.repeat(head.length)])
    published = true
    if (await git(['symbolic-ref', 'HEAD']) !== ref) throw new Error('Git 分支已变化，请重新预览。')
    if (newlyStaged.length) {
      await rename(lockPath, index)
      indexUpdated = true
    }
  } catch (error) {
    if (published && !indexUpdated) {
      await git(['update-ref', '--no-deref', '-d', ref, head]).catch(() => {
        throw new Error('首个提交已写入，但暂存区未更新。请在 Git 中核对后重新打开工作台。')
      })
    }
    throw error
  } finally {
    await locked.close().catch(() => undefined)
    if (!indexUpdated) {
      const currentLock = await lstat(lockPath, {bigint: true}).catch(() => undefined)
      if (currentLock?.dev === lockStat.dev && currentLock.ino === lockStat.ino) await unlink(lockPath)
    }
  }
}

export async function createInitialGitCommit(cwd: string, fingerprint: string, paths: string[]): Promise<{head: string; branch: string}> {
  if (!/^[a-f0-9]{64}$/.test(fingerprint) || !Array.isArray(paths) ||
      paths.length > comparisonSnapshotLimits.files || new Set(paths).size !== paths.length ||
      paths.some(path => typeof path !== 'string' || !canInclude(path))) throw new Error('请选择要纳入首个提交的文件。')
  const state = await initialState(cwd)
  if (state.cwd !== state.root) {
    const prefix = relative(state.root, state.cwd).split(sep).join('/') + '/'
    if (!paths.some(path => path.startsWith(prefix))) {
      throw new ComparisonError('workspace-subdirectory', '请至少选中一个当前工作目录中的文件，或从仓库根目录打开工作台。')
    }
  }
  if (inProgress.has(state.root)) throw new Error('正在创建首个提交，请稍候。')
  inProgress.add(state.root)
  try {
    return await withInitialRepo(state, true, async (git, scratch) => {
      const approved = await inventory(state, git)
      if (approved.fingerprint !== fingerprint) throw new Error('项目文件或暂存区已变化，请重新预览。')
      if (!paths.length && approved.files.length) throw new Error('请选择要纳入首个提交的文件。')
      const files = new Map(approved.files.map(file => [file.path, file]))
      const selected = paths.map(path => files.get(path))
      if (selected.some(file => !file)) throw new Error('请选择预览中可用的文件。')
      const included = selected as InitialFile[]
      if (included.reduce((total, file) => total + file.bytes, 0) > comparisonSnapshotLimits.totalBytes) {
        throw new Error('所选文件过大，请先在 Git 中确认首个提交。')
      }
      await Promise.all(['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map(variable => git(['var', variable]))).catch(() => {
        throw new Error('请先在 Git 中配置提交者姓名和邮箱，然后重试。')
      })
      const entries = await prepareInitialEntries(state.root, git, scratch, included)
      const index = join(scratch, 'commit-index')
      await stage(git, index, entries)
      const tree = await git(['write-tree'], {index})
      const head = await git(['commit-tree', tree, '-m', 'Initial commit'])
      if (!gitOid.test(head)) throw new Error('无法确认首个 Git 提交。')
      if (state.status === 'unborn') {
        await publishUnborn({...state, status: 'unborn'}, git, scratch, entries, approved.ref, head, fingerprint)
      } else {
        const metadata = join(scratch, '.git')
        const destination = join(state.root, '.git')
        const previewGit: Git = (args, options) => git(args, {...options, index: join(scratch, 'empty-index')})
        if ((await inventory(state, previewGit)).fingerprint !== fingerprint) throw new Error('项目文件已变化，请重新预览。')
        await stage(git, join(metadata, 'index'), entries)
        await git(['update-ref', '--no-deref', approved.ref, head, '0'.repeat(head.length)])
        // The private scratch directory stays inaccessible after moving its Git metadata.
        await chmod(metadata, 0o700)
        const latest = await initialState(cwd)
        const directory = await lstat(state.root, {bigint: true})
        if (latest.status !== 'missing' || latest.root !== state.root || directory.dev !== approved.directory.dev ||
            directory.ino !== approved.directory.ino || await exists(destination)) {
          throw new Error('项目的 Git 状态已变化，请重新预览。')
        }
        await rename(metadata, destination)
      }
      return {head, branch: branchName(approved.ref)}
    })
  } finally {
    inProgress.delete(state.root)
  }
}

import { workbenchDataHome } from './data-home.js'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  constants, linkSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync,
  type BigIntStats, type Stats,
} from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { devNull } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { TextDecoder } from 'node:util'
import type { ComparisonWorktreePreferences } from './comparison-types.js'

export const comparisonSnapshotLimits = {
  files: 30_000,
  fileBytes: 32 * 1024 * 1024,
  totalBytes: 256 * 1024 * 1024,
  patchBytes: 1024 * 1024,
} as const

type FileMode = '100644' | '100755' | '120000'
type ObjectFormat = 'sha1' | 'sha256'

export interface SnapshotFile {
  path: string
  mode: FileMode
  oid: string
  bytes: number
}

export interface ComparisonSnapshot {
  id: string
  repoRoot: string
  repositoryIdentity?: string
  projectRoot?: string
  cwdRelative: string
  baseCommit: string
  tree: string
  commit: string
  createdAt: string
  files: SnapshotFile[]
  includedUntracked: string[]
  fingerprint: string
  contentFingerprint: string
  objectFormat: ObjectFormat
}

export interface SnapshotSource {
  repoRoot: string
  cwdRelative: string
  head: string
  dirty: boolean
  changedPaths: string[]
  untracked: string[]
  fingerprint: string
  contentFingerprint: string
}

export interface ComparisonSnapshotOptions {
  id?: string
  includeUntracked?: readonly string[]
  expectedFingerprint?: string
}

export interface ComparisonWorktree {
  path: string
  cwd: string
  branch: string
  repoRoot: string
}

export interface ComparisonWorktreeOptions {
  preferences: ComparisonWorktreePreferences
  windowTitle: string
  createdAt?: string
  projectRoot?: string
}

export interface ComparisonDiffFile {
  status: string
  path: string
  oldPath?: string
}

export interface ComparisonDiff {
  patch: string
  truncated: boolean
  files: ComparisonDiffFile[]
}

const manifestLimit = 32 * 1024 * 1024
const gitTimeoutMs = 180_000
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function git(cwd: string, args: readonly string[], options: {
  input?: string | Buffer
  index?: string
  maxBytes?: number
  truncate?: boolean
  includeUserConfig?: boolean
} = {}): Promise<{ output: Buffer; truncated: boolean }> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' }
  for (const name of Object.keys(env)) {
    if (name.toUpperCase().startsWith('GIT_')) delete env[name]
  }
  if (!options.includeUserConfig) {
    env.GIT_CONFIG_NOSYSTEM = '1'
    env.GIT_CONFIG_GLOBAL = devNull
  }
  env.GIT_NO_REPLACE_OBJECTS = '1'
  env.GIT_NO_LAZY_FETCH = '1'
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_OPTIONAL_LOCKS = '0'
  env.GIT_ALLOW_PROTOCOL = 'file'
  if (options.index !== undefined) env.GIT_INDEX_FILE = options.index
  return new Promise((resolve, reject) => {
    const child = execFile('git', [
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + devNull,
      '-c', 'core.protectHFS=true', '-c', 'core.protectNTFS=true', ...args,
    ], {
      cwd, env, encoding: 'buffer', maxBuffer: options.maxBytes ?? manifestLimit,
      timeout: gitTimeoutMs, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error === null) return resolve({ output: stdout, truncated: false })
      if (options.truncate && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return resolve({ output: stdout, truncated: true })
      }
      reject(new Error(`Git ${args[0]}: ${stderr.toString().trim() || error.message}`))
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.input)
  })
}

function decode(buffer: Buffer, label: string): string {
  try {
    return decoder.decode(buffer)
  } catch {
    throw new Error(`${label} contains unsupported non-UTF-8 names or data`)
  }
}

async function gitLine(cwd: string, args: readonly string[], options?: Parameters<typeof git>[2]): Promise<string> {
  return decode((await git(cwd, args, options)).output, 'Git output').replace(/\n$/, '')
}

function gitRecords(buffer: Buffer): string[] {
  if (buffer.length === 0) return []
  const records = decode(buffer, 'Git inventory').split('\0')
  if (records.pop() !== '') throw new Error('Git inventory is incomplete')
  return records
}

function contains(root: string, path: string): boolean {
  const delta = relative(root, path)
  return delta !== '..' && !delta.startsWith('..' + sep) && !isAbsolute(delta)
}

function validatePath(path: string): void {
  if (!path || isAbsolute(path) || win32.isAbsolute(path) || /[\\\0]/.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..' || /^\.git$/i.test(part))) {
    throw new Error('Unsupported snapshot path: ' + JSON.stringify(path))
  }
}

function validateId(id: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw new Error('Invalid comparison snapshot or route ID')
}

function fileMode(mode: string, path: string): FileMode {
  if (mode === '160000') throw new Error('Submodule is unsupported in comparison snapshots: ' + path)
  if (mode === '100644' || mode === '100755' || mode === '120000') return mode
  throw new Error('Unsupported Git file mode at ' + path)
}

function isAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function existingStat(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if (!isAbsent(error)) throw error
  }
}

async function prospectiveRealpath(path: string): Promise<string> {
  if (await existingStat(path)) return realpath(path)
  const parent = dirname(path)
  if (parent === path) throw new Error('Cannot resolve comparison storage: ' + path)
  return join(await prospectiveRealpath(parent), relative(parent, path))
}

function configuredStore(): string {
  return resolve(workbenchDataHome(), 'plugin-data', 'dsh-multipane', 'comparison')
}

async function privateStore(sourceRoot: string): Promise<string> {
  const location = await prospectiveRealpath(configuredStore())
  if (contains(sourceRoot, location)) throw new Error('Comparison storage overlaps the source worktree')
  await mkdir(location, { recursive: true, mode: 0o700 })
  if (await realpath(configuredStore()) !== location) throw new Error('Comparison storage moved during preparation')
  return location
}

async function privateDirectory(path: string): Promise<void> {
  if (await prospectiveRealpath(path) !== path) throw new Error('Comparison directory has an unexpected path')
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (await realpath(path) !== path) throw new Error('Comparison directory moved during preparation')
}

interface SourceInventory {
  repoRoot: string
  repositoryIdentity: string
  cwdRelative: string
  head: string
  branch: string
  format: ObjectFormat
  index: Buffer
  tracked: string[]
  base: Map<string, { mode: FileMode; oid: string }>
  untracked: string[]
}

function treeEntries(data: Buffer): Map<string, { mode: FileMode; oid: string }> {
  const entries = new Map<string, { mode: FileMode; oid: string }>()
  for (const record of gitRecords(data)) {
    const match = /^(\d+) (?:blob|commit) ([a-f0-9]+)\t([\s\S]+)$/.exec(record)
    if (!match) throw new Error('Unsupported Git tree entry')
    const [, mode, oid, path] = match
    validatePath(path)
    entries.set(path, { mode: fileMode(mode, path), oid })
  }
  return entries
}

export async function readComparisonRepositoryIdentity(cwd: string): Promise<string> {
  const directory = await realpath(await gitLine(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  const info = await lstat(directory, { bigint: true })
  if (!info.isDirectory()) throw new Error('无法确认 Git 公共目录')
  return createHash('sha256').update(JSON.stringify([directory, String(info.dev), String(info.ino)])).digest('hex')
}

async function sourceDirectory(cwd: string): Promise<{ repoRoot: string; cwdRelative: string }> {
  const source = await realpath(cwd)
  const repoRoot = await realpath(await gitLine(source, ['rev-parse', '--show-toplevel']))
  if (!contains(repoRoot, source)) throw new Error('Source directory is outside its Git worktree')
  const cwdRelative = relative(repoRoot, source).split(sep).join('/') || '.'
  if (cwdRelative !== '.') validatePath(cwdRelative)
  return { repoRoot, cwdRelative }
}

async function sourceInventory(cwd: string): Promise<SourceInventory> {
  const { repoRoot, cwdRelative } = await sourceDirectory(cwd)
  const [head, branch, format, shallow, index, others, repositoryIdentity] = await Promise.all([
    gitLine(repoRoot, ['rev-parse', '--verify', 'HEAD^{commit}']),
    gitLine(repoRoot, ['rev-parse', '--symbolic-full-name', 'HEAD']),
    gitLine(repoRoot, ['rev-parse', '--show-object-format']),
    gitLine(repoRoot, ['rev-parse', '--is-shallow-repository']),
    git(repoRoot, ['ls-files', '-v', '--stage', '-z']),
    git(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'], { includeUserConfig: true }),
    readComparisonRepositoryIdentity(repoRoot),
  ])
  if (format !== 'sha1' && format !== 'sha256') throw new Error('Unsupported Git object format: ' + format)
  if (shallow === 'true') throw new Error('Shallow repositories are unsupported in comparison snapshots')
  const base = treeEntries((await git(repoRoot, ['ls-tree', '-r', '-z', head])).output)
  const tracked = gitRecords(index.output).map((record) => {
    const match = /^([A-Z]) (\d+) [a-f0-9]+ ([0-3])\t([\s\S]+)$/i.exec(record)
    if (!match) throw new Error('Unsupported Git index entry')
    const [, flag, mode, stage, path] = match
    validatePath(path)
    if (stage !== '0') throw new Error('Resolve the Git conflict before capturing: ' + path)
    if (flag.toUpperCase() === 'S') throw new Error('Sparse or skip-worktree index entry is unsupported: ' + path)
    fileMode(mode, path)
    return path
  })
  const untracked = gitRecords(others.output)
  if (tracked.length > comparisonSnapshotLimits.files || base.size > comparisonSnapshotLimits.files ||
      untracked.length > comparisonSnapshotLimits.files) {
    throw new Error(`Comparison snapshots support at most ${comparisonSnapshotLimits.files} paths per inventory`)
  }
  return { repoRoot, repositoryIdentity, cwdRelative, head, branch, format, index: index.output, tracked, base, untracked }
}

function sameStat(before: Stats, after: Stats): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.mode === after.mode &&
    before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs
}

function changedWhileReading(path: string): Error {
  return new Error('The source changed during snapshot capture: ' + path)
}

async function safeSymlink(root: string, file: string, data: Buffer): Promise<string> {
  const target = decode(data, 'Symlink target')
  const invalid = (value: string) => isAbsolute(value) || win32.parse(value).root !== '' || value.includes('\\')
  const external = () => new Error('Symlink leaves the comparison worktree: ' + relative(root, file))
  if (invalid(target)) throw external()
  let current = dirname(file)
  let components = target.split('/')
  let links = 0
  while (components.length > 0) {
    const component = components.shift()!
    if (component === '' || component === '.') continue
    const next = join(current, component)
    if (!contains(root, next)) throw external()
    if (component !== '..' && (await existingStat(next))?.isSymbolicLink()) {
      if (++links > 40) throw new Error('Symlink cycle in comparison snapshot: ' + relative(root, file))
      const nested = decode(await readlink(next, { encoding: 'buffer' }), 'Symlink target')
      if (invalid(nested)) throw external()
      components = [...nested.split('/'), ...components]
    } else {
      current = next
    }
  }
  return target
}

async function readSourceFile(root: string, path: string): Promise<{ mode: FileMode; data: Buffer } | undefined> {
  const components = path.split('/')
  const absolute = join(root, path)
  let directory = root
  for (const component of components.slice(0, -1)) {
    directory = join(directory, component)
    const parent = await existingStat(directory)
    if (parent?.isSymbolicLink()) throw new Error('Snapshot path traverses a symlink: ' + path)
    if (!parent?.isDirectory()) return undefined
  }

  const before = await existingStat(absolute)
  if (before === undefined || before.isDirectory()) return undefined
  if (before.size > comparisonSnapshotLimits.fileBytes) {
    throw new Error('File exceeds the comparison snapshot size limit: ' + path)
  }
  if (before.isSymbolicLink()) {
    const data = await readlink(absolute, { encoding: 'buffer' })
    await safeSymlink(root, absolute, data)
    if (!sameStat(before, await lstat(absolute))) throw changedWhileReading(path)
    return { mode: '120000', data }
  }
  if (!before.isFile()) throw new Error('Unsupported file type in comparison snapshot: ' + path)
  const file = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!sameStat(before, await file.stat())) throw changedWhileReading(path)
    const data = Buffer.allocUnsafe(before.size + 1)
    let count = 0
    while (count < data.length) {
      const { bytesRead } = await file.read(data, count, data.length - count, count)
      if (bytesRead === 0) break
      count += bytesRead
    }
    if (count !== before.size || !sameStat(before, await file.stat()) ||
        !sameStat(before, await lstat(absolute)) || !contains(root, await realpath(absolute))) {
      throw changedWhileReading(path)
    }
    return { mode: before.mode & 0o100 ? '100755' : '100644', data: data.subarray(0, count) }
  } finally {
    await file.close()
  }
}

interface ScannedSource extends SnapshotSource {
  format: ObjectFormat
  files: SnapshotFile[]
  includedUntracked: string[]
}

function hashInventory(files: readonly SnapshotFile[]): string {
  const hash = createHash('sha256')
  for (const file of files) hash.update(JSON.stringify(file) + '\0')
  return hash.digest('hex')
}

async function scanSource(source: SourceInventory, selection: readonly string[] | 'all',
  storeBlob?: (file: SnapshotFile, data: Buffer) => Promise<void>): Promise<ScannedSource> {
  const includedUntracked = [...new Set(selection === 'all' ? source.untracked : selection)].sort()
  const available = new Set(source.untracked)
  for (const path of includedUntracked) {
    validatePath(path)
    if (!available.has(path)) throw new Error('Selected path is not a non-ignored untracked file: ' + path)
  }
  const selected = new Set(includedUntracked)
  const paths = [...new Set([...source.tracked, ...selected])].sort()
  if (paths.length > comparisonSnapshotLimits.files) throw new Error('Too many files in comparison snapshot')
  const trackedFiles: SnapshotFile[] = []
  const files: SnapshotFile[] = []
  let total = 0
  for (const path of paths) {
    const contents = await readSourceFile(source.repoRoot, path)
    if (!contents) {
      if (selected.has(path)) throw new Error('Selected path is not a supported untracked file: ' + path)
      continue
    }
    total += contents.data.length
    if (total > comparisonSnapshotLimits.totalBytes) throw new Error('Comparison snapshot exceeds the total byte limit')
    const oid = createHash(source.format).update(`blob ${contents.data.length}\0`).update(contents.data).digest('hex')
    const file = { path, mode: contents.mode, oid, bytes: contents.data.length }
    files.push(file)
    if (!selected.has(path)) trackedFiles.push(file)
    if (storeBlob) await storeBlob(file, contents.data)
  }

  const trackedByPath = new Map(trackedFiles.map((file) => [file.path, file]))
  const indexed = new Set(source.tracked)
  const changedPaths = [...new Set([...source.base.keys(), ...source.tracked])].filter((path) => {
    const previous = source.base.get(path)
    const current = trackedByPath.get(path)
    return previous?.oid !== current?.oid || previous?.mode !== current?.mode
  }).sort()
  // A staged change can be counteracted in the worktree. The index still makes the source dirty.
  for (const record of gitRecords(source.index)) {
    const tab = record.indexOf('\t')
    const path = record.slice(tab + 1)
    const [, mode, oid] = record.slice(0, tab).split(' ')
    const previous = source.base.get(path)
    if (previous?.oid !== oid || previous.mode !== mode) changedPaths.push(path)
  }
  for (const path of source.base.keys()) {
    if (!indexed.has(path)) changedPaths.push(path)
  }

  const fingerprint = createHash('sha256')
    .update(JSON.stringify([source.repoRoot, source.cwdRelative, source.head, source.branch, source.untracked]))
    .update(source.index)
    .update(hashInventory(trackedFiles))
    .digest('hex')
  return {
    repoRoot: source.repoRoot, cwdRelative: source.cwdRelative, head: source.head,
    dirty: changedPaths.length > 0, changedPaths: [...new Set(changedPaths)].sort(),
    untracked: source.untracked, fingerprint, contentFingerprint: hashInventory(files),
    format: source.format, files, includedUntracked,
  }
}

export async function inspectSnapshotSource(cwd: string,
  options: { includeUntracked?: readonly string[] | 'all' } = {}): Promise<SnapshotSource> {
  const source = await scanSource(await sourceInventory(cwd), options.includeUntracked ?? [])
  const { repoRoot, cwdRelative, head, dirty, changedPaths, untracked, fingerprint, contentFingerprint } = source
  return { repoRoot, cwdRelative, head, dirty, changedPaths, untracked, fingerprint, contentFingerprint }
}

/** Reuse the same tracked and non-ignored inventory without storing a durable Git snapshot. */
export async function scanComparisonWorktree(cwd: string, visit: (file: SnapshotFile, content: Buffer) => void) {
  const source = await sourceInventory(cwd)
  const result = await scanSource(source, 'all', async (file, content) => { visit(file, content) })
  return { repoRoot: result.repoRoot, head: result.head }
}

async function vault(store: string, format: ObjectFormat): Promise<string> {
  const path = join(store, format + '.git')
  if (!await existingStat(path)) {
    const temporary = await mkdtemp(join(store, 'vault-'))
    try {
      await git(temporary, ['init', '--bare', '--template=', '--object-format=' + format])
      await rename(temporary, path).catch(async (error) => {
        if (!await existingStat(path)) throw error
      })
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
  if (await realpath(path) !== path) throw new Error('Comparison vault has an unexpected path')
  return path
}

async function fetchCommit(cwd: string, from: string, commit: string): Promise<void> {
  await git(cwd, ['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
    '--no-auto-gc', '--', from, commit])
}

async function storeSnapshot(store: string, snapshot: ComparisonSnapshot): Promise<ComparisonSnapshot> {
  const directory = join(store, 'snapshots')
  await privateDirectory(directory)
  const temporary = join(directory, '.snapshot-' + randomUUID())
  const destination = join(directory, snapshot.id + '.json')
  try {
    await writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' })
    await link(temporary, destination)
    return snapshot
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const existing = await readComparisonSnapshot(snapshot.id)
    if (!existing || existing.fingerprint !== snapshot.fingerprint ||
        existing.contentFingerprint !== snapshot.contentFingerprint ||
        (existing.repositoryIdentity !== undefined && existing.repositoryIdentity !== snapshot.repositoryIdentity) ||
        JSON.stringify(existing.includedUntracked) !== JSON.stringify(snapshot.includedUntracked)) {
      throw new Error('Snapshot ID already belongs to a different source capture')
    }
    return existing
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function readComparisonSnapshot(id: string): Promise<ComparisonSnapshot | undefined> {
  validateId(id)
  try {
    const raw = await readFile(join(configuredStore(), 'snapshots', id + '.json'), 'utf8')
    return parseComparisonSnapshot(id, raw)
  } catch (error) {
    if (!isAbsent(error)) throw error
  }
}

export function parseComparisonSnapshot(id: string, raw: string): ComparisonSnapshot {
  const snapshot = JSON.parse(raw) as ComparisonSnapshot
  if (snapshot.id !== id || (snapshot.objectFormat !== 'sha1' && snapshot.objectFormat !== 'sha256') ||
      ![snapshot.tree, snapshot.baseCommit, snapshot.commit].every((oid) => isOid(oid, snapshot.objectFormat)) ||
      typeof snapshot.repoRoot !== 'string' || typeof snapshot.cwdRelative !== 'string' ||
      (snapshot.repositoryIdentity !== undefined && !isOid(snapshot.repositoryIdentity, 'sha256')) ||
      (snapshot.projectRoot !== undefined && !canonicalPath(snapshot.projectRoot)) ||
      !Array.isArray(snapshot.files)) {
    throw new Error('Comparison snapshot manifest is invalid: ' + id)
  }
  return snapshot
}

function isOid(oid: string, format: ObjectFormat): boolean {
  return typeof oid === 'string' && oid.length === (format === 'sha1' ? 40 : 64) && /^[a-f0-9]+$/.test(oid)
}

async function capture(cwd: string, options: ComparisonSnapshotOptions,
  selected: readonly string[] | 'all'): Promise<ComparisonSnapshot> {
  const id = options.id ?? randomUUID()
  validateId(id)
  const inventory = await sourceInventory(cwd)
  const store = await privateStore(inventory.repoRoot)
  const projectRoot = await comparisonProjectForWrapper(store, dirname(inventory.repoRoot), inventory.repoRoot)
  const archive = await vault(store, inventory.format)
  const temporary = await mkdtemp(join(store, 'capture-'))
  const createdAt = new Date().toISOString()
  try {
    try {
      await git(archive, ['cat-file', '-e', inventory.head + '^{commit}'])
    } catch {
      await fetchCommit(archive, inventory.repoRoot, inventory.head)
    }
    const stored = new Set([...inventory.base.values()].map((file) => file.oid))
    const source = await scanSource(inventory, selected, async (file, data) => {
      if (stored.has(file.oid)) return
      const oid = await gitLine(archive, ['hash-object', '-w', '--stdin'], { input: data })
      if (oid !== file.oid) throw new Error('Snapshot blob hash mismatch at ' + file.path)
      stored.add(oid)
    })
    if (options.expectedFingerprint !== undefined && options.expectedFingerprint !== source.fingerprint) {
      throw new Error('The source changed since snapshot inspection')
    }

    const index = join(temporary, 'index')
    await git(archive, ['read-tree', '--empty'], { index })
    await git(archive, ['update-index', '-z', '--index-info'], {
      index, input: source.files.map((file) => `${file.mode} ${file.oid}\t${file.path}\0`).join(''),
    })
    const tree = await gitLine(archive, ['write-tree'], { index })
    const initialTree = await gitLine(archive, ['rev-parse', inventory.head + '^{tree}'])
    const commit = tree === initialTree ? inventory.head : await gitLine(archive, [
      '-c', 'user.name=DSH Comparison', '-c', 'user.email=comparison@localhost',
      '-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', inventory.head, '-m', 'DSH comparison snapshot',
    ])

    const confirmedInventory = await sourceInventory(cwd)
    const confirmed = await scanSource(confirmedInventory, selected)
    if (confirmedInventory.repositoryIdentity !== inventory.repositoryIdentity ||
        confirmed.fingerprint !== source.fingerprint || confirmed.contentFingerprint !== source.contentFingerprint) {
      throw new Error('The source changed during snapshot capture')
    }
    await git(archive, ['update-ref', 'refs/dsh-comparison/commits/' + commit, commit])
    return await storeSnapshot(store, {
      id, repoRoot: source.repoRoot, repositoryIdentity: inventory.repositoryIdentity,
      ...(projectRoot ? { projectRoot } : {}), cwdRelative: source.cwdRelative, baseCommit: inventory.head,
      tree, commit, createdAt, files: source.files, includedUntracked: source.includedUntracked,
      fingerprint: source.fingerprint, contentFingerprint: source.contentFingerprint, objectFormat: inventory.format,
    })
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

export function captureComparisonSnapshot(cwd: string, options: ComparisonSnapshotOptions = {}): Promise<ComparisonSnapshot> {
  return capture(cwd, options, options.includeUntracked ?? [])
}

/** Materialize native external windows from the source commit, independently of its index and working files. */
export async function captureCommittedComparisonSnapshot(cwd: string, { id = randomUUID() }: Pick<ComparisonSnapshotOptions, 'id'> = {}): Promise<ComparisonSnapshot> {
  validateId(id)
  const { repoRoot, cwdRelative } = await sourceDirectory(cwd)
  const [head, format, shallow, repositoryIdentity] = await Promise.all([
    gitLine(repoRoot, ['rev-parse', '--verify', 'HEAD^{commit}']),
    gitLine(repoRoot, ['rev-parse', '--show-object-format']),
    gitLine(repoRoot, ['rev-parse', '--is-shallow-repository']),
    readComparisonRepositoryIdentity(repoRoot),
  ])
  if (format !== 'sha1' && format !== 'sha256') throw new Error('Unsupported Git object format: ' + format)
  if (shallow === 'true') throw new Error('Shallow repositories are unsupported in comparison snapshots')
  const [tree, listing] = await Promise.all([
    gitLine(repoRoot, ['rev-parse', head + '^{tree}']),
    git(repoRoot, ['ls-tree', '-r', '-z', '-l', head]),
  ])
  const records = gitRecords(listing.output)
  if (records.length > comparisonSnapshotLimits.files) throw new Error('Too many files in comparison snapshot')
  let total = 0
  const files = records.map(record => {
    const match = /^(\d+) blob ([a-f0-9]+) +([0-9]+)\t([\s\S]+)$/.exec(record)
    if (!match) throw new Error('Unsupported Git tree entry in the source commit')
    const [, mode, oid, size, path] = match
    validatePath(path)
    const bytes = Number(size)
    if (!Number.isSafeInteger(bytes) || bytes > comparisonSnapshotLimits.fileBytes) {
      throw new Error('File exceeds the comparison snapshot size limit: ' + path)
    }
    total += bytes
    if (total > comparisonSnapshotLimits.totalBytes) throw new Error('Comparison snapshot exceeds the total byte limit')
    return { path, mode: fileMode(mode, path), oid, bytes }
  }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
  if (cwdRelative !== '.' && !files.some(file => file.path.startsWith(cwdRelative + '/'))) {
    throw new Error('当前工作子目录未包含在共同提交中。')
  }
  const store = await privateStore(repoRoot)
  const projectRoot = await comparisonProjectForWrapper(store, dirname(repoRoot), repoRoot)
  const archive = await vault(store, format)
  try { await git(archive, ['cat-file', '-e', head + '^{commit}']) }
  catch { await fetchCommit(archive, repoRoot, head) }
  if (await gitLine(repoRoot, ['rev-parse', '--verify', 'HEAD^{commit}']) !== head ||
      await readComparisonRepositoryIdentity(repoRoot) !== repositoryIdentity) {
    throw new Error('固定共同起点期间，主线提交或仓库发生变化。')
  }
  await git(archive, ['update-ref', 'refs/dsh-comparison/commits/' + head, head])
  const contentFingerprint = hashInventory(files)
  const fingerprint = createHash('sha256').update(JSON.stringify([repoRoot, repositoryIdentity, cwdRelative, head, contentFingerprint])).digest('hex')
  return storeSnapshot(store, {
    id, repoRoot, repositoryIdentity, ...(projectRoot ? { projectRoot } : {}), cwdRelative, baseCommit: head, tree, commit: head,
    createdAt: new Date().toISOString(), files, includedUntracked: [], fingerprint, contentFingerprint, objectFormat: format,
  })
}

export function captureResultSnapshot(cwd: string, options: ComparisonSnapshotOptions = {}): Promise<ComparisonSnapshot> {
  return capture(cwd, options, options.includeUntracked ?? 'all')
}

async function storedSnapshot(requested: ComparisonSnapshot): Promise<ComparisonSnapshot> {
  const snapshot = await readComparisonSnapshot(requested.id)
  if (!snapshot || snapshot.repoRoot !== requested.repoRoot || snapshot.commit !== requested.commit ||
      snapshot.tree !== requested.tree || snapshot.cwdRelative !== requested.cwdRelative) {
    throw new Error('Comparison snapshot does not match its stored manifest')
  }
  return snapshot
}

function worktreeDirectory(root: string, subdir: string): string {
  if (subdir === '.') return root
  validatePath(subdir)
  return join(root, subdir)
}

export { configuredStore as comparisonStorageRoot, gitLine as comparisonStorageGit, gitRecords as comparisonGitRecords,
  validateId as validateComparisonStorageId, worktreeDirectory as comparisonWorktreeDirectory }

async function hydrateFiles(path: string, snapshot: ComparisonSnapshot): Promise<void> {
  const tree = treeEntries((await git(path, ['ls-tree', '-r', '-z', snapshot.commit])).output)
  if (tree.size !== snapshot.files.length || snapshot.contentFingerprint !== hashInventory(snapshot.files)) {
    throw new Error('Comparison snapshot inventory does not match the stored tree')
  }
  let total = 0
  const batch: SnapshotFile[] = []
  let batchBytes = 0

  async function hydrateBatch(): Promise<void> {
    if (batch.length === 0) return
    const { output } = await git(path, ['cat-file', '--batch'], {
      input: batch.map((file) => file.oid + '\n').join(''),
      maxBytes: batchBytes + batch.length * 100,
    })
    let offset = 0
    for (const file of batch) {
      const newline = output.indexOf(10, offset)
      if (newline === -1 || output.toString('ascii', offset, newline) !== `${file.oid} blob ${file.bytes}`) {
        throw new Error('Invalid snapshot blob at ' + file.path)
      }
      offset = newline + 1
      const data = output.subarray(offset, offset + file.bytes)
      offset += file.bytes + 1
      if (data.length !== file.bytes || output[offset - 1] !== 10) throw new Error('Incomplete snapshot blob at ' + file.path)
      const oid = createHash(snapshot.objectFormat).update(`blob ${file.bytes}\0`).update(data).digest('hex')
      if (oid !== file.oid) throw new Error('Snapshot blob contents do not match at ' + file.path)
      const destination = join(path, file.path)
      await mkdir(dirname(destination), { recursive: true, mode: 0o755 })
      if (file.mode === '120000') {
        await symlink(await safeSymlink(path, destination, data), destination)
      } else {
        const mode = file.mode === '100755' ? 0o755 : 0o644
        await writeFile(destination, data, { mode, flag: 'wx' })
        await chmod(destination, mode)
      }
    }
    if (offset !== output.length) throw new Error('Comparison snapshot blob output is incomplete')
    batch.length = 0
    batchBytes = 0
  }

  for (const file of snapshot.files) {
    validatePath(file.path)
    const entry = tree.get(file.path)
    if (entry?.oid !== file.oid || entry.mode !== file.mode || !Number.isSafeInteger(file.bytes) ||
        file.bytes < 0 || file.bytes > comparisonSnapshotLimits.fileBytes) {
      throw new Error('Invalid comparison snapshot file: ' + file.path)
    }
    total += file.bytes
    if (total > comparisonSnapshotLimits.totalBytes) throw new Error('Comparison snapshot exceeds the total byte limit')
    if (batchBytes + file.bytes > 16 * 1024 * 1024 || batch.length >= 1000) await hydrateBatch()
    batch.push(file)
    batchBytes += file.bytes
  }
  await hydrateBatch()
  // Check again after all links exist so link chains cannot leave the checkout.
  for (const file of snapshot.files) {
    if (file.mode !== '120000') continue
    const destination = join(path, file.path)
    await safeSymlink(path, destination, await readlink(destination, { encoding: 'buffer' }))
  }
}

export function comparisonRouteMarker(snapshot: ComparisonSnapshot, routeId: string): { branch: string; marker: string } {
  const branch = 'codex/comparison-' + createHash('sha256').update(snapshot.id + '\0' + routeId).digest('hex').slice(0, 20)
  return { branch, marker: JSON.stringify({ snapshotId: snapshot.id, commit: snapshot.commit, routeId, branch }) }
}

interface ComparisonRouteLayout {
  version: 1
  snapshotId: string
  routeId: string
  commit: string
  location: ComparisonWorktreePreferences['location']
  projectRoot: string
  wrapperPath: string
  worktreeName: string
  branch: string
  parentIdentity: string
  wrapperIdentity: string
  stagingName: string
}

const layoutLimit = 16 * 1024
const directoryIdentity = (stat: BigIntStats) => [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode].join(':')

function ownedDirectory(path: string, stat: BigIntStats, canonical: string, expected?: string): void {
  if (!stat.isDirectory() || canonical !== path || (stat.mode & 0o022n) !== 0n ||
      (process.getuid && stat.uid !== BigInt(process.getuid())) ||
      (expected !== undefined && directoryIdentity(stat) !== expected)) {
    throw new Error('Comparison directory has an unexpected path or ownership: ' + path)
  }
}

async function directoryStat(path: string, expected?: string): Promise<BigIntStats> {
  const stat = await lstat(path, { bigint: true })
  ownedDirectory(path, stat, stat.isDirectory() ? await realpath(path) : '', expected)
  return stat
}

function checkedDirectory(path: string, expected: string): void {
  const stat = lstatSync(path, { bigint: true })
  ownedDirectory(path, stat, stat.isDirectory() ? realpathSync(path) : '', expected)
}

function canonicalPath(path: string): boolean {
  return typeof path === 'string' && isAbsolute(path) && !/[\\\x00-\x1f\x7f]/.test(path) && resolve(path) === path
}

function routeSuffix(snapshot: ComparisonSnapshot, routeId: string): string {
  return createHash('sha256').update(snapshot.id + '\0' + routeId).digest('hex').slice(0, 20)
}

function safeDirectoryName(value: string): string {
  const slug = value.normalize('NFKC').replace(/[^\p{L}\p{N}\p{M}._-]+/gu, '-').replace(/^[._-]+|[._-]+$/g, '')
  let name = ''
  for (const character of slug) {
    if (Buffer.byteLength(name + character) > 120) break
    name += character
  }
  return name.replace(/[._-]+$/g, '')
}

function checkoutName(projectRoot: string): string {
  const name = safeDirectoryName(basename(projectRoot))
  return !name || name.toLowerCase() === 'route.json' ? 'project' : name
}

export function validComparisonWorktreeTemplate(template: string): boolean {
  if (typeof template !== 'string' || !template.trim() || template.length > 120) return false
  const normalized = template.normalize('NFKC')
  return !/[/\\\x00-\x1f\x7f]|\.\./.test(normalized) &&
    !/[{}]/.test(normalized.replace(/\{(?:project|window|date)\}/g, ''))
}

export function comparisonWorktreeName(template: string, project: string, windowTitle: string, createdAt: string): string {
  if (!validComparisonWorktreeTemplate(template)) throw new Error('Invalid comparison worktree name template')
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) throw new Error('Invalid comparison worktree date')
  const tokens: Record<string, string> = { project, window: windowTitle, date: date.toISOString().slice(0, 10) }
  const expanded = template.normalize('NFKC').replace(/\{(project|window|date)\}/g, (_, token: string) => tokens[token])
  return safeDirectoryName(expanded) || 'comparison'
}

export function validComparisonBranchPrefix(prefix: string): boolean {
  return typeof prefix === 'string' && Buffer.byteLength(prefix) <= 200 &&
    !/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(prefix) && !prefix.startsWith('-') && !/\.\.|@\{/.test(prefix) &&
    prefix.replace(/\/$/, '').split('/').every((part) => part && !part.startsWith('.') &&
      !part.endsWith('.') && !part.endsWith('.lock'))
}

function validateRoutePlacement(store: string, sourceRoots: string[], parent: string, wrapperPath: string,
  location: ComparisonWorktreePreferences['location']): void {
  const quarantineRoot = join(parent, '.dsh-quarantine')
  if (sourceRoots.some(root => contains(root, parent) || contains(wrapperPath, root)) ||
      (location !== 'managed' && (contains(store, parent) || contains(wrapperPath, store) ||
        contains(quarantineRoot, store) || sourceRoots.some(root => contains(quarantineRoot, root))))) {
    throw new Error('Comparison directory overlaps a source worktree or storage')
  }
}

export function comparisonRouteLayoutPath(store: string, snapshotId: string, routeId: string): string {
  return join(store, 'routes', snapshotId, routeId + '.json')
}

export function parseComparisonRouteLayout(store: string, snapshot: ComparisonSnapshot, routeId: string, raw: string): ComparisonRouteLayout {
  const layout = JSON.parse(raw) as ComparisonRouteLayout
  const suffix = routeSuffix(snapshot, routeId)
  const branchPrefix = typeof layout?.branch === 'string' ? layout.branch.slice(0, -suffix.length) : ''
  const name = typeof layout?.wrapperPath === 'string' ? basename(layout.wrapperPath) : ''
  if (!layout || layout.version !== 1 || layout.snapshotId !== snapshot.id || layout.routeId !== routeId ||
      layout.commit !== snapshot.commit || !canonicalPath(layout.projectRoot) || !canonicalPath(layout.wrapperPath) ||
      layout.worktreeName !== checkoutName(layout.projectRoot) || !/^[\p{L}\p{N}\p{M}._-]+$/u.test(name) ||
      !name.endsWith('-' + suffix) || Buffer.byteLength(name) > 141 ||
      typeof layout.branch !== 'string' || !layout.branch.endsWith(suffix) ||
      !/[/-]$/.test(branchPrefix) || !validComparisonBranchPrefix(branchPrefix.replace(/-$/, '')) ||
      !/^\.route-[a-zA-Z0-9]{6}$/.test(layout.stagingName) ||
      !/^\d+(?::\d+){4}$/.test(layout.parentIdentity) || !/^\d+(?::\d+){4}$/.test(layout.wrapperIdentity)) {
    throw new Error('Comparison route layout is invalid')
  }
  const parent = dirname(layout.wrapperPath)
  if ((layout.location === 'managed' && parent !== join(store, 'routes', snapshot.id)) ||
      (layout.location === 'adjacent' && parent !== join(dirname(layout.projectRoot), '.dsh-worktrees')) ||
      !['managed', 'adjacent', 'custom'].includes(layout.location)) {
    throw new Error('Comparison route layout location is invalid')
  }
  validateRoutePlacement(store, [snapshot.repoRoot, layout.projectRoot], parent, layout.wrapperPath, layout.location)
  return layout
}

export function comparisonRouteLocation(store: string, snapshot: ComparisonSnapshot, routeId: string, layout?: ComparisonRouteLayout) {
  const originalPath = layout?.wrapperPath ?? join(store, 'routes', snapshot.id, routeId)
  const worktreeName = layout?.worktreeName ?? 'worktree'
  const quarantineRoot = !layout || layout.location === 'managed'
    ? join(store, 'quarantine')
    : join(dirname(originalPath), '.dsh-quarantine')
  const { branch, marker } = layout ? {
    branch: layout.branch,
    marker: JSON.stringify({ snapshotId: snapshot.id, commit: snapshot.commit, routeId, branch: layout.branch,
      worktreeName, wrapperIdentity: layout.wrapperIdentity }),
  } : comparisonRouteMarker(snapshot, routeId)
  return { originalPath, worktreeName, quarantineRoot, branch, marker }
}

export function comparisonRouteOwnsDirectory(layout: ComparisonRouteLayout, stat: BigIntStats, parent = false): boolean {
  return directoryIdentity(stat) === (parent ? layout.parentIdentity : layout.wrapperIdentity)
}

async function readRouteMetadata(path: string): Promise<string | undefined> {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (isAbsent(error)) return undefined
    throw error
  }
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(layoutLimit) || (stat.mode & 0o077n) !== 0n ||
        (process.getuid && stat.uid !== BigInt(process.getuid()))) {
      throw new Error('Comparison route metadata has unexpected ownership: ' + path)
    }
    const bytes = Buffer.alloc(layoutLimit + 1)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    const after = await file.stat({ bigint: true })
    const current = await lstat(path, { bigint: true })
    if (BigInt(bytesRead) !== stat.size || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs ||
        after.ctimeNs !== stat.ctimeNs || directoryIdentity(current) !== directoryIdentity(stat) ||
        current.nlink !== stat.nlink || current.ctimeNs !== stat.ctimeNs || await realpath(path) !== path) {
      throw new Error('Comparison route metadata changed during preparation: ' + path)
    }
    return decoder.decode(bytes.subarray(0, bytesRead))
  } finally {
    await file.close()
  }
}

async function prepareCheckout(temporary: string, worktreeName: string, branch: string,
  marker: string, snapshot: ComparisonSnapshot, archive: string): Promise<void> {
  const checkout = join(temporary, worktreeName)
  await mkdir(checkout, { mode: 0o700 })
  await git(checkout, ['init', '--template=', '--object-format=' + snapshot.objectFormat])
  await fetchCommit(checkout, archive, snapshot.commit)
  await git(checkout, ['update-ref', 'refs/heads/' + branch, snapshot.commit])
  await git(checkout, ['symbolic-ref', 'HEAD', 'refs/heads/' + branch])
  await git(checkout, ['read-tree', snapshot.commit])
  // Git's normal checkout can transform bytes through .gitattributes.
  await hydrateFiles(checkout, snapshot)
  const cwd = worktreeDirectory(checkout, snapshot.cwdRelative)
  await mkdir(cwd, { recursive: true, mode: 0o755 })
  if (await realpath(cwd) !== cwd) throw new Error('Candidate working directory resolves outside its snapshot path')
  await writeFile(join(temporary, 'route.json'), marker, { mode: 0o600, flag: 'wx' })
}

function publishCheckout(temporary: string, destination: string, wrapperIdentity: string, parentIdentity: string): void {
  checkedDirectory(dirname(destination), parentIdentity)
  checkedDirectory(temporary, wrapperIdentity)
  mkdirSync(destination, { mode: 0o700 })
  const reserved = directoryIdentity(lstatSync(destination, { bigint: true }))
  try {
    checkedDirectory(destination, reserved)
    renameSync(temporary, destination)
  } catch (error) {
    try {
      checkedDirectory(destination, reserved)
      rmdirSync(destination)
    } catch { /* Another writer may have changed the reservation. */ }
    throw error
  }
}

function removeStaging(path: string, expected: string): void {
  if (!lstatSync(path, { throwIfNoEntry: false })) return
  checkedDirectory(path, expected)
  rmSync(path, { recursive: true })
}

async function plannedRoute(store: string, snapshot: ComparisonSnapshot, routeId: string, options: ComparisonWorktreeOptions) {
  const { location, directory, nameTemplate, branchPrefix } = options.preferences
  const projectRoot = snapshot.projectRoot ?? options.projectRoot ??
    await comparisonProjectForWrapper(store, dirname(snapshot.repoRoot), snapshot.repoRoot) ?? snapshot.repoRoot
  if (!canonicalPath(projectRoot) || !canonicalPath(snapshot.repoRoot) || typeof options.windowTitle !== 'string') {
    throw new Error('Invalid comparison project or window')
  }
  const suffix = routeSuffix(snapshot, routeId)
  const name = comparisonWorktreeName(nameTemplate, basename(projectRoot), options.windowTitle, options.createdAt ?? snapshot.createdAt) + '-' + suffix
  const worktreeName = checkoutName(projectRoot)
  if (!validComparisonBranchPrefix(branchPrefix)) throw new Error('Invalid comparison branch prefix')
  const branch = branchPrefix + (branchPrefix.endsWith('/') ? '' : '-') + suffix
  await git(store, ['check-ref-format', 'refs/heads/' + branch])
  let parent: string
  switch (location) {
    case 'managed': parent = join(store, 'routes', snapshot.id); break
    case 'adjacent': parent = join(dirname(projectRoot), '.dsh-worktrees'); break
    case 'custom': {
      if (typeof directory !== 'string' || !isAbsolute(directory) || /[\\\x00-\x1f\x7f]/.test(directory) ||
          directory.split(sep).some(part => part === '..' || part === '.')) {
        throw new Error('The custom comparison directory must be an absolute path without traversal')
      }
      parent = resolve(directory)
      break
    }
    default: throw new Error('Invalid comparison worktree location')
  }
  const wrapperPath = join(parent, name)
  validateRoutePlacement(store, [snapshot.repoRoot, projectRoot], parent, wrapperPath, location)
  if (await prospectiveRealpath(parent) !== parent) throw new Error('Comparison directory traverses a symbolic link')
  if (location !== 'managed') {
    for (let ancestor = parent; dirname(ancestor) !== ancestor; ancestor = dirname(ancestor)) {
      if (/^\.git$/i.test(basename(ancestor)) || await existingStat(join(ancestor, '.git'))) {
        throw new Error('Comparison directory is inside a Git worktree')
      }
      if (await comparisonProjectForWrapper(store, ancestor)) {
        throw new Error('Comparison directory is inside another comparison route')
      }
    }
  }
  return { location, projectRoot, parent, wrapperPath, worktreeName, branch }
}

async function comparisonProjectForWrapper(store: string, wrapper: string, checkout?: string): Promise<string | undefined> {
  try {
    const raw = await readRouteMetadata(join(wrapper, 'route.json'))
    if (!raw) return undefined
    const { snapshotId, routeId } = JSON.parse(raw)
    validateId(snapshotId)
    validateId(routeId)
    const snapshot = await readComparisonSnapshot(snapshotId)
    if (!snapshot) return undefined
    const layoutRaw = await readRouteMetadata(comparisonRouteLayoutPath(store, snapshotId, routeId))
    const layout = layoutRaw === undefined ? undefined : parseComparisonRouteLayout(store, snapshot, routeId, layoutRaw)
    const location = comparisonRouteLocation(store, snapshot, routeId, layout)
    if (location.originalPath !== wrapper || location.marker !== raw ||
        (checkout && join(wrapper, location.worktreeName) !== checkout)) return undefined
    await directoryStat(wrapper, layout?.wrapperIdentity)
    return layout?.projectRoot ?? snapshot.projectRoot ?? snapshot.repoRoot
  } catch {
    return undefined
  }
}

async function readRouteLayout(store: string, snapshot: ComparisonSnapshot, routeId: string) {
  const raw = await readRouteMetadata(comparisonRouteLayoutPath(store, snapshot.id, routeId))
  return raw === undefined ? undefined : parseComparisonRouteLayout(store, snapshot, routeId, raw)
}

async function makeNamedRoute(store: string, snapshot: ComparisonSnapshot, routeId: string,
  plan: Awaited<ReturnType<typeof plannedRoute>>, archive: string, storageParentIdentity: string): Promise<ComparisonRouteLayout> {
  await privateDirectory(plan.parent)
  const parentIdentity = directoryIdentity(await directoryStat(plan.parent))
  const concurrent = await readRouteLayout(store, snapshot, routeId)
  if (concurrent) return concurrent
  if (await existingStat(plan.wrapperPath)) {
    const layout = await readRouteLayout(store, snapshot, routeId)
    if (layout) return layout
    throw new Error('The comparison worktree path already exists: ' + plan.wrapperPath)
  }
  checkedDirectory(plan.parent, parentIdentity)
  const staging = mkdtempSync(join(plan.parent, '.route-'))
  const wrapperIdentity = directoryIdentity(lstatSync(staging, { bigint: true }))
  const layout: ComparisonRouteLayout = {
    version: 1, snapshotId: snapshot.id, routeId, commit: snapshot.commit,
    location: plan.location, projectRoot: plan.projectRoot, wrapperPath: plan.wrapperPath,
    worktreeName: plan.worktreeName, branch: plan.branch, parentIdentity, wrapperIdentity, stagingName: basename(staging),
  }
  const destination = comparisonRouteLayoutPath(store, snapshot.id, routeId)
  const storageParent = dirname(destination)
  const temporary = join(storageParent, '.layout-' + randomUUID())
  let recorded = false
  let temporaryCreated = false
  try {
    await prepareCheckout(staging, plan.worktreeName, plan.branch, comparisonRouteLocation(store, snapshot, routeId, layout).marker, snapshot, archive)
    if (await existingStat(plan.wrapperPath)) {
      const layout = await readRouteLayout(store, snapshot, routeId)
      if (layout) return layout
      throw new Error('The comparison worktree path already exists: ' + plan.wrapperPath)
    }
    checkedDirectory(plan.parent, parentIdentity)
    checkedDirectory(staging, wrapperIdentity)
    checkedDirectory(storageParent, storageParentIdentity)
    const file = await open(temporary, 'wx', 0o600)
    temporaryCreated = true
    try {
      await file.writeFile(JSON.stringify(layout))
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      checkedDirectory(storageParent, storageParentIdentity)
      linkSync(temporary, destination)
      recorded = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  } finally {
    if (temporaryCreated) {
      checkedDirectory(storageParent, storageParentIdentity)
      unlinkSync(temporary)
    }
    if (!recorded) removeStaging(staging, wrapperIdentity)
  }
  if (recorded) return layout
  const published = await readRouteLayout(store, snapshot, routeId)
  if (!published) throw new Error('Comparison route layout moved during preparation')
  return published
}

export async function materializeComparisonSnapshot(requested: ComparisonSnapshot, routeId: string,
  options?: ComparisonWorktreeOptions): Promise<ComparisonWorktree> {
  validateId(routeId)
  const snapshot = await storedSnapshot(requested)
  const store = await privateStore(snapshot.repoRoot)
  const archive = await vault(store, snapshot.objectFormat)
  const directory = join(store, 'routes', snapshot.id)
  await privateDirectory(directory)
  const parentIdentity = directoryIdentity(await directoryStat(directory))
  const legacy = join(directory, routeId)
  let layout = await readRouteLayout(store, snapshot, routeId)
  if (options && (layout || !await existingStat(legacy))) {
    const plan = await plannedRoute(store, snapshot, routeId, options)
    layout ??= await makeNamedRoute(store, snapshot, routeId, plan, archive, parentIdentity)
    if (layout.wrapperPath !== plan.wrapperPath || layout.branch !== plan.branch || layout.location !== plan.location ||
        layout.projectRoot !== plan.projectRoot) throw new Error('Comparison worktree preferences differ from the stored route')
  }
  const { originalPath: route, worktreeName, branch, marker } = comparisonRouteLocation(store, snapshot, routeId, layout)
  if (layout) {
    await directoryStat(dirname(route), layout.parentIdentity)
    if (!await existingStat(route)) {
      const staging = join(dirname(route), layout.stagingName)
      try {
        if (!await existingStat(staging)) throw new Error('Comparison worktree is missing or in quarantine: ' + route)
        await directoryStat(staging, layout.wrapperIdentity)
        if (await readRouteMetadata(join(staging, 'route.json')) !== marker) throw new Error('Comparison route ownership marker does not match')
        publishCheckout(staging, route, layout.wrapperIdentity, layout.parentIdentity)
      } catch (error) {
        if (!await existingStat(route)) throw error
      }
    }
    await directoryStat(route, layout.wrapperIdentity)
  } else if (!await existingStat(route)) {
    checkedDirectory(directory, parentIdentity)
    const temporary = mkdtempSync(join(directory, '.route-'))
    const wrapperIdentity = directoryIdentity(lstatSync(temporary, { bigint: true }))
    try {
      await prepareCheckout(temporary, worktreeName, branch, marker, snapshot, archive)
      try {
        publishCheckout(temporary, route, wrapperIdentity, parentIdentity)
      } catch (error) {
        if (!await existingStat(route)) throw error
      }
    } finally {
      removeStaging(temporary, wrapperIdentity)
    }
  }
  const path = join(route, worktreeName)
  const cwd = worktreeDirectory(path, snapshot.cwdRelative)
  await directoryStat(route, layout?.wrapperIdentity)
  await directoryStat(path)
  await directoryStat(join(path, '.git'))
  if (await realpath(cwd) !== cwd || await readRouteMetadata(join(route, 'route.json')) !== marker ||
      await gitLine(path, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--path-format=absolute', '--git-common-dir']) !==
        [path, join(path, '.git'), join(path, '.git')].join('\n')) {
    throw new Error('The existing comparison route does not match its stored worktree')
  }
  return { path, cwd, branch, repoRoot: path }
}

export async function compareSnapshots(baseRequest: ComparisonSnapshot, resultRequest: ComparisonSnapshot): Promise<ComparisonDiff> {
  const [base, result] = await Promise.all([storedSnapshot(baseRequest), storedSnapshot(resultRequest)])
  if (base.objectFormat !== result.objectFormat) throw new Error('Comparison snapshots use different Git object formats')
  const store = await realpath(configuredStore())
  const archive = await vault(store, base.objectFormat)
  const args = ['diff', '--no-ext-diff', '--no-textconv', '--find-renames']
  const [inventory, patch] = await Promise.all([
    git(archive, [...args, '--name-status', '-z', base.tree, result.tree, '--']),
    git(archive, [...args, '--binary', '--full-index', base.tree, result.tree, '--'], {
      maxBytes: comparisonSnapshotLimits.patchBytes, truncate: true,
    }),
  ])
  const fields = gitRecords(inventory.output)
  const files: ComparisonDiffFile[] = []
  for (let i = 0; i < fields.length;) {
    const status = fields[i++]
    const renamed = status[0] === 'R' || status[0] === 'C'
    const firstPath = fields[i++]
    const path = renamed ? fields[i++] : firstPath
    if (!path || !firstPath) throw new Error('Git diff inventory is incomplete')
    files.push(renamed ? { status, path, oldPath: firstPath } : { status, path })
  }
  return { files, patch: patch.output.toString('utf8'), truncated: patch.truncated }
}

/** A bounded, byte-exact application patch, independent of the display limit. */
export async function readComparisonSnapshotPatch(baseRequest: ComparisonSnapshot, resultRequest: ComparisonSnapshot): Promise<Buffer> {
  const [base, result] = await Promise.all([storedSnapshot(baseRequest), storedSnapshot(resultRequest)])
  if (base.objectFormat !== result.objectFormat) throw new Error('Comparison snapshots use different Git object formats')
  for (const snapshot of [base, result]) {
    if (hashInventory(snapshot.files) !== snapshot.contentFingerprint) {
      throw new Error('Comparison snapshot inventory is invalid: ' + snapshot.id)
    }
  }
  const archive = await vault(await realpath(configuredStore()), base.objectFormat)
  return (await git(archive, [
    'diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--src-prefix=a/', '--dst-prefix=b/', '--unified=' + comparisonSnapshotLimits.fileBytes,
    base.tree, result.tree, '--',
  ], { maxBytes: 32 * 1024 * 1024 })).output
}

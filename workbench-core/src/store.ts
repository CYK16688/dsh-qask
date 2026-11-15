import { workbenchDataHome } from './data-home.js'
/**
 * PanesStore：一个 hub 会话 ↔ 一组窗格 的持久化。
 *
 * 状态保存在 DSH 的本地数据目录，以工作区路径和 hub 会话隔离。
 * 为什么不用 localStorage / 内存：窗格要跨重启恢复（模型、worktree、布局），
 * 而且 host 半才是状态权威 —— client 只负责渲染。
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync, type Stats } from 'node:fs'
import { appendFile, link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { BroadcastBatch } from './broadcast-results.js'

export interface PaneModel {
  provider: string
  model: string
}

export interface PaneWorktree {
  path: string
  branch: string
  repoRoot: string
}

export interface PaneWeb {
  url: string
  partition: string
}

export interface PaneRecord {
  id: string
  kind?: 'session' | 'web'
  sessionId: string
  title: string
  model: PaneModel | null
  worktree: PaneWorktree | null
  web?: PaneWeb | null
  createdAt?: string
  lastTurnAt: string | null
}
/** 布局预设：沿用 Qask 的方案（single/dual/triple/quad），并新增 6 格 hexa。 */
export type LayoutPresetId = 'single' | 'dual' | 'triple' | 'quad' | 'hexa'
export interface PaneLayout { preset?: LayoutPresetId; columns?: number; paneCount?: number }

export interface PanesFile {
  version: 1
  hubSessionId: string
  panes: PaneRecord[]
  layout: PaneLayout
  modelSlots?: Array<PaneModel | null>
  broadcasts?: BroadcastBatch[]
}
export const DEFAULT_LAYOUT: PaneLayout = { preset: 'dual' }

export function storePath(workspace: string, hubSessionId: string): string {
  return privateStatePath(realpathSync.native(workspace), hubSessionId)
}

function privateStatePath(root: string, hubSessionId: string): string {
  const key = createHash('sha256').update(root).digest('hex')
  const dshHome = workbenchDataHome()
  return resolve(dshHome, 'plugin-data', 'dsh-multipane', key, `${hubSessionId}.json`)
}

export function emptyPanesFile(hubSessionId: string): PanesFile {
  return { version: 1, hubSessionId, panes: [], layout: { preset: 'dual' }, modelSlots: [] }
}

function unusedDefaultTitle(titles: ReadonlySet<string>, prefix: 'Pane' | 'Web', index: number): string {
  let title = `${prefix} ${index}`
  while (titles.has(title)) title = `${prefix} ${++index}`
  return title
}

export function nextPaneTitle(panes: readonly PaneRecord[], prefix: 'Pane' | 'Web'): string {
  return unusedDefaultTitle(new Set(panes.map((pane) => pane.title)), prefix, panes.length + 1)
}

/** Older versions could generate the same title after removing an earlier pane. */
function distinctDefaultTitles(panes: readonly PaneRecord[]): PaneRecord[] {
  const isDefault = (pane: PaneRecord) => (pane.kind === 'web' ? /^Web [1-9]\d*$/ : /^Pane [1-9]\d*$/).test(pane.title)
  const occupied = new Set(panes.map((pane) => pane.title))
  const claimed = new Set(panes.filter((pane) => !isDefault(pane)).map((pane) => pane.title))
  return panes.map((pane) => {
    if (!isDefault(pane)) return pane
    if (!claimed.has(pane.title)) {
      claimed.add(pane.title)
      return pane
    }
    const title = unusedDefaultTitle(occupied, pane.kind === 'web' ? 'Web' : 'Pane', panes.length + 1)
    occupied.add(title)
    return { ...pane, title }
  })
}

function parsePanes(raw: string, path: string, hubSessionId: string): PanesFile {
  let parsed: Partial<PanesFile> | null
  try {
    parsed = JSON.parse(raw) as Partial<PanesFile> | null
  } catch {
    throw new Error('Multipane state contains invalid JSON: ' + path)
  }
  if (parsed?.version !== 1 ||
      (parsed.hubSessionId !== undefined && parsed.hubSessionId !== hubSessionId) ||
      !Array.isArray(parsed.panes) ||
      !parsed.panes.every((pane) => pane !== null && typeof pane === 'object' &&
        typeof pane.id === 'string' && pane.id !== '' && typeof pane.title === 'string' &&
        typeof pane.sessionId === 'string' && (pane.sessionId !== '' || pane.kind === 'web'))) {
    throw new Error('Multipane state has an unsupported format: ' + path)
  }
  return { ...parsed, version: 1, hubSessionId, panes: distinctDefaultTitles(parsed.panes), layout: parsed.layout ?? { ...DEFAULT_LAYOUT } }
}

const exec = promisify(execFile)
const legacyExclusions = new Map<string, Promise<boolean>>()

function protectLegacyDirectory(workspace: string): Promise<boolean> {
  const existing = legacyExclusions.get(workspace)
  if (existing) return existing
  const protection = excludeLegacyDirectory(workspace).catch(() => false)
  legacyExclusions.set(workspace, protection)
  void protection.then((added) => {
    if (!added) legacyExclusions.delete(workspace)
  })
  return protection
}

async function excludeLegacyDirectory(workspace: string): Promise<boolean> {
  const directory = join(workspace, '.dsh', 'multipane')
  if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) return false
  const { stdout } = await exec('git', ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], {
    cwd: workspace, timeout: 3000,
  })
  const exclude = stdout.trimEnd()
  if (!exclude) return false
  let previous = ''
  try {
    if (!(await lstat(exclude)).isFile()) return false
    previous = await readFile(exclude, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const pattern = '**/.dsh/multipane/'
  if (!previous.split(/\r?\n/).includes(pattern)) {
    await mkdir(dirname(exclude), { recursive: true })
    await appendFile(exclude, `${previous && !previous.endsWith('\n') ? '\n' : ''}${pattern}\n`, { mode: 0o600 })
  }
  return true
}

async function readPrivateState(path: string, hubSessionId: string): Promise<PanesFile | undefined> {
  try {
    return parsePanes(await readFile(path, 'utf8'), path, hubSessionId)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function retireLegacyState(workspace: string, legacy: string, relative: string, original: Stats): Promise<void> {
  try {
    const { stdout } = await exec('git', ['--literal-pathspecs', 'ls-files', '-z', '--cached', '--', relative], {
      cwd: workspace, timeout: 3000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    })
    if (stdout.length !== 0) return
    const current = await lstat(legacy)
    if (current.dev === original.dev && current.ino === original.ino && current.size === original.size &&
        current.mtimeMs === original.mtimeMs && current.ctimeMs === original.ctimeMs) {
      await unlink(legacy)
    }
  } catch {
    // Preserve the legacy file when Git or the filesystem cannot confirm safe removal.
  }
}

/** Missing files start empty. Validate old state before importing it into the DSH data directory. */
export async function readPanes(workspace: string, hubSessionId: string): Promise<PanesFile> {
  const root = realpathSync.native(workspace)
  const path = privateStatePath(root, hubSessionId)
  const [current] = await Promise.all([readPrivateState(path, hubSessionId), protectLegacyDirectory(root)])
  if (current) return current

  const relative = `.dsh/multipane/${hubSessionId}.json`
  const legacy = join(root, relative)
  let original: Stats
  let raw: string
  try {
    original = await lstat(legacy)
    if (!original.isFile() || await realpath(legacy) !== legacy) throw new Error('Unsafe legacy state path: ' + legacy)
    raw = await readFile(legacy, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // A concurrent reader may have moved the legacy state since the first read.
      return await readPrivateState(path, hubSessionId) ?? emptyPanesFile(hubSessionId)
    }
    throw error
  }
  const file = parsePanes(raw, legacy, hubSessionId)

  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.migrate-${randomUUID()}`
  const staging = await open(tmp, 'wx', 0o600)
  try {
    await staging.writeFile(raw, 'utf8')
    await staging.sync()
    await staging.close()
    try {
      await link(tmp, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      return parsePanes(await readFile(path, 'utf8'), path, hubSessionId)
    }
    await retireLegacyState(root, legacy, relative, original)
    return file
  } finally {
    await staging.close().catch(() => undefined)
    await rm(tmp, { force: true }).catch(() => undefined)
  }
}

const writes = new Map<string, Promise<void>>()

/** Read old ordinary-workbench data from the same host-private storage as readPanes. */
async function ordinaryWorkbenchFiles(): Promise<string[]> {
  const root = join(workbenchDataHome(), 'plugin-data', 'dsh-multipane')
  const folders = await readdir(root, {withFileTypes: true}).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const result: string[] = []
  for (const folder of folders) {
    if (!folder.isDirectory() || !/^[a-f0-9]{64}$/.test(folder.name)) continue
    const path = join(root, folder.name)
    const files = await readdir(path, {withFileTypes: true})
    for (const file of files) if (file.isFile() && file.name.endsWith('.json')) result.push(join(path, file.name))
  }
  return result
}

function withoutSession(file: PanesFile, sessionId: string): boolean {
  if (file.hubSessionId === sessionId) return true
  const panes = file.panes.filter(pane => pane.sessionId !== sessionId)
  const hasTargets = file.broadcasts?.some(batch => batch.targets.some(target => target.sessionId === sessionId))
  if (panes.length === file.panes.length && !hasTargets) return false
  file.panes = panes
  if (file.layout.paneCount !== undefined) file.layout.paneCount = panes.length
  file.broadcasts = file.broadcasts?.flatMap(batch => {
    const targets = batch.targets.filter(target => target.sessionId !== sessionId)
    return targets.length ? [{...batch, targets}] : []
  })
  return true
}

export async function panesSessionRemovalImpact(sessionId: string): Promise<{directories: string[]; workbenchCount: number}> {
  const directories = new Set<string>()
  let workbenchCount = 0
  for (const path of await ordinaryWorkbenchFiles()) {
    await writes.get(path)
    const file = await readPrivateState(path, basename(path, '.json'))
    if (!file) continue
    const matching = file.panes.filter(pane => pane.sessionId === sessionId)
    const targets = file.broadcasts?.flatMap(batch => batch.targets.filter(target => target.sessionId === sessionId)) ?? []
    if (file.hubSessionId !== sessionId && !matching.length && !targets.length) continue
    workbenchCount++
    for (const pane of matching) if (pane.worktree?.path) directories.add(pane.worktree.path)
    for (const target of targets) if (target.baseline?.path) directories.add(target.baseline.path)
  }
  return {directories: [...directories], workbenchCount}
}

export async function forgetPanesSession(sessionId: string): Promise<void> {
  // Drain active writes so deletion also sees a new hub whose first save is in progress.
  await Promise.all(writes.values())
  for (const path of await ordinaryWorkbenchFiles()) {
    await serializePanesWrite(path, async () => {
      const file = await readPrivateState(path, basename(path, '.json'))
      if (!file || !withoutSession(file, sessionId)) return
      if (file.hubSessionId === sessionId) {
        await unlink(path)
      } else {
        await writePanesFile(path, async () => ({file, result: undefined}))
      }
    })
  }
}

/** Serialize read, change and replace for this hub within the host process. */
async function serializePanesWrite<T>(path: string, write: () => Promise<T>): Promise<T> {
  const update = (writes.get(path) ?? Promise.resolve()).then(write)
  const tail = update.then(() => undefined, () => undefined)
  writes.set(path, tail)
  try {
    return await update
  } finally {
    if (writes.get(path) === tail) writes.delete(path)
  }
}

async function writePanesFile<T>(path: string, change: () => Promise<{file: PanesFile; result: T}>,
  onWriteFailure?: (error: unknown) => Promise<void>): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp-${randomUUID()}`
  // Check that staging is writable before a mutation calls out to DSH or Git.
  const staging = await open(tmp, 'wx', 0o600)
  try {
    const {file, result} = await change()
    try {
      await staging.writeFile(`${JSON.stringify(file, null, 2)}\n`, 'utf8')
      await staging.close()
      await rename(tmp, path)
    } catch (error) {
      await onWriteFailure?.(error)
      throw error
    }
    return result
  } finally {
    await staging.close().catch(() => undefined)
    await rm(tmp, { force: true }).catch(() => undefined)
  }
}

export async function updatePanes<T>(
  workspace: string,
  hubSessionId: string,
  change: (file: PanesFile) => T | Promise<T>,
  onWriteFailure?: (error: unknown) => Promise<void>,
): Promise<T> {
  const path = storePath(workspace, hubSessionId)
  return serializePanesWrite(path, async () => {
    const file = await readPanes(workspace, hubSessionId)
    return writePanesFile(path, async () => ({file, result: await change(file)}), onWriteFailure)
  })
}

import { workbenchDataHome } from './data-home.js'
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { BroadcastBatch } from './broadcast-results.js'

/** 布局预设：沿用 Qask 的方案（single/dual/triple/quad），并新增 6 格 hexa。 */
export type LayoutPresetId = 'single' | 'dual' | 'triple' | 'quad' | 'hexa'
export interface PaneLayout { preset?: LayoutPresetId; columns?: number; paneCount?: number }

/** Private legacy records still participate in native session reference checks. */
interface PanesFile {
  version: 1
  hubSessionId: string
  panes: { id: string; sessionId: string; kind?: 'session' | 'web'; title: string; worktree?: { path: string } | null }[]
  layout?: PaneLayout
  broadcasts?: BroadcastBatch[]
}

export function storePath(workspace: string, hubSessionId: string): string {
  const key = createHash('sha256').update(realpathSync.native(workspace)).digest('hex')
  const dshHome = workbenchDataHome()
  return resolve(dshHome, 'plugin-data', 'dsh-multipane', key, `${hubSessionId}.json`)
}

function parsePanes(raw: string, hubSessionId: string): PanesFile | undefined {
  let parsed: Partial<PanesFile> | null
  try {
    parsed = JSON.parse(raw) as Partial<PanesFile> | null
  } catch {
    return
  }
  if (parsed?.version !== 1 ||
      (parsed.hubSessionId !== undefined && parsed.hubSessionId !== hubSessionId) ||
      !Array.isArray(parsed.panes) ||
      !parsed.panes.every((pane) => pane !== null && typeof pane === 'object' &&
        typeof pane.id === 'string' && pane.id !== '' && typeof pane.title === 'string' &&
        typeof pane.sessionId === 'string' && (pane.sessionId !== '' || pane.kind === 'web') &&
        (pane.worktree == null || typeof pane.worktree.path === 'string')) ||
      (parsed.layout != null && (typeof parsed.layout !== 'object' || Array.isArray(parsed.layout) ||
        (parsed.layout.paneCount !== undefined && typeof parsed.layout.paneCount !== 'number'))) ||
      (parsed.broadcasts != null && (!Array.isArray(parsed.broadcasts) || !parsed.broadcasts.every(batch =>
        Array.isArray(batch?.targets) && batch.targets.every(target => typeof target?.sessionId === 'string' &&
          (target.baseline == null || typeof target.baseline.path === 'string')))))) {
    return
  }
  return { ...parsed, version: 1, hubSessionId, panes: parsed.panes }
}

/** Keep malformed retired records as text, so callers can preserve identifiable links. */
async function readPrivateState(path: string, hubSessionId: string): Promise<PanesFile | string | undefined> {
  try {
    const raw = await readFile(path, 'utf8')
    return parsePanes(raw, hubSessionId) ?? raw
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

const writes = new Map<string, Promise<void>>()

/** Enumerate host-private records used by the reference checks. */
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
  if (file.layout?.paneCount !== undefined) file.layout.paneCount = panes.length
  file.broadcasts = file.broadcasts?.flatMap(batch => {
    const targets = batch.targets.filter(target => target.sessionId !== sessionId)
    return targets.length ? [{...batch, targets}] : []
  })
  return true
}

export async function panesSessionRemovalImpact(sessionId: string): Promise<{directories: string[]; workbenchCount: number}> {
  const directories = new Set<string>()
  const serializedSessionId = JSON.stringify(sessionId)
  let workbenchCount = 0
  for (const path of await ordinaryWorkbenchFiles()) {
    await writes.get(path)
    const hubSessionId = basename(path, '.json')
    const file = await readPrivateState(path, hubSessionId)
    if (file === undefined) continue
    if (typeof file === 'string') {
      // Protect a recognizable session link without deriving cleanup paths from malformed data.
      if (hubSessionId === sessionId || file.includes(serializedSessionId)) workbenchCount++
      continue
    }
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
  for (const path of await ordinaryWorkbenchFiles()) {
    await serializePanesWrite(path, async () => {
      const file = await readPrivateState(path, basename(path, '.json'))
      if (!file || typeof file === 'string' || !withoutSession(file, sessionId)) return
      if (file.hubSessionId === sessionId) {
        await unlink(path)
      } else {
        await writePanesFile(path, file)
      }
    })
  }
}

/** Serialize read, change and replace for this hub within the host process. */
async function serializePanesWrite(path: string, write: () => Promise<void>): Promise<void> {
  const update = (writes.get(path) ?? Promise.resolve()).then(write)
  const tail = update.then(() => undefined, () => undefined)
  writes.set(path, tail)
  try {
    await update
  } finally {
    if (writes.get(path) === tail) writes.delete(path)
  }
}

async function writePanesFile(path: string, file: PanesFile): Promise<void> {
  const tmp = `${path}.tmp-${randomUUID()}`
  try {
    await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, {flag: 'wx', mode: 0o600})
    await rename(tmp, path)
  } finally {
    await rm(tmp, {force: true}).catch(() => undefined)
  }
}

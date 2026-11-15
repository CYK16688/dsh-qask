import { workbenchDataHome } from './data-home.js'
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { ComparisonRun, ComparisonSettings } from './comparison-types.js'
import type { LayoutPresetId } from './layout.js'

export interface ComparisonLayoutModelRevision { time: number; sessionId?: string; seq?: number }

export interface ComparisonDatabase {
  version: 1
  settings: ComparisonSettings
  layoutModelRevisions?: Partial<Record<LayoutPresetId, Array<ComparisonLayoutModelRevision | null>>>
  runs: ComparisonRun[]
  continuations: Record<string, { sessionId: string; runId: string; routeId: string }>
}

export function comparisonDataRoot(): string {
  return join(workbenchDataHome(), 'plugin-data', 'dsh-multipane', 'comparisons')
}

export function emptyComparisons(): ComparisonDatabase {
  return { version: 1, settings: { automatic: 'explicit', defaultPresetId: '', presets: [], stopOthersOnSelect: false },
    runs: [], continuations: {} }
}

/** One private host-owned database. Session identity is independent of changing cwd. */
const writes = new Map<string, Promise<unknown>>()
export class ComparisonStore {
  readonly directory: string
  constructor(directory = comparisonDataRoot()) {
    try { this.directory = realpathSync.native(directory) } catch { this.directory = resolve(directory) }
  }

  async read(): Promise<ComparisonDatabase> {
    await writes.get(this.directory)?.catch(() => undefined)
    return this.readCurrent()
  }

  private async readCurrent(): Promise<ComparisonDatabase> {
    let raw: string
    try { raw = await readFile(join(this.directory, 'state.json'), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyComparisons(); throw error }
    const value = JSON.parse(raw) as ComparisonDatabase
    if (value.version !== 1 || !Array.isArray(value.runs) || !Array.isArray(value.settings?.presets) || !value.continuations) {
      throw new Error('方案对比记录格式无法读取，原文件已保留。')
    }
    return value
  }

  /** Housekeeping: drop stale temp files and cull old, finished, unreferenced runs so the
   * database does not grow without bound. Never touches active runs or continuation targets. */
  async maintenance(options: { keepRuns?: number; staleTempMs?: number } = {}): Promise<{ removedTemp: number; culledRuns: number }> {
    const keepRuns = options.keepRuns ?? 60
    const staleTempMs = options.staleTempMs ?? 10 * 60_000
    let removedTemp = 0
    try {
      const now = Date.now()
      for (const name of await readdir(this.directory)) {
        if (!/^\.state-.*\.tmp$/.test(name)) continue
        const path = join(this.directory, name)
        const info = await stat(path).catch(() => undefined)
        if (info && now - info.mtimeMs > staleTempMs) { await rm(path, { force: true }); removedTemp++ }
      }
    } catch { /* directory may not exist yet */ }
    let culledRuns = 0
    const db = await this.readCurrent().catch(() => undefined)
    if (db) {
      const protectedIds = new Set<string>(Object.values(db.continuations).map(entry => entry.runId))
      const inProgress = new Set(['preparing', 'waiting_source', 'running', 'needs_attention'])
      // Eligible = finished (not in progress), not a continuation target, not mid-application.
      const eligible = db.runs
        .map((run, index) => ({ run, index }))
        .filter(({ run }) => !inProgress.has(run.phase) && !protectedIds.has(run.id) && !run.applicationIntent)
        .sort((a, b) => (b.run.updatedAt ?? b.run.createdAt).localeCompare(a.run.updatedAt ?? a.run.createdAt))
      if (eligible.length > keepRuns) {
        const dropIds = new Set(eligible.slice(keepRuns).map(({ run }) => run.id))
        await this.update(state => {
          state.runs = state.runs.filter(run => !dropIds.has(run.id))
          for (const taskId of Object.keys(state.continuations)) {
            if (dropIds.has(state.continuations[taskId].runId)) delete state.continuations[taskId]
          }
        })
        culledRuns = dropIds.size
      }
    }
    return { removedTemp, culledRuns }
  }

  update<T>(change: (db: ComparisonDatabase) => T): Promise<T> {
    const operation = (writes.get(this.directory) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const db = await this.readCurrent()
      const result = change(db)
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const temporary = join(this.directory, `.state-${randomUUID()}.tmp`)
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify(db) + '\n')
        await file.sync()
        await file.close()
        await rename(temporary, join(this.directory, 'state.json'))
      } finally {
        await file.close().catch(() => undefined)
        await rm(temporary, { force: true })
      }
      return result
    })
    writes.set(this.directory, operation)
    void operation.finally(() => { if (writes.get(this.directory) === operation) writes.delete(this.directory) }).catch(() => undefined)
    return operation
  }
}

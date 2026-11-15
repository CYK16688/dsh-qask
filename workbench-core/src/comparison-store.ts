import { workbenchDataHome } from './data-home.js'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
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

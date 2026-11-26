import { workbenchDataHome } from './data-home.js'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { realpathSync, type BigIntStats } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { comparisonStorageRoot, isCommittedSnapshotId, readComparisonSnapshot } from './comparison-snapshot.js'
import { collectReleasedSnapshots, snapshotReferences } from './comparison-snapshot-cleanup.js'
import { normalizeStoredComparisonSettings } from './comparison-settings.js'
import type { ComparisonRoute, ComparisonRun, ComparisonSettings, ProjectComparisonWorktree } from './comparison-types.js'
import type { LayoutPresetId } from './layout.js'

export interface ComparisonLayoutModelRevision { time: number; sessionId?: string; seq?: number }

export interface ReleasedGitCheckout {
  repository: string
  path: string
  branch?: string
  commit: string
  repositoryIdentity: string
  durableRepositoryIdentity?: string
  directoryIdentity: string
  durableDirectoryIdentity?: string
  fingerprint: string
  pending?: true
  dismissal?: {runId: string; routeId: string}
  branchDeletion?: {fingerprint: string; status: 'pending' | 'deleted' | 'retained'}
}

type LegacyWorktreeRelease = NonNullable<ComparisonRoute['releasedWorktree']>
export type WorktreeRelease = {record: ReleasedGitCheckout} |
  {legacy: LegacyWorktreeRelease; runId: string; routeId: string; sourceCwd: string}

export interface ComparisonDatabase {
  version: 1
  settings: ComparisonSettings
  lastTaskWindowCount?: number
  layoutModelRevisions?: Partial<Record<LayoutPresetId, Array<ComparisonLayoutModelRevision | null>>>
  runs: ComparisonRun[]
  projectWorktrees?: ProjectComparisonWorktree[]
  releasedGitCheckouts?: Record<string, ReleasedGitCheckout>
  releasedSnapshots?: string[]
  continuations: Record<string, { sessionId: string; runId: string; routeId: string }>
}

interface ComparisonToolAccess {
  automatic: ComparisonSettings['automatic']
  restrictedSessions: ReadonlySet<string>
  resultSessions: ReadonlySet<string>
}

export function comparisonDataRoot(): string {
  return join(workbenchDataHome(), 'plugin-data', 'dsh-multipane', 'comparisons')
}

export function emptyComparisons(): ComparisonDatabase {
  return { version: 1, settings: { automatic: 'explicit', defaultPresetId: '', presets: [], stopOthersOnSelect: false },
    runs: [], continuations: {} }
}

function mergeTestTargets(db: ComparisonDatabase) {
  const targets = new Map<string, Set<string>>()
  for (const run of db.runs) {
    if (run.dismissedAt || run.phase === 'cancelled') continue
    for (const receipt of [...run.merges ?? [], ...run.integrations ?? []]) {
      const cwd = receipt.target?.cwd
      if (!cwd) continue
      const commands = targets.get(cwd) ?? new Set<string>()
      commands.add((receipt.verification?.command ?? run.testCommand ?? '').trim())
      targets.set(cwd, commands)
    }
  }
  return targets
}

function revisionOf(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':')
}

const snapshotFields = new Set(['snapshot', 'workspaceSnapshot', 'workspaceBaseline'])

function storeSnapshotReference(key: string, value: unknown): unknown {
  if (!snapshotFields.has(key) || !value || typeof value !== 'object' || !('id' in value) || !isCommittedSnapshotId(value.id) ||
      !('files' in value) || !Array.isArray(value.files)) return value
  return {committedSnapshotRef: value.id}
}

async function readComparisonState(raw: string): Promise<ComparisonDatabase> {
  const references = new Map<string, Array<{committedSnapshotRef?: string}>>()
  const db = JSON.parse(raw, (key, value) => {
    if (snapshotFields.has(key) && isCommittedSnapshotId(value?.committedSnapshotRef) && Object.keys(value).length === 1) {
      const id = value.committedSnapshotRef
      const matches = references.get(id) ?? []
      matches.push(value)
      references.set(id, matches)
    }
    return value
  }) as ComparisonDatabase
  if (!db || db.version !== 1 || !Array.isArray(db.runs) || !Array.isArray(db.settings?.presets) || !db.continuations) {
    throw new Error('方案对比记录格式无法读取，原文件已保留。')
  }
  db.settings = normalizeStoredComparisonSettings(db.settings)
  // Store the inventory once in its immutable manifest, regardless of how many windows refer to it.
  for (const [id, matches] of references) {
    const snapshot = await readComparisonSnapshot(id)
    if (!snapshot) throw new Error('工作台共同起点无法读取，原记录已保留。')
    for (const match of matches) {
      delete match.committedSnapshotRef
      Object.assign(match, snapshot)
    }
  }
  return db
}

function comparisonToolAccess(db: ComparisonDatabase): ComparisonToolAccess {
  const taskIds = new Set<string>()
  const resultSessions = new Set<string>()
  const restrictedSessions = new Set<string>()
  const sessionsToTasks = new Map<string, string>()
  for (const run of db.runs) {
    if (run.entry !== 'standalone') {
      taskIds.add(run.taskId)
      resultSessions.add(run.taskId)
      resultSessions.add(run.sourceSessionId)
    }
    for (const route of run.routes) {
      for (const attempt of [route, ...route.priorAttempts ?? []]) {
        if (!attempt.sessionId) continue
        if (!sessionsToTasks.has(attempt.sessionId)) sessionsToTasks.set(attempt.sessionId, run.taskId)
        if (run.entry !== 'standalone' && attempt.sessionId !== run.sourceSessionId) restrictedSessions.add(attempt.sessionId)
      }
    }
  }
  for (const [sessionId, taskId] of sessionsToTasks) {
    if (taskIds.has(taskId)) resultSessions.add(sessionId)
  }
  for (const { sessionId } of Object.values(db.continuations)) restrictedSessions.delete(sessionId)
  return {automatic: db.settings.automatic, restrictedSessions, resultSessions}
}

/** One private host-owned database. Session identity is independent of changing cwd. */
const writes = new Map<string, Promise<unknown>>()
const snapshotActivity = new Map<string, { active: number; maintenance?: Promise<void> }>()
export class ComparisonStore {
  private testTargets?: {revision: string; targets: ReturnType<typeof mergeTestTargets>}
  private toolAccess?: {revision: string; access: Promise<ComparisonToolAccess>}
  private worktreeReleases?: {revision: string; releases: ReadonlyMap<string, WorktreeRelease>}
  readonly directory: string
  constructor(directory = comparisonDataRoot()) {
    try { this.directory = realpathSync.native(directory) } catch { this.directory = resolve(directory) }
  }

  private snapshotActivity() {
    let activity = snapshotActivity.get(this.directory)
    if (!activity) snapshotActivity.set(this.directory, activity = {active: 0})
    return activity
  }

  /** A capture and the state edit that publishes its reference form one live operation. */
  async withSnapshotActivity<T>(operation: () => Promise<T>): Promise<T> {
    const activity = this.snapshotActivity()
    while (activity.maintenance) await activity.maintenance
    activity.active++
    try {
      return await operation()
    } finally {
      activity.active--
    }
  }

  maintainSnapshots(cleanTemp = false): Promise<void> {
    // Only use the vault that is paired with this host's primary state file.
    if (this.directory !== comparisonDataRoot()) return Promise.resolve()
    const activity = this.snapshotActivity()
    if (activity.maintenance) return activity.maintenance
    if (activity.active) return Promise.resolve()
    const operation = this.enqueue(async () => {
      const revision = await this.stateRevision()
      if (!cleanTemp && revision === this.maintenanceRevision) return
      if (cleanTemp) {
        await this.maintenance()
        await this.removeAbandonedCaptureDirectories()
      }
      const db = await this.readCurrent()
      if (!db.releasedSnapshots?.length) { this.maintenanceRevision = revision; return }
      const queue = [...new Set(db.releasedSnapshots)]
      const verify = async () => {
        if (await this.stateRevision() !== revision) throw new Error('Comparison state changed during snapshot maintenance')
      }
      const deleted = await collectReleasedSnapshots(queue, snapshotReferences(db), verify)
      if (!deleted.size) { this.maintenanceRevision = revision; return }
      await verify()
      const remaining = queue.filter(id => !deleted.has(id))
      if (remaining.length) db.releasedSnapshots = remaining
      else delete db.releasedSnapshots
      await this.writeCurrent(db)
    }).catch(() => undefined)
    activity.maintenance = operation
    void operation.then(() => { if (activity.maintenance === operation) delete activity.maintenance })
    return operation
  }

  private maintenanceRevision?: string

  async read(): Promise<ComparisonDatabase> {
    await writes.get(this.directory)?.catch(() => undefined)
    return this.readCurrent()
  }

  /** Only a small path/command index crosses into the host's frequent shell dispatches. */
  async readMergeTestTargets(): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    await writes.get(this.directory)?.catch(() => undefined)
    const revision = await this.stateRevision()
    if (this.testTargets?.revision === revision) return this.testTargets.targets
    const targets = mergeTestTargets(await this.readCurrent())
    this.testTargets = {revision, targets}
    return targets
  }

  async readToolAccess(): Promise<ComparisonToolAccess> {
    await writes.get(this.directory)?.catch(() => undefined)
    const revision = await this.stateRevision()
    if (this.toolAccess?.revision === revision) return this.toolAccess.access
    const access = this.readCurrent().then(comparisonToolAccess)
    this.toolAccess = {revision, access}
    try { return await access } catch (error) {
      if (this.toolAccess?.access === access) this.toolAccess = undefined
      throw error
    }
  }

  async readWorktreeReleases(): Promise<ReadonlyMap<string, WorktreeRelease>> {
    await writes.get(this.directory)?.catch(() => undefined)
    const revision = await this.stateRevision()
    if (this.worktreeReleases?.revision === revision) return this.worktreeReleases.releases
    const raw = await this.readStateText()
    const db = raw === undefined ? emptyComparisons() : JSON.parse(raw) as ComparisonDatabase
    const releases = new Map<string, WorktreeRelease>()
    for (const run of db.runs) {
      for (const route of run.routes) {
        if (route.releasedWorktree && !route.purgedAt) releases.set(route.releasedWorktree.path,
          {legacy: route.releasedWorktree, runId: run.id, routeId: route.id, sourceCwd: run.sourceCwd})
      }
    }
    for (const record of Object.values(db.releasedGitCheckouts ?? {})) {
      // An ended comparison keeps its chat history even when its branch is discarded.
      if (record.dismissal || record.branchDeletion?.status !== 'deleted') releases.set(record.path, {record})
    }
    this.worktreeReleases = {revision, releases}
    return releases
  }

  private async stateRevision(): Promise<string> {
    return stat(join(this.directory, 'state.json'), {bigint: true}).then(revisionOf, error => {
      if (error.code === 'ENOENT') return 'missing'
      throw error
    })
  }

  private async readStateText(): Promise<string | undefined> {
    try { return await readFile(join(this.directory, 'state.json'), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }

  private async readCurrent(): Promise<ComparisonDatabase> {
    const raw = await this.readStateText()
    if (raw === undefined) return emptyComparisons()
    const value = await readComparisonState(raw)
    // Old receipts inferred a target result from the checkout seen when the UI refreshed.
    for (const run of value.runs) {
      for (const record of [...run.merges ?? [], ...run.integrations ?? []]) {
        const verification = record.verification
        if (verification && verification.status !== 'pending' && !verification.evidence?.provenance?.checkout) {
          verification.note = verification.status === 'passed' ? '命令成功，目标版本待核验' : '命令失败，目标版本待核验'
          verification.status = 'pending'
          delete verification.verifiedAt
        }
      }
    }
    return value
  }

  /** Remove abandoned write files. Saved workbenches are user history. */
  async maintenance(options: { staleTempMs?: number } = {}): Promise<{ removedTemp: number }> {
    const staleTempMs = options.staleTempMs ?? 10 * 60_000
    let removedTemp = 0
    const now = Date.now()
    const locations = [{directory: this.directory, staging: /^\.state-.*\.tmp$/}]
    if (this.directory === comparisonDataRoot()) {
      locations.push({directory: join(comparisonStorageRoot(), 'snapshots'),
        staging: /^\.snapshot-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/})
    }
    for (const {directory, staging} of locations) {
      try {
        if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) continue
        for (const name of await readdir(directory)) {
          if (!staging.test(name)) continue
          const path = join(directory, name)
          const info = await lstat(path).catch(() => undefined)
          if (info?.isFile() && now - info.mtimeMs > staleTempMs) { await rm(path, { force: true }); removedTemp++ }
        }
      } catch { /* directory may not exist yet */ }
    }
    return { removedTemp }
  }

  /** Clean scratch directories left by a stopped snapshot process. Their names encode no user path. */
  private async removeAbandonedCaptureDirectories(): Promise<void> {
    const root = comparisonStorageRoot()
    try {
      if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) return
      const cutoff = Date.now() - 24 * 60 * 60_000
      for (const name of await readdir(root)) {
        if (!/^(?:capture|vault)-[a-zA-Z0-9]{6}$/.test(name)) continue
        const path = join(root, name)
        const info = await lstat(path)
        if (info.isDirectory() && info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true })
      }
    } catch { /* An absent or unavailable vault has no known scratch files to remove. */ }
  }

  update<T>(change: (db: ComparisonDatabase) => T, releaseSnapshots = false): Promise<T> {
    return this.enqueue(async () => {
      const db = await this.readCurrent()
      const before = releaseSnapshots ? snapshotReferences(db) : undefined
      const result = change(db)
      if (before?.size) {
        const after = snapshotReferences(db)
        const released = [...before].filter(id => !after.has(id))
        if (released.length) db.releasedSnapshots = [...new Set([...db.releasedSnapshots ?? [], ...released])]
      }
      await this.writeCurrent(db)
      return result
    })
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const operation = (writes.get(this.directory) ?? Promise.resolve()).catch(() => undefined).then(fn)
    writes.set(this.directory, operation)
    void operation.finally(() => { if (writes.get(this.directory) === operation) writes.delete(this.directory) }).catch(() => undefined)
    return operation
  }

  private async writeCurrent(db: ComparisonDatabase): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.directory, `.state-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(db, storeSnapshotReference) + '\n')
      await file.sync()
      const revision = this.testTargets && revisionOf(await file.stat({bigint: true}))
      await file.close()
      await rename(temporary, join(this.directory, 'state.json'))
      if (revision) this.testTargets = {revision, targets: mergeTestTargets(db)}
    } finally {
      await file.close().catch(() => undefined)
      await rm(temporary, { force: true })
    }
  }
}

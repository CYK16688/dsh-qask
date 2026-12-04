import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, realpath, rm, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { optionalDshService } from './optional-host-service.js'
import { activeDshWorkbenchData } from './workbench-data.js'

import {
  NativeSessionDeleteError,
  type NativeSessionDeletionOptions,
  type NativeSessionDeletionPort,
  type NativeSessionDeletionPreview,
} from '../../workbench-core/src/session-deletion-port.js'

export { NativeSessionDeleteError, type NativeSessionDeletionPreview } from '../../workbench-core/src/session-deletion-port.js'

const logFilename = /^session(?:\.v([1-9]\d*))?\.jsonl(?:\.zstd)?$/
const busyText = '此会话或其子任务仍在运行，或有待处理消息。请先结束再删除。'
const occupiedText = 'DSH 仍在使用此会话，请稍后重试。'
const storageText = '当前 DSH 无法安全确认此会话的记录位置。'
const projectionCacheText = '当前 DSH 无法安全清理会话投影缓存。'

function absolutePath(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value) && !value.includes('\0')
}

function validSessionId(id: string) {
  if (typeof id !== 'string' || !id || id.length > 512 || /[/\\\0]/.test(id) || id === '.' || id === '..') {
    throw new NativeSessionDeleteError('unsupported', '无法识别此 DSH 会话。')
  }
}

function expectRevision(revision: string, expected: string | undefined) {
  if (expected !== undefined && expected !== revision) {
    throw new NativeSessionDeleteError('stale', '会话记录或成果目录已经变化，请重新查看删除确认。')
  }
}

export interface NativeSessionDeletionLifecycle {
  canReleaseIdle?(sessionId: string): boolean
  releaseIdle?(sessionId: string): Promise<void>
  allowSubagent?(sessionId: string, parentSessionId: string | undefined): boolean
}

interface ProjectionCacheTable {
  get(sessionId: string): unknown
  delete(sessionId: string): Promise<boolean>
}

function defaultIndexCleanupDirectory(): string {
  const {legacyPanesDirectory, sessionDeletionDirectory} = activeDshWorkbenchData().paths
  return join(legacyPanesDirectory ?? dirname(sessionDeletionDirectory), 'session-deletion-indices')
}

export function createNativeSessionDeletion(ctx: any, lifecycle: NativeSessionDeletionLifecycle = {},
  indexCleanupDirectory = defaultIndexCleanupDirectory(),
): NativeSessionDeletionPort {
  const service = (key: string) => optionalDshService(ctx, key)
  const persistence = () => {
    const store = service('sessionPersistence')
    if (!absolutePath(store?.root) || typeof store.stat !== 'function' ||
      typeof store.locate !== 'function' || typeof store.acquireLease !== 'function' ||
      typeof store.readGenerationHeader !== 'function') {
      throw new NativeSessionDeleteError('unsupported', storageText)
    }
    return store
  }
  const workspace = () => {
    const registry = service('workspaceRegistry')
    if (typeof registry?.archiveSession !== 'function' || typeof registry?.unarchiveSession !== 'function' ||
      typeof registry?.unpinSession !== 'function' || typeof registry?.list !== 'function') {
      throw new NativeSessionDeleteError('unsupported', '当前 DSH 无法安全更新会话列表。')
    }
    return registry
  }
  const live = (id: string) => Boolean(service('sessions')?.get?.(id) || service('agents')?.get?.(id))
  const inflight = new Set<string>()

  function indexCleanupPath(id: string) {
    return join(indexCleanupDirectory, createHash('sha256').update(id).digest('hex'))
  }

  async function indexCleanupPending(path: string): Promise<boolean> {
    const entry = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (entry && !entry.isFile()) throw new Error(projectionCacheText)
    return entry !== undefined
  }

  async function markIndexCleanup(path: string) {
    await mkdir(indexCleanupDirectory, { recursive: true, mode: 0o700 })
    try {
      const marker = await open(path, 'wx', 0o600)
      try { await marker.sync() } finally { await marker.close() }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !await indexCleanupPending(path)) throw error
    }
  }

  function projectionCacheTable(required = false): ProjectionCacheTable | undefined {
    try {
      const key = 'sessionProjectionCache'
      const active: unknown = ctx.get?.(key)
      // Cordis's non-strict lookup can identify a registered service that is
      // still initializing or stopping. Only use an active service's table.
      if (active === undefined && ctx.get?.(key, false) !== undefined) {
        throw new NativeSessionDeleteError('unsupported', projectionCacheText)
      }
      const cache = active === undefined ? service(key) : active
      if (cache === undefined && !required) return
      // The cache table is host-internal; a replaced or getter-only field must
      // fail closed instead of aborting the deletion halfway through.
      const table = cache?.table as ProjectionCacheTable | undefined
      if (typeof table?.get !== 'function' || typeof table?.delete !== 'function') {
        throw new NativeSessionDeleteError('unsupported', projectionCacheText)
      }
      return table
    } catch (error) {
      if (error instanceof NativeSessionDeleteError) throw error
      throw new NativeSessionDeleteError('unsupported', projectionCacheText, { cause: error })
    }
  }

  async function activity(id: string, values?: any) {
    const agent = service('agents')?.get?.(id)
    const inbox = values?.inbox
    if ((agent && agent.status !== 'idle') || agent?.inbox?.hasPending ||
      inbox?.['next-turn']?.length || inbox?.['next-step']?.length) return busyText
    if (typeof ctx.waterfall !== 'function') {
      throw new NativeSessionDeleteError('unsupported', '当前 DSH 无法验证会话的活动状态。')
    }
    const active = await ctx.waterfall('workspace/session-activity', { sessionId: id }, () => Promise.resolve([]))
    if (!Array.isArray(active)) throw new NativeSessionDeleteError('unsupported', '无法验证 DSH 会话的活动状态。')
    return active.length ? busyText : undefined
  }

  async function location(id: string, store = persistence()) {
    const info = await store.stat(id)
    if (!info) return
    const path = info.location?.path
    if (info.header?.id !== id || info.location?.kind !== 'jsonl' || !absolutePath(path) ||
      !logFilename.test(basename(path)) || typeof info.revision !== 'string') {
      throw new NativeSessionDeleteError('unsupported', storageText)
    }
    const currentPath = store.locate(info.header)?.path
    if (!absolutePath(currentPath) || dirname(currentPath) !== dirname(path)) {
      throw new NativeSessionDeleteError('unsupported', storageText)
    }
    const root = await realpath(store.root)
    const recordDirectory = dirname(path)
    const parts = relative(store.root, recordDirectory).split(sep)
    if (parts.length !== 2 || parts.some(part => !part || part === '..' || part === '.') ||
      await realpath(recordDirectory) !== join(root, ...parts) ||
      !(await lstat(path)).isFile()) {
      throw new NativeSessionDeleteError('unsupported', storageText)
    }
    return { info, path, recordDirectory }
  }

  async function inspect(id: string, store = persistence(), parentSessionId?: string): Promise<NativeSessionDeletionPreview> {
    const target = await location(id, store)
    if (!target) throw new NativeSessionDeleteError('not-found', '找不到此 DSH 会话。')
    const query = service('sessionQuery')
    if (typeof query?.observeSession !== 'function') throw new NativeSessionDeleteError('unsupported', storageText)
    const observation = await query.observeSession(id)
    try {
      const { header, events, projections } = observation
      if (header?.id !== id || !Array.isArray(events)) throw new NativeSessionDeleteError('unsupported', storageText)
      if (parentSessionId !== undefined && (header.origin !== 'subagent' || header.parentSession !== parentSessionId)) {
        throw new NativeSessionDeleteError('stale', '子会话的宿主归属已变化，请重新确认删除。')
      }
      if (header.origin === 'subagent' && parentSessionId === undefined && !lifecycle.allowSubagent?.(id, header.parentSession)) {
        throw new NativeSessionDeleteError('unsupported', '此子任务由上级会话管理，当前 DSH 无法单独永久删除。')
      }
      const values = projections?.values
      const directories = new Set<string>()
      if (absolutePath(header.cwd)) directories.add(header.cwd)
      for (const event of events) {
        if (event.type === 'working-directory/change' && absolutePath(event.data?.cwd)) directories.add(event.data.cwd)
      }
      const cwd = [values?.workingDirectory, [...directories].at(-1), service('workingDirectory')?.defaultDirectory]
        .find(absolutePath) ?? ''
      if (cwd) directories.add(cwd)
      if ((await readdir(target.recordDirectory)).some(name => name !== 'session.lock' && !logFilename.test(name))) {
        directories.add(target.recordDirectory)
      }
      const title = typeof values?.title === 'string' ? values.title.trim() : ''
      const revision = createHash('sha256').update(JSON.stringify([
        target.info.revision, events.length, events.at(-1)?.seq, [...directories],
      ])).digest('hex')
      if ((await store.stat(id))?.revision !== target.info.revision) {
        throw new NativeSessionDeleteError('stale', '会话刚刚更新，请重新查看删除确认。')
      }
      const blockedReason = await activity(id, values)
      return { sessionId: id, title: title || '未命名会话', cwd, artifactDirectories: [...directories],
        revision, requiresRestart: live(id) && !lifecycle.canReleaseIdle?.(id), ...(blockedReason && { blockedReason }) }
    } finally {
      observation[Symbol.dispose]?.()
    }
  }

  async function assertCold(id: string) {
    const blocked = await activity(id)
    if (blocked) throw new NativeSessionDeleteError('busy', blocked)
    if (live(id)) throw new NativeSessionDeleteError('busy', occupiedText)
  }

  async function removeIndex(id: string, registry: any, hadProjectionCache: boolean) {
    try {
      const path = indexCleanupPath(id)
      const table = projectionCacheTable(hadProjectionCache || await indexCleanupPending(path))
      if (table) {
        await table.delete(id)
        if (table.get(id) !== undefined) throw new Error('DSH session projection cache still contains the deleted session')
        await rm(path, { force: true })
      }
    } catch (error) {
      // The logs can already be gone. Keep the confirmed deletion pending
      // until a retry can clear the derived record.
      throw new NativeSessionDeleteError('pending', 'DSH 会话投影缓存清理尚未完成。', { cause: error })
    }
    for (const project of registry.list()) {
      if (project.sessionIds.includes(id)) await project.detachSession(id)
    }
    const query = service('sessionQuery')
    if (typeof query?.searchSessions === 'function') {
      try {
        // A native search reconciles the persisted FTS rows against the remaining logs.
        await query.searchSessions({ query: id, limit: 1 })
      } catch (error) {
        if ((error as { code?: string })?.code !== 'SESSION_QUERY_SEARCH_DISABLED') throw error
      }
    }
    ctx.emit?.('api-session/removed', id)
    await registry.unpinSession(id)
    await registry.unarchiveSession(id)
  }

  return {
    async descendants(sessionId: string, confirmed: ReadonlyMap<string, string | undefined>):
    Promise<Array<{sessionId: string; parentSessionId: string; external?: true}>> {
      const rows = await service('subagents')?.listDescendants?.(sessionId)
      if (!Array.isArray(rows)) throw new NativeSessionDeleteError('unsupported', '当前 DSH 无法核对子会话。')
      const seen = new Set([sessionId])
      const result: Array<{sessionId: string; parentSessionId: string; external?: true}> = []
      for (const row of rows) {
        const {id, parentId, kind, mode, reason} = row ?? {}
        if (typeof id !== 'string' || !id || seen.has(id) || !seen.has(parentId)) {
          throw new NativeSessionDeleteError('unsupported', '无法核对组合中的子会话归属。')
        }
        if (kind === 'diagnostic' && reason === 'unavailable' && confirmed.get(id) === parentId &&
            !await persistence().stat(id)) {
          result.push({sessionId: id, parentSessionId: parentId})
          continue
        }
        if (kind !== 'child' || !['one-shot', 'continuable', 'external'].includes(mode)) {
          throw new NativeSessionDeleteError('unsupported', '无法核对组合中的子会话归属。')
        }
        result.push({sessionId: id, parentSessionId: parentId, ...(mode === 'external' ? {external: true} : {})})
        if (mode === 'external') continue
        seen.add(id)
      }
      return result
    },
    async preview(sessionId: string, options: NativeSessionDeletionOptions = {}) {
      validSessionId(sessionId)
      workspace()
      projectionCacheTable()
      const agent = service('agents')?.get?.(sessionId)
      const sessions = service('sessions')
      if (agent?.status === 'idle' && !agent.inbox?.hasPending && lifecycle.canReleaseIdle?.(sessionId) &&
          typeof sessions?.flush === 'function') await sessions.flush(agent.session)
      return inspect(sessionId, undefined, options.parentSessionId)
    },
    async archive(sessionId: string, options: NativeSessionDeletionOptions = {}) {
      validSessionId(sessionId)
      const preview = await inspect(sessionId)
      expectRevision(preview.revision, options.expectedRevision)
      if (preview.blockedReason) throw new NativeSessionDeleteError('busy', preview.blockedReason)
      try {
        await workspace().archiveSession(sessionId)
      } catch (error) {
        if ((error as Error)?.name === 'WorkspaceActiveSessionError') throw new NativeSessionDeleteError('busy', busyText)
        throw error
      }
    },
    async remove(sessionId: string, options: NativeSessionDeletionOptions = {}) {
      validSessionId(sessionId)
      if (inflight.has(sessionId)) throw new NativeSessionDeleteError('busy', '正在删除此会话。')
      inflight.add(sessionId)
      try {
        const store = persistence()
        const registry = workspace()
        const hadProjectionCache = projectionCacheTable() !== undefined
        if (live(sessionId) && lifecycle.canReleaseIdle?.(sessionId) && lifecycle.releaseIdle) {
          const beforeRelease = await inspect(sessionId, store, options.parentSessionId)
          expectRevision(beforeRelease.revision, options.expectedRevision)
          if (beforeRelease.blockedReason) throw new NativeSessionDeleteError('busy', beforeRelease.blockedReason)
          await lifecycle.releaseIdle(sessionId)
        }
        await assertCold(sessionId)
        const first = await location(sessionId, store)
        if (!first) {
          await removeIndex(sessionId, registry, hadProjectionCache)
          return
        }
        // Use the host's kernel lease without opening a write handle, which can
        // migrate old generations and create a new copy before deletion.
        let lease: { release(): Promise<void> }
        try {
          const lock = await lstat(join(first.recordDirectory, 'session.lock')).catch(error => {
            if (error?.code !== 'ENOENT') throw error
          })
          if (lock && (!lock.isFile() || lock.nlink !== 1)) {
            throw new NativeSessionDeleteError('unsupported', storageText)
          }
          lease = await store.acquireLease(sessionId, first.info.header.cwd, first.recordDirectory)
        } catch (error) {
          if ((error as Error)?.name === 'SessionAlreadyOwnedError') throw new NativeSessionDeleteError('busy', occupiedText)
          throw error
        }
        try {
          const target = await location(sessionId, store)
          if (!target || target.recordDirectory !== first.recordDirectory) {
            throw new NativeSessionDeleteError('stale', '会话记录位置已经变化，请重新查看删除确认。')
          }
          const preview = await inspect(sessionId, store, options.parentSessionId)
          expectRevision(preview.revision, options.expectedRevision)
          if (preview.blockedReason) throw new NativeSessionDeleteError('busy', preview.blockedReason)
          const logs: string[] = []
          for (const name of await readdir(target.recordDirectory)) {
            const match = logFilename.exec(name)
            if (!match) continue
            const path = join(target.recordDirectory, name)
            if (!(await lstat(path)).isFile()) throw new NativeSessionDeleteError('unsupported', storageText)
            const old = await store.readGenerationHeader({ sourcePath: path, sourceVersion: Number(match[1] ?? 0) }, sessionId)
            if (old?.header?.id !== sessionId) throw new NativeSessionDeleteError('unsupported', storageText)
            logs.push(path)
          }
          if (!logs.includes(target.path)) throw new NativeSessionDeleteError('stale', '会话记录已经变化，请重新查看删除确认。')
          await assertCold(sessionId)
          const indexPath = indexCleanupPath(sessionId)
          const cacheBeforeArchive = projectionCacheTable(hadProjectionCache || await indexCleanupPending(indexPath)) !== undefined
          await registry.archiveSession(sessionId)
          const activeProjectionCache = projectionCacheTable(cacheBeforeArchive) !== undefined
          if (activeProjectionCache) await markIndexCleanup(indexPath)
          // Remove older generations first so an interrupted deletion keeps the
          // selected log visible to a retry. The directory and its contents that
          // are not verified chat logs stay in place, including the lease inode.
          for (const path of logs) if (path !== target.path) await unlink(path)
          await unlink(target.path)
          if (await store.stat(sessionId)) throw new NativeSessionDeleteError('stale', 'DSH 仍能读取此会话，请重新检查。')
          await removeIndex(sessionId, registry, activeProjectionCache)
        } finally {
          await lease.release()
        }
      } finally {
        inflight.delete(sessionId)
      }
    },
  }
}

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ComparisonService } from './comparison.js'
import { ComparisonError } from './comparison-helpers.js'
import { platformName } from './platform.js'
import { NativeSessionDeleteError, type NativeSessionDeletionPort } from './session-deletion-port.js'
import { panesSessionRemovalImpact } from './store.js'
import type { WorkbenchSessionDeletion } from './comparison-types.js'

interface PendingDeletion { sessionId: string; revision: string }
const validId = (id: string) => id.length > 0 && id.length <= 240 &&
  id !== '.' && id !== '..' && !/[\\/:*?"<>|\u0000-\u001f]/.test(id)

/** Recovery stores only the confirmed session ID and its revision. */
export function createSessionDeletion(native: NativeSessionDeletionPort,
  comparisons: Pick<ComparisonService, 'sessionRemovalImpact' | 'forgetSession'>,
  directory: string, hostName = platformName()) {
  const previews = new Map<string, { token: string; revision: string; impact?: string; expiresAt: number }>()
  const running = new Set<string>()
  const pendingPath = (id: string) => join(directory, id + '.json')

  async function impact(sessionId: string) {
    const session = await native.preview(sessionId)
    if (session.blockedReason || session.requiresRestart) {
      throw new NativeSessionDeleteError('busy', session.blockedReason ?? '此会话暂时无法释放，请稍后重试。')
    }
    const workbench = await comparisons.sessionRemovalImpact(sessionId)
    return {
      session,
      directories: [...new Set([...session.artifactDirectories, ...workbench.directories])].sort(),
      workbenches: [...new Set(workbench.workbenches)].sort(),
    }
  }

  async function preview(sessionId: string) {
    if (!validId(sessionId)) throw new NativeSessionDeleteError('unsupported', `无法识别此 ${hostName} 会话。`)
    const pending = await readJob(sessionId)
    const token = randomUUID()
    const now = Date.now()
    for (const [id, entry] of previews) if (entry.expiresAt <= now) previews.delete(id)
    const expiresAt = now + 5 * 60_000
    if (pending) {
      // The original confirmation covers the remaining work even when the
      // native chat log can no longer supply a preview.
      previews.set(sessionId, { token, revision: pending.revision, expiresAt })
      return { title: '', directories: [], workbenches: [], requiresRestart: false, token, pending: true as const }
    }
    const data = await impact(sessionId)
    previews.set(sessionId, { token, revision: data.session.revision, impact: JSON.stringify([data.directories, data.workbenches]),
      expiresAt })
    return { title: data.session.title, directories: data.directories, workbenches: data.workbenches,
      requiresRestart: false, token }
  }

  async function finish(job: PendingDeletion): Promise<void> {
    await comparisons.forgetSession(job.sessionId, () => native.remove(job.sessionId, { expectedRevision: job.revision }))
    await rm(pendingPath(job.sessionId), { force: true })
  }

  async function readJob(sessionId: string): Promise<PendingDeletion | undefined> {
    const saved = await readFile(pendingPath(sessionId), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (saved === undefined) return
    try {
      const job = JSON.parse(saved) as PendingDeletion | null
      if (job?.sessionId === sessionId && typeof job.revision === 'string' && job.revision) return job
    } catch {
      // Retain the confirmation file if the host cannot read it.
    }
    throw new NativeSessionDeleteError('pending', '无法读取已确认的会话删除任务。')
  }

  async function complete(job: PendingDeletion, created = false) {
    try {
      await finish(job)
      return { status: 'removed' as const }
    } catch (error) {
      if (error instanceof NativeSessionDeleteError && error.code === 'pending') throw error
      if (error instanceof NativeSessionDeleteError && error.code === 'stale') {
        await rm(pendingPath(job.sessionId), { force: true })
        throw error
      }
      if ((error instanceof NativeSessionDeleteError && (error.code === 'busy' || error.code === 'unsupported')) ||
          (error instanceof ComparisonError && error.code === 'busy')) {
        if (created) await rm(pendingPath(job.sessionId), { force: true })
        throw error
      }
      throw new NativeSessionDeleteError('pending', '删除尚未完成，请重新核对后再试。', { cause: error })
    }
  }

  async function remove(sessionId: string, token: string) {
    const recorded = previews.get(sessionId)
    if (!recorded || recorded.token !== token || recorded.expiresAt <= Date.now()) {
      throw new NativeSessionDeleteError('stale', '删除确认已过期。')
    }
    if (running.has(sessionId)) throw new NativeSessionDeleteError('busy', '正在删除这个会话。')
    running.add(sessionId)
    try {
      if (recorded.impact === undefined) {
        const job = await readJob(sessionId)
        if (previews.get(sessionId) === recorded) previews.delete(sessionId)
        if (!job || job.revision !== recorded.revision) {
          throw new NativeSessionDeleteError('stale', '删除确认已过期。')
        }
        return await complete(job)
      }
      const data = await impact(sessionId)
      if (data.session.revision !== recorded.revision || JSON.stringify([data.directories, data.workbenches]) !== recorded.impact) {
        if (previews.get(sessionId) === recorded) previews.delete(sessionId)
        throw new NativeSessionDeleteError('stale', '会话或关联目录已变化。')
      }
      const job = { sessionId, revision: recorded.revision }
      await mkdir(directory, { recursive: true, mode: 0o700 })
      let created = false
      try {
        await writeFile(pendingPath(sessionId), JSON.stringify(job) + '\n', { flag: 'wx', mode: 0o600 })
        created = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if ((await readJob(sessionId))?.revision !== job.revision) {
          throw new NativeSessionDeleteError('busy', '此会话已有未完成的删除任务，且会话记录已变化。')
        }
      }
      if (previews.get(sessionId) === recorded) previews.delete(sessionId)
      return await complete(job, created)
    } finally {
      running.delete(sessionId)
    }
  }

  async function resume(onError: (error: unknown) => void): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries) {
      const id = entry.name.slice(0, -5)
      if (!entry.isFile() || !entry.name.endsWith('.json') || !validId(id) || running.has(id)) continue
      running.add(id)
      try {
        const job = await readJob(id)
        if (job) await finish(job)
      } catch (error) {
        if (error instanceof NativeSessionDeleteError && error.code === 'stale') await rm(pendingPath(id), { force: true })
        onError(error)
      } finally {
        running.delete(id)
      }
    }
  }

  return { preview, remove, resume }
}

export function createWorkbenchSessionDeletion(native: NativeSessionDeletionPort, comparisons: Pick<ComparisonService,
  'inspectWorkbenchDeletion' | 'deleteWorkbenchConversation' | 'pendingWorkbenchDeletions'>,
  legacyPanesDirectory: string | undefined, isActiveSessionError?: (error: unknown) => boolean) {
  type Scope = Awaited<ReturnType<ComparisonService['inspectWorkbenchDeletion']>>
  const previews = new Map<string, {token: string; fingerprint: string; expiresAt: number}>()

  async function inspect(sessionId: string, parentSessionId?: string) {
    if (!validId(sessionId)) throw new NativeSessionDeleteError('unsupported', '无法核对组合中的会话。')
    try {
      const result = await native.preview(sessionId, {parentSessionId})
      if (result.blockedReason) throw new NativeSessionDeleteError('busy', result.blockedReason)
      return result
    } catch (error) {
      if (error instanceof NativeSessionDeleteError && error.code === 'not-found') return
      throw error
    }
  }

  async function plan(scope: Scope) {
    const directories = new Set(scope.directories)
    const sessions: WorkbenchSessionDeletion[] = []
    const preserved = new Set(scope.preservedSessionIds)
    const previous = new Map(scope.confirmedSessions.map(job => [job.sessionId, job]))
    const confirmed = new Map(scope.confirmedSessions.map(job => [job.sessionId, job.parentSessionId]))
    let sessionCount = 0
    for (const sessionId of scope.sessionIds) {
      const root = await inspect(sessionId)
      if (!root) {
        const recorded = previous.get(sessionId)
        if (recorded && !recorded.parentSessionId) sessions.push(recorded)
        continue
      }
      const descendants = await native.descendants(sessionId, confirmed)
      for (const member of descendants) if (member.external) preserved.add(member.sessionId)
      const family = [{sessionId, parentSessionId: undefined}, ...descendants.filter(member => !member.external)]
      const shared = await Promise.all(family.map(async ({sessionId: id}) =>
        scope.isShared(id) || (await panesSessionRemovalImpact(legacyPanesDirectory, id)).workbenchCount > 0))
      if (shared.some(Boolean)) {
        for (const member of family) preserved.add(member.sessionId)
        continue
      }
      // Delete descendants first so the saved parent remains available during retries.
      for (const member of family.reverse()) {
        const data = member.sessionId === sessionId ? root : await inspect(member.sessionId, member.parentSessionId)
        if (!data) {
          const recorded = previous.get(member.sessionId)
          if (recorded && recorded.parentSessionId === member.parentSessionId) sessions.push(recorded)
          continue
        }
        if (data.requiresRestart) throw new NativeSessionDeleteError('busy', '组合中有会话暂时无法释放，请稍后重试。')
        sessionCount++
        for (const path of data.artifactDirectories) directories.add(path)
        sessions.push({...member, revision: data.revision})
      }
    }
    for (const session of sessions) preserved.delete(session.sessionId)
    return {title: scope.title, generatedTitle: scope.generatedTitle,
      directories: [...directories].sort(), preservedSessionCount: preserved.size,
      ...(scope.managedBranches?.length ? {managedBranches: scope.managedBranches} : {}), requiresRestart: false, sessionCount, sessions}
  }

  async function finish(sessions: WorkbenchSessionDeletion[]) {
    const confirmed = new Map(sessions.map(job => [job.sessionId, job.parentSessionId]))
    let requiresRestart = false
    for (const job of sessions) {
      const data = await inspect(job.sessionId, job.parentSessionId)
      if (data && data.revision !== job.revision) {
        throw new NativeSessionDeleteError('stale', '会话记录已变化，请重新确认删除组合会话。')
      }
      if (data && !job.parentSessionId) {
        const descendants = await native.descendants(job.sessionId, confirmed)
        if (descendants.some(member => !member.external && confirmed.get(member.sessionId) !== member.parentSessionId)) {
          throw new NativeSessionDeleteError('stale', '组合新增了子会话，请重新确认删除。')
        }
      }
      if ((await panesSessionRemovalImpact(legacyPanesDirectory, job.sessionId)).workbenchCount) {
        throw new NativeSessionDeleteError('stale', '会话已加入其他组合，请重新确认删除。')
      }
      requiresRestart ||= data?.requiresRestart === true
    }
    if (requiresRestart) return false
    for (const {sessionId, revision, parentSessionId} of sessions) {
      try {
        await native.remove(sessionId, {expectedRevision: revision, parentSessionId})
      } catch (error) {
        if ((error instanceof NativeSessionDeleteError && error.code === 'busy') ||
            isActiveSessionError?.(error)) return false
        throw error
      }
    }
    return true
  }

  return {
    async preview(runId: string) {
      const data = await plan(await comparisons.inspectWorkbenchDeletion(runId))
      for (const [id, entry] of previews) if (entry.expiresAt <= Date.now()) previews.delete(id)
      const token = randomUUID()
      previews.set(runId, {token, fingerprint: JSON.stringify(data), expiresAt: Date.now() + 5 * 60_000})
      const {sessions, ...impact} = data
      return {...impact, token, workbenches: []}
    },
    async remove(runId: string, token: string) {
      return comparisons.deleteWorkbenchConversation(runId, {
        async prepare(scope) {
          const preview = previews.get(runId)
          if (!preview || preview.token !== token || preview.expiresAt <= Date.now()) {
            throw new NativeSessionDeleteError('stale', '确认已过期。请重新查看删除确认。')
          }
          const data = await plan(scope)
          if (JSON.stringify(data) !== preview.fingerprint) {
            if (previews.get(runId) === preview) previews.delete(runId)
            throw new NativeSessionDeleteError('stale', '组合会话或关联目录已变化，请重新确认删除。')
          }
          previews.delete(runId)
          return data.sessions
        },
        finish,
      })
    },
    async resume(onError: (error: unknown) => void) {
      for (const id of await comparisons.pendingWorkbenchDeletions()) {
        await comparisons.deleteWorkbenchConversation(id, {finish}).catch(onError)
      }
    },
  }
}

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ComparisonError, type ComparisonService } from './comparison.js'
import { workbenchDataHome } from './data-home.js'
import { createNativeSessionDeletion, NativeSessionDeleteError } from './session-delete-native.js'

type NativeDeletion = ReturnType<typeof createNativeSessionDeletion>
interface PendingDeletion { sessionId: string; revision: string }
const validId = (id: string) => id.length > 0 && id.length <= 240 &&
  id !== '.' && id !== '..' && !/[\\/:*?"<>|\u0000-\u001f]/.test(id)

/** Restart recovery stores only the confirmed session ID and its revision. */
export function createSessionDeletion(native: NativeDeletion,
  comparisons: Pick<ComparisonService, 'sessionRemovalImpact' | 'forgetSession'>,
  directory = join(workbenchDataHome(), 'plugin-data', 'dsh-multipane', 'session-deletions')) {
  const previews = new Map<string, { token: string; revision: string; impact: string; expiresAt: number }>()
  const running = new Set<string>()
  const pendingPath = (id: string) => join(directory, id + '.json')

  async function impact(sessionId: string) {
    const session = await native.preview(sessionId)
    const workbench = await comparisons.sessionRemovalImpact(sessionId)
    return {
      session,
      directories: [...new Set([...session.artifactDirectories, ...workbench.directories])].sort(),
      workbenches: [...new Set(workbench.workbenches)].sort(),
    }
  }

  async function preview(sessionId: string) {
    if (!validId(sessionId)) throw new NativeSessionDeleteError('unsupported', '无法识别此 DSH 会话。')
    const data = await impact(sessionId)
    if (data.session.blockedReason) throw new NativeSessionDeleteError('busy', data.session.blockedReason)
    for (const [id, entry] of previews) if (entry.expiresAt <= Date.now()) previews.delete(id)
    const token = randomUUID()
    previews.set(sessionId, { token, revision: data.session.revision, impact: JSON.stringify([data.directories, data.workbenches]),
      expiresAt: Date.now() + 5 * 60_000 })
    return { title: data.session.title, directories: data.directories, workbenches: data.workbenches,
      requiresRestart: data.session.requiresRestart, token }
  }

  async function finish(job: PendingDeletion): Promise<void> {
    await comparisons.forgetSession(job.sessionId, () => native.remove(job.sessionId, { expectedRevision: job.revision }))
    await rm(pendingPath(job.sessionId), { force: true })
  }

  async function remove(sessionId: string, token: string) {
    const recorded = previews.get(sessionId)
    if (!recorded || recorded.token !== token || recorded.expiresAt <= Date.now()) {
      throw new NativeSessionDeleteError('stale', '确认已过期。请关闭窗口后重新核对会话。')
    }
    if (running.has(sessionId)) throw new NativeSessionDeleteError('busy', '正在删除这个会话。')
    running.add(sessionId)
    try {
      const data = await impact(sessionId)
      if (data.session.blockedReason) throw new NativeSessionDeleteError('busy', data.session.blockedReason)
      if (data.session.revision !== recorded.revision || JSON.stringify([data.directories, data.workbenches]) !== recorded.impact) {
        throw new NativeSessionDeleteError('stale', '会话或关联目录已变化。请关闭窗口后重新核对。')
      }
      const job = { sessionId, revision: recorded.revision }
      await mkdir(directory, { recursive: true, mode: 0o700 })
      try {
        await writeFile(pendingPath(sessionId), JSON.stringify(job) + '\n', { flag: 'wx', mode: 0o600 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new NativeSessionDeleteError('busy', '此会话已安排删除。请完全退出并重新打开 DSH。')
        }
        throw error
      }
      previews.delete(sessionId)
      if (data.session.requiresRestart) {
        try {
          await native.archive(sessionId, { expectedRevision: job.revision })
        } catch (error) {
          await rm(pendingPath(sessionId), { force: true })
          throw error
        }
        return { status: 'pending' as const }
      }
      try {
        await finish(job)
        return { status: 'removed' as const }
      } catch (error) {
        if ((error instanceof NativeSessionDeleteError && (error.code === 'busy' || error.code === 'stale' || error.code === 'unsupported')) ||
          (error instanceof ComparisonError && error.code === 'busy')) {
          await rm(pendingPath(sessionId), { force: true })
          throw error
        }
        throw new Error('删除尚未完成。请完全退出并重新打开 DSH，继续处理已确认的删除。', { cause: error })
      }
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
        const job = JSON.parse(await readFile(pendingPath(id), 'utf8')) as PendingDeletion
        if (job.sessionId !== id || typeof job.revision !== 'string' || !job.revision) throw new Error('无法读取已确认的会话删除任务。')
        await finish(job)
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

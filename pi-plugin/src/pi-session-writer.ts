import { qaskNativeDarwinPath } from '../../workbench-core/src/native-runtime.ts'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { threadId } from 'node:worker_threads'

export function processMayBeRunning(pid: number | undefined): boolean {
  if (!Number.isSafeInteger(pid) || !pid || pid < 1) return false
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
}

function processGeneration(pid: number): string | undefined {
  try {
    if (process.platform === 'linux') {
      const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim().replaceAll('-', '')
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
      if (/^[a-f0-9]{32}$/.test(boot) && /^\d+$/.test(start)) return `linux_${boot}_${start}`
    } else if (process.platform === 'darwin') {
      const value = execFileSync(qaskNativeDarwinPath(), ['start', String(pid)], {
        encoding: 'utf8', timeout: 1000, maxBuffer: 1024,
      })
      const start = Number(value.trim())
      if (Number.isSafeInteger(start) && start > 0) return `darwin_${start.toString(36)}`
    }
  } catch { /* Missing evidence cannot establish that a live PID has lost ownership. */ }
}

const marker = /^([1-9][0-9]{0,9})\.(\d+)\.([a-z0-9_]+)\.[a-f0-9-]{36}$/
const storedWriterName = /^[a-f0-9]{64}\.[0-9a-z_.-]+$/
const registryKey = Symbol.for('qask.pi.sessionWriters')
const globals = globalThis as typeof globalThis & { [registryKey]?: Set<string> }
const currentMarkers = globals[registryKey] ??= new Set<string>()
let generation: string | undefined
const observedGenerations = new Map<number, {value: string; until: number}>()

function abandoned(path: string, pid: number, thread: number, ownerGeneration: string): boolean {
  if (pid === process.pid && thread === threadId) return !currentMarkers.has(path)
  if (!processMayBeRunning(pid)) return true
  if (ownerGeneration === 'unknown') return false
  const previous = observedGenerations.get(pid)
  if (previous?.value === ownerGeneration && previous.until > Date.now()) return false
  const current = processGeneration(pid)
  if (!current) return false
  if (current !== ownerGeneration) return true
  if (observedGenerations.size >= 64) observedGenerations.clear()
  observedGenerations.set(pid, {value: current, until: Date.now() + 1000})
  return false
}

function removeMarker(path: string): void {
  try { rmdirSync(path) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
}

/** Short edits and active SDK owners use the same, per-session writer lease. */
export function createPiSessionWriter(sessionsDirectory: string) {
  const directory = join(sessionsDirectory, '.writers')
  const held = new Map<string, { count: number; path: string; name: string }>()
  const prefixOf = (sessionId: string) => createHash('sha256').update(sessionId).digest('hex') + '.'
  function acquire(sessionId: string): ((() => void) & { token: string }) | undefined {
    let lease = held.get(sessionId)
    if (!lease) {
      mkdirSync(directory, {recursive: true, mode: 0o700})
      if (realpathSync(directory) !== directory) throw new Error('无法确认此 Pi 会话的存储位置。')
      const prefix = prefixOf(sessionId)
      generation ??= processGeneration(process.pid) ?? 'unknown'
      const name = prefix + `${process.pid}.${threadId}.${generation}.${randomUUID()}`
      const path = join(directory, name)
      currentMarkers.add(path)
      let announced = false
      let acquired = false
      try {
        mkdirSync(path, {mode: 0o700})
        announced = true
        // Publish before enumerating. A later contender observes any earlier
        // still-held writer, even when both arrived between user requests.
        for (const entry of readdirSync(directory)) {
          if (entry === name || !entry.startsWith(prefix)) continue
          const existing = marker.exec(entry.slice(prefix.length))
          if (!existing) continue
          const otherPath = join(directory, entry)
          if (!abandoned(otherPath, Number(existing[1]), Number(existing[2]), existing[3])) return
          removeMarker(otherPath)
        }
        acquired = true
      } finally {
        if (!acquired) {
          try { if (announced) removeMarker(path) }
          finally { currentMarkers.delete(path) }
        }
      }
      lease = {count: 0, path, name}
      held.set(sessionId, lease)
    }
    const owned = lease
    owned.count += 1
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--owned.count !== 0) return
      try { removeMarker(owned.path) }
      finally {
        currentMarkers.delete(owned.path)
        held.delete(sessionId)
      }
    }
    return Object.assign(release, {token: owned.name})
  }
  return {
    acquire,
    ownerActive(sessionId: string, pid?: number, name?: string): boolean {
      if (!name || !storedWriterName.test(name)) return processMayBeRunning(pid)
      const prefix = prefixOf(sessionId)
      const owner = name.startsWith(prefix) && marker.exec(name.slice(prefix.length))
      if (!owner || Number(owner[1]) !== pid) return processMayBeRunning(pid)
      const path = join(directory, name)
      if (!lstatSync(path, {throwIfNoEntry: false})?.isDirectory()) return false
      return !abandoned(path, Number(owner[1]), Number(owner[2]), owner[3])
    },
  }
}

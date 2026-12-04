import { qaskNativeDarwinPath } from './native-runtime.ts'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { threadId } from 'node:worker_threads'

type LeaseKind = 'activity' | 'write' | 'maintenance'
type Release = () => Promise<void>

const leaseName = /^(activity|write|maintenance)-([1-9][0-9]{0,9})-(\d+)-([a-z0-9_]+)-[a-f0-9-]{36}$/
const leaseRegistry = Symbol.for('qask.comparison.leases')
const localGlobal = globalThis as typeof globalThis & { [leaseRegistry]?: Set<string> }
const activeLeases = localGlobal[leaseRegistry] ??= new Set<string>()
const exec = promisify(execFile)
let bootId: Promise<string | undefined> | undefined
let localGeneration: Promise<string | undefined> | undefined
const recentGenerations = new Map<number, {generation: string; until: number}>()

function processMayBeRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function processGeneration(pid: number): Promise<string | undefined> {
  try {
    if (process.platform === 'linux') {
      bootId ??= readFile('/proc/sys/kernel/random/boot_id', 'utf8').then(value => value.trim().replaceAll('-', ''), () => undefined)
      const [boot, stat] = await Promise.all([bootId, readFile(`/proc/${pid}/stat`, 'utf8')])
      // The process name is parenthesized and can contain spaces and right parentheses.
      // Field 22 is the process start tick counted from system boot.
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
      if (boot && /^[a-f0-9]{32}$/.test(boot) && /^\d+$/.test(start)) return `linux_${boot}_${start}`
    } else if (process.platform === 'darwin') {
      const { stdout } = await exec(qaskNativeDarwinPath(), ['start', String(pid)], {
        timeout: 1000, maxBuffer: 1024,
      })
      const start = Number(stdout.trim())
      if (Number.isSafeInteger(start) && start > 0) return `darwin_${start.toString(36)}`
    }
  } catch {
    // A failed process query provides no evidence that an existing lease can be removed.
  }
}

async function isActive(path: string, pid: number, thread: number, generation: string): Promise<boolean> {
  if (pid === process.pid && thread === threadId) return activeLeases.has(path)
  if (!processMayBeRunning(pid)) return false
  if (generation === 'unknown') return true
  const cached = recentGenerations.get(pid)
  // A cached match can only defer stale cleanup. A mismatch always needs a fresh query.
  if (cached?.generation === generation && cached.until > Date.now()) return true
  const current = await processGeneration(pid)
  if (!current) return true
  if (current !== generation) return false
  if (recentGenerations.size >= 64) recentGenerations.clear()
  recentGenerations.set(pid, {generation, until: Date.now() + 1000})
  return true
}

/** Coordinates host processes sharing the same local comparison directory. */
export class ComparisonProcessCoordination {
  private readonly directory: string
  private readonly prefix: string

  constructor(storeDirectory: string, resource?: string) {
    this.directory = join(storeDirectory, '.leases')
    this.prefix = resource === undefined ? '' : createHash('sha256').update(resource).digest('hex') + '-'
  }

  async withOperation<T>(kind: 'activity' | 'write', operation: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + 60_000
    while (true) {
      const release = await this.tryAcquire(kind)
      if (release) {
        try { return await operation() }
        finally { await release() }
      }
      if (Date.now() >= deadline) throw new Error('工作台存储正在由其他进程使用，请稍后重试。')
      await delay(20 + Math.random() * 40)
    }
  }

  async tryMaintenance(operation: () => Promise<void>): Promise<void> {
    const release = await this.tryAcquire('maintenance')
    if (!release) return
    try { await operation() }
    finally { await release() }
  }

  private async tryAcquire(kind: LeaseKind): Promise<Release | undefined> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    if (await realpath(this.directory) !== this.directory) throw new Error('工作台存储锁目录已变化。')

    // Announce before scanning. For conflicting leases, the later announcement
    // must see the earlier one as long as it still owns the lease.
    const generation = await (localGeneration ??= processGeneration(process.pid)) ?? 'unknown'
    const name = `${this.prefix}${kind}-${process.pid}-${threadId}-${generation}-${randomUUID()}`
    const path = join(this.directory, name)
    activeLeases.add(path)
    try { await mkdir(path, { mode: 0o700 }) }
    catch (error) {
      activeLeases.delete(path)
      throw error
    }
    const release = async () => {
      try { await rmdir(path) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      finally { activeLeases.delete(path) }
    }
    let acquired = false
    try {
      for (const entry of await readdir(this.directory)) {
        if (entry === name || !entry.startsWith(this.prefix)) continue
        const match = leaseName.exec(entry.slice(this.prefix.length))
        if (!match) continue
        const [, existingKind, pid, thread, generation] = match
        if (kind !== 'maintenance' && existingKind !== 'maintenance' && (kind !== 'write' || existingKind !== 'write')) continue
        const existingPath = join(this.directory, entry)
        if (!await isActive(existingPath, Number(pid), Number(thread), generation)) {
          // A generation-specific name cannot belong to a new holder after a crash.
          await rmdir(existingPath).catch(() => undefined)
          continue
        }
        return
      }
      acquired = true
      return release
    } finally {
      if (!acquired) await release()
    }
  }
}

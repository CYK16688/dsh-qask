import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { ComparisonError } from '../../workbench-core/src/comparison-helpers.js'

function registrationName(path: string): string {
  return createHash('sha256').update(path).digest('hex') + '.json'
}

async function registeredDirectory(path: unknown): Promise<string> {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) {
    throw new ComparisonError('bad-request', '请选择可访问的目录。')
  }
  const canonical = await realpath(path).catch(() => '')
  if (!canonical || !(await stat(canonical).catch(() => undefined))?.isDirectory()) {
    throw new ComparisonError('bad-request', '请选择可访问的目录。')
  }
  return canonical
}

type RegisteredProject = { id: string; path: string; sessionIds: string[] }

export function createPiProjectRegistry(dataDir: string) {
  const directory = join(dataDir, 'registered-projects')
  return {
    async list(): Promise<RegisteredProject[]> {
      const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      const rows = await Promise.all(entries.filter((entry) => entry.isFile() && /^[\da-f]{64}\.json$/.test(entry.name))
        .map(async ({ name }): Promise<RegisteredProject | undefined> => {
          const record = await readFile(join(directory, name), 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return ''
            throw error
          })
          let path: unknown
          try { path = JSON.parse(record) } catch { return }
          if (typeof path !== 'string' || !isAbsolute(path) || registrationName(path) !== name) return
          return { id: path, path, sessionIds: [] }
        }))
      return rows.flatMap((row) => row ? [row] : [])
    },
    async register(path: unknown): Promise<{ path: string }> {
      const canonical = await registeredDirectory(path)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const target = join(directory, registrationName(canonical))
      const staged = join(directory, randomUUID() + '.tmp')
      try {
        await writeFile(staged, JSON.stringify(canonical), { flag: 'wx', mode: 0o600 })
        await rename(staged, target)
      } finally {
        await rm(staged, { force: true })
      }
      return { path: canonical }
    },
  }
}

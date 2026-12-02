import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { attachmentCachePolicy } from '../../workbench-ui/src/broadcast-attachment-cache.js'
import { attachmentHeaderLength, MAX_ATTACHMENT_WIRE_BYTES, parseAttachmentHeader } from './browser-storage-wire.js'

export { attachmentWireContentType, MAX_ATTACHMENT_WIRE_BYTES } from './browser-storage-wire.js'

const webChatKey = 'dsh-multipane.web-chat'
const hubKey = 'dsh-multipane.hub-session-id'
const allowedPrefixes = ['dsh-multipane:last-workbench:', 'dsh-multipane:last-layout:', 'dsh-multipane.presentation.']
const maxKeyBytes = 4096
const maxValueBytes = 64 * 1024
const maxPreferenceFileBytes = 7 * maxValueBytes
const maxPreferenceBytes = 5 * 1024 * 1024
const maxPreferenceEntries = 4096
const controlCharacters = /[\u0000-\u001f\u007f]/u
const preferenceName = /^[0-9a-f]{64}\.json$/
const attachmentName = /^[0-9a-f]{64}\.cache$/

interface Preference { key: string; value: string }
interface StoredFile { name: string; path: string; size: number; updatedAt: number }

function badRequest(message: string) {
  return Object.assign(new Error(message), { status: 400 })
}

function validPreferenceKey(key: unknown): key is string {
  return typeof key === 'string' && Buffer.byteLength(key) <= maxKeyBytes && !controlCharacters.test(key) &&
    (key === webChatKey || key === hubKey || allowedPrefixes.some((prefix) => key.startsWith(prefix) && key.length > prefix.length))
}

function validPreferenceValue(value: unknown): value is string {
  return typeof value === 'string' && Buffer.byteLength(value) <= maxValueBytes
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function cacheFilename(id: unknown) {
  if (typeof id !== 'string' || !id || Buffer.byteLength(id) > 256 || controlCharacters.test(id)) {
    throw badRequest('附件缓存 ID 无效')
  }
  return hash(id) + '.cache'
}

function serial() {
  let pending = Promise.resolve()
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const next = pending.then(operation)
    pending = next.then(() => {}, () => {})
    return next
  }
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function optional<T>(read: () => Promise<T>): Promise<T | undefined> {
  try { return await read() } catch (error) { if (!missing(error)) throw error }
}

async function boundedRead(path: string, maxSize: number): Promise<Buffer | undefined> {
  return optional(async () => {
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > maxSize) return
      return await file.readFile()
    } finally { await file.close() }
  })
}

async function writeAtomic(directory: string, name: string, contents: string | Buffer) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, randomUUID() + '.tmp')
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(contents)
      await file.sync()
    } finally { await file.close() }
    await rename(temporary, join(directory, name))
  } finally { await optional(() => unlink(temporary)) }
}

async function filesMatching(directory: string, pattern: RegExp): Promise<StoredFile[]> {
  const names = await optional(() => readdir(directory))
  const files: StoredFile[] = []
  for (const name of names ?? []) {
    if (!pattern.test(name)) continue
    const path = join(directory, name)
    const info = await optional(() => lstat(path))
    if (info?.isFile()) files.push({ name, path, size: info.size, updatedAt: info.mtimeMs })
  }
  return files
}

async function cachedContentBytes(file: StoredFile): Promise<number> {
  const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const prefix = Buffer.alloc(4)
    if ((await handle.read(prefix, 0, 4, 0)).bytesRead !== 4) throw new Error('附件缓存文件头不完整')
    const length = attachmentHeaderLength(prefix)
    const header = Buffer.alloc(length)
    if ((await handle.read(header, 0, length, 4)).bytesRead !== length) throw new Error('附件缓存文件头不完整')
    return parseAttachmentHeader(header, file.size).reduce((bytes, row) => bytes + row.size, 0)
  } finally { await handle.close() }
}

export function createBrowserStorage(dataDir: string) {
  const preferences = join(dataDir, 'browser-storage', 'preferences')
  const attachments = join(dataDir, 'browser-storage', 'attachments')
  const writePrefs = serial()
  const cacheAccess = serial()
  return {
    async readPreferences(): Promise<Record<string, string>> {
      const result: Record<string, string> = Object.create(null)
      const saved = (await filesMatching(preferences, preferenceName))
        .sort((left, right) => right.updatedAt - left.updatedAt).slice(0, maxPreferenceEntries)
      let bytes = 0
      for (const file of saved) {
        if (bytes + file.size > maxPreferenceBytes) break
        const raw = await boundedRead(file.path, maxPreferenceFileBytes)
        if (!raw) continue
        try {
          const row = JSON.parse(raw.toString('utf8')) as Partial<Preference> | null
          if (!row || !validPreferenceKey(row.key) || !validPreferenceValue(row.value) ||
              hash(row.key) + '.json' !== file.name) continue
          result[row.key] = row.value
          bytes += file.size
        } catch { /* One corrupted preference does not hide the remaining preferences. */ }
      }
      if (!(webChatKey in result)) {
        // Retain the original browser settings file as a read-only migration source.
        const legacy = await boundedRead(join(dataDir, 'web-chat.json'), maxValueBytes)
        if (legacy) {
          const raw = legacy.toString('utf8')
          try { JSON.parse(raw); result[webChatKey] = raw } catch {}
        }
      }
      return result
    },

    writePreference(key: unknown, value: unknown): Promise<void> {
      if (!validPreferenceKey(key) || !validPreferenceValue(value)) throw badRequest('工作台偏好无效')
      const name = hash(key) + '.json'
      const contents = JSON.stringify({ key, value } satisfies Preference)
      return writePrefs(async () => {
        const current = (await filesMatching(preferences, preferenceName)).filter((file) => file.name !== name)
        if (current.length >= maxPreferenceEntries ||
            current.reduce((size, file) => size + file.size, Buffer.byteLength(contents)) > maxPreferenceBytes) {
          throw Object.assign(new Error('工作台偏好存储已满'), { status: 413 })
        }
        await writeAtomic(preferences, name, contents)
      })
    },

    loadAttachments(cacheId: unknown): Promise<Buffer | undefined> {
      const path = join(attachments, cacheFilename(cacheId))
      return cacheAccess(async () => {
        const info = await optional(() => lstat(path))
        if (!info?.isFile() || info.mtimeMs < Date.now() - attachmentCachePolicy.maxAge) return
        const body = await boundedRead(path, MAX_ATTACHMENT_WIRE_BYTES)
        if (!body) return
        try {
          const end = 4 + attachmentHeaderLength(body)
          if (body.byteLength < end) return
          parseAttachmentHeader(body.subarray(4, end), body.byteLength)
          return body
        } catch { return undefined }
      })
    },

    saveAttachments(cacheId: unknown, body: Buffer): Promise<void> {
      const name = cacheFilename(cacheId)
      let bytes: number
      try {
        const end = 4 + attachmentHeaderLength(body)
        if (body.byteLength < end) throw new Error('附件缓存文件头不完整')
        bytes = parseAttachmentHeader(body.subarray(4, end), body.byteLength).reduce((size, row) => size + row.size, 0)
      } catch (error) {
        throw badRequest(error instanceof Error ? error.message : '附件缓存格式无效')
      }
      return cacheAccess(async () => {
        await writeAtomic(attachments, name, body)
        const cutoff = Date.now() - attachmentCachePolicy.maxAge
        const older = (await filesMatching(attachments, attachmentName)).filter((file) => file.name !== name)
          .sort((left, right) => right.updatedAt - left.updatedAt)
        let kept = 1
        for (const file of older) {
          let size = Infinity
          if (file.updatedAt >= cutoff && kept < attachmentCachePolicy.maxEntries) {
            try { size = await cachedContentBytes(file) } catch {}
          }
          if (bytes + size > attachmentCachePolicy.maxBytes) await optional(() => unlink(file.path))
          else {
            kept++
            bytes += size
          }
        }
      })
    },
  }
}

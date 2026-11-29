import type { BroadcastFile } from './broadcast-composer.js'

const databaseName = 'dsh-multipane-attachments'
const storeName = 'broadcasts'
export const attachmentCachePolicy = Object.freeze({
  maxAge: 30 * 24 * 60 * 60 * 1000,
  maxEntries: 48,
  maxBytes: 128 * 1024 * 1024,
})
const { maxAge, maxEntries, maxBytes } = attachmentCachePolicy

export interface BroadcastAttachmentCache {
  save(id: string, files: readonly BroadcastFile[]): Promise<void>
  load(id: string): Promise<readonly BroadcastFile[] | undefined>
}

let override: BroadcastAttachmentCache | undefined

export function setBroadcastAttachmentCache(cache: BroadcastAttachmentCache | undefined): void {
  override = cache
}
const browser = globalThis as typeof globalThis & {
  indexedDB?: any
  crypto?: { randomUUID(): string }
}

interface CacheEntry {
  id: string
  createdAt: number
  bytes: number
  files: readonly BroadcastFile[]
}

function openCache(): Promise<any> {
  return new Promise((resolve, reject) => {
    const { indexedDB } = browser
    if (!indexedDB) return reject(new Error('IndexedDB unavailable'))
    const request = indexedDB.open(databaseName, 1)
    let finished = false
    const fail = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      reject(new Error('Could not open attachment cache'))
    }
    const timer = setTimeout(fail, 3000)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, { keyPath: 'id' }).createIndex('createdAt', 'createdAt')
    }
    request.onsuccess = () => {
      if (finished) return request.result.close()
      finished = true
      clearTimeout(timer)
      resolve(request.result)
    }
    request.onerror = request.onblocked = fail
  })
}

/** The native DSH upload receipts expire. Keep the Files locally so a retry can upload again. */
export async function saveBroadcastAttachments(files: readonly BroadcastFile[], cacheId?: string): Promise<string | undefined> {
  const bytes = files.reduce((total, { file }) => total + file.size, 0)
  if (!files.length || bytes > maxBytes) return
  let database: any
  try {
    const id = cacheId ?? browser.crypto?.randomUUID()
    if (!id) return
    if (override) {
      await override.save(id, files)
      return id
    }
    const createdAt = Date.now()
    database = await openCache()
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite')
      const store = transaction.objectStore(storeName)
      transaction.oncomplete = () => resolve()
      transaction.onabort = transaction.onerror = () => reject(transaction.error)
      store.put({ id, createdAt, bytes, files } satisfies CacheEntry)
      let kept = 1
      let keptBytes = bytes
      const scan = store.index('createdAt').openCursor(undefined, 'prev')
      scan.onsuccess = () => {
        const cursor = scan.result
        if (!cursor) return
        const entry: CacheEntry = cursor.value
        if (entry.id !== id) {
          if (entry.createdAt < createdAt - maxAge || kept >= maxEntries || keptBytes + entry.bytes > maxBytes) {
            cursor.delete()
          } else {
            kept++
            keptBytes += entry.bytes
          }
        }
        cursor.continue()
      }
    })
    return id
  } catch {
    // Sending still works if local browser storage is disabled, full, or unavailable.
    return undefined
  } finally {
    database?.close()
  }
}

export async function loadBroadcastAttachments(id: string): Promise<readonly BroadcastFile[] | undefined> {
  let database: any
  try {
    if (override) return await override.load(id)
    database = await openCache()
    const entry = await new Promise<CacheEntry | undefined>((resolve, reject) => {
      const request = database.transaction(storeName).objectStore(storeName).get(id)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    if (entry && entry.createdAt >= Date.now() - maxAge && entry.files.length) return entry.files
  } catch {
    // The result card will let the user reselect the original files.
  } finally {
    database?.close()
  }
}

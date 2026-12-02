import { setBrowserStorage } from '../../workbench-ui/src/browser-storage.js'
import { setBroadcastAttachmentCache } from '../../workbench-ui/src/broadcast-attachment-cache.js'
import { attachmentWireContentType, packAttachmentWire, unpackAttachmentWire } from './browser-storage-wire.js'

const preferencesPath = 'api/browser/preferences'

export async function installPiBrowserStorage(onWriteError?: (error: Error) => void): Promise<void> {
  const token = document.querySelector<HTMLMetaElement>('meta[name="qask-token"]')?.content
  if (!token) throw new Error('工作台存储缺少本地授权')
  const headers = { 'x-qask-token': token }

  async function preferences(body: object): Promise<Record<string, string> | undefined> {
    const text = JSON.stringify(body)
    const response = await fetch(preferencesPath, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: text,
      keepalive: new TextEncoder().encode(text).byteLength <= 64 * 1024,
    })
    const reply = await response.json()
    if (!response.ok || !reply.ok) throw new Error(reply.error?.message ?? '无法保存工作台偏好')
    return reply.value
  }

  const cache = new Map(Object.entries(await preferences({}) ?? {}))
  const writes = new Map<string, Promise<unknown>>()
  const uncommitted = new Set<string>()
  setBrowserStorage({
    getItem(key) { return cache.get(key) ?? null },
    setItem(key, value) {
      if (cache.get(key) === value && !uncommitted.has(key)) return
      uncommitted.delete(key)
      cache.set(key, value)
      const write = (writes.get(key)?.catch(() => {}) ?? Promise.resolve())
        .then(() => preferences({ key, value }))
      writes.set(key, write)
      const release = () => { if (writes.get(key) === write) writes.delete(key) }
      void write.then(release, (error) => {
        // Retry the same value when the latest write failed and the editor saves again.
        if (writes.get(key) === write) {
          uncommitted.add(key)
          onWriteError?.(error instanceof Error ? error : new Error(String(error)))
        }
        release()
      })
    },
  })

  const cachePath = (id: string) => 'api/browser/attachments?' + new URLSearchParams({ cacheId: id })
  setBroadcastAttachmentCache({
    async save(id, files) {
      const response = await fetch(cachePath(id), {
        method: 'POST', headers: { ...headers, 'content-type': attachmentWireContentType },
        body: packAttachmentWire(files),
      })
      if (!response.ok || !(await response.json()).ok) throw new Error('无法保存广播附件缓存')
    },
    async load(id) {
      const response = await fetch(cachePath(id), { method: 'POST', headers })
      if (response.status === 404) return
      if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== attachmentWireContentType) {
        throw new Error('无法加载广播附件缓存')
      }
      return unpackAttachmentWire(await response.blob())
    },
  })
}

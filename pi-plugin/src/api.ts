const token = document.querySelector<HTMLMetaElement>('meta[name="qask-token"]')!.content
const headers = { 'x-qask-token': token }
export const READ_TIMEOUT_MS = 12_000

export async function call(path: string, body: object = {}, signal?: AbortSignal) {
  const response = await fetch(path, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  return response.json()
}

export async function value<T = any>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const result = await call(path, body, signal)
  if (!result.ok) throw new Error(result.error?.message ?? '工作台请求失败')
  return result.value
}

export function pollWhileVisible<T>(intervalMs: number, read: (signal: AbortSignal) => Promise<T>,
  onValue: (value: T) => void, onError?: (error: unknown) => void): () => void {
  let active: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function pause(): void {
    clearTimeout(timer)
    active?.abort()
    active = undefined
  }

  async function poll(): Promise<void> {
    if (disposed || document.hidden || active) return
    clearTimeout(timer)
    const controller = active = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
    try {
      const result = await read(signal)
      if (!signal.aborted) onValue(result)
    } catch (error) {
      if (!controller.signal.aborted) onError?.(error)
    } finally {
      if (active === controller) {
        active = undefined
        timer = setTimeout(poll, intervalMs)
      }
    }
  }

  // Pi can remain visible beside the terminal while the user types there.
  function visibilityChanged(): void {
    if (document.hidden) pause()
    else void poll()
  }
  document.addEventListener('visibilitychange', visibilityChanged)
  void poll()
  return () => {
    disposed = true
    document.removeEventListener('visibilitychange', visibilityChanged)
    pause()
  }
}

export function request(method: string, body: object, signal?: AbortSignal) {
  return call('multipane/api/' + method, body, signal)
}

export async function core<T = any>(method: string, body?: object): Promise<T> {
  return value('multipane/api/' + method, body)
}

async function upload(sessionId: string, file: Blob & { name: string }, name?: string, signal?: AbortSignal, mediaType?: string) {
  const query = new URLSearchParams({ sessionId, name: name || file.name })
  const response = await fetch('api/attachment?' + query, {
    method: 'POST', headers: { ...headers, 'Content-Type': mediaType || file.type || 'application/octet-stream' }, body: file, signal,
  })
  return response.json()
}

export const fileUpload = {
  upload,
  uploadImage: (id: string, file: Blob & { name: string }, media: string, name?: string, signal?: AbortSignal) =>
    upload(id, file, name, signal, media),
}

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createNativeProjectWindows, createNativeWebWindow, supportsNativeWindow } from './native-web-window.js'
import { mapPiHostError } from './host-errors.js'
import { readPiAppearance } from './pi-appearance.js'
import { createHost, type PiWorkbenchRoute } from './host.js'
import { attachmentWireContentType, createBrowserStorage, MAX_ATTACHMENT_WIRE_BYTES } from './browser-storage.js'
import { packAttachmentWire, unpackAttachmentWire } from './browser-storage-wire.js'
import { MAX_PI_ATTACHMENT_BYTES, type NativeBroadcastFiles } from './native-broadcast.js'
import { filterSessionSkills, listSessionFileReferences } from './session-catalogs.js'
import { readSessionChanges } from './session-changes.js'
import { isTranscriptEvent, type PiPrompt, type PiRuntimeOptions, type PiSelection, type WorkbenchEvent } from './pi-runtime.js'
import type { PiLiveConnection } from './pi-live.js'
export { runPiWorkbench } from './native-workbench.js'
export { createPiLiveBridge } from './pi-live.js'
export { piTeamToolDefinitions } from './pi-team.js'
export { piThemeRoles } from './theme.js'

const web = join(dirname(fileURLToPath(import.meta.url)), 'web')
const assets = new Map([
  ['app.js', 'text/javascript; charset=utf-8'],
  ['app.css', 'text/css; charset=utf-8'],
  ['icon.svg', 'image/svg+xml'],
])

async function readBody(request: IncomingMessage, limit: number) {
  let size = 0
  const chunks: Buffer[] = []
  const body: AsyncIterable<Buffer> = request
  for await (const chunk of body) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('请求内容超出大小限制'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function objectBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const bytes = await readBody(request, 1024 * 1024)
  const value: unknown = JSON.parse(bytes.toString())
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要 JSON 对象')
  return value as Record<string, unknown>
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

function isPiSelection(value: unknown): value is PiSelection {
  return value !== null && typeof value === 'object' &&
    'provider' in value && typeof value.provider === 'string' &&
    'model' in value && typeof value.model === 'string' &&
    (!('reasoningEffort' in value) || typeof value.reasoningEffort === 'string')
}

function textContent(events: WorkbenchEvent[]) {
  return events.flatMap(event => {
    if (!isTranscriptEvent(event)) return []
    const { type, data, seq } = event
    const blocks = data.message?.content ?? []
    const text = (Array.isArray(blocks) ? blocks : [{ type: 'text', text: blocks }])
      .map((block) => block.type === 'text' ? block.text :
        ['file', 'image'].includes(block.type) ? '[' + (block.attachment?.name ?? '附件') + ']' :
        block.type === 'tool-call' ? '调用 ' + (block.name ?? '工具') : '')
      .filter(Boolean).join('\n')
    return text ? [{ seq, role: type.split('/')[0], text }] : []
  })
}

type StartWorkbenchOptions = Partial<Pick<PiRuntimeOptions, 'agentDir' | 'dataDir'>> & {
  host?: string
  port?: number
  getTheme?: () => Parameters<typeof readPiAppearance>[0]
}

export async function startWorkbench({
  host = 'pi', port = 0, dataDir = join(homedir(), '.qask-workbench', 'pi'), agentDir, getTheme,
}: StartWorkbenchOptions = {}) {
  if (host !== 'pi') throw new Error('未知工作台宿主')
  function appearance() {
    try { return readPiAppearance(getTheme?.()) } catch { return null }
  }
  const secret = randomBytes(32).toString('base64url')
  const mount = '/w/' + randomBytes(24).toString('base64url') + '/'
  const configuredDataDir = resolve(dataDir)
  await mkdir(configuredDataDir, { recursive: true, mode: 0o700 })
  const canonicalDataDir = await realpath(configuredDataDir)
  const browserStorage = createBrowserStorage(canonicalDataDir)
  const webWindow = createNativeWebWindow(canonicalDataDir)
  const handlers = new Map<string, PiWorkbenchRoute['handler']>()
  const workbench = await createHost({ dataDir: canonicalDataDir, agentDir }, ({ path, handler }) => {
    handlers.set(path, handler)
    return () => handlers.delete(path)
  })
  const { runtime } = workbench
  const index = (await readFile(join(web, 'index.html'), 'utf8')).replace('__WORKBENCH_TOKEN__', secret)
    .replace('__QASK_NATIVE_WEB__', String(supportsNativeWindow()))
  let origin = ''
  let expectedHost = ''
  const server = createServer((request, response) => {
    void workbench.scope(async () => {
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Referrer-Policy', 'no-referrer')
      const url = new URL(request.url ?? '/', origin)
      const path = url.pathname.slice(mount.length)
      if (request.headers.host !== expectedHost || !url.pathname.startsWith(mount)) {
        json(response, 404, { ok: false })
        return
      }
      const isApi = path.startsWith('api/') || path.startsWith('multipane/api/')
      if (request.method === 'GET' && !isApi) {
        if (path === '') {
          const sources = "'self' " + origin
          response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; script-src " + sources + '; style-src ' + sources +
              " 'unsafe-inline'; connect-src " + sources + "; img-src " + sources + " blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          }).end(index.replace('__QASK_APPEARANCE__', encodeURIComponent(JSON.stringify(appearance()))))
          return
        }
        if (assets.has(path)) {
          response.writeHead(200, { 'Content-Type': assets.get(path) }).end(await readFile(join(web, path)))
          return
        }
      }
      if (!isApi || request.method !== 'POST' || request.headers['x-qask-token'] !== secret ||
          (request.headers.origin && request.headers.origin !== origin)) {
        json(response, 403, { ok: false, error: { code: 'forbidden', message: '请求未获授权' } })
        return
      }
      if (path.startsWith('multipane/api/')) {
        const handler = handlers.get('/multipane/api')
        if (!handler) {
          json(response, 404, { ok: false, error: { code: 'not-found', message: '未知操作' } })
          return
        }
        request.url = '/' + path
        await handler(request, response)
        return
      }
      if (path === 'api/attachment') {
        const sessionId = url.searchParams.get('sessionId')
        if (sessionId === null) throw new Error('无效的会话、消息或附件 ID')
        if (!runtime.get(sessionId)) runtime.observe(sessionId)
        const bytes = await readBody(request, MAX_PI_ATTACHMENT_BYTES)
        const receipt = await runtime.storeAttachment(sessionId, { name: url.searchParams.get('name') || '附件',
          mimeType: request.headers['content-type'] || 'application/octet-stream', bytes })
        json(response, 200, { ok: true, value: { receiptId: receipt.id } })
        return
      }
      if (path === 'api/browser/attachments') {
        const cacheId = url.searchParams.get('cacheId') ?? ''
        if (request.headers['content-type'] === attachmentWireContentType) {
          const data = await readBody(request, MAX_ATTACHMENT_WIRE_BYTES)
          await browserStorage.saveAttachments(cacheId, data)
          json(response, 200, { ok: true })
        } else {
          const data = await browserStorage.loadAttachments(cacheId)
          if (data) response.writeHead(200, { 'Content-Type': attachmentWireContentType }).end(data)
          else response.writeHead(404).end()
        }
        return
      }
      const payload = await objectBody(request)
      const id = typeof payload.sessionId === 'string' ? payload.sessionId : ''
      const requireEditableSession = () => {
        if (runtime.observe(id).header.origin === 'subagent') throw new Error('请通过所属团队向子会话发送消息或切换模型')
      }
      let value: unknown
      switch (path) {
        case 'api/appearance': value = appearance(); break
        case 'api/web/open': await webWindow.open(); value = true; break
        case 'api/browser/preferences': {
          if (payload.key === undefined) value = await browserStorage.readPreferences()
          else await browserStorage.writePreference(payload.key, payload.value)
          break
        }
        case 'api/models': value = await runtime.models(id || undefined); break
        case 'api/sessions': value = runtime.listSessions(); break
        case 'api/approval/list':
          const requests = workbench.approvals.list()
          value = requests
          if (requests.length) {
            const names = new Map(runtime.listSessions().map(({ id, title }) => [id, title]))
            value = requests.map((request) => ({ ...request, sessionTitle: names.get(request.sessionId) }))
          }
          break
        case 'api/approval/decide':
          if (typeof payload.id !== 'string' || typeof payload.approved !== 'boolean' ||
            !workbench.approvals.decide(payload.id, payload.approved)) {
            throw new Error('这条审批已失效或已经处理')
          }
          value = true
          break
        case 'api/session/create': {
          if (typeof payload.cwd !== 'string') throw new Error('请选择目录')
          const cwd = await realpath(payload.cwd)
          if (!(await stat(cwd)).isDirectory()) throw new Error('请选择目录')
          const created = await runtime.create({ sessionId: randomUUID(), meta: { cwd }, agentOptions: {} })
          value = { sessionId: created.agent.session.header.id }
          break
        }
        case 'api/session/get': {
          const { events, ...session } = runtime.readConversation(id, payload.historyRevision)
          value = events ? { ...session, events: textContent(events) } : session
          break
        }
        case 'api/session/changes':
          value = await readSessionChanges(runtime.sessionDirectory(id))
          break
        case 'api/session/files': {
          if (typeof payload.query !== 'string') throw new Error('需要文件搜索词')
          const controller = new AbortController()
          const abort = () => controller.abort()
          response.once('close', abort)
          try {
            value = await listSessionFileReferences(runtime.sessionDirectory(id), payload.query,
              AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]))
          } finally {
            response.off('close', abort)
          }
          break
        }
        case 'api/session/skills':
          if (typeof payload.query !== 'string' || payload.query.length > 64) throw new Error('技能搜索词无效')
          value = { skills: filterSessionSkills(await runtime.sessionSkillReferences(id), payload.query) }
          break
        case 'api/session/archive':
          if (typeof payload.archived !== 'boolean') throw new Error('需要归档状态')
          await workbench.setSessionArchived(id, payload.archived)
          value = { archived: payload.archived }
          break
        case 'api/session/model': {
          requireEditableSession()
          const selection = payload.selection
          if (!isPiSelection(selection)) throw new Error('需要有效的模型选择')
          await runtime.requireSessionModel(selection, id)
          const { agent, error } = await runtime.resolveAgent(id)
          if (!agent) throw new Error(error?.message || '会话不可用')
          await agent.model.select(selection)
          await runtime.flush(agent.session)
          break
        }
        case 'api/session/send': {
          requireEditableSession()
          const receipts: unknown[] = Array.isArray(payload.receipts) ? payload.receipts : []
          const content: PiPrompt['content'] = receipts.map(receiptId => {
            if (typeof receiptId !== 'string') throw new Error('不支持此消息内容')
            return { type: 'file', receiptId }
          })
          if (typeof payload.text === 'string' && payload.text) content.push({ type: 'text', text: payload.text })
          value = await workbench.withSessionWorktree(id, () => runtime.prompt({
            sessionId: id, requestId: randomUUID(), mode: payload.mode === 'steer' ? 'steer' : 'queue', content }))
          break
        }
        case 'api/session/stop':
          workbench.approvals.cancelSession(id)
          value = await runtime.stop(id)
          break
        case 'api/session/cancel':
          requireEditableSession()
          value = await runtime.cancel(id, typeof payload.itemId === 'string' ? payload.itemId : '')
          break
        default: json(response, 404, { ok: false, error: { code: 'not-found', message: '未知操作' } }); return
      }
      json(response, 200, { ok: true, value })
    }).catch((error) => {
      if (response.destroyed) return
      if (response.headersSent) response.destroy()
      else {
        const known = mapPiHostError(error)
        if (known) json(response, known.status, {ok: false, error: {code: known.code, message: known.message}})
        else json(response, error.status ?? 400, { ok: false, error: { code: 'workbench-error', message: String(error.message ?? error) } })
      }
    })
  })
  try {
    await new Promise<void>((done, fail) => {
      server.once('error', fail)
      server.listen(port, '127.0.0.1', done)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('无法获取 Pi 工作台的监听地址')
    expectedHost = '127.0.0.1:' + address.port
    origin = 'http://' + expectedHost
  } catch (error) {
    await workbench.close()
    throw error
  }
  const projectWindows = createNativeProjectWindows(origin + mount)
  const upload: NativeBroadcastFiles['upload']['upload'] = async (sessionId, file, name, signal) => {
    signal?.throwIfAborted()
    if (!file.size || file.size > MAX_PI_ATTACHMENT_BYTES) throw new Error('附件须为非空文件，每个附件最多 20 MiB。')
    const bytes = new Uint8Array(await file.arrayBuffer())
    signal?.throwIfAborted()
    const receipt = await workbench.scope(() => runtime.storeAttachment(sessionId,
      {name: name || file.name, mimeType: file.type || attachmentWireContentType, bytes}))
    return {ok: true, value: {receiptId: receipt.id}}
  }
  const broadcastFiles: NativeBroadcastFiles = {
    upload: {upload, uploadImage: (id, file, _media, name, signal) => upload(id, file, name, signal)},
    cache: {
      async save(id, files) {
        await browserStorage.saveAttachments(id, Buffer.from(await packAttachmentWire(files).arrayBuffer()))
      },
      async load(id) {
        const data = await browserStorage.loadAttachments(id)
        if (data) return unpackAttachmentWire(new Blob([new Uint8Array(data)]))
      },
    },
  }
  return {
    url: origin + mount,
    broadcastFiles,
    canOpenProject: supportsNativeWindow(),
    openProject: projectWindows.open,
    openWeb: webWindow.open,
    async request<T>(method: string, payload: object = {}, signal?: AbortSignal): Promise<T> {
      if (!/^(?:comparison(?:\.[A-Za-z]+)+|native\.session\.delete(?:\.preview)?|api(?:\/[a-z]+)+)$/.test(method)) throw new Error('未知工作台操作')
      const path = method.startsWith('api/') ? method : 'multipane/api/' + method
      const response = await fetch(origin + mount + path, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', 'x-qask-token': secret },
        body: JSON.stringify(payload),
      })
      const result = await response.json() as {ok: boolean; value: T; error?: {code?: string; message: string}}
      if (!response.ok || !result.ok) throw Object.assign(new Error(result.error?.message || '无法读取工作台'), {
        code: result.error?.code, status: response.status,
      })
      return result.value
    },
    importSession: (file: string, cwd: string, leafId?: string) => workbench.scope(() => runtime.importSession(file, cwd, leafId)),
    attachLiveSession: (source: PiLiveConnection) => workbench.scope(() => runtime.attachLiveSession(source)),
    detachLiveSession: (id: string) => workbench.scope(() => runtime.detachLiveSession(id)),
    executeLiveTool: workbench.executeLiveTool,
    liveSystemContext: workbench.liveSystemContext,
    async close() {
      await Promise.all([webWindow.close(), projectWindows.close()])
      await new Promise<void>((done) => server.close(() => done()))
      await workbench.close()
    },
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const options = JSON.parse(process.env.QASK_WORKBENCH_START ?? '{}')
  const instance = await startWorkbench(options)
  process.stdout.write(JSON.stringify({ url: instance.url }) + '\n')
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void instance.close() })
}

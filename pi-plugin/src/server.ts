import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readFile, realpath, stat } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHost } from './host.js'
import { attachmentWireContentType, createBrowserStorage, MAX_ATTACHMENT_WIRE_BYTES } from './browser-storage.js'
import { filterSessionSkills, listSessionFileReferences } from './session-catalogs.js'
import { readSessionChanges } from './session-changes.js'
export { createPiLiveBridge } from './pi-live.js'
export { piTeamToolDefinitions } from './pi-team.js'
export { piThemeRoles } from './theme.js'

const web = join(dirname(fileURLToPath(import.meta.url)), 'web')
const assets = new Map([
  ['app.js', 'text/javascript; charset=utf-8'],
  ['app.css', 'text/css; charset=utf-8'],
  ['icon.svg', 'image/svg+xml'],
])
const fileLimit = 20 * 1024 * 1024

async function readBody(request, limit) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('请求内容超出大小限制'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function objectBody(request) {
  const bytes = await readBody(request, 1024 * 1024)
  const value = JSON.parse(bytes.toString())
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要 JSON 对象')
  return value
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

function textContent(events) {
  return events.flatMap(({ type, data, surfaceOp, seq }) => {
    if (!['user/message', 'assistant/message', 'tool/result'].includes(type) || surfaceOp !== 'append') return []
    const blocks = data.message?.content ?? []
    const text = (Array.isArray(blocks) ? blocks : [{ type: 'text', text: blocks }])
      .map((block) => block.type === 'text' ? block.text :
        ['file', 'image'].includes(block.type) ? '[' + (block.attachment?.name ?? '附件') + ']' :
        block.type === 'tool-call' ? '调用 ' + (block.name ?? '工具') : '')
      .filter(Boolean).join('\n')
    return text ? [{ seq, role: type.split('/')[0], text }] : []
  })
}

export async function startWorkbench({
  host = 'pi', port = 0, dataDir = join(homedir(), '.qask-workbench', 'pi'), agentDir,
} = {}) {
  if (host !== 'pi') throw new Error('未知工作台宿主')
  const secret = randomBytes(32).toString('base64url')
  const mount = '/w/' + randomBytes(24).toString('base64url') + '/'
  const browserStorage = createBrowserStorage(resolve(dataDir))
  const handlers = new Map()
  const workbench = await createHost({ dataDir: resolve(dataDir), agentDir }, ({ path, handler }) => {
    handlers.set(path, handler)
    return () => handlers.delete(path)
  })
  const { runtime } = workbench
  const index = (await readFile(join(web, 'index.html'), 'utf8')).replace('__WORKBENCH_TOKEN__', secret)
  let origin
  let expectedHost
  const server = createServer((request, response) => {
    void workbench.scope(async () => {
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Referrer-Policy', 'no-referrer')
      const url = new URL(request.url, origin)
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
          }).end(index)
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
        request.url = '/' + path
        await handlers.get('/multipane/api')(request, response)
        return
      }
      if (path === 'api/attachment') {
        const sessionId = url.searchParams.get('sessionId')
        if (!runtime.get(sessionId)) runtime.observe(sessionId)
        const bytes = await readBody(request, fileLimit)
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
      let value
      switch (path) {
        case 'api/browser/preferences': {
          if (payload.key === undefined) value = await browserStorage.readPreferences()
          else await browserStorage.writePreference(payload.key, payload.value)
          break
        }
        case 'api/models': value = await runtime.models(id || undefined); break
        case 'api/sessions': value = runtime.listSessions(); break
        case 'api/approval/list':
          value = workbench.approvals.list()
          if (value.length) {
            const names = new Map(runtime.listSessions().map(({ id, title }) => [id, title]))
            value = value.map((request) => ({ ...request, sessionTitle: names.get(request.sessionId) }))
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
          const cwd = await realpath(payload.cwd)
          if (!(await stat(cwd)).isDirectory()) throw new Error('请选择目录')
          const created = await runtime.create({ sessionId: randomUUID(), meta: { cwd }, agentOptions: {} })
          value = { sessionId: created.agent.session.header.id }
          break
        }
        case 'api/session/get': {
          const observation = runtime.observe(id)
          const agent = runtime.get(id)
          value = { events: textContent(observation.events), streaming: agent?.liveReply ?? '',
            model: agent?.model.current() ?? observation.projections.values.modelSelection?.next,
            status: agent?.status ?? 'idle', queue: [...(agent?.inbox?.nextTurn ?? []), ...(agent?.inbox?.nextStep ?? [])],
            connection: runtime.connectionState(id), teamMember: observation.header.origin === 'subagent',
            archived: runtime.sessionArchived(id) }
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
          await runtime.requireSessionModel(payload.selection, id)
          const { agent, error } = await runtime.resolveAgent(id)
          if (!agent) throw new Error(error?.message || '会话不可用')
          await agent.model.select(payload.selection)
          await runtime.flush(agent.session)
          break
        }
        case 'api/session/send':
          requireEditableSession()
          value = await workbench.withSessionWorktree(id, () => runtime.prompt({
            sessionId: id, requestId: randomUUID(), mode: payload.mode === 'steer' ? 'steer' : 'queue',
            content: [...(Array.isArray(payload.receipts) ? payload.receipts : []).map((receiptId) => ({ type: 'file', receiptId })),
              ...(typeof payload.text === 'string' && payload.text ? [{ type: 'text', text: payload.text }] : [])] }))
          break
        case 'api/session/stop':
          workbench.approvals.cancelSession(id)
          value = await runtime.stop(id)
          break
        case 'api/session/cancel':
          requireEditableSession()
          value = await runtime.cancel(id, payload.itemId)
          break
        default: json(response, 404, { ok: false, error: { code: 'not-found', message: '未知操作' } }); return
      }
      json(response, 200, { ok: true, value })
    }).catch((error) => {
      if (response.destroyed) return
      if (response.headersSent) response.destroy()
      else json(response, error.status ?? 400, { ok: false, error: { code: 'workbench-error', message: String(error.message ?? error) } })
    })
  })
  try {
    await new Promise((done, fail) => {
      server.once('error', fail)
      server.listen(port, '127.0.0.1', done)
    })
  } catch (error) {
    await workbench.close()
    throw error
  }
  expectedHost = '127.0.0.1:' + server.address().port
  origin = 'http://' + expectedHost
  return {
    url: origin + mount,
    importSession: (file, cwd, leafId) => workbench.scope(() => runtime.importSession(file, cwd, leafId)),
    attachLiveSession: (source) => workbench.scope(() => runtime.attachLiveSession(source)),
    detachLiveSession: (id) => workbench.scope(() => runtime.detachLiveSession(id)),
    executeLiveTool: workbench.executeLiveTool,
    liveSystemContext: workbench.liveSystemContext,
    async close() {
      await new Promise((done) => server.close(done))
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

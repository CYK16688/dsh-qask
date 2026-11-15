import { createComparisonHandlers } from '../../workbench-core/src/api.js'
/**
 * dsh-multipane · host 半（M2 / M3）
 *
 * 职责：窗格状态的唯一权威 + 所有"会改状态"的动作（建会话 / 建 worktree / 广播投递）。
 * client 只渲染，通过 `POST <API_PREFIX>/<method>` 读状态与发起动作。
 *
 * 宿主 API 全部来自 docs/ 已证实的调用点：
 *   建会话   ctx.get('agents').create({ sessionId, meta: { cwd }, agentOptions: { provider, model } })
 *   取 agent ctx.sessionController.resolveAgent(sessionId) → { agent } | { error }（冷会话会 resume）
 *   投递     ctx.sessionController.prompt(request, signal) + await ctx.sessions.flush(agent.session)
 *   路由     ctx.webServer.register({ kind: 'prefix', path, handler }) 返回 disposer
 *   鉴权     ctx.connection.requestRejection(req) === undefined 表示放行
 *
 * 四条纪律：
 *   1. 建会话绝不给 origin / parentSession / parentAgent / seed（否则被主列表隐藏或被 subagent 路由接管）；
 *   2. 每个会话一把投递锁，防止重复提交，与 DSH 正在执行的轮次独立；
 *   3. 投递结果只确认 DSH 已接收或仍在原生队列，`timeout` 表示未确认；
 *   4. 删 pane 只解绑、绝不删 worktree（用户数据安全优先）。
 */

import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  nextPaneTitle,
  readPanes,
  updatePanes,
  type LayoutPresetId,
  type PaneModel,
  type PaneRecord,
  type PaneWorktree,
} from './store.js'
import { PRESETS } from './layout-ui.js'
import { createWorktree, discardNewWorktree, listWorktrees } from './worktree.js'
import { ComparisonService, ComparisonError } from './comparison.js'
import { registerComparisonTools } from './comparison-tools.js'
import { createNativeSessionDeletion, NativeSessionDeleteError } from './session-delete-native.js'
import { createSessionDeletion } from './session-deletion.js'
import { contentText, readBroadcastProgress, readNativeWorktreeDiff, worktreeBaseline, worktreeRoot,
  type BroadcastAttachment, type BroadcastBatch, type BroadcastExecution, type BroadcastResults,
  type BroadcastResultTarget, type BroadcastTarget, type NativeWorkspaceChanges, type PersistedEvent,
} from './broadcast-results.js'


/** `layout.set` → 记住这个 hub 的布局预设（写进 panes 文件，跟会话一起持久化）。 */
async function setLayout(ctx: MultipaneHostContext, payload: Record<string, unknown>) {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const preset = requireString(payload, 'preset')
  const known = PRESETS.some((item) => item.id === preset)
  if (!known) {
    throw new MultipaneError('bad-request', 'unknown layout preset "' + preset + '"')
  }
  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  return updatePanes(workspace, hubSessionId, (file) => {
    file.layout = { preset: preset as LayoutPresetId, paneCount: file.panes.length }
    return { layout: file.layout }
  })
}


export const name = 'dsh-multipane'

/** cordis 等这些服务 live 之后再调 apply()。 */
export const inject = ['webServer', 'sessions', 'connection', 'agents', 'sessionController', 'workingDirectory', 'sessionPersistence', 'loader']

/** 路由前缀（prefix 路由匹配它本身及其下所有子路径）。 */
const API_PREFIX = '/multipane/api'

/** 单格投递的确认上限；超时只代表未确认（timeout），不代表失败。 */
const TURN_TIMEOUT_MS = 15000

/** JSON 请求体上限（与 dsh-better-sidebar 的 readJsonBody 同量级）。 */
const MAX_BODY_BYTES = 1 << 20
const MAX_ATTACHMENTS = 16
const UPLOAD_RECEIPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

export type BroadcastMode = 'queue' | 'steer'
export type PaneTurnStatus = 'sent' | 'queued' | 'steered' | 'timeout' | 'error' | 'pending' | 'skipped' | 'cancelled'

export interface PaneTurnResult {
  paneId: string
  sessionId: string
  status: PaneTurnStatus
  at: string
  note?: string
}

export interface SessionFace {
  header: { cwd?: string; id?: string }
  snapshotEvents?(): PersistedEvent[]
}

interface InboxMessage { id?: string; source?: { rpcId?: string } }

export interface AgentFace {
  session: SessionFace
  status?: string
  inbox?: { nextTurn: readonly InboxMessage[]; nextStep: readonly InboxMessage[] }
  model?: { select(selection: PaneModel): void }
  followup(message: unknown): void
  steer?(message: unknown): void
}

type AgentResolution = { agent?: AgentFace; error?: { message?: string } } | undefined

export interface MultipaneHostContext {
  inject?(services: string[], callback: (scope: any) => unknown): unknown
  webServer: {
    register(route: {
      kind: 'exact' | 'prefix'
      path: string
      handler: (req: any, res: any) => void | Promise<void>
    }): () => void
  }
  sessions: {
    get?(id: string): SessionFace | undefined
    flush(session: unknown): Promise<unknown> | unknown
  }
  connection: {
    requestRejection(request: { headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined
  }
  sessionController?: SessionControllerService
  agents?: { create(options: unknown): Promise<{ agent: AgentFace; dispose(): Promise<void> }> }
  effect(callback: () => void | (() => void), label?: string): unknown
  on?(name: 'session/event', callback: (session: SessionFace, event: PersistedEvent) => void | Promise<void>): unknown
  get?(service: string): any
}
// ---------------------------------------------------------------------------
// 线协议工具（照 dsh-better-sidebar/src/wire.ts 的信封与写法）
// ---------------------------------------------------------------------------

/** 机器可读的错误码。 */
type MultipaneErrorCode =
  | 'bad-request'
  | 'not-found'
  | 'forbidden'
  | 'method-error'
  | 'too-large'
  | 'unavailable'
  | 'busy'
  | 'session-error'
  | 'worktree-error'
  | 'internal'

/** 一个 API 失败：带线上错误码与 HTTP 状态。 */
class MultipaneError extends Error {
  constructor(
    readonly code: MultipaneErrorCode,
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

/** 请求面（宿主 ServerRequest 的结构子集，body 可异步迭代）。 */
interface HttpRequestFace extends AsyncIterable<string | Uint8Array> {
  url?: string
  method?: string
  headers: Record<string, string[] | undefined>
}

/** 响应面（宿主 ServerResponse 的结构子集）。 */
interface HttpResponseFace {
  statusCode?: number
  headersSent?: boolean
  writeHead(status: number, headers?: Record<string, string>): void
  end(body?: string | Uint8Array): void
  destroy?(error?: Error): void
}

function writeJson(res: HttpResponseFace, status: number, body: unknown): void {
  if (res.headersSent === true) {
    res.destroy?.()
    return
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function writeOk(res: HttpResponseFace, value: unknown): void {
  writeJson(res, 200, { ok: true, value })
}

function writeError(res: HttpResponseFace, error: unknown): void {
  if (error instanceof NativeSessionDeleteError) {
    const status = error.code === 'not-found' ? 404 : error.code === 'unsupported' ? 503 : 409
    writeJson(res, status, { ok: false, error: { code: error.code, message: error.message } })
    return
  }
  if (error instanceof MultipaneError || error instanceof ComparisonError) {
    writeJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
    return
  }
  writeJson(res, 500, { ok: false, error: { code: 'internal', message: errorMessage(error) } })
}

/** 读 JSON 请求体（限长；空体 → {}；非法 JSON → bad-request）。 */
async function readJsonBody(
  req: HttpRequestFace,
  limit = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk)
    total += buffer.length
    if (total > limit) throw new MultipaneError('too-large', 'request body too large', 413)
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw new MultipaneError('bad-request', 'request body is not valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MultipaneError('bad-request', 'request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function requireString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MultipaneError('bad-request', 'missing or invalid "' + key + '"')
  }
  return value
}

function requireSessionId(payload: Record<string, unknown>, key: string): string {
  const value = requireString(payload, key)
  if (value === '.' || value === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(value)) {
    throw new MultipaneError('bad-request', 'invalid "' + key + '"')
  }
  return value
}

function optionalString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') {
    throw new MultipaneError('bad-request', '"' + key + '" must be a string')
  }
  return value
}

function optionalStringArray(payload: Record<string, unknown>, key: string): string[] | undefined {
  const value = payload[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new MultipaneError('bad-request', '"' + key + '" must be an array of strings')
  }
  return value as string[]
}

function readAttachmentReceipts(payload: Record<string, unknown>): Map<string, string[] | null> | undefined {
  const value = payload.attachmentReceipts
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new MultipaneError('bad-request', '"attachmentReceipts" must be an object keyed by pane ID')
  }
  const receipts = new Map<string, string[] | null>()
  for (const [paneId, ids] of Object.entries(value)) {
    const valid = Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_ATTACHMENTS &&
      ids.every((id) => typeof id === 'string' && UPLOAD_RECEIPT_ID.test(id)) && new Set(ids).size === ids.length
    receipts.set(paneId, valid ? ids : null)
  }
  return receipts
}

function readBroadcastAttachments(payload: Record<string, unknown>): BroadcastAttachment[] | undefined {
  const value = payload.attachments
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS || !value.every((file) => file &&
    typeof file.name === 'string' && file.name.length <= 1024 && typeof file.type === 'string' &&
    file.type.length <= 256 && Number.isSafeInteger(file.size) && file.size >= 0)) {
    throw new MultipaneError('bad-request', 'invalid broadcast attachments')
  }
  return value.map(({ name, type, size }) => ({ name, type, size }))
}

// ---------------------------------------------------------------------------
// 消息构造
// ---------------------------------------------------------------------------

/** 文本 user message 的本地结构形状（与 createUserMessage 的产物同构）。 */
export interface UserTextMessage {
  id: string
  role: 'user'
  content: Array<{ type: 'text'; text: string }>
  source: { kind: 'user' }
}

/** Message shape accepted by the native Agent methods on hosts without prompt admission. */
function buildUserMessage(text: string, requestId: string): UserTextMessage {
  return {
    id: 'msg-' + requestId,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

// ---------------------------------------------------------------------------
// 服务访问
// ---------------------------------------------------------------------------

type AgentsService = { create(options: unknown): Promise<{ agent: AgentFace; dispose(): Promise<void> }> }
type PromptContent = { type: 'text'; text: string } | { type: 'file'; receiptId: string }
type SessionControllerService = {
  resolveAgent(sessionId: string): Promise<AgentResolution>
  modelCatalog?(): Promise<{ groups: Array<{ id: string; models: Array<{ id: string; name?: string }> }> }>
  prompt?(request: { sessionId: string; requestId: string; mode: BroadcastMode; content: PromptContent[] },
    signal: AbortSignal): Promise<{ accepted: boolean }>
}

function agentsOf(ctx: MultipaneHostContext): AgentsService {
  const service = ctx.agents ?? ctx.get?.('agents')
  if (service?.create === undefined) {
    throw new MultipaneError('unavailable', 'the agents service is unavailable', 503)
  }
  return service as AgentsService
}

function sessionControllerOf(ctx: MultipaneHostContext): SessionControllerService {
  const service = ctx.sessionController ?? ctx.get?.('sessionController')
  if (service?.resolveAgent === undefined) {
    throw new MultipaneError('unavailable', 'the sessionController service is unavailable', 503)
  }
  return service as SessionControllerService
}

function committedCwd(ctx: MultipaneHostContext, session: SessionFace | undefined): string | undefined {
  if (session === undefined) return undefined
  try {
    const current: unknown = ctx.get?.('workingDirectory')?.get?.(session)
    return typeof current === 'string' && isAbsolute(current) ? current : undefined
  } catch {
    return undefined
  }
}

/** Hub resolution can fall back to the original directory when its live projection is unavailable. */
function cwdFrom(ctx: MultipaneHostContext, session: SessionFace | undefined): string | undefined {
  const headerCwd = session?.header?.cwd
  return committedCwd(ctx, session) ?? (typeof headerCwd === 'string' && headerCwd !== '' ? headerCwd : undefined)
}

/**
 * 解析 hub 会话的工作区（本插件所有动作的落盘根）。
 *
 * 顺序：① `sessions.get`（同步、不唤醒）；② `resolveAgent`（冷会话会被 resume）。
 * 都拿不到 cwd 就拒绝 —— 绝不采用 client 传入的路径，"工作区"不能由客户端随便指定。
 */
async function resolveHubWorkspace(ctx: MultipaneHostContext, hubSessionId: string): Promise<string> {
  const direct = cwdFrom(ctx, ctx.sessions.get?.(hubSessionId))
  if (direct !== undefined) return requireDirectory(direct, 'hub working directory')

  const outcome = await waitFor(sessionControllerOf(ctx).resolveAgent(hubSessionId), turnTimeoutMs())
  if (outcome === timedOut) {
    throw new MultipaneError('unavailable', 'timed out resolving hub session "' + hubSessionId + '"', 503)
  }
  if (outcome?.error !== undefined) {
    throw new MultipaneError(
      'session-error',
      'cannot resolve hub session "' + hubSessionId + '": ' + (outcome.error.message ?? 'unknown error'),
      404,
    )
  }
  const fromAgent = cwdFrom(ctx, outcome?.agent?.session)
  if (fromAgent !== undefined) return requireDirectory(fromAgent, 'hub working directory')
  throw new MultipaneError('not-found', 'hub session "' + hubSessionId + '" has no working directory', 404)
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** cwd 必须是绝对路径且真实存在（建会话前的硬校验）。 */
async function requireDirectory(path: string, label: string): Promise<string> {
  if (typeof path !== 'string' || path.trim() === '') {
    throw new MultipaneError('bad-request', label + ' is required')
  }
  if (!isAbsolute(path)) {
    throw new MultipaneError('bad-request', label + ' must be an absolute path: ' + path)
  }
  if (!(await isDirectory(path))) {
    throw new MultipaneError('bad-request', label + ' does not exist or is not a directory: ' + path)
  }
  return realpath(path)
}

// ---------------------------------------------------------------------------
// 业务：state / pane.add / pane.remove / turn / worktree.list
// ---------------------------------------------------------------------------

type PaneState = PaneRecord & { cwd?: string; worktreeStatus?: 'unavailable' }

async function readPaneState(ctx: MultipaneHostContext, workspace: string, pane: PaneRecord): Promise<PaneState> {
  if (pane.kind === 'web') return pane
  const liveCwd = committedCwd(ctx, ctx.sessions.get?.(pane.sessionId))
  const path = liveCwd ?? pane.worktree?.path
  if (!path) return pane
  const directory = await isDirectory(path) ? await realpath(path).catch(() => undefined) : undefined
  if (directory === undefined) return { ...pane, cwd: path, worktreeStatus: 'unavailable' }
  if (liveCwd === undefined) return pane
  if (directory === workspace) return { ...pane, cwd: directory, worktree: null }
  const worktree = pane.worktree?.path === directory ? pane.worktree
    : await existingWorktree(pane.worktree?.repoRoot ?? workspace, directory, false)
  return { ...pane, cwd: directory, worktree }
}

function readPaneStates(ctx: MultipaneHostContext, workspace: string, panes: PaneRecord[]): Promise<PaneState[]> {
  return Promise.all(panes.map((pane) => readPaneState(ctx, workspace, pane)))
}

/** `state` includes the current DSH directory without resuming cold sessions. */
async function readState(ctx: MultipaneHostContext, payload: Record<string, unknown>) {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  const panes = await readPanes(workspace, hubSessionId)
  const currentPanes = await readPaneStates(ctx, workspace, panes.panes)
  const { broadcasts, ...state } = panes
  return { workspace, panes: { ...state, panes: currentPanes } }
}

function readPaneModel(raw: unknown, label = 'model'): PaneModel | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MultipaneError('bad-request', label + ' must be an object or null')
  }
  const record = raw as Record<string, unknown>
  const provider = record.provider
  const model = record.model
  if (typeof provider !== 'string' || provider.trim() === '' || typeof model !== 'string' || model.trim() === '') {
    throw new MultipaneError('bad-request', label + ' needs string fields "provider" and "model"')
  }
  return { provider: provider.trim(), model: model.trim() }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function makeWorktree(repoRoot: string, id: string): Promise<PaneWorktree> {
  try {
    const made = await createWorktree(repoRoot, id)
    return { ...made, repoRoot }
  } catch (error) {
    throw new MultipaneError('worktree-error', 'git worktree add failed: ' + errorMessage(error))
  }
}

async function existingWorktree(repoRoot: string, path: string, required: boolean): Promise<PaneWorktree | null> {
  let entries
  try {
    entries = await listWorktrees(repoRoot)
  } catch (error) {
    if (!required) return null
    throw new MultipaneError('worktree-error', 'could not list worktrees: ' + errorMessage(error))
  }
  for (const entry of entries) {
    if (await realpath(entry.path).catch(() => undefined) === path) return { ...entry, path, repoRoot }
  }
  if (required) throw new MultipaneError('worktree-error', 'directory is not a worktree of this repository: ' + path)
  return null
}

function webAddress(value: string): string {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new MultipaneError('bad-request', 'a full HTTP or HTTPS web address is required')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') {
    throw new MultipaneError('bad-request', 'a full HTTP or HTTPS web address without credentials is required')
  }
  return url.href
}

interface ModelDefaults {
  currentSelection(): PaneModel & { reasoningEffort?: string }
}

interface ModelRegistry {
  listModels?(provider: string): Promise<readonly { id: string }[]>
  resolveCallConfig?(selection: PaneModel): Promise<unknown>
  resolveModelInfo?(provider: string, model: string): Promise<unknown>
}

async function validatePaneModel(ctx: MultipaneHostContext, selection: PaneModel | null): Promise<void> {
  if (selection === null) return
  const registry = ctx.get?.('llm') as ModelRegistry | undefined
  if (typeof registry?.listModels !== 'function' && typeof registry?.resolveCallConfig !== 'function' &&
      typeof registry?.resolveModelInfo !== 'function') {
    throw new MultipaneError('unavailable', '当前 DSH 无法校验指定模型。请将供应商和模型留空，使用默认模型。', 503)
  }

  const { provider, model } = selection
  async function check() {
    if (typeof registry?.listModels === 'function') {
      const models = await registry.listModels(provider)
      if (!models.some((entry) => entry.id === model)) throw new Error('该模型不在供应商的 DSH 模型列表中。')
    }
    if (typeof registry?.resolveCallConfig === 'function') await registry.resolveCallConfig({ provider, model })
    else if (typeof registry?.resolveModelInfo === 'function') await registry.resolveModelInfo(provider, model)
  }

  let result
  try {
    result = await waitFor(check(), turnTimeoutMs())
  } catch (error) {
    throw new MultipaneError('bad-request', `模型「${provider}/${model}」不可用。${errorMessage(error)}`)
  }
  if (result === timedOut) throw new MultipaneError('unavailable', '校验模型超时，请重试。', 503)
}

interface AgentPresets {
  resolve(): Promise<{ id: string }>
  mount(agentCtx: unknown, id: string): Promise<unknown>
}

async function sessionSettings(ctx: MultipaneHostContext, model: PaneModel | null) {
  // DSH also looks up agentPresets optionally because some profiles do not ship a preset registry.
  const presets = ctx.get?.('agentPresets') as AgentPresets | undefined
  const presetId = (await presets?.resolve())?.id
  const defaults = ctx.get?.('agentDefaultModel') as ModelDefaults | undefined
  const agentOptions = model ?? (defaults === undefined ? {} : {
    get provider() { return defaults.currentSelection().provider },
    get model() { return defaults.currentSelection().model },
    get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
  })
  const setup = presetId === undefined && model === null ? undefined : async (agentCtx: unknown, agent: AgentFace) => {
    if (presetId !== undefined) await presets?.mount(agentCtx, presetId)
    if (model !== null && agent.model !== undefined) {
      // Persist an explicit choice before the first turn so resuming the pane does not use the host default.
      agent.model.select(model)
      await ctx.sessions.flush(agent.session)
    }
  }
  return { presetId, agentOptions, setup }
}

/** `pane.add` → 建一个可见顶层会话（可选先建 worktree），落一条 PaneRecord。 */
async function addPane(ctx: MultipaneHostContext, payload: Record<string, unknown>): Promise<unknown> {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const title = optionalString(payload, 'title')
  const explicitCwd = optionalString(payload, 'cwd')
  const webUrl = optionalString(payload, 'url')
  const createTree = payload['worktree'] === true
  if (webUrl !== undefined && (createTree || explicitCwd !== undefined)) {
    throw new MultipaneError('bad-request', 'a web pane cannot have a working directory')
  }
  if (createTree && explicitCwd !== undefined) {
    throw new MultipaneError('bad-request', 'choose an existing directory or create a worktree')
  }

  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  const paneId = randomUUID()
  const url = webUrl === undefined ? undefined : webAddress(webUrl)
  const result = await updatePanes(workspace, hubSessionId, async (file) => {
    if (title !== undefined && file.panes.some((pane) => pane.title === title)) {
      throw new MultipaneError('bad-request', '已存在同名窗格，请使用其他标题。')
    }
    const paneTitle = title ?? nextPaneTitle(file.panes, url === undefined ? 'Pane' : 'Web')
    if (url !== undefined) {
      const pane: PaneRecord = {
        id: paneId, kind: 'web', sessionId: '', title: paneTitle,
        model: null, worktree: null, web: { url, partition: 'persist:multipane-' + paneId },
        lastTurnAt: null,
      }
      file.panes.push(pane)
      return { pane, panes: file.panes }
    }

    const rawSlot = payload['slotIndex']
    if (rawSlot !== undefined && (typeof rawSlot !== 'number' || !Number.isInteger(rawSlot) || rawSlot < 0 || rawSlot >= 8)) {
      throw new MultipaneError('bad-request', 'slotIndex must be an integer from 0 to 7')
    }
    const slots = Array.isArray(file.modelSlots) ? file.modelSlots : []
    const slot = typeof rawSlot === 'number' ? readPaneModel(slots[rawSlot], `slots[${rawSlot}]`) : null
    const model = slot ?? readPaneModel(payload['model'])
    await validatePaneModel(ctx, model)
    const agents = agentsOf(ctx)
    const settings = await sessionSettings(ctx, model)
    const cwd = explicitCwd === undefined ? workspace : await requireDirectory(explicitCwd, 'cwd')
    const repoRoot = createTree
      ? await requireDirectory(optionalString(payload, 'repoRoot') ?? workspace, 'repoRoot')
      : workspace
    const worktree = createTree ? await makeWorktree(repoRoot, paneId)
      : explicitCwd === undefined ? null : await existingWorktree(repoRoot, cwd, false)
    const sessionId = `session-${paneId}`
    let created
    try {
      created = await agents.create({
        sessionId,
        meta: {
          cwd: worktree?.path ?? cwd,
          ...(settings.presetId === undefined ? {} : { agentPreset: settings.presetId }),
        },
        agentOptions: settings.agentOptions,
        ...(settings.setup === undefined ? {} : { setup: settings.setup }),
      })
    } catch (error) {
      if (createTree && worktree !== null) await discardNewWorktree(repoRoot, worktree).catch(() => undefined)
      throw error
    }
    const pane: PaneRecord = {
      id: paneId,
      sessionId: created.agent.session.header.id ?? sessionId,
      title: paneTitle,
      model,
      worktree,
      createdAt: new Date().toISOString(),
      lastTurnAt: null,
    }
    file.panes.push(pane)
    return { pane, panes: file.panes }
  })
  return { ...result, panes: await readPaneStates(ctx, workspace, result.panes) }
}

/** `pane.remove` → 只解绑记录；worktree 留在磁盘上，清理是显式动作。 */
async function removePane(ctx: MultipaneHostContext, payload: Record<string, unknown>): Promise<unknown> {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const paneId = requireString(payload, 'paneId')
  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  const remaining = await updatePanes(workspace, hubSessionId, (file) => {
    const paneIndex = file.panes.findIndex((pane) => pane.id === paneId)
    if (paneIndex === -1) throw new MultipaneError('not-found', `pane "${paneId}" not found`, 404)
    file.panes.splice(paneIndex, 1)
    return file.panes
  })
  return { panes: await readPaneStates(ctx, workspace, remaining), note: 'worktree kept on disk; remove it explicitly if unwanted' }
}

const timedOut = Symbol('timed out')

async function waitFor<T>(promise: Promise<T>, ms: number): Promise<T | typeof timedOut> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof timedOut>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function deliverToPane(
  ctx: MultipaneHostContext, pane: PaneRecord, text: string, mode: BroadcastMode, active: Set<string>, receipts?: string[] | null,
  requestId: string = randomUUID(),
): Promise<PaneTurnResult> {
  const result = (status: PaneTurnStatus, note?: string): PaneTurnResult =>
    ({ paneId: pane.id, sessionId: pane.sessionId, status, at: String(Date.now()), note })
  if (pane.kind === 'web') return result('skipped', 'web pane has no DSH session')
  if (receipts === null) return result('error', 'valid attachment uploads are required for this pane')
  if (active.has(pane.sessionId)) return result('pending', '此会话还有一项请求在处理，请稍后重试')

  active.add(pane.sessionId)
  let unsettledAdmission: Promise<unknown> | undefined
  try {
    const deadline = Date.now() + turnTimeoutMs()
    const controller = sessionControllerOf(ctx)
    const outcome = await waitFor(controller.resolveAgent(pane.sessionId), deadline - Date.now())
    if (outcome === timedOut) return result('error', 'session resolution timed out before delivery')
    const agent = outcome?.agent
    if (agent === undefined) return result('error', outcome?.error?.message ?? 'session unavailable')
    let matches: (message: InboxMessage) => boolean
    if (controller.prompt !== undefined) {
      const content: PromptContent[] = (receipts ?? []).map((receiptId) => ({ type: 'file', receiptId }))
      if (text !== '') content.push({ type: 'text', text })
      const signal = new AbortController()
      const admission = controller.prompt({
        sessionId: pane.sessionId, requestId, mode, content,
      }, signal.signal)
      const accepted = await waitFor(admission, deadline - Date.now())
      if (accepted === timedOut) {
        // The Host may have started admission before it observed cancellation. Keep this
        // session locked until that outcome is known, so a retry cannot admit a duplicate.
        unsettledAdmission = admission
        signal.abort()
        return result('timeout', 'DSH 未确认接收消息')
      }
      if (accepted?.accepted !== true) return result('error', 'DSH 拒绝接收消息')
      matches = (message) => message.source?.rpcId === requestId
    } else {
      if (receipts !== undefined) return result('error', '当前 DSH 版本无法投递附件')
      // Older hosts expose the native Agent methods without the prompt controller.
      const message = buildUserMessage(text, requestId)
      if (mode === 'steer') {
        if (!agent.steer) return result('error', '当前 DSH 版本不支持引导投递')
        agent.steer(message)
      } else {
        agent.followup(message)
      }
      matches = (item) => item.id === message.id
    }
    try {
      const settled = await waitFor(Promise.resolve(ctx.sessions.flush(agent.session)), deadline - Date.now())
      if (settled === timedOut) return result('timeout', 'flush timeout after submission')
      if (agent.inbox?.nextTurn.some(matches)) return result('queued')
      if (agent.inbox?.nextStep.some(matches)) return result('steered')
      return result('sent')
    } catch (error) {
      return result('timeout', 'could not confirm persistence after submission: ' + errorMessage(error))
    }
  } catch (error) {
    return result('error', errorMessage(error))
  } finally {
    const release = () => { active.delete(pane.sessionId) }
    if (unsettledAdmission === undefined) release()
    else void unsettledAdmission.then(release, release)
  }
}

interface BroadcastWatch { workspace: string; hubSessionId: string; broadcastId: string; target: BroadcastTarget }

function paneCwd(ctx: MultipaneHostContext, pane: PaneRecord, workspace: string): string {
  return committedCwd(ctx, ctx.sessions.get?.(pane.sessionId)) ?? pane.worktree?.path ?? workspace
}

async function paneCheckoutRoots(ctx: MultipaneHostContext, panes: PaneRecord[], workspace: string): Promise<Map<string, string | undefined>> {
  const byCwd = new Map<string, Promise<string | undefined>>()
  const entries = await Promise.all(panes.filter((pane) => pane.kind !== 'web').map(async (pane) => {
    const cwd = paneCwd(ctx, pane, workspace)
    if (!byCwd.has(cwd)) byCwd.set(cwd, worktreeRoot(cwd))
    return [pane.id, await byCwd.get(cwd)] as const
  }))
  return new Map(entries)
}

function canRetryDelivery(delivery: BroadcastTarget['delivery']): boolean {
  return delivery === 'error' || delivery === 'pending' || delivery === 'cancelled'
}

async function targetProgress(ctx: MultipaneHostContext, target: BroadcastTarget) {
  const session = ctx.sessions.get?.(target.sessionId)
  const events = session?.snapshotEvents?.() ?? await readSessionEvents(ctx, target.sessionId)
  return readBroadcastProgress(events, target.requestId, undefined,
    { sessionId: target.sessionId, initialCwd: target.baseline?.cwd })
}

/** `turn` sends to the selected session panes. One slow session never blocks admission to another. */
async function runTurn(
  ctx: MultipaneHostContext, payload: Record<string, unknown>, active: Set<string>,
  watches?: Map<string, BroadcastWatch>,
): Promise<unknown> {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const record = payload.recordBroadcast === true
  const retryId = record ? optionalString(payload, 'broadcastId') : undefined
  const storedRetry = payload.retryStored === true
  const wanted = optionalStringArray(payload, 'paneIds')
  if (storedRetry && (!retryId || wanted?.length !== 1)) {
    throw new MultipaneError('bad-request', '每次只能重试历史批次中的一个窗格')
  }
  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  const file = await readPanes(workspace, hubSessionId)
  const previous = retryId ? file.broadcasts?.find((item) => item.id === retryId) : undefined
  if (retryId && !previous) throw new MultipaneError('not-found', '该广播批次已不可用', 404)
  const mode = storedRetry ? previous?.mode : payload.mode ?? 'queue'
  if (mode !== 'queue' && mode !== 'steer') throw new MultipaneError('bad-request', 'unknown broadcast mode')
  const rawText = storedRetry ? previous?.text : payload.text
  if (rawText !== undefined && typeof rawText !== 'string') {
    throw new MultipaneError('bad-request', '"text" must be a string')
  }
  const text = rawText?.trim() ? rawText : ''
  const attachments = readAttachmentReceipts(payload)
  const manifest = record && !retryId ? readBroadcastAttachments(payload) : undefined
  const cacheKey = manifest?.length ? optionalString(payload, 'attachmentCacheKey') : undefined
  if (cacheKey && !UPLOAD_RECEIPT_ID.test(cacheKey)) throw new MultipaneError('bad-request', 'invalid attachment cache key')
  const uploadErrors = record && payload.uploadErrors && typeof payload.uploadErrors === 'object'
    ? new Map(Object.entries(payload.uploadErrors).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : new Map<string, string>()
  if (text === '' && (attachments === undefined || attachments.size === 0) && uploadErrors.size === 0) {
    throw new MultipaneError('bad-request', 'a message or attachments are required')
  }
  const targets = file.panes.filter((pane) => (!wanted || wanted.includes(pane.id)) && (!record || pane.kind !== 'web'))
  if (targets.length === 0) throw new MultipaneError('bad-request', 'no panes to send to')

  const retryRequests = new Map<string, string>()
  if (previous) {
    for (const pane of targets) {
      const target = previous.targets.find((item) => item.paneId === pane.id && item.sessionId === pane.sessionId)
      if (!target) throw new MultipaneError('bad-request', '该窗格不在本次广播中')
      const cancelled = !canRetryDelivery(target.delivery) && (await targetProgress(ctx, target)).cancelled
      if (!canRetryDelivery(target.delivery) && !cancelled) {
        throw new MultipaneError('bad-request', '只有已确认未发送或已取消的窗格可以重试')
      }
      if (storedRetry) {
        const count = previous.attachments?.length
        const receipts = attachments?.get(pane.id)
        const legacyTextOnly = count === undefined && text && payload.retryWithoutAttachments === true
        if (!uploadErrors.has(pane.id) && ((count === 0 && receipts?.length) ||
          (count !== 0 && !legacyTextOnly && (!receipts?.length || (count !== undefined && receipts.length !== count))))) {
          throw new MultipaneError('bad-request', '请重新上传本次广播的附件')
        }
      }
      retryRequests.set(pane.id, target.requestId)
    }
  }

  const broadcastId = record ? retryId ?? randomUUID() : undefined
  const reserved = new Map<string, BroadcastTarget>()
  if (broadcastId) {
    const roots = await paneCheckoutRoots(ctx, file.panes, workspace)
    await Promise.all(targets.map(async (pane) => {
      const note = uploadErrors.get(pane.id)?.slice(0, 1000)
      const baseline = await worktreeBaseline(paneCwd(ctx, pane, workspace))
      const sharedCheckout = baseline && [...roots].some(([id, root]) => id !== pane.id && root === baseline.path)
      reserved.set(pane.id, { paneId: pane.id, sessionId: pane.sessionId, title: pane.title, requestId: randomUUID(),
        attemptedAt: Date.now(), delivery: note ? 'error' : 'sending', note, baseline, sharedCheckout })
    }))
    await updatePanes(workspace, hubSessionId, (current) => {
      if (!targets.every((pane) => current.panes.some((item) => item.id === pane.id && item.sessionId === pane.sessionId))) {
        throw new MultipaneError('not-found', '广播对象已变更，请刷新后再发', 404)
      }
      if (retryId) {
        const batch = current.broadcasts?.find((item) => item.id === retryId)
        if (!batch || batch.text !== text || batch.mode !== mode || !targets.every((pane) => batch.targets.some((target) =>
          target.paneId === pane.id && target.sessionId === pane.sessionId && target.requestId === retryRequests.get(pane.id)))) {
          throw new MultipaneError('bad-request', '只有该次广播中已确认失败的窗格可以重试')
        }
        batch.targets = batch.targets.map((target) => reserved.get(target.paneId) ?? target)
      } else {
        const batch: BroadcastBatch = { id: broadcastId, createdAt: new Date().toISOString(), text, mode,
          attachments: manifest ?? (attachments === undefined && uploadErrors.size === 0 ? [] : undefined), attachmentCacheKey: cacheKey,
          targets: targets.map((pane) => reserved.get(pane.id)!) }
        current.broadcasts = [batch, ...(current.broadcasts ?? [])].slice(0, 12)
      }
    })
    if (watches) for (const target of reserved.values()) {
      if (!target.baseline || target.delivery !== 'sending') continue
      watches.set(target.requestId, { workspace, hubSessionId, broadcastId, target })
      if (watches.size > 256) watches.delete(watches.keys().next().value!)
    }
  }

  const results = await Promise.all(targets.map((pane) => {
    const reservation = reserved.get(pane.id)
    if (reservation?.delivery === 'error') return { paneId: pane.id, sessionId: pane.sessionId,
      status: 'error' as const, at: String(Date.now()), note: reservation.note }
    const receipts = attachments === undefined ? undefined : attachments.get(pane.id) ?? null
    return deliverToPane(ctx, pane, text, mode, active, receipts, reservation?.requestId)
  }))
  const sent = new Map(results.filter((item) => ['sent', 'queued', 'steered'].includes(item.status)).map((item) => [item.paneId, item]))
  for (const result of results) {
    const target = reserved.get(result.paneId)
    if (target && !sent.has(result.paneId) && result.status !== 'timeout') watches?.delete(target.requestId)
  }
  if (sent.size > 0 || broadcastId) {
    try {
      await updatePanes(workspace, hubSessionId, (current) => {
        for (const pane of current.panes) {
          const delivery = sent.get(pane.id)
          if (delivery?.sessionId !== pane.sessionId) continue
          const at = new Date(Number(delivery.at)).toISOString()
          if (!pane.lastTurnAt || pane.lastTurnAt < at) pane.lastTurnAt = at
        }
        const batch = current.broadcasts?.find((item) => item.id === broadcastId)
        for (const result of results) {
          const target = batch?.targets.find((item) => item.requestId === reserved.get(result.paneId)?.requestId)
          if (!target) continue
          target.delivery = result.status
          target.note = result.note
        }
      })
    } catch (error) {
      return { results, broadcastId, warning: 'could not save delivery timestamps: ' + errorMessage(error) }
    }
  }
  return { results, broadcastId }
}

/** Switch one pane to the hub workspace or an existing/new Git worktree. */
async function attachWorktree(
  ctx: MultipaneHostContext, payload: Record<string, unknown>, active: Set<string>,
): Promise<unknown> {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const paneId = requireString(payload, 'paneId')
  const path = optionalString(payload, 'path')
  const mode = payload.mode === undefined ? (path === undefined ? 'create' : 'existing') : payload.mode
  if (mode !== 'current' && mode !== 'create' && mode !== 'existing') {
    throw new MultipaneError('bad-request', 'worktree mode must be current, create or existing')
  }
  if (mode === 'existing' && path === undefined) {
    throw new MultipaneError('bad-request', 'an existing worktree path is required')
  }
  if (mode !== 'existing' && path !== undefined) {
    throw new MultipaneError('bad-request', 'a worktree path can only be used with existing mode')
  }
  const directoryService = ctx.get?.('workingDirectory')
  if (typeof directoryService?.set !== 'function') {
    throw new MultipaneError('unavailable', 'the workingDirectory service is unavailable', 503)
  }
  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  const repoRoot = mode === 'current'
    ? workspace
    : await requireDirectory(optionalString(payload, 'repoRoot') ?? workspace, 'repoRoot')
  let lockedSessionId: string | undefined
  let rollbackWrite: ((error: unknown) => Promise<never>) | undefined
  try {
    return await updatePanes(workspace, hubSessionId, async (file) => {
      const pane = file.panes.find((item) => item.id === paneId)
      if (pane === undefined) throw new MultipaneError('not-found', 'pane "' + paneId + '" not found', 404)
      if (pane.kind === 'web') throw new MultipaneError('bad-request', 'a web pane cannot have a worktree')
      if (active.has(pane.sessionId)) throw new MultipaneError('busy', 'session already has a request in progress', 409)
      active.add(pane.sessionId)
      lockedSessionId = pane.sessionId

      const outcome = await waitFor(sessionControllerOf(ctx).resolveAgent(pane.sessionId), turnTimeoutMs())
      if (outcome === timedOut) throw new MultipaneError('unavailable', 'timed out resolving pane session', 503)
      const agent = outcome?.agent
      if (agent === undefined) {
        throw new MultipaneError('session-error', 'cannot resolve pane session: ' + (outcome?.error?.message ?? 'unavailable'), 404)
      }
      if (agent.status === 'running') throw new MultipaneError('busy', 'session is already running', 409)

      const session = agent.session
      const previous = committedCwd(ctx, session)
      let worktree: PaneWorktree | null = null
      if (mode === 'create') {
        worktree = await makeWorktree(repoRoot, randomUUID())
      } else if (path !== undefined) {
        worktree = await existingWorktree(repoRoot, await requireDirectory(path, 'path'), true)
        if (worktree === null) throw new MultipaneError('worktree-error', 'worktree is unavailable')
      }

      async function recover(error: unknown, message: string, status: number): Promise<never> {
        let restored = previous !== undefined && committedCwd(ctx, session) === previous
        if (!restored && previous !== undefined) {
          try {
            await directoryService.set(agent, previous)
            const current = committedCwd(ctx, session)
            restored = current === undefined || current === previous
          } catch {
            restored = committedCwd(ctx, session) === previous
          }
        }
        const detail = message + errorMessage(error)
        if (!restored) {
          throw new MultipaneError('worktree-error', detail + '。未能确认原工作目录已恢复，请核对窗格目录。', status)
        }
        if (mode === 'create' && worktree !== null) {
          try {
            await discardNewWorktree(repoRoot, worktree)
          } catch (cleanupError) {
            throw new MultipaneError('worktree-error', detail + '。未能清理新建工作树：' + errorMessage(cleanupError), status)
          }
        }
        throw new MultipaneError('worktree-error', detail, status)
      }

      try {
        const appliedPath: unknown = await directoryService.set(agent, worktree?.path ?? workspace)
        if (worktree !== null && typeof appliedPath === 'string') worktree.path = appliedPath
      } catch (error) {
        return recover(error, '无法切换工作目录：', 400)
      }
      rollbackWrite = (error) => recover(error, '无法保存工作树设置：', 500)
      pane.worktree = worktree
      return { pane, applied: true }
    }, async (error) => { await rollbackWrite?.(error) })
  } finally {
    if (lockedSessionId !== undefined) active.delete(lockedSessionId)
  }
}

/** `models.set` saves optional model overrides for later pane creation. */
async function setModels(ctx: MultipaneHostContext, payload: Record<string, unknown>): Promise<unknown> {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const raw = payload['slots']
  if (!Array.isArray(raw)) throw new MultipaneError('bad-request', 'slots must be an array')
  if (raw.length > 8) throw new MultipaneError('bad-request', 'too many slots')
  const slots = raw.map((model, index) => readPaneModel(model, `slots[${index}]`))
  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  return updatePanes(workspace, hubSessionId, (file) => {
    file.modelSlots = slots
    return { modelSlots: slots }
  })
}

export function apply(ctx: MultipaneHostContext): void {
  const comparisons = new ComparisonService(ctx, {
    validateModel: model => validatePaneModel(ctx, model),
    models: async () => {
      const catalog = await sessionControllerOf(ctx).modelCatalog?.()
      return (catalog?.groups ?? []).flatMap(group => group.models.map(model => ({
        provider: group.id, model: model.id, name: model.name,
      })))
    },
  })
  const sessionDeletion = createSessionDeletion(createNativeSessionDeletion(ctx), comparisons)
  ctx.effect(() => comparisons.activate(), 'multipane: comparison lifecycle')
  ctx.effect(() => {
    const logError = (error: unknown) => console.warn('[请外援] 会话永久删除尚未完成：', errorMessage(error))
    void sessionDeletion.resume(logError).catch(logError)
  }, 'multipane: resume confirmed session deletions')
  if (ctx.inject) ctx.inject(['tools'], scope => registerComparisonTools(scope, comparisons))
  else if (ctx.get?.('tools')) registerComparisonTools(ctx, comparisons)
  const active = new Set<string>()
  const watches = ctx.on ? new Map<string, BroadcastWatch>() : undefined
  ctx.on?.('session/event', async (session, event) => {
    if (!watches?.size || !session.snapshotEvents) return
    if (event.type !== 'turn/end' && event.type !== 'workspace/changes') return
    const finished = [...watches.values()].filter(({ target }) => target.sessionId === session.header.id)
    if (!finished.length) return
    // The native recorder publishes its summary just after appending workspace/changes.
    await Promise.resolve()
    await Promise.all(finished.map(async ({ workspace, hubSessionId, broadcastId, target }) => {
      const execution = readBroadcastProgress(session.snapshotEvents!(), target.requestId, undefined,
        { sessionId: target.sessionId, initialCwd: target.baseline?.cwd }).execution
      if (!execution || execution.status === 'running') return
      if (execution.changeSeq === undefined && !target.sharedCheckout && !execution.sharedTurn) return
      try {
        const file = await readPanes(workspace, hubSessionId)
        target.diff = await captureBroadcastDiff(ctx, target, execution, file.panes, workspace)
        if (!target.diff) return
        await saveBroadcastDiffs(workspace, hubSessionId, broadcastId, [target])
        watches.delete(target.requestId)
      } catch { /* The card can retry reading the native summary while the session lives. */ }
    }))
  })
  const handlers = new Map<string, (payload: Record<string, unknown>) => Promise<unknown>>()
  handlers.set('state', (p) => readState(ctx, p))
  handlers.set('session.delete.preview', (p) => sessionDeletion.preview(requireSessionId(p, 'sessionId')))
  handlers.set('session.delete', (p) => sessionDeletion.remove(requireSessionId(p, 'sessionId'), requireString(p, 'token')))
  handlers.set('pane.add', (p) => addPane(ctx, p))
  handlers.set('pane.remove', (p) => removePane(ctx, p))
  handlers.set('turn', (p) => runTurn(ctx, p, active, watches))
  handlers.set('broadcast.results', (p) => readBroadcastResults(ctx, p))
  handlers.set('pane.latest', (p) => readLatest(ctx, p))
  handlers.set('pane.messages', (p) => readMessages(ctx, p))
  handlers.set('worktree.list', async (p) => listWorktrees(await requireDirectory(requireString(p, 'repoRoot'), 'repoRoot')))
  handlers.set('layout.set', (p) => setLayout(ctx, p))
  handlers.set('models.set', (p) => setModels(ctx, p))
  handlers.set('pane.worktree', (p) => attachWorktree(ctx, p, active))
  for (const [method, handler] of createComparisonHandlers(comparisons)) handlers.set(method, handler)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: async (req: any, res: any) => {
      if (ctx.connection.requestRejection(req) !== undefined) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'POST only' } })
        return
      }
      try {
        const url = new URL(String(req.url ?? '/'), 'http://dsh.internal')
        const prefix = API_PREFIX + '/'
        const method = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : ''
        const handler = handlers.get(method)
        if (handler === undefined) throw new MultipaneError('not-found', 'unknown method', 404)
        const payload = await readJsonBody(req)
        writeOk(res, await handler(payload))
      } catch (error) {
        writeError(res, error)
      }
    },
  }), 'dsh-multipane: api')
}

interface AttachmentSummary {
  kind: 'file' | 'image'
  name?: string
}

async function readPaneEvents(ctx: MultipaneHostContext, payload: Record<string, unknown>) {
  const sessionId = requireSessionId(payload, 'sessionId')
  if (payload.hubSessionId !== undefined) {
    const hubSessionId = requireSessionId(payload, 'hubSessionId')
    const workspace = await resolveHubWorkspace(ctx, hubSessionId)
    const file = await readPanes(workspace, hubSessionId)
    if (!file.panes.some((pane) => pane.kind !== 'web' && pane.sessionId === sessionId)) {
      throw new MultipaneError('not-found', 'the session is not a pane in this hub', 404)
    }
  }
  return { sessionId, events: await readSessionEvents(ctx, sessionId) }
}

async function readSessionEvents(ctx: MultipaneHostContext, sessionId: string): Promise<Array<PersistedEvent | null>> {
  const persistence = ctx.get?.('sessionPersistence')
  if (typeof persistence?.open !== 'function') {
    throw new MultipaneError('unavailable', 'sessionPersistence is unavailable in this host', 503)
  }
  const handle = await persistence.open(sessionId, 'read')
  try {
    const read = await handle.read()
    return Array.isArray(read?.events) ? read.events : []
  } finally {
    await Promise.resolve().then(() => handle.close?.()).catch(() => undefined)
  }
}

async function captureBroadcastDiff(ctx: MultipaneHostContext, target: BroadcastTarget, execution: BroadcastExecution,
  panes: PaneRecord[], workspace: string, roots?: Map<string, string | undefined>): Promise<BroadcastTarget['diff']> {
  const baseline = target.baseline
  if (!baseline) return
  if (execution.sharedTurn) return { source: 'dsh-turn', note: '本次消息与其他消息共用一个轮次，无法单独归属差异。' }
  if (target.sharedCheckout || [...(roots ?? await paneCheckoutRoots(ctx, panes, workspace))].some(([id, root]) =>
    id !== target.paneId && root === baseline.path)) {
    return { source: 'dsh-turn', note: '多个窗格共用此工作树，无法单独归属差异。' }
  }
  const service = ctx.get?.('workspaceChanges') as NativeWorkspaceChanges | undefined
  if (!service || execution.changeSeq === undefined) return
  return readNativeWorktreeDiff(service, target.sessionId, execution.changeSeq, baseline)
}

async function saveBroadcastDiffs(workspace: string, hubSessionId: string, broadcastId: string, snapshots: BroadcastTarget[]): Promise<void> {
  await updatePanes(workspace, hubSessionId, (current) => {
    const persisted = current.broadcasts?.find((item) => item.id === broadcastId)
    for (const snapshot of snapshots) {
      const target = persisted?.targets.find((item) => item.requestId === snapshot.requestId)
      if (!target) continue
      if (target.diff?.source !== 'dsh-turn') target.diff = snapshot.diff
      snapshot.diff = target.diff
    }
  }).catch(() => undefined)
}

async function readBroadcastResults(ctx: MultipaneHostContext, payload: Record<string, unknown>): Promise<BroadcastResults> {
  const hubSessionId = requireSessionId(payload, 'hubSessionId')
  const workspace = await resolveHubWorkspace(ctx, hubSessionId)
  const file = await readPanes(workspace, hubSessionId)
  const history = Array.isArray(file.broadcasts) ? file.broadcasts : []
  const selected = optionalString(payload, 'broadcastId')
  const batch = history.find((item) => item.id === selected) ?? history[0]
  const batches = history.map(({ id, createdAt, text }) => ({ id, createdAt, text }))
  if (!batch) return { batches }

  let roots: Promise<Map<string, string | undefined>> | undefined
  const snapshots: BroadcastTarget[] = []
  const targets = await Promise.all(batch.targets.map(async (target): Promise<BroadcastResultTarget> => {
    const pane = file.panes.find((item) => item.id === target.paneId && item.sessionId === target.sessionId)
    const result: BroadcastResultTarget = { ...target, canContinue: Boolean(pane),
      diff: target.diff?.source === 'dsh-turn' ? target.diff : undefined }
    if (!canRetryDelivery(target.delivery) && target.delivery !== 'skipped') {
      try {
        const progress = await targetProgress(ctx, target)
        result.execution = progress.execution
        result.effectiveText = progress.effectiveText ?? progress.execution?.effectiveText
        if (result.effectiveText === batch.text) result.effectiveText = undefined
        if (progress.cancelled) result.delivery = 'cancelled'
        else if (progress.pending) result.delivery = progress.pending
        if (result.execution && result.execution.status !== 'running' && !result.diff && target.baseline) {
          roots ??= paneCheckoutRoots(ctx, file.panes, workspace)
          result.diff = await captureBroadcastDiff(ctx, target, result.execution, file.panes, workspace, await roots)
          if (result.diff) snapshots.push(result)
          else result.diff = { note: target.diff
            ? '旧版差异未按轮次记录，无法确认归属。'
            : result.execution.changeSeq === undefined ? 'DSH 没有记录到本轮工作树变化。' : '本轮差异在 DSH 中已不可用。' }
        }
      } catch { result.evidenceUnavailable = true }
    }
    if (pane && canRetryDelivery(result.delivery)) {
      result.retry = batch.attachments?.length === 0 ? 'ready' : 'attachments'
      result.attachments = batch.attachments
      result.retryTextOnly = batch.attachments === undefined && Boolean(batch.text.trim())
    }
    if (!result.execution && result.delivery === 'sending' && Date.now() - (target.attemptedAt ?? Date.parse(batch.createdAt)) > 35_000) {
      result.delivery = 'timeout'
    }
    return result
  }))
  if (snapshots.length) await saveBroadcastDiffs(workspace, hubSessionId, batch.id, snapshots)
  return { batches, batch: { ...batch, targets } }
}

/** Read only the latest assistant text, without resuming the session. */
async function readLatest(ctx: MultipaneHostContext, payload: Record<string, unknown>): Promise<unknown> {
  const { sessionId, events } = await readPaneEvents(ctx, payload)
  const found = newestAssistantText(events)
  return { sessionId, text: found.text, seq: found.seq, scanned: events.length }
}

/** Return chronological conversation text and attachment labels for the fallback pane UI. */
async function readMessages(ctx: MultipaneHostContext, payload: Record<string, unknown>): Promise<unknown> {
  const rawLimit = payload['limit']
  const limit = typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50
  const { sessionId, events } = await readPaneEvents(ctx, payload)
  const messages: Array<{ seq: number; role: string; text: string; attachments?: AttachmentSummary[] }> = []
  for (let i = events.length - 1; i >= 0 && messages.length < limit; i -= 1) {
    const event = events[i]
    if (event === null || typeof event !== 'object') continue
    const role = event.type === 'user/message' ? 'user' : event.type === 'assistant/message' ? 'assistant' : ''
    if (role === '') continue
    const message = event.data?.message ?? event.data
    const source = message?.source?.kind
    if (role === 'user' && source !== undefined && source !== 'user') continue
    const text = contentText(message?.content)
    const attachments = attachmentSummaries(message?.content)
    if (text === null && attachments.length === 0) continue
    messages.push({
      seq: typeof event.seq === 'number' ? event.seq : 0,
      role,
      text: text ?? '',
      ...(attachments.length === 0 ? {} : { attachments }),
    })
  }
  return { sessionId, messages: messages.reverse(), scanned: events.length }
}

/** 从事件日志里取最新一条带文本的 assistant/message（形状同 dsh-better-sidebar 的 contentText）。 */
function newestAssistantText(events: readonly (PersistedEvent | null)[]): { text: string | null; seq: number | null } {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'assistant/message') continue
    const text = contentText((event.data?.message ?? event.data)?.content)
    if (text !== null) {
      return { text, seq: typeof event.seq === 'number' ? event.seq : null }
    }
  }
  return { text: null, seq: null }
}

function attachmentSummaries(content: unknown): AttachmentSummary[] {
  if (!Array.isArray(content)) return []
  const summaries: AttachmentSummary[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const { type, attachment } = block as { type?: unknown; attachment?: { name?: unknown } | null }
    if ((type !== 'file' && type !== 'image') || attachment === null || typeof attachment !== 'object') continue
    const name = typeof attachment.name === 'string' && attachment.name !== '' ? attachment.name : undefined
    summaries.push(name === undefined ? { kind: type } : { kind: type, name })
  }
  return summaries
}
/** 投递等待上限：默认取模块常量，可用 MULTIPANE_TIMEOUT_MS 覆盖（冒烟把 15s 压到几十毫秒）。 */
function turnTimeoutMs(): number {
  const value = Number(process.env.MULTIPANE_TIMEOUT_MS)
  return Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff ? value : TURN_TIMEOUT_MS
}

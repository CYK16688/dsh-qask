import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  buildSessionContext, createAgentSessionFromServices, createAgentSessionServices, createReadToolDefinition, defineTool,
  generateUnifiedPatch, getAgentDir, parseSessionEntries, SessionManager,
  type AgentSession, type AgentSessionEvent, type Skill, type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import type { ThinkingLevel } from '@earendil-works/pi-agent-core'
import type { ImageContent, Message } from '@earendil-works/pi-ai'
import type {PiCheckoutRecord, PiTestHooks} from './pi-test-checkout.js'
import {TEST_CHECKOUT_RECORD} from '../../workbench-core/src/test-evidence.ts'
import type { PiLiveConnection, PiLiveEvent } from './pi-live.js'
import { requestedSkillNames, verifiedDirectory, withSkillReferences, type PiSkillReference } from './session-catalogs.ts'
import type { SnapshotFile } from '../../workbench-core/src/comparison-snapshot.js'
import { NativeSessionDeleteError, type NativeSessionDeletionOptions } from '../../workbench-core/src/session-deletion-port.ts'
import { createPiSessionWriter } from './pi-session-writer.ts'
import type { ComparisonNativeEvent } from '../../workbench-core/src/native-events.js'

export interface PiSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface WorkbenchEvent extends Omit<ComparisonNativeEvent, 'data'> {
  data: Record<string, any>
  surfaceOp?: 'append'
}

export function isTranscriptEvent({ type, surfaceOp }: WorkbenchEvent): boolean {
  return surfaceOp === 'append' && (type === 'user/message' || type === 'assistant/message' || type === 'tool/result')
}

type Permission = 'read-only' | 'workspace-write' | 'danger-full-access'
type PromptContent = { type: 'text'; text: string } | { type: 'file'; receiptId: string }
export interface PiPrompt {
  sessionId: string
  requestId: string
  mode: 'queue' | 'steer'
  content: PromptContent[]
  source?: { kind: 'agent'; senderSessionId: string }
}
interface Header {
  id: string
  cwd: string
  agentPreset?: string
  origin?: string
  parentSession?: string
  isSeeded?: boolean
}
interface QueuedPrompt extends Omit<PiPrompt, 'source'> {
  id: string
  source: ({ kind: 'user' } | { kind: 'agent'; senderSessionId: string }) & { rpcId: string }
}
interface StoredSession {
  header: Header
  inheritedEventCount: number
  cwd: string
  archived: boolean
  title: string
  selection?: PiSelection
  permission: Permission
  approval: 'ask' | 'never'
  liveSource?: boolean
  liveOwnerPid?: number
  liveWriter?: string
  runningOwnerPid?: number
  runningWriter?: string
  nativeFile?: string
  events: WorkbenchEvent[]
  nextTurn: QueuedPrompt[]
  nextStep: QueuedPrompt[]
}
export interface PiRuntimeSession {
  id: string
  header: Header
  inheritedEventCount: number
  readonly seq: number
  snapshotEvents(start?: number, end?: number): WorkbenchEvent[]
  eventAt(seq: number): WorkbenchEvent | undefined
  deriveMessages(): any[]
}
export interface PiRuntimeAgent {
  session: PiRuntimeSession
  status: 'running' | 'idle'
  liveReply: string
  inbox: {
    nextTurn: readonly QueuedPrompt[]
    nextStep: readonly QueuedPrompt[]
    hasPending: boolean
  }
  ctx: { get(key: string): any }
  model: {
    current(): PiSelection | undefined
    recordedSelection(): PiSelection | undefined
    select(selection: PiSelection): void | Promise<void>
  }
  followup(message: any): void
  steer(message: any): void
}
export interface PiCreateOptions {
  sessionId?: string
  seed?: WorkbenchEvent[]
  inheritedEventCount?: number
  meta?: { cwd?: string; agentPreset?: string; origin?: string; parentSession?: string; isSeeded?: boolean }
  agentOptions?: Partial<PiSelection>
  setup?(ctx: PiRuntimeAgent['ctx'], agent: PiRuntimeAgent): Promise<void> | void
}
export interface PiRuntimeOptions {
  dataDir: string
  agentDir?: string
  workspaceSandbox?: boolean
  createTestHooks?(record: (data: PiCheckoutRecord) => void): PiTestHooks
  scanWorktree?(cwd: string, visit: (file: SnapshotFile, content: Buffer) => void): Promise<{ repoRoot: string; head: string }>
}
interface Attachment {
  id: string
  sessionId: string
  name: string
  mimeType: string
  path: string
}
interface Live {
  data: StoredSession
  agent: PiRuntimeAgent
  historyId: string
  transcriptSeq: number
  revision?: string
  sdk?: AgentSession
  open?: Promise<AgentSession>
  running?: Promise<void>
  active?: QueuedPrompt
  aborting: boolean
  turn?: number
  lastOutcome?: string
  lastError?: string
  streamed: string
  unsubscribe?: () => void
  admittedSteers: Map<string, Message>
  shellExits: Map<string, number>
  turnFiles?: Map<string, Buffer | null>
  worktreeEvidence?: WorktreeEvidence
  sharedWorktree?: boolean
  needsWorktreeScan?: boolean
  attached?: {
    source: PiLiveConnection
    unsubscribe: () => void
    submitted: Map<string, ReturnType<typeof setTimeout>>
    releaseWriter: () => void
    retry?: ReturnType<typeof setTimeout>
  }
}
interface PreparedPrompt {
  text: string
  images: ImageContent[]
  content: Record<string, unknown>[]
}
interface DiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}
type FileDiff = { kind: 'text'; before: boolean; after: boolean; hunks: DiffHunk[] } |
  { kind: 'binary' } | { kind: 'oversized' }
type EvidenceFile = SnapshotFile & { content?: Buffer }
type WorktreeEvidence = { root: string; head: string; files: Map<string, EvidenceFile> }

const opaqueId = /^[A-Za-z0-9_-]{1,128}$/
const sdkLogFilename = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.jsonl$/i
const allowedImages = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const effortLevels = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
const attachmentLimit = 30 * 1024 * 1024
const maxEvidenceFiles = 16
const maxEvidenceBytes = 64 * 1024
const maxBufferedEvidenceBytes = 8 * 1024 * 1024
const readTools = new Set(['read', 'ls', 'find', 'grep', 'start_comparison', 'get_comparison'])
const readOnlyTeamTools = new Set(['list_agents', 'send_message', 'team_task_list', 'team_task_get', 'team_task_update'])

function assertId(id: string) {
  if (typeof id !== 'string' || !opaqueId.test(id)) throw new Error('无效的会话、消息或附件 ID')
}

function writeJson(path: string, data: unknown) {
  const temporary = path + '.' + randomUUID() + '.tmp'
  const file = openSync(temporary, 'wx', 0o600)
  try {
    try { writeFileSync(file, JSON.stringify(data)) }
    finally { closeSync(file) }
    renameSync(temporary, path)
  } catch (error) {
    try { unlinkSync(temporary) } catch { /* Preserve the write error. */ }
    throw error
  }
}

function isWithin(root: string, path: string) {
  const offset = relative(root, path)
  return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep)
}

function snapshotFile(root: string, path: string): Buffer | null {
  if (!isWithin(root, path)) throw new Error('文件超出工作目录')
  let ancestor = path
  while (!existsSync(ancestor) && ancestor !== root) ancestor = dirname(ancestor)
  if (ancestor !== realpathSync(ancestor)) throw new Error('文件路径经过符号链接')
  if (ancestor !== path) return null
  const info = lstatSync(path)
  if (!info.isFile() || info.size > maxEvidenceBytes) throw new Error('无法记录文件内容')
  return readFileSync(path)
}

function fileDiff(path: string, before: Buffer | null, after: Buffer | null): FileDiff | undefined {
  if ((before === null && after === null) || (before !== null && after !== null && before.equals(after))) return
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let oldContent: string
  let newContent: string
  try {
    if (before?.includes(0) || after?.includes(0)) return { kind: 'binary' }
    oldContent = before ? decoder.decode(before) : ''
    newContent = after ? decoder.decode(after) : ''
  } catch { return { kind: 'binary' } }
  const patch = generateUnifiedPatch(path, oldContent, newContent)
  if (patch.length > maxEvidenceBytes) return { kind: 'oversized' }
  const hunks: DiffHunk[] = []
  for (const line of patch.split('\n').slice(2)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header) {
      hunks.push({ oldStart: Number(header[1]), oldLines: Number(header[2] ?? 1),
        newStart: Number(header[3]), newLines: Number(header[4] ?? 1), lines: [] })
    } else if (line) hunks.at(-1)?.lines.push(line)
  }
  return { kind: 'text', before: before !== null, after: after !== null, hunks }
}

async function checkedDirectory(cwd: string) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new Error('工作目录必须使用绝对路径')
  const canonical = await realpath(cwd)
  if (!(await stat(canonical)).isDirectory()) throw new Error('工作目录不存在')
  return canonical
}

function selectionOf(model: { provider: string; id: string } | undefined, reasoningEffort?: string) {
  return model && { provider: model.provider, model: model.id, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

function selected(options: Partial<PiSelection> | undefined): PiSelection | undefined {
  return options?.provider && options.model ? {
    provider: options.provider, model: options.model,
    ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
  } : undefined
}

function unavailable(message: string) {
  return Object.assign(new Error(message), { code: 'session/model-unavailable' })
}

function missingSession(id: string) {
  return Object.assign(new Error('找不到 Pi 会话 ' + id), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
}

function failure(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function dshContent(message: Message) {
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }]
  const blocks: readonly (typeof message.content)[number][] = message.content
  return blocks.flatMap<Record<string, unknown>>(block => {
    if (block.type === 'text' || block.type === 'thinking') return [{ ...block }]
    if (block.type === 'toolCall') return [{ type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments }]
    if (block.type === 'image') return [{ type: 'image', mimeType: block.mimeType }]
    return []
  })
}

function modelName(model: PiSelection | undefined) {
  return model && model.provider + '/' + model.model
}

export function createPiRuntime(options: PiRuntimeOptions) {
  const dataDir = resolve(options.dataDir)
  const workspaceSandbox = options.workspaceSandbox === true
  const agentDir = options.agentDir ?? getAgentDir()
  const sessionsDir = join(dataDir, 'sessions')
  const filesDir = join(dataDir, 'attachments')
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
  mkdirSync(filesDir, { recursive: true, mode: 0o700 })
  const canonicalSessionsDir = join(realpathSync(dataDir), 'sessions')
  const writers = createPiSessionWriter(canonicalSessionsDir)
  const acquireWriter = writers.acquire
  const sessions = new Map<string, Live>()
  const creating = new Map<string, { cwd: string; workingDirectory: string }>()
  const eventListeners = new Set<(session: PiRuntimeSession, event: WorkbenchEvent) => unknown>()
  const createdListeners = new Set<(event: { agent: PiRuntimeAgent }) => unknown>()
  let serviceLookup: (key: string, session: PiRuntimeSession) => unknown = () => undefined
  let getTools: (agent: PiRuntimeAgent) => ToolDefinition[] = () => []
  let systemContext: (agent: PiRuntimeAgent) => string | Promise<string> = () => ''
  let registry: Awaited<ReturnType<typeof createAgentSessionServices>> | undefined
  let catalog: ReturnType<typeof createAgentSessionServices> | undefined
  let disposed = false

  function pathFor(id: string) {
    assertId(id)
    return join(sessionsDir, id + '.json')
  }

  const writerBusy = () => Object.assign(new NativeSessionDeleteError('busy', '此会话正在使用中，请稍后重试。'), {status: 409})
  const changedSession = () => Object.assign(new NativeSessionDeleteError('stale', '会话记录已变化，请重新确认操作。'), {status: 409})
  const hasLiveOwner = (data: StoredSession) => writers.ownerActive(data.header.id, data.liveOwnerPid, data.liveWriter)
  const hasRunningOwner = (data: StoredSession) => writers.ownerActive(data.header.id, data.runningOwnerPid, data.runningWriter)

  function withWriter<T>(id: string, operation: () => T): T {
    const release = acquireWriter(id)
    if (!release) throw writerBusy()
    try { return operation() } finally { release() }
  }

  function revisionOf(file: string): string | undefined {
    const info = lstatSync(file, {bigint: true, throwIfNoEntry: false})
    return info && fileRevision(info)
  }

  function fileRevision(info: BigIntStats): string {
    if (!info.isFile() || info.nlink > 1n) throw invalidDeletionStorage()
    return [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join(':')
  }

  function persist(data: StoredSession) {
    const id = data.header.id
    withWriter(id, () => {
      const owner = sessions.get(id)
      if (owner?.data !== data) throw missingSession(id)
      const file = pathFor(id)
      const revision = revisionOf(file)
      if (owner.revision !== undefined && revision === undefined) throw missingSession(id)
      if (revision !== owner.revision) throw changedSession()
      writeJson(file, data)
      owner.revision = revisionOf(file)
    })
  }

  function editSession<T>(id: string, edit: (live: Live) => T): T {
    return withWriter(id, () => {
      const live = openStored(id)
      if ((!live.attached && hasLiveOwner(live.data)) || (!live.running && hasRunningOwner(live.data))) throw writerBusy()
      return edit(live)
    })
  }

  function append<Type extends string>(live: Live, type: Type, data: ComparisonNativeEvent<Type>['data'], surfaceOp?: 'append', time = Date.now()) {
    const event: WorkbenchEvent = {
      type, seq: live.data.events.length, time, data, ...(surfaceOp ? { surfaceOp } : {}),
    }
    live.data.events.push(event)
    try { persist(live.data) }
    catch (error) { live.data.events.pop(); throw error }
    if (isTranscriptEvent(event)) live.transcriptSeq = event.seq
    for (const listener of eventListeners) {
      void Promise.resolve().then(() => listener(live.agent.session, event)).catch(error => {
        console.error('Qask session event:', failure(error))
      })
    }
    return event
  }

  function register(data: StoredSession, revision?: string): Live {
    // Historical models remain provenance, never a default for a new task window.
    const owner = data.events[data.inheritedEventCount + 1]
    if (owner?.type === 'plugin:dsh-multipane/comparison-candidate' && owner.data.taskModelManaged === true) {
      data.selection = selected(data.events.slice(data.inheritedEventCount).findLast(event => event.type === 'model/selection')?.data)
    }
    const session: PiRuntimeSession = {
      id: data.header.id,
      header: data.header,
      inheritedEventCount: data.inheritedEventCount,
      get seq() { return data.events.length },
      snapshotEvents: (start, end) => data.events.slice(start, end),
      eventAt: (seq) => data.events[seq],
      deriveMessages: () => data.events
        .filter(event => event.type === 'user/message' || event.type === 'assistant/message')
        .map(event => event.data.message),
    }
    const inbox = {
      get nextTurn() { return data.nextTurn },
      get nextStep() { return data.nextStep },
      get hasPending() { return Boolean(data.nextTurn.length || data.nextStep.length || live.attached?.source.hasPending()) },
    }
    const send = (message: any, mode: PiPrompt['mode']) => {
      void prompt({
        sessionId: session.id, requestId: message.source?.rpcId ?? message.id ?? randomUUID(), mode,
        content: message.content,
      }).catch(error => console.error('Qask prompt:', failure(error)))
    }
    const agent: PiRuntimeAgent = {
      session,
      get status() {
        return live.running || (live.attached && !live.attached.source.isIdle()) ||
          hasRunningOwner(data) ? 'running' : 'idle'
      },
      get liveReply() { return live.streamed },
      inbox,
      ctx: { get: key => serviceLookup(key, session) },
      model: {
        current: () => data.selection,
        recordedSelection: () => data.selection,
        select: selection => editSession(session.id, current => {
          if (current.agent.status === 'running') throw new Error('请等当前会话空闲后再切换模型')
          if (current.data.archived) throw new Error('此会话已归档')
          if (current.data.liveSource) {
            if (!current.attached) throw new Error('请在原 Pi 会话运行 /qask 重新连接')
            return current.attached.source.selectModel(selection)
          }
          const previous = current.data.selection
          current.data.selection = { ...selection }
          try { append(current, 'model/selection', { ...selection }) }
          catch (error) { current.data.selection = previous; throw error }
          closeSdk(current)
        }),
      },
      followup: message => send(message, 'queue'),
      steer: message => send(message, 'steer'),
    }
    const live: Live = { data, agent, historyId: randomUUID(), transcriptSeq: data.events.findLast(isTranscriptEvent)?.seq ?? -1,
      revision, aborting: false, streamed: '',
      admittedSteers: new Map(), shellExits: new Map() }
    sessions.set(session.id, live)
    return live
  }

  function closeSdk(live: Live) {
    live.unsubscribe?.()
    live.sdk?.dispose()
    live.unsubscribe = undefined
    live.sdk = undefined
  }

  function readStoredSnapshot(id: string) {
    let fd: number
    try { fd = openSync(pathFor(id), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      const revision = fileRevision(fstatSync(fd, {bigint: true}))
      const data = JSON.parse(readFileSync(fd, 'utf8')) as StoredSession
      if (data?.header?.id !== id) throw invalidDeletionStorage()
      return {data, revision}
    } finally { closeSync(fd) }
  }

  function openStored(id: string): Live {
    const loaded = sessions.get(id)
    const file = pathFor(id)
    if (loaded && loaded.revision === undefined) return loaded
    const revision = revisionOf(file)
    if (loaded && loaded.revision === revision) return recoverStored(loaded)
    if (loaded?.running || loaded?.open || loaded?.attached) throw changedSession()
    if (loaded) { closeSdk(loaded); sessions.delete(id) }
    if (revision === undefined) throw missingSession(id)
    const stored = readStoredSnapshot(id)
    if (!stored) throw missingSession(id)
    return recoverStored(register(stored.data, stored.revision))
  }

  function recoverStored(live: Live): Live {
    const { data } = live
    if (live.running || live.open || live.attached || hasLiveOwner(data) || hasRunningOwner(data)) return live
    const unfinished = data.events.findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
    if (unfinished?.type !== 'turn/start' && !data.nextStep.length && !(data.liveSource && data.nextTurn.length)) return live
    const release = acquireWriter(data.header.id)
    if (!release) return live
    try {
      if (revisionOf(pathFor(data.header.id)) !== live.revision) return openStored(data.header.id)
      if (unfinished?.type === 'turn/start') {
        append(live, 'turn/end', { turn: unfinished.data.turn, reason: { kind: 'interrupted' } })
      }
      if (data.liveSource) {
        for (const [target, requests] of [['next-turn', data.nextTurn], ['next-step', data.nextStep]] as const) {
          for (const request of [...requests]) removeQueue(live, request, target, 'unconfirmed')
        }
      } else {
        for (const request of [...data.nextStep]) {
          removeQueue(live, request, 'next-step', 'recovered')
          enqueue(live, { ...request, mode: 'queue' }, 'next-turn')
        }
      }
    } finally { release() }
    return live
  }

  function checkoutHooks(live: Live, attached?: PiLiveConnection) {
    return options.createTestHooks?.(evidence => {
      if (realpathSync(live.data.cwd) === evidence.cwd && (!attached || live.attached?.source === attached)) {
        append(live, TEST_CHECKOUT_RECORD, {...evidence, sessionId: live.data.header.id})
      }
    })
  }

  async function services(cwd: string, live?: Live) {
    return createAgentSessionServices({
      cwd, agentDir,
      resourceLoaderOptions: {
        noExtensions: true,
        extensionFactories: live ? [pi => {
          const witnesses = checkoutHooks(live)
          if (witnesses) {
            pi.on('tool_call', (event, ctx) => witnesses.start(event, ctx.cwd))
            pi.on('tool_result', (event, ctx) => witnesses.finish(event, ctx.cwd))
          }
          pi.on('before_agent_start', async event => {
            const addition = (await systemContext(live.agent)).trim()
            if (addition) return { systemPrompt: [event.systemPrompt, addition].join('\n\n') }
          })
        }] : [],
      },
      ...(registry ? { modelRuntime: registry.modelRuntime } : {}),
    })
  }

  async function modelServices() {
    if (!catalog) catalog = services(dataDir).then(base => {
      registry = base
      return base
    }).catch(error => {
      catalog = undefined
      throw error
    })
    return await catalog
  }

  async function models(sessionId?: string) {
    const source = sessionId && sessions.get(sessionId)?.attached?.source
    if (source) return source.models()
    const { modelRuntime } = await modelServices()
    const rows = await modelRuntime.getAvailable()
    return rows.map(model => ({ provider: model.provider, model: model.id, name: model.name }))
  }

  function readSessionData(sessionId: string) {
    return openStored(sessionId).data
  }

  function allowedSkillReferences(data: StoredSession, entries: Skill[]): PiSkillReference[] {
    const allowed = data.permission === 'danger-full-access' ? entries : entries.filter(skill => {
      try { return isWithin(data.header.cwd, realpathSync(skill.filePath)) }
      catch { return false }
    })
    return allowed.map(({ name, description, filePath: path }) => ({ name, description, path }))
  }

  async function sessionSkillReferences(sessionId: string): Promise<PiSkillReference[]> {
    const live = sessions.get(sessionId)
    const data = readSessionData(sessionId)
    if (data.liveSource) return live?.attached?.source.skills?.() ?? []
    await verifiedDirectory(data.cwd)
    const loader = live?.sdk?.resourceLoader ?? (await services(data.cwd)).resourceLoader
    return allowedSkillReferences(data, loader.getSkills().skills)
  }

  function promptWithSkillReferences(live: Live, request: QueuedPrompt, text: string) {
    if (request.source?.kind === 'agent') return text
    const requested = requestedSkillNames(text)
    if (!requested.length) return text
    const skills = live.data.liveSource ? live.attached?.source.skills?.() ?? [] :
      allowedSkillReferences(live.data, live.sdk?.resourceLoader.getSkills().skills ?? [])
    return withSkillReferences(text, requested, skills)
  }

  async function requireModel(selection: PiSelection) {
    const { modelRuntime } = await modelServices()
    const model = modelRuntime.getModel(selection.provider, selection.model)
    if (!model ||
      !(modelRuntime.hasConfiguredAuth(model.provider) || await modelRuntime.checkAuth(model.provider))) {
      throw unavailable('模型不可用：' + modelName(selection))
    }
    return model
  }

  function requireSessionModel(selection: PiSelection, sessionId?: string) {
    const source = sessionId && sessions.get(sessionId)?.attached?.source
    if (!source) return requireModel(selection)
    if (!source.models().some(model => model.provider === selection?.provider && model.model === selection?.model)) {
      throw unavailable('当前 Pi 会话无法使用模型：' + modelName(selection))
    }
  }

  function materialPath(id: string) {
    assertId(id)
    return join(filesDir, id + '.json')
  }

  function attachment(sessionId: string, receiptId: string): Attachment | undefined {
    assertId(sessionId)
    const file = materialPath(receiptId)
    if (!existsSync(file)) return
    const meta = JSON.parse(readFileSync(file, 'utf8')) as Attachment
    if (meta.sessionId !== sessionId) return
    return meta
  }

  function attachmentPath(sessionId: string, receiptId: string) {
    return attachment(sessionId, receiptId)?.path
  }

  function inheritedAttachmentPath(sessionId: string, receiptId: string) {
    const live = openStored(sessionId)
    const file = materialPath(receiptId)
    if (!existsSync(file)) return
    const inherited = live.agent.session.deriveMessages().some(message =>
      message?.content?.some((block: any) => block?.attachment?.attachmentId === receiptId))
    if (inherited) return (JSON.parse(readFileSync(file, 'utf8')) as Attachment).path
  }

  async function storeAttachment(sessionId: string, input: { name: string; mimeType: string; bytes: Uint8Array }) {
    openStored(sessionId)
    if (!input.bytes.length || input.bytes.length > attachmentLimit) throw new Error('附件大小必须介于 1 字节和 30 MiB 之间')
    const id = randomUUID()
    const name = basename(input.name.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, 200) || 'attachment'
    const dir = join(filesDir, id)
    mkdirSync(dir, { mode: 0o700 })
    const path = join(dir, name === '.' || name === '..' ? 'attachment' : name)
    writeFileSync(path, input.bytes, { mode: 0o600, flag: 'wx' })
    const meta = { id, sessionId, name, path, mimeType: input.mimeType }
    writeJson(materialPath(id), meta)
    return meta
  }

  function preparePrompt(input: Pick<PiPrompt, 'sessionId' | 'content'>): PreparedPrompt {
    const lines: string[] = []
    const images: ImageContent[] = []
    const content: Record<string, unknown>[] = []
    for (const part of input.content) {
      if (part.type === 'text' && typeof part.text === 'string') {
        lines.push(part.text)
        content.push(part)
        continue
      }
      if (part.type !== 'file' || typeof part.receiptId !== 'string') throw new Error('不支持此消息内容')
      const file = attachment(input.sessionId, part.receiptId)
      if (!file) throw new Error('找不到当前会话的附件')
      if (allowedImages.has(file.mimeType)) {
        images.push({ type: 'image', mimeType: file.mimeType, data: readFileSync(file.path).toString('base64') })
        content.push({ type: 'image', attachment: { attachmentId: file.id, name: file.name } })
      } else {
        lines.push('附件 ' + JSON.stringify(file.name) + '：' + file.path)
        content.push({ type: 'file', attachment: { attachmentId: file.id, name: file.name } })
      }
    }
    const text = lines.join('\n\n')
    if (!text.trim() && !images.length) throw new Error('请输入消息或添加附件')
    return { text, images, content }
  }

  function checkedRead(live: Live) {
    const read = createReadToolDefinition(live.data.cwd)
    const original = read.execute.bind(read)
    return defineTool({
      ...read,
      async execute(...[id, args, signal, update, ctx]: Parameters<typeof read.execute>) {
        const path = await realpath(resolve(live.data.cwd, args.path))
        const attached = !isWithin(live.data.header.cwd, path) && live.agent.session.deriveMessages().some(message =>
          message?.content?.some((block: any) => {
            const receipt = block?.attachment?.attachmentId
            if (typeof receipt !== 'string') return false
            const metadata = materialPath(receipt)
            return existsSync(metadata) && (JSON.parse(readFileSync(metadata, 'utf8')) as Attachment).path === path
          }))
        if ((!isWithin(live.data.header.cwd, path) && !attached) || !(await stat(path)).isFile()) {
          throw new Error('请读取当前项目中的普通文件或本会话的附件')
        }
        return original(id, { ...args, path }, signal, update, ctx)
      },
    })
  }

  function loadNativeMessages(data: StoredSession, manager: SessionManager) {
    if (manager.getBranch().some(entry => entry.type === 'message')) return
    for (const event of data.events) {
      const msg = event.data.piMessage as Message | undefined
      if (msg) manager.appendMessage(msg)
    }
  }

  async function sdkFor(live: Live): Promise<AgentSession> {
    if (live.sdk) return live.sdk
    if (live.open) return live.open
    const opening = (async () => {
      const data = live.data
      if (data.permission === 'workspace-write' && !workspaceSandbox) {
        throw new Error('当前系统无法运行此会话的工作区写入沙箱')
      }
      await modelServices()
      const runtime = await services(data.cwd, live)
      const model = data.selection ? await requireModel(data.selection) : undefined
      const manager = data.nativeFile && existsSync(data.nativeFile)
        ? SessionManager.open(data.nativeFile, sessionsDir, data.cwd)
        : SessionManager.create(data.cwd, sessionsDir)
      loadNativeMessages(data, manager)
      const thinking = data.selection?.reasoningEffort
      const restricted = data.permission === 'read-only' || data.permission === 'workspace-write'
      const tools = getTools(live.agent)
      const read = restricted ? checkedRead(live) : undefined
      const allowedTools = read
        ? [read, ...tools.filter(tool => data.permission === 'workspace-write' || tool.name === 'get_comparison' ||
          (data.header.origin === 'subagent' && readOnlyTeamTools.has(tool.name)))]
        : tools
      const { session } = await createAgentSessionFromServices({
        services: runtime,
        sessionManager: manager,
        model,
        thinkingLevel: thinking && effortLevels.has(thinking) ? thinking as ThinkingLevel : undefined,
        ...(read ? { tools: allowedTools.map(tool => tool.name) } : {}),
        customTools: allowedTools,
      })
      session.agent.steeringMode = 'all'
      // SDK load may pick a profile fallback for empty panes. Keep the workbench's
      // explicit model selection separate and reject dispatch until one is chosen.
      if (data.title && manager.getSessionName() !== data.title) session.setSessionName(data.title)
      data.nativeFile = manager.getSessionFile()
      persist(data)
      live.unsubscribe = session.subscribe(event => handleSdkEvent(live, event))
      live.sdk = session
      return session
    })()
    live.open = opening
    try { return await opening } finally { live.open = undefined }
  }

  function nextTurn(live: Live) {
    const last = [...live.data.events].reverse().find(event => event.type === 'turn/start')
    return last === undefined ? 1 : Number(last.data.turn) + 1
  }

  function startTurn(live: Live) {
    if (live.turn !== undefined) return
    live.turn = nextTurn(live)
    live.lastOutcome = undefined
    live.lastError = undefined
    live.streamed = ''
    live.turnFiles = new Map()
    live.needsWorktreeScan = false
    for (const other of sessions.values()) {
      if (other === live || other.agent.status !== 'running') continue
      if (isWithin(live.data.cwd, other.data.cwd) || isWithin(other.data.cwd, live.data.cwd)) {
        other.turnFiles = undefined
        live.turnFiles = undefined
      }
    }
    append(live, 'turn/start', { turn: live.turn })
  }

  function markSharedWorktrees(live: Live) {
    const root = live.data.header.cwd
    for (const other of sessions.values()) {
      if (other === live || other.agent.status !== 'running') continue
      const otherRoot = other.data.header.cwd
      if ([otherRoot, other.data.cwd].some((directory) => isWithin(root, directory) || isWithin(directory, root))) {
        live.sharedWorktree = true
        other.sharedWorktree = true
      }
    }
  }

  async function worktreeEvidence(cwd: string): Promise<WorktreeEvidence> {
    if (!options.scanWorktree) throw new Error('工作树差异记录不可用')
    const files = new Map<string, EvidenceFile>()
    let bytes = 0
    const { repoRoot: root, head } = await options.scanWorktree(cwd, (file, content) => {
      const keep = file.mode !== '120000' && content.length <= maxEvidenceBytes && bytes + content.length <= maxBufferedEvidenceBytes
      files.set(file.path, { ...file, ...(keep ? { content } : {}) })
      if (keep) bytes += content.length
    })
    return { root, head, files }
  }

  async function recordShellWorkspaceChanges(live: Live) {
    const baseline = live.worktreeEvidence
    if (!baseline || live.turn === undefined || live.sharedWorktree) return
    const turn = live.turn
    const after = await worktreeEvidence(live.data.cwd).catch(() => undefined)
    if (!after || live.sharedWorktree || after.root !== baseline.root || after.head !== baseline.head) return
    const changes = new Map<string, FileDiff>()
    for (const file of new Set([...baseline.files.keys(), ...after.files.keys()])) {
      const previous = baseline.files.get(file)
      const current = after.files.get(file)
      if (previous?.oid === current?.oid && previous?.mode === current?.mode) continue
      const path = relative(live.data.cwd, join(after.root, file))
      const unavailable = [previous, current].find(item => item && !item.content)
      if (unavailable) {
        changes.set(path, { kind: unavailable.mode === '120000' ? 'binary' : 'oversized' })
      } else if (previous?.oid === current?.oid) {
        changes.set(path, { kind: 'text', before: true, after: true, hunks: [] })
      } else {
        const diff = fileDiff(path, previous?.content ?? null, current?.content ?? null)
        if (diff) changes.set(path, diff)
      }
    }
    // DSH merges direct file-tool observations for paths ignored by Git.
    for (const { path, diff } of directWorkspaceChanges(live)) {
      const fromRoot = relative(after.root, resolve(live.data.cwd, path)).split(sep).join('/')
      if (!baseline.files.has(fromRoot) && !after.files.has(fromRoot)) changes.set(path, diff)
    }
    if (changes.size) {
      live.turnFiles = undefined
      const observed = [...changes.entries()].sort(([a], [b]) => a.localeCompare(b))
        .slice(0, maxEvidenceFiles).map(([path, diff]) => ({ path, diff }))
      append(live, 'workspace/changes', { turn, cwd: live.data.cwd, changes: observed, total: changes.size,
        note: '根据独立工作树的轮次前后快照核对。' })
    }
  }

  function finishTurn(live: Live, reason: string, error?: string) {
    if (live.turn === undefined) return
    const turn = live.turn
    recordWorkspaceChanges(live, turn)
    live.turn = undefined
    live.streamed = ''
    append(live, 'turn/end', { turn, reason: { kind: reason, ...(error ? { message: error } : {}) } })
  }

  function trackFileChange(live: Live, name: string, args: unknown) {
    if (readTools.has(name) || live.sharedWorktree) return
    if ((name !== 'write' && name !== 'edit') || !args || typeof args !== 'object' ||
      !('path' in args) || typeof args.path !== 'string' || args.path.startsWith('~')) {
      live.needsWorktreeScan = true
      return
    }
    if (!live.turnFiles) return
    const path = resolve(live.data.cwd, args.path)
    if (live.turnFiles.has(path)) return
    if (live.turnFiles.size >= maxEvidenceFiles) {
      live.turnFiles = undefined
      live.needsWorktreeScan = true
      return
    }
    try { live.turnFiles.set(path, snapshotFile(live.data.cwd, path)) }
    catch {
      live.turnFiles = undefined
      live.needsWorktreeScan = true
    }
  }

  function directWorkspaceChanges(live: Live) {
    const files = live.turnFiles
    const changes: Array<{ path: string; diff: FileDiff }> = []
    try {
      for (const [path, before] of files ?? []) {
        const relativePath = relative(live.data.cwd, path)
        const diff = fileDiff(relativePath, before, snapshotFile(live.data.cwd, path))
        if (diff) changes.push({ path: relativePath, diff })
      }
    } catch { return [] }
    return changes
  }

  function recordWorkspaceChanges(live: Live, turn: number) {
    const changes = live.needsWorktreeScan || live.sharedWorktree ? [] : directWorkspaceChanges(live)
    live.turnFiles = undefined
    if (changes.length) append(live, 'workspace/changes', { turn, cwd: live.data.cwd, changes })
  }

  function recordMessage(live: Live, message: Message, request?: QueuedPrompt, time?: number) {
    const turn = live.turn
    const content = request ? preparePrompt(request).content : dshContent(message)
    const id = request?.id ?? randomUUID()
    if (message.role === 'user') {
      const source = request?.source ?? { kind: 'user' }
      const display = { id, role: 'user', source, content }
      append(live, 'user/message', { turn, ...display, message: display, piMessage: message }, 'append', time)
    } else if (message.role === 'assistant') {
      const display = { id, role: 'assistant', source: { model: message.model }, content }
      append(live, 'assistant/message', { turn, ...display, message: display, piMessage: message }, 'append', time)
      live.lastOutcome = message.stopReason
      live.lastError = message.errorMessage
      live.streamed = ''
    } else if (message.role === 'toolResult') {
      const source = { callId: message.toolCallId }
      const display = { id, role: 'tool', source, toolCallId: message.toolCallId, content, isError: message.isError }
      const exitCode = live.shellExits.get(message.toolCallId)
      live.shellExits.delete(message.toolCallId)
      const meta = Number.isInteger(exitCode) ? { exitCode, cwd: live.data.cwd } : { cwd: live.data.cwd }
      append(live, 'tool/result', { turn, ...display, message: display, piMessage: message, meta }, 'append', time)
    }
  }

  function requestForMessage(live: Live, message: Message) {
    for (const [id, submitted] of live.admittedSteers) {
      if (submitted !== message && (submitted.timestamp !== message.timestamp ||
        JSON.stringify(submitted.content) !== JSON.stringify(message.content))) continue
      const pending = live.data.nextStep.find(item => item.id === id)
      if (pending) removeQueue(live, pending, 'next-step', 'claimed')
      live.admittedSteers.delete(id)
      return pending
    }
    const active = live.active
    live.active = undefined
    return active
  }

  function handleSdkEvent(live: Live, event: AgentSessionEvent) {
    switch (event.type) {
      case 'agent_start':
        if (live.attached && live.turn === undefined) live.sharedWorktree = false
        markSharedWorktrees(live)
        startTurn(live)
        break
      case 'message_end':
        if (event.message.role === 'user' || event.message.role === 'assistant' || event.message.role === 'toolResult') {
          const request = event.message.role === 'user' ? requestForMessage(live, event.message) : undefined
          recordMessage(live, event.message, request)
        }
        break
      case 'message_update':
        if (event.message.role === 'assistant') {
          live.streamed = event.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
        }
        break
      case 'tool_execution_start':
        trackFileChange(live, event.toolName, event.args)
        append(live, 'tool/call', {
          turn: live.turn, callId: event.toolCallId, name: event.toolName, arguments: event.args,
        })
        break
      case 'tool_execution_end': {
        const structured = event.result.structuredContent
        if ((event.toolName === 'bash' || event.toolName === 'powershell') &&
          structured && !Array.isArray(structured) && typeof structured === 'object' &&
          typeof structured.exit_code === 'number' && Number.isSafeInteger(structured.exit_code)) {
          live.shellExits.set(event.toolCallId, structured.exit_code)
        }
        break
      }
    }
  }

  function scheduleAttached(live: Live) {
    const binding = live.attached
    const next = live.data.nextTurn[0]
    if (disposed || !binding || !next || binding.submitted.size || binding.retry) return
    if (!binding.source.isIdle() || binding.source.hasPending()) {
      binding.retry = setTimeout(() => {
        binding.retry = undefined
        scheduleAttached(live)
      }, 200)
      binding.retry.unref()
      return
    }
    submitAttached(live, next, 'next-turn')
  }

  function submitAttached(live: Live, request: QueuedPrompt, target: 'next-turn' | 'next-step') {
    const binding = live.attached
    if (!binding || binding.submitted.has(request.requestId)) return
    const unconfirmed = () => {
      const timer = binding.submitted.get(request.requestId)
      if (!timer) return
      clearTimeout(timer)
      binding.submitted.delete(request.requestId)
      binding.source.releaseUnconfirmed(request.requestId)
      removeQueue(live, request, target, 'unconfirmed')
      scheduleAttached(live)
    }
    const timer = setTimeout(unconfirmed, 20_000)
    timer.unref()
    binding.submitted.set(request.requestId, timer)
    try {
      const { text, images } = preparePrompt(request)
      const prompt = promptWithSkillReferences(live, request, text)
      void Promise.resolve(binding.source.send(prompt, images, request.mode, request.requestId)).catch(unconfirmed)
    } catch {
      unconfirmed()
    }
  }

  function detachLiveSession(sessionId: string) {
    const live = sessions.get(sessionId)
    const binding = live?.attached
    if (!live || !binding) return
    live.attached = undefined
    try {
      binding.unsubscribe()
      clearTimeout(binding.retry)
      for (const timer of binding.submitted.values()) clearTimeout(timer)
      for (const [target, requests] of [['next-turn', live.data.nextTurn], ['next-step', live.data.nextStep]] as const) {
        for (const request of [...requests]) {
          removeQueue(live, request, target, binding.submitted.has(request.requestId) ? 'unconfirmed' : 'canceled')
        }
      }
      finishTurn(live, 'interrupted')
      delete live.data.liveOwnerPid
      delete live.data.liveWriter
      persist(live.data)
    } finally { binding.releaseWriter() }
  }

  function syncAttachedSelection(live: Live, selection: PiSelection | undefined) {
    if (isDeepStrictEqual(live.data.selection, selection)) return
    live.data.selection = selection
    if (selection) append(live, 'model/selection', { ...selection })
    else persist(live.data)
  }

  function handleAttachedEvent(live: Live, event: PiLiveEvent) {
    const binding = live.attached
    if (!binding) return
    if (event.type === 'branch_changed') {
      detachLiveSession(live.data.header.id)
      return
    }
    if (event.type === 'selection') {
      syncAttachedSelection(live, event.selection)
      return
    }
    if (event.type === 'agent_settled') {
      const outcome = event.outcome ?? (live.lastOutcome === 'error' ? 'error' :
        live.lastOutcome === 'length' ? 'max-tokens' : live.lastOutcome === 'aborted' ? 'aborted' : 'completed')
      finishTurn(live, outcome, live.lastError)
      scheduleAttached(live)
      return
    }
    if (event.type === 'message_end') {
      const { message } = event
      if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'toolResult') return
      if (live.turn === undefined) startTurn(live)
      let request: QueuedPrompt | undefined
      if (message.role === 'user' && event.requestId) {
        const id = event.requestId
        const timer = binding.submitted.get(id)
        if (timer) {
          clearTimeout(timer)
          binding.submitted.delete(id)
          request = live.data.nextStep.find(item => item.requestId === id)
          if (request) removeQueue(live, request, 'next-step', 'claimed')
          else {
            request = live.data.nextTurn.find(item => item.requestId === id)
            if (request) removeQueue(live, request, 'next-turn', 'claimed')
          }
        }
      }
      recordMessage(live, message, request, message.timestamp)
      return
    }
    if (event.type === 'title') {
      live.data.title = event.title || 'Pi 当前会话'
      persist(live.data)
      return
    }
    handleSdkEvent(live, event)
  }

  async function attachLiveSession(source: PiLiveConnection) {
    const cwd = await checkedDirectory(source.cwd)
    const sessionId = 'pi-live-' + createHash('sha256').update(JSON.stringify([source.id, cwd])).digest('hex')
    if (sessions.get(sessionId)?.attached?.source === source) return sessionId
    if (sessions.get(sessionId)?.attached) throw new Error('这个 Pi 会话已连接到工作台')
    const releaseWriter = acquireWriter(sessionId)
    if (!releaseWriter) throw new Error('这个 Pi 会话已连接到工作台')
    try { return attachSessionUnderWriter(source, cwd, sessionId, releaseWriter) }
    catch (error) {
      releaseWriter()
      throw error
    }
  }

  function attachSessionUnderWriter(source: PiLiveConnection, cwd: string, sessionId: string,
    releaseWriter: NonNullable<ReturnType<typeof acquireWriter>>) {
    const saved = readDeletionState(sessionId)
    if (saved && hasLiveOwner(saved.data)) throw new Error('这个 Pi 会话已连接到工作台')
    const history = source.history.filter((message): message is Message =>
      message.role === 'user' || message.role === 'assistant' || message.role === 'toolResult')
    const live = existsSync(pathFor(sessionId))
      ? openStored(sessionId)
      : register({ header: { id: sessionId, cwd, origin: 'pi-live' }, cwd, title: source.title || 'Pi 当前会话',
        inheritedEventCount: 0, archived: false, liveSource: true, permission: 'danger-full-access', approval: 'never',
        selection: source.selection, events: [], nextTurn: [], nextStep: [] })
    if (!live.data.liveSource) throw new Error('会话 ID 已被占用')
    const existing = live.data.events.flatMap(event => event.data.piMessage ? [event.data.piMessage] : [])
    if (!isDeepStrictEqual(existing, history.slice(0, existing.length))) {
      throw new Error('Pi 对话历史已改写。请在当前分支重新打开工作台。')
    }
    const binding: NonNullable<Live['attached']> = { source, submitted: new Map(), unsubscribe: () => {}, releaseWriter }
    live.attached = binding
    try {
      live.data.title = source.title || live.data.title
      live.data.liveOwnerPid = process.pid
      live.data.liveWriter = releaseWriter.token
      replayHistory(live, history.slice(existing.length), source.isIdle())
      syncAttachedSelection(live, source.selection)
      persist(live.data)
      const detachEvents = source.subscribe(event => handleAttachedEvent(live, event))
      const witnesses = checkoutHooks(live, source)
      const detachTools = witnesses && source.observeTools?.(witnesses)
      binding.unsubscribe = () => { detachEvents(); detachTools?.() }
      for (const event of source.initialEvents) handleAttachedEvent(live, event)
    }
    catch (error) {
      try { detachLiveSession(sessionId) } catch { /* Preserve the attachment error. */ }
      throw error
    }
    return sessionId
  }

  function enqueue(live: Live, request: QueuedPrompt, target: 'next-turn' | 'next-step') {
    const queue = target === 'next-turn' ? live.data.nextTurn : live.data.nextStep
    const start = queue.push(request) - 1
    try { append(live, 'agent/inbox/spliced', { target, start, removedCount: 0, inserted: [request] }) }
    catch (error) { queue.splice(start, 1); throw error }
  }

  function removeQueue(live: Live, request: QueuedPrompt, target: 'next-turn' | 'next-step', outcome: string) {
    const queue = target === 'next-turn' ? live.data.nextTurn : live.data.nextStep
    const start = queue.findIndex(item => item.id === request.id)
    if (start < 0) return
    queue.splice(start, 1)
    try { append(live, 'agent/inbox/spliced', { target, start, removedCount: 1, inserted: [], outcome }) }
    catch (error) { queue.splice(start, 0, request); throw error }
  }

  function schedule(live: Live) {
    if (live.data.liveSource) { scheduleAttached(live); return }
    if (disposed || live.running || hasRunningOwner(live.data) || live.data.archived || !live.data.nextTurn.length) return
    const releaseWriter = acquireWriter(live.data.header.id)
    if (!releaseWriter) throw writerBusy()
    const request = live.data.nextTurn[0]
    try {
      live.sharedWorktree = false
      markSharedWorktrees(live)
      live.data.runningOwnerPid = process.pid
      live.data.runningWriter = releaseWriter.token
      persist(live.data)
    } catch (error) {
      delete live.data.runningOwnerPid
      delete live.data.runningWriter
      releaseWriter()
      throw error
    }
    const running = (async () => {
      try {
        const sdk = await sdkFor(live)
        if (!live.data.nextTurn.some(item => item.id === request.id)) return
        const input = preparePrompt(request)
        removeQueue(live, request, 'next-turn', 'claimed')
        live.active = request
        if (live.data.permission === 'workspace-write' && !live.sharedWorktree) {
          const evidence = await worktreeEvidence(live.data.cwd).catch(() => undefined)
          if (evidence?.root === live.data.header.cwd) live.worktreeEvidence = evidence
        }
        if (live.aborting) throw new Error('已取消当前轮次')
        await sdk.prompt(promptWithSkillReferences(live, request, input.text), {
          images: input.images, source: 'extension', expandPromptTemplates: false,
          preflightResult: () => { if (live.aborting) void sdk.abort() },
        })
        if (live.turn === undefined && live.active === request) throw new Error('Pi 未开始处理消息')
        const outcome = live.aborting || live.lastOutcome === 'aborted' ? 'aborted' :
          live.lastOutcome === 'error' ? 'error' : live.lastOutcome === 'length' ? 'max-tokens' : 'completed'
        if (live.needsWorktreeScan) await recordShellWorkspaceChanges(live)
        finishTurn(live, outcome, live.lastError)
      } catch (error) {
        if (live.active !== request && !live.data.nextTurn.some(item => item.id === request.id)) return
        removeQueue(live, request, 'next-turn', 'claimed')
        if (live.turn === undefined) startTurn(live)
        if (live.active === request || !live.data.events.some(event =>
          event.type === 'user/message' && event.data.source?.rpcId === request.requestId)) {
          const message: Message = { role: 'user', content: [{ type: 'text', text: '' }], timestamp: Date.now() }
          try { recordMessage(live, message, request) } catch {
            const display = { id: request.id, role: 'user', source: request.source, content: request.content }
            append(live, 'user/message', { turn: live.turn, ...display, message: display }, 'append')
          }
        }
        finishTurn(live, live.aborting ? 'aborted' : 'error', failure(error))
      } finally {
        try {
          live.active = undefined
          live.aborting = false
          live.running = undefined
          live.worktreeEvidence = undefined
          live.sharedWorktree = false
          for (const pending of [...live.data.nextStep]) {
            removeQueue(live, pending, 'next-step', 'recovered')
            enqueue(live, { ...pending, mode: 'queue' }, 'next-turn')
          }
          live.admittedSteers.clear()
          live.shellExits.clear()
          live.sdk?.agent.clearSteeringQueue()
          delete live.data.runningOwnerPid
          delete live.data.runningWriter
          persist(live.data)
          schedule(live)
        } finally { releaseWriter() }
      }
    })()
    live.running = running
    void running.catch(error => console.error('Qask session:', failure(error)))
  }

  async function prompt(input: PiPrompt, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (disposed) throw new Error('工作台服务已关闭')
    assertId(input.requestId)
    return editSession(input.sessionId, live => admitPrompt(live, input, signal))
  }

  function admitPrompt(live: Live, input: PiPrompt, signal?: AbortSignal) {
    if (live.data.archived) throw new Error('此会话已归档')
    if (input.mode !== 'queue' && input.mode !== 'steer') throw new Error('无效的发送方式')
    if (!Array.isArray(input.content)) throw new Error('无效的消息内容')
    if (live.data.events.some(event =>
      (event.type === 'user/message' && event.data.source?.rpcId === input.requestId) ||
      (event.type === 'agent/inbox/spliced' && event.data.inserted?.some((item: QueuedPrompt) =>
        item.source.rpcId === input.requestId)))) {
      schedule(live)
      return { accepted: true }
    }
    if (!live.data.selection) throw unavailable('请先选择模型')
    const prepared = preparePrompt(input)
    signal?.throwIfAborted()
    const request: QueuedPrompt = { ...input, id: randomUUID(),
      source: { ...input.source ?? { kind: 'user' }, rpcId: input.requestId } }
    if (live.data.liveSource && !live.attached) throw new Error('请在原 Pi 会话运行 /qask 重新连接')
    if (live.attached) {
      if (input.mode === 'steer' && !live.attached.source.isIdle()) {
        enqueue(live, request, 'next-step')
        submitAttached(live, request, 'next-step')
      } else {
        enqueue(live, request, 'next-turn')
        scheduleAttached(live)
      }
    } else if (input.mode === 'steer' && live.running && live.sdk?.isStreaming && !live.aborting) {
      const message: Message = {
        role: 'user', content: [{ type: 'text', text: promptWithSkillReferences(live, request, prepared.text) },
          ...prepared.images], timestamp: Date.now(),
      }
      enqueue(live, request, 'next-step')
      live.admittedSteers.set(request.id, message)
      live.sdk.agent.steer(message)
    } else {
      enqueue(live, request, 'next-turn')
      schedule(live)
    }
    return { accepted: true }
  }

  async function cancel(sessionId: string, messageId: string) {
    return editSession(sessionId, live => cancelPending(live, messageId))
  }

  function cancelPending(live: Live, messageId: string) {
    const matches = (item: QueuedPrompt) => item.id === messageId || item.requestId === messageId
    const nextTurnRequest = live.data.nextTurn.find(matches)
    if (nextTurnRequest) {
      if (live.attached?.submitted.has(nextTurnRequest.requestId)) return false
      removeQueue(live, nextTurnRequest, 'next-turn', 'canceled')
      return true
    }
    const nextStepRequest = live.data.nextStep.find(matches)
    const agent = live.sdk?.agent
    const message = nextStepRequest && live.admittedSteers.get(nextStepRequest.id)
    if (!nextStepRequest || !agent || !message) return false
    const waiting = agent.peekQueuedMessages()
    if (!waiting.includes(message)) return false
    removeQueue(live, nextStepRequest, 'next-step', 'canceled')
    live.admittedSteers.delete(nextStepRequest.id)
    agent.clearSteeringQueue()
    for (const pending of live.admittedSteers.values()) {
      if (waiting.includes(pending)) agent.steer(pending)
    }
    return true
  }

  async function stop(sessionId: string) {
    return editSession(sessionId, async live => {
      if (live.attached && !live.attached.source.isIdle()) {
        live.attached.source.abort()
        return true
      }
      if (!live.running) return false
      live.aborting = true
      await live.sdk?.abort()
      return true
    })
  }

  async function doCreate(id: string, options: PiCreateOptions) {
    const existing = sessions.get(id)
    if (existing || existsSync(pathFor(id))) throw new Error('会话 ID 已存在')
    const cwd = await checkedDirectory(options.meta?.cwd ?? process.cwd())
    const events = options.seed ? structuredClone(options.seed) : []
    const last = (type: string) => events.findLast(event => event.type === type)?.data
    const actualCwd = await checkedDirectory(last('working-directory/change')?.cwd ?? cwd)
    const mode = last('sandbox/mode')?.mode
    if (mode === 'workspace-write' && !workspaceSandbox) throw new Error('此 Pi 工作台没有可验证的工作区写入沙箱')
    const owner = events[(options.inheritedEventCount ?? 0) + 1]
    const modelEvents = owner?.type === 'plugin:dsh-multipane/comparison-candidate' && owner.data.taskModelManaged === true
      ? events.slice(options.inheritedEventCount ?? 0) : events
    const explicit = selected(options.agentOptions) ?? selected(modelEvents.findLast(event => event.type === 'model/selection')?.data)
    const permission = mode === 'read-only' || mode === 'workspace-write' ? mode : 'danger-full-access'
    if (permission !== 'danger-full-access' && !isWithin(cwd, actualCwd)) {
      throw new Error('受限会话的工作目录必须保留在授权目录内')
    }
    const data: StoredSession = {
      header: { ...options.meta, id, cwd }, cwd: actualCwd, inheritedEventCount: options.inheritedEventCount ?? 0,
      archived: false, title: '', selection: explicit, permission, approval: permission === 'workspace-write' ? 'ask' : 'never',
      events, nextTurn: [], nextStep: [],
    }
    if (!options.agentOptions && !data.selection) {
      const { modelRuntime, settingsManager } = await modelServices()
      const defaultProvider = settingsManager.getDefaultProvider()
      const defaultId = settingsManager.getDefaultModel()
      const available = await modelRuntime.getAvailable()
      const preferred = available.find(model => model.provider === defaultProvider && model.id === defaultId)
      data.selection = selectionOf(preferred ?? available[0], settingsManager.getDefaultThinkingLevel())
    }
    const live = register(data)
    try {
      await options.setup?.(live.agent.ctx, live.agent)
      for (const listener of createdListeners) await listener({ agent: live.agent })
      persist(data)
    } catch (error) {
      sessions.delete(id)
      throw error
    }
    return { agent: live.agent, dispose: async () => { if (live.running) await stop(id); closeSdk(live) } }
  }

  function create(options: PiCreateOptions) {
    const id = options.sessionId ?? randomUUID()
    assertId(id)
    if (creating.has(id)) throw new Error('会话正在创建')
    const cwd = options.meta?.cwd ?? process.cwd()
    const seededCwd = options.seed?.findLast(event => event.type === 'working-directory/change')?.data?.cwd
    creating.set(id, { cwd: resolve(cwd), workingDirectory: typeof seededCwd === 'string' ? resolve(seededCwd) : resolve(cwd) })
    return doCreate(id, options).finally(() => creating.delete(id))
  }

  async function resolveAgent(sessionId: string) {
    try {
      const live = openStored(sessionId)
      schedule(live)
      return { agent: live.agent }
    } catch (error) { return { error: { message: failure(error) } } }
  }

  function get(sessionId: string) {
    if (!sessions.has(sessionId)) return
    try { return openStored(sessionId).agent }
    catch (error) {
      if ((error as {code?: unknown}).code === 'SESSION_QUERY_SESSION_NOT_FOUND') return
      throw error
    }
  }

  function observe(sessionId: string) {
    const wasLoaded = sessions.has(sessionId)
    const { data, agent } = openStored(sessionId)
    return {
      header: data.header, events: agent.session.snapshotEvents(), inheritedEventCount: data.inheritedEventCount,
      projections: { values: { workingDirectory: data.cwd, modelSelection: { next: data.selection }, agentPreset: data.header.agentPreset } },
      source: wasLoaded ? 'live' : 'disk',
    }
  }

  function readConversation(sessionId: string, knownHistory: unknown) {
    const live = openStored(sessionId)
    const { data, agent, historyId, transcriptSeq, attached } = live
    const historyRevision = historyId + ':' + transcriptSeq
    return {
      historyRevision, events: knownHistory === historyRevision ? undefined : agent.session.snapshotEvents(),
      streaming: agent.liveReply, model: agent.model.current(), status: agent.status,
      queue: [...agent.inbox.nextTurn, ...agent.inbox.nextStep],
      connection: data.liveSource ? attached ? 'connected' as const : 'disconnected' as const : undefined,
      teamMember: data.header.origin === 'subagent', archived: data.archived,
    }
  }

  function listSessions() {
    return readdirSync(sessionsDir).filter(name => name.endsWith('.json')).flatMap(name => {
      const id = name.slice(0, -5)
      const agent = get(id)
      const data = sessions.get(id)?.data ?? readStoredSnapshot(id)?.data
      if (!data) return []
      return [{
        id, cwd: data.header.cwd, workingDirectory: data.cwd, title: data.title, archived: data.archived,
        origin: data.header.origin, parentSession: data.header.parentSession, model: data.selection,
        status: agent?.status ?? (hasRunningOwner(data) ? 'running' as const : 'idle' as const),
      }]
    })
  }

  async function importSession(file: string, cwd: string, leafId?: string) {
    const project = await checkedDirectory(cwd)
    const input = readFileSync(file, 'utf8')
    const entries = parseSessionEntries(input)
    const first = entries[0]
    if (first?.type !== 'session') throw new Error('无效的 Pi 会话文件')
    const native = SessionManager.inMemory(project, undefined, entries)
    const branch = native.getBranch(leafId)
    const fingerprint = createHash('sha256').update(JSON.stringify([first.id, project, branch])).digest('hex')
    const id = 'pi-import-' + fingerprint
    if (existsSync(pathFor(id))) return id
    const context = buildSessionContext(branch)
    const lastAnswer = context.messages.findLast(message => message.role === 'assistant')
    const importModel = context.model ?? (lastAnswer?.role === 'assistant' &&
      { provider: lastAnswer.provider, modelId: lastAnswer.model })
    const { agent } = await create({
      sessionId: id, meta: { cwd: project },
      agentOptions: importModel ? {
        provider: importModel.provider, model: importModel.modelId, reasoningEffort: context.thinkingLevel,
      } : {},
    })
    const live = openStored(agent.session.id)
    live.data.title = native.getSessionName() ?? 'Pi 会话快照'
    replayHistory(live, branch.flatMap(entry => entry.type === 'message' &&
      (entry.message.role === 'user' || entry.message.role === 'assistant' || entry.message.role === 'toolResult')
      ? [entry.message] : []), true)
    persist(live.data)
    return id
  }

  function replayHistory(live: Live, messages: readonly Message[], settled: boolean) {
    for (const [index, message] of messages.entries()) {
      if (message.role === 'user') {
        if (live.turn !== undefined) finishTurn(live, live.lastOutcome === 'error' ? 'error' : 'completed')
        startTurn(live)
      }
      if (live.turn === undefined) startTurn(live)
      live.turnFiles = undefined
      recordMessage(live, message, undefined, message.timestamp)
      if (message.role === 'assistant' && message.stopReason !== 'toolUse' && (settled || index < messages.length - 1)) {
        finishTurn(live, message.stopReason === 'stop' ? 'completed' : message.stopReason)
      }
    }
    if (settled && live.turn !== undefined) finishTurn(live, 'interrupted')
  }

  async function setDirectory(session: PiRuntimeSession, cwd: string) {
    const directory = await checkedDirectory(cwd)
    return editSession(session.id, live => {
      if (live.data.liveSource) throw new Error('Pi 当前会话的目录由终端管理')
      if (live.running || live.agent.inbox.hasPending) throw new Error('请等会话空闲后再切换目录')
      if (live.data.permission !== 'danger-full-access' && !isWithin(live.data.header.cwd, directory)) {
        throw new Error('受限会话的工作目录必须保留在授权目录内')
      }
      const previous = live.data.cwd
      live.data.cwd = directory
      try { append(live, 'working-directory/change', { cwd: directory }) }
      catch (error) { live.data.cwd = previous; throw error }
      closeSdk(live)
      return directory
    })
  }

  function rename(session: PiRuntimeSession, title: string) {
    editSession(session.id, live => {
      const previous = live.data.title
      live.data.title = title.trim()
      try { persist(live.data) }
      catch (error) { live.data.title = previous; throw error }
      if (live.data.title) live.sdk?.setSessionName(live.data.title)
    })
  }

  function archive(sessionId: string, archived: boolean) {
    return withWriter(sessionId, () => archiveUnderWriter(sessionId, archived))
  }

  function archiveUnderWriter(sessionId: string, archived: boolean) {
    const saved = readDeletionState(sessionId)
    if (!saved) throw missingSession(sessionId)
    const live = sessions.get(sessionId)
    if (saved.data.liveSource) throw new Error('Pi 当前会话由终端管理')
    if (sessionActivity(saved.data, live)) throw new Error('请等会话空闲后再归档')
    saved.requireCurrent()
    if (!live || !isDeepStrictEqual(live.data, saved.data)) {
      if (live) {
        closeSdk(live)
        sessions.delete(sessionId)
      }
      writeJson(saved.path, { ...saved.data, archived })
      return
    }
    const before = live.data.archived
    live.data.archived = archived
    try { persist(live.data) }
    catch (error) { live.data.archived = before; throw error }
    if (archived) closeSdk(live)
  }

  const invalidDeletionStorage = () => new NativeSessionDeleteError('unsupported', '无法确认此 Pi 会话的存储位置。')

  function deletionDirectory() {
    if (!lstatSync(sessionsDir, { throwIfNoEntry: false })?.isDirectory() ||
        realpathSync(sessionsDir) !== canonicalSessionsDir) throw invalidDeletionStorage()
    return canonicalSessionsDir
  }

  function readDeletionState(sessionId: string) {
    if (!opaqueId.test(sessionId)) throw invalidDeletionStorage()
    const path = join(deletionDirectory(), sessionId + '.json')
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) return
    if (!info.isFile() || info.nlink !== 1) throw invalidDeletionStorage()
    const stale = () => new NativeSessionDeleteError('stale', '会话记录已变化，请重新确认操作。')
    const requireCurrent = () => {
      const current = lstatSync(path, { throwIfNoEntry: false })
      if (!current?.isFile() || current.nlink !== 1 || current.dev !== info.dev ||
          current.ino !== info.ino || current.ctimeMs !== info.ctimeMs) throw stale()
    }
    let raw: Buffer
    try {
      const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try { raw = readFileSync(file) } finally { closeSync(file) }
    }
    catch (error) {
      if (['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw stale()
      throw error
    }
    requireCurrent()
    let data: StoredSession
    try { data = JSON.parse(raw.toString()) } catch { throw invalidDeletionStorage() }
    if (data?.header?.id !== sessionId || typeof data.header.cwd !== 'string' || !isAbsolute(data.header.cwd) ||
        typeof data.cwd !== 'string' || !isAbsolute(data.cwd) ||
        !Array.isArray(data.events) || !Array.isArray(data.nextTurn) || !Array.isArray(data.nextStep)) {
      throw invalidDeletionStorage()
    }
    return {
      data, path, requireCurrent,
      // An atomically replaced or recreated record is a new revision even if its contents match.
      get revision() {
        return createHash('sha256').update(JSON.stringify([info.dev, info.ino, info.ctimeMs])).update(raw).digest('hex')
      },
    }
  }

  function sessionActivity(data: StoredSession, live: Live | undefined) {
    if (live?.attached || hasLiveOwner(data)) {
      return '此会话仍连接到 Pi 终端，请先断开工作台连接。'
    }
    const latestTurn = data.events.findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
    if (creating.has(data.header.id) || live?.open || live?.running || live?.active || live?.turn !== undefined ||
        hasRunningOwner(data) ||
        latestTurn?.type === 'turn/start' || data.nextTurn.length || data.nextStep.length) {
      return '会话仍在运行或有待发消息，请处理后再删除。'
    }
  }

  /** Read only the native SDK header. Native histories need not be opened or imported to protect a branch. */
  function nativeSessionDirectory(path: string) {
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(file).isFile()) throw invalidDeletionStorage()
      const block = Buffer.alloc(4096)
      const chunks: Buffer[] = []
      for (let total = 0; total < 1024 * 1024;) {
        const size = readSync(file, block, 0, block.length, null)
        const end = block.subarray(0, size).indexOf(10)
        chunks.push(Buffer.from(block.subarray(0, end < 0 ? size : end)))
        if (!size || end >= 0) {
          const header = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (header?.type !== 'session' || typeof header.id !== 'string' || !header.id ||
              typeof header.cwd !== 'string' || !isAbsolute(header.cwd)) throw invalidDeletionStorage()
          return header.cwd as string
        }
        total += size
      }
      throw invalidDeletionStorage()
    } finally { closeSync(file) }
  }

  /** Unlike the sidebar catalog, a proof of absence must account for every saved session. */
  function referencedWorktreePaths(): Set<string> {
    const paths = new Set<string>()
    const add = (header: string, current: string) => { paths.add(header); paths.add(current) }
    for (const session of creating.values()) add(session.cwd, session.workingDirectory)
    for (const {data} of sessions.values()) add(data.header.cwd, data.cwd)
    for (const file of readdirSync(deletionDirectory())) {
      if (!file.endsWith('.json')) continue
      const saved = readDeletionState(file.slice(0, -5))
      if (!saved) throw invalidDeletionStorage()
      add(saved.data.header.cwd, saved.data.cwd)
    }
    const nativeRoot = join(agentDir, 'sessions')
    const override = options.agentDir === undefined ? process.env.PI_CODING_AGENT_SESSION_DIR : undefined
    const roots = [...new Set([nativeRoot, ...(override ? [resolve(override)] : [])])]
    for (const root of roots) {
      if (!lstatSync(root, {throwIfNoEntry: false})) continue
      const folders = [realpathSync(root)]
      for (const entry of readdirSync(folders[0], {withFileTypes: true})) {
        if (entry.isDirectory() || entry.isSymbolicLink() && !entry.name.endsWith('.jsonl')) {
          folders.push(realpathSync(join(folders[0], entry.name)))
        }
      }
      for (const folder of new Set(folders)) {
        for (const file of readdirSync(folder)) {
          if (file.endsWith('.jsonl')) paths.add(nativeSessionDirectory(join(folder, file)))
        }
      }
    }
    return paths
  }

  function activeWorktreeSessions(cwd: string) {
    const inside = (directory: string) => isWithin(cwd, directory)
    const active = new Set<string>()
    for (const [id, session] of creating) {
      if (inside(session.cwd) || inside(session.workingDirectory)) active.add(id)
    }
    for (const file of readdirSync(deletionDirectory())) {
      if (!file.endsWith('.json')) continue
      const id = file.slice(0, -5)
      const saved = readDeletionState(id)
      if (!saved) continue
      const { data } = saved
      if ((inside(data.header.cwd) || inside(data.cwd)) && sessionActivity(data, sessions.get(id))) active.add(id)
    }
    return [...active]
  }

  function deletionTarget(sessionId: string, options: NativeSessionDeletionOptions = {}) {
    const saved = readDeletionState(sessionId)
    if (!saved) return
    const { data, revision } = saved
    if (options.expectedRevision !== undefined && revision !== options.expectedRevision) {
      throw new NativeSessionDeleteError('stale', '会话记录已变化，请重新确认删除。')
    }
    if (options.parentSessionId === undefined && data.header.origin === 'subagent') {
      throw new NativeSessionDeleteError('unsupported', '此子任务由上级会话管理，可随所属组合一起删除。')
    }
    if (options.parentSessionId !== undefined &&
        (data.header.origin !== 'subagent' || data.header.parentSession !== options.parentSessionId ||
          !readDeletionState(options.parentSessionId))) {
      throw new NativeSessionDeleteError('stale', '子会话的上级会话已变化，请重新确认删除。')
    }
    const live = sessions.get(sessionId)
    const blockedReason = sessionActivity(data, live)
    const artifactDirectories = [...new Set([data.header.cwd, data.cwd, ...data.events.flatMap(event =>
      event.type === 'working-directory/change' && typeof event.data?.cwd === 'string' && isAbsolute(event.data.cwd)
        ? [event.data.cwd] : [])])]
    return { data, path: saved.path, requireCurrent: saved.requireCurrent, live,
      preview: { sessionId, title: data.title || '未命名会话', cwd: data.cwd,
      artifactDirectories, revision, requiresRestart: false, blockedReason } }
  }

  function ownedSdkLog(data: StoredSession) {
    const file = data.nativeFile
    if (data.liveSource || typeof file !== 'string' || !isAbsolute(file)) return
    const directory = deletionDirectory()
    if (dirname(file) !== sessionsDir && dirname(file) !== directory) return
    const filename = basename(file)
    if (!sdkLogFilename.test(filename)) throw invalidDeletionStorage()
    const path = join(directory, filename)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) return
    if (!info.isFile() || info.nlink !== 1) throw invalidDeletionStorage()
    return path
  }

  function removeSession(sessionId: string, options: NativeSessionDeletionOptions, hasPendingApproval: () => boolean) {
    return withWriter(sessionId, () => removeSessionUnderWriter(sessionId, options, hasPendingApproval))
  }

  function removeSessionUnderWriter(sessionId: string, options: NativeSessionDeletionOptions, hasPendingApproval: () => boolean) {
    const target = deletionTarget(sessionId, options)
    if (!target) return // The shared deletion service may be retrying after the record was removed.
    if (target.preview.blockedReason || hasPendingApproval()) {
      throw new NativeSessionDeleteError('busy', target.preview.blockedReason ?? '会话还有待处理的工作区审批。')
    }
    const nativePath = ownedSdkLog(target.data)
    if (target.live) closeSdk(target.live)
    target.requireCurrent()
    // Leave the authoritative Qask record in place if unlinking the SDK copy fails.
    if (nativePath) unlinkSync(nativePath)
    unlinkSync(target.path)
    sessions.delete(sessionId)
  }

  function sessionDescendants(sessionId: string) {
    const children = new Map<string, Array<{sessionId: string; parentSessionId: string; external?: true}>>()
    for (const file of readdirSync(deletionDirectory())) {
      if (!file.endsWith('.json')) continue
      const id = file.slice(0, -5)
      const saved = readDeletionState(id)
      const parent = saved?.data.header.parentSession
      if (!parent) continue
      const siblings = children.get(parent) ?? []
      siblings.push({ sessionId: id, parentSessionId: parent, ...(saved.data.header.origin !== 'subagent' && { external: true }) })
      children.set(parent, siblings)
    }
    const seen = new Set([sessionId])
    const pending = [sessionId]
    const result: Array<{sessionId: string; parentSessionId: string; external?: true}> = []
    for (const parent of pending) {
      for (const member of children.get(parent) ?? []) {
        if (seen.has(member.sessionId)) throw invalidDeletionStorage()
        seen.add(member.sessionId)
        result.push(member)
        if (!member.external) pending.push(member.sessionId)
      }
    }
    return result
  }

  function setWorkspacePermission(session: PiRuntimeSession, permission: 'read-only' | 'workspace-write') {
    return editSession(session.id, live => updateWorkspacePermission(live, permission))
  }

  function updateWorkspacePermission(live: Live, permission: 'read-only' | 'workspace-write') {
    if (live.data.liveSource) throw new Error('Pi 当前会话的工具权限由终端管理')
    if (live.agent.status !== 'idle' || live.agent.inbox.hasPending || live.data.archived) {
      throw new Error('请等会话空闲后再更改权限')
    }
    if (permission === 'workspace-write' && !workspaceSandbox) {
      throw new Error('此 Pi 工作台没有可验证的工作区写入沙箱')
    }
    closeSdk(live)
    live.data.permission = permission
    live.data.approval = permission === 'workspace-write' ? 'ask' : 'never'
    append(live, 'permission/preset', { preset: permission })
    append(live, 'sandbox/mode', { mode: permission })
    append(live, 'approval/policy', { policy: live.data.approval })
  }

  function on(event: 'session/event', listener: (session: PiRuntimeSession, event: WorkbenchEvent) => unknown): () => void
  function on(event: 'agent/created', listener: (event: { agent: PiRuntimeAgent }) => unknown): () => void
  function on(event: 'session/event' | 'agent/created', listener: any) {
    const set = event === 'session/event' ? eventListeners : createdListeners
    set.add(listener)
    return () => set.delete(listener)
  }

  return {
    create, resolveAgent, get, observe, readConversation, listSessions, importSession, models, requireModel, requireSessionModel, setWorkspacePermission,
    sessionSkillReferences,
    sessionDirectory: (id: string) => readSessionData(id).cwd,
    attachLiveSession, detachLiveSession, activeWorktreeSessions, referencedWorktreePaths,
    sessionExists: (id: string) => creating.has(id) || sessions.has(id) || Boolean(readDeletionState(id)),
    sessionArchived: (id: string) => readDeletionState(id)?.data.archived,
    sessionDeletion: {
      preview(id: string, options?: NativeSessionDeletionOptions) {
        const target = deletionTarget(id, options)
        if (target && !target.preview.blockedReason) ownedSdkLog(target.data)
        return target?.preview
      },
      remove: removeSession,
      descendants: sessionDescendants,
    },
    connectionState(id: string) {
      const live = openStored(id)
      return live.data.liveSource ? live.attached ? 'connected' : 'disconnected' : undefined
    },
    prompt, cancel, stop, setDirectory, rename, archive, storeAttachment, attachment, attachmentPath, inheritedAttachmentPath, on,
    workspaceChanges: {
      summary(sessionId: string, seq: number) {
        const event = openStored(sessionId).data.events[seq]
        if (event?.type !== 'workspace/changes') return
        const changes = event.data.changes as Array<{ path: string }>
        return { cwd: event.data.cwd as string, files: changes.map(({ path }) => ({ path })),
          total: event.data.total ?? changes.length, ...(event.data.note ? { note: event.data.note } : {}) }
      },
      async diff(sessionId: string, seq: number, index: number, signal: AbortSignal): Promise<FileDiff | undefined> {
        signal.throwIfAborted()
        const event = openStored(sessionId).data.events[seq]
        return event?.type === 'workspace/changes' ? event.data.changes[index]?.diff : undefined
      },
    },
    flush(session: PiRuntimeSession) { openStored(session.id) },
    policy(session?: PiRuntimeSession) {
      const live = session && openStored(session.id)
      return {
        mode: live?.data.permission ?? 'danger-full-access',
        workspaceRoot: live?.data.header.cwd ?? dataDir, additionalWritableRoots: [],
      }
    },
    approval(session: PiRuntimeSession) { return openStored(session.id).data.approval },
    appendEvent(sessionId: string, type: string, data: WorkbenchEvent['data'], surfaceOp?: 'append') {
      return editSession(sessionId, live => append(live, type, { turn: live.turn, ...data }, surfaceOp))
    },
    setServiceLookup(lookup: typeof serviceLookup) { serviceLookup = lookup },
    setTools(factory: typeof getTools) { getTools = factory },
    setSystemContext(getContext: typeof systemContext) { systemContext = getContext },
    async dispose() {
      disposed = true
      for (const id of sessions.keys()) detachLiveSession(id)
      await Promise.all([...sessions.values()].map(async live => {
        if (live.running) {
          live.aborting = true
          await live.sdk?.abort()
          await live.running
        }
        closeSdk(live)
      }))
      await registry?.modelRuntime.settleCredentialWrites()
    },
  }
}

export type PiRuntime = ReturnType<typeof createPiRuntime>

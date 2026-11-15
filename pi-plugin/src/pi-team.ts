import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, posix, relative, sep } from 'node:path'
import { latestSafeBoundary } from '../../workbench-core/src/native-events.ts'
import type { ComparisonNativeEvent } from '../../workbench-core/src/host.js'
import type { PiPrompt, PiRuntime, PiRuntimeAgent, PiSelection, WorkbenchEvent } from './pi-runtime.js'

const memberEvent = 'qask:team/member'
const taskEvent = 'qask:team/task'
const maxMembers = 12
const maxActive = 4
const maxDepth = 3
const maxTasks = 64
const maxQueue = 12
const namePattern = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u
const taskStates = ['pending', 'in_progress', 'completed'] as const

type ChildMode = 'one-shot' | 'continuable'
type TaskStatus = typeof taskStates[number]
type TeamSource = { kind: 'agent'; senderSessionId: string }
type Prompt = PiPrompt & { source?: TeamSource }
type Agent = PiRuntimeAgent
type SessionRow = ReturnType<PiRuntime['listSessions']>[number]
type MemberHeader = { id: string; origin?: string; parentSession?: string }
type Member = { id: string; parentId: string; rootId: string; name: string; mode: ChildMode; depth: number }
type Task = {
  id: string; subject: string; description: string; owner?: string; status: TaskStatus | 'deleted'; creator: string
  revision: number; blockedBy: string[]; writeScopes: string[]
}
type Execution = { agent: Agent; signal?: AbortSignal }
type Runtime = Pick<PiRuntime, 'get' | 'observe' | 'listSessions' | 'policy' | 'approval' | 'create' | 'stop' | 'rename' | 'requireModel' | 'models' | 'on'> & {
  appendEvent(sessionId: string, type: string, data: Record<string, unknown>): WorkbenchEvent
  prompt(input: Prompt, signal?: AbortSignal): Promise<{ accepted: boolean }>
}
type Tool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute(args: Record<string, unknown>, execution: Execution): Promise<unknown> | unknown
}
type Register = { register(tool: Tool): void }

const textSchema = { type: 'string' }
const integerSchema = { type: 'integer' }
const modelSchema = { type: 'object', properties: { provider: textSchema, model: textSchema },
  required: ['provider', 'model'], additionalProperties: false }
const arraySchema = { type: 'array', items: textSchema, maxItems: 32 }
const taskActions = ['claim', 'release', 'edit', 'set_dependencies', 'complete', 'reopen', 'reassign', 'delete'] as const
const taskStatusSchema = { type: 'string', enum: [...taskStates] }
const addressSchema = { target: textSchema, agent_id: textSchema }

function definition(description: string, properties: Record<string, unknown>, required: string[]) {
  return { description, parameters: { type: 'object', properties, required, additionalProperties: false } }
}

const spawnProperties = { name: textSchema, prompt: textSchema, model: modelSchema }
const toolDefinitions = {
  spawn_teammate: definition('由主会话启动一个可继续的 Pi 队友。使用 wait_agent 取回结果。', {
    ...spawnProperties, description: textSchema, context: { type: 'string', enum: ['fresh', 'fork'] },
  }, ['name', 'prompt']),
  subagent: definition('在此路线启动一次性 Pi 子任务并等候结果。超时后用 wait_agent 查询同一会话。', spawnProperties, ['prompt']),
  subagent_fork: definition('复制当前会话最近一个已完成的上下文，启动只属于此路线的子任务并等候结果。', spawnProperties, ['prompt']),
  list_subagent_models: definition('列出团队子任务可使用的 Pi 模型。', {}, []),
  wait_agent: definition('等待团队活动，或指定直属子任务取回它最后一轮的回复。', { ...addressSchema, timeout_ms: integerSchema }, []),
  list_agents: definition('列出当前团队成员、归属和运行状态。', {}, []),
  send_message: definition('用 target 联系同一团队的成员，或用 agent_id 联系直属父子会话。', { ...addressSchema, message: textSchema }, ['message']),
  interrupt_agent: definition('中止自己管理的子任务本轮执行，保留待发消息。', addressSchema, []),
  team_task_create: definition('创建待分配的共享任务，可标记前置任务和预期改动范围。', {
    subject: textSchema, description: textSchema, blocked_by: arraySchema, write_scopes: arraySchema,
  }, ['subject', 'description']),
  team_task_list: definition('读取当前团队任务，可按状态、负责人和就绪情况筛选。', {
    status: taskStatusSchema, owner: textSchema, ready: { type: 'boolean' }, cursor: integerSchema, limit: integerSchema,
  }, []),
  team_task_get: definition('按 ID 读取当前团队的一项任务及其最新修订号。', { task_id: textSchema }, ['task_id']),
  team_task_update: definition('按当前修订号认领、编辑或更新一项共享任务。', {
    task_id: textSchema, expected_revision: integerSchema, action: { type: 'string', enum: [...taskActions] },
    subject: textSchema, description: textSchema, blocked_by: arraySchema, write_scopes: arraySchema, owner: textSchema,
  }, ['task_id', 'expected_revision', 'action']),
}
type ToolName = keyof typeof toolDefinitions

export function piTeamToolDefinitions() {
  return Object.entries(toolDefinitions).map(([name, definition]) => ({ name, ...structuredClone(definition) }))
}

function text(value: unknown, label: string, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`${label}须为 1–${limit} 字的文本`)
  return value.trim()
}

function choice(value: unknown): PiSelection {
  if (!value || typeof value !== 'object') throw new Error('模型须提供 provider 和 model')
  const selection = value as Record<string, unknown>
  return { provider: text(selection.provider, '供应商', 200), model: text(selection.model, '模型', 300) }
}

function membership(data: WorkbenchEvent['data'] | undefined, row: MemberHeader): Member | undefined {
  if (row.origin !== 'subagent' || data?.id !== row.id || !row.parentSession || data.parentId !== row.parentSession ||
    typeof data.rootId !== 'string' || !namePattern.test(data.name) || data.name.toLowerCase() === 'lead' ||
    (data.mode !== 'one-shot' && data.mode !== 'continuable') ||
    !Number.isInteger(data.depth) || data.depth < 1 || data.depth > maxDepth) return
  return { id: row.id, parentId: data.parentId, rootId: data.rootId, name: data.name, mode: data.mode, depth: data.depth }
}

export function createPiTeam(runtime: Runtime) {
  const locks = new Map<string, Promise<void>>()
  const memberCache = new Map<string, Member>()
  const shutdown = new AbortController()

  function underLock<T>(root: string, action: () => T | Promise<T>): Promise<T> {
    const previous = locks.get(root) ?? Promise.resolve()
    const next = previous.then(() => {
      shutdown.signal.throwIfAborted()
      return action()
    })
    const tail = next.then(() => {}, () => {})
    locks.set(root, tail)
    void tail.then(() => { if (locks.get(root) === tail) locks.delete(root) })
    return next
  }

  function memberFor(row: MemberHeader) {
    if (row.origin !== 'subagent') return
    const cached = memberCache.get(row.id)
    if (cached?.parentId === row.parentSession) return cached
    const live = runtime.get(row.id)
    const observed = live ? undefined : runtime.observe(row.id)
    const seed = live?.session.eventAt(live.session.inheritedEventCount) ?? observed?.events[observed.inheritedEventCount]
    const member = membership(seed?.type === memberEvent ? seed.data : undefined, row)
    if (member) memberCache.set(row.id, member)
    return member
  }

  function rootIdFor(agent: Agent): string {
    const { id, origin, parentSession } = agent.session.header
    if (origin !== 'subagent') return id
    const member = memberFor({ id, origin, parentSession })
    if (!member || !isKnownMember(member)) throw new Error('无法验证 Pi 子任务归属')
    return member.rootId
  }

  function isKnownMember(member: Member): boolean {
    const rows = runtime.listSessions()
    let cursor = member
    while (cursor.depth > 1) {
      const row = rows.find(({ id }) => id === cursor.parentId)
      const parent = row && memberFor(row)
      if (!parent || parent.rootId !== member.rootId || parent.depth !== cursor.depth - 1) return false
      cursor = parent
    }
    return cursor.parentId === member.rootId &&
      rows.some((row) => row.id === member.rootId && row.origin !== 'subagent')
  }

  function isOwnedBy(id: string, parent: Agent): boolean {
    if (!parent || !id || parent.session.id === id) return false
    const live = runtime.get(id)
    const header = live?.session.header ?? runtime.listSessions().find((row) => row.id === id)
    if (!header) return false
    const member = memberFor(header)
    if (!member || member.parentId !== parent.session.id) return false
    return isKnownMember(member)
  }

  function catalog(rootId: string) {
    const rows = runtime.listSessions()
    const candidates = rows.flatMap((row) => {
      if (row.origin !== 'subagent') return []
      const member = memberFor(row)
      return member?.rootId === rootId ? [{ ...member, row }] : []
    }).sort((a, b) => a.depth - b.depth)
    const found = new Map<string, Member>()
    for (const member of candidates) {
      if (member.depth === 1 ? member.parentId !== rootId :
        found.get(member.parentId)?.depth !== member.depth - 1) throw new Error('Pi 团队成员的父会话记录不一致')
      found.set(member.id, member)
    }
    return { rows, candidates }
  }

  function listDescendants(sessionId: string) {
    const row = runtime.listSessions().find(({ id }) => id === sessionId)
    if (!row) return []
    const owner = memberFor(row)
    const { candidates } = catalog(owner?.rootId ?? sessionId)
    const known = new Set([sessionId])
    return candidates.flatMap(({ id, parentId, name, mode }) => {
      if (!known.has(parentId)) return []
      known.add(id)
      return [{ id, parentId, label: name, mode, kind: 'child' as const }]
    })
  }

  function tryMembership(agent: Agent) {
    try {
      const rootId = rootIdFor(agent)
      const root = rootId === agent.session.id ? agent : runtime.get(rootId)
      if (root) return { root }
    } catch { /* Unknown owners cannot join a team. */ }
  }

  function listMembers(agent: Agent) {
    const rootId = rootIdFor(agent)
    const { candidates } = catalog(rootId)
    return [{ id: rootId, name: 'lead' }, ...candidates.filter(({ row }) => !row.archived).map(({ id, name }) => ({ id, name }))]
  }

  function active(row: SessionRow) {
    const live = runtime.get(row.id)
    return live?.status === 'running' || live?.inbox.hasPending === true
  }

  function assertAvailable(id: string) {
    const row = runtime.listSessions().find((item) => item.id === id)
    if (!row || row.archived) throw new Error('Pi 团队会话已归档或不可用')
    return row
  }

  function nameFor(value: unknown, fallback: string) {
    const name = value === undefined ? fallback : text(value, '成员名称', 40)
    if (!namePattern.test(name) || name.toLowerCase() === 'lead') throw new Error('成员名称须由字母、数字、空格、短横线或下划线组成，lead 为主会话保留')
    return name
  }

  function signalFor(signal?: AbortSignal) {
    return signal ? AbortSignal.any([shutdown.signal, signal]) : shutdown.signal
  }

  async function deliver(sender: string, target: string, message: string, mode: 'queue' | 'steer', signal?: AbortSignal) {
    const requestId = randomUUID()
    const result = await runtime.prompt({ sessionId: target, requestId, mode,
      content: [{ type: 'text', text: message }], source: { kind: 'agent', senderSessionId: sender } }, signalFor(signal))
    if (!result.accepted) throw new Error('Pi 会话未接收团队消息')
    return requestId
  }

  async function spawn(agent: Agent, mode: ChildMode, args: Record<string, unknown>, signal?: AbortSignal, fork = false) {
    const parent = agent.session.id
    const rootId = rootIdFor(agent)
    return underLock(rootId, async () => {
      const requestSignal = signalFor(signal)
      requestSignal.throwIfAborted()
      const { candidates } = catalog(rootId)
      const parentRow = assertAvailable(parent)
      assertAvailable(rootId)
      if (candidates.length >= maxMembers || candidates.filter(({ row }) => active(row)).length >= maxActive) {
        throw new Error('团队已达成员数或并行任务上限，请先等待已运行的子任务')
      }
      const id = 'pi-child-' + randomUUID()
      const depth = (memberFor(parentRow)?.depth ?? 0) + 1
      if (depth > maxDepth) throw new Error('已达子任务嵌套深度上限')
      const name = nameFor(args.name, 'worker-' + id.slice(-8))
      if (candidates.some((member) => member.name.toLowerCase() === name.toLowerCase())) throw new Error('团队内已有同名成员')
      const prompt = text(args.prompt, '子任务', 16000)
      const message = args.description === undefined ? prompt : text(args.description, '分工', 1000) + '\n\n' + prompt
      const model = args.model === undefined ? agent.model.current() : choice(args.model)
      if (!model) throw new Error('请先为父会话选择模型')
      await runtime.requireModel(model)
      const cwd = await realpath(parentRow.workingDirectory)
      const parentCheckout = await realpath(parentRow.cwd)
      const policy = runtime.policy(agent.session)
      // A normal Pi parent has unrestricted tools. Its team starts with scoped read tools.
      const sandboxed = policy.mode === 'workspace-write'
      const offset = relative(parentCheckout, cwd)
      const inside = offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset)
      if (sandboxed && (!inside || policy.workspaceRoot !== parentCheckout || policy.additionalWritableRoots.length ||
        runtime.approval(agent.session) !== 'ask')) throw new Error('无法验证团队的工作区写入与审批范围')
      const checkout = inside ? parentCheckout : cwd
      const member = { id, parentId: parent, rootId, name, mode, depth }
      const sourceEvents = fork ? agent.session.snapshotEvents() : []
      const boundary = fork ? latestSafeBoundary(sourceEvents as ComparisonNativeEvent[]) : null
      if (fork && boundary === null) throw new Error('原会话还没有可继承的完整轮次')
      const inherited = boundary === null ? [] : sourceEvents.slice(0, boundary + 1)
      const ownEvents: WorkbenchEvent[] = [
        { type: memberEvent, data: member },
        { type: 'working-directory/change', data: { cwd } },
        { type: 'sandbox/mode', data: { mode: sandboxed ? 'workspace-write' : 'read-only' } },
        { type: 'approval/policy', data: { policy: sandboxed ? 'ask' : 'never' } },
      ].map((entry, seq) => ({ ...entry, seq: inherited.length + seq, time: Date.now() }))
      requestSignal.throwIfAborted()
      const child = await runtime.create({ sessionId: id, meta: {
        cwd: checkout, origin: 'subagent', parentSession: parent, agentPreset: agent.session.header.agentPreset,
      }, seed: [...inherited, ...ownEvents], inheritedEventCount: inherited.length, agentOptions: model })
      runtime.rename(child.agent.session, name)
      await deliver(parent, id, message, 'queue', signal)
      return { id, name, mode }
    })
  }

  function targetFor(agent: Agent, args: Record<string, unknown>, kind: 'direct' | 'child' | 'descendant') {
    const sender = agent.session.id
    const rootId = rootIdFor(agent)
    assertAvailable(sender)
    assertAvailable(rootId)
    const { candidates } = catalog(rootId)
    if (Number(args.target !== undefined) + Number(args.agent_id !== undefined) !== 1) throw new Error('请提供 target 或 agent_id')
    const addressed = args.target === 'lead' || args.agent_id === rootId ? rootId :
      candidates.find(({ id, name }) => args.target === name || args.agent_id === id)?.id
    if (!addressed || addressed === sender) throw new Error('目标不是当前团队中的其他成员')
    const mine = memberFor(assertAvailable(sender))
    const target = candidates.find(({ id }) => id === addressed)
    const directChild = target?.parentId === sender
    const directParent = mine?.parentId === addressed
    const descendants = kind === 'descendant' && listDescendants(sender).some(({ id }) => id === addressed)
    const teammate = kind === 'direct' && args.target !== undefined &&
      (target?.mode === 'continuable' || addressed === rootId) && (!mine || mine.mode === 'continuable')
    if (!(directChild || (kind === 'direct' && directParent) || descendants || teammate)) {
      throw new Error('只能联系直属父子会话，或停止自己管理的后代')
    }
    return assertAvailable(addressed)
  }

  function completedResult(row: SessionRow) {
    const observation = runtime.observe(row.id)
    const events = observation.events.slice(observation.inheritedEventCount)
    const start = events.findLast((event) => event.type === 'turn/start')
    const end = events.findLast((event) => event.type === 'turn/end')
    if (!start || !end || end.seq <= start.seq || end.data.turn !== start.data.turn) return { status: 'inactive' }
    const reason = end.data.reason?.kind
    const reply = events.slice(events.indexOf(start) + 1, events.indexOf(end))
      .filter((event) => event.type === 'assistant/message' && event.data.turn === end.data.turn)
      .flatMap((event) => event.data.message?.content ?? [])
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text).join('\n').slice(-12000)
    return { status: reason === 'completed' ? 'completed' : reason === 'aborted' || reason === 'interrupted' ? 'interrupted' : 'failed',
      reply, endSeq: end.seq }
  }

  function settle(parentId: string, childId: string, result: ReturnType<typeof completedResult>) {
    if (result.endSeq === undefined) return
    const duplicate = runtime.observe(parentId).events.some((event) =>
      event.type === 'tool-workflow/agent-end' && event.data.childId === childId && event.data.childEndSeq === result.endSeq)
    if (duplicate) return
    const runId = randomUUID()
    runtime.appendEvent(parentId, 'tool-workflow/run-start', { runId })
    runtime.appendEvent(parentId, 'tool-workflow/agent-start', { runId, seq: 0, childId })
    runtime.appendEvent(parentId, 'tool-workflow/agent-end', { runId, seq: 0, childId, childEndSeq: result.endSeq,
      outcome: result.status === 'completed' ? 'completed' : 'failed' })
    runtime.appendEvent(parentId, 'tool-workflow/run-end', { runId, stopReason: 'completed' })
  }

  function waitForActivity(ids: ReadonlySet<string>, waitMs: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      signal.throwIfAborted()
      const stop = runtime.on('session/event', (session, event) => {
        if (ids.has(session.id) && ['turn/end', 'agent/inbox/spliced', taskEvent, 'user/message'].includes(event.type)) finish()
      })
      const timer = setTimeout(finish, Math.max(0, waitMs))
      function aborted() {
        finish(signal.reason)
      }
      function finish(error?: unknown) {
        clearTimeout(timer)
        stop()
        signal.removeEventListener('abort', aborted)
        if (error !== undefined) reject(error)
        else resolve()
      }
      signal.addEventListener('abort', aborted, { once: true })
    })
  }

  async function wait(agent: Agent, id: string, waitMs: number, signal?: AbortSignal) {
    const start = Date.now()
    const abortSignal = signalFor(signal)
    while (true) {
      abortSignal.throwIfAborted()
      const row = targetFor(agent, { agent_id: id }, 'child')
      if (!active(row)) {
        const result = completedResult(row)
        settle(agent.session.id, id, result)
        return { id, name: row.title, ...result }
      }
      if (Date.now() - start >= waitMs) return { id, name: row.title, status: 'running' }
      await waitForActivity(new Set([id]), waitMs - (Date.now() - start), abortSignal)
    }
  }

  function tasksFor(rootId: string) {
    const tasks = new Map<string, Task>()
    const observed = runtime.observe(rootId)
    for (const event of observed.events.slice(observed.inheritedEventCount)) {
      if (event.type === taskEvent) {
        const task = event.data.task as Task | undefined
        if (task && typeof task.id === 'string') tasks.set(task.id, structuredClone(task))
      }
    }
    return tasks
  }

  function readTask(tasks: Map<string, Task>, id: unknown) {
    const task = tasks.get(text(id, '任务 ID', 100))
    if (!task || task.status === 'deleted') throw new Error('当前团队没有此任务')
    return task
  }

  function taskReady(task: Task, tasks: Map<string, Task>) {
    return task.status === 'pending' && !task.owner && task.blockedBy.every((id) => tasks.get(id)?.status === 'completed')
  }

  function matchesScope(a: string, b: string) {
    return a === '.' || b === '.' || a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
  }

  function taskView(task: Task, tasks: Map<string, Task>, agent: Agent) {
    const ownerName = task.owner && listMembers(agent).find(({ id }) => id === task.owner)?.name
    const writeScopeWarnings = [...tasks.values()]
      .filter((other) => other.id !== task.id && other.status === 'in_progress' &&
        other.writeScopes.some((scope) => task.writeScopes.some((target) => matchesScope(scope, target))))
      .map((other) => '与任务「' + other.subject + '」的预期改动范围重叠')
    return { ...task, ownerName, ready: taskReady(task, tasks), writeScopeWarnings }
  }

  function writeTask(rootId: string, task: Task, tasks: Map<string, Task>, agent: Agent) {
    runtime.appendEvent(rootId, taskEvent, { task })
    tasks.set(task.id, task)
    return taskView(task, tasks, agent)
  }

  function stringList(value: unknown, label: string) {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > 32) throw new Error(label + '须为不超过 32 项的列表')
    return [...new Set(value.map((entry) => text(entry, label, 500)))]
  }

  function scopeList(value: unknown) {
    return [...new Set(stringList(value, '改动范围').map((scope) => {
      const path = posix.normalize(scope.replaceAll('\\', '/')).replace(/\/$/, '') || '.'
      if (isAbsolute(scope) || path.startsWith('/') || /^[A-Za-z]:/.test(path) ||
        path === '..' || path.startsWith('../') || path.includes('\0')) throw new Error('改动范围必须使用当前工作区内的相对路径')
      return path
    }))]
  }

  function blockerList(value: unknown, tasks: Map<string, Task>, taskId: string) {
    const blockers = stringList(value, '前置任务')
    const visited = new Set<string>()
    function visit(id: string) {
      if (id === taskId) throw new Error('任务依赖不能成环')
      if (visited.has(id)) return
      visited.add(id)
      for (const blocker of readTask(tasks, id).blockedBy) visit(blocker)
    }
    blockers.forEach(visit)
    return blockers
  }

  async function waitForTeam(agent: Agent, waitMs: number, signal?: AbortSignal) {
    const rootId = rootIdFor(agent)
    const id = agent.session.id
    const started = Date.now()
    const abortSignal = signalFor(signal)
    const initial = catalog(rootId).candidates.filter((member) => member.id !== id && !member.row.archived)
    const running = new Set(initial.filter(({ row }) => active(row)).map((member) => member.id))
    const revisions = [...tasksFor(rootId).values()].map(({ revision }) => revision).join(',')
    const received = runtime.observe(id).events.length
    while (true) {
      abortSignal.throwIfAborted()
      const { candidates } = catalog(rootId)
      const changed = candidates.some(({ id, row }) => running.has(id) && !active(row)) ||
        revisions !== [...tasksFor(rootId).values()].map(({ revision }) => revision).join(',') ||
        runtime.observe(id).events.slice(received).some((event) => event.type === 'user/message' && event.data.source?.kind === 'agent')
      const timedOut = !changed && running.size > 0 && Date.now() - started >= waitMs
      if (running.size === 0 || changed || timedOut) {
        const results = candidates.filter(({ row, parentId }) => parentId === id && !row.archived && !active(row))
          .flatMap(({ row, id: childId }) => {
            const result = completedResult(row)
            if (result.endSeq === undefined) return []
            settle(id, childId, result)
            return [{ id: childId, name: row.title, ...result }]
          })
        return { timedOut, results, ...(running.size === 0 ?
          { noProgress: { reason: 'no-active-peer', message: '团队当前没有运行中的子任务' } } : {}) }
      }
      await waitForActivity(new Set([id, rootId, ...running]), waitMs - (Date.now() - started), abortSignal)
    }
  }

  function registerTools(tools: Register) {
    const register = (name: ToolName, execute: Tool['execute']) => tools.register({ name, ...toolDefinitions[name], execute })
    register('spawn_teammate', (args, { agent, signal }) => {
      if (rootIdFor(agent) !== agent.session.id) throw new Error('只有团队主会话可以创建命名队友')
      return spawn(agent, 'continuable', args, signal, args.context === 'fork')
    })
    register('subagent',
      async (args, { agent, signal }) => {
        const member = await spawn(agent, 'one-shot', args, signal)
        return wait(agent, member.id, 120000, signal)
      })
    register('subagent_fork',
      async (args, { agent, signal }) => {
        const member = await spawn(agent, 'one-shot', args, signal, true)
        return wait(agent, member.id, 120000, signal)
      })
    register('list_subagent_models', () => runtime.models())
    register('wait_agent',
      (args, { agent, signal }) => {
        const timeout = Number(args.timeout_ms ?? 30000)
        if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 3600000) throw new Error('等待时长须在 0–3600000 毫秒之间')
        if (args.target === undefined && args.agent_id === undefined) return waitForTeam(agent, timeout, signal)
        const row = targetFor(agent, args, 'child')
        return wait(agent, row.id, timeout, signal)
      })
    register('list_agents', (_args, { agent }) => {
      const { candidates } = catalog(rootIdFor(agent))
      const lead = assertAvailable(rootIdFor(agent))
      return [{ id: lead.id, name: 'lead', target: 'lead', status: active(lead) ? 'running' : 'inactive' },
        ...candidates.map(({ id, parentId, mode, name, row }) => ({
          id, parentId, mode, name, target: name, status: row.archived ? 'archived' : active(row) ? 'running' : 'inactive',
        }))]

    })
    register('send_message',
      (args, { agent, signal }) => underLock(rootIdFor(agent), async () => {
        const row = targetFor(agent, args, 'direct')
        const rootId = rootIdFor(agent)
        const member = memberFor(row)
        if (member?.mode === 'one-shot') throw new Error('一次性子任务不接收追加消息')
        if (member && !active(row) && catalog(rootId).candidates.filter(({ row }) => active(row)).length >= maxActive) {
          throw new Error('团队已达并行任务上限')
        }
        const inbox = runtime.get(row.id)?.inbox
        if (inbox && inbox.nextTurn.length + inbox.nextStep.length >= maxQueue) throw new Error('目标会话的待发队列已满')
        const message = text(args.message, '消息', 16000)
        const mode = runtime.get(row.id)?.status === 'running' ? 'steer' : 'queue'
        const requestId = await deliver(agent.session.id, row.id, message, mode, signal)
        return { id: row.id, requestId, messageId: requestId }
      }))
    register('interrupt_agent', (args, { agent }) => underLock(rootIdFor(agent), async () => {
      if (args.target !== undefined && rootIdFor(agent) !== agent.session.id) throw new Error('只有主会话可以按团队名称中止队友')
      const { id } = targetFor(agent, args, 'descendant')
      const accepted = await runtime.stop(id)
      return { id, accepted }
    }))
    register('team_task_create', (args, { agent }) => underLock(rootIdFor(agent), () => {
      const rootId = rootIdFor(agent)
      assertAvailable(rootId)
      const tasks = tasksFor(rootId)
      if ([...tasks.values()].filter((task) => task.status !== 'deleted').length >= maxTasks) throw new Error('团队任务已达上限')
      const id = randomUUID()
      return writeTask(rootId, { id, subject: text(args.subject, '任务标题', 200),
        description: text(args.description, '任务说明', 16000), creator: agent.session.id, status: 'pending',
        revision: 1, blockedBy: blockerList(args.blocked_by, tasks, id), writeScopes: scopeList(args.write_scopes) }, tasks, agent)
    }))
    register('team_task_list', (args, { agent }) => {
      const tasks = tasksFor(rootIdFor(agent))
      const cursor = Number(args.cursor ?? 0)
      const limit = Number(args.limit ?? 50)
      if (!Number.isInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('无效的任务列表分页参数')
      const rows = [...tasks.values()].filter((task) => task.status !== 'deleted').map((task) => taskView(task, tasks, agent))
        .filter((task) => (args.status === undefined || task.status === args.status) &&
          (args.owner === undefined || (task.ownerName ?? 'unowned') === args.owner) &&
          (args.ready === undefined || task.ready === args.ready))
      return { tasks: rows.slice(cursor, cursor + limit), ...(cursor + limit < rows.length ? { nextCursor: cursor + limit } : {}) }
    })
    register('team_task_get', (args, { agent }) => {
      const tasks = tasksFor(rootIdFor(agent))
      return taskView(readTask(tasks, args.task_id), tasks, agent)
    })
    register('team_task_update', (args, { agent }) => underLock(rootIdFor(agent), () => {
      const id = agent.session.id
      const rootId = rootIdFor(agent)
      const tasks = tasksFor(rootId)
      const task = readTask(tasks, args.task_id)
      if (args.expected_revision !== task.revision) throw new Error('任务已更新，请重新读取最新修订')
      const lead = id === rootId
      const owns = task.owner === id
      const manages = lead || owns || task.creator === id
      switch (args.action) {
        case 'claim':
          if (!taskReady(task, tasks)) throw new Error('任务不可认领或仍有前置任务')
          task.owner = id
          task.status = 'in_progress'
          break
        case 'release':
          if ((!lead && !owns) || task.status !== 'in_progress') throw new Error('只能释放自己正在负责的任务')
          task.owner = undefined
          task.status = 'pending'
          break
        case 'edit':
          if (!manages) throw new Error('当前成员不能编辑此任务')
          if (args.subject !== undefined) task.subject = text(args.subject, '任务标题', 200)
          if (args.description !== undefined) task.description = text(args.description, '任务说明', 16000)
          if (args.write_scopes !== undefined) task.writeScopes = scopeList(args.write_scopes)
          break
        case 'set_dependencies':
          if (!manages || task.status !== 'pending') throw new Error('只能修改待处理任务的前置条件')
          task.blockedBy = blockerList(args.blocked_by, tasks, task.id)
          break
        case 'complete':
          if ((!lead && !owns) || task.status === 'completed' || !task.blockedBy.every((id) => tasks.get(id)?.status === 'completed')) {
            throw new Error('只能完成自己负责且前置条件满足的任务')
          }
          task.status = 'completed'
          break
        case 'reopen':
          if (!manages || task.status !== 'completed') throw new Error('此任务不能重开')
          task.status = 'pending'
          task.owner = undefined
          break
        case 'reassign': {
          if (!lead || task.status === 'completed') throw new Error('只有主会话可以重新分配未完成的任务')
          const owner = args.owner === undefined ? undefined : listMembers(agent).find((member) => args.owner === member.name || args.owner === member.id)
          if (args.owner !== undefined && !owner) throw new Error('任务只能指派给当前团队成员')
          if (owner && !task.blockedBy.every((id) => tasks.get(id)?.status === 'completed')) throw new Error('任务仍有未完成的前置条件')
          task.owner = owner?.id
          task.status = owner ? 'in_progress' : 'pending'
          break
        }
        case 'delete':
          if (!manages || task.status === 'in_progress' || [...tasks.values()].some((entry) =>
            entry.status !== 'deleted' && entry.blockedBy.includes(task.id))) throw new Error('此任务仍在执行或被其他任务依赖')
          task.status = 'deleted'
          break
        default: throw new Error('未知团队任务操作')
      }
      task.revision++
      return writeTask(rootId, task, tasks, agent)
    }))
  }

  const provider = { prepareContinuable: (agent: Agent, input: Record<string, unknown>, signal?: AbortSignal) =>
    spawn(agent, 'continuable', input, signal) }
  return {
    isOwnedBy,
    subagents: {
      list: () => ['pi'],
      getProvider: (name: string) => name === 'pi' ? provider : undefined,
      listDescendants,
    },
    agentTeams: { tryMembership, listMembers },
    registerTools,
    dispose: () => shutdown.abort(),
  }
}

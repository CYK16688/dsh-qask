import { readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { CandidateIdentity, CandidateInput, CandidateArchiveInput, ComparisonNative, ComparisonNativeObservation, Delivery } from '../../workbench-core/src/host.js'
import { ADOPTION_CONTEXT_RECORD, adoptionContextText } from '../../workbench-core/src/host.js'
import type { ComparisonChild, ComparisonModel } from '../../workbench-core/src/comparison-types.js'
import type { NativeSessionDeletionPort } from '../../workbench-core/src/session-deletion-port.js'
import { validateBoundary } from '../../workbench-core/src/native-events.js'
import type { PiRuntime, PiRuntimeAgent, WorkbenchEvent } from './pi-runtime.js'
import type { createPiTeam } from './pi-team.js'

// This durable key belongs to the existing data format, not to the DSH runtime.
const ownershipRecord = 'plugin:dsh-multipane/comparison-candidate'
const contains = (root: string, path: string) => {
  const offset = relative(root, path)
  return offset === '' || (offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset))
}
const isModel = (model: any): model is ComparisonModel => Boolean(model && typeof model.provider === 'string' && model.provider && typeof model.model === 'string' && model.model)
const copyModel = ({ provider, model, reasoningEffort }: ComparisonModel) => ({ provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) })
function matches(message: unknown, requestId: string) {
  if (!message || typeof message !== 'object' || !('source' in message)) return false
  const { source } = message
  return Boolean(source && typeof source === 'object' && 'kind' in source && source.kind === 'user' &&
    'rpcId' in source && source.rpcId === requestId)
}

function hasErrorCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code)
}

async function canonicalReference(path: string, remaining = 40): Promise<string> {
  if (remaining === 0 || !isAbsolute(path)) throw new Error('无法核对会话的工作树引用。')
  try { return await realpath(path) }
  catch (error) {
    if (!hasErrorCode(error, 'ENOENT') && !hasErrorCode(error, 'ENOTDIR')) throw error
  }
  const parent = dirname(path)
  try { return await canonicalReference(resolve(parent, await readlink(path)), remaining - 1) }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EINVAL'].some(code => hasErrorCode(error, code))) throw error
  }
  return resolve(await canonicalReference(parent, remaining - 1), basename(path))
}

export interface PiToolExecution {
  agent: PiRuntimeAgent
  name: string
  arguments: unknown
  callId: string
  signal?: AbortSignal
}

export type PiToolGuard = (execution: PiToolExecution) => string | undefined | Promise<string | undefined>

export interface PiSystemContext {
  name: string
  order?: number
  required?: boolean
  text(context: { agent: PiRuntimeAgent }): string
}

interface PiNativeToolScope {
  tools: { guard(guard: PiToolGuard): void }
  systemPrompt: { context(context: PiSystemContext): void }
}

function identityOf(agent: PiRuntimeAgent): CandidateIdentity | undefined {
  const { session } = agent
  const event = session.eventAt(session.inheritedEventCount + 1)
  const owner = event?.data
  if (session.header.isSeeded !== true || session.header.origin === 'subagent' || session.header.parentSession ||
      event?.type !== ownershipRecord || event.ignorable !== true || !owner || ![1, 2].includes(owner.version) ||
      owner.sessionId !== session.id || owner.atSeq + 1 !== session.inheritedEventCount || owner.atSeq + 2 !== event.seq ||
      typeof owner.runId !== 'string' || !owner.runId || typeof owner.sourceSessionId !== 'string' || owner.sourceSessionId === session.id ||
      !['plan', 'trial'].includes(owner.mode) || typeof owner.cwd !== 'string' || !isAbsolute(owner.cwd)) return
  const repoRoot = owner.repoRoot ?? owner.cwd
  if (repoRoot !== session.header.cwd || !contains(repoRoot, owner.cwd) ||
      (owner.version === 2 && (typeof owner.sourceCwd !== 'string' || !isAbsolute(owner.sourceCwd)))) return
  if (owner.mergeContinuation !== undefined && (owner.mergeContinuation !== true || owner.version !== 2 ||
      owner.nativeWorkbench !== true || owner.standalone !== true || owner.mode !== 'plan' ||
      !Number.isSafeInteger(owner.atSeq) || owner.atSeq < 0 || owner.cwd !== repoRoot ||
      owner.implementationContinuation !== undefined || owner.workspaceContinuation !== undefined || owner.restoredPlan !== undefined ||
      owner.taskMode !== undefined || owner.chatOnly !== undefined)) return
  if (owner.workspaceContinuation !== undefined && (owner.workspaceContinuation !== true || owner.version !== 2 ||
      owner.nativeWorkbench !== true || owner.mode !== 'plan' || !Number.isSafeInteger(owner.atSeq) || owner.atSeq < 0 ||
      owner.implementationContinuation !== undefined || owner.restoredPlan !== undefined ||
      owner.taskMode !== (owner.chatOnly ? 'plan' : undefined))) return
  return { ...owner, repoRoot } as CandidateIdentity
}

function settlements(events: WorkbenchEvent[], inherited: number): NonNullable<ComparisonNativeObservation['childSettlements']> {
  const returned: NonNullable<ComparisonNativeObservation['childSettlements']> = []
  const workflows = new Map<string, Map<number, { sessionId: string; outcome?: 'completed' | 'failed' }>>()
  for (const event of events.slice(inherited)) {
    const { type, data, seq, time } = event
    if (type === 'user/message' && event.surfaceOp === 'append' && data.source?.kind === 'subagent-settled' &&
        data.source.form === 'notice' && typeof data.source.senderSessionId === 'string') {
      returned.push({ sessionId: data.source.senderSessionId, seq, time })
    }
    if (typeof data.runId !== 'string') continue
    if (type === 'tool-workflow/run-start') workflows.set(data.runId, new Map())
    const members = workflows.get(data.runId)
    if (!members) continue
    if (type === 'tool-workflow/run-end') {
      for (const member of members.values()) if (member.outcome) returned.push({ ...member, seq, time,
        outcome: data.stopReason === 'completed' ? member.outcome : 'failed' })
      workflows.delete(data.runId)
    } else if (type === 'tool-workflow/agent-start' && typeof data.childId === 'string') {
      members.set(data.seq, { sessionId: data.childId })
    } else if (type === 'tool-workflow/agent-end' && ['completed', 'failed'].includes(data.outcome)) {
      const member = members.get(data.seq)
      if (member) member.outcome = data.outcome
    }
  }
  return returned
}

/** Pi sessions/queues/policies are projected to the shared workbench contract. */
export function createPiNative(runtime: PiRuntime, team: ReturnType<typeof createPiTeam>, workspaceSandbox: boolean,
  deletion: NativeSessionDeletionPort,
  nativePrompts: ReadonlyMap<symbol, {sessionId: string; cwd: string}>): ComparisonNative & {
    activateTools(scope: PiNativeToolScope): void
  } {
  const continuations = new Map<string, { selectedAt: number; implementationEnabled: boolean }>()
  const deliveries = new Map<string, Promise<unknown>>()
  const creations = new Map<string, {cwd: string; pending: Promise<{sessionId: string}>}>()
  let activated = false
  const get = (id: string) => {
    if (!runtime.get(id)) runtime.observe(id)
    return runtime.get(id)!
  }
  const archived = (id: string) => runtime.sessionArchived(id) === true
  function candidate(id: string, allowArchived = false) {
    const agent = get(id)
    const identity = identityOf(agent)
    if (!identity) throw new Error('无法验证 Pi 窗口归属')
    if (!allowArchived && archived(id)) throw new Error('窗口已归档，请先恢复工作树')
    return { agent, identity }
  }
  function deliveryAgent(id: string, source = false) {
    if (!source) return candidate(id).agent
    const agent = get(id)
    if (archived(id) || agent.session.header.origin === 'subagent') throw new Error('原 Pi 会话不可用')
    return agent
  }
  function queued(agent: PiRuntimeAgent, requestId: string): Delivery | undefined {
    const turn = agent.inbox.nextTurn.find(item => matches(item, requestId))
    if (turn) return { status: 'queued', occurrenceId: turn.id }
    const step = agent.inbox.nextStep.find(item => matches(item, requestId))
    if (step) return { status: 'steered', occurrenceId: step.id }
  }
  const idle = (agent: PiRuntimeAgent) => {
    if (agent.status !== 'idle' || agent.inbox.hasPending || deliveries.has(agent.session.id)) throw new Error('请等此窗口和待发消息完成')
  }
  async function writable(identity: CandidateIdentity, cwd = identity.cwd, repoRoot = identity.repoRoot) {
    if (!workspaceSandbox) throw new Error('当前 Pi 无法约束工作区写入，请使用只读讨论')
    const root = await realpath(repoRoot)
    if (!contains(root, await realpath(cwd))) throw new Error('工作目录不属于此工作树')
    for (const source of [identity.sourceCwd, identity.sourceHeaderCwd].filter(Boolean) as string[]) {
      const canonical = await realpath(source).catch((error: unknown) => {
        // A retained transcript can outlive its recycled checkout. Its recorded
        // canonical root still fences the new restored checkout.
        if (hasErrorCode(error, 'ENOENT') && isAbsolute(source)) return source
        throw error
      })
      if (contains(canonical, root) || contains(root, canonical)) throw new Error('实施需要与来源目录隔离的独立工作树')
    }
  }
  async function observe(id: string): Promise<ComparisonNativeObservation> {
    const observed = runtime.observe(id)
    const agent = get(id)
    let activeTurnStartSeq: number | null = null
    let latestCompletedSeq: number | null = null
    for (const event of observed.events) {
      if (event.type === 'turn/start') activeTurnStartSeq = event.seq
      if (event.type === 'turn/end') {
        activeTurnStartSeq = null
        if (event.data.reason?.kind === 'completed') latestCompletedSeq = event.seq
      }
    }
    const children: ComparisonChild[] = []
    let childrenKnown = true
    try {
      for (const child of team.subagents.listDescendants(id)) {
        try {
          const member = get(child.id)
          const events = member.session.snapshotEvents(member.session.inheritedEventCount)
          const start = events.findLast(e => e.type === 'turn/start')
          const end = events.findLast(e => e.type === 'turn/end')
          const running = member.status === 'running'
          const pending = member.inbox.hasPending
          const status = running ? 'running' : pending ? 'queued' : archived(child.id) ? 'archived'
            : start && (!end || end.seq < start.seq) ? 'unknown'
            : end?.data.reason?.kind === 'completed' ? 'completed'
            : ['aborted', 'interrupted'].includes(end?.data.reason?.kind) ? 'interrupted'
            : end ? 'failed' : 'idle'
          if (status === 'unknown') childrenKnown = false
          children.push({ sessionId: child.id, parentSessionId: child.parentId, title: child.label,
            status, active: running || pending, lastEventSeq: events.at(-1)?.seq,
            lastTurnStartAt: start?.time, lastTurnEndAt: end?.time })
        } catch { childrenKnown = false }
      }
    } catch { childrenKnown = false }
    return { sessionId: id, cwd: observed.projections.values.workingDirectory, events: observed.events,
      activeTurnStartSeq, latestCompletedSeq, queued: agent.inbox.hasPending, model: agent.model.current(),
      agentPreset: agent.session.header.agentPreset, status: agent.status, permissionMode: runtime.policy(agent.session).mode,
      origin: agent.session.header.origin, parentSessionId: agent.session.header.parentSession,
      children, childrenKnown, childSettlements: settlements(observed.events, observed.inheritedEventCount) }
  }
  async function createCandidate(input: CandidateInput) {
    const { sessionId, sourceSessionId, atSeq, runId, model, mode } = input
    if (sessionId === sourceSessionId || !['plan', 'trial'].includes(mode)) throw new Error('窗口身份或运行方式无效')
    if (model !== undefined && !isModel(model)) throw new Error('请选择可用模型')
    const cwd = await realpath(input.cwd)
    const repoRoot = await realpath(input.repoRoot ?? cwd)
    if (!contains(repoRoot, cwd) || !(await stat(cwd)).isDirectory()) throw new Error('窗口目录不可用')
    const mergeContinuation = input.mergeContinuation === true
    const workspaceContinuation = input.workspaceContinuation === true
    const directoryContinuation = mergeContinuation || workspaceContinuation
    if (input.mergeContinuation !== undefined && (!mergeContinuation || input.nativeWorkbench !== true || input.standalone !== true ||
        mode !== 'plan' || atSeq < 0 || cwd !== repoRoot || input.implementationContinuation !== undefined ||
        input.workspaceContinuation !== undefined || input.restoredPlan !== undefined || input.taskMode !== undefined || input.chatOnly !== undefined)) {
      throw new Error('合入接续需要独立工作台窗口的历史起点和目标目录。')
    }
    if (input.workspaceContinuation !== undefined && (!workspaceContinuation || !input.nativeWorkbench || mode !== 'plan' ||
        atSeq < 0 || input.implementationContinuation || input.restoredPlan || input.taskMode !== (input.chatOnly ? 'plan' : undefined))) {
      throw new Error('工作树切换需要已验证的工作台会话历史。')
    }
    const emptyStandalone = input.standalone && !input.implementationContinuation && !directoryContinuation
    const source = emptyStandalone ? undefined : runtime.observe(sourceSessionId)
    if (input.implementationContinuation) {
      const owner = identityOf(get(sourceSessionId))
      if (!owner?.nativeWorkbench || owner.runId !== runId || !input.nativeWorkbench || mode !== 'trial' ||
          input.taskMode !== 'trial' || input.chatOnly || atSeq < 0) throw new Error('无法确认实施会话的原窗口归属。')
    }
    if (emptyStandalone ? atSeq !== -1 : !(input.nativeWorkbench && atSeq === -1)) {
      if (!source) throw new Error('独立窗口不应继承来源事件')
      validateBoundary(source.events, atSeq)
    }
    const prefix = source?.events.slice(0, atSeq + 1) ?? []
    const sourceAgent = directoryContinuation ? get(sourceSessionId) : undefined
    const sourceOwner = sourceAgent && identityOf(sourceAgent)
    if (directoryContinuation && (source?.header.id !== sourceSessionId || !sourceOwner?.nativeWorkbench ||
        Boolean(sourceOwner.standalone) !== Boolean(input.standalone) || (sourceOwner.chatOnly && !input.chatOnly) ||
        sourceOwner.runId !== runId || atSeq < source.inheritedEventCount + 1)) {
      throw new Error('无法确认工作目录接续的原窗口归属。')
    }
    const verifyContinuation = (agent: PiRuntimeAgent) => {
      if (!sourceAgent) return
      const { session } = agent
      const marker = session.eventAt(prefix.length)
      const owner = identityOf(agent)
      if (session.header.id !== sessionId || session.header.cwd !== repoRoot ||
          runtime.observe(sessionId).projections.values.workingDirectory !== cwd ||
          session.inheritedEventCount !== prefix.length || marker?.type !== 'session/end-seed' || marker.data.inherited !== true ||
          !(workspaceContinuation ? owner?.workspaceContinuation : owner?.mergeContinuation) ||
          !isDeepStrictEqual(prefix, session.snapshotEvents(0, prefix.length))) {
        throw new Error('Pi 未确认接续会话的目标目录和继承历史。')
      }
      const actual = runtime.policy(session)
      if (input.chatOnly) {
        if (actual.workspaceRoot !== repoRoot || actual.mode !== 'read-only' || runtime.approval(session) !== 'never') {
          throw new Error('Pi 未确认共享目录的只读权限。')
        }
        return
      }
      const sourcePermission = runtime.policy(sourceAgent.session)
      if ((sourcePermission.mode === 'workspace-write' && !workspaceSandbox) ||
          sourcePermission.workspaceRoot !== sourceAgent.session.header.cwd || actual.workspaceRoot !== repoRoot ||
          actual.mode !== sourcePermission.mode || runtime.approval(session) !== runtime.approval(sourceAgent.session) ||
          !isDeepStrictEqual(actual.additionalWritableRoots, sourcePermission.additionalWritableRoots)) {
        throw new Error('Pi 无法保留来源窗口的原生权限。')
      }
    }
    const { title: _title, ...configuration } = input
    const identity: CandidateIdentity = { ...configuration, cwd, repoRoot, version: 2,
      instruction: input.instruction ?? '', testCommand: input.testCommand ?? '',
      sourceCwd: source?.projections.values.workingDirectory ?? await realpath(input.sourceCwd!),
      ...(source ? { sourceHeaderCwd: source.header.cwd } : {}),
      ...(input.nativeWorkbench && !input.standalone ? { taskModelManaged: true } : {}) }
    if (mode === 'trial' || input.taskMode === 'trial') await writable(identity)
    if (model) await runtime.requireModel(model)
    let existing: PiRuntimeAgent | undefined
    try { existing = get(sessionId) } catch (error) {
      if (!hasErrorCode(error, 'SESSION_QUERY_SESSION_NOT_FOUND')) throw error
    }
    if (existing) {
      const owner = identityOf(existing)
      const identityFields = ['sessionId', 'sourceSessionId', 'atSeq', 'runId', 'cwd', 'repoRoot', 'mode', 'standalone',
        'layoutManaged', 'nativeWorkbench', 'restoredPlan', 'taskMode', 'chatOnly', 'implementationContinuation',
        'mergeContinuation', 'workspaceContinuation'] as const satisfies readonly (keyof CandidateIdentity)[]
      const same = owner && identityFields.every(key => owner[key] === identity[key]) && isDeepStrictEqual(owner.model, model)
      if (!same || (directoryContinuation && (owner.sourceCwd !== identity.sourceCwd || owner.sourceHeaderCwd !== identity.sourceHeaderCwd ||
          owner.instruction !== identity.instruction || owner.testCommand !== identity.testCommand)) ||
          !isDeepStrictEqual(prefix, existing.session.snapshotEvents(0, atSeq + 1))) throw new Error('窗口 ID 已存在且不属于这次请求')
      if (directoryContinuation) verifyContinuation(existing)
      return { sessionId }
    }
    const seed = structuredClone(prefix)
    const append = (type: string, data: Record<string, unknown>, ignorable?: true) => seed.push({ type, data, seq: seed.length, time: Date.now(), ...(ignorable ? { ignorable } : {}) })
    append('session/end-seed', { inherited: true })
    append(ownershipRecord, { ...identity }, true)
    append('working-directory/change', { cwd })
    if (model) append('model/selection', copyModel(model))
    // Ordinary windows preserve native defaults; task windows pin explicit permissions.
    if (input.taskMode || !input.nativeWorkbench || mode === 'trial') {
      const permission = (input.taskMode ?? mode) === 'trial' ? 'workspace-write' : 'read-only'
      append('permission/preset', { preset: permission })
      append('sandbox/mode', { mode: permission })
      append('approval/policy', { policy: permission === 'workspace-write' ? 'ask' : 'never' })
    }
    const created = await runtime.create({ sessionId, seed, inheritedEventCount: prefix.length,
      meta: { cwd: repoRoot, isSeeded: true }, agentOptions: model ? copyModel(model) : {},
      setup: async (_ctx, agent) => {
        if (directoryContinuation) verifyContinuation(agent)
        if (input.title.trim()) runtime.rename(agent.session, input.title)
      } })
    runtime.flush(created.agent.session)
    return { sessionId }
  }
  async function archiveTree(input: CandidateArchiveInput, allowMissing = false) {
    const { agent, identity } = candidate(input.sessionId, true)
    const actual = await realpath(input.cwd).catch(error => {
      if (allowMissing && error.code === 'ENOENT') return input.cwd
      throw error
    })
    if (identity.runId !== input.runId || identity.cwd !== actual) throw new Error('工作树与窗口归属不符')
    const members = [agent.session.id, ...team.subagents.listDescendants(agent.session.id).map(row => row.id)]
    for (const id of members) {
      const current = get(id)
      idle(current)
      const { cwd } = await observe(id)
      if (!contains(identity.repoRoot, cwd)) throw new Error('窗口或子任务已切换到其他目录')
    }
    return { sessionIds: members, repoRoot: identity.repoRoot }
  }
  const readSessionReferences = async (cwd: string) => runtime.listSessions().filter(row =>
    contains(cwd, row.cwd) || contains(cwd, row.workingDirectory)).map(row => ({ sessionId: row.id, archived: row.archived,
      ...(row.workingDirectory && !contains(cwd, row.workingDirectory) ? {historical: true as const} : {}) }))
  async function worktreeDirectoriesWithoutSessionReferences(cwds: readonly string[]): Promise<string[]> {
    if (!cwds.length) return []
    try {
      const paths = runtime.referencedWorktreePaths()
      for (const {cwd} of creations.values()) paths.add(cwd)
      for (const {cwd} of nativePrompts.values()) paths.add(cwd)
      const referenced = new Set<string>()
      for (const path of paths) {
        for (const directory of [resolve(path), await canonicalReference(path)]) {
          for (let parent = directory; !referenced.has(parent); parent = dirname(parent)) referenced.add(parent)
        }
      }
      return (await Promise.all(cwds.map(async cwd => {
        const canonical = await canonicalReference(cwd)
        return !referenced.has(resolve(cwd)) && !referenced.has(canonical) ? cwd : undefined
      }))).filter((path): path is string => path !== undefined)
    } catch { return [] }
  }
  const selectModel = async (id: string, selection: unknown, kind: 'taskModelManaged' | 'layoutManaged') => {
    const { agent, identity } = candidate(id)
    if (!identity[kind] || !isModel(selection)) throw new Error('此窗口不支持该模型选择')
    idle(agent)
    await runtime.requireModel(selection)
    const selected = copyModel(selection)
    await agent.model.select(selected)
    runtime.flush(agent.session)
    return { selected }
  }
  function ownerOf(agent: PiRuntimeAgent) {
    let current = agent
    const seen = new Set<string>()
    while (current && !seen.has(current.session.id)) {
      seen.add(current.session.id)
      const identity = identityOf(current)
      if (identity) return identity.nativeWorkbench && !identity.chatOnly ? undefined : { identity, agent: current }
      if (current.session.header.origin !== 'subagent' || !current.session.header.parentSession) return
      const parent = get(current.session.header.parentSession)
      if (!team.isOwnedBy(current.session.id, parent)) return
      current = parent
    }
  }
  return {
    activateTools(scope: PiNativeToolScope) {
      if (activated) return
      activated = true
      scope.tools.guard(({ agent, name }) => {
        const owner = ownerOf(agent)
        if (!owner) return
        if (archived(owner.agent.session.id)) return '窗口已归档'
        const continuation = continuations.get(owner.agent.session.id)
        if (name === 'start_comparison') {
          const latest = agent.session.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.source?.kind === 'user')
          if (agent === owner.agent && continuation && latest && latest.time > continuation.selectedAt) return
          return '请先采纳此窗口，新的用户请求才能再次请外援'
        }
        if (name === 'get_comparison' || name === 'read') return
        const permission = runtime.policy(agent.session)
        if (owner.identity.chatOnly || permission.mode !== 'workspace-write') return '此窗口当前只读'
        if (permission.workspaceRoot !== owner.identity.repoRoot || runtime.approval(agent.session) !== 'ask') return '无法验证窗口写入范围'
        if (['write', 'edit', 'bash'].includes(name)) return
        if (continuation?.implementationEnabled || (continuation && owner.identity.mode === 'trial')) return
        return '请先采纳此窗口再使用团队工具'
      })
      scope.systemPrompt.context({ name: 'qask:comparison-restrictions', text: ({ agent }) => {
        const owner = ownerOf(agent)
        if (!owner) return ''
        const { identity } = owner
        const writing = !identity.chatOnly && runtime.policy(agent.session).mode === 'workspace-write'
        return [`This is an independent route in ${identity.cwd}. Treat inherited conversation as context; answer the current request.`,
          writing ? 'Keep implementation and verification inside this worktree. Do not commit or push.' : 'This is a read-only planning route. Do not edit files or execute shell commands.',
          identity.instruction, identity.testCommand ? `Verification requested: ${identity.testCommand}. ${writing ? 'Report actual results.' : 'Describe only; do not execute in planning mode.'}` : ''].filter(Boolean).join('\n')
      } })
      scope.systemPrompt.context({ name: 'qask:adopted-results', order: 117, required: true,
        text: ({ agent }) => adoptionContextText(agent.session.snapshotEvents()) })
    },
    capabilities: () => ({ plan: true, trial: workspaceSandbox, ...(!workspaceSandbox ? { reason: '当前 Pi 无法约束工作区写入，请使用只读讨论' } : {}) }),
    canCreateWorkbench: () => true,
    allowComparisonSource(id, allowed = true, selectedAt = Date.now(), implementationEnabled = false) {
      if (allowed) continuations.set(id, { selectedAt, implementationEnabled }); else continuations.delete(id)
    },
    observe, readSessionReferences,
    worktreeDirectoriesWithoutSessionReferences,
    async canDeleteWorktreeBranch(cwd) { return (await worktreeDirectoriesWithoutSessionReferences([cwd])).length > 0 },
    async sessionExists(id) { return creations.has(id) || runtime.sessionExists(id) },
    async readActiveWorktreeReferences(cwd) {
      const active = new Set(runtime.activeWorktreeSessions(cwd))
      for (const {sessionId, cwd: sendingFrom} of nativePrompts.values()) {
        if (contains(cwd, sendingFrom)) active.add(sessionId)
      }
      for (const [sessionId, creation] of creations) {
        if (contains(cwd, creation.cwd)) active.add(sessionId)
      }
      for (const {sessionId, historical} of await readSessionReferences(cwd)) {
        if (!historical && deliveries.has(sessionId)) active.add(sessionId)
      }
      return [...active]
    },
    readEvents: async id => get(id).session.snapshotEvents(),
    readOwnEvents: async id => { const session = get(id).session; return session.snapshotEvents(session.inheritedEventCount) },
    readDurableEvents: async id => runtime.observe(id).events,
    async isCandidate(id) {
      try { return Boolean(identityOf(get(id))) }
      catch (error) {
        if (!hasErrorCode(error, 'SESSION_QUERY_SESSION_NOT_FOUND')) throw error
        return false
      }
    },
    async setWorkbenchMemberArchived({ sessionId, runId, archived: value }) {
      if (!await this.isCandidate(sessionId)) return false
      const { agent, identity } = candidate(sessionId, true)
      if (identity.runId !== runId || archived(sessionId) === value) return false
      idle(agent)
      runtime.archive(sessionId, value)
      return true
    },
    async previewAdoptionSessions(input) {
      const { sessionIds } = await archiveTree(input, true)
      const records = await Promise.all(sessionIds.map(async sessionId => {
        const parentSessionId = sessionId === input.sessionId ? undefined : get(sessionId).session.header.parentSession
        if (sessionId !== input.sessionId && (!parentSessionId || !sessionIds.includes(parentSessionId))) {
          throw new Error('无法确认待删除子会话的归属')
        }
        const { title, revision, blockedReason } = await deletion.preview(sessionId, { parentSessionId })
        if (blockedReason) throw new Error(blockedReason)
        return { sessionId, title, revision }
      }))
      return records.reverse()
    },
    async removeAdoptionSession({ sessionId, revision }) {
      const parentSessionId = runtime.listSessions().find(row => row.id === sessionId)?.parentSession
      await deletion.remove(sessionId, { expectedRevision: revision, parentSessionId })
    },
    createCandidate(input) {
      const pending = (creations.get(input.sessionId)?.pending.catch(() => undefined) ?? Promise.resolve()).then(() => createCandidate(input))
      const creation = {cwd: input.cwd, pending}
      creations.set(input.sessionId, creation)
      const release = () => { if (creations.get(input.sessionId) === creation) creations.delete(input.sessionId) }
      void pending.then(release, release)
      return pending
    },
    async readSelectedModel(id, nativeSource) {
      const selected = deliveryAgent(id, nativeSource).model.current()
      if (!isModel(selected)) return
      try { await runtime.requireSessionModel(selected, id) }
      catch (error) { if (hasErrorCode(error, 'session/model-unavailable')) return; throw error }
      return copyModel(selected)
    },
    async readLayoutModelSelection(id) {
      const { agent, identity } = candidate(id)
      if (!identity.layoutManaged) return
      const first = identity.atSeq + (identity.model ? 5 : 4)
      const event = agent.session.snapshotEvents(first).findLast(event => event.type === 'model/selection' && isModel(event.data))
      if (event) return { model: copyModel(event.data as ComparisonModel), seq: event.seq, time: event.time }
    },
    async readManagedModelSelection(id) {
      const { agent, identity } = candidate(id)
      return identity.taskModelManaged ? { managed: true, model: agent.model.current() } : { managed: false }
    },
    selectTaskModel: (id, selection) => selectModel(id, selection, 'taskModelManaged'),
    selectLayoutModel: (id, selection) => selectModel(id, selection, 'layoutManaged'),
    async deliver(input) {
      if (deliveries.has(input.sessionId)) return { status: 'timeout' }
      const operation = (async (): Promise<Delivery> => {
        const agent = deliveryAgent(input.sessionId, input.nativeSource)
        const pending = queued(agent, input.requestId)
        const events = agent.session.snapshotEvents(agent.session.inheritedEventCount)
        if (pending) return pending
        if (events.some(event => event.type === 'user/message' && matches(event.data.message ?? event.data, input.requestId))) return { status: 'sent' }
        if (events.some(event => event.type === 'agent/inbox/spliced' && Array.isArray(event.data.inserted) &&
          event.data.inserted.some((item: unknown) => matches(item, input.requestId)))) return { status: 'timeout' }
        if (!agent.model.current()) throw new Error('请先在窗口选择模型')
        const content: Array<{ type: 'file'; receiptId: string } | { type: 'text'; text: string }> = (input.receipts ?? []).map(receiptId => ({ type: 'file', receiptId }))
        if (input.text.trim()) content.push({ type: 'text', text: input.text })
        const accepted = await runtime.prompt({ sessionId: input.sessionId, requestId: input.requestId, mode: input.mode ?? 'queue', content })
        if (!accepted.accepted) throw new Error('Pi 未接收此消息')
        runtime.flush(agent.session)
        return queued(agent, input.requestId) ?? { status: 'sent' }
      })()
      deliveries.set(input.sessionId, operation)
      try { return await operation } finally { deliveries.delete(input.sessionId) }
    },
    async prepareAdoptionContext() {
      if (!activated) throw new Error('Pi 尚未准备好采纳上下文接口')
    },
    async recordAdoptionContext({sessionId, requestId, text, cwd}) {
      if (!activated || !requestId || !text.trim() || !isAbsolute(cwd)) throw new Error('Pi 采纳上下文接口尚未准备好')
      if (deliveries.has(sessionId)) throw new Error('原主线正在接收消息，请稍后重试')
      const operation = (async () => {
        const agent = deliveryAgent(sessionId, true)
        const root = await realpath(cwd)
        const assertReady = () => {
          if (runtime.observe(sessionId).projections.values.workingDirectory !== root || agent.status !== 'idle') {
            throw new Error('原主线仍在运行或工作目录已变化，请刷新后重试')
          }
          if (agent.session.snapshotEvents().some(event => event.type === 'user/message' && matches(event.data.message ?? event.data, requestId))) {
            throw new Error('旧版交接已进入原主线，请核对历史后继续')
          }
        }
        if (!(await stat(root)).isDirectory()) {
          throw new Error('原主线仍在运行或工作目录已变化，请刷新后重试')
        }
        assertReady()
        const events = agent.session.snapshotEvents()
        if (events.some(event => event.type === 'user/message' && matches(event.data.message ?? event.data, requestId))) {
          throw new Error('旧版交接已进入原主线，请核对历史后继续')
        }
        for (let attempts = 0; queued(agent, requestId); attempts += 1) {
          const pending = queued(agent, requestId)!
          if (attempts >= 4 || !pending.occurrenceId || !await runtime.cancel(sessionId, pending.occurrenceId)) {
            throw new Error('旧版交接消息仍在队列中，未保存新的采纳记录')
          }
          runtime.flush(agent.session)
          assertReady()
        }
        if (agent.inbox.hasPending) throw new Error('原主线还有待发消息，请完成后重试')
        const existing = events.filter(event => event.type === ADOPTION_CONTEXT_RECORD && event.data.requestId === requestId)
        if (existing.length > 1 || (existing[0] && (existing[0].data.version !== 1 || existing[0].data.text !== text || existing[0].data.cwd !== root))) {
          throw new Error('此采纳请求已有不同的上下文记录，请刷新后核对')
        }
        const event = existing[0] ?? runtime.appendEvent(sessionId, ADOPTION_CONTEXT_RECORD, {version: 1, requestId, text, cwd: root})
        runtime.flush(agent.session)
        return {status: 'recorded' as const, seq: event.seq}
      })()
      deliveries.set(sessionId, operation)
      try { return await operation } finally { deliveries.delete(sessionId) }
    },
    async cancelQueued(id, requestId, nativeSource) {
      if (deliveries.has(id)) return false
      const agent = deliveryAgent(id, nativeSource)
      const pending = queued(agent, requestId)
      // Pi cannot remove one already-admitted native steering message.
      return pending?.occurrenceId ? runtime.cancel(id, pending.occurrenceId) : false
    },
    async assertRouteWritable(id, cwd, verifiedRepoRoot) {
      const { agent, identity } = candidate(id)
      if (!identity.nativeWorkbench || identity.chatOnly) throw new Error('请为此只读窗口创建独立工作树后继续')
      idle(agent)
      const root = await realpath(cwd)
      const repoRoot = await realpath(verifiedRepoRoot)
      if ((await observe(id)).cwd !== root) throw new Error('工作目录已变化')
      if (agent.session.header.cwd !== repoRoot) throw new Error('请切回此窗口原来的独立工作树再试做')
      await writable(identity, root, repoRoot)
      runtime.setWorkspacePermission(agent.session, 'workspace-write')
    },
    async readCandidateArchiveTree(input, options) { const tree = await archiveTree(input, options?.allowMissing); return { sessionIds: tree.sessionIds } },
    async archiveCandidate(input) {
      const { sessionIds, repoRoot } = await archiveTree(input)
      if (input.expectedSessionIds && !isDeepStrictEqual(sessionIds, input.expectedSessionIds)) throw new Error('候选会话或子任务已变化，请重新预览。')
      if ((await readSessionReferences(repoRoot)).some(ref => !sessionIds.includes(ref.sessionId))) throw new Error('其他会话仍引用此工作树')
      const changed: string[] = []
      try { for (const id of sessionIds.reverse()) if (!archived(id)) { runtime.archive(id, true); changed.push(id) } }
      catch (error) { for (const id of changed.reverse()) runtime.archive(id, false); throw error }
      return { archivedSessionIds: changed }
    },
    async unarchiveCandidate(input) {
      const { sessionIds } = await archiveTree(input)
      const restore = input.sessionIds ?? [input.sessionId]
      if (restore.some(id => !sessionIds.includes(id))) throw new Error('会话不属于此窗口')
      const changed: string[] = []
      try { for (const id of restore) if (archived(id)) { runtime.archive(id, false); changed.push(id) } }
      catch (error) { for (const id of changed.reverse()) runtime.archive(id, true); throw error }
    },
  }
}

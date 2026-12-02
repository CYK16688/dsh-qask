import { join } from 'node:path'
import { ComparisonStore } from '../../workbench-core/src/comparison-store.js'
import { ComparisonService } from '../../workbench-core/src/comparison.js'
import { isWorkbenchRouteSession } from '../../workbench-core/src/comparison-helpers.js'
import type { ComparisonRun } from '../../workbench-core/src/comparison-types.js'
import type { WorkbenchProject } from '../../workbench-core/src/host.js'
import { createComparisonHandlers, createSessionManagementHandlers } from '../../workbench-core/src/api.js'
import { createWorkbenchHttpHandler, WORKBENCH_API_PREFIX } from '../../workbench-core/src/api-transport.js'
import { createSessionDeletion, createWorkbenchSessionDeletion } from '../../workbench-core/src/session-deletion.js'
import { createComparisonTools, comparisonToolContext } from '../../workbench-core/src/comparison-tools.js'
import { createPiNative } from './pi-native.js'
import { withWorkbenchDataHome } from '../../workbench-core/src/data-home.js'
import { setPlatformName } from '../../workbench-core/src/platform.js'
import { scanComparisonWorktree } from '../../workbench-core/src/comparison-snapshot.js'
import { createPiRuntime, type PiRuntimeAgent } from './pi-runtime.js'
import { createPiProjectRegistry } from './pi-projects.js'
import { createPiSessionDeletion } from './pi-session-deletion.js'
import { createPiTeam } from './pi-team.js'
import { createWorkspaceApprovalBroker, createWorkspaceWriteTools, probeWorkspaceSandbox } from './pi-sandbox.js'

export async function createHost(options, registerRoute) {
  // Shared-core text and generated commit messages name the host; pi is not DSH.
  setPlatformName('Pi')
  const workspaceSandbox = await probeWorkspaceSandbox()
  const approvals = createWorkspaceApprovalBroker()
  const runtime = createPiRuntime({ ...options, workspaceSandbox, scanWorktree: scanComparisonWorktree })
  const team = createPiTeam(runtime)
  const disposers: Array<() => unknown> = []
  const scope = <T>(callback: () => T): T => withWorkbenchDataHome(options.dataDir, callback)
  const store = scope(() => new ComparisonStore(join(options.dataDir, 'plugin-data', 'dsh-multipane', 'comparisons')))
  const projectRegistry = createPiProjectRegistry(options.dataDir)
  const pendingNativePrompts = new Map<symbol, {sessionId: string; cwd: string}>()
  const workingDirectory = {
    get: (session) => runtime.observe(session.header.id).projections.values.workingDirectory,
    set: (agent, cwd) => runtime.setDirectory(agent.session, cwd),
  }
  const workspaceRegistry = {
    async list(): Promise<WorkbenchProject[]> {
      const [{ runs, projectWorktrees }, registered] = await Promise.all([store.read(), projectRegistry.list()])
      const sessions = new Map(runtime.listSessions().map(session => [session.id, session]))
      const runsById = new Map(runs.map(run => [run.id, run]))
      const workbenchesBySession = new Map<string, ComparisonRun>()
      for (const run of runs) {
        for (const route of run.routes) {
          // A task's native mainline can be a regular Pi session or a window in another workbench.
          for (const session of [route, ...(route.priorAttempts ?? [])]) {
            if (isWorkbenchRouteSession(route, session.sessionId)) workbenchesBySession.set(session.sessionId, run)
          }
        }
      }
      const retainedProjects = new Map(projectWorktrees?.map(tree => [tree.sessionId, tree.projectCwd]))
      function originalProject(run: ComparisonRun): string {
        const visited = new Set<string>()
        while (!visited.has(run.id)) {
          visited.add(run.id)
          const parent = (run.parentRunId && runsById.get(run.parentRunId)) || workbenchesBySession.get(run.sourceSessionId)
          if (!parent || visited.has(parent.id)) break
          run = parent
        }
        return retainedProjects.get(run.sourceSessionId) ?? run.sourceCwd
      }
      const projects = new Map(registered.map(project => [project.path, project]))
      for (const session of sessions.values()) {
        if (session.archived) continue
        let member = session
        const visited = new Set([member.id])
        while (member.origin === 'subagent' && member.parentSession && !visited.has(member.parentSession)) {
          const parent = sessions.get(member.parentSession)
          if (!parent) break
          visited.add(parent.id)
          member = parent
        }
        const owner = workbenchesBySession.get(member.id)
        const path = owner ? originalProject(owner) : retainedProjects.get(member.id) ?? session.cwd
        let project = projects.get(path)
        if (!project) projects.set(path, project = {id: path, path, sessionIds: []})
        project.sessionIds.push(session.id)
      }
      return [...projects.values()]
    },
    get archivedSessionIds() { return runtime.listSessions().filter((item) => item.archived).map((item) => item.id) },
  }
  const tools = new Map()
  const guards: Array<(execution: { agent: PiRuntimeAgent; name: string; arguments: unknown; callId: string; signal?: AbortSignal }) => string | undefined | Promise<string | undefined>> = []
  const contexts: Array<{ text(context: {agent: PiRuntimeAgent}): string }> = []
  const toolHost = {
    tools: {
      register: (tool) => tools.set(tool.name, tool),
      guard: (guard) => guards.push(guard),
    },
    systemPrompt: { context: (context) => contexts.push(context) },
  }
  async function guardTool(agent, name, callId, args, signal) {
    signal?.throwIfAborted()
    const execution = { name, arguments: args, agent, callId, signal }
    for (const guard of guards) {
      const denial = await guard(execution)
      if (denial) throw new Error(denial)
    }
    return execution
  }
  function executeTool(agent, name, callId, args, signal) {
    return scope(async () => {
      const tool = tools.get(name)
      if (!tool) throw new Error('Pi 工作台工具不可用')
      const execution = await guardTool(agent, name, callId, args, signal)
      const result = await tool.execute(args, execution)
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
    })
  }
  runtime.setTools((agent) => {
    const configured = [...tools.values()].map((tool) => ({
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      execute: (callId, args, signal) => executeTool(agent, tool.name, callId, args, signal),
    }))
    if (!workspaceSandbox || runtime.policy(agent.session).mode !== 'workspace-write') return configured
    const sandboxed = createWorkspaceWriteTools({
      cwd: workingDirectory.get(agent.session),
      workspaceRoot: agent.session.header.cwd,
      approve: (request, signal) => approvals.request(agent.session.id, request, signal),
    })
    return [...configured, ...sandboxed.map((tool) => ({
      ...tool,
      async execute(callId, args, signal, update, ctx) {
        return scope(async () => {
          await guardTool(agent, tool.name, callId, args, signal)
          return tool.execute(callId, args, signal, update, ctx)
        })
      },
    }))]
  })
  const systemContext = (agent) => scope(async () => {
    const context = { agent }
    const contextText = await comparisonToolContext(comparisons, agent.session.id, agent.session.header.origin === 'subagent')
    return [...contexts.map(entry => entry.text(context)), contextText].filter(Boolean).join('\n\n')
  })
  runtime.setSystemContext(systemContext)
  team.registerTools(toolHost.tools)
  const nativeDeletion = createPiSessionDeletion(runtime, id => approvals.list(id).length > 0)
  const native = createPiNative(runtime, team, workspaceSandbox, nativeDeletion, pendingNativePrompts)
  const workbenchCleanupActions = true
  const comparisons = scope(() => new ComparisonService({
    subscribeSessionEvents: listener => runtime.on('session/event', (session, event) => scope(() => listener(session.id, event))),
    listProjects: () => workspaceRegistry.list(),
    archivedSessionIds: () => workspaceRegistry.archivedSessionIds,
    sessionTitle: id => runtime.listSessions().find(row => row.id === id)?.title,
    workspaceChanges: runtime.workspaceChanges,
    requiresTrialSandbox: true,
    workbenchCleanupActions,
    continueInheritedWorkbenchResult: true,
  }, { store, native, validateModel: async model => { await runtime.requireModel(model) }, models: () => runtime.models() }))
  const sessionDeletion = scope(() => createSessionDeletion(nativeDeletion, comparisons))
  const workbenchDeletion = createWorkbenchSessionDeletion(nativeDeletion, comparisons)
  const handlers = createComparisonHandlers(comparisons, { workbenchCleanupActions })
  for (const [method, handler] of createSessionManagementHandlers(comparisons, sessionDeletion, workbenchDeletion)) {
    handlers.set(method, handler)
  }
  handlers.set('comparison.project.register', p => projectRegistry.register(p.path))
  const logDeleteError = (error: unknown) => console.warn('[Qask] Pi 会话永久删除尚未完成：',
    error instanceof Error ? error.message : String(error))
  await scope(async () => {
    await sessionDeletion.resume(logDeleteError).catch(logDeleteError)
    await workbenchDeletion.resume(logDeleteError).catch(logDeleteError)
  })
  scope(() => {
    native.activateTools(toolHost)
    for (const tool of createComparisonTools(comparisons)) toolHost.tools.register({ ...tool,
      execute: (args, execution) => tool.execute(args, {
        sessionId: execution.agent.session.id,
        events: execution.agent.session.snapshotEvents(),
        isSubagent: execution.agent.session.header.origin === 'subagent',
        callId: execution.callId, signal: execution.signal,
      }),
    })
    disposers.push(comparisons.activate())
    disposers.push(registerRoute({ kind: 'prefix', path: WORKBENCH_API_PREFIX, handler: createWorkbenchHttpHandler(handlers) }))
  })
  return {
    runtime,
    scope,
    approvals,
    team,
    async setSessionArchived(id: string, archived: boolean) {
      runtime.archive(id, archived)
      if (!archived) await comparisons.noteIndividuallyRestoredMember(id).catch(error => {
        console.warn('[Qask] 暂时无法保存会话的侧栏显示状态：', error instanceof Error ? error.message : String(error))
      })
    },
    async withSessionWorktree<T>(id: string, send: () => Promise<T>): Promise<T> {
      if (runtime.connectionState(id)) return send()
      if (runtime.sessionArchived(id)) return send()
      const cwd = runtime.observe(id).projections.values.workingDirectory
      const token = Symbol()
      pendingNativePrompts.set(token, {sessionId: id, cwd})
      try { return await comparisons.withWorktreeContinuation(cwd, send, true) }
      finally { pendingNativePrompts.delete(token) }
    },
    executeLiveTool(id, name, callId, args, signal) {
      if (runtime.connectionState(id) !== 'connected') throw new Error('Pi 当前会话未连接')
      return executeTool(runtime.get(id), name, callId, args, signal)
    },
    liveSystemContext(id) {
      if (runtime.connectionState(id) !== 'connected') return ''
      return systemContext(runtime.get(id))
    },
    async close() {
      approvals.close()
      await team.dispose()
      for (const dispose of disposers.reverse()) await dispose()
      await runtime.dispose()
    },
  }
}

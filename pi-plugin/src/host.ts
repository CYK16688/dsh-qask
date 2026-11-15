import { join } from 'node:path'
import { ComparisonStore } from '../../workbench-core/src/comparison-store.js'
import { ComparisonService } from '../../workbench-core/src/comparison.js'
import { createComparisonHttpHandler } from '../../workbench-core/src/api.js'
import { createComparisonTools, comparisonToolContext } from '../../workbench-core/src/comparison-tools.js'
import { createPiNative } from './pi-native.js'
import { withWorkbenchDataHome } from '../../workbench-core/src/data-home.js'
import { scanComparisonWorktree } from '../../workbench-core/src/comparison-snapshot.js'
import { createPiRuntime, type PiRuntimeAgent } from './pi-runtime.js'
import { createPiTeam } from './pi-team.js'
import { createWorkspaceApprovalBroker, createWorkspaceWriteTools, probeWorkspaceSandbox } from './pi-sandbox.js'

export async function createHost(options, registerRoute) {
  const workspaceSandbox = await probeWorkspaceSandbox()
  const approvals = createWorkspaceApprovalBroker()
  const runtime = createPiRuntime({ ...options, workspaceSandbox, scanWorktree: scanComparisonWorktree })
  const team = createPiTeam(runtime)
  const disposers: Array<() => unknown> = []
  const scope = <T>(callback: () => T): T => withWorkbenchDataHome(options.dataDir, callback)
  const workingDirectory = {
    get: (session) => runtime.observe(session.header.id).projections.values.workingDirectory,
    set: (agent, cwd) => runtime.setDirectory(agent.session, cwd),
  }
  const workspaceRegistry = {
    list() {
      const projects = new Map()
      for (const session of runtime.listSessions()) {
        if (session.archived) continue
        if (!projects.has(session.cwd)) projects.set(session.cwd, {
          id: session.cwd, path: session.cwd, sessionIds: [],
        })
        projects.get(session.cwd).sessionIds.push(session.id)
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
  const native = createPiNative(runtime, team, workspaceSandbox)
  const comparisons = scope(() => new ComparisonService({
    subscribeSessionEvents: listener => runtime.on('session/event', (session, event) => scope(() => listener(session.id, event))),
    listProjects: () => workspaceRegistry.list(),
    archivedSessionIds: () => workspaceRegistry.archivedSessionIds,
    sessionTitle: id => runtime.listSessions().find(row => row.id === id)?.title,
    setWorkingDirectory: async (id, cwd) => {
      const resolved = await runtime.resolveAgent(id)
      if (!resolved.agent) throw new Error(resolved.error?.message ?? 'Pi 会话不可用')
      return runtime.setDirectory(resolved.agent.session, cwd)
    },
    workspaceChanges: runtime.workspaceChanges,
    requiresTrialSandbox: true,
    delegationLabel: 'Pi 子智能体或团队工具',
  }, { store: new ComparisonStore(join(options.dataDir, 'plugin-data', 'dsh-multipane', 'comparisons')), native, validateModel: async model => { await runtime.requireModel(model) }, models: () => runtime.models() }))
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
    disposers.push(registerRoute({ kind: 'prefix', path: '/multipane/api', handler: createComparisonHttpHandler(comparisons) }))
  })
  return {
    runtime,
    scope,
    approvals,
    team,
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

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { comparisonAdapterSetting, createComparisonNative, nativeCandidateLifecycleDisposer, latestSafeBoundary, validateBoundary, wrapNativeWorktreeMethod } from '../lib/comparison-native.js'
import { installNativeWorktreeSkills } from '../lib/native-worktree-input.js'
import { testNativeEventBoundary } from '../../workbench-core/test/fixtures/native-event-contract.mjs'

const model = { provider: 'provider-b', model: 'model-b' }
const oldModel = { provider: 'provider-a', model: 'model-a' }
const readProgram = 'console.log(JSON.stringify(await tools.read({"file_path":"README.md"})));'

function log(...entries) {
  return entries.map(([type, data, options], seq) => ({ seq, type, data, time: 1000 + seq, ...options }))
}

function cordisWithoutAdapter(ctx) {
  ctx.get = (key) => {
    if (key.startsWith('comparison')) throw new Error(`cannot get property "${key}" without inject`)
    return ctx[key]
  }
}

test('optional host adapter settings preserve adapter values and ignore unavailable Cordis injection', () => {
  const key = 'comparisonNativeTrialSandbox'
  const ctx = {}
  cordisWithoutAdapter(ctx)
  assert.equal(comparisonAdapterSetting(ctx, key), undefined)
  assert.equal(comparisonAdapterSetting({get: () => undefined, [key]: true}, key), true)
  assert.equal(comparisonAdapterSetting({get: name => name === key ? true : undefined}, key), true)
  assert.equal(comparisonAdapterSetting({get() { return undefined }, get [key]() {
    throw new Error(`cannot get required service "${key}" in inactive context`)
  }}, key), undefined)
  assert.throws(() => comparisonAdapterSetting({get() { throw new Error('adapter failed') }}, key), /adapter failed/)
  assert.throws(() => comparisonAdapterSetting({get() {
    throw new Error('cannot get property "otherService" without inject')
  }}, key), /otherService/)
})

testNativeEventBoundary({ latestSafeBoundary, validateBoundary })

async function fixture(t, nested = false) {
  const base = await realpath(await mkdtemp(join(homedir(), '.qask-native-test-')))
  t.after(() => rm(base, { force: true, recursive: true }))
  const sourceCwd = join(base, 'source')
  const repoRoot = join(base, 'candidate')
  const candidateCwd = nested ? join(repoRoot, 'src') : repoRoot
  await Promise.all([mkdir(sourceCwd), mkdir(candidateCwd, { recursive: true })])
  await Promise.all([
    writeFile(join(sourceCwd, 'README.md'), 'live'),
    writeFile(join(repoRoot, 'README.md'), 'snapshot'),
    symlink(join(sourceCwd, 'README.md'), join(candidateCwd, 'external.md')),
  ])
  const sourceId = 'session-source'
  const sessionId = 'session-comparison'
  const sourceEvents = log(
    ['working-directory/change', { cwd: sourceCwd }],
    ['model/selection', oldModel],
    ['permission/preset', { preset: 'auto' }],
    ['sandbox/mode', { mode: 'danger-full-access' }],
    ['approval/policy', { policy: 'ask' }],
    ['turn/start', { turn: 1 }],
    ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
  )
  const all = new Map()
  const tracked = { creates: 0, disposals: 0, prompts: [], cancelled: [], guard: undefined, promptContext: undefined, contexts: new Map() }
  const session = (header, events, inheritedEventCount = 0) => ({
    id: header.id, header, inheritedEventCount,
    get seq() { return events.length },
    eventAt: (seq) => events[seq],
    snapshotEvents: (start = 0, end = events.length) => events.slice(start, end),
    deriveMessages: () => events.filter((event) => event.type === 'user/message' && event.surfaceOp === 'append')
      .map((event) => ({ content: event.data.content ?? [] })),
    append(type, data) {
      events.push({ type, data, seq: events.length, time: Date.now(), ...(type === 'user/message' ? { surfaceOp: 'append' } : {}) })
    },
  })
  const cwd = (record) => record.snapshotEvents().findLast((event) => event.type === 'working-directory/change')?.data.cwd ?? record.header.cwd
  const currentModel = (record) => record.snapshotEvents().findLast((event) => event.type === 'model/selection')?.data
  const sandboxPolicy = {
    resolve: ({ session: record } = {}) => ({
      mode: record?.snapshotEvents().findLast((event) => event.type === 'sandbox/mode')?.data.mode ?? 'danger-full-access',
      workspaceRoot: record?.header.cwd ?? sourceCwd,
    }),
  }
  const approval = {
    effectivePolicy: (record) => record.snapshotEvents().findLast((event) => event.type === 'approval/policy')?.data.policy ?? 'ask',
  }
  const workspace = {
    path: sourceCwd,
    sessionIds: [sourceId],
    async attachSession(id) {
      const root = await realpath(all.get(id).session.header.cwd)
      if (root !== this.path) throw new Error('DSH workspace and stored session cwd differ')
      this.sessionIds.push(id)
    },
  }
  const tools = {
    guard: (guard) => { tracked.guard = guard },
    get: () => ({ parameters: { properties: { sandbox_permissions: {} } } }),
  }
  const ctx = {
    get(name) { return this[name] },
    on(name, callback) {
      if (name === 'agent/created') tracked.validateChild = callback
      if (name === 'system-prompt/assemble') tracked.promptAssembly = callback
    },
    tools, approval, sandboxPolicy,
    systemPrompt: { context: (context) => { tracked.promptContext = context; tracked.contexts.set(context.name, context) } },
    ptcRuntime: { sandboxMode: 'read-only' },
    fs: { sandboxMode: 'workspace-write', processPathFromHostPath: (path) => path },
    shell: { sandboxMode: 'workspace-write' },
    workingDirectory: { get: cwd },
    llm: { resolveCallConfig: async () => {}, resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) },
    sessionTitle: { rename: (record, title) => record.append('session/title', { title }) },
    permissionPresets: {
      names: ['workspace-write', 'danger-full-access'],
      defaultPreset: 'workspace-write',
      resolve: (name) => ({ sandbox: name, approval: name === 'workspace-write' ? 'ask' : 'never' }),
      set(record, name) {
        record.append('permission/preset', { preset: name })
        record.append('sandbox/mode', { mode: name })
        record.append('approval/policy', { policy: name === 'workspace-write' ? 'ask' : 'never' })
      },
    },
    sessionQuery: {
      async listSessions() { return [...all.values()].map(({ session }) => ({ header: session.header })) },
      async observeSession(id) {
        const record = all.get(id)?.session
        if (!record) throw Object.assign(new Error('missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return {
          header: record.header, events: record.snapshotEvents(), inheritedEventCount: record.inheritedEventCount,
          projections: { values: { agentPreset: 'ptc', workingDirectory: cwd(record), modelSelection: { next: currentModel(record) } } },
          [Symbol.dispose]() { tracked.disposals += 1 },
        }
      },
    },
    sessions: { get: (id) => all.get(id)?.session, flush: async () => {} },
    agents: {
      get: (id) => all.get(id),
      async create(options) {
        tracked.creates += 1
        assert.equal(all.has(options.sessionId), false)
        assert.equal(options.meta.origin, undefined)
        assert.equal(options.parentAgent, undefined)
        assert.equal(options.meta.agentPreset, 'ptc')
        const ownSelection = options.seed.slice(options.inheritedEventCount)
          .findLast((event) => event.type === 'model/selection')?.data
        if (ownSelection) assert.deepEqual(options.agentOptions, ownSelection)
        const record = session({ id: options.sessionId, ...options.meta }, options.seed, options.inheritedEventCount)
        const agent = agentFor(record, options.agentOptions)
        await options.setup(ctx, agent)
        assert.equal(cwd(record), options.seed.findLast(event => event.type === 'working-directory/change').data.cwd)
        const inheritedSelection = options.seed.slice(0, options.inheritedEventCount)
          .findLast((event) => event.type === 'model/selection')?.data
        assert.deepEqual(currentModel(record), ownSelection ?? inheritedSelection)
        all.set(options.sessionId, agent)
        return { agent }
      },
    },
    sessionController: {
      agents: {
        presetForObservation: (observation) => observation.projections.values.agentPreset,
        async serializeImageAdmission(_agent, run) { return run() },
        async composeAgent(agentPreset) {
          tracked.requestedPreset = agentPreset
          agentPreset ??= 'ptc'
          return { agentPreset, setup: () => { tracked.presetMounted = agentPreset } }
        },
      },
      commands: { requireModel: async () => {}, forkWorkspace: async () => workspace },
      resolveAgent: async (id) => ({ agent: all.get(id) }),
      async prompt(request, signal) {
        signal.throwIfAborted()
        tracked.prompts.push(request)
        const queue = all.get(request.sessionId).inbox[request.mode === 'steer' ? 'nextStep' : 'nextTurn']
        queue.push({ id: 'occurrence-' + request.requestId, source: { kind: 'user', rpcId: request.requestId } })
        return { accepted: true }
      },
      async updateQueue({ sessionId: id, itemId, action }) {
        assert.equal(action.kind, 'remove')
        tracked.cancelled.push(itemId)
        const { inbox } = all.get(id)
        for (const queue of [inbox.nextTurn, inbox.nextStep]) {
          const index = queue.findIndex((message) => message.id === itemId)
          if (index >= 0) queue.splice(index, 1)
        }
      },
    },
  }
  function agentFor(record, options) {
    return {
      session: record, ctx, status: 'idle', model: {
        options: options ?? {},
        current() {
          const { provider, model, reasoningEffort } = this.options
          return this.recordedSelection() ?? (provider && model
            ? { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
            : undefined)
        },
        recordedSelection: () => currentModel(record) ?? null,
        select(selection) { record.append('model/selection', selection) },
      },
      inbox: {
        nextTurn: [], nextStep: [],
        get hasPending() { return this.nextTurn.length > 0 || this.nextStep.length > 0 },
      },
    }
  }
  all.set(sourceId, agentFor(session({ id: sourceId, cwd: sourceCwd }, sourceEvents)))
  const input = { sessionId, sourceSessionId: sourceId, atSeq: sourceEvents.length - 1, cwd: candidateCwd, repoRoot,
    model, mode: 'plan', title: '方案一', runId: 'run-one' }
  return { ctx, all, tracked, workspace, input, sourceEvents, base, session, agentFor }
}

test('rc.5 public approval projection verifies candidate policy without the private method', async t => {
  const { ctx, all, input } = await fixture(t)
  ctx.approval.config = {policy: 'ask'}
  ctx.approval.overrideOf = record => record.snapshotEvents().findLast(event => event.type === 'approval/policy')?.data.policy
  delete ctx.approval.effectivePolicy
  const native = createComparisonNative(ctx)
  assert.deepEqual(native.capabilities(), {plan: true, trial: true})
  await native.createCandidate(input)
  assert.equal(ctx.approval.overrideOf(all.get(input.sessionId).session), 'never')
  assert.equal((await native.deliver({sessionId: input.sessionId, requestId: 'public-approval', text: 'Plan'})).status, 'queued')
})

test('the native prompt capability follows a late provider across unload and replacement', async t => {
  const {ctx} = await fixture(t)
  const provider = ctx.systemPrompt
  delete ctx.systemPrompt
  let attachPrompt
  ctx.inject = (keys, attach) => {
    assert.deepEqual(keys, ['systemPrompt'])
    attachPrompt = attach
    return {dispose() {}}
  }
  const native = createComparisonNative(ctx, undefined, () => 0)
  native.activateTools({
    ...ctx,
    effect(install) { install() },
  })
  assert.equal(native.capabilities().plan, false)
  await assert.rejects(native.prepareAdoptionContext(), /无法持久保存/)
  const names = []
  function attach() {
    let unload
    const scope = {
      ...ctx,
      systemPrompt: {context(entry) { names.push(entry.name); provider.context(entry) }},
      effect(install) { unload = install() },
    }
    attachPrompt(scope)
    return unload
  }
  const unload = attach()
  assert.deepEqual(native.capabilities(), {plan: true, trial: true})
  await native.prepareAdoptionContext()
  assert.deepEqual(names, ['qask:adopted-results', 'qask:comparison-restrictions'])
  unload()
  assert.equal(native.capabilities().plan, false)
  await assert.rejects(native.prepareAdoptionContext(), /无法持久保存/)
  const unloadReplacement = attach()
  assert.equal(native.capabilities().plan, true)
  assert.deepEqual(names.slice(2), names.slice(0, 2))
  unloadReplacement()
})

test('the guard and capability follow the currently active tools provider', async t => {
  const {ctx} = await fixture(t)
  ctx.inject = (services, attach) => {
    assert.deepEqual(services, ['systemPrompt'])
    attach({...ctx, effect(install) { install() }})
    return {dispose() {}}
  }
  const native = createComparisonNative(ctx)
  assert.equal(native.capabilities().plan, false, 'the parent does not own the optional tools registration')
  const currentTools = ctx.tools
  let installs = 0
  function activate(provider) {
    let dispose
    const scope = {
      get: name => name === 'tools' ? {[Symbol.for('cordis.original')]: provider,
        guard(callback) { installs++; provider.guard(callback) }} : undefined,
      on: ctx.on,
      effect(install) { dispose = install() },
    }
    native.activateTools(scope)
    native.activateTools(scope)
    return dispose
  }
  const unload = activate(currentTools)
  assert.equal(installs, 1)
  assert.equal(native.capabilities().plan, true)
  delete ctx.tools
  assert.equal(native.capabilities().plan, false, 'a stopping provider cannot enable plan')
  unload()
  ctx.tools = {...currentTools}
  assert.equal(native.capabilities().plan, false)
  const unloadReplacement = activate(ctx.tools)
  assert.equal(installs, 2)
  assert.equal(native.capabilities().plan, true)
  unloadReplacement()
  assert.equal(native.capabilities().plan, false, 'scope removal clears the capability even if the provider is still present')
})

test('uses one durable ordinary fork identity and never reconfigures an unrelated session', async (t) => {
  const { ctx, all, tracked, workspace, input, sourceEvents } = await fixture(t)
  const native = createComparisonNative(ctx)
  const before = structuredClone(sourceEvents)
  assert.deepEqual(native.capabilities(), { plan: true, trial: true })
  assert.equal((await native.observe(input.sourceSessionId)).latestCompletedSeq, input.atSeq)
  assert.deepEqual(await Promise.all([native.createCandidate(input), native.createCandidate(input)]),
    [{ sessionId: input.sessionId }, { sessionId: input.sessionId }])
  const { session } = all.get(input.sessionId)
  assert.equal(tracked.creates, 1)
  assert.equal(tracked.presetMounted, 'ptc')
  assert.equal(session.inheritedEventCount, before.length)
  assert.equal(session.snapshotEvents()[before.length].type, 'session/end-seed')
  assert.deepEqual(session.snapshotEvents().slice(0, before.length), before)
  assert.deepEqual(await native.readOwnEvents(input.sessionId), session.snapshotEvents().slice(before.length))
  assert.deepEqual(sourceEvents, before)
  assert.deepEqual(workspace.sessionIds, [input.sourceSessionId])
  assert.equal(await native.isCandidate(input.sessionId), true)
  assert.equal(await native.isCandidate(input.sourceSessionId), false)
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'read-only')
  assert.equal(ctx.approval.effectivePolicy(session), 'never')
  assert.ok(tracked.disposals >= 4)
  await assert.rejects(native.createCandidate({ ...input, runId: 'unrelated' }), /已被占用/)
  assert.equal(tracked.creates, 1)
})

test('attaches a candidate when its stored cwd matches the source workspace', async (t) => {
  const { ctx, workspace, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  const inWorkspace = { ...input, cwd: workspace.path, repoRoot: workspace.path }
  assert.deepEqual(await native.createCandidate(inWorkspace), { sessionId: input.sessionId })
  assert.deepEqual(await native.createCandidate(inWorkspace), { sessionId: input.sessionId })
  assert.deepEqual(workspace.sessionIds, [input.sourceSessionId, input.sessionId])
})

test('native new conversation skips a live or saved blank workbench session and keeps ordinary reuse', async (t) => {
  const { ctx, all, input, workspace } = await fixture(t)
  const agents = ctx.sessionController.agents
  const calls = []
  const disposers = []
  ctx.workspaceRegistry = { ...ctx.workspaceRegistry, list: () => [workspace] }
  ctx.effect = (install) => disposers.push(install())
  const nativeCreate = function (request) {
    assert.equal(this, agents)
    calls.push(request)
    const existing = workspaceSessions.get(request.sessionId)
    // DSH checks where the named session was created before testing reuse.
    if (existing && existing.header.cwd !== request.cwd) throw new Error('native session cwd conflict')
    return { id: request.sessionId && request.reusable(request.sessionId) ? request.sessionId : 'new-native-chat' }
  }
  const workspaceSessions = new Map()
  agents.createSession = nativeCreate
  const native = createComparisonNative(ctx)
  const sessionId = 'session-comparison-blank-pane-1'
  await native.createCandidate({ ...input, sessionId, model: undefined, standalone: true,
    layoutManaged: true, nativeWorkbench: true, sourceSessionId: 'workbench-run',
    sourceCwd: workspace.path, cwd: workspace.path, repoRoot: workspace.path, atSeq: -1 })

  const session = all.get(sessionId).session
  workspaceSessions.set(sessionId, session)
  const originalEvents = structuredClone(session.snapshotEvents())
  const request = { sessionId, cwd: workspace.path, agentPreset: 'ptc', reusable: () => true }
  for (const agentPreset of ['standard', 'ptc', undefined]) {
    for (const cwd of [workspace.path, join(workspace.path, 'another-checkout')]) {
      const proposed = { ...request, cwd, agentPreset }
      assert.deepEqual(await agents.createSession(proposed), { id: 'new-native-chat' })
      assert.deepEqual(calls.at(-1), { cwd, agentPreset, reusable: request.reusable })
      assert.equal(proposed.sessionId, sessionId)
    }
  }

  const observe = ctx.sessionQuery.observeSession
  all.delete(sessionId)
  ctx.sessionQuery.observeSession = async (id, options) => id === sessionId
    ? { header: session.header, events: session.snapshotEvents(), inheritedEventCount: session.inheritedEventCount }
    : observe(id, options)
  assert.deepEqual(await agents.createSession(request), { id: 'new-native-chat' })
  assert.equal(Object.hasOwn(calls.at(-1), 'sessionId'), false)
  assert.deepEqual(session.snapshotEvents(), originalEvents)
  assert.ok(workspace.sessionIds.includes(sessionId))

  const ordinary = { ...request, sessionId: input.sourceSessionId }
  assert.deepEqual(await agents.createSession(ordinary), { id: input.sourceSessionId })
  assert.equal(calls.at(-1), ordinary)
  assert.deepEqual(await agents.createSession({ ...request, sessionId: 'session-comparison-unowned-1' }),
    { id: 'session-comparison-unowned-1' })

  for (const dispose of disposers.reverse()) dispose?.()
  assert.equal(agents.createSession, nativeCreate)
})

test('native workbench forks retain DSH permissions and can use native tools and directory changes', async (t) => {
  const { ctx, all, tracked, input, sourceEvents, session, agentFor } = await fixture(t)
  cordisWithoutAdapter(ctx)
  const native = createComparisonNative(ctx)
  const workbench = { ...input, nativeWorkbench: true, model: undefined }
  assert.equal(native.canCreateWorkbench(), true)
  await native.createCandidate(workbench)
  const agent = all.get(input.sessionId)
  assert.deepEqual(agent.session.snapshotEvents().slice(0, agent.session.inheritedEventCount), sourceEvents)
  assert.equal(await native.readSelectedModel(input.sessionId), undefined)
  assert.equal((await native.observe(input.sessionId)).model, undefined)
  assert.deepEqual(await native.readManagedModelSelection(input.sessionId), {managed: true, model: undefined})
  await assert.rejects(native.deliver({sessionId: input.sessionId, requestId: 'unconfigured', text: 'Do not send'}), /选择模型/)
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'danger-full-access')
  assert.equal(ctx.approval.effectivePolicy(agent.session), 'ask')
  assert.equal(tracked.promptContext.text({ agent }), '')
  for (const name of ['bash', 'run_code', 'subagent', 'spawn_teammate']) {
    assert.equal(tracked.guard({ agent, name, arguments: { run_in_background: true } }), undefined)
  }
  const child = agentFor(session({ id: 'native-child', cwd: input.cwd, origin: 'subagent',
    parentSession: input.sessionId }, []))
  assert.doesNotThrow(() => tracked.validateChild({ agent: child }))
  agent.session.append('working-directory/change', { cwd: sourceEvents[0].data.cwd })
  assert.deepEqual(await native.selectTaskModel(input.sessionId, model), {selected: model})
  assert.deepEqual(await native.readManagedModelSelection(input.sessionId), {managed: true, model})
  assert.equal((await native.deliver({ sessionId: input.sessionId, requestId: 'workbench', text: '继续' })).status, 'queued')
  await assert.rejects(native.createCandidate({ ...workbench, nativeWorkbench: undefined, model }), /已被占用/)
})

test('native task workbench starts without an inherited or profile default model', async (t) => {
  const { ctx, all, input, sourceEvents } = await fixture(t)
  sourceEvents.splice(-2)
  ctx.sessionController.agents.agentOptions = () => oldModel
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, nativeWorkbench: true, atSeq: -1, model: undefined })
  const { session } = all.get(input.sessionId)
  assert.equal(session.inheritedEventCount, 0)
  assert.equal(session.snapshotEvents().some(({ type }) => type === 'turn/start' || type === 'model/selection'), false)
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'workspace-write')
  assert.equal(ctx.approval.effectivePolicy(session), 'ask')
  assert.equal(await native.readSelectedModel(input.sessionId), undefined)
})

test('unconfigured task keeps model provenance in history but remains unselected across native resume', async (t) => {
  const {ctx, all, input, sourceEvents, agentFor} = await fixture(t)
  ctx.sessionController.agents.agentOptions = () => oldModel
  const native = createComparisonNative(ctx)
  await native.createCandidate({...input, nativeWorkbench: true, model: undefined})
  const record = all.get(input.sessionId).session
  assert.deepEqual(record.snapshotEvents().slice(0, record.inheritedEventCount), sourceEvents)
  assert.ok(record.snapshotEvents().slice(0, record.inheritedEventCount).some(event => event.type === 'model/selection'))
  all.set(input.sessionId, agentFor(record, oldModel))
  const resumed = createComparisonNative(ctx)
  assert.equal(await resumed.readSelectedModel(input.sessionId), undefined)
  assert.equal((await resumed.observe(input.sessionId)).model, undefined)
  await resumed.selectTaskModel(input.sessionId, oldModel)
  assert.deepEqual(await resumed.readSelectedModel(input.sessionId), oldModel)
  assert.ok(record.snapshotEvents().slice(record.inheritedEventCount).some(event => event.type === 'model/selection'))
  await resumed.selectTaskModel(input.sessionId, model)
  assert.deepEqual(await resumed.readSelectedModel(input.sessionId), model)
  assert.deepEqual(record.snapshotEvents().slice(0, record.inheritedEventCount), sourceEvents)
  await assert.rejects(resumed.selectLayoutModel(input.sessionId, oldModel), /归属/)
})

test('verified original session uses DSH model selection and queue without candidate ownership', async (t) => {
  const { ctx, input, tracked } = await fixture(t)
  cordisWithoutAdapter(ctx)
  const native = createComparisonNative(ctx)
  const sessionId = input.sourceSessionId
  const request = { sessionId, requestId: 'mainline', text: '继续' }
  await assert.rejects(native.deliver(request), /无法验证候选会话归属/)
  assert.deepEqual(await native.readSelectedModel(sessionId, true), oldModel)
  assert.equal((await native.deliver({ ...request, nativeSource: true })).status, 'queued')
  assert.equal((await native.deliver({ ...request, nativeSource: true })).status, 'queued')
  assert.equal(tracked.prompts.length, 1)
  assert.equal(await native.cancelQueued(sessionId, request.requestId, true), true)
  assert.equal(await native.cancelQueued(sessionId, request.requestId, true), false)
})

test('creates standalone windows with empty history, native default composition, and a recoverable owner', async (t) => {
  const { ctx, all, tracked, workspace, input } = await fixture(t, true)
  const sourceCwd = all.get(input.sourceSessionId).session.header.cwd
  const standalone = { ...input, standalone: true, sourceSessionId: 'standalone-run', sourceCwd, atSeq: -1, mode: 'trial',
    instruction: 'Focus on API ergonomics {{literal}}.', testCommand: 'npm test' }
  ctx.sessionController.agents.presetForObservation = () => assert.fail('standalone cannot read source preset')
  ctx.sessionController.commands.forkWorkspace = () => assert.fail('standalone cannot attach to source workspace')
  const observeSession = ctx.sessionQuery.observeSession
  ctx.sessionQuery.observeSession = (id) => {
    assert.equal(id, input.sessionId)
    return observeSession(id)
  }
  const native = createComparisonNative(ctx)
  assert.deepEqual(await native.createCandidate(standalone), { sessionId: input.sessionId })
  const { session } = all.get(input.sessionId)
  assert.equal(tracked.requestedPreset, undefined)
  assert.equal(tracked.presetMounted, 'ptc')
  assert.equal(session.inheritedEventCount, 0)
  assert.equal(session.header.parentSession, undefined)
  assert.deepEqual(session.snapshotEvents().slice(0, 2).map(({ type }) => type),
    ['session/end-seed', 'plugin:dsh-multipane/comparison-candidate'])
  assert.equal(session.snapshotEvents().some(({ type }) => type === 'turn/end'), false)
  assert.deepEqual(workspace.sessionIds, [input.sourceSessionId])
  assert.equal(tracked.promptContext.required, true)
  assert.equal(tracked.promptContext.interpolate, false)
  const context = (agent) => tracked.promptContext.text({ agent })
  assert.match(context(all.get(input.sessionId)), /Focus on API ergonomics \{\{literal\}\}/)
  assert.match(context(all.get(input.sessionId)), /Run the configured verification command after implementation.*\nnpm test/)
  assert.equal(context(all.get(input.sourceSessionId)), '')
  const reloaded = createComparisonNative(ctx, () => assert.fail('new ownership already contains its configuration'))
  assert.equal(await reloaded.isCandidate(input.sessionId), true)
  assert.deepEqual(await reloaded.createCandidate(standalone), { sessionId: input.sessionId })
  assert.match(context(all.get(input.sessionId)), /Focus on API ergonomics/)
  assert.equal(tracked.creates, 1)
  await assert.rejects(reloaded.createCandidate({ ...standalone, atSeq: 0 }), /空会话起点/)
  await assert.rejects(reloaded.createCandidate({ ...standalone, instruction: 'other route' }), /已被占用/)
  await assert.rejects(reloaded.createCandidate({ ...standalone, testCommand: 'other command' }), /已被占用/)
  assert.equal((await reloaded.deliver({ sessionId: input.sessionId, requestId: 'first', text: 'ready' })).status, 'queued')
  const ownerEvent = session.snapshotEvents()[1]
  ownerEvent.data.sessionId = 'other-route'
  await assert.rejects(reloaded.createCandidate(standalone), /已被占用/)
  assert.equal(context(all.get(input.sessionId)), '')
  assert.equal(tracked.creates, 1)
})

test('a merged conversation inherits history and native permissions in the target workspace', async (t) => {
  const {ctx, all, tracked, workspace, input} = await fixture(t, true)
  const native = createComparisonNative(ctx)
  await native.createCandidate({...input, sourceSessionId: 'standalone-run', sourceCwd: workspace.path,
    standalone: true, nativeWorkbench: true, atSeq: -1})
  const original = all.get(input.sessionId).session
  original.append('sandbox/mode', {mode: 'read-only'})
  original.append('approval/policy', {policy: 'never'})
  original.append('turn/start', {turn: 1})
  original.append('user/message', {content: [{type: 'text', text: 'Keep this conversation'}]})
  original.append('turn/end', {turn: 1, reason: {kind: 'completed'}})
  const history = original.snapshotEvents()
  const handoff = {...input, sessionId: 'merged-native-session', sourceSessionId: input.sessionId,
    atSeq: history.length - 1, cwd: workspace.path, repoRoot: workspace.path, mode: 'plan',
    standalone: true, nativeWorkbench: true, mergeContinuation: true}
  await assert.rejects(native.createCandidate({...handoff, runId: 'unrelated'}), /原窗口归属/)
  await native.createCandidate(handoff)
  await createComparisonNative(ctx).createCandidate(handoff)
  const resumed = all.get(handoff.sessionId).session
  assert.equal(resumed.header.cwd, workspace.path)
  assert.equal(ctx.workingDirectory.get(resumed), workspace.path)
  assert.deepEqual(resumed.snapshotEvents(0, resumed.inheritedEventCount), history)
  assert.equal(ctx.sandboxPolicy.resolve({session: resumed}).mode, 'read-only')
  assert.equal(ctx.approval.effectivePolicy(resumed), 'never')
  assert.equal(ctx.workingDirectory.get(original), input.cwd)
  assert.ok(workspace.sessionIds.includes(handoff.sessionId))
  assert.equal(tracked.creates, 2)
  assert.deepEqual(tracked.prompts, [])
})

test('a directory continuation gives the same conversation a writable sandbox rooted at the new checkout', async t => {
  const {ctx, all, tracked, input, workspace} = await fixture(t, true)
  const native = createComparisonNative(ctx)
  await native.createCandidate({...input, nativeWorkbench: true})
  const original = all.get(input.sessionId).session
  original.append('sandbox/mode', {mode: 'workspace-write'})
  original.append('approval/policy', {policy: 'ask'})
  const history = original.snapshotEvents()
  const moved = {...input, workspaceContinuation: true, nativeWorkbench: true, sessionId: 'workspace-continuation',
    sourceSessionId: input.sessionId, cwd: workspace.path, repoRoot: workspace.path, atSeq: history.length - 1}
  await native.createCandidate(moved)
  await createComparisonNative(ctx).createCandidate(moved)
  const session = all.get(moved.sessionId).session
  assert.deepEqual(session.snapshotEvents(0, session.inheritedEventCount), history)
  assert.equal(session.header.cwd, workspace.path)
  assert.equal(ctx.workingDirectory.get(session), workspace.path)
  const policy = ctx.sandboxPolicy.resolve({session})
  assert.equal(policy.workspaceRoot, workspace.path)
  assert.equal(policy.mode, 'workspace-write')
  assert.equal(ctx.approval.effectivePolicy(session), 'ask')
  assert.equal(ctx.workingDirectory.get(original), input.cwd)
  assert.deepEqual(tracked.prompts, [])
})

test('opens an unconfigured native standalone session and waits for an effective model before broadcast', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t, true)
  const sourceCwd = all.get(input.sourceSessionId).session.header.cwd
  const standalone = { ...input, model: undefined, standalone: true, sourceSessionId: 'standalone-run', sourceCwd, atSeq: -1 }
  const unavailableDefault = { provider: 'unconfigured-provider', model: 'unconfigured-model' }
  let nativeDefault
  ctx.sessionController.agents.agentOptions = () => ({
    get provider() { return nativeDefault?.provider },
    get model() { return nativeDefault?.model },
  })
  ctx.sessionController.commands.requireModel = () => assert.fail('unconfigured creation cannot validate a model')
  ctx.llm.resolveCallConfig = () => assert.fail('unconfigured creation cannot resolve a model')
  const native = createComparisonNative(ctx)
  await assert.rejects(native.createCandidate({ ...input, model: undefined }), /选择模型/)
  assert.deepEqual(await native.createCandidate(standalone), { sessionId: input.sessionId })
  const { session } = all.get(input.sessionId)
  assert.equal(session.snapshotEvents().some(({ type }) => type === 'model/selection'), false)
  assert.equal(Object.hasOwn(session.snapshotEvents()[1].data, 'model'), false)
  assert.equal(await native.isCandidate(input.sessionId), true)
  await assert.rejects(native.readSelectedModel(input.sourceSessionId), /无法验证候选会话归属/)
  assert.equal(await native.readSelectedModel(input.sessionId), undefined)
  const request = { sessionId: input.sessionId, requestId: 'first', text: '比较问题' }
  await assert.rejects(native.deliver(request), /DSH 聊天框选择模型/)
  assert.equal(tracked.prompts.length, 0)

  ctx.sessionController.commands.requireModel = async (selection) => {
    if (selection.provider === unavailableDefault.provider) {
      throw Object.assign(new Error('model unavailable'), { code: 'session/model-unavailable' })
    }
  }
  nativeDefault = unavailableDefault
  assert.equal(await native.readSelectedModel(input.sessionId), undefined)
  nativeDefault = model
  assert.deepEqual(await native.readSelectedModel(input.sessionId), model)
  session.append('model/selection', oldModel)
  assert.deepEqual(await native.readSelectedModel(input.sessionId), oldModel)
  assert.equal((await native.deliver(request)).status, 'queued')
  assert.equal(tracked.prompts.length, 1)
  assert.deepEqual(await native.createCandidate(standalone), { sessionId: input.sessionId })
  assert.equal(tracked.creates, 1)
})

test('honors a native model change in a preset standalone window before first broadcast', async (t) => {
  const { ctx, all, input } = await fixture(t, true)
  const sourceCwd = all.get(input.sourceSessionId).session.header.cwd
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, standalone: true, sourceSessionId: 'standalone-run', sourceCwd, atSeq: -1 })
  all.get(input.sessionId).session.append('model/selection', oldModel)
  assert.deepEqual(await native.readSelectedModel(input.sessionId), oldModel)
  assert.equal((await native.deliver({ sessionId: input.sessionId, requestId: 'first', text: '比较问题' })).status, 'queued')
})

test('uses only session selections for layout windows and records explicit picks without updating the DSH default', async (t) => {
  const { ctx, all, tracked, input, agentFor } = await fixture(t)
  const sourceCwd = all.get(input.sourceSessionId).session.header.cwd
  ctx.agentDefaultModel = { currentSelection: () => model, saveSelection: () => assert.fail('profile default must not change') }
  ctx.sessionController.agents.agentOptions = () => model
  const native = createComparisonNative(ctx)
  const standalone = { ...input, model: undefined, standalone: true, layoutManaged: true,
    sourceSessionId: 'standalone-run', sourceCwd, atSeq: -1 }
  await native.createCandidate(standalone)
  assert.equal(await native.readLayoutModelSelection(input.sessionId), undefined)
  assert.equal((await native.observe(input.sessionId)).model, undefined)
  assert.equal(await native.readSelectedModel(input.sessionId), undefined)
  await assert.rejects(native.deliver({ sessionId: input.sessionId, requestId: 'blocked', text: '比较' }), /选择模型/)
  assert.equal(tracked.prompts.length, 0)
  await assert.rejects(native.selectLayoutModel(input.sourceSessionId, model), /会话归属/)

  const reopened = agentFor(all.get(input.sessionId).session, model)
  reopened.send = (...args) => args
  tracked.validateChild({ agent: reopened })
  all.set(input.sessionId, reopened)
  assert.equal(reopened.model.current(), undefined)
  assert.throws(() => reopened.send('未选模型的原生消息'), /选择模型/)
  const chosen = { ...oldModel, reasoningEffort: 'high' }
  assert.deepEqual(await native.selectLayoutModel(input.sessionId, chosen), { selected: chosen })
  const event = reopened.session.snapshotEvents().at(-1)
  assert.deepEqual(await native.readLayoutModelSelection(input.sessionId), { model: chosen, seq: event.seq, time: event.time })
  assert.deepEqual(await native.readSelectedModel(input.sessionId), chosen)
  assert.deepEqual(reopened.send('可以发送'), ['可以发送'])
  assert.deepEqual(ctx.agentDefaultModel.currentSelection(), model)

  const next = { ...standalone, sessionId: 'next-layout-window', model: chosen }
  await native.createCandidate(next)
  assert.deepEqual(await native.readSelectedModel(next.sessionId), chosen)
  assert.equal(await native.readLayoutModelSelection(next.sessionId), undefined)
  assert.equal(await native.readLayoutModelSelection('missing'), undefined)
  await assert.rejects(native.createCandidate({ ...next, layoutManaged: false }), /已被占用/)
  ctx.llm.resolveCallConfig = async config => {
    assert.deepEqual(config, chosen)
    throw Object.assign(new Error('effort removed from the model'), {name: 'LlmError', code: 'UNSUPPORTED_REASONING_EFFORT'})
  }
  assert.equal(await native.readSelectedModel(next.sessionId), undefined)
  assert.deepEqual(all.get(next.sessionId).session.snapshotEvents().findLast(
    record => record.type === 'model/selection').data, chosen)
})

test('invalidated reasoning effort is actionable before either native model picker changes the session', async t => {
  const { ctx, all, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  const layoutId = 'session-comparison-layout'
  await native.createCandidate({ ...input, nativeWorkbench: true, model: undefined })
  await native.createCandidate({
    ...input, sessionId: layoutId, model: undefined, standalone: true, layoutManaged: true,
    sourceSessionId: 'standalone-run', sourceCwd: all.get(input.sourceSessionId).session.header.cwd, atSeq: -1,
  })

  const selection = { ...model, reasoningEffort: 'high' }
  const unsupported = Object.assign(new Error('host diagnostic with provider details'), {
    name: 'LlmError', code: 'UNSUPPORTED_REASONING_EFFORT',
  })
  const unrecognized = Object.assign(new Error('unexpected registry failure'), { name: 'LlmError', code: 'UNKNOWN' })
  let failure = unsupported
  ctx.llm.resolveCallConfig = async selected => {
    assert.deepEqual(selected, selection)
    if (failure) throw failure
  }
  ctx.sessions.flush = () => assert.fail('invalid selections must not flush a session')

  for (const [id, select] of [[input.sessionId, native.selectTaskModel], [layoutId, native.selectLayoutModel]]) {
    const session = all.get(id).session
    const previousEvents = session.snapshotEvents()
    failure = unsupported
    await assert.rejects(select(id, selection), {
      status: 400, code: 'model-unavailable', message: '当前模型不支持此推理强度，请重新选择推理强度或模型。',
    })
    failure = unrecognized
    await assert.rejects(select(id, selection), error => error === unrecognized)
    assert.deepEqual(session.snapshotEvents(), previousEvents)
  }

  failure = undefined
  ctx.sessions.flush = async () => { throw unsupported }
  await assert.rejects(native.selectLayoutModel(layoutId, selection), error => error === unsupported)
})

test('recovers legacy settings before the first native model step without rewriting ownership history', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t)
  await createComparisonNative(ctx).createCandidate(input)
  const agent = all.get(input.sessionId)
  const event = agent.session.snapshotEvents()[input.atSeq + 2]
  event.data.version = 1
  delete event.data.instruction
  delete event.data.testCommand
  const initialHistory = structuredClone(agent.session.snapshotEvents())
  const configuration = { instruction: 'Check failure recovery.', testCommand: 'npm run verify' }
  const read = []
  const native = createComparisonNative(ctx, async (identity) => { read.push(identity); return configuration })
  assert.deepEqual(await native.createCandidate({ ...input, ...configuration }), { sessionId: input.sessionId })
  const assemble = async (subject) => {
    const context = { agent: subject }
    const assembly = { contexts: [
      { name: 'unrelated', text: 'preserved' },
      { name: tracked.promptContext.name, text: tracked.promptContext.text(context) },
    ] }
    return tracked.promptAssembly(assembly, context, async () => assembly)
  }
  assert.equal((await assemble(all.get(input.sourceSessionId))).contexts[1].text, '')
  const first = await assemble(agent)
  assert.deepEqual(first.contexts[0], { name: 'unrelated', text: 'preserved' })
  assert.match(first.contexts[1].text, /Check failure recovery/)
  assert.match(first.contexts[1].text, /do not run it in this phase.*\nnpm run verify/)
  assert.equal(tracked.promptContext.text({ agent }), first.contexts[1].text)
  assert.deepEqual(read, [{ sessionId: input.sessionId, runId: input.runId }])
  assert.deepEqual(agent.session.snapshotEvents(), initialHistory)
})

test('reads a selected non-Git directory live in read-only task and standalone windows', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t)
  const source = all.get(input.sourceSessionId)
  const cwd = source.session.header.cwd
  const native = createComparisonNative(ctx)
  const task = { ...input, cwd, repoRoot: cwd }
  const standalone = { ...task, sessionId: 'standalone', standalone: true, sourceSessionId: 'standalone-run', sourceCwd: cwd, atSeq: -1 }
  await native.createCandidate(task)
  await native.createCandidate(standalone)
  for (const { sessionId, atSeq } of [task, standalone]) {
    const agent = all.get(sessionId)
    const check = (name, args) => tracked.guard({ name, arguments: args, agent })
    assert.equal(agent.session.inheritedEventCount, atSeq + 1)
    assert.equal((await native.observe(sessionId)).permissionMode, 'read-only')
    assert.match(tracked.promptContext.text({ agent }), /reads the current files in the selected directory/)
    assert.equal(check('read', { file_path: 'README.md' }), undefined)
    assert.match(check('write', { file_path: 'README.md' }), /仅允许读取/)
    assert.match(check('bash', { command: 'npm test' }), /仅允许读取/)
    agent.session.append('turn/start', { turn: 2 })
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    assert.match(check('write', { file_path: 'README.md' }), /仅允许读取/)
    assert.equal((await native.observe(sessionId)).permissionMode, 'read-only')
  }
  await assert.rejects(native.createCandidate({ ...task, sessionId: 'trial-source', mode: 'trial' }), /可写目录会触及来源/)
})

test('reads the official descendant catalog and native child states without activating any session', async (t) => {
  const { ctx, all, tracked, input, sourceEvents } = await fixture(t)
  const sourceId = input.sourceSessionId
  const cwd = all.get(sourceId).session.header.cwd
  const rootRead = ctx.sessionQuery.observeSession
  const observed = []
  const readCatalog = []
  const records = new Map()
  const finished = log(['turn/start', { turn: 1 }], ['turn/end', { turn: 1, reason: { kind: 'completed' } }])
  const queued = log(['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [{ id: 'next' }] }])
  const row = (id, parentId, events, status, mode = 'continuable') => {
    const header = { id, cwd, origin: 'subagent', parentSession: parentId }
    const source = status ? 'live' : 'prepared'
    records.set(id, { header, source, events, inheritedEventCount: 0 })
    if (status) all.set(id, { session: { header, snapshotEvents: () => events }, status, inbox: { hasPending: false } })
    return { kind: 'child', id, parentId, mode, activity: status ? 'running' : 'inactive', label: id }
  }
  const rows = [
    row('working', sourceId, log(['turn/start', { turn: 1 }]), 'running'),
    row('teammate', sourceId, finished, 'idle'),
    row('nested-queued', 'teammate', queued, 'idle'),
    row('archived', sourceId, queued),
    row('finished', sourceId, finished, undefined, 'one-shot'),
  ]
  ctx.workspaceRegistry = { archivedSessionIds: ['archived'] }
  ctx.subagents = {
    async listDescendants(id) { readCatalog.push(id); return id === sourceId ? rows : [] },
    startActivation() { assert.fail('observation cannot start a child') },
  }
  ctx.sessionController.resolveAgent = () => assert.fail('observation cannot resolve an Agent')
  ctx.agents.resume = () => assert.fail('observation cannot resume an Agent')
  ctx.sessionQuery.observeSession = async (id, options) => {
    observed.push(id)
    if (id === sourceId) return rootRead(id)
    const record = records.get(id)
    assert.ok(record)
    if (id === 'missing') throw new Error('child history unreadable')
    if (options) assert.deepEqual(options, { projectionMode: 'none' })
    return { ...record, [Symbol.dispose]() { tracked.disposals += 1 } }
  }
  all.set('unrelated', { session: { header: { id: 'unrelated', cwd } }, status: 'running' })
  const native = createComparisonNative(ctx)
  const before = structuredClone(sourceEvents)
  const result = await native.observe(sourceId)
  assert.equal(result.childrenKnown, true)
  assert.deepEqual(result.children.map(({ sessionId, status, active, parentSessionId, lastEventSeq }) =>
    [sessionId, status, active, parentSessionId, lastEventSeq]), [
    ['working', 'running', true, sourceId, 0],
    ['teammate', 'completed', false, sourceId, 1],
    ['nested-queued', 'queued', true, 'teammate', 0],
    ['archived', 'archived', false, sourceId, 0],
    ['finished', 'completed', false, sourceId, 1],
  ])
  assert.deepEqual(readCatalog, [sourceId])
  assert.deepEqual(observed, [sourceId, ...rows.map(({ id }) => id)])
  assert.equal(tracked.disposals, observed.length)
  assert.equal(tracked.guard({ name: 'subagent', agent: all.get(sourceId) }), undefined)
  const child = await native.observe('working')
  assert.equal(child.origin, 'subagent')
  assert.equal(child.parentSessionId, sourceId)
  assert.equal(child.childrenKnown, true)
  records.set('inherited-only', { header: { id: 'inherited-only', cwd, origin: 'subagent', parentSession: sourceId },
    source: 'prepared', events: finished, inheritedEventCount: finished.length })
  assert.deepEqual(await native.readOwnEvents('inherited-only'), [])
  rows.push(
    row('missing', sourceId, []),
    { kind: 'diagnostic', id: 'damaged', parentId: 'teammate', reason: 'corrupt' },
    { kind: 'child', id: 'remote', parentId: sourceId, mode: 'external', activity: 'inactive' },
  )
  const partial = await native.observe(sourceId)
  assert.equal(partial.childrenKnown, false)
  assert.deepEqual(partial.children.slice(-3).map(({ sessionId, status }) => [sessionId, status]),
    [['missing', 'unknown'], ['damaged', 'unknown'], ['remote', 'unknown']])
  assert.deepEqual(partial.children.slice(0, 5), result.children)
  assert.deepEqual(sourceEvents, before)
  assert.equal(tracked.creates, 0)
})

test('observes consumed native settlements and completed foreground workflow results', async (t) => {
  const { ctx, all, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  const source = all.get(input.sourceSessionId).session
  const notice = { kind: 'subagent-settled', form: 'notice', senderSessionId: 'child' }
  source.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [{ id: 'pending-notice', source: notice }] })
  source.append('user/message', { source: { kind: 'agent-message', form: 'relay', senderSessionId: 'child' } })
  assert.deepEqual((await native.observe(input.sourceSessionId)).childSettlements, [])
  source.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
  source.append('user/message', { source: notice })
  const { seq, time } = source.snapshotEvents().at(-1)
  source.append('tool-workflow/run-start', { runId: 'run' })
  source.append('tool-workflow/agent-start', { runId: 'run', seq: 1, childId: 'workflow-child' })
  source.append('tool-workflow/agent-end', { runId: 'run', seq: 1, outcome: 'completed' })
  const consumed = { sessionId: 'child', seq, time }
  assert.deepEqual((await native.observe(input.sourceSessionId)).childSettlements, [consumed])
  source.append('tool-workflow/run-end', { runId: 'run', stopReason: 'completed' })
  assert.deepEqual((await native.observe(input.sourceSessionId)).childSettlements, [consumed, {
    sessionId: 'workflow-child', seq: source.snapshotEvents().at(-1).seq, time: source.snapshotEvents().at(-1).time, outcome: 'completed',
  }])
})

test('distinguishes unavailable descendant listings from a verified empty catalog', async (t) => {
  const { ctx, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  assert.equal((await native.observe(input.sourceSessionId)).childrenKnown, false)
  ctx.subagents = { async listDescendants() { throw new Error('missing projection') } }
  assert.equal((await native.observe(input.sourceSessionId)).childrenKnown, false)
  ctx.subagents = { async listDescendants() { return [] } }
  const source = await native.observe(input.sourceSessionId)
  assert.equal(source.childrenKnown, true)
  assert.deepEqual(source.children, [])
})

test('restores only a completed inherited plan and keeps both windows read-only', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  const cwd = all.get(input.sourceSessionId).session.header.cwd
  const standalone = { ...input, sessionId: 'shared-plan', standalone: true, sourceSessionId: 'standalone-run',
    sourceCwd: cwd, cwd, repoRoot: cwd, atSeq: -1 }
  await native.createCandidate(standalone)
  const source = all.get(standalone.sessionId)
  source.session.append('turn/start', { turn: 1 })
  const openBoundary = source.session.snapshotEvents().at(-1).seq
  await assert.rejects(native.createCandidate({ ...input, sourceSessionId: standalone.sessionId,
    atSeq: openBoundary, restoredPlan: true }), /未结束的轮次/)
  source.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const restored = { ...input, sourceSessionId: standalone.sessionId, atSeq: source.session.snapshotEvents().at(-1).seq, restoredPlan: true }
  await native.createCandidate(restored)
  const child = all.get(input.sessionId)
  assert.equal(child.session.inheritedEventCount, source.session.snapshotEvents().length)
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'read-only')
  assert.match(tracked.guard({ name: 'write', agent: child }), /仅允许读取/)
  assert.match(tracked.guard({ name: 'subagent', agent: child }), /仅允许读取/)
  const resumed = createComparisonNative(ctx)
  assert.deepEqual(await resumed.createCandidate(restored), { sessionId: input.sessionId })
  assert.equal((await resumed.observe(input.sessionId)).permissionMode, 'read-only')
  assert.equal((await resumed.observe(standalone.sessionId)).permissionMode, 'read-only')
})

test('guards planned work and scopes writes for legacy plans with a persisted native preset', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  await native.createCandidate(input)
  const agent = all.get(input.sessionId)
  const source = all.get(input.sourceSessionId)
  const check = (name, args = {}) => tracked.guard({ name, arguments: args, agent })
  assert.equal(tracked.guard({ name: 'start_comparison', agent: source }), undefined)
  assert.match(check('start_comparison'), /新的用户请求/)
  assert.equal(check('read', { file_path: 'README.md' }), undefined)
  assert.equal(check('glob', { pattern: '**/*.md' }), undefined)
  assert.match(check('read', { file_path: join(input.cwd, '..', 'source', 'README.md') }), /候选工作目录/)
  assert.match(check('grep', { pattern: 'x', path: '../source' }), /候选工作目录/)
  assert.match(check('read', { file_path: 'external.md' }), /候选工作目录/)
  assert.equal(check('run_code', { code: readProgram }), undefined)
  assert.match(check('run_code', { code: 'await import("node:fs");' }), /仅允许读取/)
  assert.match(check('run_code', { code: readProgram + ' await fetch("https://example.com");' }), /仅允许读取/)
  assert.match(check('run_code', { code: readProgram.replace('"README.md"', 'await f()') }), /仅允许读取/)
  assert.match(check('run_code', { code: readProgram, sandbox_permissions: 'workspace-write' }), /权限/)
  assert.match(check('bash', { command: 'touch local.txt' }), /仅允许读取/)
  assert.match(check('write'), /仅允许读取/)
  assert.match(check('subagent'), /仅允许读取/)
  assert.match(tracked.promptContext.text({ agent }), /file_path/)
  ctx.permissionPresets.set(agent.session, 'workspace-write')
  assert.match(check('write', { file_path: 'new.txt' }), /仅允许读取/)
  agent.session.append('turn/start', { turn: 2 })
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'workspace-write')
  assert.equal(check('write', { file_path: 'new.txt' }), undefined)
  assert.match(check('write', { file_path: 'external.md' }), /候选工作树/)
  assert.equal(check('bash', { command: 'npm test' }), undefined)
  assert.match(check('bash', { command: 'npm test', run_in_background: true }), /隔离/)
  assert.match(check('bash', { command: 'npm test', sandbox_permissions: 'danger-full-access' }), /权限/)
  assert.match(check('subagent'), /采纳此路线并启用实施/)
  agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
  assert.match(check('write'), /仅允许读取/)
})

test('keeps native delegation in the adopted trial candidate and scopes descendant tools after deselection', async (t) => {
  const { ctx, all, tracked, input, session, agentFor } = await fixture(t, true)
  const localProviders = { spawn: { prepareContinuable() {} }, fork: { prepareContinuable() {} } }
  ctx.subagents = { list: () => Object.keys(localProviders), getProvider: (name) => localProviders[name] }
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, mode: 'trial', instruction: 'Review retry behavior.', testCommand: 'npm test' })
  const lead = all.get(input.sessionId)
  const check = (agent, name, args = {}) => tracked.guard({ name, arguments: args, agent })
  const context = (agent) => tracked.promptContext.text({ agent })
  assert.match(context(lead), /Review retry behavior/)
  assert.match(check(lead, 'subagent'), /启用实施/)
  native.allowComparisonSource(input.sessionId, true)
  assert.equal(check(lead, 'subagent'), undefined)
  assert.match(context(lead), /Review retry behavior/)
  assert.match(context(lead), /Run the configured verification command after implementation/)
  assert.match(context(lead), /only within this route/)
  assert.equal(check(lead, 'subagent_fork', { cwd: '.' }), undefined)
  assert.match(check(lead, 'subagent', { cwd: '..' }), /沿用候选会话/)
  assert.match(check(lead, 'subagent', { agent_preset: 'unrelated' }), /沿用候选会话/)
  localProviders.external = {}
  assert.match(check(lead, 'subagent'), /进程内/)
  delete localProviders.external
  assert.match(check(lead, 'send_message', { agent_id: input.sourceSessionId }), /不属于此路线/)

  const child = agentFor(session({ id: 'child', cwd: input.repoRoot, origin: 'subagent', parentSession: lead.session.id }, log(
    ['working-directory/change', { cwd: input.cwd }],
    ['sandbox/mode', { mode: 'workspace-write' }],
    ['approval/policy', { policy: 'never' }],
  )))
  all.set('child', child)
  assert.equal(context(child), '', 'an unverified parent link cannot read the route configuration')
  ctx.agents.isOwnedBy = (id, owner) => id === 'child' && owner === lead
  assert.doesNotThrow(() => tracked.validateChild({ agent: child }))
  assert.match(context(child), /Review retry behavior/)
  assert.match(context(child), /only when the parent assigns verification/)
  assert.equal(context(agentFor(session({ id: 'source-child', cwd: input.repoRoot, origin: 'subagent',
    parentSession: input.sourceSessionId }, []))), '')
  assert.equal(check(child, 'write', { file_path: 'result.txt' }), undefined)
  assert.match(check(child, 'write', { file_path: '../../source/result.txt' }), /候选工作树/)
  assert.match(check(child, 'read', { file_path: 'external.md' }), /候选工作目录/)
  assert.equal(check(child, 'send_message', { agent_id: lead.session.id }), undefined)
  const members = [{ id: lead.session.id, name: 'lead' }, { id: child.session.id, name: 'worker' }]
  ctx.agentTeams = { tryMembership: () => ({ root: lead }), listMembers: () => members }
  assert.equal(check(lead, 'spawn_teammate', { name: 'worker' }), undefined)
  assert.equal(check(child, 'team_task_list'), undefined)
  assert.equal(check(lead, 'send_message', { target: 'worker' }), undefined)
  assert.match(check(lead, 'send_message', { target: 'unrelated' }), /不属于此路线/)
  const teamCode = 'console.log(JSON.stringify(await tools.spawn_teammate({"name":"worker"})));'
  assert.equal(check(lead, 'run_code', { code: teamCode }), undefined)
  native.allowComparisonSource(input.sessionId, false)
  assert.match(check(child, 'subagent'), /启用实施/)
  assert.equal(check(child, 'send_message', { target: 'lead' }), undefined)
  assert.equal(check(child, 'write', { file_path: 'result.txt' }), undefined)
  child.session.append('sandbox/mode', { mode: 'danger-full-access' })
  assert.throws(() => tracked.validateChild({ agent: child }), /原生权限/)
  assert.match(check(child, 'write', { file_path: 'result.txt' }), /仅允许读取/)
})

test('group archive changes only the named owned window and respects native busy and archive state', async (t) => {
  const { ctx, input } = await fixture(t, true)
  const native = createComparisonNative(ctx)
  await native.createCandidate(input)
  const { sessionId, runId, sourceSessionId } = input
  const archivedSessionIds = ['previously-archived', 'child']
  const calls = []
  let busy = true
  ctx.workspaceRegistry = {
    archivedSessionIds,
    async archiveSession(id, options) {
      assert.equal(options, undefined)
      calls.push(['archive', id])
      if (busy) throw Object.assign(new Error('active session'), { name: 'WorkspaceActiveSessionError' })
      archivedSessionIds.push(id)
    },
    async unarchiveSession(id) {
      calls.push(['restore', id])
      archivedSessionIds.splice(archivedSessionIds.indexOf(id), 1)
    },
  }
  ctx.subagents = { listDescendants() { assert.fail('group archive should target only the window') } }
  const action = { sessionId, runId, archived: true }
  assert.equal(await native.setWorkbenchMemberArchived({ ...action, sessionId: sourceSessionId }), false)
  assert.equal(await native.setWorkbenchMemberArchived({ ...action, runId: 'other-workbench' }), false)
  assert.equal(await native.setWorkbenchMemberArchived({ ...action, sessionId: 'gone' }), false)
  assert.deepEqual(calls, [])
  await assert.rejects(native.setWorkbenchMemberArchived(action), /仍在运行/)
  assert.deepEqual(archivedSessionIds, ['previously-archived', 'child'])
  busy = false
  assert.equal(await native.setWorkbenchMemberArchived(action), true)
  assert.equal(await native.setWorkbenchMemberArchived(action), false)
  assert.equal(await native.setWorkbenchMemberArchived({ ...action, archived: false, runId: 'other-workbench' }), false)
  assert.deepEqual(archivedSessionIds, ['previously-archived', 'child', sessionId])
  assert.equal(await native.setWorkbenchMemberArchived({ ...action, archived: false }), true)
  assert.equal(await native.setWorkbenchMemberArchived({ ...action, archived: false }), false)
  assert.deepEqual(archivedSessionIds, ['previously-archived', 'child'])
  assert.deepEqual(calls, [['archive', sessionId], ['archive', sessionId], ['restore', sessionId]])
})

test('worktree occupancy checks live directories and queues without opening session history', async (t) => {
  const { base, input } = await fixture(t, true)
  const alias = join(base, 'candidate-alias')
  await symlink(input.cwd, alias)
  const userMessage = { source: { kind: 'user' } }
  const makeAgent = (id, cwd, status = 'idle', nextTurn = [], nextStep = []) => ({
    id, status, session: { cwd, header: { cwd: input.repoRoot } },
    inbox: { hasPending: nextTurn.length > 0 || nextStep.length > 0, nextTurn, nextStep },
  })
  const agents = [
    makeAgent('running', alias, 'running'),
    makeAgent('queued', input.cwd, 'idle', [userMessage]),
    makeAgent('steered', input.cwd, 'idle', [], [userMessage]),
    makeAgent('idle', input.cwd),
    makeAgent('notice', input.cwd, 'idle', [], [{ source: { kind: 'working-directory' } }]),
    makeAgent('outside', join(base, 'source'), 'running'),
  ]
  const native = createComparisonNative({
    agents: { list: () => agents },
    workingDirectory: { get: session => session.cwd },
    get sessionQuery() { assert.fail('worktree occupancy must not read session history') },
  })
  assert.deepEqual(await native.readActiveWorktreeReferences(input.repoRoot), ['running', 'queued', 'steered'])
  const creating = native.createCandidate({ ...input, sessionId: 'creating' })
  assert.deepEqual(await native.readActiveWorktreeReferences(input.repoRoot), ['running', 'queued', 'steered', 'creating'])
  await assert.rejects(creating, /只读方案能力/)
  assert.deepEqual(await native.readActiveWorktreeReferences(input.repoRoot), ['running', 'queued', 'steered'])
})

test('DSH prompt admission and same-client sending only protect their target checkout', async (t) => {
  const {base, input} = await fixture(t, true)
  const unrelated = join(base, 'source')
  const agents = ['sending', 'editing'].map(id => ({
    id, status: 'idle', inbox: {hasPending: false}, session: {cwd: input.cwd},
  }))
  const opened = []
  const native = createComparisonNative({
    agents: {list: () => agents, get: id => agents.find(agent => agent.id === id)},
    workingDirectory: {get: session => session.cwd},
    sessionQuery: {async observeSession(id) {
      opened.push(id)
      return {header: {id, cwd: unrelated}, projections: {values: {workingDirectory: unrelated}}}
    }},
  })
  let finish
  const admission = new Promise(resolve => { finish = resolve })
  class Controller {
    invocation = 'Qask initialization'
    async prompt() {
      assert.equal(this.invocation, 'original DSH peer')
      return admission
    }
  }
  const controller = new Controller()
  const dispose = wrapNativeWorktreeMethod(controller, 'prompt',
    ([{sessionId}], next) => native.withNativePrompt(sessionId, next))
  const receiver = Object.create(controller)
  receiver.invocation = 'original DSH peer'
  const queued = receiver.prompt({sessionId: 'sending'})
  try {
    assert.deepEqual(await native.readActiveWorktreeReferences(input.repoRoot), ['sending'])
    assert.deepEqual(await native.readActiveWorktreeReferences(unrelated), [])
    assert.deepEqual(await native.withNativePromptHints(['editing', 'other-cold'],
      () => native.readActiveWorktreeReferences(input.repoRoot)), ['sending', 'editing'])
    assert.deepEqual(opened, ['other-cold'])
  } finally {
    finish({accepted: true})
    await queued
    dispose()
  }
  assert.deepEqual(await native.readActiveWorktreeReferences(input.repoRoot), [])
  assert.equal(Object.hasOwn(controller, 'prompt'), false)
})

test('unsupported native method slots leave the host method intact', async () => {
  class Controller { async prompt() { return 'native' } }
  const frozen = Object.freeze(new Controller())
  const intercept = () => assert.fail('an immutable method cannot be intercepted')
  assert.equal(wrapNativeWorktreeMethod(frozen, 'prompt', intercept), undefined)
  assert.equal(await frozen.prompt(), 'native')
  const accessor = {}
  Object.defineProperty(accessor, 'prompt', {get: () => assert.fail('inspection must not call a getter')})
  assert.equal(wrapNativeWorktreeMethod(accessor, 'prompt', intercept), undefined)
  const controller = new Controller()
  const lease = wrapNativeWorktreeMethod(controller, 'prompt', (_, next) => next())
  assert.equal(lease.isInstalledOn(controller), true)
  const replacement = async () => 'replacement'
  controller.prompt = replacement
  assert.equal(lease.isInstalledOn(controller), false)
  lease()
  assert.equal(controller.prompt, replacement)
})

test('the native slash menu restores only on candidate requests and supplements missing project skills', async () => {
  const binding = {ctx: {}}
  let source
  let group = {source: 'skill', status: 'pending', items: []}
  const listeners = new Set()
  const menu = {
    getSnapshot() { return {groups: [group]} },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  }
  let prepared = 0
  let fetched = 0
  installNativeWorktreeSkills({
    registerSource(value) { source = value; return () => {} },
    sessionOf() { return {menu} },
  }, () => binding, async () => { prepared++; return prepared === 1 }, {
    skills: {async list() {
      fetched++
      return {ok: true, value: {skills: [{name: 'existing'}, {name: 'project-skill'}]}}
    }},
  })
  assert.equal(source.warm, undefined)
  assert.equal(prepared, 0)
  assert.equal(fetched, 0)
  const signal = new AbortController().signal
  const candidates = source.candidates({sessionId: 'ordinary'}, {query: '', signal})
  group = {source: 'skill', status: 'ready', items: [{name: 'existing'}]}
  for (const notify of listeners) notify()
  assert.deepEqual(await candidates, [{name: 'project-skill'}])
  assert.deepEqual(source.onPick({candidate: {name: 'project-skill'}}), {text: '/project-skill '})
  assert.equal(prepared, 1)
  assert.equal(fetched, 1)
})

test('obsolete slash queries cancel promptly while a current query shares worktree preparation', async () => {
  const binding = {ctx: {}}
  let source
  let completeRestore
  let restoreSignal
  const requests = []
  const dispose = installNativeWorktreeSkills({
    registerSource(value) { source = value; return () => {} },
    sessionOf() { return {menu: {getSnapshot: () => ({groups: []})}} },
  }, () => binding, (_sessionId, signal) => {
    restoreSignal = signal
    return new Promise(resolve => { completeRestore = resolve })
  }, {skills: {async list({query}) {
    requests.push(query)
    return {ok: true, value: {skills: [{name: 'project-skill'}]}}
  }}})
  const obsolete = new AbortController()
  const ignored = source.candidates({sessionId: 'ordinary'}, {query: 'old', signal: obsolete.signal})
  const current = source.candidates({sessionId: 'ordinary'}, {query: 'project', signal: new AbortController().signal})
  obsolete.abort()
  await assert.rejects(ignored, {name: 'AbortError'})
  assert.equal(restoreSignal.aborted, false)
  assert.deepEqual(requests, [])
  completeRestore(true)
  assert.deepEqual(await current, [{name: 'project-skill'}])
  assert.deepEqual(requests, ['project'])
  dispose()
})

test('a stalled native slash group falls back to known names and a stalled catalog releases the query', async (t) => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const binding = {ctx: {}}
  const listeners = new Set()
  let source
  let catalogSignal
  let stallCatalog = false
  const dispose = installNativeWorktreeSkills({
    registerSource(value) { source = value; return () => {} },
    sessionOf() { return {menu: {
      getSnapshot: () => ({groups: [{source: 'skill', status: 'pending', items: [{name: 'existing'}]}]}),
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    }} },
  }, () => binding, async () => true, {skills: {async list(_input, signal) {
    catalogSignal = signal
    if (stallCatalog) return new Promise(() => {})
    return {ok: true, value: {skills: [{name: 'existing'}, {name: 'project-skill'}]}}
  }}})
  const candidates = () => source.candidates({sessionId: 'ordinary'}, {query: '', signal: new AbortController().signal})
  const fallback = candidates()
  await new Promise(setImmediate)
  assert.equal(listeners.size, 1)
  t.mock.timers.tick(500)
  assert.deepEqual(await fallback, [{name: 'project-skill'}])
  assert.equal(listeners.size, 0)

  stallCatalog = true
  const timedOut = candidates()
  await new Promise(setImmediate)
  assert.equal(catalogSignal.aborted, false)
  t.mock.timers.tick(10_000)
  assert.deepEqual(await timedOut, [])
  assert.equal(catalogSignal.aborted, true)
  assert.equal(listeners.size, 0)
  dispose()
})

test('optional branch deletion uses fresh saved-session proofs without opening history during the check', async (t) => {
  const {base, input} = await fixture(t, true)
  const alias = join(base, 'candidate-alias')
  const unrelated = join(base, 'source')
  const unreferenced = join(base, 'unreferenced-worktree')
  await symlink(input.repoRoot, alias)
  const header = {id: 'ordinary-closed-session', cwd: unrelated, isSeeded: true}
  const live = []
  const opened = []
  let listings = 0
  let revision = 'original'
  let events = []
  let finishRead
  const native = createComparisonNative({
    workingDirectory: {get: session => session.cwd},
    sessions: {list: () => live},
    sessionPersistence: {
      list: async () => {
        listings++
        return [{header, revision}]
      },
      async open(id, mode) {
        assert.equal(mode, 'read')
        opened.push(id)
        return {header, inheritedEventCount: events.length, read: async () => ({events}), close: async () => finishRead()}
      },
    },
  })

  async function warmSavedProof() {
    const read = new Promise(resolve => { finishRead = resolve })
    const before = opened.length
    assert.equal(await native.canDeleteWorktreeBranch(input.repoRoot), false)
    assert.equal(opened.length, before, 'the request does not wait on a cold log read')
    let timer
    try {
      await Promise.race([read, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('directory proof was not refreshed')), 1000)
      })])
    } finally { clearTimeout(timer) }
    await new Promise(resolve => setImmediate(resolve))
  }

  await warmSavedProof()
  assert.equal(await native.canDeleteWorktreeBranch(input.repoRoot), true)
  assert.equal(await native.canDeleteWorktreeBranch(input.repoRoot), true)
  assert.deepEqual(opened, [header.id])

  live.push({id: 'ordinary-open-session', header: {cwd: unrelated}, cwd: join(alias, 'src')})
  assert.equal(await native.canDeleteWorktreeBranch(input.repoRoot), false)
  const beforeBatch = listings
  assert.deepEqual(await native.worktreeDirectoriesWithoutSessionReferences([input.repoRoot, unrelated, unreferenced]), [unreferenced])
  assert.equal(listings, beforeBatch + 1)
  assert.deepEqual(opened, [header.id], 'the batch does not open more logs')
  live.pop()
  revision = 'moved'
  events = log(['working-directory/change', {cwd: join(alias, 'src')}])
  await warmSavedProof()
  assert.equal(await native.canDeleteWorktreeBranch(input.repoRoot), false)
  await rename(input.repoRoot, join(base, 'moved-candidate'))
  assert.equal(await native.canDeleteWorktreeBranch(input.repoRoot), false,
    'the final check after directory deletion still sees references through a dangling alias')
  assert.deepEqual(opened, [header.id, header.id])
})

test('archives only an unused candidate and detects session references through current working directories', async (t) => {
  const { ctx, all, input, session, agentFor } = await fixture(t, true)
  const archivedSessionIds = []
  ctx.workspaceRegistry = {
    archivedSessionIds,
    async archiveSession(id, options) { assert.equal(options, undefined); archivedSessionIds.push(id) },
    async unarchiveSession(id) { archivedSessionIds.splice(archivedSessionIds.indexOf(id), 1) },
  }
  let rows = []
  ctx.subagents = { listDescendants: async () => rows }
  const native = createComparisonNative(ctx)
  await native.createCandidate(input)
  const foreign = agentFor(session({ id: 'other', cwd: all.get(input.sourceSessionId).session.header.cwd },
    log(['working-directory/change', { cwd: input.cwd }])))
  all.set('other', foreign)
  assert.deepEqual(await native.readSessionReferences(input.repoRoot), [
    { sessionId: input.sessionId, archived: false }, { sessionId: 'other', archived: false },
  ])
  const archive = { sessionId: input.sessionId, cwd: input.cwd, runId: input.runId }
  await assert.rejects(native.archiveCandidate({ ...archive, runId: 'unrelated' }), /归属/)
  native.allowComparisonSource(input.sessionId, true)
  await assert.rejects(native.archiveCandidate(archive), /仍被使用/)
  native.allowComparisonSource(input.sessionId, false)
  rows = [{ kind: 'diagnostic', id: 'missing', parentId: input.sessionId }]
  await assert.rejects(native.archiveCandidate(archive), /子任务/)
  rows = []
  await assert.rejects(native.archiveCandidate(archive), /其他会话仍引用/)
  all.delete('other')
  const moved = agentFor(session({id: 'moved-away', cwd: input.cwd},
    log(['working-directory/change', {cwd: all.get(input.sourceSessionId).session.header.cwd}])))
  all.set('moved-away', moved)
  assert.deepEqual(await native.readSessionReferences(input.repoRoot), [
    {sessionId: input.sessionId, archived: false}, {sessionId: 'moved-away', archived: false, historical: true},
  ])
  all.delete('moved-away')
  await assert.rejects(native.archiveCandidate({...archive, expectedSessionIds: [input.sessionId, 'changed-child']}), /子任务已变化/)
  assert.deepEqual(archivedSessionIds, [])
  assert.deepEqual(await native.archiveCandidate({...archive, expectedSessionIds: [input.sessionId]}), { archivedSessionIds: [input.sessionId] })
  assert.equal((await native.readSessionReferences(input.repoRoot))[0].archived, true)
  await assert.rejects(native.deliver({ sessionId: input.sessionId, requestId: 'blocked', text: 'resume' }), /已归档/)
  await native.unarchiveCandidate(archive)
  assert.equal((await native.readSessionReferences(input.repoRoot))[0].archived, false)
})

test('archives an idle owned descendant tree, preserves earlier archives, and rolls back a partial archive', async (t) => {
  const { ctx, all, input, base, session, agentFor } = await fixture(t, true)
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, mode: 'trial' })
  const { sessionId, repoRoot, cwd, runId } = input
  const member = (id, parentId) => {
    const agent = agentFor(session({ id, cwd: repoRoot, origin: 'subagent', parentSession: parentId }, log(
      ['working-directory/change', { cwd }],
      ['turn/start', { turn: 1 }],
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
    )))
    all.set(id, agent)
    return { kind: 'child', id, parentId, mode: 'continuable' }
  }
  const rows = [member('child', sessionId), member('leaf', 'child'), member('previously-archived', sessionId)]
  ctx.subagents = { listDescendants: async () => rows }
  const archivedSessionIds = ['previously-archived']
  const changes = []
  let refusal
  ctx.workspaceRegistry = {
    archivedSessionIds,
    async archiveSession(id, options) {
      assert.equal(options, undefined)
      changes.push(['archive', id])
      if (id === refusal) throw new Error('native refused busy member')
      archivedSessionIds.push(id)
    },
    async unarchiveSession(id) {
      changes.push(['unarchive', id])
      archivedSessionIds.splice(archivedSessionIds.indexOf(id), 1)
    },
  }
  const request = { sessionId, cwd, runId }
  const tree = { sessionIds: [sessionId, 'child', 'leaf', 'previously-archived'] }
  assert.deepEqual(await native.readCandidateArchiveTree(request), tree)
  const leaf = all.get('leaf')
  leaf.inbox.nextTurn.push({ id: 'queued' })
  await assert.rejects(native.archiveCandidate(request), /仍被使用/)
  leaf.inbox.nextTurn.length = 0
  leaf.session.append('working-directory/change', { cwd: all.get(input.sourceSessionId).session.header.cwd })
  await assert.rejects(native.archiveCandidate(request), /工作目录已变化/)
  leaf.session.append('working-directory/change', { cwd })
  leaf.session.header.parentSession = input.sourceSessionId
  await assert.rejects(native.archiveCandidate(request), /原生目录不符/)
  leaf.session.header.parentSession = 'child'
  assert.deepEqual(changes, [], 'invalid and busy trees are left untouched')

  refusal = 'child'
  await assert.rejects(native.archiveCandidate(request), /native refused busy member/)
  assert.deepEqual(changes, [['archive', 'leaf'], ['archive', 'child'], ['unarchive', 'leaf']])
  assert.deepEqual(archivedSessionIds, ['previously-archived'])
  refusal = undefined
  changes.length = 0
  const archived = await native.archiveCandidate(request)
  assert.deepEqual(archived, { archivedSessionIds: ['leaf', 'child', sessionId] })
  assert.deepEqual(changes, [['archive', 'leaf'], ['archive', 'child'], ['archive', sessionId]])
  assert.ok((await native.readSessionReferences(repoRoot)).every(ref => ref.archived))
  await assert.rejects(native.unarchiveCandidate({ ...request, sessionIds: [input.sourceSessionId] }), /不属于/)

  const quarantine = join(base, 'quarantine')
  await rename(repoRoot, quarantine)
  assert.deepEqual(await native.readCandidateArchiveTree(request, { allowMissing: true }), tree)
  await assert.rejects(native.unarchiveCandidate({ ...request, sessionIds: archived.archivedSessionIds }), /ENOENT/)
  await rename(quarantine, repoRoot)
  await native.unarchiveCandidate({ ...request, sessionIds: archived.archivedSessionIds })
  assert.deepEqual(changes.slice(-3), [['unarchive', 'leaf'], ['unarchive', 'child'], ['unarchive', sessionId]])
  assert.deepEqual(archivedSessionIds, ['previously-archived'])
})

test('restores a historical candidate from its native history after the original checkout is removed', async (t) => {
  const { ctx, all, input, base } = await fixture(t)
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, mode: 'trial' })
  const source = all.get(input.sessionId).session
  source.append('turn/start', { turn: 2 })
  source.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  ctx.workspaceRegistry = { archivedSessionIds: [input.sessionId] }
  await rm(input.cwd, { recursive: true })
  const cwd = join(base, 'restored')
  await mkdir(cwd)
  await native.createCandidate({
    ...input, sessionId: 'restored-session', sourceSessionId: input.sessionId, atSeq: source.snapshotEvents().at(-1).seq,
    cwd, repoRoot: cwd, mode: 'trial', runId: 'restored-run',
  })
  const restored = await native.observe('restored-session')
  assert.equal(restored.cwd, cwd)
  assert.equal(restored.permissionMode, 'workspace-write')
  assert.equal(restored.latestCompletedSeq, source.snapshotEvents().at(-1).seq)
})

test('uses the complete isolated worktree as the sandbox root for a nested native cwd', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t, true)
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, mode: 'trial' })
  const agent = all.get(input.sessionId)
  const check = (name, args) => tracked.guard({ name, arguments: args, agent })
  assert.equal(agent.session.header.cwd, input.repoRoot)
  assert.equal((await native.observe(input.sessionId)).cwd, input.cwd)
  assert.equal(check('read', { file_path: '../README.md' }), undefined)
  assert.equal(check('write', { file_path: '../new.txt' }), undefined)
  assert.match(check('write', { file_path: '../../outside.txt' }), /候选工作树/)
  assert.equal(check('bash', { command: 'npm test', workdir: '..' }), undefined)
  assert.match(check('bash', { command: 'npm test', workdir: '../..' }), /候选工作树/)
})

test('allows a selected continuation to compare again only from a newer user turn', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  await native.createCandidate(input)
  const agent = all.get(input.sessionId)
  const check = (name, args = {}) => tracked.guard({ name, arguments: args, agent })
  const selectedAt = Date.now()
  agent.session.append('turn/start', { turn: 2 })
  agent.session.append('user/message', { source: { kind: 'user' } })
  agent.session.snapshotEvents().at(-1).time = selectedAt - 1
  native.allowComparisonSource(input.sessionId, true, selectedAt)
  assert.match(check('start_comparison'), /新的用户请求/)
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  agent.session.append('turn/start', { turn: 3 })
  agent.session.append('user/message', { source: { kind: 'user' } })
  agent.session.snapshotEvents().at(-1).time = selectedAt + 1
  assert.equal(check('start_comparison'), undefined)
  const code = 'console.log(JSON.stringify(await tools.start_comparison({"question":"compare"})));'
  assert.equal(check('run_code', { code }), undefined)
  native.allowComparisonSource(input.sessionId, false)
  assert.match(check('start_comparison'), /新的用户请求/)
})

test('verifies the selected model before initial dispatch and honors native changes afterward', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  await native.createCandidate(input)
  const agent = all.get(input.sessionId)
  const { session } = agent
  session.append('model/selection', oldModel)
  const first = { sessionId: input.sessionId, requestId: 'first', text: '比较问题' }
  await assert.rejects(native.deliver(first), /实际模型/)
  session.append('model/selection', model)
  assert.equal((await native.deliver(first)).status, 'queued')
  agent.inbox.nextTurn.length = 0
  session.append('turn/start', { turn: 2 })
  session.append('user/message', { source: { kind: 'user', rpcId: 'first' } })
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  session.append('model/selection', oldModel)
  assert.equal((await native.deliver({ ...first, requestId: 'followup' })).status, 'queued')
  assert.equal(tracked.prompts.length, 2)
})

test('opens only referenced inherited attachments and rejects unavailable or unsupported materials', async (t) => {
  const { ctx, all, tracked, input, base } = await fixture(t)
  const native = createComparisonNative(ctx)
  const filePath = join(base, 'stored-material.txt')
  const otherPath = join(base, 'unreferenced.txt')
  await Promise.all([writeFile(filePath, 'reference'), writeFile(otherPath, 'unreferenced')])
  ctx.attachments = { fileHostPath: () => filePath, imageHostPath: () => filePath }
  const source = all.get(input.sourceSessionId).session
  source.append('turn/start', { turn: 2 })
  source.append('user/message', { source: { kind: 'user', rpcId: 'inherited' },
    content: [{ type: 'file', attachment: { attachmentId: 'allowed-file' } }] })
  source.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  const fork = { ...input, atSeq: source.snapshotEvents().at(-1).seq }
  await native.createCandidate(fork)
  const agent = all.get(input.sessionId)
  const check = (file_path) => tracked.guard({ name: 'read', arguments: { file_path }, agent })
  assert.equal(check(filePath), undefined)
  assert.match(check(otherPath), /本会话的附件/)
  const request = { sessionId: input.sessionId, requestId: 'inherited', text: 'compare' }
  await assert.rejects(native.deliver(request), /历史请求冲突/)
  await rm(filePath)
  await assert.rejects(native.deliver({ ...request, requestId: 'new' }), /附件不可读/)
  await writeFile(filePath, 'image placeholder')
  source.append('turn/start', { turn: 3 })
  source.append('user/message', { source: { kind: 'user' }, content: [{ type: 'image', attachment: { attachmentId: 'shared-image' } }] })
  source.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  ctx.llm.resolveModelInfo = async () => ({ inputModalities: ['text'] })
  await assert.rejects(native.createCandidate({ ...fork, sessionId: 'session-text-only', atSeq: source.snapshotEvents().at(-1).seq }), /无法读取共同上下文中的图片/)
})

test('deduplicates native delivery and removes only the owned request occurrence', async (t) => {
  const { ctx, all, tracked, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  await native.createCandidate(input)
  const request = { sessionId: input.sessionId, requestId: 'own', text: '比较问题', receipts: ['file-1'], mode: 'steer' }
  const agent = all.get(input.sessionId)
  agent.inbox.nextStep.push({ id: 'another', source: { kind: 'user', rpcId: 'another' } })
  const expected = { status: 'steered', occurrenceId: 'occurrence-own' }
  assert.deepEqual(await native.deliver(request), expected)
  assert.deepEqual(await native.deliver(request), expected)
  assert.equal(tracked.prompts.length, 1)
  assert.deepEqual(tracked.prompts[0].content, [{ type: 'file', receiptId: 'file-1' }, { type: 'text', text: '比较问题' }])
  assert.equal(await native.cancelQueued(input.sessionId, 'own'), true)
  assert.deepEqual(tracked.cancelled, ['occurrence-own'])
  assert.deepEqual(agent.inbox.nextStep.map((message) => message.id), ['another'])
  assert.equal(await native.cancelQueued(input.sessionId, 'own'), false)
})

test('missing optional native services leave comparison disabled', () => {
  const native = createComparisonNative({})
  assert.equal(native.capabilities().plan, false)
  assert.equal(native.capabilities().trial, false)
  assert.ok(native.capabilities().reason)
})

test('reads source acknowledgement events from persistence after a live flush', async () => {
  const source = { id: 'session-source' }
  const durable = log(['turn/start', { turn: 1 }], ['turn/end', { turn: 1, reason: { kind: 'completed' } }])
  const trace = []
  let readError
  const native = createComparisonNative({
    sessions: {
      get: () => source,
      async flush(session) { assert.equal(session, source); trace.push('flush') },
    },
    sessionPersistence: {
      async open(id, mode) {
        assert.equal(id, source.id)
        assert.equal(mode, 'read')
        trace.push('open')
        return {
          async read() { trace.push('read'); if (readError) throw readError; return { events: durable } },
          async close() { trace.push('close') },
        }
      },
    },
  })
  assert.deepEqual(await native.readDurableEvents(source.id), durable)
  assert.deepEqual(trace, ['flush', 'open', 'read', 'close'])
  trace.length = 0
  readError = new Error('fixture persisted read failed')
  await assert.rejects(native.readDurableEvents(source.id), /fixture persisted read failed/)
  assert.deepEqual(trace, ['flush', 'open', 'read', 'close'])
})

test('task windows seed native read-only permissions and expose them as observed facts', async (t) => {
  const { ctx, all, input } = await fixture(t)
  ctx.permissionPresets.names.unshift('read-only')
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, nativeWorkbench: true, taskMode: 'plan' })
  const agent = all.get(input.sessionId)
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'read-only')
  assert.equal(agent.session.snapshotEvents().findLast(e => e.type === 'permission/preset').data.preset, 'read-only')
  // The seeded read-only preset must not become the user's new-session default.
  assert.equal(ctx.permissionPresets.defaultPreset, 'workspace-write')
})

test('assertRouteWritable accepts an idle window inside its own worktree and refuses a shared source directory', async (t) => {
  const { ctx, all, input } = await fixture(t)
  const native = createComparisonNative(ctx)
  await native.createCandidate({ ...input, nativeWorkbench: true, taskMode: 'trial' })
  const agent = all.get(input.sessionId)
  const history = structuredClone(agent.session.snapshotEvents())
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'workspace-write')
  // A writable worktree window passes, and the check never mutates permissions.
  await native.assertRouteWritable(input.sessionId, input.cwd, input.repoRoot)
  assert.deepEqual(agent.session.snapshotEvents(), history)
  // While the window is busy, implementation is refused.
  agent.status = 'running'
  await assert.rejects(native.assertRouteWritable(input.sessionId, input.cwd, input.repoRoot), /完成后开始实施/)
  agent.status = 'idle'
  // A window seated in the shared source directory cannot be implemented in place.
  const sourceCwd = all.get(input.sourceSessionId).session.header.cwd
  const shared = { ...input, sessionId: 'shared-source-task', cwd: sourceCwd, repoRoot: sourceCwd, nativeWorkbench: true, taskMode: 'plan' }
  await native.createCandidate(shared)
  await assert.rejects(native.assertRouteWritable(shared.sessionId, sourceCwd, sourceCwd), /独立的 Git 工作树/)
  assert.equal((await native.observe(shared.sessionId)).permissionMode, 'read-only')
  agent.session.append('working-directory/change', { cwd: sourceCwd })
  await assert.rejects(native.assertRouteWritable(input.sessionId, sourceCwd, sourceCwd), /写入沙箱仍属于创建窗口时的目录/)
  assert.equal(agent.session.header.cwd, input.repoRoot)
  assert.equal((await native.observe(input.sessionId)).permissionMode, 'workspace-write')
})

const adoptionType = 'plugin:dsh-multipane/adoption-context'
function appendNativeRecord(session, type, data) {
  const seq = session.seq
  session.append(type, structuredClone(data))
  session.eventAt(seq).ignorable = true
  return seq
}

test('adoption records persist as context without prompting, queueing or impersonating replies', async t => {
  const {ctx, all, tracked, input} = await fixture(t)
  const source = all.get(input.sourceSessionId)
  let flushes = 0
  ctx.sessions.flush = async () => { flushes += 1 }
  const native = createComparisonNative(ctx, undefined, appendNativeRecord)
  const request = {sessionId: input.sourceSessionId, requestId: 'adopt-one', cwd: source.session.header.cwd,
    text: '用户选择窗口 2。原始回复：修复边界检查；测试 3 项通过。'}
  const before = source.session.snapshotEvents()
  await native.prepareAdoptionContext()
  const receipt = await native.recordAdoptionContext(request)
  assert.equal(receipt.status, 'recorded')
  assert.equal(source.status, 'idle')
  assert.equal(source.inbox.hasPending, false)
  assert.equal(tracked.prompts.length, 0)
  assert.deepEqual(source.session.snapshotEvents().slice(0, before.length), before)
  assert.equal(source.session.snapshotEvents().length, before.length + 1)
  assert.equal(source.session.eventAt(receipt.seq).type, adoptionType)
  assert.equal(source.session.eventAt(receipt.seq).surfaceOp, undefined)
  assert.equal(flushes, 1)
  assert.deepEqual(await native.recordAdoptionContext(request), receipt)
  assert.equal(source.session.snapshotEvents().length, before.length + 1)
  assert.equal(flushes, 2)
  tracked.contexts.clear()
  createComparisonNative(ctx, undefined, appendNativeRecord)
  const context = tracked.contexts.get('qask:adopted-results')
  assert.equal(context.required, true)
  assert.equal(context.interpolate, false)
  assert.ok(context.text({agent: source}).includes(request.text))
  assert.equal(context.text({agent: {session: {snapshotEvents: () => []}}}), '')
  await assert.rejects(native.recordAdoptionContext({...request, text: 'different'}), /不同/)
})

test('adoption flush failure retries the same native record and never sends a message', async t => {
  const {ctx, all, tracked, input} = await fixture(t)
  const source = all.get(input.sourceSessionId)
  const native = createComparisonNative(ctx, undefined, appendNativeRecord)
  const request = {sessionId: input.sourceSessionId, requestId: 'flush-retry', cwd: source.session.header.cwd, text: '采用的结果'}
  ctx.sessions.flush = async () => { throw new Error('disk full') }
  await assert.rejects(native.recordAdoptionContext(request), /disk full/)
  assert.equal(source.session.snapshotEvents().filter(event => event.type === adoptionType).length, 1)
  ctx.sessions.flush = async () => {}
  await native.recordAdoptionContext(request)
  assert.equal(source.session.snapshotEvents().filter(event => event.type === adoptionType).length, 1)
  assert.equal(source.inbox.hasPending, false)
  assert.equal(tracked.prompts.length, 0)
})

test('adoption removes only a legacy handoff queue item and refuses active or moved sources', async t => {
  const {ctx, all, tracked, input} = await fixture(t)
  const source = all.get(input.sourceSessionId)
  const native = createComparisonNative(ctx, undefined, appendNativeRecord)
  const request = {sessionId: input.sourceSessionId, requestId: 'old-handoff', cwd: source.session.header.cwd, text: '交接结果'}
  source.inbox.nextTurn.push({id: 'old-item', source: {kind: 'user', rpcId: request.requestId}})
  source.inbox.nextTurn.push({id: 'user-item', source: {kind: 'user', rpcId: 'user-request'}})
  await assert.rejects(native.recordAdoptionContext(request), /还有待发消息/)
  assert.deepEqual(tracked.cancelled, ['old-item'])
  assert.deepEqual(source.inbox.nextTurn.map(item => item.id), ['user-item'])
  source.inbox.nextTurn.length = 0
  source.status = 'running'
  await assert.rejects(native.recordAdoptionContext(request), /仍在运行/)
  source.status = 'idle'
  source.session.append('working-directory/change', {cwd: input.cwd})
  await assert.rejects(native.recordAdoptionContext(request), /目录已变化/)
  assert.equal(source.session.snapshotEvents().some(event => event.type === adoptionType), false)
  assert.equal(tracked.prompts.length, 0)
})

test('silent adoption fails closed if context assembly is unavailable or an old handoff was consumed', async t => {
  const {ctx, all, tracked, input} = await fixture(t)
  const source = all.get(input.sourceSessionId)
  const request = {sessionId: input.sourceSessionId, requestId: 'old-consumed', cwd: source.session.header.cwd, text: '交接结果'}
  const native = createComparisonNative(ctx, undefined, appendNativeRecord)
  source.session.append('user/message', {source: {kind: 'user', rpcId: request.requestId}, content: [{type: 'text', text: request.text}]})
  await assert.rejects(native.recordAdoptionContext(request), /旧版交接已进入/)
  ctx.systemPrompt = undefined
  const unavailable = createComparisonNative(ctx, undefined, appendNativeRecord)
  await assert.rejects(unavailable.prepareAdoptionContext(), /无法持久保存/)
  assert.equal(tracked.prompts.length, 0)
})

test('desktop adoption reuses the loaded host Session module and rejects another Session implementation', async t => {
  const {ctx, all, input} = await fixture(t)
  const source = all.get(input.sourceSessionId)
  class HostSession {}
  Object.setPrototypeOf(source.session, HostSession.prototype)
  ctx.loader = {internal: {loadCache: new Map([['host-session-module', {javascript: {
    module: {getNamespace: () => ({Session: HostSession, appendPluginRecord: appendNativeRecord})},
  }}]])}}
  const native = createComparisonNative(ctx)
  const request = {sessionId: input.sourceSessionId, requestId: 'native-module', cwd: source.session.header.cwd, text: '原生接口上下文'}
  await native.prepareAdoptionContext()
  assert.equal((await native.recordAdoptionContext(request)).status, 'recorded')
  Object.setPrototypeOf(source.session, Object.prototype)
  await assert.rejects(native.prepareAdoptionContext(input.sourceSessionId), /版本不一致/)
  await assert.rejects(native.recordAdoptionContext({...request, requestId: 'wrong-module'}), /版本不一致/)
})

test('native context lookup picks the loaded writer matching the live Session among multiple modules', async t => {
  const {ctx, all, input} = await fixture(t)
  const source = all.get(input.sourceSessionId)
  class HostSession {}
  class OtherSession {}
  Object.setPrototypeOf(source.session, HostSession.prototype)
  ctx.loader = {internal: {loadCache: new Map([
    ['other', {javascript: {module: {getNamespace: () => ({
      Session: OtherSession, appendPluginRecord() { assert.fail('foreign writer must not be called') },
    })}}}],
    ['host', {javascript: {module: {getNamespace: () => ({Session: HostSession, appendPluginRecord: appendNativeRecord})}}}],
  ])}}
  const native = createComparisonNative(ctx)
  const request = {sessionId: input.sourceSessionId, requestId: 'exact-module', cwd: source.session.header.cwd, text: '原生接口上下文'}
  assert.equal((await native.recordAdoptionContext(request)).status, 'recorded')
})


function nativeLifecycleFixture() {
  const id = 'session-restored-candidate'
  const session = {header: {id}}
  const agent = {id, session, status: 'idle', inbox: {hasPending: false}}
  const live = {agent, session, disposed: 0}
  const effect = async () => { live.disposed++; live.agent = live.session = undefined }
  effect[Symbol.for('cordis.effect')] = {label: `agentLoop.lifecycle(${id})`, children: []}
  const owner = {_disposables: new Set([effect]), getEffects() {
    return [...this._disposables].map(dispose => dispose[Symbol.for('cordis.effect')])
  }}
  const ctx = {agents: {get: () => live.agent}, sessions: {get: () => live.session},
    sessionController: {agents: {ctx: {fiber: owner}}}}
  return {ctx, id, agent, session, live, effect, owner}
}

test('restored native candidates release only their unique original controller lifecycle effect', async () => {
  const f = nativeLifecycleFixture()
  const disposer = nativeCandidateLifecycleDisposer(f.ctx, f.id)
  assert.equal(typeof disposer, 'function')
  assert.equal(f.live.disposed, 0)
  await disposer()
  assert.equal(f.live.disposed, 1)
  assert.equal(f.live.agent, undefined)
  assert.equal(f.live.session, undefined)
})

test('native lifecycle compatibility refuses duplicate, foreign, and mismatched Agent effects', async () => {
  const f = nativeLifecycleFixture()
  const duplicate = () => {}
  duplicate[Symbol.for('cordis.effect')] = f.effect[Symbol.for('cordis.effect')]
  f.owner._disposables.add(duplicate)
  assert.equal(nativeCandidateLifecycleDisposer(f.ctx, f.id), undefined)
  f.owner._disposables.delete(duplicate)
  f.effect[Symbol.for('cordis.effect')].label = 'agentLoop.lifecycle(other-session)'
  assert.equal(nativeCandidateLifecycleDisposer(f.ctx, f.id), undefined)
  f.effect[Symbol.for('cordis.effect')].label = `agentLoop.lifecycle(${f.id})`
  f.live.session = {header: {id: f.id}}
  assert.equal(nativeCandidateLifecycleDisposer(f.ctx, f.id), undefined)
  f.live.session = f.session
  const dispose = nativeCandidateLifecycleDisposer(f.ctx, f.id)
  f.live.agent = {...f.agent}
  await assert.rejects(dispose(), /生命周期已变化/)
  assert.equal(f.live.disposed, 0)
})

test('native lifecycle disposal refuses activity and stale metadata before invoking host teardown', async () => {
  const f = nativeLifecycleFixture()
  const dispose = nativeCandidateLifecycleDisposer(f.ctx, f.id)
  f.agent.inbox.hasPending = true
  await assert.rejects(dispose(), /生命周期已变化/)
  f.agent.inbox.hasPending = false
  f.owner._disposables.delete(f.effect)
  await assert.rejects(dispose(), /生命周期已变化/)
  assert.equal(f.live.disposed, 0)
})

test('native lifecycle shape drift refuses to release an idle session', async () => {
  const f = nativeLifecycleFixture()
  const dispose = nativeCandidateLifecycleDisposer(f.ctx, f.id)
  f.owner.getEffects = () => new Set()
  assert.equal(nativeCandidateLifecycleDisposer(f.ctx, f.id), undefined)
  await assert.rejects(dispose(), /生命周期已变化/)
  assert.equal(f.live.disposed, 0)
})

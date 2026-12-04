import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixtureRoot, testWithWorkbenchData as test } from './fixtures/workbench-data.mjs'
import { ComparisonService } from '../lib/comparison.js'
import { ComparisonStore } from '../lib/comparison-store.js'
import { registerComparisonTools } from '../lib/comparison-tools.js'

const sourceId = 'session-source'
const question = '请用两个模型独立复核这个修复方案'
const models = [
  { provider: 'provider-a', model: 'model-a' },
  { provider: 'provider-b', model: 'model-b' },
]

function register(service) {
  const comparisons = service.store ? service : { ...service, store: new ComparisonStore() }
  const registered = new Map()
  const options = new Map()
  const contexts = new Map()
  const listeners = new Map()
  const tools = { register(tool, registrationOptions) {
    registered.set(tool.name, tool)
    options.set(tool.name, registrationOptions)
  } }
  const systemPrompt = { context(entry) { contexts.set(entry.name, entry) } }
  const services = { tools, systemPrompt }
  registerComparisonTools({
    get: (name) => services[name],
    on: (name, listener) => listeners.set(name, listener),
  }, comparisons)
  assert.deepEqual([...registered.keys()], ['start_comparison', 'get_comparison'])
  return {
    start: registered.get('start_comparison'), get: registered.get('get_comparison'), contexts, listeners,
    when(name, { agent, signal }) {
      return options.get(name).when({ agent, signal })
    },
  }
}

function activeEvents() {
  return [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'user/message', seq: 1, surfaceOp: 'append', data: { source: { kind: 'user' } } },
    { type: 'user/message', seq: 2, surfaceOp: 'append', data: { source: { kind: 'runtime-context' } } },
    { type: 'user/message', seq: 3, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, data: { source: { kind: 'user' } } },
  ]
}

function execution(id = sourceId, events = activeEvents(), callId = 'call-id') {
  return { agent: { session: { header: { id }, snapshotEvents: () => events } },
    callId, signal: new AbortController().signal }
}

test('Cordis tools-only scopes register without optional prompt and workspace services', () => {
  const strictScope = (services = {}) => new Proxy({
    get: name => services[name],
    effect() {},
    on() {},
  }, {
    get(target, key, receiver) {
      if (Reflect.has(target, key)) return Reflect.get(target, key, receiver)
      throw new Error(`cannot get property "${String(key)}" without inject`)
    },
  })
  const nativeService = new ComparisonService(strictScope(), {validateModel: async () => {}})
  assert.deepEqual(nativeService.host.listProjects(), [])
  assert.equal(nativeService.host.archivedSessionIds(), undefined)
  assert.equal(nativeService.host.sessionTitle('session-source'), undefined)
  assert.equal(nativeService.host.workspaceChanges, undefined)
  assert.equal(nativeService.native.capabilities().plan, false)
  const names = []
  let guards = 0
  const scope = strictScope({tools: {
    guard() { guards += 1 },
    register(tool) { names.push(tool.name) },
  }})
  registerComparisonTools(scope, nativeService)
  assert.equal(guards, 1)
  assert.deepEqual(names, ['start_comparison', 'get_comparison'])
  assert.equal(nativeService.native.capabilities().plan, false, 'missing prompt preserves the capability gate')
})

test('tool source and deduplication key come from the current durable user request', async () => {
  const starts = []
  const service = {
    native: { activateTools(scope) { assert.equal(typeof scope.get('tools').register, 'function') } },
    async start(input, trigger) {
      starts.push({ input, trigger })
      return { id: 'run-one', phase: 'waiting_source', question: input.question,
        routes: [{ id: 'mainline', title: '主线' }, { id: 'route-a', title: 'A' }] }
    },
  }
  const { start } = register(service)
  assert.deepEqual(start.parameters.required, ['question'])
  assert.equal(start.parameters.additionalProperties, false)
  assert.equal(Object.hasOwn(start.parameters.properties, 'sourceSessionId'), false)
  assert.equal(start.parameters.properties.presetId.type, 'string')
  assert.equal(start.parameters.properties.presetName.type, 'string')
  assert.equal(start.parameters.properties.windowCount.type, 'integer')
  const events = activeEvents()
  const args = { question, presetId: 'saved', sourceSessionId: 'unrelated' }
  const first = await start.execute(args, execution(sourceId, events, 'call-one'))
  const repeated = await start.execute(args, execution(sourceId, events, 'call-two'))
  assert.equal(first.phase, 'waiting_source')
  assert.equal(repeated.runId, first.runId)
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first)
  const expected = { input: { sourceSessionId: sourceId, question, presetId: 'saved' },
    trigger: { kind: 'tool', key: sourceId + ':1' } }
  assert.deepEqual(starts, ['call-one', 'call-two'].map((callId) => ({ ...expected, trigger: { ...expected.trigger, callId } })))
  await assert.rejects(start.execute(args, execution(sourceId, [events[0], events[2]])), /用户请求/)
  await assert.rejects(start.execute(args, execution(sourceId, [...events, { type: 'turn/end', seq: 4, data: {} }])), /用户请求/)
  await assert.rejects(start.execute({ question, presetId: 5 }, execution()), /有效的对比问题和预设/)
  await assert.rejects(start.execute(args, execution(sourceId, events, '')), /工具调用标识/)
  await assert.rejects(start.execute(args, { ...execution(), signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(starts.length, 2)
})

test('the native launch tool asks for a native workbench and takes no mode switch', async () => {
  const inputs = []
  const {start} = register({native: {activateTools() {}, canCreateWorkbench: () => true}, async start(input) {
    inputs.push(input)
    return {id: 'mode', phase: 'waiting_layout', question, routes: []}
  }})
  for (const args of [{question}, {question, mode: 'plan'}, {question, mode: 'trial'}]) await start.execute(args, execution())
  // An unknown/legacy mode argument is simply ignored — the tool no longer has a mode.
  assert.deepEqual(inputs.map(input => [input.nativeWorkbench, input.requireGitChoice, input.mode]),
    [[true, true, undefined], [true, true, undefined], [true, true, undefined]])
})

test('native child delegation cannot authorize comparison while an ordinary fork can', async () => {
  const starts = []
  const { start } = register({ native: { activateTools() {} }, async start(input) {
    starts.push(input.sourceSessionId)
    return { id: 'run-one', phase: 'waiting_source', question, routes: [] }
  } })
  const child = execution('child')
  Object.assign(child.agent.session.header, { origin: 'subagent', parentSession: sourceId })
  await assert.rejects(start.execute({ question }, child), /主会话根据用户请求/)

  const parent = execution().agent
  const owned = execution('legacy-owned-child')
  owned.agent.session.header.parentSession = sourceId
  const agents = { get: (id) => id === sourceId ? parent : undefined, isOwnedBy: (id, owner) =>
    id === 'legacy-owned-child' && owner === parent }
  owned.agent.ctx = { get: (name) => name === 'agents' ? agents : undefined }
  await assert.rejects(start.execute({ question }, owned), /主会话根据用户请求/)

  const fork = execution('ordinary-fork')
  fork.agent.session.header.parentSession = sourceId
  fork.agent.ctx = owned.agent.ctx
  assert.equal((await start.execute({ question }, fork)).runId, 'run-one')
  assert.deepEqual(starts, ['ordinary-fork'])
})

test('registered start honors real stored settings, preset choice, and candidate recursion rules', async (t) => {
  const directory = fixtureRoot(t)
  const store = new ComparisonStore(directory)
  const observed = []
  const native = {
    activateTools() {},
    capabilities: () => ({ plan: true, trial: true }),
    observe: async (sessionId) => {
      observed.push(sessionId)
      return { sessionId, cwd: directory, activeTurnStartSeq: 0, latestCompletedSeq: null, queued: false, children: [], childrenKnown: true,
        events: activeEvents() }
    },
    createCandidate() { assert.fail('Tool execution must return before its source turn closes') },
  }
  const service = new ComparisonService({}, { store, native, validateModel: async () => {} })
  const { start, get } = register(service)
  assert.equal((await service.settings()).automatic, 'explicit')
  await assert.rejects(start.execute({ question }, execution()), { code: 'needs-configuration' })
  const preset = { id: 'saved', name: '默认双路', mode: 'plan', slots: models.map((model, index) => ({
    title: '路线 ' + index, model, instruction: '',
  })) }
  const settings = { defaultPresetId: preset.id, presets: [preset], stopOthersOnSelect: false }
  await service.saveSettings({ ...settings, automatic: 'manual' })
  await assert.rejects(start.execute({ question }, execution()), { code: 'disabled' })
  await service.saveSettings({ ...settings, automatic: 'explicit' })
  await assert.rejects(start.execute({ question, presetId: 'invented' }, execution()), { code: 'needs-configuration' })
  assert.deepEqual(observed, [])
  const first = await start.execute({ question, sourceSessionId: 'unrelated' }, execution(sourceId, activeEvents(), 'first-call'))
  const repeat = await start.execute({ question, presetId: preset.id }, execution(sourceId, activeEvents(), 'repeated-call'))
  assert.equal(first.phase, 'waiting_source')
  assert.equal(repeat.runId, first.runId)
  assert.deepEqual(first.routes.map((route) => route.model), models)
  const persisted = await service.get(first.runId)
  assert.equal(persisted.sourceSessionId, sourceId)
  assert.equal(persisted.sourceTurnStartSeq, 0)
  assert.equal(persisted.sourceToolCallId, 'first-call')
  assert.equal(persisted.mode, preset.mode)
  assert.equal(persisted.presetId, preset.id)
  assert.ok(observed.every((id) => id === sourceId))
  const candidateId = persisted.routes[0].sessionId
  await assert.rejects(start.execute({ question }, execution(candidateId)), { code: 'recursive-comparison' })
  await assert.rejects(get.execute({ runId: first.runId }, execution('other-task')), /不属于当前任务/)
  const waiting = await get.execute({ runId: first.runId }, execution())
  assert.equal(waiting.phase, 'waiting_source')
  assert.deepEqual(JSON.parse(JSON.stringify(waiting)), waiting)
  await service.tick()
  assert.equal((await store.read()).runs.length, 1)
})

test('query presents bounded source-owned result material and excludes unrelated batches', async () => {
  const calls = []
  const service = {
    native: { activateTools() {} },
    async list(sessionId) {
      calls.push(['list', sessionId])
      return { runs: [{ id: 'run-one' }] }
    },
    async get(id) {
      calls.push(['get', id])
      return { id, phase: 'ready', question, selection: { routeId: 'route-a' },
        appliedResult: { routeId: 'route-a', resultId: 'result-a', appliedAt: '2026-11-11T12:00:00Z',
          verification: { status: 'passed', command: 'npm test', evidence: { provenance: { exitCode: 0 } } } },
        mainline: { sessionId: sourceId, title: '主线', phase: 'running', childrenKnown: true,
          children: [{ sessionId: 'child', parentSessionId: sourceId, status: 'running', active: true }],
          result: { id: 'result-mainline', status: 'completed', replies: ['a'.repeat(15000)], tests: [], patch: 'full patch' } },
        routes: [{ id: 'route-a', title: 'A', model: models[0], phase: 'completed', result: {
          id: 'result-a', status: 'completed', replies: ['a'.repeat(15000)],
          tests: [{ command: 'npm test', output: 'b'.repeat(8000), status: 'passed' }],
          roundDiff: { files: ['module.ts'], patch: 'full patch' },
        } }, { id: 'route-b', title: 'B', phase: 'idle' }],
      }
    },
  }
  const { get } = register(service)
  await assert.rejects(get.execute({ runId: 'other-run' }, execution()), /不属于当前任务/)
  const response = await get.execute({ runId: 'run-one' }, execution())
  assert.deepEqual(calls, [['list', sourceId], ['list', sourceId], ['get', 'run-one']])
  assert.equal(response.selectedRouteId, 'route-a')
  assert.deepEqual(response.appliedResult, { routeId: 'route-a', resultId: 'result-a',
    appliedAt: '2026-11-11T12:00:00Z', verification: { status: 'passed', command: 'npm test', exitCode: 0 } })
  assert.match(response.next, /已带回原主线/)
  assert.equal(response.mainline.sessionId, sourceId)
  assert.equal(response.mainline.phase, 'running')
  assert.equal(response.mainline.children[0].active, true)
  assert.equal(response.mainline.result.replies[0].length, 10000)
  assert.equal(Object.hasOwn(response.mainline.result, 'patch'), false)
  assert.equal(response.routes[0].result.replies[0].length, 10000)
  assert.equal(response.routes[0].result.tests[0].output.length, 4000)
  assert.equal(response.routes[0].result.tests[0].status, 'reported', 'legacy green labels require native exit proof')
  assert.deepEqual(response.routes[0].result.roundDiff, { files: ['module.ts'] })
  assert.equal(Object.hasOwn(response.routes[1], 'model'), false)
  assert.deepEqual(JSON.parse(get.output.render({}, response)[0].text), response)
})

test('DSH admits comparison tools per model step without injecting saved presets into the prompt', async (t) => {
  const directory = fixtureRoot(t)
  const store = new ComparisonStore(directory)
  const native = {
    activateTools() {},
    canCreateWorkbench: () => true,
    observe: async (sessionId) => ({ sessionId, cwd: directory, activeTurnStartSeq: 0,
      latestCompletedSeq: null, queued: false, children: [], childrenKnown: true, events: activeEvents() }),
  }
  const service = new ComparisonService({}, { store, native, validateModel: async () => {} })
  const tools = register(service)
  const canStart = (exec) => tools.when('start_comparison', exec)
  const canGet = (exec) => tools.when('get_comparison', exec)
  const fresh = execution('fresh-mainline', [])
  const source = execution()
  assert.equal(tools.contexts.has('qask:comparison-presets'), false)
  assert.equal(tools.listeners.has('system-prompt/assemble'), false)
  assert.equal(await canStart(fresh), true)
  assert.equal(await canGet(fresh), false)

  const preset = { id: 'parallel-fix', name: '双模型并行修复 {{literal}}', mode: 'plan',
    slots: models.map((model, index) => ({ title: '路线 ' + index, model, instruction: '交给路线的分工' })) }
  const settings = { automatic: 'explicit', defaultPresetId: preset.id, presets: [preset] }
  await service.saveSettings(settings)
  assert.equal(await canStart(source), true)
  assert.equal(await canGet(source), false)
  assert.doesNotMatch(tools.start.description, /主动发起/)
  assert.equal(JSON.stringify(tools.start).includes(preset.name), false)
  assert.equal(JSON.stringify(tools.get).includes(preset.name), false)

  const result = await tools.start.execute({ question }, source)
  const [run] = (await store.read()).runs
  assert.equal(run.id, result.runId)
  assert.equal(run.nativeWorkbench, true)
  assert.equal(run.presetId, preset.id)
  assert.equal(await canGet(source), true)

  const unrelated = execution('ordinary-fork')
  unrelated.agent.session.header.parentSession = sourceId
  assert.equal(await canStart(unrelated), true)
  assert.equal(await canGet(unrelated), false)

  const route = run.routes.find((route) => route.sessionId !== sourceId)
  const candidate = execution(route.sessionId)
  const priorAttempt = execution('session-comparison-prior-attempt')
  await store.update((db) => {
    db.runs[0].routes.find((item) => item.id === route.id).priorAttempts = [{ sessionId: priorAttempt.agent.session.header.id }]
  })
  assert.equal(await canStart(candidate), false)
  assert.equal(await canStart(priorAttempt), false)
  await store.update((db) => {
    db.continuations[run.taskId] = { sessionId: route.sessionId, runId: run.id, routeId: route.id }
  })
  assert.equal(await canStart(candidate), true)
  assert.equal(await canStart(priorAttempt), false)
  const child = execution(route.sessionId)
  Object.assign(child.agent.session.header, { origin: 'subagent', parentSession: sourceId })
  assert.equal(await canStart(child), false)
  assert.equal(await canGet(child), false)

  await service.saveSettings({ ...settings, automatic: 'proactive' })
  assert.equal(await canStart(source), true)
  assert.match(tools.start.description, /主动发起/)
  assert.equal(JSON.stringify(tools.start).includes(preset.name), false)

  await service.saveSettings({ ...settings, automatic: 'manual' })
  assert.equal(await canStart(source), false)
  assert.equal(await canGet(source), true)
  assert.equal(await canGet(unrelated), false)
  assert.equal((await tools.get.execute({ runId: run.id }, source)).runId, run.id)
  await assert.rejects(tools.get.execute({ runId: run.id }, unrelated), /不属于当前任务/)

  await service.saveSettings(settings)
  assert.equal(await canStart(source), true)
  assert.equal(await canGet(source), true)
  await writeFile(join(store.directory, 'state.json'), '{invalid JSON')
  assert.equal(await canStart(source), false)
  assert.equal(await canGet(source), false)
})

test('DSH resolves a unique presetName to its saved ID and rejects missing or ambiguous names before start', async (t) => {
  const directory = fixtureRoot(t)
  const store = new ComparisonStore(directory)
  const calls = []
  const native = { activateTools() {}, canCreateWorkbench: () => true }
  const service = new ComparisonService({}, { store, native, validateModel: async () => {} })
  service.start = async (input) => {
    calls.push(input)
    return { id: 'named-run', phase: 'waiting_layout', question: input.question, routes: [] }
  }
  const { start } = register(service)
  const preset = { id: 'named-saved-id', name: '独立复核', mode: 'plan',
    slots: models.map((model, index) => ({ title: '路线 ' + index, model, instruction: '' })) }
  const defaultPreset = { ...preset, id: 'default-saved-id', name: '默认双路' }
  const settings = { automatic: 'explicit', defaultPresetId: defaultPreset.id, presets: [defaultPreset, preset] }
  await service.saveSettings(settings)

  assert.equal((await start.execute({ question, presetName: preset.name, windowCount: 5 }, execution())).runId, 'named-run')
  assert.deepEqual(calls.map((input) => input.presetId), [preset.id])
  assert.equal(calls[0].windowCount, 5)
  await assert.rejects(start.execute({ question, presetName: '不存在的预设' }, execution()), /找不到|未找到|不存在/)
  assert.equal(calls.length, 1)

  await service.saveSettings({ ...settings, presets: [...settings.presets, { ...preset, id: 'duplicate-saved-id' }] })
  await assert.rejects(start.execute({ question, presetName: preset.name }, execution()), /重名|同名|多个|不唯一/)
  assert.equal(calls.length, 1)
})

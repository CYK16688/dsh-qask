import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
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
  const registered = new Map()
  const contexts = new Map()
  const listeners = new Map()
  const tools = { register(tool) { registered.set(tool.name, tool) } }
  const systemPrompt = { context(entry) { contexts.set(entry.name, entry) } }
  const services = { tools, systemPrompt }
  registerComparisonTools({
    get: (name) => services[name],
    on: (name, listener) => listeners.set(name, listener),
  }, service)
  assert.deepEqual([...registered.keys()], ['start_comparison', 'get_comparison'])
  return { start: registered.get('start_comparison'), get: registered.get('get_comparison'), contexts,
    async renderContext(context) {
      const assembly = { contexts: [...contexts.values()].map((entry) => ({
        name: entry.name, interpolate: entry.interpolate, text: entry.text(context),
      })) }
      const accepted = await listeners.get('system-prompt/assemble')(assembly, context, async () => assembly)
      // rc.1 refreshes the registered provider once more before sending.
      const [entry] = accepted.contexts
      assert.equal(entry.text, contexts.get(entry.name).text(context))
      return entry.text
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
  const directory = await mkdtemp(join(tmpdir(), 'qask-comparison-tools-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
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

test('native prompt context refreshes saved presets, policy, and adopted-route eligibility', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'qask-comparison-preset-context-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new ComparisonStore(directory)
  const service = new ComparisonService({}, { store, native: { activateTools() {} }, validateModel: async () => {} })
  const { start, contexts, renderContext } = register(service)
  const source = execution()
  const context = contexts.get('qask:comparison-presets')
  assert.equal(context.interpolate, false)
  assert.equal(context.required, true)
  assert.match(start.description, /省略 presetId 使用默认预设/)
  const empty = await renderContext(source)
  assert.deepEqual(JSON.parse(empty.split('\n')[1]), { automatic: 'explicit', defaultPresetId: null, presets: [] })
  assert.match(empty, /尚无已保存的预设/)

  const slots = models.map((model, index) => ({ title: '路线 ' + index, model, instruction: '交给路线的分工' }))
  const preset = { id: 'parallel-fix', name: '双模型并行修复 {{literal}}', mode: 'trial', slots }
  const settings = { automatic: 'explicit', defaultPresetId: preset.id, presets: [preset] }
  await service.saveSettings(settings)
  const configured = await renderContext(source)
  assert.deepEqual(JSON.parse(configured.split('\n')[1]), {
    automatic: 'explicit', defaultPresetId: preset.id,
    presets: [{ ...preset, slots: slots.map(({ title, model }) => ({ title, model })) }],
  })
  assert.match(configured, /省略 presetId/)
  assert.match(configured, /查找预设时仅使用以上数据/)
  assert.match(configured, /两路各自试一遍/)
  assert.match(configured, /无需说出插件名称/)
  assert.match(configured, /在同一会话列举或比较方案/)
  assert.match(configured, /只需要讨论或方案时，使用方案模式/)
  assert.doesNotMatch(configured, /交给路线的分工/)
  const child = execution('child')
  Object.assign(child.agent.session.header, { origin: 'subagent', parentSession: sourceId })
  assert.equal(await renderContext(child), '')
  const fork = execution('ordinary-fork')
  fork.agent.session.header.parentSession = sourceId
  assert.equal(await renderContext(fork), configured)

  const candidateId = 'session-comparison-route'
  const oldCandidateId = 'session-comparison-prior-attempt'
  await store.update((db) => {
    db.runs.push({ id: 'run', taskId: sourceId, routes: [{
      id: 'route', sessionId: candidateId, priorAttempts: [{ sessionId: oldCandidateId }],
    }] })
  })
  const candidate = execution(candidateId)
  assert.equal(await renderContext(candidate), '')
  assert.equal(await renderContext(execution(oldCandidateId)), '')
  await store.update((db) => { db.continuations[sourceId] = { sessionId: candidateId, runId: 'run', routeId: 'route' } })
  assert.match(await renderContext(candidate), /双模型并行修复/)

  await service.saveSettings({ ...settings, automatic: 'proactive' })
  const proactive = await renderContext(source)
  assert.match(proactive, /可独立探索的不同路线/)
  assert.match(proactive, /对比结果可能改变关键决策或验证重要结论/)

  await service.saveSettings({ ...settings, automatic: 'manual', presets: [{ ...preset, name: '更新名称' }] })
  const changed = await renderContext(source)
  assert.match(changed, /更新名称/)
  assert.match(changed, /仅在界面手动发起/)
  assert.doesNotMatch(changed, /双模型并行修复|直接调用 start_comparison|可独立探索/)
})

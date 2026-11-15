import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'
import { apply, inject } from '../lib/index.js'
import { storePath } from '../lib/store.js'

const exec = promisify(execFile)
const hubSessionId = 'hub-1'
const testDshHome = await mkdtemp(join(tmpdir(), 'dsh-multipane-home-'))
process.env.DSH_HOME = testDshHome
after(() => rm(testDshHome, { recursive: true, force: true }))

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-multipane-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = await realpath(root)
  const statePath = storePath(workspace, hubSessionId)
  const created = []
  const selections = []
  const delivered = []
  const statuses = new Map()
  const services = new Map()
  const listeners = new Map()
  let route
  const ctx = {
    webServer: { register(r) { route = r; return () => {} } },
    connection: { requestRejection() {} },
    sessions: {
      get(id) { return id === hubSessionId ? { header: { cwd: workspace } } : undefined },
      async flush() {},
    },
    sessionController: {
      async resolveAgent(id) {
        return { agent: {
          session: { header: { id } },
          status: statuses.get(id) ?? 'idle',
          followup(message) { delivered.push([id, message.content[0].text]) },
        } }
      },
    },
    agents: {
      async create(options) {
        created.push(options)
        const agent = {
          session: { header: { id: options.sessionId, cwd: options.meta.cwd } },
          model: { select(selection) { selections.push(selection) } },
        }
        await options.setup?.({ id: 'scoped-agent' }, agent)
        return { agent }
      },
    },
    effect(callback) { callback() },
    on(name, callback) { listeners.set(name, callback) },
    get(name) { return services.get(name) },
  }
  apply(ctx)
  assert.equal(route.path, '/multipane/api')
  assert.equal(route.kind, 'prefix')

  async function call(method, payload = {}, verb = 'POST') {
    const req = [Buffer.from(JSON.stringify({ hubSessionId, ...payload }))]
    req.method = verb
    req.url = route.path + '/' + method
    const res = {
      writeHead(status) { this.status = status },
      end(body) { this.json = JSON.parse(body) },
    }
    await route.handler(req, res)
    return res
  }
  async function ok(method, payload) {
    const { status, json } = await call(method, payload)
    assert.equal(status, 200, JSON.stringify(json))
    assert.equal(json.ok, true)
    return json.value
  }
  return { workspace, statePath, created, selections, delivered, statuses, services, listeners, ctx, call, ok }
}

async function initGit(workspace) {
  await exec('git', ['-c', 'init.templateDir=', 'init', '--quiet'], { cwd: workspace })
  await exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test',
    'commit', '--quiet', '--allow-empty', '-m', 'initial'], { cwd: workspace })
}

function event(type, seq, text) {
  return { type, seq, data: { message: { content: [{ type: 'text', text }] } } }
}

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

test('authenticated host routes create a real session, save model and layout, and read message history', async (t) => {
  const f = await fixture(t)
  for (const service of ['agents', 'sessionController', 'workingDirectory', 'sessionPersistence']) {
    assert.ok(inject.includes(service), service + ' must be declared to Cordis')
  }
  f.ctx.connection.requestRejection = () => 403
  assert.equal((await f.call('state')).status, 403)
  f.ctx.connection.requestRejection = () => undefined
  assert.equal((await f.call('state', {}, 'GET')).status, 405)
  assert.deepEqual((await f.ok('state')).panes.panes, [])
  assert.equal((await f.call('state', { hubSessionId: '../../invalid' })).status, 400)

  const model = { provider: 'fixture-provider', model: 'fixture-model' }
  const defaultModel = { provider: 'default-provider', model: 'default-model', reasoningEffort: 'medium' }
  const mounted = []
  f.services.set('llm', {
    async listModels(provider) {
      assert.equal(provider, model.provider)
      return [{ id: model.model }]
    },
  })
  f.services.set('agentDefaultModel', { currentSelection() { return defaultModel } })
  f.services.set('agentPresets', {
    async resolve() { return { id: 'default-preset' } },
    async mount(ctx, id) { mounted.push([ctx.id, id]) },
  })
  assert.equal((await f.call('models.set', { slots: [{}, false] })).status, 400)
  assert.deepEqual(await f.ok('models.set', { slots: [null, model] }), { modelSlots: [null, model] })
  const { pane } = await f.ok('pane.add', { slotIndex: 1 })
  assert.equal(f.created[0].sessionId, pane.sessionId)
  assert.deepEqual(f.created[0].meta, { cwd: f.workspace, agentPreset: 'default-preset' })
  assert.deepEqual(f.created[0].agentOptions, model)
  assert.deepEqual(f.selections, [model])
  assert.deepEqual(pane.model, model)
  const { pane: defaultPane } = await f.ok('pane.add')
  assert.deepEqual(f.created[1].agentOptions, defaultModel)
  assert.equal(defaultPane.model, null)
  assert.deepEqual(mounted, [['scoped-agent', 'default-preset'], ['scoped-agent', 'default-preset']])
  assert.equal((await f.call('layout.set', { preset: 'bogus' })).status, 400)
  await f.ok('layout.set', { preset: 'hexa' })
  assert.equal((await f.ok('state')).panes.layout.preset, 'hexa')

  const messages = [
    { type: 'user/message', seq: 1, data: {
      role: 'user', content: [{ type: 'text', text: 'direct user event' }], source: { kind: 'user' },
    } },
    event('user/message', 2, 'legacy nested user event'),
    { type: 'user/message', seq: 3, data: {
      role: 'user', content: [{ type: 'text', text: 'hidden environment context' }], source: { kind: 'runtime-context' },
    } },
    event('assistant/message', 4, 'answer'),
  ]
  const closed = []
  f.services.set('sessionPersistence', {
    async open(id, mode) {
      assert.equal(id, pane.sessionId)
      assert.equal(mode, 'read')
      return { async read() { return { events: messages } }, async close() { closed.push(id) } }
    },
  })
  assert.equal((await f.ok('pane.latest', { sessionId: pane.sessionId })).text, 'answer')
  assert.deepEqual((await f.ok('pane.messages', { sessionId: pane.sessionId, limit: 1 })).messages,
    [{ seq: 4, role: 'assistant', text: 'answer' }])
  assert.deepEqual((await f.ok('pane.messages', { sessionId: pane.sessionId })).messages,
    [{ seq: 1, role: 'user', text: 'direct user event' }, { seq: 2, role: 'user', text: 'legacy nested user event' },
      { seq: 4, role: 'assistant', text: 'answer' }])
  messages.push({ type: 'user/message', seq: 5, data: { source: { kind: 'user' }, content: [
    { type: 'file', attachment: { attachmentId: 'sha256:one', name: 'notes.txt', bytes: 100 } },
    { type: 'image', attachment: { attachmentId: 'sha256:two', mediaType: 'image/png', bytes: 200 } },
  ] } })
  assert.deepEqual((await f.ok('pane.messages', { sessionId: pane.sessionId, limit: 1 })).messages,
    [{ seq: 5, role: 'user', text: '', attachments: [{ kind: 'file', name: 'notes.txt' }, { kind: 'image' }] }])
  assert.equal((await f.call('pane.messages', { sessionId: 'unrelated' })).status, 404)
  assert.equal(closed.length, 4)
})

test('comparison.prepare returns the native model catalog for a manual comparison', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const sourceSessionId = 'comparison-source'
  const sourceModel = { provider: 'provider-b', model: 'shared-id' }
  f.services.set('sessionQuery', {
    async observeSession(id) {
      assert.equal(id, sourceSessionId)
      return {
        header: { cwd: f.workspace },
        events: [],
        projections: { values: { modelSelection: { next: sourceModel } } },
      }
    },
  })
  f.ctx.sessionController.modelCatalog = async () => ({
    groups: [
      { id: 'provider-a', models: [{ id: 'shared-id', name: 'Provider A model' }] },
      { id: 'provider-b', models: [{ id: 'shared-id', name: 'Provider B model' }, { id: 'another-id' }] },
    ],
  })

  const prepared = await f.ok('comparison.prepare', { sourceSessionId })
  assert.equal(prepared.source.sessionId, sourceSessionId)
  assert.deepEqual(prepared.source.model, sourceModel)
  assert.deepEqual(prepared.models, [
    { provider: 'provider-a', model: 'shared-id', name: 'Provider A model' },
    { provider: 'provider-b', model: 'shared-id', name: 'Provider B model' },
    { provider: 'provider-b', model: 'another-id' },
  ])
})

test('concurrent pane and layout changes preserve every successful write', async (t) => {
  const f = await fixture(t)
  await Promise.all([
    f.ok('pane.add', { title: 'A' }),
    f.ok('layout.set', { preset: 'hexa' }),
    f.ok('pane.add', { title: 'B' }),
  ])
  const state = (await f.ok('state')).panes
  assert.equal(state.layout.preset, 'hexa')
  assert.deepEqual(state.panes.map((p) => p.title).sort(), ['A', 'B'])
})

test('default pane titles remain distinct after removal and legacy duplicate labels are repaired', async (t) => {
  const f = await fixture(t)
  const first = (await f.ok('pane.add')).pane
  const second = (await f.ok('pane.add')).pane
  await f.ok('pane.remove', { paneId: first.id })
  const replacement = (await f.ok('pane.add')).pane
  assert.equal(second.title, 'Pane 2')
  assert.equal(replacement.title, 'Pane 3')

  const web = (await f.ok('pane.add', { url: 'https://example.test/' })).pane
  assert.equal(web.title, 'Web 3')
  const custom = (await f.ok('pane.add', { title: 'Research' })).pane
  assert.equal(custom.title, 'Research')
  assert.equal((await f.call('pane.add', { title: custom.title })).status, 400)

  const saved = JSON.parse(await readFile(f.statePath, 'utf8'))
  saved.panes[1].title = second.title
  await writeFile(f.statePath, JSON.stringify(saved))
  const repaired = (await f.ok('state')).panes.panes
  assert.deepEqual(repaired.map((pane) => [pane.id, pane.title]), [
    [second.id, 'Pane 2'], [replacement.id, 'Pane 5'], [web.id, 'Web 3'], [custom.id, 'Research'],
  ])
  const next = (await f.ok('pane.add')).pane
  assert.equal(next.title, 'Pane 6')
  const persisted = JSON.parse(await readFile(f.statePath, 'utf8'))
  assert.equal(persisted.panes[1].title, 'Pane 5')
})

test('explicit pane models are validated against the host registry before session or worktree creation', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const model = { provider: 'configured-provider', model: 'configured-model' }
  const checked = []
  let available = false
  f.services.set('llm', {
    async listModels(provider) {
      if (provider !== model.provider) throw new Error('provider is not registered')
      return [{ id: model.model }]
    },
    async resolveCallConfig(selection) {
      checked.push(selection)
      if (!available) throw new Error('model route is unavailable')
    },
  })
  const failedSelections = [
    { ...model, provider: 'unknown-provider' },
    { ...model, model: 'unknown-model' },
    model,
  ]
  for (const selection of failedSelections) {
    const { status, json } = await f.call('pane.add', { model: selection, worktree: true })
    assert.equal(status, 400)
    assert.ok(json.error.message.includes(`${selection.provider}/${selection.model}`))
  }
  await f.ok('models.set', { slots: [failedSelections[1]] })
  assert.equal((await f.call('pane.add', { slotIndex: 0 })).status, 400)
  assert.equal(f.created.length, 0)
  assert.equal((await f.ok('worktree.list', { repoRoot: f.workspace })).length, 1)
  assert.deepEqual((await f.ok('state')).panes.panes, [])
  assert.deepEqual(checked, [model])

  available = true
  assert.deepEqual((await f.ok('pane.add', { model })).pane.model, model)
  assert.deepEqual(f.selections, [model])
})

test('explicit model validation uses an older host resolver when available and leaves defaults available', async (t) => {
  const f = await fixture(t)
  const model = { provider: 'legacy-provider', model: 'legacy-model' }
  assert.equal((await f.call('pane.add', { model })).status, 503)
  assert.equal(f.created.length, 0)
  assert.equal((await f.ok('pane.add')).pane.model, null)

  f.services.set('llm', {
    async resolveModelInfo(provider, modelId) {
      assert.equal(provider, model.provider)
      if (modelId !== model.model) throw new Error('unknown model')
    },
  })
  assert.equal((await f.call('pane.add', { model: { ...model, model: 'unknown-model' } })).status, 400)
  assert.deepEqual((await f.ok('pane.add', { model })).pane.model, model)
})

test('overlapping sends do not enqueue twice, and an in-flight send cannot restore a removed pane', { timeout: 5000 }, async (t) => {
  const f = await fixture(t)
  const { pane } = await f.ok('pane.add')
  const entered = deferred()
  const gate = deferred()
  f.ctx.sessions.flush = async () => {
    entered.resolve()
    await gate.promise
  }
  const send = f.ok('turn', { text: 'hello', paneIds: [pane.id] })
  try {
    await entered.promise
    const duplicate = await f.ok('turn', { text: 'hello', paneIds: [pane.id] })
    assert.equal(duplicate.results[0].status, 'pending')
    assert.deepEqual(f.delivered, [[pane.sessionId, 'hello']])
    assert.deepEqual((await f.ok('pane.remove', { paneId: pane.id })).panes, [])
  } finally {
    gate.resolve()
    await send
  }
  assert.equal((await send).results[0].status, 'sent')
  assert.deepEqual((await f.ok('state')).panes.panes, [])
})

test('broadcast admits running sessions and distinguishes unresolved and unconfirmed deliveries', { timeout: 5000 }, async (t) => {
  const f = await fixture(t)
  const oldTimeout = process.env.MULTIPANE_TIMEOUT_MS
  process.env.MULTIPANE_TIMEOUT_MS = '60'
  t.after(() => {
    if (oldTimeout === undefined) delete process.env.MULTIPANE_TIMEOUT_MS
    else process.env.MULTIPANE_TIMEOUT_MS = oldTimeout
  })
  const { pane: cold } = await f.ok('pane.add')
  const { pane: busy } = await f.ok('pane.add')
  const { pane: unknown } = await f.ok('pane.add')
  const { pane: healthy } = await f.ok('pane.add')
  const previousResolve = f.ctx.sessionController.resolveAgent
  const coldResolution = deferred()
  f.statuses.set(busy.sessionId, 'running')
  f.ctx.sessionController.resolveAgent = (id) => id === cold.sessionId ? coldResolution.promise : previousResolve(id)
  f.ctx.sessions.flush = (session) => session.header.id === unknown.sessionId ? new Promise(() => {}) : undefined
  const reply = await f.ok('turn', { text: 'parallel' })
  coldResolution.resolve(await previousResolve(cold.sessionId))
  assert.deepEqual(reply.results.map((r) => r.status), ['error', 'sent', 'timeout', 'sent'])
  assert.deepEqual(f.delivered.map(([id]) => id), [busy.sessionId, unknown.sessionId, healthy.sessionId])
  assert.equal((await f.call('turn', { text: 'oops', paneIds: [] })).status, 400)
  assert.equal(f.delivered.length, 3)
  f.ctx.sessions.flush = async () => { throw new Error('disk unavailable') }
  const rejectedFlush = await f.ok('turn', { text: 'already submitted', paneIds: [healthy.id] })
  assert.equal(rejectedFlush.results[0].status, 'timeout')
})

test('native broadcast uses next-turn by default and next-step for explicit steering', async (t) => {
  const f = await fixture(t)
  const { pane } = await f.ok('pane.add')
  const agent = (await f.ctx.sessionController.resolveAgent(pane.sessionId)).agent
  agent.status = 'running'
  agent.inbox = { nextTurn: [], nextStep: [] }
  f.ctx.sessionController.resolveAgent = async () => ({ agent })
  const receipt = randomUUID()
  const admissions = []
  f.ctx.sessionController.prompt = async (request) => {
    admissions.push(request)
    const lane = request.mode === 'queue' ? agent.inbox.nextTurn : agent.inbox.nextStep
    lane.push({ source: { rpcId: request.requestId } })
    return { accepted: true }
  }
  assert.equal((await f.ok('turn', { text: 'after this turn' })).results[0].status, 'queued')
  assert.equal((await f.ok('turn', { mode: 'steer', text: 'change direction',
    attachmentReceipts: { [pane.id]: [receipt] } })).results[0].status, 'steered')
  assert.deepEqual(admissions.map(({ mode, content }) => ({ mode, content })), [
    { mode: 'queue', content: [{ type: 'text', text: 'after this turn' }] },
    { mode: 'steer', content: [{ type: 'file', receiptId: receipt }, { type: 'text', text: 'change direction' }] },
  ])
  assert.equal((await f.call('turn', { text: 'invalid', mode: 'interrupt' })).status, 400)
  assert.equal(admissions.length, 2)
  assert.deepEqual(f.delivered, [])
})

test('broadcast results correlate native turns, preserve worktree diffs, and update one failed recipient on retry', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  await writeFile(join(f.workspace, 'value.txt'), 'old\n')
  await exec('git', ['add', 'value.txt'], { cwd: f.workspace })
  await exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'baseline'], { cwd: f.workspace })
  const { pane: first } = await f.ok('pane.add', { worktree: true })
  const { pane: second } = await f.ok('pane.add', { worktree: true })
  const admissions = []
  let rejectSecond = true
  f.ctx.sessionController.prompt = async (request) => {
    admissions.push(request)
    return { accepted: request.sessionId !== second.sessionId || !rejectSecond }
  }
  const logs = new Map()
  f.services.set('sessionPersistence', { async open(id) { return { async read() { return { events: logs.get(id) ?? [] } } } } })
  f.services.set('workspaceChanges', {
    summary(id, seq) {
      assert.equal(id, first.sessionId)
      assert.equal(seq, 25)
      return { cwd: first.worktree.path, total: 2, files: [{ path: 'value.txt' }, { path: 'new-test.js' }] }
    },
    async diff(_id, _seq, index) {
      return { kind: 'text', before: index === 0, after: true, hunks: [
        { oldStart: 1, oldLines: index === 0 ? 1 : 0, newStart: 1, newLines: 1,
          lines: index === 0 ? ['-old', '+fixed'] : ['+assert(true)'] },
      ] }
    },
  })
  const payload = { text: 'Repair the value', recordBroadcast: true, paneIds: [first.id, second.id] }
  const { broadcastId } = await f.ok('turn', payload)
  const requestId = admissions.find((item) => item.sessionId === first.sessionId).requestId
  let view = (await f.ok('broadcast.results', { broadcastId })).batch
  assert.deepEqual(view.targets.map((item) => item.delivery), ['sent', 'error'])
  assert.equal(view.targets[0].baseline.commit, view.targets[1].baseline.commit)
  assert.equal(view.targets[0].baseline.dirty, false)
  assert.equal((await f.ok('state')).panes.broadcasts, undefined)

  const message = (text) => ({ content: [{ type: 'text', text }] })
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'assistant/message', data: { turn: 1, message: message('old reply') } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: requestId } } },
    { type: 'tool/call', data: { turn: 2, callId: 'test', name: 'bash', arguments: '{"command":"node --test"}' } },
  ]
  logs.set(first.sessionId, events)
  view = (await f.ok('broadcast.results', { broadcastId })).batch
  assert.equal(view.targets[0].execution.status, 'running')
  assert.equal(view.targets[0].execution.tests[0].status, 'running')
  await writeFile(join(first.worktree.path, 'value.txt'), 'fixed\n')
  await writeFile(join(first.worktree.path, 'new-test.js'), 'assert(true)\n')
  await writeFile(join(first.worktree.path, 'outside-broadcast.txt'), 'external edit\n')
  events.push(
    { type: 'job/registered', data: { jobId: 'bash-test', owner: first.sessionId, kind: 'bash', toolCall: { callId: 'test' } } },
    { type: 'job/settled', data: { jobId: 'bash-test', owner: first.sessionId, kind: 'bash', toolCall: { callId: 'test' },
      cause: 'producer', producerReported: true, detail: 'exit code: 0' } },
    { type: 'tool/result', data: { turn: 2, meta: { cwd: first.worktree.path },
      message: { ...message('tests passed'), toolCallId: 'test', isError: false } } },
    { type: 'tool/ptc-dispatch-start', data: { subCallId: 'nested', name: 'bash', arguments: { command: 'npm test' } } },
    { type: 'tool/ptc-dispatch', data: { subCallId: 'nested', name: 'bash', arguments: { command: 'npm test' },
      ...message('nested failure'), meta: { exitCode: 1 } } },
    { type: 'assistant/message', data: { turn: 2, message: message('Fixed the value.') } },
    { type: 'workspace/changes', seq: 25, data: { turn: 2 } },
    { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
  )
  await f.listeners.get('session/event')({ header: { id: first.sessionId }, snapshotEvents: () => events }, events.at(-1))
  f.services.delete('workspaceChanges') // Cached diff outlives the DSH native recorder.
  events.push({ type: 'turn/start', data: { turn: 3 } }, { type: 'assistant/message', data: { turn: 3, message: message('later reply') } })
  await writeFile(join(first.worktree.path, 'value.txt'), 'later\n')
  view = (await f.ok('broadcast.results', { broadcastId })).batch
  assert.deepEqual(view.targets[0].execution.replies, ['Fixed the value.'])
  assert.deepEqual(view.targets[0].execution.tests.map(({ command, output, status }) => ({ command, output, status })), [
    { command: 'node --test', output: 'tests passed', status: 'passed' },
    { command: 'npm test', output: 'nested failure', status: 'failed' },
  ])
  assert.equal(view.targets[0].execution.tests[0].provenance.exitCode, 0)
  assert.equal(view.targets[0].execution.tests[0].provenance.sessionId, first.sessionId)
  assert.equal(view.targets[0].execution.tests[0].provenance.cwd, first.worktree.path)
  assert.match(view.targets[0].diff.patch, /\+fixed/)
  assert.match(view.targets[0].diff.patch, /\+assert\(true\)/)
  assert.doesNotMatch(view.targets[0].diff.patch, /\+later|outside-broadcast/)
  assert.equal(view.targets[1].retry, 'ready')
  rejectSecond = false
  await f.ok('turn', { retryStored: true, recordBroadcast: true, paneIds: [second.id], broadcastId })
  const refreshed = await f.ok('broadcast.results', { broadcastId })
  assert.equal(refreshed.batches.length, 1)
  assert.equal(refreshed.batch.targets[1].delivery, 'sent')
  assert.equal(refreshed.batch.targets[0].diff.patch, view.targets[0].diff.patch)
  assert.deepEqual(refreshed.batch.targets[0].execution.replies, ['Fixed the value.'])
  assert.deepEqual(admissions.map((item) => item.sessionId), [first.sessionId, second.sessionId, second.sessionId])
})

test('native queue edits, steering and removal reconcile against the same broadcast and permit one historical retry', async (t) => {
  const f = await fixture(t)
  const { pane } = await f.ok('pane.add')
  const events = []
  const admitted = []
  const splice = (target, removedCount, inserted, outcome) => ({
    type: 'agent/inbox/spliced', data: { target, start: 0, removedCount, inserted, outcome },
  })
  const inbox = { nextTurn: [], nextStep: [] }
  f.ctx.sessionController.resolveAgent = async () => ({ agent: { session: { header: { id: pane.sessionId } }, inbox } })
  f.ctx.sessionController.prompt = async (request) => {
    admitted.push(request)
    const item = { source: { kind: 'user', rpcId: request.requestId }, content: request.content }
    inbox.nextTurn = [item]
    events.push(splice('next-turn', 0, [item]))
    return { accepted: true }
  }
  f.services.set('sessionPersistence', { async open() { return { async read() { return { events } } } } })
  const { broadcastId } = await f.ok('turn', { recordBroadcast: true, text: 'original', paneIds: [pane.id] })
  const view = async () => (await f.ok('broadcast.results', { broadcastId })).batch.targets[0]
  assert.equal((await view()).delivery, 'queued')
  const edited = { ...inbox.nextTurn[0], content: [{ type: 'text', text: 'edited' }] }
  events.push(splice('next-turn', 1, [edited], 'canceled'))
  assert.equal((await view()).effectiveText, 'edited')
  events.push(splice('next-turn', 1, [], 'canceled'), splice('next-step', 0, [edited]))
  assert.equal((await view()).delivery, 'steered')
  events.push(splice('next-step', 1, [], 'canceled'))
  assert.equal((await view()).delivery, 'cancelled')
  assert.equal((await view()).retry, 'ready')
  const payload = { retryStored: true, recordBroadcast: true, broadcastId, paneIds: [pane.id] }
  const attempts = await Promise.all([f.call('turn', payload), f.call('turn', payload)])
  assert.deepEqual(attempts.map((attempt) => attempt.status).sort(), [200, 400])
  assert.equal((await view()).delivery, 'queued')
  assert.equal(admitted.length, 2)
  assert.notEqual(admitted[0].requestId, admitted[1].requestId)
  assert.equal(admitted[1].content[0].text, 'original')
})

test('broadcast comparison withholds native worktree patches when panes share the checkout', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const { pane } = await f.ok('pane.add')
  await f.ok('pane.add')
  let requestId
  f.ctx.sessionController.prompt = async (request) => {
    requestId = request.requestId
    return { accepted: true }
  }
  const { broadcastId } = await f.ok('turn', { recordBroadcast: true, text: 'shared checkout', paneIds: [pane.id] })
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: requestId } } },
    { type: 'workspace/changes', seq: 3, data: { turn: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  f.services.set('sessionPersistence', { async open() { return { async read() { return { events } } } } })
  f.services.set('workspaceChanges', { summary() { assert.fail('do not read a shared checkout as one pane’s work') } })
  const result = (await f.ok('broadcast.results', { broadcastId })).batch.targets[0]
  assert.equal(result.execution.status, 'completed')
  assert.equal(result.diff.patch, undefined)
  assert.match(result.diff.note, /共用此工作树/)
})

test('attachment broadcasts use native prompt admission with distinct receipts for each target', async (t) => {
  const f = await fixture(t)
  const { pane: first } = await f.ok('pane.add')
  const { pane: second } = await f.ok('pane.add')
  const { pane: excluded } = await f.ok('pane.add')
  const firstReceipts = [randomUUID(), randomUUID()]
  const secondReceipts = [randomUUID(), randomUUID()]
  const admissions = []
  f.ctx.sessionController.prompt = async (request, signal) => {
    assert.ok(signal instanceof AbortSignal)
    assert.equal(request.mode, 'queue')
    admissions.push(request)
    if (request.sessionId === first.sessionId) throw new Error('Model does not support image input.')
    return { accepted: true }
  }
  const result = await f.ok('turn', {
    paneIds: [first.id, second.id], text: 'Use these attachments',
    attachmentReceipts: { [first.id]: firstReceipts, [second.id]: secondReceipts, [excluded.id]: [randomUUID()] },
  })
  assert.deepEqual(result.results.map(({ status }) => status), ['error', 'sent'])
  assert.match(result.results[0].note, /does not support image/)
  assert.deepEqual(admissions.map(({ sessionId, content }) => ({ sessionId, content })), [
    { sessionId: first.sessionId, content: [
      ...firstReceipts.map((receiptId) => ({ type: 'file', receiptId })), { type: 'text', text: 'Use these attachments' },
    ] },
    { sessionId: second.sessionId, content: [
      ...secondReceipts.map((receiptId) => ({ type: 'file', receiptId })), { type: 'text', text: 'Use these attachments' },
    ] },
  ])
  assert.notEqual(admissions[0].requestId, admissions[1].requestId)

  admissions.length = 0
  const attachmentOnly = await f.ok('turn', {
    paneIds: [first.id, second.id, excluded.id],
    attachmentReceipts: { [first.id]: [], [second.id]: secondReceipts, [excluded.id]: ['/tmp/private-file'] },
  })
  assert.deepEqual(attachmentOnly.results.map(({ status }) => status), ['error', 'sent', 'error'])
  assert.deepEqual(admissions[0].content, secondReceipts.map((receiptId) => ({ type: 'file', receiptId })))
  assert.deepEqual(f.delivered, [])
  assert.equal((await f.call('turn', { text: 'hello', attachmentReceipts: [] })).status, 400)
})

test('an unconfirmed native attachment prompt keeps the target locked until its outcome is known', { timeout: 5000 }, async (t) => {
  const f = await fixture(t)
  const oldTimeout = process.env.MULTIPANE_TIMEOUT_MS
  process.env.MULTIPANE_TIMEOUT_MS = '40'
  t.after(() => {
    if (oldTimeout === undefined) delete process.env.MULTIPANE_TIMEOUT_MS
    else process.env.MULTIPANE_TIMEOUT_MS = oldTimeout
  })
  const { pane } = await f.ok('pane.add')
  const gate = deferred()
  let called = 0
  let aborted = false
  f.ctx.sessionController.prompt = (_request, signal) => {
    called += 1
    signal.addEventListener('abort', () => { aborted = true }, { once: true })
    return gate.promise
  }
  const payload = { paneIds: [pane.id], attachmentReceipts: { [pane.id]: [randomUUID()] } }
  try {
    assert.equal((await f.ok('turn', payload)).results[0].status, 'timeout')
    assert.equal(aborted, true)
    assert.equal((await f.ok('turn', payload)).results[0].status, 'pending')
    assert.equal(called, 1)
  } finally {
    gate.resolve({ accepted: true })
  }
  assert.equal((await f.ok('turn', payload)).results[0].status, 'sent')
})

test('worktrees are validated against Git and only committed after the host accepts the cwd', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const linked = join(f.workspace, 'detached tree ')
  await exec('git', ['worktree', 'add', '--detach', '--', linked, 'HEAD'], { cwd: f.workspace })
  const list = () => f.ok('worktree.list', { repoRoot: f.workspace })
  assert.ok((await list()).some((tree) => tree.path === linked && tree.branch === ''))
  const { pane } = await f.ok('pane.add', { cwd: linked })
  assert.equal(f.created[0].meta.cwd, linked)
  assert.equal(pane.worktree.path, linked)
  let currentDirectory = linked
  const wd = {
    get(session) { return session.header.id === pane.sessionId ? currentDirectory : session.header.cwd },
    async set(agent, path) {
      assert.equal(agent.session.header.id, pane.sessionId)
      currentDirectory = path
      return path
    },
  }
  f.services.set('workingDirectory', wd)

  assert.equal((await f.call('pane.worktree', { paneId: pane.id, path: 'relative' })).status, 400)
  assert.equal((await f.call('pane.worktree', { paneId: pane.id, path: join(f.workspace, 'missing') })).status, 400)
  const ordinary = join(f.workspace, 'ordinary')
  await mkdir(ordinary)
  assert.equal((await f.call('pane.worktree', { paneId: pane.id, path: ordinary })).status, 400)
  assert.equal((await f.ok('state')).panes.panes[0].worktree.path, linked)

  const before = await list()
  wd.set = async () => { throw new Error('cwd rejected by DSH') }
  assert.equal((await f.call('pane.worktree', { paneId: pane.id, path: f.workspace })).json.error.code, 'worktree-error')
  assert.equal((await f.call('pane.worktree', { paneId: pane.id })).json.error.code, 'worktree-error')
  assert.equal((await f.ok('state')).panes.panes[0].worktree.path, linked)
  assert.deepEqual(await list(), before)

  wd.set = async (_agent, path) => (currentDirectory = path)
  const bound = await f.ok('pane.worktree', { paneId: pane.id })
  assert.equal(bound.applied, true)
  assert.equal((await f.ok('state')).panes.panes[0].worktree.path, bound.pane.worktree.path)
  const rebound = await f.ok('pane.worktree', { paneId: pane.id })
  assert.notEqual(rebound.pane.worktree.path, bound.pane.worktree.path)
  await f.ok('pane.remove', { paneId: pane.id })
  assert.ok((await list()).some((tree) => tree.path === bound.pane.worktree.path))
  assert.ok((await list()).some((tree) => tree.path === rebound.pane.worktree.path))

  const beforeRejectedCreate = await list()
  f.ctx.agents.create = async () => { throw new Error('agent creation rejected') }
  assert.equal((await f.call('pane.add', { worktree: true })).status, 500)
  assert.deepEqual(await list(), beforeRejectedCreate)
})

test('resetting a pane to the current workspace preserves the checkout and other pane bindings', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const { pane: first } = await f.ok('pane.add')
  const { pane: second } = await f.ok('pane.add')
  const liveDirectories = new Map()
  let rejectReset = true
  f.services.set('workingDirectory', {
    async set(agent, path) {
      const sessionId = agent.session.header.id
      if (rejectReset && sessionId === first.sessionId && path === f.workspace) throw new Error('cwd rejected by DSH')
      liveDirectories.set(sessionId, path)
      return path
    },
  })
  assert.equal((await f.call('pane.worktree', { paneId: first.id, mode: 'existing' })).status, 400)
  assert.equal((await f.call('pane.worktree', { paneId: first.id, mode: 'current', path: f.workspace })).status, 400)
  const firstBinding = await f.ok('pane.worktree', { paneId: first.id, mode: 'create' })
  const linked = firstBinding.pane.worktree.path
  const secondBinding = await f.ok('pane.worktree', { paneId: second.id, mode: 'existing', path: linked })
  assert.equal(secondBinding.pane.worktree.path, linked)
  const before = await f.ok('worktree.list', { repoRoot: f.workspace })

  const reset = { paneId: first.id, mode: 'current' }
  assert.equal((await f.call('pane.worktree', reset)).json.error.code, 'worktree-error')
  assert.equal((await f.ok('state')).panes.panes[0].worktree.path, linked)
  assert.equal(liveDirectories.get(first.sessionId), linked)
  rejectReset = false

  const reply = await f.ok('pane.worktree', reset)
  assert.equal(reply.applied, true)
  assert.equal(reply.pane.worktree, null)
  assert.equal(liveDirectories.get(first.sessionId), f.workspace)
  assert.equal(liveDirectories.get(second.sessionId), linked)
  const saved = (await f.ok('state')).panes.panes
  assert.deepEqual(saved.map((pane) => pane.worktree?.path ?? null), [null, linked])
  assert.deepEqual(await f.ok('worktree.list', { repoRoot: f.workspace }), before)
})

function trackDirectory(f, pane) {
  const session = { header: { id: pane.sessionId, cwd: f.workspace } }
  const getSession = f.ctx.sessions.get
  f.ctx.sessions.get = (id) => id === pane.sessionId ? session : getSession(id)
  const directory = {
    path: f.workspace,
    get(session) { return session.header.id === pane.sessionId ? this.path : session.header.cwd },
    async set(_agent, path) { this.path = path; return path },
  }
  f.services.set('workingDirectory', directory)
  return directory
}

test('state reports a removed checkout and reflects DSH restoring the original cwd', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const { pane } = await f.ok('pane.add')
  const directory = trackDirectory(f, pane)
  const { pane: linked } = await f.ok('pane.worktree', { paneId: pane.id, mode: 'create' })
  const path = linked.worktree.path
  await exec('git', ['worktree', 'remove', '--', path], { cwd: f.workspace })
  const missing = (await f.ok('state')).panes.panes[0]
  assert.equal(missing.cwd, path)
  assert.equal(missing.worktreeStatus, 'unavailable')
  const added = await f.ok('pane.add', { url: 'https://example.com' })
  assert.equal(added.panes[0].worktreeStatus, 'unavailable')
  const removed = await f.ok('pane.remove', { paneId: added.pane.id })
  assert.equal(removed.panes[0].worktreeStatus, 'unavailable')

  directory.path = f.workspace // DSH restores the original cwd before the next turn.
  const recovered = (await f.ok('state')).panes.panes[0]
  assert.equal(recovered.cwd, f.workspace)
  assert.equal(recovered.worktree, null)
  assert.equal(recovered.worktreeStatus, undefined)
})

test('a failed state commit restores the DSH cwd or keeps a checkout still in use', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const { pane } = await f.ok('pane.add')
  const directory = trackDirectory(f, pane)
  const savedState = f.statePath + '.saved'
  const originalSet = directory.set.bind(directory)

  for (const rollbackFails of [false, true]) {
    let createdPath
    directory.set = async (agent, path) => {
      if (path === f.workspace) {
        if (rollbackFails) throw new Error('DSH cannot restore the directory')
      } else {
        createdPath = path
        await rename(f.statePath, savedState)
        await mkdir(f.statePath) // Replacing a directory with the staged file must fail.
      }
      return originalSet(agent, path)
    }
    const failure = await f.call('pane.worktree', { paneId: pane.id, mode: 'create' })
    await rmdir(f.statePath)
    await rename(savedState, f.statePath)
    assert.equal(failure.status, 500)
    assert.equal(failure.json.error.code, 'worktree-error')
    assert.ok(createdPath)
    const current = (await f.ok('state')).panes.panes[0]
    const checkouts = await f.ok('worktree.list', { repoRoot: f.workspace })
    assert.equal(checkouts.some((tree) => tree.path === createdPath), rollbackFails)
    assert.equal(directory.path, rollbackFails ? createdPath : f.workspace)
    assert.equal(current.cwd, directory.path)
    assert.equal(current.worktree?.path ?? null, rollbackFails ? createdPath : null)
    if (rollbackFails) assert.match(failure.json.error.message, /未能确认原工作目录已恢复/)
  }
})

test('read-only pane storage blocks creation before creating a session or checkout', {
  skip: process.geteuid?.() === 0 || process.platform === 'win32',
}, async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  await f.ok('layout.set', { preset: 'quad' })
  const stateDirectory = dirname(f.statePath)
  const before = await f.ok('worktree.list', { repoRoot: f.workspace })
  await chmod(stateDirectory, 0o555)
  try {
    assert.equal((await f.call('pane.add', { worktree: true })).status, 500)
    assert.equal(f.created.length, 0)
    assert.deepEqual(await f.ok('worktree.list', { repoRoot: f.workspace }), before)
  } finally {
    await chmod(stateDirectory, 0o755)
  }
})

test('a web pane has no worktree or session and accepts HTTP(S) only', async (t) => {
  const f = await fixture(t)
  await initGit(f.workspace)
  const list = () => f.ok('worktree.list', { repoRoot: f.workspace })
  const before = await list()
  assert.equal((await f.call('pane.add', { url: 'https://example.test', worktree: true })).status, 400)
  assert.equal((await f.call('pane.add', { url: 'javascript:alert(1)' })).status, 400)
  assert.equal((await f.call('pane.add', { url: 'https://demo:example@example.test' })).status, 400)
  const { pane } = await f.ok('pane.add', { url: 'https://example.test' })
  assert.equal(pane.kind, 'web')
  assert.equal(pane.sessionId, '')
  assert.equal(pane.worktree, null)
  assert.deepEqual(f.created, [])
  assert.deepEqual(await list(), before)
  assert.equal((await f.ok('turn', { text: 'message', paneIds: [pane.id] })).results[0].status, 'skipped')
  assert.deepEqual(f.delivered, [])
})

test('legacy pane state remains usable and corrupt state is never overwritten', async (t) => {
  const f = await fixture(t)
  await mkdir(dirname(f.statePath), { recursive: true })
  const pane = { id: 'old-pane', sessionId: 'session-legacy', title: 'Legacy', model: null, worktree: null }
  const legacy = { version: 1, hubSessionId, panes: [pane], layout: { columns: 2 } }
  await writeFile(f.statePath, JSON.stringify(legacy))
  assert.deepEqual((await f.ok('state')).panes, legacy)
  await f.ok('layout.set', { preset: 'quad' })
  assert.deepEqual((await f.ok('state')).panes.panes, [pane])

  const corrupt = '{bad state'
  await writeFile(f.statePath, corrupt)
  assert.equal((await f.call('state')).status, 500)
  assert.equal((await f.call('layout.set', { preset: 'hexa' })).status, 500)
  assert.equal(await readFile(f.statePath, 'utf8'), corrupt)
})

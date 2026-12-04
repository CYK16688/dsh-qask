import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {probeWorkspaceSandbox} from '../src/pi-sandbox.ts'

const file = path => fileURLToPath(new URL(path, import.meta.url))

async function until(get, ready, description) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const result = await get()
    if (ready(result)) return result
    await delay(40)
  }
  assert.fail('Timed out waiting for ' + description)
}

test('the workbench reads and writes the same running Pi session via the packaged extension', { timeout: 25_000 }, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'qask-pi-live-'))
  const cwd = join(tmp, 'project')
  const agentDir = join(tmp, 'agent')
  const sessions = join(tmp, 'sessions')
  await Promise.all([mkdir(cwd), mkdir(agentDir), mkdir(sessions)])
  const calls = []
  const heldPrompts = new Map(['browser first', 'native steering anchor', 'native stop anchor'].map(prompt => {
    let release
    const promise = new Promise(resolve => { release = resolve })
    return [prompt, { promise, release }]
  }))
  const provider = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const latestUser = body.messages.findLast(({ role }) => role === 'user')?.content
    const prompt = typeof latestUser === 'string' ? latestUser : latestUser?.map(block => block.text ?? '').join('')
    calls.push({ model: body.model, prompt })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    function send(delta, finish = null) {
      response.write('data: ' + JSON.stringify({
        id: 'fixture', object: 'chat.completion.chunk', model: body.model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      }) + '\n\n')
    }
    const last = body.messages.at(-1)
    const name = last?.role === 'user' && (prompt === 'team action' ? 'subagent' : prompt === 'start comparison' ? 'start_comparison'
      : prompt === 'verify native receipt' ? 'bash' : undefined)
    if (name) {
      const args = name === 'subagent' ? { name: 'verifier', prompt: 'child task' }
        : name === 'bash' ? {command: 'node --test native.test.mjs'} : { question: '' }
      send({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + name, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] })
      send({}, 'tool_calls')
    } else {
      send({ role: 'assistant', content: '回答 ' + prompt })
      await heldPrompts.get(prompt)?.promise
      if (response.destroyed) return
      send({ content: ' 已完成' })
      send({}, 'stop')
    }
    response.end('data: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({
    providers: { 'qask-live-test': {
      baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1',
      api: 'openai-completions', apiKey: 'test-key',
      models: [{ id: 'fixture' }, { id: 'second-fixture' }],
    } },
  }))
  await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 4 } }))
  const helper = join(tmp, 'fixture-extension.mjs')
  await writeFile(helper, `export default function (pi) {
    pi.registerCommand('fixture-tree', {
      description: 'Test fixture', handler: (entry, ctx) => ctx.navigateTree(entry.trim(), { summarize: false }),
    });
    pi.registerCommand('fixture-reload', {
      description: 'Test fixture', handler: (_args, ctx) => ctx.reload(),
    });
  }`)
  const cliEnv = {...process.env}
  delete cliEnv.NODE_TEST_CONTEXT
  const pi = spawn(process.execPath, [
    file('../node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    '--mode', 'rpc', '--offline', '--no-mcp', '--no-extensions', '--session-dir', sessions,
    '--provider', 'qask-live-test', '--model', 'fixture',
    '--extension', file('../extension.mjs'), '--extension', helper,
  ], { cwd, env: {
    ...cliEnv, PI_CODING_AGENT_DIR: agentDir, QASK_WORKBENCH_DATA_DIR: join(tmp, 'workbench'),
  }, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = once(pi, 'exit')
  t.after(async () => {
    for (const prompt of heldPrompts.values()) prompt.release()
    pi.stdin.end()
    pi.kill()
    await exited
    provider.closeAllConnections()
    await new Promise(resolve => provider.close(resolve))
    await rm(tmp, { recursive: true, force: true })
  })
  const events = []
  let stderr = ''
  pi.stderr.on('data', chunk => { stderr += chunk })
  createInterface({ input: pi.stdout }).on('line', line => {
    try { events.push(JSON.parse(line)) } catch { stderr += line }
  })
  function rpc(id, type, payload = {}) {
    pi.stdin.write(JSON.stringify({ id, type, ...payload }) + '\n')
    return until(() => events.find(event => event.id === id && event.type === 'response'),
      Boolean, 'Pi RPC response (' + id + '): ' + stderr)
  }

  const preexisting = await rpc('original', 'prompt', { message: 'original turn' })
  assert.equal(preexisting.success, true, JSON.stringify(preexisting))
  await until(() => events.some(event => event.type === 'agent_settled'), Boolean, 'first native turn')
  async function connectFromNotice(since) {
    const notification = await until(() => events.slice(since).find(event =>
      event.method === 'notify' && (event.message?.startsWith('请外援 http://') || event.notifyType === 'error')),
      Boolean, 'workbench URL: ' + stderr)
    assert.equal(notification.notifyType, 'info', notification.message)
    const url = new URL(notification.message.slice('请外援 '.length))
    const sessionId = url.searchParams.get('session')
    assert.match(sessionId, /^pi-live-[a-f0-9]{64}$/)
    const html = await (await fetch(url)).text()
    const token = html.match(/name="qask-token" content="([^"]+)"/)?.[1]
    assert.ok(token)
    async function api(path, body = {}) {
      const reply = await (await fetch(new URL(path, url), {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-qask-token': token },
        body: JSON.stringify({ sessionId, ...body }),
      })).json()
      assert.equal(reply.ok, true, JSON.stringify(reply))
      return reply.value
    }
    return { url, sessionId, api }
  }
  async function openWorkbench(id) {
    const since = events.length
    const opened = await rpc(id, 'prompt', { message: '/qask' })
    assert.equal(opened.success, true, JSON.stringify(opened))
    return connectFromNotice(since)
  }
  const { url, sessionId, api } = await openWorkbench('workbench')
  const state = historyRevision => api('api/session/get', { historyRevision })
  const original = await state()
  assert.ok(original.events.some(event => event.text === 'original turn'))
  assert.equal(original.model.model, 'fixture')
  const unchanged = await state(original.historyRevision)
  assert.equal(unchanged.historyRevision, original.historyRevision)
  assert.equal(Object.hasOwn(unchanged, 'events'), false)
  assert.equal(unchanged.connection, 'connected')
  await api('api/session/model', { selection: { provider: 'qask-live-test', model: 'second-fixture' } })
  const modelOnly = await state(original.historyRevision)
  assert.equal(modelOnly.model.model, 'second-fixture')
  assert.equal(Object.hasOwn(modelOnly, 'events'), false)

  assert.equal((await api('api/session/send', { text: 'browser first' })).accepted, true)
  const streaming = await until(state, result => result.streaming.includes('回答 browser first'), 'browser-visible native stream')
  const streamingPoll = await state(streaming.historyRevision)
  assert.equal(Object.hasOwn(streamingPoll, 'events'), false)
  assert.ok(streamingPoll.streaming.includes('回答 browser first'))
  assert.equal(streamingPoll.status, 'running')
  assert.ok(events.some(event => event.type === 'message_end' && event.message?.role === 'user' &&
    event.message.content.some(block => block.text === 'browser first')))
  assert.equal((await api('api/session/send', { text: 'browser cancel' })).accepted, true)
  const queued = await until(() => state(streaming.historyRevision), result => result.queue.length === 1, 'browser follow-up queue')
  assert.equal(Object.hasOwn(queued, 'events'), false)
  assert.equal(await api('api/session/cancel', { itemId: queued.queue[0].id }), true)
  assert.equal((await api('api/session/send', { text: 'browser follow-up' })).accepted, true)
  heldPrompts.get('browser first').release()
  const completed = await until(() => state(streaming.historyRevision), result => result.status === 'idle' && result.events?.some(event =>
    event.text === '回答 browser follow-up 已完成'), 'browser follow-up on native Pi')
  assert.notEqual(completed.historyRevision, streaming.historyRevision)
  assert.deepEqual(calls, [
    { model: 'fixture', prompt: 'original turn' },
    { model: 'second-fixture', prompt: 'browser first' },
    { model: 'second-fixture', prompt: 'browser follow-up' },
  ])

  const fromPi = await rpc('native-follow-up', 'prompt', { message: 'new native turn' })
  assert.equal(fromPi.success, true, JSON.stringify(fromPi))
  await until(state, result => result.status === 'idle' && result.events.some(event =>
    event.text === '回答 new native turn 已完成'), 'Pi follow-up reflected in workbench')
  assert.equal((await rpc('native-steering', 'prompt', { message: 'native steering anchor' })).success, true)
  await until(state, result => result.streaming.includes('回答 native steering anchor'), 'native steering anchor')
  assert.equal((await api('api/session/send', { text: 'browser steer', mode: 'steer' })).accepted, true)
  const admitted = await until(state, result => result.queue.some(item => item.mode === 'steer'), 'submitted steering occurrence')
  assert.equal((await rpc('other-native-steer', 'steer', { message: 'unrelated native steer' })).success, true)
  assert.equal(await api('api/session/cancel', { itemId: admitted.queue.find(item => item.mode === 'steer').id }), false)
  heldPrompts.get('native steering anchor').release()
  await until(state, result => result.status === 'idle' && ['browser steer', 'unrelated native steer'].every((text) =>
    result.events.some(event => event.role === 'user' && event.text === text)), 'both native steering occurrences preserved')

  assert.equal((await rpc('native-stop', 'prompt', { message: 'native stop anchor' })).success, true)
  await until(state, result => result.streaming.includes('回答 native stop anchor'), 'native stop anchor')
  assert.equal(await api('api/session/stop'), true)
  await until(state, result => result.status === 'idle', 'native Pi turn aborted')
  assert.ok(events.some(event => event.type === 'agent_settled' && event.aborted))
  heldPrompts.get('native stop anchor').release()

  assert.equal((await rpc('native-team', 'prompt', { message: 'team action' })).success, true)
  const team = await until(state, result => result.status === 'idle' && result.events.some(event =>
    event.role === 'tool' && event.text.includes('child task 已完成')), 'native Pi team tool result')
  assert.ok(team.events.some(event => event.text.includes('调用 subagent')))

  assert.equal((await rpc('native-comparison', 'prompt', { message: 'start comparison' })).success, true)
  const comparison = await until(state, result => result.status === 'idle' && result.events.some(event =>
    event.role === 'tool' && event.text.includes('runId')), 'native Pi comparison tool result')
  assert.ok(comparison.events.some(event => event.text.includes('调用 start_comparison')))

  assert.equal((await rpc('reload-native', 'prompt', { message: '/fixture-reload' })).success, true)
  await assert.rejects(fetch(url))
  const reconnected = await openWorkbench('workbench-reconnect')
  assert.equal(reconnected.sessionId, sessionId)
  assert.ok((await reconnected.api('api/session/get', { historyRevision: comparison.historyRevision })).events.some(event =>
    event.text === '回答 new native turn 已完成'))

  const entries = await rpc('native-entries', 'get_entries')
  const boundary = entries.data.entries.find(entry =>
    entry.type === 'message' && entry.message?.role === 'assistant').id
  assert.equal((await rpc('navigate-native', 'prompt', { message: '/fixture-tree ' + boundary })).success, true)
  assert.equal((await reconnected.api('api/session/get')).connection, 'disconnected')
  const beforeTool = events.length
  assert.equal((await rpc('first-tool-on-new-branch', 'prompt', { message: 'start comparison' })).success, true)
  const branched = await connectFromNotice(beforeTool)
  assert.notEqual(branched.sessionId, sessionId)
  assert.ok(branched.url.searchParams.get('run'))
  const branch = await until(() => branched.api('api/session/get'), result => result.status === 'idle' &&
    result.events.some(event => event.role === 'tool' && event.text.includes('runId')), 'first tool launch on an unbound branch')
  assert.equal(branch.connection, 'connected')
  assert.ok(branch.events.some(event => event.text === 'original turn'))
  assert.ok(!branch.events.some(event => event.text === 'new native turn'))
  assert.equal((await rpc('reload-branch', 'prompt', { message: '/fixture-reload' })).success, true)
  const resumedBranch = await openWorkbench('workbench-resumed-branch')
  assert.equal(resumedBranch.sessionId, branched.sessionId)

  const compacted = await rpc('compact-branch', 'compact')
  assert.equal(compacted.success, true, JSON.stringify(compacted))
  assert.equal((await resumedBranch.api('api/session/get')).connection, 'disconnected')
  const afterCompaction = await openWorkbench('workbench-compacted')
  assert.notEqual(afterCompaction.sessionId, resumedBranch.sessionId)
  const compactedState = await afterCompaction.api('api/session/get', { historyRevision: branch.historyRevision })
  assert.equal(compactedState.connection, 'connected')
  assert.ok(compactedState.events.some(event => event.text.includes('was compacted into the following summary')))

  const logs = (await readdir(sessions)).filter(name => name.endsWith('.jsonl'))
  assert.equal(logs.length, 1)
  const raw = await readFile(join(sessions, logs[0]), 'utf8')
  assert.ok(raw.includes('browser first'))
  assert.ok(raw.includes('browser follow-up'))
  assert.equal(raw.includes('browser cancel'), false)

  await t.test('the attached Pi shell writes checkout-bound merge verification', {skip: !await probeWorkspaceSandbox()}, async () => {
    // Attach the receipt to the user's already running Pi, including its real built-in shell.
    const git = (...args) => execFileSync('git', args, {cwd, stdio: 'pipe', encoding: 'utf8'}).trim()
    git('init', '-qb', 'main')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'qask@example.invalid')
    git('commit', '--allow-empty', '-qm', 'Start project')
    await rpc('receipt-baseline', 'prompt', {message: 'native test baseline'})
    await until(() => afterCompaction.api('api/session/get'), value => value.status === 'idle' &&
      value.events.some(event => event.role === 'assistant' && event.text.includes('native test baseline')), 'native baseline')
    const core = (name, body) => afterCompaction.api('multipane/api/comparison.' + name, body)
    const project = await core('start', {sourceSessionId: afterCompaction.sessionId, nativeWorkbench: true, requireGitChoice: true,
      question: '', mode: 'trial', clientRequestId: 'live-shell-receipt'})
    const run = await until(() => core('get', {runId: project.id}), value => value.phase === 'ready', 'ready Git windows')
    const route = run.routes.find(route => route.allocatedWorktree?.linked?.ready)
    await writeFile(join(route.cwd, 'native.test.mjs'), "import test from 'node:test'\ntest('live Pi checkout', () => {})\n")
    const binding = {runId: run.id, routeId: route.id}
    const preview = await core('git.commit.preview', binding)
    await core('git.commit.apply', {...binding, paths: ['native.test.mjs'], fingerprint: preview.fingerprint, message: 'Native check'})
    const integration = {runId: run.id, routeIds: [route.id]}
    const planned = await core('git.integration.preview', integration)
    assert.equal(planned.canApply, true, planned.reason)
    const applied = await core('git.integration.apply', {...integration, fingerprint: planned.fingerprint})
    assert.equal(applied.applied, true)
    assert.equal(applied.receipt.targetSessionId, afterCompaction.sessionId)
    await rpc('live-shell-retest', 'prompt', {message: 'verify native receipt'})
    const result = await until(() => core('get', {runId: run.id}).then(run => run.integrations.at(-1)),
      value => value.verification?.status === 'passed', 'checkout-bound retest from the live Pi CLI')
    assert.equal(result.verification.evidence.provenance.sessionId, afterCompaction.sessionId)
    assert.equal(result.verification.evidence.provenance.checkout.head, git('rev-parse', 'HEAD'))
    assert.equal(result.verification.evidence.provenance.exitCode, 0)
  })

})

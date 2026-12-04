import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createPiRuntime } from '../src/pi-runtime.ts'

async function until(read, ready) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read()
    if (ready(value)) return value
    await delay(25)
  }
  assert.fail('Pi did not reach the expected state')
}

async function profile(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'qask-pi-session-writers-')))
  const cwd = join(directory, 'project')
  const agentDir = join(directory, 'agent')
  const dataDir = join(directory, 'data')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const cleanup = []
  t.after(async () => {
    try { for (const dispose of cleanup.reverse()) await dispose() }
    finally { await rm(directory, {recursive: true, force: true}) }
  })
  return {cwd, agentDir, dataDir, defer: dispose => cleanup.push(dispose)}
}

async function startWorkbench(defer, options) {
  const server = fileURLToPath(new URL('../dist/server.mjs', import.meta.url))
  const child = spawn(process.execPath, [server], {
    env: {...process.env, QASK_WORKBENCH_START: JSON.stringify(options)},
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const output = createInterface({input: child.stdout})
  const errors = []
  child.stderr.on('data', chunk => errors.push(chunk))
  const exit = once(child, 'exit')
  async function stop(signal = 'SIGTERM') {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    await exit
  }
  defer(() => stop())
  const line = await Promise.race([
    once(output, 'line').then(([value]) => value),
    exit.then(([code, signal]) => assert.fail(`Pi exited before listening (${code ?? signal}): ${Buffer.concat(errors)}`)),
  ])
  const {url} = JSON.parse(line)
  const token = (await (await fetch(url)).text()).match(/name="qask-token" content="([^"]+)"/)?.[1]
  assert.ok(token)
  async function post(method, input, expected = true) {
    const path = method === 'sessions' ? 'api/sessions' : 'api/session/' + method
    const response = await fetch(new URL(path, url), {
      method: 'POST',
      headers: {'content-type': 'application/json', 'x-qask-token': token},
      body: JSON.stringify(input),
    })
    const reply = await response.json()
    assert.equal(reply.ok, expected, JSON.stringify(reply))
    return expected ? reply.value : reply.error
  }
  return {post, stop}
}

test('Pi peers keep the latest conversation and reject writes owned by a running peer', {timeout: 30_000}, async t => {
  const {cwd, agentDir, dataDir, defer} = await profile(t)
  const responses = []
  const provider = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const {model, messages} = JSON.parse(body)
    const current = {model, messages, send: () => {
      if (response.destroyed) return
      response.writeHead(200, {'content-type': 'text/event-stream'})
      for (const [delta, finish_reason] of [[{role: 'assistant', content: 'Reply from ' + model}, null], [{}, 'stop']]) {
        response.write('data: ' + JSON.stringify({id: 'fixture', object: 'chat.completion.chunk', model,
          choices: [{index: 0, delta, finish_reason}]}) + '\n\n')
      }
      response.end('data: [DONE]\n\n')
    }}
    responses.push(current)
    if (responses.length === 2 || responses.length === 4) current.send()
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  defer(() => { provider.closeAllConnections(); provider.close() })
  const model = id => ({provider: 'qask-fixture', model: id})
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({providers: {[model('m1').provider]: {
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture-key',
    models: ['m1', 'm2'].map(id => ({id, name: id, contextWindow: 8192, maxTokens: 1024})),
  }}}))
  const first = await startWorkbench(defer, {dataDir, agentDir})
  const peer = await startWorkbench(defer, {dataDir, agentDir})
  const session = await first.post('create', {cwd})
  const persisted = async () => JSON.parse(await readFile(join(dataDir, 'sessions', session.sessionId + '.json'), 'utf8'))
  const select = (workbench, id, expected = true) => workbench.post('model', {...session, selection: model(id)}, expected)
  const send = (workbench, text, expected = true) => workbench.post('send', {...session, text}, expected)
  const get = workbench => workbench.post('get', session)
  const finished = (workbench, reply) => until(() => get(workbench), value =>
    value.status === 'idle' && value.events?.some(event => event.text === reply))

  await select(first, 'm1')
  assert.equal((await peer.post('sessions', {})).find(row => row.id === session.sessionId).model.model, 'm1')
  assert.equal((await get(peer)).model.model, 'm1')
  await send(first, 'First question')
  const [initial] = await until(() => responses, rows => rows.length === 1)
  assert.equal((await get(peer)).status, 'running')
  for (const result of [
    await select(peer, 'm2', false),
    await send(peer, 'Would race with the owner', false),
    await peer.post('archive', {...session, archived: true}, false),
  ]) assert.match(result.message, /会话正在使用中/)
  initial.send()
  await finished(first, 'Reply from m1')

  await select(peer, 'm2')
  assert.ok((await get(peer)).events.some(event => event.text === 'Reply from m1'))
  await send(peer, 'Second question')
  await finished(peer, 'Reply from m2')
  assert.match(JSON.stringify(responses[1].messages), /Reply from m1/)
  assert.equal((await persisted()).events.filter(event => event.type === 'assistant/message').length, 2)
  await first.post('archive', {...session, archived: true})
  assert.equal((await peer.post('sessions', {})).find(row => row.id === session.sessionId).archived, true)
  assert.equal((await get(peer)).archived, true)
  assert.match((await select(peer, 'm1', false)).message, /已归档/)
  assert.match((await send(peer, 'Archived', false)).message, /已归档/)

  await peer.post('archive', {...session, archived: false})
  await send(first, 'Interrupted question')
  await until(() => responses, rows => rows.length === 3)
  await first.stop('SIGKILL')
  assert.equal((await get(peer)).status, 'idle')
  assert.equal((await persisted()).events.findLast(event => event.type === 'turn/end').data.reason.kind, 'interrupted')
  await send(peer, 'Continue after crash')
  await until(persisted, value => value.events.filter(event => event.type === 'assistant/message').length === 3)
})

test('a peer refreshes terminal mirrors without writing and leaves mirror writes with the attached runtime', async t => {
  const {cwd, agentDir, dataDir, defer} = await profile(t)
  const owner = createPiRuntime({dataDir, agentDir})
  const peer = createPiRuntime({dataDir, agentDir})
  defer(async () => { await owner.dispose(); await peer.dispose() })
  const history = []
  let notify
  const terminal = {
    id: 'terminal-fixture', cwd, title: 'Original Pi session', history, initialEvents: [],
    isIdle: () => true, hasPending: () => false,
    subscribe(listener) { notify = listener; return () => {} },
  }
  const id = await owner.attachLiveSession(terminal)
  const prior = peer.observe(id)
  const message = {role: 'user', content: [{type: 'text', text: 'Terminal message'}], timestamp: Date.now()}
  history.push(message)
  notify({type: 'message_end', message})
  notify({type: 'agent_settled', outcome: 'completed'})
  const record = join(dataDir, 'sessions', id + '.json')
  const beforeFlush = await readFile(record, 'utf8')
  assert.ok(peer.observe(id).events.length > prior.events.length)
  peer.flush(peer.get(id).session)
  assert.equal(await readFile(record, 'utf8'), beforeFlush)
  assert.throws(() => peer.appendEvent(id, 'fixture/foreign-write', {}), /会话正在使用中/)
  await assert.rejects(peer.attachLiveSession(terminal), /已连接到工作台/)
  owner.detachLiveSession(id)
  assert.equal(await peer.attachLiveSession(terminal), id)
  assert.ok(peer.observe(id).events.some(event => event.type === 'user/message'))
})

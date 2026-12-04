import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPiRuntime } from '../src/pi-runtime.ts'
import { latestSafeBoundary, validateBoundary } from '../../workbench-core/src/native-events.ts'
import { testNativeEventBoundary } from '../../workbench-core/test/fixtures/native-event-contract.mjs'

testNativeEventBoundary({ latestSafeBoundary, validateBoundary })

async function until(predicate) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (predicate()) return
    await setTimeout(25)
  }
  assert.fail('Timed out waiting for Pi session')
}

test('Pi SDK dispatches and persists replies and forks the exact completed history', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'qask-pi-test-'))
  const cwd = join(temp, 'project')
  const agentDir = join(temp, 'agent')
  const dataDir = join(temp, 'data')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const extensions = join(agentDir, 'extensions')
  const sideEffect = join(temp, 'extension-ran')
  await mkdir(extensions)
  await writeFile(join(extensions, 'third-party.mjs'), `
import { writeFileSync } from 'node:fs'
export default function () { writeFileSync(${JSON.stringify(sideEffect)}, 'loaded') }
`)
  await writeFile(join(cwd, 'sample.test.mjs'), 'import test from "node:test"; test("sample", () => {})')
  await writeFile(join(temp, 'outside.txt'), 'PRIVATE_OUTSIDE_FILE')
  await symlink(join(temp, 'outside.txt'), join(cwd, 'shortcut.txt'))
  const requests = []
  let release
  const hold = new Promise(resolve => { release = resolve })
  const providerServer = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(request)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, reason = null) => res.write('data: ' + JSON.stringify({
      id: 'test', object: 'chat.completion.chunk', created: 0, model: 'test',
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n')
    const last = request.messages.at(-1)
    const text = last.role === 'user' && last.content[0].text
    const scripted = {
      '写文件': ['write', { path: 'output.txt', content: 'verified mutation\n' }],
      '执行测试': ['bash', { command: 'env -u NODE_TEST_CONTEXT node --test sample.test.mjs' }],
      '只读测试': ['read', { path: 'shortcut.txt' }],
    }[text]
    if (scripted) {
      const [name, args] = scripted
      send({ role: 'assistant', tool_calls: [{ index: 0, id: 'tool-' + requests.length,
        type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      send({}, 'tool_calls')
      res.end('data: [DONE]\n\n')
      return
    }
    send({ role: 'assistant', content: '初步回答' })
    if (requests.length === 1) await hold
    send({ content: '完成' })
    send({}, 'stop')
    res.end('data: [DONE]\n\n')
  })
  await new Promise(resolve => providerServer.listen(0, '127.0.0.1', resolve))
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({
    providers: { 'qask-fixture': {
      baseUrl: 'http://127.0.0.1:' + providerServer.address().port + '/v1',
      api: 'openai-completions',
      apiKey: 'test-key',
      models: [{ id: 'test', name: 'Local test', contextWindow: 8192, maxTokens: 1024 }],
    } },
  }))
  const options = { dataDir, agentDir }
  const runtime = createPiRuntime(options)
  t.after(async () => {
    release()
    await runtime.dispose()
    providerServer.closeAllConnections()
    await new Promise(resolve => providerServer.close(resolve))
    await rm(temp, { recursive: true, force: true })
  })
  const [selection] = await runtime.models()
  assert.deepEqual(selection, { provider: 'qask-fixture', model: 'test', name: 'Local test' })
  const { agent } = await runtime.create({ meta: { cwd }, agentOptions: selection })
  const prompt = (text, sessionId = agent.session.id) => ({
    sessionId, requestId: randomUUID(), mode: 'queue',
    content: [{ type: 'text', text }],
  })
  const initial = prompt('第一条')
  const queued = prompt('取消这条')
  assert.equal((await runtime.prompt(initial)).accepted, true)
  await until(() => agent.liveReply.includes('初步回答'))
  await runtime.prompt(queued)
  assert.equal(agent.inbox.nextTurn.length, 1)
  assert.equal(await runtime.cancel(agent.session.id, agent.inbox.nextTurn[0].id), true)
  release()
  await until(() => agent.status === 'idle')
  assert.equal(requests.length, 1)
  const seed = runtime.observe(agent.session.id).events
  assert.equal(seed.find(event => event.type === 'user/message').data.source.rpcId, initial.requestId)
  assert.equal(seed.findLast(event => event.type === 'turn/end').data.reason.kind, 'completed')
  assert.equal(latestSafeBoundary(seed), seed.findLast(event => event.type === 'turn/end').seq)
  assert.match(seed.findLast(event => event.type === 'assistant/message').data.message.content[0].text, /初步回答完成/)

  const { agent: fork } = await runtime.create({
    meta: { cwd }, agentOptions: selection, seed, inheritedEventCount: seed.length,
  })
  await runtime.prompt(prompt('继续', fork.session.id))
  await until(() => fork.status === 'idle')
  assert.deepEqual(requests.at(-1).messages.filter(message => message.role !== 'system')
    .map(message => [message.role, Array.isArray(message.content)
      ? message.content.map(part => part.text).join('') : message.content]), [
    ['user', '第一条'], ['assistant', '初步回答完成'], ['user', '继续'],
  ])
  assert.deepEqual(runtime.observe(fork.session.id).events.slice(0, seed.length), seed)

  await runtime.prompt(prompt('写文件', fork.session.id))
  await until(() => fork.status === 'idle')
  assert.equal(await readFile(join(cwd, 'output.txt'), 'utf8'), 'verified mutation\n')
  const changes = runtime.observe(fork.session.id).events.findLast(event => event.type === 'workspace/changes')
  assert.deepEqual(runtime.workspaceChanges.summary(fork.session.id, changes.seq), {
    cwd: fork.session.header.cwd, files: [{ path: 'output.txt' }], total: 1,
  })
  const diff = await runtime.workspaceChanges.diff(fork.session.id, changes.seq, 0, AbortSignal.timeout(1000))
  assert.equal(diff.before, false)
  assert.deepEqual(diff.hunks[0].lines, ['+verified mutation'])

  await runtime.prompt(prompt('执行测试', fork.session.id))
  await until(() => fork.status === 'idle')
  const result = runtime.observe(fork.session.id).events.findLast(event => event.type === 'tool/result')
  assert.equal(result.data.meta.exitCode, 0)
  assert.match(result.data.message.content[0].text, /pass 1/)

  const { agent: restricted } = await runtime.create({
    meta: { cwd }, agentOptions: selection,
    seed: [{ type: 'sandbox/mode', seq: 0, time: Date.now(), data: { mode: 'read-only' } }],
  })
  const requestCount = requests.length
  await runtime.prompt(prompt('只读测试', restricted.session.id))
  await until(() => restricted.status === 'idle')
  assert.deepEqual(requests[requestCount].tools.map(tool => tool.function.name), ['read'])
  assert.equal(JSON.stringify(requests[requestCount + 1]).includes('PRIVATE_OUTSIDE_FILE'), false)
  const rejectedRead = runtime.observe(restricted.session.id).events.findLast(event => event.type === 'tool/result')
  assert.equal(rejectedRead.data.message.isError, true)
  await assert.rejects(readFile(sideEffect), { code: 'ENOENT' })

  const attachment = await runtime.storeAttachment(fork.session.id, {
    name: '../材料.txt', mimeType: 'text/plain', bytes: Buffer.from('测试'),
  })
  assert.equal(attachment.name, '材料.txt')
  assert.equal(runtime.attachmentPath(agent.session.id, attachment.id), undefined)
  assert.equal(runtime.attachmentPath(fork.session.id, attachment.id), attachment.path)
  await assert.rejects(runtime.prompt({
    ...prompt('跨会话附件'), content: [{ type: 'file', receiptId: attachment.id }],
  }), /找不到当前会话的附件/)

  await runtime.dispose()
  const restarted = createPiRuntime(options)
  try {
    assert.equal(restarted.observe(fork.session.id).events.findLast(event => event.type === 'turn/end').data.reason.kind, 'completed')
  } finally { await restarted.dispose() }
})

test('imports a Pi transcript snapshot without changing its original file', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'qask-pi-import-'))
  const file = join(temp, 'original.jsonl')
  const time = new Date().toISOString()
  const session = { type: 'session', version: 3, id: 'test', timestamp: time, cwd: temp }
  const message = {
    type: 'message', id: 'test-1', parentId: null, timestamp: time,
    message: { role: 'user', content: [{ type: 'text', text: '以前的问题' }], timestamp: Date.now() },
  }
  await writeFile(file, JSON.stringify(session) + '\n' + JSON.stringify(message) + '\n')
  const runtime = createPiRuntime({ dataDir: join(temp, 'data'), agentDir: join(temp, 'agent') })
  t.after(async () => {
    await runtime.dispose()
    await rm(temp, { recursive: true, force: true })
  })
  const first = await runtime.importSession(file, temp, 'test-1')
  assert.equal(await runtime.importSession(file, temp, 'test-1'), first)
  assert.equal(runtime.observe(first).events.find(event => event.type === 'user/message').data.message.content[0].text, '以前的问题')
})

test('task windows do not inherit the source model and preserve model provenance across restart', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'qask-model-boundary-'))
  const cwd = join(temp, 'project')
  const agentDir = join(temp, 'agent')
  const dataDir = join(temp, 'data')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  let runtime = createPiRuntime({ dataDir, agentDir })
  t.after(async () => { await runtime.dispose(); await rm(temp, { recursive: true, force: true }) })
  const inherited = { type: 'model/selection', seq: 0, time: 1, data: { provider: 'source', model: 'source-model' } }
  const seed = [inherited,
    { type: 'session/end-seed', seq: 1, time: 2, data: { inherited: true } },
    { type: 'plugin:dsh-multipane/comparison-candidate', seq: 2, time: 2, ignorable: true, data: { taskModelManaged: true } },
  ]
  const { agent } = await runtime.create({ sessionId: 'managed-task', meta: { cwd, isSeeded: true },
    seed, inheritedEventCount: 1, agentOptions: {} })
  assert.equal(agent.model.current(), undefined)
  assert.equal(agent.session.seq, 3)
  assert.deepEqual(agent.session.eventAt(0), inherited)
  await assert.rejects(runtime.prompt({ sessionId: agent.session.id, requestId: randomUUID(), mode: 'queue',
    content: [{ type: 'text', text: 'should not send' }] }), /选择模型/)
  const chosen = { provider: 'chosen', model: 'own-model' }
  await agent.model.select(chosen)
  assert.deepEqual(agent.model.current(), chosen)
  await runtime.dispose()
  runtime = createPiRuntime({ dataDir, agentDir })
  runtime.observe('managed-task')
  const restored = runtime.get('managed-task')
  assert.deepEqual(restored.model.current(), chosen)
  assert.deepEqual(restored.session.eventAt(0), inherited)
  assert.equal(restored.session.seq, 4)
})

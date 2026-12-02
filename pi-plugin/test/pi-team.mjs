import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createPiRuntime } from '../src/pi-runtime.ts'
import { createPiTeam } from '../src/pi-team.ts'
import { probeWorkspaceSandbox } from '../src/pi-sandbox.ts'
import { startWorkbench } from '../dist/server.mjs'

function toolCall(name, input) {
  return [[{ role: 'assistant', tool_calls: [{
    index: 0, id: 'call_' + name, type: 'function', function: { name, arguments: JSON.stringify(input) },
  }] }, null], [{}, 'tool_calls']]
}

async function until(read, done) {
  for (let i = 0; i < 160; i++) {
    const result = await read()
    if (done(result)) return result
    await delay(30)
  }
  assert.fail('Pi team did not settle')
}

test('Pi SDK children execute in an owned team, return durable results and share task state', { timeout: 20000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'qask-pi-team-'))
  const project = join(directory, 'project')
  const agentDir = join(directory, 'agent')
  await Promise.all([mkdir(project), mkdir(agentDir)])
  const selection = { provider: 'qask-team-test', model: 'fixture' }
  const requests = []
  const provider = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const requestBody = JSON.parse(Buffer.concat(chunks).toString())
    const last = requestBody.messages.at(-1)
    requests.push(last)
    let frames
    if (last.role === 'user' && JSON.stringify(last.content).includes('委派给团队')) {
      frames = toolCall('spawn_teammate', { name: 'reviewer', prompt: '请独立检查' })
    } else if (last.role === 'tool' && last.tool_call_id === 'call_spawn_teammate') {
      frames = toolCall('wait_agent', { target: 'reviewer', timeout_ms: 3000 })
    } else if (last.role === 'tool' && last.tool_call_id === 'call_wait_agent') {
      const seen = JSON.stringify(last.content).includes('子任务回答')
      frames = [[{ role: 'assistant', content: seen ? '已汇总子任务回答' : '子任务尚未完成' }, null], [{}, 'stop']]
    } else {
      frames = [[{ role: 'assistant', content: '子任务回答' }, null], [{}, 'stop']]
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of frames) response.write('data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', model: selection.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    response.end('data: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({
    providers: { [selection.provider]: {
      baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: 'test-key', api: 'openai-completions',
      models: [{ id: selection.model }],
    } },
  }))
  const options = { dataDir: join(directory, 'state'), agentDir }
  let runtime = createPiRuntime(options)
  let team = createPiTeam(runtime)
  const tools = new Map()
  const register = () => {
    team.registerTools({ register: (tool) => tools.set(tool.name, tool) })
    runtime.setTools((agent) => [...tools.values()].map((tool) => ({
      ...tool, label: tool.name,
      async execute(_callId, args, signal) {
        const result = await tool.execute(args, { agent, signal })
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result }
      },
    })))
  }
  register()
  t.after(async () => {
    team.dispose()
    await runtime.dispose()
    provider.closeAllConnections()
    await new Promise((resolve) => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })

  const { agent: lead } = await runtime.create({ meta: { cwd: project }, agentOptions: selection })
  const { agent: outsider } = await runtime.create({ meta: { cwd: project }, agentOptions: selection })
  const leadId = lead.session.id
  const send = (agent, content) => runtime.prompt({ sessionId: agent.session.id, requestId: randomUUID(),
    mode: 'queue', content: [{ type: 'text', text: content }] })
  await send(lead, '委派给团队')
  const events = await until(() => runtime.observe(leadId).events, (events) => events.some((event) =>
    event.type === 'assistant/message' && JSON.stringify(event.data).includes('已汇总子任务回答')) && lead.status === 'idle')
  const [child] = team.subagents.listDescendants(leadId)
  assert.deepEqual(child, { id: child.id, parentId: leadId, label: 'reviewer', mode: 'continuable', kind: 'child' })
  assert.equal(team.isOwnedBy(child.id, lead), true)
  assert.equal(team.isOwnedBy(child.id, outsider), false)
  assert.deepEqual(team.subagents.listDescendants(outsider.session.id), [])
  assert.equal(runtime.policy(runtime.get(child.id).session).mode, 'read-only')
  assert.equal(requests.filter((message) => message.role === 'user').length, 2)
  assert.ok(events.some((event) => event.type === 'tool-workflow/run-end' && event.data.stopReason === 'completed'))
  assert.ok(events.some((event) => event.type === 'tool-workflow/agent-end' && event.data.childId === child.id && event.data.outcome === 'completed'))
  await assert.rejects(async () => tools.get('send_message').execute({ agent_id: child.id, message: '越界消息' }, { agent: outsider }),
    /目标不是当前团队/)
  await assert.rejects(async () => tools.get('interrupt_agent').execute({ agent_id: child.id }, { agent: outsider }), /目标不是当前团队/)
  const noProgress = await tools.get('wait_agent').execute({}, { agent: lead })
  assert.equal(noProgress.noProgress.reason, 'no-active-peer')
  assert.equal(noProgress.results[0].id, child.id)
  const task = await tools.get('team_task_create').execute({ subject: '独立测试', description: '核对输出', write_scopes: ['src'] }, { agent: lead })
  const dependent = await tools.get('team_task_create').execute({
    subject: '集成验收', description: '复查差异', blocked_by: [task.id], write_scopes: ['src/util.ts'],
  }, { agent: lead })
  assert.equal(dependent.ready, false)
  await assert.rejects(tools.get('team_task_update').execute({
    task_id: task.id, expected_revision: task.revision, action: 'set_dependencies', blocked_by: [dependent.id],
  }, { agent: lead }), /不能成环/)
  const assigned = await tools.get('team_task_update').execute({
    task_id: task.id, expected_revision: task.revision, action: 'reassign', owner: 'reviewer',
  }, { agent: lead })
  assert.equal(assigned.owner, child.id)
  assert.equal(assigned.ownerName, 'reviewer')
  await assert.rejects(tools.get('team_task_update').execute({
    task_id: task.id, expected_revision: task.revision, action: 'complete',
  }, { agent: runtime.get(child.id) }), /最新修订/)
  const dependencyState = tools.get('team_task_get').execute({ task_id: dependent.id }, { agent: lead })
  assert.equal(dependencyState.writeScopeWarnings.length, 1)
  const completed = await tools.get('team_task_update').execute({
    task_id: task.id, expected_revision: assigned.revision, action: 'complete',
  }, { agent: runtime.get(child.id) })
  assert.equal(completed.status, 'completed')
  assert.equal(tools.get('team_task_get').execute({ task_id: dependent.id }, { agent: lead }).ready, true)
  assert.equal(runtime.observe(leadId).events.find((event) => event.type === 'qask:team/task').data.task.status, 'pending')

  team.dispose()
  await runtime.dispose()
  runtime = createPiRuntime(options)
  team = createPiTeam(runtime)
  register()
  const { agent: resumed } = await runtime.resolveAgent(leadId)
  assert.deepEqual(team.subagents.listDescendants(leadId), [child])
  assert.equal(team.isOwnedBy(child.id, resumed), true)
  assert.deepEqual(tools.get('team_task_list').execute({ status: 'completed' }, { agent: resumed }).tasks, [completed])
})

test('a prepared worktree supports native Pi team input and requires approval for child writes', {
  skip: !await probeWorkspaceSandbox(), timeout: 20000,
}, async (t) => {
  const directory = await mkdtemp(join(homedir(), '.qask-team-test-'))
  const cwd = join(directory, 'project')
  const agentDir = join(directory, 'agent')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
  git('init', '-q')
  await writeFile(join(cwd, 'README.md'), 'source only\n')
  git('add', 'README.md')
  git('-c', 'user.name=Qask Test', '-c', 'user.email=qask@example.invalid', 'commit', '-qm', 'fixture')
  const sourceHead = git('rev-parse', 'HEAD').toString()
  const model = { provider: 'team-sandbox-fixture', model: 'fixture' }
  let providerCalls = 0
  const provider = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages } = JSON.parse(Buffer.concat(chunks).toString())
    providerCalls += 1
    const last = messages.at(-1)
    const prompt = JSON.stringify(last.content)
    let deltas
    if (last.role === 'user' && prompt.includes('按刚才采用的方案')) {
      deltas = toolCall('spawn_teammate', { name: 'implementer', description: '落实方案', prompt: '写入已采用方案' })
    } else if (last.role === 'user' && prompt.includes('写入已采用方案')) {
      deltas = toolCall('write', { path: 'implementation.txt', content: 'team approved\n' })
    } else if (last.role === 'tool' && last.tool_call_id === 'call_spawn_teammate') {
      deltas = toolCall('wait_agent', { target: 'implementer', timeout_ms: 5000 })
    } else {
      const content = last.tool_call_id === 'call_wait_agent' ? (prompt.includes('实施写入完成') ? '主会话已核对团队结果' : '未收到团队结果') :
        last.tool_call_id === 'call_write' ? '实施写入完成' : '计划：在独立工作树加入一个结果文件。'
      deltas = [[{ role: 'assistant', content }, null], [{}, 'stop']]
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of deltas) response.write('data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', model: model.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    response.end('data: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [model.provider]: {
    baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', api: 'openai-completions',
    apiKey: 'local-test-key', models: [{ id: model.model }],
  } } }))
  const host = await startWorkbench({ dataDir: join(directory, 'state'), agentDir })
  t.after(async () => {
    await host.close()
    provider.closeAllConnections()
    await new Promise((resolve) => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  const page = await (await fetch(host.url)).text()
  const token = page.match(/name="qask-token" content="([^"]+)"/)[1]
  const api = async (path, body = {}) => {
    const reply = await (await fetch(new URL(path, host.url), { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-qask-token': token }, body: JSON.stringify(body) })).json()
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return reply.value
  }
  const core = (method, body) => api('multipane/api/comparison.' + method, body)
  const opened = await core('standalone.open', { cwd, layout: 'single', nativeWorkbench: true,
    requireGitChoice: true, chatOnly: true, clientRequestId: 'team-plan' })
  const readRun = () => core('get', { runId: opened.id })
  const ready = await until(readRun, (run) => run.phase === 'ready' && !!run.routes[0].cwd)
  const [route] = ready.routes
  assert.equal(ready.chatOnly, true)
  assert.equal(route.cwd, ready.sourceCwd)
  assert.equal(ready.mode, 'plan')
  await core('layout.model.select', { sessionId: route.sessionId, selection: model })
  await core('followup', { runId: opened.id, routeIds: [route.id], text: '只提出方案', clientRequestId: 'team-plan-prompt' })
  const planned = await until(readRun, (run) => run.routes[0].result?.status === 'completed')
  const { run: adopted } = await core('select', { runId: opened.id, routeId: route.id, resultId: planned.routes[0].result.id })
  const decisionId = adopted.selection.decisionId ?? adopted.selection.selectedAt
  const beforePrepare = providerCalls
  const { run: prepared } = await core('implementation.prepare', {
    runId: opened.id, routeId: route.id, sessionId: route.sessionId, decisionId,
  })
  const [writableRoute] = prepared.routes
  assert.equal(writableRoute.implementationEnabled, true)
  assert.notEqual(writableRoute.sessionId, route.sessionId)
  assert.notEqual(writableRoute.cwd, route.cwd)
  assert.equal(prepared.selection.sessionId, writableRoute.sessionId)
  assert.equal(writableRoute.dispatches.some((item) => item.purpose === 'implementation'), false)
  const session = (sessionId) => api('api/session/get', { sessionId })
  const beforeInput = await session(writableRoute.sessionId)
  assert.equal(beforeInput.status, 'idle')
  assert.deepEqual(beforeInput.queue, [])
  assert.ok(beforeInput.events.some(({ role, text }) => role === 'assistant' && text.includes('计划：在独立工作树加入一个结果文件。')))
  assert.deepEqual(await api('api/approval/list'), [])
  assert.equal(providerCalls, beforePrepare, 'preparation must not invoke the provider')

  const sent = await api('api/session/send', { sessionId: writableRoute.sessionId, text: '按刚才采用的方案实施' })
  assert.equal(sent.accepted, true)
  const [approval] = await until(() => api('api/approval/list'), (rows) => rows.length === 1)
  assert.notEqual(approval.sessionId, route.sessionId)
  assert.notEqual(approval.sessionId, writableRoute.sessionId)
  assert.equal((await session(approval.sessionId)).teamMember, true)
  const target = join(writableRoute.cwd, 'implementation.txt')
  assert.equal(approval.tool, 'write')
  assert.equal(approval.cwd, writableRoute.cwd)
  assert.equal(approval.target, target)
  await assert.rejects(readFile(target), { code: 'ENOENT' })
  assert.equal(await api('api/approval/decide', { id: approval.id, approved: true }), true)
  await until(() => session(writableRoute.sessionId), (state) => state.status === 'idle' && state.events.some(
    ({ role, text }) => role === 'assistant' && text.includes('主会话已核对团队结果')))
  assert.equal(await readFile(target, 'utf8'), 'team approved\n')
  await assert.rejects(readFile(join(cwd, 'implementation.txt')), { code: 'ENOENT' })
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'source only\n')
  assert.equal(git('rev-parse', 'HEAD').toString(), sourceHead)
  assert.equal(git('status', '--porcelain').toString(), '')
})

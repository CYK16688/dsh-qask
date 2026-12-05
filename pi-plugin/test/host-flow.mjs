import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startWorkbench } from '../dist/server.mjs'

async function until(get, ready) {
  let result
  for (let attempt = 0; attempt < 100; attempt += 1) {
    result = await get()
    if (ready(result)) return result
    await delay(40)
  }
  assert.fail('Workbench did not reach the expected state: ' + JSON.stringify(result))
}

test('packaged host opens a layout, remembers its models and restores a broadcast workbench', async (t) => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'qask-host-flow-')))
  const cwd = join(tmp, 'project')
  const agentDir = join(tmp, 'agent')
  const dataDir = join(tmp, 'workbench')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const model = { provider: 'qask-fixture', model: 'fixture' }
  const calls = []
  const providerServer = createServer(async (request, response) => {
    const chunks = []
    for await (const part of request) chunks.push(part)
    const call = JSON.parse(Buffer.concat(chunks).toString())
    calls.push(call)
    const last = call.messages.at(-1)
    const tool = last.role === 'user' && JSON.stringify(last.content).includes('请外援工具测试')
    const deltas = tool ? [[{ role: 'assistant', tool_calls: [{
      index: 0, id: 'call_qask_fixture', type: 'function', function: {
        name: 'start_comparison', arguments: JSON.stringify({ question: '独立核对这一轮', presetId: 'test-preset' }),
      },
    }] }, null], [{}, 'tool_calls']] : [[{ role: 'assistant', content: '独立回复' }, null], [{}, 'stop']]
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of deltas) {
      response.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: model.model,
        choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    }
    response.end('data: [DONE]\n\n')
  })
  providerServer.listen(0, '127.0.0.1')
  await once(providerServer, 'listening')
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({
    providers: { 'qask-fixture': {
      baseUrl: 'http://127.0.0.1:' + providerServer.address().port + '/v1',
      api: 'openai-completions',
      apiKey: 'test-key',
      models: [{ id: 'fixture', name: 'Fixture', contextWindow: 8192, maxTokens: 1024 }],
    } },
  }))
  const options = { dataDir, agentDir }
  let host = await startWorkbench(options)
  t.after(async () => {
    await host?.close()
    providerServer.closeAllConnections()
    await new Promise((resolve) => providerServer.close(resolve))
    await rm(tmp, { recursive: true, force: true })
  })

  async function client() {
    const html = await (await fetch(host.url)).text()
    const token = html.match(/name="qask-token" content="([^"]+)"/)?.[1]
    assert.ok(token)
    const post = (path, data = {}) => fetch(new URL(path, host.url), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-qask-token': token }, body: JSON.stringify(data),
    })
    const api = async (path, data) => {
      const reply = await (await post(path, data)).json()
      assert.equal(reply.ok, true, JSON.stringify(reply))
      return reply.value
    }
    return { api, post }
  }
  const initialClient = await client()
  let api = initialClient.api
  assert.deepEqual(await api('api/models'), [{ ...model, name: 'Fixture' }])
  for (const endpoint of [
    'comparison.workbench.window.add',
    'comparison.task.adoption.cleanup.preview',
    'comparison.task.adoption.cleanup.confirm',
    'comparison.implement',
  ]) {
    const response = await initialClient.post('multipane/api/' + endpoint)
    const reply = await response.json()
    assert.equal(response.status, 404, endpoint)
    assert.equal(reply.ok, false, endpoint)
    assert.equal(reply.error?.code, 'not-found', endpoint)
  }
  let core = (method, data) => api('multipane/api/comparison.' + method, data)
  const opened = await core('standalone.open', { cwd, layout: 'dual', nativeWorkbench: true, clientRequestId: 'test-layout' })
  const run = await until(() => core('get', { runId: opened.id }), (run) => run.phase === 'ready' && run.routes.every(({ cwd }) => cwd))
  assert.equal(run.routes.length, 2)
  for (const route of run.routes) await core('layout.model.select', { sessionId: route.sessionId, selection: model })
  assert.deepEqual((await core('settings.get')).layoutModels.dual, [model, model])
  await core('followup', { runId: run.id, text: '各自回答', mode: 'queue', clientRequestId: 'test-broadcast',
    routeIds: run.routes.map(({ id }) => id) })
  const finished = await until(() => core('get', { runId: run.id }),
    (run) => run.routes.every((route) => route.result?.replies.includes('独立回复')))
  assert.equal(calls.length, 2)
  await core('workbench.rename', { runId: run.id, title: '双窗格恢复验证' })
  await host.close()
  host = await startWorkbench(options)
  api = (await client()).api
  const [group] = await core('workbenches', { cwd })
  assert.equal(group.title, '双窗格恢复验证')
  assert.deepEqual(group.members.map((item) => item.sessionId), run.routes.map((route) => route.sessionId))
  const restored = await core('get', { runId: run.id })
  assert.deepEqual(restored.routes.map((route) => route.result.id), finished.routes.map((route) => route.result.id))

  const archived = await core('workbench.archive', {runId: run.id})
  assert.ok(archived.archivedAt)
  assert.equal((await core('workbenches', {cwd, archiveFilter: 'active'})).length, 0)
  assert.deepEqual((await core('workbenches', {cwd, archiveFilter: 'archived'})).map(group => group.id), [run.id])
  const managed = group.members.filter(member => member.createdByWorkbench)
  assert.ok(managed.length > 0)
  for (const {sessionId} of managed) assert.equal((await api('api/session/get', {sessionId})).archived, true)
  await core('workbench.unarchive', {runId: run.id, archivedAt: archived.archivedAt})
  for (const {sessionId} of managed) assert.equal((await api('api/session/get', {sessionId})).archived, false)
  assert.deepEqual(await core('workbench.dissolve', {runId: run.id}), {dissolved: true})
  for (const {sessionId} of group.members) {
    assert.match(JSON.stringify((await api('api/session/get', {sessionId})).events), /独立回复/)
  }

  const settings = await core('settings.get')
  await core('settings.save', { settings: { ...settings, defaultPresetId: '', standalonePresetId: '', taskPresetId: 'test-preset',
    presets: [{ id: 'test-preset', name: '外援', mode: 'plan', slots: [{ title: '独立核对', model, instruction: '' }] }] } })
  const source = await api('api/session/create', {cwd})
  const sourceSessionId = source.sessionId
  assert.ok(sourceSessionId)
  await api('api/session/model', {sessionId: sourceSessionId, selection: model})
  const accepted = await api('api/session/send', { sessionId: sourceSessionId, text: '请外援工具测试' })
  assert.equal(accepted.accepted, true)
  const {run: choosingLayout} = await until(() => core('notifications', {sourceSessionId}),
    (notice) => notice.run?.phase === 'waiting_layout')
  assert.equal(choosingLayout.routes[0].sessionId, sourceSessionId)
  assert.ok(choosingLayout.routes.slice(1).every(route => !route.cwd))
  await core('confirmLayout', {runId: choosingLayout.id, layout: 'dual'})
  const { run: waiting } = await until(() => core('notifications', { sourceSessionId }), (notice) => notice.run?.gitSetupRequired === true)
  assert.equal(waiting.routes[0].sessionId, sourceSessionId)
  assert.equal(waiting.routes[1].cwd, undefined, 'the candidate must not receive the request before Git confirmation')
  await core('git.launch', {runId: waiting.id, chatOnly: true})
  const comparison = await until(() => core('get', { runId: waiting.id }),
    (run) => run.routes.some((route) => route.sessionId !== sourceSessionId && route.result?.replies.includes('独立回复')))
  assert.equal(comparison.sourceSessionId, sourceSessionId)
  assert.equal(comparison.routes[0].sessionId, sourceSessionId)
  assert.equal(comparison.trigger, 'tool')
  const selected = comparison.routes.find(route => route.sessionId !== sourceSessionId)
  const adoption = {runId: comparison.id, routeId: selected.id, resultId: selected.result.id}
  const beforeAdoption = calls.length
  const preview = await core('task.adoption.preview', adoption)
  assert.equal(preview.canApply, true, preview.reason)
  const adopted = await core('task.adoption.confirm', {...adoption, fingerprint: preview.fingerprint})
  assert.equal(adopted.confirmed, true, adopted.reason)
  assert.equal(adopted.sessionId, sourceSessionId)
  assert.equal(adopted.run.selection.routeId, 'mainline')
  await delay(100)
  assert.equal(calls.length, beforeAdoption, 'adoption must not invoke the provider')
  const recorded = JSON.parse(await readFile(join(dataDir, 'sessions', sourceSessionId + '.json'), 'utf8'))
  const records = recorded.events.filter(event => event.type === 'plugin:dsh-multipane/adoption-context')
  assert.equal(records.length, 1)
  assert.ok(records[0].data.text.includes('独立回复'))
  // Restart removes all provider registrations and live agents. Rehydrating
  // the record must still supply it to the next native Pi SDK turn.
  await host.close()
  host = await startWorkbench(options)
  api = (await client()).api
  await api('api/session/send', {sessionId: sourceSessionId, text: '根据刚才采纳的结果继续解释，不执行工具'})
  await until(() => api('api/session/get', {sessionId: sourceSessionId}), session => session.status === 'idle')
  assert.equal(calls.length, beforeAdoption + 1)
  const nextContext = calls.at(-1).messages.filter(message => message.role === 'system')
    .map(message => typeof message.content === 'string' ? message.content : message.content.map(part => part.text ?? '').join('\n')).join('\n')
  assert.ok(nextContext.includes(JSON.stringify({requestId: records[0].data.requestId,
    cwd: records[0].data.cwd, result: records[0].data.text})),
    'the real Pi SDK request must include the persisted adopted context: ' + nextContext)

  await t.test('two Git rounds keep each Pi conversation, resume after restart and accept a different window', async () => {
    const project = join(tmp, 'git-project')
    await mkdir(project)
    const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {encoding: 'utf8', stdio: 'pipe'}).trim()
    git(project, 'init', '-q', '-b', 'main')
    git(project, 'config', 'user.name', 'Qask Test')
    git(project, 'config', 'user.email', 'qask@example.invalid')
    await writeFile(join(project, 'base.txt'), 'initial\n')
    git(project, 'add', 'base.txt')
    git(project, 'commit', '-qm', 'initial')
    await core('settings.save', {settings:{...await core('settings.get', {}), stopOthersOnSelect:true}})
    const opened = await core('standalone.open', {cwd: project, layout: 'dual', nativeWorkbench: true,
      requireGitChoice: true, clientRequestId: 'git-rounds'})
    const get = () => core('get', {runId: opened.id})
    const ready = await until(get, run => run.phase === 'ready' && run.routes.every(route => route.cwd))
    const prompts = ['独立的甲窗口记忆', '独立的乙窗口记忆']
    for (const [i, route] of ready.routes.entries()) {
      assert.notEqual(route.cwd, project)
      const filename = 'round-' + i + '.txt'
      await writeFile(join(route.cwd, filename), prompts[i])
      git(route.cwd, 'add', filename)
      git(route.cwd, 'commit', '-qm', filename)
      await core('layout.model.select', {sessionId: route.sessionId, selection: model})
      await core('followup', {runId: opened.id, routeIds: [route.id], text: prompts[i], mode: 'queue', clientRequestId: filename})
    }
    const first = await until(get, run => run.routes.every(route => route.result?.replies.includes('独立回复')))
    const select = (route, expectedDecisionId) => ({runId: opened.id, routeId: route.id, resultId: route.result.id,
      continueCurrent: true, expectedDecisionId})
    const [a, b] = first.routes
    const pendingRequest = {runId:opened.id, routeIds:[b.id], text:'留给窗口乙的待发追问', clientRequestId:'pending-before-adoption'}
    const reserved = await core('followup.reserve', pendingRequest)
    assert.equal(reserved.routes[1].dispatches.at(-1).phase, 'not-sent')
    const firstDecision = (await core('select', select(a, null))).run.selection.decisionId
    const afterAdoption = await get()
    assert.equal(afterAdoption.routes[1].dispatches.find(item => item.broadcastId === pendingRequest.clientRequestId)?.phase,
      'not-sent', 'legacy cancellation settings must not cancel another Pi window when adopting')
    const stale = await (await (await client()).post('multipane/api/comparison.select', select(b, firstDecision))).json()
    assert.equal(stale.error?.code, 'comparison-old-result')
    const round = {runId: opened.id, decisionId: firstDecision}
    assert.equal((await core('round.progress', round)).readyCount, 0)
    const prepared = await core('round.prepare', round)
    const chosenHead = git(a.cwd, 'rev-parse', 'HEAD')
    assert.equal(prepared.adoptionRound.baseCommit, chosenHead)
    assert.equal(prepared.adoptionRound.ready, true)
    for (const [i, route] of prepared.routes.entries()) {
      assert.notEqual(route.cwd, first.routes[i].cwd)
      assert.notEqual(route.sessionId, first.routes[i].sessionId)
      assert.equal(git(route.cwd, 'rev-parse', 'HEAD'), chosenHead)
      assert.equal(git(route.cwd, 'ls-files', 'round-1.txt'), '')
      assert.match(JSON.stringify((await api('api/session/get', {sessionId: route.sessionId})).events), new RegExp(prompts[i]))
    }
    assert.notEqual(prepared.routes[0].branch, prepared.routes[1].branch)
    assert.equal(git(b.cwd, 'ls-files', 'round-1.txt'), 'round-1.txt')
    const worktrees = git(project, 'worktree', 'list', '--porcelain')
    await host.close()
    host = await startWorkbench(options)
    api = (await client()).api
    assert.deepEqual((await core('round.prepare', round)).adoptionRound, prepared.adoptionRound)
    assert.equal((await core('round.progress', round)).readyCount, 2)
    assert.equal(git(project, 'worktree', 'list', '--porcelain'), worktrees)
    const nextPrompt = '按各自窗口讨论过的内容继续'
    const before = calls.length
    await core('followup', {runId: opened.id, roundDecisionId: firstDecision, routeIds: prepared.adoptionRound.routeIds,
      text: nextPrompt, mode: 'queue', clientRequestId: 'second-round-question'})
    const second = await until(get, run => run.routes.every((route, i) => route.result?.replies.includes('独立回复') &&
      route.result.id !== first.routes[i].result.id))
    const requests = calls.slice(before).map(call => JSON.stringify(call.messages.filter(row => row.role === 'user')))
    assert.equal(requests.length, 2)
    for (const [i, prompt] of prompts.entries()) {
      assert.ok(requests.some(request => request.includes(nextPrompt) && request.includes(prompt) && !request.includes(prompts[1 - i])),
        'the real Pi SDK should receive just this window’s prior conversation')
    }
    const alternatives = await core('adoption.cleanup.preview', {runId: opened.id, routeId: b.id})
    assert.equal(alternatives.items.find(item => item.path === second.routes[0].cwd)?.canRemove, false,
      'the previously selected conversation remains protected until the new decision is recorded')
    const switched = (await core('select', select(second.routes[1], firstDecision))).run
    assert.notEqual(switched.selection.decisionId, firstDecision)
    assert.equal(switched.selection.routeId, b.id)
    assert.equal(switched.selectionHistory.at(-1).decisionId, firstDecision)
    const scope = {runId: opened.id, routeId: b.id, decisionId: switched.selection.decisionId}
    const rechecked = await core('adoption.cleanup.preview', {...scope, routeIds: [a.id]})
    const other = rechecked.items.find(item => item.routeId === a.id && item.path === second.routes[0].cwd)
    assert.equal(other?.canRemove, true, other?.reason)
    const cleaned = await core('adoption.cleanup.apply', {...scope, recheck: true,
      items: [{routeId: a.id, fingerprint: other.fingerprint}]})
    assert.equal(cleaned.results[0].directoryRemoved, true, cleaned.results[0].reason)
    assert.ok(!cleaned.results[0].branchDeleted)
    assert.equal(git(project, 'rev-parse', 'refs/heads/' + other.branch), chosenHead)
  })
})

test('Pi lists the original project of workbench sessions and keeps ordinary linked checkout projects', async (t) => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'qask-pi-projects-')))
  let host
  t.after(async () => {
    await host?.close()
    await rm(tmp, { recursive: true, force: true })
  })
  const cwd = join(tmp, 'project')
  const agentDir = join(tmp, 'agent')
  const dataDir = join(tmp, 'workbench')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
  git('init', '-q')
  await writeFile(join(cwd, 'README.md'), 'project\n')
  git('add', 'README.md')
  git('-c', 'user.name=Qask Test', '-c', 'user.email=qask@example.invalid', 'commit', '-qm', 'fixture')
  const [candidatePath, manualPath] = ['candidate', 'manual'].map(branch => {
    const path = join(tmp, branch)
    git('worktree', 'add', '-qb', branch, path)
    return path
  })
  const options = { dataDir, agentDir }
  let token
  async function start() {
    host = await startWorkbench(options)
    token = (await (await fetch(host.url)).text()).match(/name="qask-token" content="([^"]+)"/)?.[1]
    assert.ok(token)
  }
  async function api(path, payload = {}) {
    const response = await fetch(new URL(path, host.url), { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-qask-token': token }, body: JSON.stringify(payload) })
    const reply = await response.json()
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return reply.value
  }
  const core = (name, payload) => api('multipane/api/comparison.' + name, payload)
  const projectPaths = async () => (await core('projects')).map(project => project.path).sort()
  await start()
  const manual = await api('api/session/create', { cwd: manualPath })
  assert.deepEqual(await projectPaths(), [manualPath])
  const opened = await core('standalone.open', { cwd, layout: 'dual', nativeWorkbench: true, mode: 'plan', clientRequestId: 'project-list' })
  const run = await until(() => core('get', { runId: opened.id }), result => result.phase === 'ready')
  assert.equal(run.routes[0].cwd, cwd)
  assert.notEqual(run.routes[1].cwd, cwd)
  const moved = await core('worktree.set', { runId: run.id, routeId: run.routes[0].id,
    workspace: { mode: 'existing', path: candidatePath } })
  assert.equal(moved.routes[0].cwd, candidatePath)
  assert.notEqual(moved.routes[0].sessionId, run.routes[0].sessionId)
  assert.deepEqual(await projectPaths(), [manualPath, cwd])

  const sourceSessionId = moved.routes[0].sessionId
  const nested = await core('start', { sourceSessionId, nativeWorkbench: true, mode: 'plan', question: '',
    windowCount: 2, startFrom: 'latest-completed', clientRequestId: 'nested-project-list' })
  const nestedRun = await until(() => core('get', { runId: nested.id }), result => result.phase === 'ready')
  const nestedCandidate = nestedRun.routes.find(route => route.id !== 'mainline')
  assert.ok(nestedCandidate?.cwd)
  assert.equal(nestedRun.sourceCwd, candidatePath)
  assert.deepEqual(await projectPaths(), [manualPath, cwd])

  await host.close()
  host = undefined
  await start()
  assert.deepEqual(await projectPaths(), [manualPath, cwd])
  const prepare = sessionId => core('standalone.prepare', { contextSessionId: sessionId, layoutManaged: true, nativeWorkbench: true })
  assert.equal((await prepare(sourceSessionId)).source.cwd, cwd, 'the candidate reopens its original project after a restart')
  assert.equal((await prepare(nestedCandidate.sessionId)).source.cwd, cwd, 'a nested window follows the original project')
  assert.equal((await prepare(manual.sessionId)).source.cwd, manualPath, 'a user-owned linked checkout remains its own project')

  const workbenchSessions = (await api('api/sessions')).filter(session => session.id !== manual.sessionId)
  await host.close()
  host = undefined
  for (const { id } of workbenchSessions) {
    const path = join(dataDir, 'sessions', id + '.json')
    const session = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...session, archived: true }))
  }
  await start()
  assert.deepEqual(await projectPaths(), [manualPath], 'archived workbench sessions do not keep a project in the list')
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { startWorkbench } from '../dist/server.mjs'

test('Pi reviews the current checkout and suggests only its explicit file and skill references', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-review-catalogs-')))
  const cwd = join(root, 'checkout')
  const agentDir = join(root, 'agent')
  const outside = join(root, 'outside')
  await Promise.all([mkdir(cwd), mkdir(agentDir), mkdir(outside)])
  const model = { provider: 'fixture', model: 'fixture' }
  const transcript = []
  const provider = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    transcript.push(JSON.parse(Buffer.concat(chunks).toString()))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: model.model,
      choices: [{ index: 0, delta: { role: 'assistant', content: '查看完成' }, finish_reason: 'stop' }],
    }) + '\n\ndata: [DONE]\n\n')
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  let host
  t.after(async () => {
    await host?.close()
    provider.closeAllConnections()
    await new Promise(resolve => provider.close(resolve))
    await rm(root, { force: true, recursive: true })
  })
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({
    providers: { [model.provider]: {
      baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', api: 'openai-completions',
      apiKey: 'test-fixture', models: [{ id: model.model, name: 'Fixture', contextWindow: 8192, maxTokens: 1024 }],
    } },
  }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-b', 'main')
  await writeFile(join(cwd, 'tracked.txt'), 'initial\n')
  await writeFile(join(cwd, '.gitattributes'), 'tracked.txt filter=fixture\n')
  git('add', '.')
  git('-c', 'user.name=Qask Test', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'initial')
  await writeFile(join(cwd, 'tracked.txt'), 'staged change\n')
  git('add', 'tracked.txt')
  await writeFile(join(cwd, 'tracked.txt'), 'unstaged change\n')
  const marker = join(root, 'filter-ran')
  git('config', 'filter.fixture.clean', 'touch ' + JSON.stringify(marker) + ' && cat')
  const index = await readFile(join(cwd, '.git', 'index'))
  const nested = join(cwd, 'docs with spaces')
  await mkdir(nested)
  await writeFile(join(nested, 'guide.md'), 'new guide\n')
  await writeFile(join(outside, 'hidden.md'), 'outside checkout\n')
  await symlink(outside, join(cwd, 'outside-link'))
  const skillDir = join(agentDir, 'skills', 'check-work')
  await mkdir(skillDir, { recursive: true })
  const skillPath = join(skillDir, 'SKILL.md')
  await writeFile(skillPath, '---\nname: check-work\ndescription: Verify work\n---\nfixture skill body\n')

  host = await startWorkbench({ dataDir: join(root, 'workbench'), agentDir })
  const token = (await (await fetch(host.url)).text()).match(/name="qask-token" content="([^"]+)"/)[1]
  const post = (path, body, auth = token) => fetch(new URL(path, host.url), { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-qask-token': auth }, body: JSON.stringify(body) })
  const value = async (path, body) => {
    const reply = await (await post(path, body)).json()
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return reply.value
  }
  const { sessionId } = await value('api/session/create', { cwd })
  for (const path of ['api/session/changes', 'api/session/files', 'api/session/skills']) {
    assert.equal((await post(path, { sessionId, query: '' }, 'invalid')).status, 403)
  }
  const change = await value('api/session/changes', { sessionId, cwd: outside })
  assert.equal(change.cwd, cwd)
  assert.equal(change.branch, 'main')
  assert.deepEqual(change.files.find(file => file.path === 'tracked.txt'), { path: 'tracked.txt',
    staged: true, unstaged: true, untracked: false, conflict: false })
  assert.match(change.patches.find(patch => patch.kind === 'staged').text, /\+staged change/)
  assert.match(change.patches.find(patch => patch.kind === 'unstaged').text, /\+unstaged change/)
  assert.match(change.patches.find(patch => patch.kind === 'untracked').text, /\+new guide/)
  assert.equal(change.patches.some(patch => patch.text.includes('outside checkout')), false)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  await assert.rejects(readFile(marker), { code: 'ENOENT' })
  const { sessionId: nestedId } = await value('api/session/create', { cwd: nested })
  assert.deepEqual((await value('api/session/changes', { sessionId: nestedId })).files.map(row => row.path),
    ['docs with spaces/guide.md'])
  assert.deepEqual(await value('api/session/files', { sessionId, query: 'guide' }),
    [{ kind: 'file', path: 'docs with spaces/guide.md' }])
  assert.deepEqual(await value('api/session/files', { sessionId, query: 'docs with spaces/gu' }),
    [{ kind: 'file', path: 'docs with spaces/guide.md' }])
  for (const query of ['../outside', 'outside-link/', '.git/', outside]) {
    assert.deepEqual(await value('api/session/files', { sessionId, query }), [])
  }

  assert.deepEqual(await value('api/session/skills', { sessionId, query: 'check' }),
    { skills: [{ name: 'check-work', description: 'Verify work' }] })
  await value('api/session/model', { sessionId, selection: model })
  await value('api/session/send', { sessionId, text: '/skill:check-work 核对 @"docs with spaces/guide.md"' })
  const waitFor = async (condition, message) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await condition()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.fail(message)
  }
  await waitFor(() => transcript.length > 0, 'Pi model did not receive explicitly referenced skill')
  const modelInput = JSON.stringify(transcript[0].messages.findLast(item => item.role === 'user'))
  assert.ok(modelInput.includes(JSON.stringify(skillPath).slice(1, -1)))
  assert.ok(modelInput.includes('/skill:check-work'))
  assert.equal(modelInput.includes('fixture skill body'), false)
  assert.equal(modelInput.includes('new guide'), false)
  await waitFor(async () => (await value('api/session/get', { sessionId })).status === 'idle', 'Pi session stayed busy')

  const sends = []
  const liveId = await host.attachLiveSession({
    id: 'skill-source', cwd, title: 'Live fixture', history: [], initialEvents: [], selection: model,
    models: () => [{ ...model, name: 'Fixture' }],
    skills: () => [{ name: 'live-skill', path: skillPath, description: 'Live metadata' }],
    isIdle: () => true, hasPending: () => false, send: text => { sends.push(text) }, subscribe: () => () => {},
  })
  assert.deepEqual(await value('api/session/skills', { sessionId: liveId, query: '' }),
    { skills: [{ name: 'live-skill', description: 'Live metadata' }] })
  await value('api/session/send', { sessionId: liveId, text: '/skill:live-skill 用于核对' })
  assert.ok(sends.at(-1)?.includes(skillPath))
  await host.detachLiveSession(liveId)
  assert.deepEqual(await value('api/session/skills', { sessionId: liveId, query: '' }), { skills: [] })
})

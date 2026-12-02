import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { startWorkbench } from '../dist/server.mjs'
import { createPiRuntime } from '../src/pi-runtime.ts'
import { createPiSessionDeletion } from '../src/pi-session-deletion.ts'

async function fixture(t) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'qask-pi-deletion-')))
  const cwd = join(tmp, 'project')
  const agentDir = join(tmp, 'agent')
  const dataDir = join(tmp, 'workbench')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const cleanups = []
  t.after(async () => {
    try { for (const cleanup of cleanups.reverse()) await cleanup() }
    finally { await rm(tmp, { recursive: true, force: true }) }
  })
  const sessions = join(dataDir, 'sessions')
  const sessionFile = id => join(sessions, id + '.json')
  const options = { dataDir, agentDir }
  return { tmp, cwd, options, sessions, sessionFile, cleanup: callback => cleanups.push(callback) }
}

async function client(host) {
  const index = await (await fetch(host.url)).text()
  const token = index.match(/name="qask-token" content="([^"]+)"/)?.[1]
  assert.ok(token)
  async function post(path, body = {}) {
    const response = await fetch(new URL(path, host.url), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-qask-token': token }, body: JSON.stringify(body),
    })
    return { status: response.status, ...(await response.json()) }
  }
  async function api(path, body) {
    const response = await post(path, body)
    assert.equal(response.ok, true, JSON.stringify(response))
    return response.value
  }
  const compare = (method, body) => api('multipane/api/' + method, body)
  const preview = sessionId => compare('native.session.delete.preview', { sessionId })
  const remove = (sessionId, token) => compare('native.session.delete', { sessionId, token })
  return { api, post, compare, preview, remove }
}

function makeSdkLog(cwd, sessionDir, text) {
  const manager = SessionManager.create(cwd, sessionDir)
  const message = { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }
  manager.appendMessage(message)
  return { id: manager.getSessionId(), path: manager.getSessionFile(), message }
}

test('confirmed Pi deletion removes Qask records and the owned SDK log, preserving workspace files', async t => {
  const { cwd, options, sessionFile, sessions, cleanup } = await fixture(t)
  const host = await startWorkbench(options)
  cleanup(() => host.close())
  const { api, post, preview, remove } = await client(host)
  const { sessionId } = await api('api/session/create', { cwd })
  const storedFile = sessionFile(sessionId)
  const ownLog = makeSdkLog(cwd, sessions, 'Qask conversation')
  const managedFile = join(cwd, 'keep.txt')
  await writeFile(managedFile, 'keep worktree contents')
  const saved = JSON.parse(await readFile(storedFile))
  await writeFile(storedFile, JSON.stringify({ ...saved, nativeFile: ownLog.path, title: '准备删除' }))

  const first = await preview(sessionId)
  assert.equal(first.title, '准备删除')
  assert.equal(first.requiresRestart, false)
  assert.ok(first.directories.includes(cwd))
  const unauthorized = await post('multipane/api/native.session.delete', { sessionId, token: 'not-confirmed' })
  assert.equal(unauthorized.error.code, 'stale')
  await writeFile(storedFile, JSON.stringify({ ...saved, nativeFile: ownLog.path, title: '预检后改名' }))
  const stale = await post('multipane/api/native.session.delete', { sessionId, token: first.token })
  assert.equal(stale.error.code, 'stale')
  assert.match(await readFile(ownLog.path, 'utf8'), /Qask conversation/)

  const approved = await preview(sessionId)
  assert.deepEqual(await remove(sessionId, approved.token), { status: 'removed' })
  assert.ok(!(await api('api/sessions')).some(({ id }) => id === sessionId))
  await assert.rejects(readFile(storedFile), { code: 'ENOENT' })
  await assert.rejects(readFile(ownLog.path), { code: 'ENOENT' })
  assert.equal(await readFile(managedFile, 'utf8'), 'keep worktree contents')
})

test('Pi terminal mirrors are blocked while connected; mirror and import deletion preserve the terminal log', async t => {
  const { tmp, cwd, options, sessionFile, cleanup } = await fixture(t)
  const host = await startWorkbench(options)
  cleanup(() => host.close())
  const peer = await startWorkbench(options)
  cleanup(() => peer.close())
  const { post, preview, remove } = await client(host)
  const peerClient = await client(peer)
  const nativeDir = join(tmp, 'terminal')
  await mkdir(nativeDir)
  const terminal = makeSdkLog(cwd, nativeDir, 'original Pi terminal conversation')
  const original = await readFile(terminal.path, 'utf8')
  const source = {
    id: terminal.id, cwd, title: 'terminal session', history: [terminal.message], initialEvents: [],
    isIdle: () => true, hasPending: () => false, subscribe: () => () => {},
  }
  const mirrored = await host.attachLiveSession(source)
  const imported = await host.importSession(terminal.path, cwd)
  for (const request of [post, peerClient.post]) {
    const blocked = await request('multipane/api/native.session.delete.preview', { sessionId: mirrored })
    assert.equal(blocked.error.code, 'busy')
    assert.match(blocked.error.message, /连接/)
  }
  await remove(imported, (await preview(imported)).token)
  await assert.rejects(readFile(sessionFile(imported)), { code: 'ENOENT' })
  assert.equal(await readFile(terminal.path, 'utf8'), original)
  await host.detachLiveSession(mirrored)
  await remove(mirrored, (await preview(mirrored)).token)
  await assert.rejects(readFile(sessionFile(mirrored)), { code: 'ENOENT' })
  assert.equal(await readFile(terminal.path, 'utf8'), original)
})

test('Pi deletion checks queue, approvals, parent ownership, and symlink boundaries', async t => {
  const { tmp, cwd, options, sessionFile, sessions, cleanup } = await fixture(t)
  const runtime = createPiRuntime(options)
  cleanup(() => runtime.dispose())
  const add = async (id, meta = {}) => runtime.create({ sessionId: id, meta: { cwd, ...meta }, agentOptions: {} })
  await add('root')
  await add('child', { parentSession: 'root', origin: 'subagent' })
  await add('external', { parentSession: 'root' })
  const native = createPiSessionDeletion(runtime, id => id === 'child')
  assert.deepEqual(await native.descendants('root', new Map()), [
    { sessionId: 'child', parentSessionId: 'root' },
    { sessionId: 'external', parentSessionId: 'root', external: true },
  ])
  await assert.rejects(native.preview('child'), { code: 'unsupported' })
  await assert.rejects(native.preview('child', { parentSessionId: 'other' }), { code: 'stale' })
  const child = await native.preview('child', { parentSessionId: 'root' })
  assert.match(child.blockedReason, /审批/)
  await assert.rejects(native.remove('child', { parentSessionId: 'root', expectedRevision: child.revision }), { code: 'busy' })

  const root = JSON.parse(await readFile(sessionFile('root')))
  await writeFile(sessionFile('root'), JSON.stringify({ ...root, nextTurn: [{ id: 'queued' }] }))
  assert.match((await native.preview('root')).blockedReason, /待发/)
  assert.throws(() => runtime.archive('root', true), /会话空闲/)
  assert.deepEqual(runtime.activeWorktreeSessions(cwd), ['root'])
  assert.deepEqual(runtime.activeWorktreeSessions(join(tmp, 'another-checkout')), [])
  await writeFile(sessionFile('root'), JSON.stringify({ ...root, title: 'updated by another runtime' }))
  runtime.archive('root', true)
  assert.deepEqual(JSON.parse(await readFile(sessionFile('root'))), { ...root, title: 'updated by another runtime', archived: true })
  const outside = join(tmp, 'original.json')
  await writeFile(outside, JSON.stringify({ ...root, header: { ...root.header, id: 'shortcut' } }))
  await symlink(outside, sessionFile('shortcut'))
  await assert.rejects(native.preview('shortcut'), { code: 'unsupported' })
  const original = makeSdkLog(cwd, tmp, 'private external transcript')
  const linked = join(sessions, basename(original.path))
  await symlink(original.path, linked)
  await writeFile(sessionFile('root'), JSON.stringify({ ...root, nativeFile: linked }))
  await assert.rejects(native.preview('root'), { code: 'unsupported' })
  assert.match(await readFile(original.path, 'utf8'), /private external transcript/)
})

test('Pi deletes a confirmed workbench and owned subtask together, keeping external sessions', async t => {
  const { cwd, options, sessionFile, cleanup } = await fixture(t)
  const host = await startWorkbench(options)
  cleanup(() => host.close())
  const { compare } = await client(host)
  const opened = await compare('comparison.standalone.open', {
    cwd, layout: 'dual', nativeWorkbench: true, clientRequestId: 'delete-layout',
  })
  const body = { runId: opened.id }
  let run = opened
  for (let attempt = 0; attempt < 100 && run.phase !== 'ready'; attempt++) {
    await delay(20)
    run = await compare('comparison.get', body)
  }
  assert.equal(run.phase, 'ready')
  const [root] = run.routes
  const seedRuntime = createPiRuntime(options)
  try {
    await seedRuntime.create({ sessionId: 'owned-child', agentOptions: {},
      meta: { cwd, parentSession: root.sessionId, origin: 'subagent' } })
    await seedRuntime.create({ sessionId: 'external-child', agentOptions: {},
      meta: { cwd, parentSession: root.sessionId } })
  } finally { await seedRuntime.dispose() }
  const approved = await compare('comparison.workbench.delete.preview', body)
  assert.equal(approved.sessionCount, run.routes.length + 1)
  assert.equal(approved.preservedSessionCount, 1)
  assert.deepEqual(await compare('comparison.workbench.delete', { ...body, token: approved.token }), { status: 'removed' })
  await Promise.all([...run.routes.map(route => route.sessionId), 'owned-child'].map(id =>
    assert.rejects(readFile(sessionFile(id)), { code: 'ENOENT' })))
  assert.ok(await readFile(sessionFile('external-child')))
})

test('a confirmed Pi deletion resumes after its owned SDK log was already removed', async t => {
  const { cwd, options, sessionFile, sessions, cleanup } = await fixture(t)
  const runtime = createPiRuntime(options)
  await runtime.create({ sessionId: 'recover', meta: { cwd }, agentOptions: {} })
  const ownLog = makeSdkLog(cwd, sessions, 'recover me')
  const raw = JSON.parse(await readFile(sessionFile('recover')))
  await writeFile(sessionFile('recover'), JSON.stringify({ ...raw, nativeFile: ownLog.path }))
  const { revision } = await createPiSessionDeletion(runtime).preview('recover')
  const journal = join(options.dataDir, 'plugin-data', 'dsh-multipane', 'session-deletions')
  await mkdir(journal, { recursive: true })
  await writeFile(join(journal, 'recover.json'), JSON.stringify({ sessionId: 'recover', revision }))
  await rm(ownLog.path)
  await runtime.dispose()
  const restarted = await startWorkbench(options)
  cleanup(() => restarted.close())
  const { api } = await client(restarted)
  await assert.rejects(readFile(sessionFile('recover')), { code: 'ENOENT' })
  await assert.rejects(readFile(join(journal, 'recover.json')), { code: 'ENOENT' })
  assert.equal((await api('api/sessions')).length, 0)
})

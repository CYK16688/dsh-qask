import assert from 'node:assert/strict'
import { once } from 'node:events'
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createWorkspaceApprovalBroker, createWorkspaceWriteTools, probeWorkspaceSandbox,
} from '../src/pi-sandbox.ts'

async function until(read, ready) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = await read()
    if (ready(value)) return value
    await delay(25)
  }
  assert.fail('Timed out waiting for the sandbox')
}

test('approvals are one-shot, scoped to a session and invalidated when cancelled', async () => {
  const broker = createWorkspaceApprovalBroker()
  const input = { tool: 'bash', cwd: '/workspace', target: '/workspace', input: { command: 'true' } }
  const first = broker.request('source', input)
  const [request] = broker.list('source')
  assert.deepEqual(request.input, input.input)
  assert.equal(broker.decide(request.id, true, 'other'), false)
  assert.equal(broker.decide(request.id, true, 'source'), true)
  assert.equal(await first, true)
  assert.equal(broker.decide(request.id, true), false)

  const abort = new AbortController()
  const second = broker.request('source', input, abort.signal)
  const third = broker.request('other', input)
  abort.abort()
  assert.equal(await second, false)
  assert.equal(broker.list().length, 1)
  broker.cancelSession('other')
  assert.equal(await third, false)
  assert.deepEqual(broker.list(), [])
  broker.close()
  assert.equal(await broker.request('source', input), false)
})

const sandboxAvailable = await probeWorkspaceSandbox()
test('the package supports both native Linux architectures', async () => {
  for (const [arch, machine] of [['x64', 62], ['arm64', 183]]) {
    const elf = await readFile(new URL('../src/native/qask-sandbox-linux-' + arch, import.meta.url))
    assert.equal(elf.toString('hex', 0, 6), '7f454c460201')
    assert.equal(elf.readUInt16LE(18), machine)
  }
})
if (!sandboxAvailable) {
  test('a restricted host rejects a workspace write before approval', async () => {
    const cwd = process.cwd()
    const [write] = createWorkspaceWriteTools({cwd, workspaceRoot: cwd, approve: () => assert.fail('unexpected approval')})
    await assert.rejects(write.execute('probe', {path: 'unused-test-file', content: 'no'}, undefined, undefined, {cwd}), /无可用的工作树写入沙箱/)
  })
}
if (process.platform === 'darwin' || process.env.QASK_REQUIRE_WORKSPACE_SANDBOX === '1') {
  test('the OS workspace sandbox passes its capability probe', () => assert.equal(sandboxAvailable, true))
}

test('OS sandbox approves native Pi writes, blocks escape paths and aborts active commands', {
  skip: !sandboxAvailable,
  timeout: 20_000,
}, async (t) => {
  assert.equal(await probeWorkspaceSandbox(), true)
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'qask-sandbox-test-')))
  const cwd = join(fixture, 'project')
  const outside = join(fixture, 'private.txt')
  const metadata = join(cwd, '.git')
  const broker = createWorkspaceApprovalBroker()
  t.after(async () => {
    broker.close()
    await rm(fixture, { recursive: true, force: true })
  })
  await mkdir(cwd)
  await writeFile(outside, 'unchanged')
  await writeFile(metadata, 'gitdir: elsewhere')
  await symlink(outside, join(cwd, 'alias'))
  const [write, edit, bash] = createWorkspaceWriteTools({
    cwd, workspaceRoot: cwd, approve: (request, signal) => broker.request('workspace', request, signal),
  })
  const execute = (tool, input, signal) => tool.execute('fixture', input, signal, undefined, { cwd })
  const approve = async (value) => {
    const [pending] = await until(() => broker.list('workspace'), (list) => list.length)
    assert.equal(broker.decide(pending.id, value, 'workspace'), true)
    return pending
  }

  const denied = execute(write, { path: 'new.txt', content: 'no' })
  const rejected = assert.rejects(denied, /未获批准/)
  const request = await approve(false)
  assert.deepEqual(request.input, { content: 'no' })
  await rejected
  await assert.rejects(readFile(join(cwd, 'new.txt')), { code: 'ENOENT' })

  const initial = execute(write, { path: 'folder/new.txt', content: 'approved' })
  await approve(true)
  await initial
  const edited = execute(edit, { path: 'folder/new.txt', edits: [{ oldText: 'approved', newText: 'revised' }] })
  await approve(true)
  await edited
  assert.equal(await readFile(join(cwd, 'folder/new.txt'), 'utf8'), 'revised')
  await assert.rejects(execute(write, { path: 'alias', content: 'escaped' }), /拒绝通过链接/)
  await assert.rejects(execute(write, { path: outside, content: 'escaped' }), /必须位于/)
  await assert.rejects(execute(write, { path: '.git', content: 'escaped' }), /Git 元数据/)

  const listener = createServer((_request, response) => response.end('network is reachable'))
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(() => new Promise((resolve) => listener.close(resolve)))
  const target = JSON.stringify(outside)
  const command = [
    ...(process.platform === 'linux' ? [
      "grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status || exit 17",
      "grep -Eq '^CapBnd:[[:space:]]+0+$' /proc/self/status || exit 18",
    ] : []),
    'if (printf bad > ' + target + ') 2>/dev/null; then exit 11; fi',
    'if (printf bad > alias) 2>/dev/null; then exit 12; fi',
    'if (printf bad > .git) 2>/dev/null; then exit 13; fi',
    'if /bin/ln folder/new.txt new-link 2>/dev/null; then exit 14; fi',
    'if /bin/cat ' + target + ' 2>/dev/null; then exit 15; fi',
    'if /usr/bin/curl -fsS --max-time 1 http://127.0.0.1:' + listener.address().port + ' 2>/dev/null; then exit 16; fi',
    'printf ok > shell.txt',
  ].join('\n')
  const running = execute(bash, { command })
  const shellRequest = await approve(true)
  assert.equal(shellRequest.input.command, command)
  assert.equal((await running).structuredContent.exit_code, 0)
  assert.equal(await readFile(join(cwd, 'shell.txt'), 'utf8'), 'ok')
  assert.equal(await readFile(outside, 'utf8'), 'unchanged')
  assert.equal(await readFile(metadata, 'utf8'), 'gitdir: elsewhere')

  const hard = join(cwd, 'existing-link')
  await link(outside, hard)
  const unsafe = execute(bash, { command: 'printf bad > existing-link' })
  const blocked = assert.rejects(unsafe, /含硬链接/)
  await approve(true)
  await blocked
  await unlink(hard)
  assert.equal(await readFile(outside, 'utf8'), 'unchanged')

  const controller = new AbortController()
  const long = execute(bash, { command: 'printf ok > started.txt; sleep 3; printf bad > finished.txt' }, controller.signal)
  const stopped = assert.rejects(long, /abort|stop|取消|停止/i)
  await approve(true)
  await until(() => readFile(join(cwd, 'started.txt'), 'utf8').catch(() => ''), Boolean)
  controller.abort(new Error('停止测试命令'))
  await stopped
  await assert.rejects(readFile(join(cwd, 'finished.txt')), { code: 'ENOENT' })

  if (process.platform === 'linux') {
    const detached = execute(bash, {
      command: "node -e \"const child = require('node:child_process').spawn('/bin/bash', ['-c', 'sleep 1; echo escaped > detached.txt'], { detached: true, stdio: 'ignore' }); child.unref()\"",
    })
    await approve(true)
    assert.equal((await detached).structuredContent.exit_code, 0)
    await delay(1200)
    await assert.rejects(readFile(join(cwd, 'detached.txt')), { code: 'ENOENT' })
  }
})

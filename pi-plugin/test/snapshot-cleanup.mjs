import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const server = fileURLToPath(new URL('../dist/server.mjs', import.meta.url))
const lockModule = new URL('../../workbench-core/src/comparison-store-lock.ts', import.meta.url).href

function launch(args, env = {}) {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  const shutdown = once(child, 'exit')
  const stdout = createInterface({ input: child.stdout })
  const stderr = []
  child.stderr.on('data', chunk => stderr.push(chunk))
  const ready = Promise.race([
    once(stdout, 'line').then(([line]) => line),
    shutdown.then(([code, signal]) => assert.fail(`Fixture exited before it was ready (${code ?? signal}): ${Buffer.concat(stderr)}`)),
  ])
  return {
    child, ready,
    async close(signal = 'SIGTERM') {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
      return shutdown
    },
  }
}

async function connect(fixture) {
  const { url } = JSON.parse(await fixture.ready)
  const index = await (await fetch(url)).text()
  const token = index.match(/name="qask-token" content="([^"]+)"/)?.[1]
  assert.ok(token)
  return async (method, input = {}) => {
    const response = await fetch(new URL('multipane/api/comparison.' + method, url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-qask-token': token },
      body: JSON.stringify(input),
    })
    const reply = await response.json()
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return reply.value
  }
}

async function waitFor(read, ready) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await read()
    if (ready(result)) return result
    await delay(40)
  }
  assert.fail('The comparison fixture did not reach its expected state')
}

test('Pi reclaims a shared snapshot after the last reference and an active peer are gone', { timeout: 30_000 }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'qask-pi-collection-')))
  const cwd = join(directory, 'git')
  const agentDir = join(directory, 'agent')
  const dataDir = join(directory, 'data')
  const alias = join(directory, 'alias')
  const pluginData = join(directory, 'plugin-data')
  const base = join(pluginData, 'dsh-multipane')
  const stateDirectory = join(base, 'comparisons')
  const vault = join(directory, 'snapshot-vault')
  const processes = []
  t.after(async () => {
    try { await Promise.allSettled(processes.map(process => process.close('SIGKILL'))) }
    finally { await rm(directory, { recursive: true, force: true }) }
  })
  await Promise.all([mkdir(cwd), mkdir(agentDir), mkdir(dataDir), mkdir(base, { recursive: true }), mkdir(vault)])
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await Promise.all([
    symlink(dataDir, alias, linkType),
    symlink(pluginData, join(dataDir, 'plugin-data'), linkType),
    symlink(vault, join(base, 'comparison'), linkType),
  ])

  function git(...args) {
    return execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString().trim()
  }
  git('init', '-q')
  await writeFile(join(cwd, 'fixture'), 'snapshot history\n')
  git('add', 'fixture')
  git('-c', 'user.name=Qask Test', '-c', 'user.email=qask@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  const head = git('rev-parse', 'HEAD')
  function start(root) {
    const fixture = launch([server], { QASK_WORKBENCH_START: JSON.stringify({ dataDir: root, agentDir }) })
    processes.push(fixture)
    return fixture
  }
  async function open(core, clientRequestId) {
    const { id } = await core('standalone.open', { cwd, layout: 'dual', nativeWorkbench: true, requireGitChoice: true, clientRequestId })
    return waitFor(() => core('get', { runId: id }), run => run.phase === 'ready')
  }
  async function close(core, run) {
    const removed = await core('workbench.close', { runId: run.id, sessionIds: run.routes.map(route => route.sessionId) })
    assert.deepEqual(removed, { status: 'removed' })
  }
  const state = async () => JSON.parse(await readFile(join(stateDirectory, 'state.json'), 'utf8'))
  const manifest = id => stat(join(vault, 'snapshots', id + '.json')).then(() => true, error => {
    if (error.code === 'ENOENT') return false
    throw error
  })

  const first = start(dataDir)
  const firstCore = await connect(first)
  const firstRun = await open(firstCore, 'first-owner')
  const second = start(alias)
  const secondCore = await connect(second)
  const secondRun = await open(secondCore, 'second-owner')
  assert.ok(secondRun.snapshotId)
  assert.equal(secondRun.snapshotId, firstRun.snapshotId)
  const settings = await secondCore('settings.get')
  await Promise.all([
    close(firstCore, firstRun),
    secondCore('settings.save', { settings: { ...settings, stopOthersOnSelect: true } }),
  ])
  const shared = await state()
  assert.deepEqual(shared.runs.map(run => run.id), [secondRun.id])
  assert.equal(shared.settings.stopOthersOnSelect, true)
  assert.ok(await manifest(secondRun.snapshotId))
  assert.equal(shared.releasedSnapshots, undefined)

  const holder = launch(['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { randomUUID } from 'node:crypto';
    import { mkdir, stat } from 'node:fs/promises';
    import { join } from 'node:path';
    import { threadId } from 'node:worker_threads';
    import { ComparisonProcessCoordination } from ${JSON.stringify(lockModule)};
    const directory = ${JSON.stringify(stateDirectory)};
    const abandoned = join(directory, '.leases', ['maintenance', process.pid, threadId, 'unknown', randomUUID()].join('-'));
    await mkdir(abandoned);
    const coordinator = new ComparisonProcessCoordination(directory);
    await coordinator.withOperation('activity', async () => {
      await assert.rejects(stat(abandoned), { code: 'ENOENT' });
      console.log('holding');
      await new Promise(resolve => setTimeout(resolve, 60_000));
    });
  `])
  processes.push(holder)
  assert.equal(await holder.ready, 'holding')
  const staleWriter = ['linux', 'darwin'].includes(process.platform)
    ? join(stateDirectory, '.leases', `write-${holder.child.pid}-0-${process.platform}_0-${randomUUID()}`)
    : undefined
  if (staleWriter) await mkdir(staleWriter)
  await close(secondCore, secondRun)
  if (staleWriter) await assert.rejects(stat(staleWriter), { code: 'ENOENT' })
  assert.deepEqual((await state()).releasedSnapshots, [secondRun.snapshotId])
  await Promise.all([first.close(), second.close()])

  const blocked = start(dataDir)
  await connect(blocked)
  await blocked.close()
  assert.ok(await manifest(secondRun.snapshotId))
  assert.deepEqual((await state()).releasedSnapshots, [secondRun.snapshotId])
  await holder.close('SIGKILL')
  const restarted = start(alias)
  await connect(restarted)
  await waitFor(state, db => db.releasedSnapshots === undefined)
  assert.equal(await manifest(secondRun.snapshotId), false)
  assert.ok(!(await readdir(join(stateDirectory, '.leases'))).some(name => name.startsWith(`activity-${holder.child.pid}-`)))
  assert.equal(git('--git-dir=' + join(vault, 'sha1.git'), 'for-each-ref'), '')
  assert.equal(git('rev-parse', 'HEAD'), head)
})

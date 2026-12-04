import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, lstat, mkdir, readFile, readdir, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fixtureRoot, testWithWorkbenchData as test } from './fixtures/workbench-data.mjs'
import { ComparisonStore, emptyComparisons } from '../lib/comparison-store.js'

function temporaryDirectory(t) {
  return join(fixtureRoot(t), 'state')
}

test('persists concurrent updates for the same host database and reads state after restart', async (t) => {
  const directory = temporaryDirectory(t)
  const first = new ComparisonStore(directory)
  const second = new ComparisonStore(directory)
  assert.deepEqual(await first.read(), emptyComparisons())
  const keys = Array.from({ length: 24 }, (_, i) => 'source-' + i)
  await Promise.all(keys.map((key, i) => (i % 2 ? first : second).update((db) => {
    db.continuations[key] = { sessionId: 'session-' + i, runId: 'run-' + i, routeId: 'route-' + i }
  })))
  const reopened = new ComparisonStore(directory)
  const current = await reopened.read()
  assert.deepEqual(Object.keys(current.continuations).sort(), keys.sort())
  assert.deepEqual(await readdir(directory), ['state.json'])
  if (process.platform !== 'win32') {
    assert.equal((await lstat(directory)).mode & 0o077, 0)
    assert.equal((await lstat(join(directory, 'state.json'))).mode & 0o077, 0)
  }
})

test('DSH processes serialize writes even when one opens a new store through a home alias', { timeout: 20_000 }, async t => {
  const root = fixtureRoot(t)
  const home = join(root, 'dsh-home')
  const alias = join(root, 'dsh-link')
  const release = join(root, 'release')
  const fixture = fileURLToPath(new URL('./fixtures/write-comparison-store.mjs', import.meta.url))
  const children = []
  await mkdir(home)
  await symlink(home, alias, process.platform === 'win32' ? 'junction' : 'dir')

  function start(key, dshHome, gate) {
    const started = join(root, key + '-started')
    const entered = join(root, key + '-entered')
    const child = spawn(process.execPath, [fixture, key, started, entered, ...(gate ? [gate] : [])], {
      env: { ...process.env, DSH_HOME: dshHome }, stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const exited = once(child, 'exit')
    children.push({child, exited})
    async function waitFor(path) {
      for (let attempt = 0; attempt < 400; attempt++) {
        const missing = await access(path).then(() => false, error => {
          if (error.code !== 'ENOENT') throw error
          return true
        })
        if (!missing) return
        assert.equal(child.exitCode, null, stderr)
        await delay(10)
      }
      assert.fail('The store writer did not reach ' + path)
    }
    return {child, started: () => waitFor(started), entered: () => waitFor(entered), async finished() {
      const [code, signal] = await exited
      assert.equal(code, 0, stderr || signal)
    }}
  }

  try {
    const first = start('first', alias, release)
    await first.entered()
    const storeDirectory = join(home, 'plugin-data', 'dsh-multipane', 'comparisons')
    const leases = join(storeDirectory, '.leases')
    assert.ok((await readdir(leases)).some(name => name.startsWith(`write-${first.child.pid}-`)))
    const second = start('second', home)
    await second.started()
    await writeFile(release, '')
    await Promise.all([first.finished(), second.finished()])

    const persisted = JSON.parse(await readFile(join(storeDirectory, 'state.json'), 'utf8'))
    assert.deepEqual(Object.keys(persisted.continuations).sort(), ['first', 'second'])
    assert.deepEqual(await readdir(leases), [])
  } finally {
    await Promise.all(children.map(({child, exited}) => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      return exited
    }))
  }
})

test('shell dispatches reuse a small merge-test index and see commits from another store', async t => {
  const directory = temporaryDirectory(t)
  const store = new ComparisonStore(directory)
  const targets = await store.readMergeTestTargets()
  assert.equal(targets.size, 0)
  assert.equal(await store.readMergeTestTargets(), targets)
  await store.update(db => {
    db.runs.push({phase: 'ready', testCommand: 'make acceptance', integrations: [{target: {cwd: '/tmp/example'}}]})
  })
  const own = await store.readMergeTestTargets()
  assert.deepEqual([...own.get('/tmp/example')], ['make acceptance'])
  assert.equal(await store.readMergeTestTargets(), own)
  const other = new ComparisonStore(directory)
  await other.update(db => { db.runs[0].testCommand = 'go test ./...' })
  assert.deepEqual([...(await store.readMergeTestTargets()).get('/tmp/example')], ['go test ./...'])
  assert.deepEqual(await new ComparisonStore(directory).readMergeTestTargets(), await store.readMergeTestTargets())
})

test('keeps corrupt records intact and recovers after a failed callback', async (t) => {
  const directory = temporaryDirectory(t)
  const store = new ComparisonStore(directory)
  const statePath = join(directory, 'state.json')
  await mkdir(directory)
  for (const corrupt of ['{"version":1, "settings":', '{"version":99, "runs":[]}']) {
    await writeFile(statePath, corrupt)
    await assert.rejects(store.read())
    await assert.rejects(store.update((db) => { db.runs = [] }))
    assert.equal(await readFile(statePath, 'utf8'), corrupt)
    assert.deepEqual(await readdir(directory), ['state.json'])
  }
  await writeFile(statePath, JSON.stringify(emptyComparisons()))
  await assert.rejects(store.update((db) => {
    db.settings.automatic = 'manual'
    throw new Error('fixture transaction aborted')
  }), /fixture transaction aborted/)
  assert.equal((await store.read()).settings.automatic, 'explicit')
  await store.update((db) => { db.settings.automatic = 'manual' })
  assert.equal((await new ComparisonStore(directory).read()).settings.automatic, 'manual')
})

test('maintenance prunes stale write files and preserves older workbenches and their references', async (t) => {
  const directory = temporaryDirectory(t)
  const store = new ComparisonStore(directory)
  await store.update((db) => {
    db.runs.push({ id: 'original', phase: 'ready', updatedAt: '2025-01-01', workbenchName: '保留的工作台' })
    for (let i = 0; i < 60; i++) db.runs.push({ id: 'new-' + i, phase: 'ready', updatedAt: '2025-01-02' })
    db.runs.at(-1).parentRunId = 'original'
    db.continuations['task-x'] = { sessionId: 's', runId: 'new-59', routeId: 'r' }
  })
  const saved = await readFile(join(directory, 'state.json'), 'utf8')
  const stale = join(directory, '.state-00000000-0000-4000-8000-000000000001.tmp')
  const freshName = '.state-00000000-0000-4000-8000-000000000002.tmp'
  const fresh = join(directory, freshName)
  const unrelated = join(directory, 'unrelated.tmp')
  await writeFile(stale, 'x'); await writeFile(fresh, 'x'); await writeFile(unrelated, 'x')
  const past = new Date(Date.now() - 60 * 60_000)
  await utimes(stale, past, past)
  await utimes(unrelated, past, past)
  const result = await store.maintenance()
  assert.equal(result.removedTemp, 1, 'only the stale temp file is removed')
  assert.equal(await readFile(join(directory, 'state.json'), 'utf8'), saved)
  assert.deepEqual((await readdir(directory)).sort(), [freshName, 'state.json', 'unrelated.tmp'])
})

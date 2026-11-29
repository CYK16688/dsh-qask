import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ComparisonStore, emptyComparisons } from '../lib/comparison-store.js'

async function temporaryDirectory(t) {
  const path = await mkdtemp(join(tmpdir(), 'dsh-comparison-store-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return join(await realpath(path), 'state')
}

test('persists concurrent updates for the same host database and reads state after restart', async (t) => {
  const directory = await temporaryDirectory(t)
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

test('shell dispatches reuse a small merge-test index and see commits from another store', async t => {
  const directory = await temporaryDirectory(t)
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
  const directory = await temporaryDirectory(t)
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
  const directory = await temporaryDirectory(t)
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

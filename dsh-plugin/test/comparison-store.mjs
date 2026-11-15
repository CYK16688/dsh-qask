import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ComparisonStore, emptyComparisons } from '../lib/comparison-store.js'

async function temporaryDirectory(t) {
  const path = await mkdtemp(join(tmpdir(), 'dsh-comparison-store-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return join(path, 'state')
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

test('maintenance culls old finished runs, keeps active/continuation, and prunes stale temp files', async (t) => {
  const directory = await temporaryDirectory(t)
  const store = new ComparisonStore(directory)
  const now = new Date().toISOString()
  await store.update((db) => {
    // 3 finished old runs, 1 running, 1 continuation target among finished
    for (let i = 0; i < 3; i++) db.runs.push({ id: 'old-' + i, phase: 'ready', createdAt: now, updatedAt: now })
    db.runs.push({ id: 'running-1', phase: 'running', createdAt: now, updatedAt: now })
    db.continuations['task-x'] = { sessionId: 's', runId: 'old-1', routeId: 'r' }
  })
  // a stale temp file + a fresh temp file
  const stale = join(directory, '.state-stale.tmp')
  const fresh = join(directory, '.state-fresh.tmp')
  await writeFile(stale, 'x'); await writeFile(fresh, 'x')
  const past = new Date(Date.now() - 60 * 60_000)
  await import('node:fs/promises').then(fs => fs.utimes(stale, past, past))
  const result = await store.maintenance({ keepRuns: 1, staleTempMs: 10 * 60_000 })
  assert.equal(result.removedTemp, 1, 'only the stale temp file is removed')
  const after = await store.read()
  const ids = after.runs.map(r => r.id)
  assert.ok(ids.includes('running-1'), 'running run kept')
  assert.ok(ids.includes('old-1'), 'continuation target kept even though old')
  // keepRuns:1 keeps the single most-recent finished run (old-0, first in tie order); old-1 is
  // protected as a continuation target; old-2 is unreferenced and beyond the cap -> culled.
  assert.ok(!ids.includes('old-2'), 'unreferenced old finished run beyond the cap is culled')
  assert.equal(ids.length, 3, 'running-1 + kept old-0 + protected old-1')
  assert.ok(after.continuations['task-x'], 'continuation kept when target survives')
  const remaining = await readdir(directory)
  assert.ok(remaining.includes('.state-fresh.tmp'), 'fresh temp file kept')
})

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

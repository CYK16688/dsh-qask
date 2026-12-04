import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { ComparisonStore, comparisonDataRoot } from '../lib/comparison-store.js'
import { createWorkbenchDataScope, workbenchDataPaths } from '../lib/data-home.js'
import { comparisonStorageRoot } from '../lib/comparison-snapshot.js'
import { dshWorkbenchData } from '../lib/workbench-data.js'
import { latestSafeBoundary, validateBoundary } from '../lib/comparison-native.js'

test('legacy database reads do not migrate or discard histories and unknown metadata', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'qask-core-history-'))
  try {
    const file = join(directory, 'state.json')
    const legacy = {
      version: 1,
      settings: { automatic: 'explicit', defaultPresetId: '', presets: [], stopOthersOnSelect: false },
      runs: [{ id: 'existing-workbench', sourceSessionId: 'original-mainline',
        routes: [{ id: 'existing-route', sessionId: 'original-session',
          dispatches: [{ id: 'original-dispatch', requestId: 'original-request', phase: 'queued' }] }],
        hostMetadata: { preserveMe: true } }],
      continuations: { task: { sessionId: 'original-session', runId: 'existing-workbench', routeId: 'existing-route' } },
      futureMetadata: { preserveMe: true },
    }
    const original = JSON.stringify(legacy, null, 2) + '\n'
    await writeFile(file, original)
    const store = new ComparisonStore(directory)
    assert.deepEqual(await store.read(), legacy)
    assert.equal(await readFile(file, 'utf8'), original)
    await store.update(db => { db.settings.stopOthersOnSelect = true })
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(saved.runs, legacy.runs)
    assert.deepEqual(saved.continuations, legacy.continuations)
    assert.deepEqual(saved.futureMetadata, legacy.futureMetadata)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('legacy empty archive receipts do not lock conversations or rewrite saved records on read', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'qask-core-empty-archive-'))
  try {
    const file = join(directory, 'state.json')
    const original = JSON.stringify({
      version: 1, settings: { automatic: 'explicit', defaultPresetId: '', presets: [] }, continuations: {},
      runs: [{ id: 'empty-receipt', workbenchArchiveRollback: [] }, { id: 'pending-recovery', workbenchArchiveRollback: ['session'] }],
    })
    await writeFile(file, original)
    const store = new ComparisonStore(directory)
    const { runs } = await store.readMetadata()
    assert.equal(runs[0].workbenchArchiveRollback, undefined)
    assert.deepEqual(runs[1].workbenchArchiveRollback, ['session'])
    assert.equal(await readFile(file, 'utf8'), original)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('overlapping hosts keep independent data paths and a store keeps its assigned scope', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-core-host-scope-')))
  try {
    const dsh = dshWorkbenchData(join(root, 'dsh'))
    const other = createWorkbenchDataScope({
      stateDirectory: join(root, 'other', 'state'),
      snapshotVault: join(root, 'other', 'vault'),
      sessionDeletionDirectory: join(root, 'other', 'jobs'),
    })
    assert.equal(dsh.paths.stateDirectory, join(root, 'dsh', 'plugin-data', 'dsh-multipane', 'comparisons'))
    assert.equal(dsh.paths.snapshotVault, join(root, 'dsh', 'plugin-data', 'dsh-multipane', 'comparison'))
    const contexts = [dsh, other]
    const stores = await Promise.all(contexts.map((data, index) => data.run(async () => {
      await new Promise(resolve => setTimeout(resolve, index ? 5 : 15))
      assert.equal(comparisonStorageRoot(), data.paths.snapshotVault)
      assert.equal(comparisonDataRoot(), data.paths.stateDirectory)
      const store = new ComparisonStore()
      return store
    })))
    await Promise.all(stores.map((store, index) => contexts[1 - index].run(() => store.update(db => {
      assert.equal(comparisonStorageRoot(), contexts[index].paths.snapshotVault)
      db.continuations.task = {sessionId: `host-${index}`, runId: 'run', routeId: 'route'}
    }))))
    for (const [index, store] of stores.entries()) {
      assert.equal((await store.read()).continuations.task.sessionId, `host-${index}`)
      assert.equal((await readFile(join(store.directory, 'state.json'), 'utf8')).includes(`host-${index}`), true)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('shared storage fails closed without host paths and rejects overlapping directories', () => {
  const stateDirectory = join(tmpdir(), 'qask-unconfigured-state')
  assert.throws(workbenchDataPaths, /not configured/)
  assert.throws(comparisonStorageRoot, /not configured/)
  assert.throws(() => createWorkbenchDataScope({
    stateDirectory,
    snapshotVault: join(stateDirectory, 'vault'),
    sessionDeletionDirectory: join(tmpdir(), 'qask-unconfigured-jobs'),
  }), /separate directories/)
})

test('normalized context boundaries reject partial turns and unfinished tools', () => {
  const event = (seq, type, data) => ({seq, type, data, time: seq})
  const completed = [event(0, 'turn/start', {turn: 1}), event(1, 'turn/end', {turn: 1, reason: {kind: 'completed'}})]
  assert.equal(latestSafeBoundary(completed), 1)
  assert.throws(() => validateBoundary(completed.slice(0, 1), 0), /未结束/)
  assert.throws(() => validateBoundary([event(0, 'tool/call', {callId: 'missing-result', turn: 1, step: 1})], 0), /工具调用结果/)
})

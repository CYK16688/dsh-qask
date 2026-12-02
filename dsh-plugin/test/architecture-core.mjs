import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { ComparisonStore, comparisonDataRoot } from '../lib/comparison-store.js'
import { withWorkbenchDataHome, workbenchDataHome } from '../lib/data-home.js'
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

test('overlapping host operations retain independent data roots and the historical path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qask-core-host-scope-'))
  try {
    const roots = [join(root, 'dsh'), join(root, 'pi')]
    await Promise.all(roots.map(async (home, index) => withWorkbenchDataHome(home, async () => {
      await new Promise(resolve => setTimeout(resolve, index ? 5 : 15))
      assert.equal(workbenchDataHome(), home)
      assert.equal(comparisonDataRoot(), join(home, 'plugin-data', 'dsh-multipane', 'comparisons'))
      const store = new ComparisonStore()
      await store.update(db => { db.continuations.task = {sessionId: `host-${index}`, runId: 'run', routeId: 'route'} })
      await new Promise(resolve => setTimeout(resolve, 5))
      assert.equal((await store.read()).continuations.task.sessionId, `host-${index}`)
    })))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('normalized context boundaries reject partial turns and unfinished tools', () => {
  const event = (seq, type, data) => ({seq, type, data, time: seq})
  const completed = [event(0, 'turn/start', {turn: 1}), event(1, 'turn/end', {turn: 1, reason: {kind: 'completed'}})]
  assert.equal(latestSafeBoundary(completed), 1)
  assert.throws(() => validateBoundary(completed.slice(0, 1), 0), /未结束/)
  assert.throws(() => validateBoundary([event(0, 'tool/call', {callId: 'missing-result', turn: 1, step: 1})], 0), /工具调用结果/)
})

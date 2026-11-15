import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {ComparisonService} from '../lib/comparison.js'
import {ComparisonStore} from '../lib/comparison-store.js'
import {withWorkbenchDataHome} from '../lib/data-home.js'
import {readPanes, storePath, updatePanes} from '../lib/store.js'

const date = '2026-11-12T07:00:00Z'
const evidence = (id, reply) => ({id, createdAt: date, replies: [reply], tests: [], status: 'completed'})
const dispatch = (id, result) => ({id, requestId: id, question: id, text: id, mode: 'queue', createdAt: date, phase: 'completed', result})
const route = (id, sessionId, cwd, reply) => {
  const result = evidence(id+'-result', reply)
  return {id, sessionId, cwd, title: id, instruction: '', phase: 'completed', attempt: 1, result, dispatches: [dispatch(id+'-dispatch', result)]}
}

test('permanent removal clears transcript copies and legacy workbench references without touching outputs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qask-delete-session-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await withWorkbenchDataHome(join(root, 'dsh'), async () => {
    const cwd = join(root, 'project')
    const mainline = route('mainline', 'source', cwd, 'exclusive mainline reply')
    const candidate = route('candidate', 'candidate', join(root, 'worktree'), 'candidate reply')
    const artifact = join(candidate.cwd, 'output.txt')
    await mkdir(cwd)
    await mkdir(candidate.cwd)
    await writeFile(artifact, 'uncommitted artifact')
    const store = new ComparisonStore(join(root, 'state'))
    const service = new ComparisonService({}, {store, native: {allowComparisonSource() {}}})
    await store.update(db => {
      db.runs.push({id: 'run', entry: 'task', nativeWorkbench: true, taskId: 'source', sourceSessionId: 'source',
        sourceCwd: cwd, createdAt: date, updatedAt: date, trigger: 'manual', phase: 'ready', question: 'exclusive mainline question',
        mode: 'trial', attachments: [], includeUntracked: [], layout: 'dual', sourceAtSeq: 0,
        mainline: {sessionId: 'source', title: '主线', cwd, phase: 'completed', children: [], childrenKnown: true,
          result: mainline.result, results: [mainline.result]},
        routes: [mainline, candidate],
        broadcasts: [{id: 'broadcast', question: 'shared question', mode: 'queue', routeIds: ['mainline', 'candidate'],
          createdAt: date, mainlineResultId: mainline.result.id}]})
      db.continuations.source = {runId: 'run', routeId: 'mainline', sessionId: 'source'}
    })
    await updatePanes(cwd, 'ordinary', file => {
      file.panes.push({id: 'source-pane', sessionId: 'source', title: 'source', model: null,
        worktree: {path: cwd, branch: 'main', repoRoot: cwd}, lastTurnAt: null})
      file.panes.push({id: 'candidate-pane', sessionId: 'candidate', title: 'candidate', model: null,
        worktree: {path: candidate.cwd, branch: 'candidate', repoRoot: cwd}, lastTurnAt: null})
      file.broadcasts = [
        {id: 'only-source', text: 'exclusive ordinary reply', mode: 'queue', targets: [{sessionId: 'source'}]},
        {id: 'shared', text: 'shared question', mode: 'queue', targets: [{sessionId: 'source'}, {sessionId: 'candidate'}]},
      ]
    })
    await updatePanes(cwd, 'source', file => { file.panes.push({id: 'candidate', sessionId: 'candidate', title: 'candidate'}) })
    const preview = await service.sessionRemovalImpact('source')
    assert.deepEqual(preview.directories, [cwd])
    assert.equal(preview.workbenches.length, 2)
    const before = await store.read()
    await assert.rejects(service.forgetSession('source', async () => {throw new Error('native deletion failed')}), /native deletion failed/)
    assert.deepEqual(await store.read(), before)
    assert.equal((await readPanes(cwd, 'ordinary')).panes.length, 2)

    let nativeDeleted = false
    await service.forgetSession('source', async () => { nativeDeleted = true })
    assert.equal(nativeDeleted, true)
    const after = await store.read()
    assert.equal(after.runs[0].entry, 'standalone')
    assert.equal(after.runs[0].sourceSessionId, 'standalone-run')
    assert.deepEqual(after.runs[0].routes, [candidate])
    assert.deepEqual(after.runs[0].broadcasts[0].routeIds, ['candidate'])
    assert.equal(after.runs[0].broadcasts[0].mainlineResultId, undefined)
    assert.equal(after.runs[0].mainline, undefined)
    assert.doesNotMatch(JSON.stringify(after), /exclusive mainline/)
    assert.deepEqual(after.continuations, {})
    const ordinary = await readPanes(cwd, 'ordinary')
    assert.deepEqual(ordinary.panes.map(pane => pane.sessionId), ['candidate'])
    assert.deepEqual(ordinary.broadcasts.map(batch => [batch.id, batch.targets.map(target => target.sessionId)]), [['shared', ['candidate']]])
    await assert.rejects(stat(storePath(cwd, 'source')), {code: 'ENOENT'})
    assert.equal(await readFile(artifact, 'utf8'), 'uncommitted artifact')
    assert.deepEqual(await readdir(store.directory), ['state.json'])
    await service.forgetSession('source')
    assert.deepEqual(await store.read(), after)

    await store.update(db => {
      db.runs[0].routes[0].dispatches.push({...dispatch('stale-delivery'), phase: 'running'})
    })
    await service.forgetSession('candidate', async () => { /* Native host has confirmed the session is idle. */ })
    assert.deepEqual((await store.read()).runs, [])
    assert.deepEqual((await readPanes(cwd, 'ordinary')).broadcasts, [])
    assert.equal(await readFile(artifact, 'utf8'), 'uncommitted artifact')
  })
})

test('removing an unselected predecessor preserves the adopted mainline and clears only its undo link', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qask-delete-predecessor-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await withWorkbenchDataHome(join(root, 'dsh'), async () => {
    const store = new ComparisonStore(join(root, 'state'))
    const service = new ComparisonService({}, {store, native: {allowComparisonSource() {}}})
    const mainline = route('mainline', 'source', join(root, 'project'), 'mainline history')
    const winner = route('winner', 'winner-session', join(root, 'winner'), 'adopted result')
    const loser = route('loser', 'loser-session', join(root, 'loser'), 'discarded result')
    const selection = {routeId: 'mainline', sessionId: 'source', priorSessionId: loser.sessionId,
      decisionId: 'mainline-decision', selectedAt: date, priorDecision: {runId: 'run', decisionId: 'loser-decision'}}
    const adoption = {routeId: 'winner', resultId: winner.result.id, fingerprint: 'adoption', requestId: 'record',
      text: 'adopted result', kind: 'text', startedAt: date, confirmedAt: date}
    await store.update(db => {
      db.runs.push({id: 'run', entry: 'task', nativeWorkbench: true, taskId: 'source', sourceSessionId: 'source',
        sourceCwd: mainline.cwd, createdAt: date, updatedAt: date, trigger: 'manual', phase: 'ready', question: 'shared question',
        mode: 'trial', attachments: [], includeUntracked: [], sourceAtSeq: 0,
        mainline: {sessionId: 'source', title: '主线', cwd: mainline.cwd, phase: 'completed', children: [], childrenKnown: true,
          result: mainline.result, results: [mainline.result]},
        routes: [mainline, winner, loser], selection, taskAdoption: adoption,
        selectionHistory: [{routeId: 'loser', sessionId: loser.sessionId, priorSessionId: 'source',
          decisionId: 'loser-decision', selectedAt: date}],
        broadcasts: [{id: 'broadcast', question: 'shared question', mode: 'queue', routeIds: ['winner', 'loser'], createdAt: date}]})
      db.continuations.source = {runId: 'run', routeId: 'mainline', sessionId: 'source'}
    })
    await service.forgetSession(loser.sessionId, async () => {})
    const after = await store.read()
    assert.equal(after.runs[0].selection.sessionId, 'source')
    assert.equal(after.runs[0].selection.routeId, 'mainline')
    assert.equal(after.runs[0].selection.priorSessionId, 'source')
    assert.equal(after.runs[0].selection.priorDecision, undefined)
    assert.deepEqual(after.continuations.source, {runId: 'run', routeId: 'mainline', sessionId: 'source'})
    assert.deepEqual(after.runs[0].taskAdoption, adoption)
    assert.deepEqual(after.runs[0].routes.map(item => item.id), ['mainline', 'winner'])
    assert.deepEqual(after.runs[0].broadcasts[0].routeIds, ['winner'])
    assert.doesNotMatch(JSON.stringify(after), /discarded result|loser-session|loser-decision/)
  })
})

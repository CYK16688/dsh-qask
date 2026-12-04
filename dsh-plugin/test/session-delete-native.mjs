import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixtureRoot, testWithWorkbenchData as test } from './fixtures/workbench-data.mjs'
import { createNativeSessionDeletion } from '../lib/session-delete-native.js'
import { createSessionDeletion, createWorkbenchSessionDeletion } from '../lib/session-deletion.js'
import { ComparisonService } from '../lib/comparison.js'
import { ComparisonStore } from '../lib/comparison-store.js'

async function fixture(t, id = 'session-test-delete') {
  const root = await mkdtemp(join(fixtureRoot(t), 'native-session-'))
  const sessions = join(root, 'sessions')
  const recordDirectory = join(sessions, 'project', id)
  const cwd = join(root, 'worktree')
  await Promise.all([mkdir(recordDirectory, { recursive: true }), mkdir(cwd)])
  const path = join(recordDirectory, 'session.v4.jsonl.zstd')
  const oldPath = join(recordDirectory, 'session.v3.jsonl.zstd')
  const artifact = join(cwd, 'result.txt')
  const indexCleanupDirectory = join(root, 'index-cleanup')
  const localArtifact = join(recordDirectory, 'diagram.svg')
  await Promise.all([
    writeFile(path, 'current chat'), writeFile(oldPath, 'old chat'),
    writeFile(artifact, 'uncommitted worktree result'), writeFile(localArtifact, '<svg/>'),
  ])
  const header = { id, cwd }
  const state = { busy: false, live: false, archived: false, linked: true, lease: false, cache: true,
    indexed: true, emitted: [] }
  const ctx = {
    sessions: { get: () => state.live ? {} : undefined },
    agents: { get: () => state.live ? { status: state.busy ? 'running' : 'idle' } : undefined },
    waterfall: async () => state.busy ? [{ kind: 'job' }] : [],
    emit: (...args) => state.emitted.push(args),
    sessionPersistence: {
      root: sessions,
      async stat(requestedId) {
        if (requestedId !== id) return
        const info = lstatSync(path, { throwIfNoEntry: false })
        return info && { header, revision: String(info.size), location: { kind: 'jsonl', path } }
      },
      locate: () => ({ kind: 'jsonl', path }),
      readGenerationHeader: async () => ({ header }),
      async acquireLease(_id, _cwd, dir) {
        assert.equal(dir, recordDirectory)
        assert.equal(state.lease, false)
        state.lease = true
        return { release: async () => { state.lease = false } }
      },
    },
    workspaceRegistry: {
      list: () => [{ sessionIds: state.linked ? [id] : [], detachSession: async () => { state.linked = false } }],
      archiveSession: async () => { state.archived = true },
      unarchiveSession: async () => { state.archived = false },
      unpinSession: async () => {},
    },
    sessionQuery: {
      observeSession: async () => ({ header, events: [{ seq: 0, type: 'session/title' }],
        projections: { values: { title: '测试会话', workingDirectory: cwd } } }),
      searchSessions: async () => {
        assert.equal(lstatSync(path, { throwIfNoEntry: false }), undefined)
        state.indexed = false
      },
    },
    sessionProjectionCache: {
      table: {
        get: requestedId => requestedId === id && state.cache ? { title: '测试会话' } : undefined,
        async delete(requestedId) {
          assert.equal(requestedId, id)
          const existed = state.cache
          state.cache = false
          return existed
        },
      },
    },
    subagents: { listDescendants: async () => [] },
  }
  return { id, root, path, oldPath, cwd, recordDirectory, artifact, localArtifact, state, ctx,
    deletion: createNativeSessionDeletion(ctx, {}, indexCleanupDirectory), indexCleanupDirectory }
}

test('removes every verified chat generation and indices, preserving both kinds of file artifacts', async t => {
  const f = await fixture(t)
  const preview = await f.deletion.preview(f.id)
  assert.deepEqual(preview.artifactDirectories, [f.cwd, f.recordDirectory])
  assert.equal(preview.requiresRestart, false)
  await f.deletion.remove(f.id, { expectedRevision: preview.revision })
  assert.equal(lstatSync(f.path, { throwIfNoEntry: false }), undefined)
  assert.equal(lstatSync(f.oldPath, { throwIfNoEntry: false }), undefined)
  assert.equal(await readFile(f.artifact, 'utf8'), 'uncommitted worktree result')
  assert.equal(await readFile(f.localArtifact, 'utf8'), '<svg/>')
  assert.deepEqual(f.state, { busy: false, live: false, archived: false, linked: false, lease: false,
    cache: false, indexed: false, emitted: [['api-session/removed', f.id]] })
  await f.deletion.remove(f.id, { expectedRevision: preview.revision })
})

test('refuses permanent deletion when the DSH projection cache is incompatible or inactive', async t => {
  const f = await fixture(t)
  const { revision } = await f.deletion.preview(f.id)
  const cache = f.ctx.sessionProjectionCache
  f.ctx.sessionProjectionCache = { table: { get: cache.table.get } }
  const unsupported = { code: 'unsupported', message: /会话投影缓存/ }
  await assert.rejects(f.deletion.preview(f.id), unsupported)
  await assert.rejects(f.deletion.remove(f.id, { expectedRevision: revision }), unsupported)
  assert.equal(f.state.archived, false)

  // A Cordis provider can be registered while its service is still inactive.
  f.ctx.get = (key, strict = true) => key === 'sessionProjectionCache'
    ? strict ? undefined : cache
    : f.ctx[key]
  Object.defineProperty(f.ctx, 'sessionProjectionCache', { get() {
    throw new Error('cannot get property "sessionProjectionCache" without inject')
  } })
  await assert.rejects(f.deletion.preview(f.id), unsupported)
  await assert.rejects(f.deletion.remove(f.id, { expectedRevision: revision }), unsupported)
  assert.equal(await readFile(f.path, 'utf8'), 'current chat')
  assert.equal(await readFile(f.oldPath, 'utf8'), 'old chat')
  assert.equal(f.state.archived, false)
})

test('a cache failure after log deletion retains the job across restart and can be retried without the log', async t => {
  const f = await fixture(t)
  const directory = join(f.root, 'pending')
  const jobPath = join(directory, f.id + '.json')
  const comparisons = {
    sessionRemovalImpact: async () => ({ directories: [], workbenches: [] }),
    forgetSession: async (id, remove) => { assert.equal(id, f.id); await remove() },
  }
  const deletion = createSessionDeletion(f.deletion, comparisons, directory)
  const cache = f.ctx.sessionProjectionCache
  const table = cache.table
  const removeCache = table.delete
  table.delete = async () => false
  const preview = await deletion.preview(f.id)
  await assert.rejects(deletion.remove(f.id, preview.token), error => {
    assert.equal(error.name, 'NativeSessionDeleteError')
    assert.equal(error.code, 'pending')
    assert.match(error.message, /清理尚未完成/)
    return true
  })
  assert.equal(JSON.parse(await readFile(jobPath, 'utf8')).sessionId, f.id)
  assert.equal(lstatSync(f.path, { throwIfNoEntry: false }), undefined)
  assert.equal(lstatSync(f.oldPath, { throwIfNoEntry: false }), undefined)
  assert.equal(f.state.cache, true)
  assert.equal(f.state.indexed, true)
  assert.equal(f.state.linked, true)
  assert.deepEqual(f.state.emitted, [])

  const resumed = await deletion.preview(f.id)
  assert.equal(resumed.pending, true)
  await assert.rejects(deletion.remove(f.id, resumed.token), { code: 'pending' })
  delete f.ctx.sessionProjectionCache
  const reopened = createSessionDeletion(createNativeSessionDeletion(f.ctx, {}, f.indexCleanupDirectory), comparisons, directory)
  const recoveryErrors = []
  await reopened.resume(error => recoveryErrors.push(error.code))
  assert.deepEqual(recoveryErrors, ['pending'])
  assert.equal(JSON.parse(await readFile(jobPath, 'utf8')).sessionId, f.id)
  assert.equal(f.state.cache, true)

  f.ctx.sessionProjectionCache = cache
  table.delete = removeCache
  const retry = await reopened.preview(f.id)
  assert.equal(retry.pending, true)
  assert.deepEqual(await reopened.remove(f.id, retry.token), {status: 'removed'})
  assert.equal(lstatSync(jobPath, { throwIfNoEntry: false }), undefined)
  assert.equal(f.state.cache, false)
  assert.equal(f.state.indexed, false)
  assert.equal(f.state.linked, false)
  assert.deepEqual(f.state.emitted, [['api-session/removed', f.id]])
  assert.equal(await readFile(f.artifact, 'utf8'), 'uncommitted worktree result')
})

test('ordinary deletion blocks a retained session and completes the same legacy approval when the session is released', async t => {
  const f = await fixture(t)
  const directory = join(f.root, 'pending')
  const jobPath = join(directory, f.id + '.json')
  const deletion = createSessionDeletion(f.deletion, {
    sessionRemovalImpact: async () => ({directories: [], workbenches: []}),
    forgetSession: async (id, remove) => { assert.equal(id, f.id); await remove() },
  }, directory)
  const preview = await deletion.preview(f.id)
  f.state.live = true
  await assert.rejects(deletion.preview(f.id), {code: 'busy', message: /无法释放/})
  await assert.rejects(deletion.remove(f.id, preview.token), {code: 'busy', message: /无法释放/})
  assert.equal(f.state.archived, false)
  assert.equal(lstatSync(jobPath, {throwIfNoEntry: false}), undefined)
  assert.equal(await readFile(f.path, 'utf8'), 'current chat')

  const {revision} = await f.deletion.preview(f.id)
  await mkdir(directory)
  await writeFile(jobPath, JSON.stringify({sessionId: f.id, revision}))
  f.state.live = false
  const confirmed = await deletion.preview(f.id)
  assert.deepEqual(await deletion.remove(f.id, confirmed.token), {status: 'removed'})
  assert.equal(lstatSync(jobPath, {throwIfNoEntry: false}), undefined)
  assert.equal(lstatSync(f.path, {throwIfNoEntry: false}), undefined)
  assert.equal(await readFile(f.artifact, 'utf8'), 'uncommitted worktree result')
})

test('deleting an adopted group keeps shared chats, Git commits, worktrees and saved artifacts', async t => {
  const f = await fixture(t, 'session-comparison-owned-1')
  const child = await fixture(t, 'session-child')
  const observe = child.ctx.sessionQuery.observeSession
  child.ctx.sessionQuery.observeSession = async id => {
    const observation = await observe(id)
    return {...observation, header: {...observation.header, origin: 'subagent', parentSession: f.id}}
  }
  f.ctx.subagents.listDescendants = async () => [
    lstatSync(child.path, {throwIfNoEntry: false})
      ? {id: child.id, parentId: f.id, kind: 'child', mode: 'one-shot'}
      : {id: child.id, parentId: f.id, kind: 'diagnostic', reason: 'unavailable'},
  ]
  const git = (...args) => execFileSync('git', ['-C', f.cwd, ...args], {encoding: 'utf8'}).trim()
  git('init', '-q')
  git('-c', 'user.name=Qask Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Base')
  const head = git('rev-parse', 'HEAD')
  const linked = join(f.root, 'linked-checkout')
  git('worktree', 'add', '-q', '-b', 'kept-result', linked)
  const uncommitted = join(linked, 'dirty.txt')
  await writeFile(uncommitted, 'keep this unfinished work')
  const store = new ComparisonStore(join(f.root, 'comparisons'))
  const comparisons = new ComparisonService(f.ctx, {store, validateModel: async () => {}})
  const adapterFor = id => id === child.id ? child.deletion : f.deletion
  const deleted = []
  let rootBusy = true
  const deletion = createWorkbenchSessionDeletion({
    ...f.deletion,
    preview: (id, options) => adapterFor(id).preview(id, options),
    async remove(id, options) {
      if (id === f.id && rootBusy) {
        rootBusy = false
        throw Object.assign(new Error('workspace still retains the root'), {name: 'WorkspaceActiveSessionError'})
      }
      const existed = await adapterFor(id).preview(id, options).catch(error => {
        if (error.code !== 'not-found') throw error
      })
      await adapterFor(id).remove(id, options)
      if (existed) deleted.push(id)
    },
  }, comparisons)
  const mainline = 'ordinary-source'
  const shared = 'session-comparison-shared-1'
  const route = (id, sessionId, cwd) => ({id, sessionId, attempt: 1, cwd, dispatches: [], phase: 'completed'})
  const selected = {routeId: 'owned', sessionId: f.id, priorSessionId: mainline, selectedAt: new Date().toISOString()}
  await store.update(db => {
    db.runs.push({
      id: 'adopted-group', taskId: mainline, sourceSessionId: mainline, sourceCwd: f.cwd, entry: 'task',
      conversationStarted: true, workbenchName: 'Adopted result', phase: 'ready', selection: selected,
      routes: [route('owned', f.id, linked), route('shared', shared, f.cwd), route('mainline', mainline, f.cwd)],
    }, {
      id: 'dependent-group', taskId: shared, sourceSessionId: shared, sourceCwd: f.cwd, entry: 'task',
      parentRunId: 'adopted-group', conversationStarted: true, phase: 'ready',
      routes: [route('mainline', shared, f.cwd)],
    })
    db.continuations[mainline] = {runId: 'adopted-group', routeId: 'owned', sessionId: f.id}
  })
  const impact = await deletion.preview('adopted-group')
  assert.equal(impact.sessionCount, 2)
  assert.equal(impact.preservedSessionCount, 2)
  assert.ok(impact.directories.includes(linked))
  await assert.rejects(deletion.remove('adopted-group', 'incorrect-token'), {code: 'stale'})
  assert.ok(lstatSync(f.path, {throwIfNoEntry: false}))
  assert.deepEqual(await deletion.remove('adopted-group', impact.token), {status: 'pending'})
  assert.deepEqual(deleted, [child.id])
  assert.ok(lstatSync(f.path, {throwIfNoEntry: false}))
  const remaining = await deletion.preview('adopted-group')
  assert.equal(remaining.sessionCount, 1)
  assert.deepEqual(await deletion.remove('adopted-group', remaining.token), {status: 'removed'})
  assert.deepEqual(deleted, [child.id, f.id])
  assert.equal(lstatSync(child.path, {throwIfNoEntry: false}), undefined)
  const db = await store.read()
  assert.deepEqual(db.runs.map(run => run.id), ['dependent-group'])
  assert.equal(db.runs[0].sourceSessionId, shared)
  assert.equal(db.runs[0].parentRunId, undefined)
  assert.equal(db.continuations[mainline], undefined)
  assert.equal(lstatSync(f.path, {throwIfNoEntry: false}), undefined)
  assert.equal(lstatSync(f.oldPath, {throwIfNoEntry: false}), undefined)
  assert.equal(git('rev-parse', 'kept-result'), head)
  assert.ok(git('worktree', 'list', '--porcelain').includes('branch refs/heads/kept-result'))
  assert.equal(await readFile(uncommitted, 'utf8'), 'keep this unfinished work')
  assert.equal(await readFile(f.artifact, 'utf8'), 'uncommitted worktree result')
  assert.equal(await readFile(f.localArtifact, 'utf8'), '<svg/>')
})

test('group deletion blocks retained sessions, and recovery rechecks a confirmed history and writer lease', async t => {
  const f = await fixture(t, 'session-comparison-owned-1')
  const store = new ComparisonStore(join(f.root, 'comparisons'))
  const setup = () => {
    const comparisons = new ComparisonService(f.ctx, {store, validateModel: async () => {}})
    return {comparisons, deletion: createWorkbenchSessionDeletion(f.deletion, comparisons)}
  }
  const first = setup()
  await store.update(db => db.runs.push({
    id: 'legacy-group', taskId: 'standalone-legacy-group', sourceSessionId: 'standalone-legacy-group',
    sourceCwd: f.cwd, entry: 'standalone', conversationStarted: true, phase: 'ready',
    routes: [{id: 'owned', attempt: 1, sessionId: f.id, cwd: f.cwd, dispatches: []}],
  }))
  f.state.live = f.state.busy = true
  await assert.rejects(first.deletion.preview('legacy-group'), {code: 'busy'})
  f.state.busy = false
  await assert.rejects(first.deletion.preview('legacy-group'), {code: 'busy', message: /无法释放/})
  f.state.live = false
  const initial = await first.deletion.preview('legacy-group')
  f.state.live = true
  await assert.rejects(first.deletion.remove('legacy-group', initial.token), {code: 'busy', message: /无法释放/})
  assert.deepEqual(await first.comparisons.pendingWorkbenchDeletions(), [])
  assert.equal(f.state.archived, false)

  // An older installation could persist this approval while the writer was live.
  const {revision} = await f.deletion.preview(f.id)
  await store.update(db => { db.runs[0].workbenchDeletion = [{sessionId: f.id, revision}] })
  await assert.rejects(first.comparisons.get('legacy-group'), {code: 'busy'})
  f.state.live = false
  await writeFile(f.path, 'a new message after confirmation')
  const errors = []
  const restarted = setup()
  await restarted.deletion.resume(error => errors.push(error.code))
  assert.deepEqual(errors, ['stale'])
  assert.equal(await readFile(f.path, 'utf8'), 'a new message after confirmation')
  const retry = await restarted.deletion.preview('legacy-group')
  const acquire = f.ctx.sessionPersistence.acquireLease
  f.ctx.sessionPersistence.acquireLease = async () => {
    throw Object.assign(new Error('writer still holds the lease'), {name: 'SessionAlreadyOwnedError'})
  }
  assert.deepEqual(await restarted.deletion.remove('legacy-group', retry.token), {status: 'pending'})
  f.ctx.sessionPersistence.acquireLease = acquire
  const secondRestart = setup()
  await secondRestart.deletion.resume(error => errors.push(error.code))
  assert.deepEqual(errors, ['stale'])
  assert.deepEqual(await secondRestart.comparisons.pendingWorkbenchDeletions(), [])
  assert.equal(lstatSync(f.path, {throwIfNoEntry: false}), undefined)
})

test('refuses a loaded or active session, stale confirmation, or an unverified second generation', async t => {
  const f = await fixture(t)
  const preview = await f.deletion.preview(f.id)
  f.state.live = true
  assert.equal((await f.deletion.preview(f.id)).requiresRestart, true)
  await assert.rejects(f.deletion.remove(f.id), { code: 'busy' })
  f.state.busy = true
  assert.ok((await f.deletion.preview(f.id)).blockedReason)
  await assert.rejects(f.deletion.archive(f.id), { code: 'busy' })
  f.state.live = f.state.busy = false
  await writeFile(f.path, 'conversation grew')
  await assert.rejects(f.deletion.remove(f.id, { expectedRevision: preview.revision }), { code: 'stale' })
  f.ctx.sessionPersistence.readGenerationHeader = async selected => selected.sourceVersion === 4 ? { header: { id: f.id } } : undefined
  await assert.rejects(f.deletion.remove(f.id), { code: 'unsupported' })
  assert.equal(await readFile(f.oldPath, 'utf8'), 'old chat')
  assert.equal(await readFile(f.path, 'utf8'), 'conversation grew')
  assert.equal(f.state.lease, false)
  assert.equal(f.state.archived, false)
})

test('does not pass an artifact path disguised as a lock to the host writer lease', async t => {
  const f = await fixture(t)
  await symlink(f.artifact, join(f.recordDirectory, 'session.lock'))
  await assert.rejects(f.deletion.remove(f.id), { code: 'unsupported' })
  assert.equal(await readFile(f.artifact, 'utf8'), 'uncommitted worktree result')
  assert.equal(await readFile(f.path, 'utf8'), 'current chat')
})


test('an owned idle Agent is released through its lifecycle before permanent deletion', async t => {
  const f = await fixture(t)
  f.state.live = true
  let releases = 0
  const deletion = createNativeSessionDeletion(f.ctx, {
    canReleaseIdle: id => id === f.id,
    releaseIdle: async id => {
      assert.equal(id, f.id)
      assert.equal(await readFile(f.path, 'utf8'), 'current chat')
      assert.equal(f.state.lease, false, 'writer ownership is released before acquiring a deletion lease')
      releases++
      f.state.live = false
    },
  })
  const preview = await deletion.preview(f.id)
  assert.equal(preview.requiresRestart, false)
  f.state.busy = true
  await assert.rejects(deletion.remove(f.id, {expectedRevision: preview.revision}), {code: 'busy'})
  assert.equal(releases, 0)
  f.state.busy = false
  await deletion.remove(f.id, {expectedRevision: preview.revision})
  assert.equal(releases, 1)
  assert.equal(lstatSync(f.path, {throwIfNoEntry: false}), undefined)
  assert.equal(await readFile(f.artifact, 'utf8'), 'uncommitted worktree result')
})

test('changed revision or incomplete lifecycle release never deletes a live session log', async t => {
  const f = await fixture(t)
  f.state.live = true
  let releases = 0
  const deletion = createNativeSessionDeletion(f.ctx, {
    canReleaseIdle: () => true,
    releaseIdle: async () => { releases++ },
  })
  const preview = await deletion.preview(f.id)
  await writeFile(f.path, 'newer chat')
  await assert.rejects(deletion.remove(f.id, {expectedRevision: preview.revision}), {code: 'stale'})
  assert.equal(releases, 0)
  await assert.rejects(deletion.remove(f.id), {code: 'busy'})
  assert.equal(releases, 1)
  assert.equal(await readFile(f.path, 'utf8'), 'newer chat')
})

test('only a specifically verified parent permits deleting a cold subagent session', async t => {
  const f = await fixture(t)
  const observe = f.ctx.sessionQuery.observeSession
  f.ctx.sessionQuery.observeSession = async id => {
    const observation = await observe(id)
    observation.header.origin = 'subagent'
    observation.header.parentSession = 'verified-parent'
    return observation
  }
  await assert.rejects(f.deletion.preview(f.id), {code: 'unsupported'})
  const denied = createNativeSessionDeletion(f.ctx, {allowSubagent: () => false})
  await assert.rejects(denied.remove(f.id), {code: 'unsupported'})
  const allowed = createNativeSessionDeletion(f.ctx, {
    allowSubagent: (id, parent) => id === f.id && parent === 'verified-parent',
  })
  const preview = await allowed.preview(f.id)
  await allowed.remove(f.id, {expectedRevision: preview.revision})
  assert.equal(lstatSync(f.path, {throwIfNoEntry: false}), undefined)
})

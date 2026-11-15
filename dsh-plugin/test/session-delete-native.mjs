import assert from 'node:assert/strict'
import { lstatSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createNativeSessionDeletion } from '../lib/session-delete-native.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'qask-delete-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const id = 'session-test-delete'
  const sessions = join(root, 'sessions')
  const recordDirectory = join(sessions, 'project', id)
  const cwd = join(root, 'worktree')
  await Promise.all([mkdir(recordDirectory, { recursive: true }), mkdir(cwd)])
  const path = join(recordDirectory, 'session.v4.jsonl.zstd')
  const oldPath = join(recordDirectory, 'session.v3.jsonl.zstd')
  const artifact = join(cwd, 'result.txt')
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
      async stat() {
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
    sessionProjectionCache: { table: { delete: async () => { state.cache = false } } },
  }
  return { id, root, path, oldPath, cwd, recordDirectory, artifact, localArtifact, state, ctx,
    deletion: createNativeSessionDeletion(ctx) }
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

import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createNativeConversationDrafts} from '../lib/native-conversation-drafts.js'

function fixture(t, openReference = () => ({ready: Promise.resolve()})) {
  const values = new Map()
  const key = id => 'dsh.conversation.' + id
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: storage})
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  const inputs = new Map()
  const leases = []
  const disposers = []
  function shell(id, draft = '', phase = 'plain', attachmentIds = []) {
    const listeners = new Set()
    const input = {
      draftSnapshot: draft,
      state: {
        getSnapshot: () => ({draft: typeof input.draftSnapshot === 'string' ? input.draftSnapshot : input.draftSnapshot.text, attachmentIds, phase, queue: []}),
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      },
      change: () => { for (const fn of listeners) fn() },
      actions: {persistDraft: () => storage.setItem(key(id), JSON.stringify({draft: input.draftSnapshot, view: 'chat'}))},
      setDraft: doc => { input.draftSnapshot = doc },
    }
    inputs.set(id, input)
    return input
  }
  const ctx = {
    sessions: {
      binding: id => inputs.has(id) ? {ctx: id} : undefined,
      retain: id => {
        const opening = openReference()
        const ref = {id, ready: opening.ready, released: 0, release() { ref.released++; opening.release?.() }}
        leases.push(ref)
        return ref
      },
    },
    get: () => ({input: {for: id => inputs.get(id)}}),
    effect: fn => disposers.push(fn()),
  }
  const adapter = () => createNativeConversationDrafts(ctx)
  const run = {id: 'run', routes: [{id: 'a', sessionId: 'original-a', title: '窗口 A'}, {id: 'b', sessionId: 'original-b', title: '窗口 B'}]}
  const prepared = (ids = ['a', 'b']) => ({id: run.id,
    adoptionRound: {decisionId: 'selected', baseCommit: 'base', ready: ids.length === 2, routeIds: ['a', 'b'],
      bindings: Object.fromEntries(run.routes.map(({id, sessionId}) => [id, {sourceSessionId: sessionId, ...(ids.includes(id) && {sessionId: 'next-' + id})}]))},
    routes: run.routes.map(route => ({...route, sessionId: ids.includes(route.id) ? 'next-' + route.id : route.sessionId})),
  })
  return {values, key, storage, inputs, shell, leases, dispose: () => disposers.forEach(fn => fn()), adapter, run, prepared}
}

test('forked native composers recover rich drafts after partial preparation and never overwrite or resurrect a target draft', t => {
  const {key, storage, inputs, shell, adapter, run, prepared} = fixture(t)
  const draft = {text: '/review @README\n> previous reply', command: {token: '/review'},
    references: [{source: 'file', ref: 'README', offset: 8, length: 7, label: 'README', clipboardText: '@README', appearance: 'file'}],
    quotes: [{offset: 16, length: 16, text: 'previous reply'}]}
  shell('original-a', draft)
  shell('original-b', 'old B')
  adapter().captureRoundDrafts(run, 'selected')
  const target = shell('next-a')
  adapter().restoreRoundDrafts(prepared(['a']))
  assert.deepEqual(target.draftSnapshot, draft)
  assert.deepEqual(JSON.parse(storage.getItem(key('original-a'))).draft, draft)
  assert.deepEqual(JSON.parse(storage.getItem(key('next-a'))).draft, draft)
  assert.equal(storage.getItem(key('next-b')), null)

  target.setDraft('')
  target.actions.persistDraft()
  inputs.clear() // A renderer reload drops the native scopes.
  storage.setItem(key('next-b'), JSON.stringify({draft: 'typed directly in the new session', view: 'chat'}))
  adapter().restoreRoundDrafts(prepared())
  adapter().captureRoundDrafts(run, 'selected') // Retry from a stale view after losing the first response.
  adapter().restoreRoundDrafts(prepared())
  adapter().captureRoundDrafts(prepared(), 'selected')
  adapter().restoreRoundDrafts(prepared())
  assert.equal(JSON.parse(storage.getItem(key('next-a'))).draft, '')
  assert.equal(JSON.parse(storage.getItem(key('next-b'))).draft, 'typed directly in the new session')
  assert.equal(JSON.parse(storage.getItem(key('original-b'))).draft, 'old B')
})

test('unmounted native drafts reach exactly the bound replacement session; live edits while preparing take precedence', t => {
  const {key, storage, shell, adapter, run, prepared} = fixture(t)
  storage.setItem(key('original-a'), JSON.stringify({draft: 'saved chat text', view: 'history'}))
  const b = shell('original-b')
  adapter().captureRoundDrafts(run, 'selected')
  b.setDraft('typed while Git was preparing')
  const wrong = prepared()
  wrong.adoptionRound.bindings.a.sourceSessionId = 'a-different-conversation'
  adapter().restoreRoundDrafts(wrong)
  assert.equal(storage.getItem(key('next-a')), null)
  assert.equal(JSON.parse(storage.getItem(key('next-b'))).draft, 'typed while Git was preparing')
  adapter().restoreRoundDrafts(prepared())
  assert.equal(JSON.parse(storage.getItem(key('next-a'))).draft, 'saved chat text')
})

test('round preflight leaves browser attachments and busy composers on the original session and permits retry', t => {
  const {key, storage, shell, adapter, run, prepared} = fixture(t)
  const ids = ['browser-owned-upload']
  shell('original-a', 'with file', 'plain', ids)
  shell('original-b', 'still sending', 'submitting')
  assert.throws(() => adapter().captureRoundDrafts(run, 'selected'), /窗口 A.*附件/)
  assert.deepEqual(ids, ['browser-owned-upload'])
  assert.equal(storage.getItem(key('next-a')), null)
  ids.length = 0
  assert.throws(() => adapter().captureRoundDrafts(run, 'selected'), /窗口 B.*处理输入/)
  shell('original-b', 'recovered')
  adapter().captureRoundDrafts(run, 'selected')
  adapter().restoreRoundDrafts(prepared())
  assert.equal(JSON.parse(storage.getItem(key('next-b'))).draft, 'recovered')
})

test('closing native panes retains only browser-owned drafts and releases the scope after removal or plugin disposal', async t => {
  const {shell, leases, dispose, adapter, run} = fixture(t)
  const actions = adapter()
  shell('plain', 'text only')
  shell('empty')
  const ids = ['browser-only-file']
  const a = shell('original-a', 'unsent text', 'plain', ids)
  for (const id of ['plain', 'empty', 'original-a', 'original-a']) assert.equal(actions.preserveNativeDraft(id), true)
  assert.deepEqual(leases.map(ref => ref.id), ['original-a'])
  assert.throws(() => actions.captureRoundDrafts(run, 'selected'), /窗口 A.*附件/)
  assert.equal(leases[0].released, 0)
  ids.length = 0
  a.change()
  await Promise.resolve()
  assert.equal(leases[0].released, 1)
  ids.push('another-file')
  assert.equal(actions.preserveNativeDraft('original-a'), true)
  dispose()
  await Promise.resolve()
  assert.deepEqual(leases.map(ref => ref.released), [1, 1])
  assert.equal(actions.preserveNativeDraft('original-a'), false)
  assert.equal(leases.length, 2)
})

test('an attachment added during Git preparation keeps its original session accessible before the new composer is restored', async t => {
  const {shell, adapter, run, prepared, key, storage, leases} = fixture(t)
  const ids = []
  const input = shell('original-b', 'check this file', 'plain', ids)
  const actions = adapter()
  actions.captureRoundDrafts(run, 'selected')
  ids.push('new-browser-file')
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.throws(() => actions.restoreRoundDrafts(prepared()), { sessionId: 'original-b', message: /窗口 B.*打开原会话/ })
  }
  assert.deepEqual(leases.map(r => r.id), ['original-b'])
  assert.deepEqual(ids, ['new-browser-file'])
  assert.equal(storage.getItem(key('next-b')), null)
  ids.length = 0
  input.change()
  await Promise.resolve()
  actions.restoreRoundDrafts(prepared())
  assert.equal(JSON.parse(storage.getItem(key('next-b'))).draft, 'check this file')
  assert.equal(leases[0].released, 1)
})

test('a released session reference cannot dispose a newer attachment lease for the same composer', async t => {
  const {shell, leases, adapter} = fixture(t, () => {
    const {promise, reject} = Promise.withResolvers()
    return {ready: promise, release: () => reject(new Error('Session reference is released'))}
  })
  const actions = adapter()
  const ids = ['first-upload']
  const input = shell('candidate', '', 'plain', ids)
  actions.preserveNativeDraft('candidate')
  ids.length = 0
  input.change()
  queueMicrotask(() => {
    ids.push('next-upload')
    actions.preserveNativeDraft('candidate')
  })
  await new Promise(setImmediate)
  assert.deepEqual(leases.map(ref => ref.released), [1, 0])
  ids.length = 0
  input.change()
  await new Promise(setImmediate)
  assert.deepEqual(leases.map(ref => ref.released), [1, 1])
})

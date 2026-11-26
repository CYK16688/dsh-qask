import assert from 'node:assert/strict'
import test from 'node:test'
import {createBroadcastSuggestions} from '../lib/broadcast-suggestions.js'

test('broadcast skills use the selected sessions’ native catalogs and ranking, without running commands', async () => {
  const ids = []
  const signal = new AbortController().signal
  const provider = createBroadcastSuggestions({skills: {
    async list({sessionId}, receivedSignal) {
      assert.equal(receivedSignal, signal)
      ids.push(sessionId)
      return {ok: true, value: {skills: [{name: 'common', description: 'skill summary'}, {name: sessionId}]}}
    },
  }}, {rankByName(items, query) { assert.equal(query, 'co'); return items }})
  assert.deepEqual(await provider.search('skill', 'co', ['a', 'b', 'a'], signal),
    [{label: '/common', insertText: '/common', description: 'skill summary', kind: 'skill'}])
  assert.deepEqual(ids, ['a','b'])
})

test('file completion intersects exact paths and kinds and quotes native mentions', async () => {
  const provider = createBroadcastSuggestions({fileReferences: {
    async list(id, query) {
      assert.equal(query, 'inner')
      return {ok: true, value: [
        {kind: 'file', path: 'doc/inner name.md'}, {kind: 'directory', path: 'inner folder'},
        {kind: 'file', path: id + '/inner.md'}, {kind: id === 'a' ? 'file' : 'directory', path: 'inner'},
        {kind: 'file', path: 'inner"quote'}, {kind: 'file', path: 'inner\ncontrol'},
      ]}
    },
  }}, {})
  assert.deepEqual(await provider.search('file', 'inner', ['a','b'], new AbortController().signal), [
    {kind:'file', label:'doc/inner name.md', insertText:'@"doc/inner name.md"'},
    {kind:'directory', label:'inner folder/', insertText:'@"inner folder/'},
  ])
})

test('host skill prefixes preserve a shared selection and use the plain search query', async () => {
  const provider = createBroadcastSuggestions({skills: {
    async list({sessionId, query}) {
      assert.equal(query, 'check')
      return {ok: true, value: {skills: [{name: 'check-work'}, {name: 'check-' + sessionId}]}}
    },
  }}, {skillPrefix: 'skill:'})
  assert.deepEqual(await provider.search('skill', 'check', ['a', 'b'], new AbortController().signal),
    [{kind: 'skill', label: '/skill:check-work', insertText: '/skill:check-work', description: undefined}])
})

test('a missing catalog or failed recipient cannot expose a partial list and aborts stay aborted', async () => {
  const provider = createBroadcastSuggestions({skills: {
    async list({sessionId}) {
      return sessionId === 'a' ? {ok:true, value:{skills:[{name:'one'}]}} : {ok:false, error:{message:'offline'}}
    },
  }}, {})
  const controller = new AbortController()
  assert.deepEqual(await provider.search('skill', '', [], controller.signal), [])
  assert.deepEqual(await provider.search('skill', '', [''], controller.signal), [])
  await assert.rejects(provider.search('skill', '', ['a','b'], controller.signal), /offline/)
  await assert.rejects(provider.search('file', '', ['a'], controller.signal), /文件列表/)
  controller.abort()
  await assert.rejects(provider.search('skill', '', ['a'], controller.signal), {name:'AbortError'})
})

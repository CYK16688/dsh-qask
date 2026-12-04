import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendNativeDraft, beginDraftSubmission, captureRoundDrafts, changeNativeDraft, discardNativeDraft, nativeDraft,
  preserveNativeDraft, readNativeDraft, restoreRoundDrafts, subscribeNativeDraft,
} from '../src/conversation-drafts.ts'

test('Pi keeps detached drafts by session and clears them only on discard or accepted send', () => {
  const session = 'original'
  const other = 'other'
  const files = [{ id: 'file-1', file: new File(['evidence'], 'notes.txt') }]
  let changed = 0
  const unsubscribe = subscribeNativeDraft(session, () => changed++)
  changeNativeDraft(session, { files })
  assert.equal(readNativeDraft(session), 'present')
  appendNativeDraft(session, 'Compare')
  appendNativeDraft(other, 'Separate')
  assert.equal(changed, 2)
  unsubscribe()
  assert.equal(preserveNativeDraft(session), true)
  assert.deepEqual(nativeDraft(session), { text: 'Compare', files })
  const failed = beginDraftSubmission(session)
  assert.equal(readNativeDraft(session), 'busy')
  assert.equal(discardNativeDraft(session), false)
  assert.equal(beginDraftSubmission(session), undefined)
  failed.finish(false)
  assert.deepEqual(nativeDraft(session), { text: 'Compare', files })
  const accepted = beginDraftSubmission(session)
  assert.deepEqual(accepted.draft, { text: 'Compare', files })
  accepted.finish(true)
  assert.equal(readNativeDraft(session), 'empty')
  assert.equal(nativeDraft(other).text, 'Separate')
  assert.equal(discardNativeDraft(other), true)
  assert.equal(readNativeDraft(other), 'empty')
})

test('round forks copy the latest text and local files once to the matching Pi session', () => {
  const decisionId = 'decision'
  const original = {id: 'test-run', routes: [{id: 'a', title: '窗口 A', sessionId: 'round-source'}]}
  const route = {id: 'a', title: '窗口 A', sessionId: 'round-target'}
  const rebound = {...original, routes: [route], adoptionRound: {decisionId, ready: true, baseCommit: 'commit',
    bindings: {a: {sessionId: route.sessionId, sourceSessionId: original.routes[0].sessionId}}}}
  const file = {id: 'f', file: new File(['content'], 'notes.txt')}
  changeNativeDraft('round-source', {text: 'before', files: [file]})
  const sending = beginDraftSubmission('round-source')
  assert.throws(() => captureRoundDrafts(original, decisionId), error => error.sessionId === 'round-source')
  sending.finish(false)
  captureRoundDrafts(original, decisionId)
  changeNativeDraft('round-source', {text: 'updated while Git prepares'})
  restoreRoundDrafts({...rebound, adoptionRound: {...rebound.adoptionRound, decisionId: 'stale'}})
  assert.equal(readNativeDraft('round-target'), 'empty')
  restoreRoundDrafts(rebound)
  assert.deepEqual(nativeDraft('round-target'), {text: 'updated while Git prepares', files: [file]})
  assert.deepEqual(nativeDraft('round-source'), nativeDraft('round-target'))
  discardNativeDraft('round-target')
  captureRoundDrafts(rebound, decisionId)
  restoreRoundDrafts(rebound)
  assert.equal(readNativeDraft('round-target'), 'empty')
  discardNativeDraft('round-source')
})

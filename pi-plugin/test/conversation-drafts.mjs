import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendNativeDraft, beginDraftSubmission, changeNativeDraft, discardNativeDraft, nativeDraft,
  preserveNativeDraft, readNativeDraft, subscribeNativeDraft,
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

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createNativeSidebarLink } from '../lib/native-sidebar-link.js'

function fixture(t, initialSession, select = () => true) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let mounted = initialSession
  let seats = []
  const selected = []
  const notices = []
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    querySelectorAll(selector) {
      assert.equal(selector, '[data-sidebar-right-session]')
      return seats
    },
  } })
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else delete globalThis.document
  })
  const ctx = { get(key) {
    if (key === 'sidebarRight') return { mounted: { getSnapshot: () => mounted } }
    if (key === 'contextMenus') return { notify: message => notices.push(message) }
  } }
  const link = createNativeSidebarLink(ctx, id => { selected.push(id); return select(id) })
  return {
    ...link, selected, notices,
    publish(id) { mounted = id },
    render(...views) {
      seats = views.map(({ id, hidden }) => ({
        getAttribute: () => id,
        closest: () => hidden ? {} : null,
      }))
    },
  }
}

test('a published native session waits for its own visible sidebar seat before replaying', t => {
  const helper = fixture(t, 'original')
  const replayed = []
  helper.afterSelection('embedded', () => replayed.push('native'))
  helper.publish('embedded')
  helper.render({ id: 'original' }, { id: 'embedded', hidden: true })
  t.mock.timers.tick(0)
  assert.deepEqual(helper.selected, ['embedded'])
  assert.deepEqual(replayed, [])

  helper.render({ id: 'embedded' })
  t.mock.timers.tick(16)
  t.mock.timers.tick(100)
  assert.deepEqual(replayed, ['native'])
  assert.deepEqual(helper.notices, [])
})

test('a newer link supersedes a pending selection and leaving the workbench cancels silently', t => {
  const helper = fixture(t)
  const replayed = []
  helper.afterSelection('first', () => replayed.push('first'))
  helper.afterSelection('second', () => replayed.push('second'))
  helper.publish('first')
  helper.render({ id: 'first' }, { id: 'second' })
  t.mock.timers.tick(0)
  assert.deepEqual(replayed, [])

  helper.publish('second')
  t.mock.timers.tick(16)
  helper.afterSelection('third', () => replayed.push('third'))
  helper.cancel()
  helper.publish('third')
  helper.render({ id: 'third' })
  t.mock.timers.tick(10_000)
  assert.deepEqual(replayed, ['second'])
  assert.deepEqual(helper.notices, [])
})

test('navigating away during a changes review cancels it even when the earlier session reopens', t => {
  const helper = fixture(t, 'candidate')
  assert.equal(helper.afterSelection('candidate', () => assert.fail('stale changes review'), true), true)
  assert.deepEqual(helper.selected, ['candidate'], 'review enters the native session from the embedded workbench')
  helper.publish('main')
  t.mock.timers.tick(0)
  helper.publish('candidate')
  helper.render({id: 'candidate'})
  t.mock.timers.tick(3_001)
  assert.deepEqual(helper.notices, [])
})

test('an already selected native session runs on a fresh turn without navigating', t => {
  const helper = fixture(t, 'current')
  helper.render({ id: 'current' })
  let ran = false
  helper.afterSelection('current', () => { ran = true })
  assert.equal(ran, false)
  t.mock.timers.tick(0)
  assert.equal(ran, true)
  assert.deepEqual(helper.selected, [])
})

test('a failed or uncommitted selection reports once and never runs the original action', t => {
  const failed = fixture(t, undefined, id => id !== 'rejected')
  const unexpected = () => assert.fail('link action executed without a native sidebar')
  failed.afterSelection('rejected', unexpected)
  assert.equal(failed.notices.length, 1)

  failed.afterSelection('slow', unexpected)
  failed.publish('slow')
  t.mock.timers.tick(3_001)
  failed.render({ id: 'slow' })
  t.mock.timers.tick(10_000)
  assert.equal(failed.notices.length, 2)
})

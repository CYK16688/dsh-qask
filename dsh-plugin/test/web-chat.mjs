import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { mountWebChatGuest } from '../lib/web-chat.js'
import { readWebChatSettings, saveWebChatSettings } from '../lib/web-chat-settings.js'

function viewport() {
  const events = new Map()
  const attributes = new Map()
  const navigations = []
  const guest = {
    style: {},
    setAttribute: (name, value) => attributes.set(name, value),
    addEventListener: (name, listener) => events.set(name, listener),
    loadURL: async url => { navigations.push(url) },
    remove: () => { guest.removed = true },
  }
  const frame = {
    ownerDocument: { createElement: name => { assert.equal(name, 'webview'); return guest } },
    appendChild: element => { assert.equal(element, guest); frame.attached = true },
  }
  return { frame, guest, attributes, navigations, events }
}

test('web chat panes attach separate native guests and release only their own lease', async () => {
  const released = []
  const openRequests = new Map()
  const workspaces = []
  const bridge = {
    acquire: async workspace => {
      workspaces.push(workspace)
      return { lease: String(workspaces.length), partition: 'native-browser-partition' }
    },
    release: async lease => { released.push(lease) },
    onOpenRequested: (lease, listener) => {
      openRequests.set(lease, listener)
      return () => openRequests.delete(lease)
    },
  }
  const first = viewport()
  const second = viewport()
  const states = [[], []]
  const closeFirst = mountWebChatGuest(bridge, first.frame, 'https://example.com/a', state => states[0].push(state))
  const closeSecond = mountWebChatGuest(bridge, second.frame, 'https://example.org/b', state => states[1].push(state))
  try {
    await setImmediate()
    assert.equal(first.attributes.get('src'), 'about:blank#1')
    assert.equal(second.attributes.get('src'), 'about:blank#2')
    assert.equal(first.attributes.get('partition'), second.attributes.get('partition'))
    assert.equal(workspaces[0], workspaces[1])
    assert.equal(first.frame.attached, true)
    assert.equal(second.frame.attached, true)

    first.events.get('dom-ready')()
    second.events.get('dom-ready')()
    await setImmediate()
    assert.deepEqual(first.navigations, ['https://example.com/a'])
    assert.deepEqual(second.navigations, ['https://example.org/b'])
    assert.deepEqual(states.map(values => values.at(-1)), ['ready', 'ready'])

    openRequests.get('2')('file:///tmp/note.txt')
    openRequests.get('2')('https://example.org/thread')
    await setImmediate()
    assert.deepEqual(second.navigations, ['https://example.org/b', 'https://example.org/thread'])

    closeFirst()
    closeFirst()
    await setImmediate()
    assert.deepEqual(released, ['1'])
    assert.equal(first.guest.removed, true)
    assert.equal(second.guest.removed, undefined)
    assert.equal(openRequests.has('1'), false)
    assert.equal(openRequests.has('2'), true)
  } finally {
    closeFirst()
    closeSecond()
  }
})

test('closing a web pane before native acquire completes releases the late lease', async () => {
  let acquired
  const released = []
  const { frame } = viewport()
  const bridge = {
    acquire: () => new Promise(resolve => { acquired = resolve }),
    release: async lease => { released.push(lease) },
    onOpenRequested: () => assert.fail('unmounted pane attached a guest'),
  }
  const close = mountWebChatGuest(bridge, frame, 'https://example.com/', () => {})
  await setImmediate()
  close()
  acquired({ lease: 'late', partition: 'native-browser-partition' })
  await setImmediate()
  assert.deepEqual(released, ['late'])
  assert.equal(frame.attached, undefined)
})

test('a stalled destination gets its own deadline and a later navigation can recover', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { frame, guest, events } = viewport()
  const states = []
  const released = []
  const bridge = {
    acquire: async () => ({ lease: 'slow', partition: 'native-browser-partition' }),
    release: async lease => { released.push(lease) },
    onOpenRequested: () => () => {},
  }
  let finishNavigation
  guest.loadURL = () => new Promise(resolve => { finishNavigation = resolve })
  const close = mountWebChatGuest(bridge, frame, 'https://example.com/chat', state => states.push(state))
  try {
    await setImmediate()
    t.mock.timers.tick(14_000)
    events.get('dom-ready')()
    await setImmediate()
    assert.equal(typeof finishNavigation, 'function')
    t.mock.timers.tick(14_999)
    assert.equal(states.at(-1), 'loading')
    t.mock.timers.tick(1)
    assert.equal(states.at(-1), 'failed', 'the website can now be retried')
    assert.deepEqual(released, [], 'loading slowly does not discard the live guest')

    finishNavigation()
    await setImmediate()
    assert.equal(states.at(-1), 'ready')

    events.get('did-start-navigation')({ isMainFrame: true, isInPlace: false })
    assert.equal(states.at(-1), 'loading')
    close()
    const beforeClose = states.length
    t.mock.timers.tick(15_000)
    events.get('dom-ready')()
    await setImmediate()
    assert.equal(states.length, beforeClose, 'a closed pane ignores the deadline and late page events')
    assert.deepEqual(released, ['slow'])
  } finally { close() }
})

test('old website slots migrate in order and subsequent layout changes preserve names and identities', () => {
  const key = 'dsh-multipane.web-chat'
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const data = new Map([[key, JSON.stringify({layout: 'triple', urls: ['https://one.example', '', 'https://two.example/chat']})]])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  } })
  try {
    const initial = readWebChatSettings()
    assert.deepEqual(initial, { layout: 'triple', sites: [
      {id: 'legacy-0', name: 'one.example', url: 'https://one.example/'},
      {id: 'legacy-2', name: 'two.example', url: 'https://two.example/chat'},
    ] })
    const [first, second] = initial.sites
    saveWebChatSettings({ sites: [{...second, name: '第二个模型'}, first] })
    saveWebChatSettings({ layout: 'single' })
    assert.deepEqual(readWebChatSettings(), { layout: 'dual', sites: [{...second, name: '第二个模型'}, first] })
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  }
})

test('web guest never evaluates a draft after a redirect or a released lease', async () => {
  const { frame, guest, events } = viewport()
  const bridge = {
    acquire: async () => ({ lease: 'dispatch', partition: 'native-browser-partition' }),
    release: async () => {},
    onOpenRequested: () => () => {},
  }
  let url = 'https://example.com/chat'
  const scripts = []
  guest.getURL = () => url
  guest.executeJavaScript = async script => { scripts.push(script); return {status: 'filled'} }
  let dispatch
  const close = mountWebChatGuest(bridge, frame, url, () => {}, value => { dispatch = value })
  try {
    await setImmediate()
    events.get('dom-ready')()
    await setImmediate()
    url = 'https://other.example/chat'
    assert.equal((await dispatch('local draft')).status, 'blocked')
    assert.equal(scripts.length, 0)
    url = 'https://example.com/chat'
    assert.equal((await dispatch('local draft')).status, 'filled')
    assert.equal(scripts.length, 1)
    const stale = dispatch
    close()
    assert.equal(dispatch, undefined)
    assert.equal((await stale('another draft')).status, 'unavailable')
    assert.equal(scripts.length, 1)
  } finally { close() }
})

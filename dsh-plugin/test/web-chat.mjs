import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createWebChatWorkbench, mountWebChatGuest } from '../lib/web-chat.js'
import { webChatPresets } from '../lib/web-chat-adapters.js'
import { readWebChatSettings, saveWebChatSettings } from '../lib/web-chat-settings.js'

function viewport() {
  const events = new Map()
  const attributes = new Map()
  const navigations = []
  function start(url) {
    events.get('did-start-navigation')({ url, isMainFrame: true, isInPlace: false })
  }
  function ready(url) {
    events.get('did-navigate')({ url })
    events.get('dom-ready')()
  }
  const guest = {
    style: {},
    setAttribute: (name, value) => attributes.set(name, value),
    addEventListener: (name, listener) => events.set(name, listener),
    loadURL: async url => {
      navigations.push(url)
      start(url)
      ready(url)
    },
    remove: () => { guest.removed = true },
  }
  const frame = {
    ownerDocument: { createElement: name => { assert.equal(name, 'webview'); return guest } },
    appendChild: element => { assert.equal(element, guest); frame.attached = true },
  }
  return { frame, guest, attributes, navigations, events, start, ready }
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
  const { frame, guest, events, ready } = viewport()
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
    ready('https://example.com/chat')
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

test('an older loadURL result does not reopen broadcasting during a newer navigation', async () => {
  const first = 'https://chatgpt.com/c/previous'
  const next = 'https://chatgpt.com/c/next'
  for (const abort of [false, true]) {
    const { frame, guest, events, start, ready } = viewport()
    const states = []
    const scripts = []
    let finish, dispatch, activeUrl = first
    const bridge = {
      acquire: async () => ({ lease: 'navigation', partition: 'native-browser-partition' }),
      release: async () => {},
      onOpenRequested: () => () => {},
    }
    guest.loadURL = url => new Promise((resolve, reject) => {
      start(url)
      finish = abort ? () => reject(Object.assign(new Error('cancelled'), { code: 'ERR_ABORTED' })) : resolve
    })
    guest.getURL = () => activeUrl
    guest.executeJavaScript = async script => { scripts.push(script); return {status: 'sent'} }
    const close = mountWebChatGuest(bridge, frame, first, state => states.push(state), value => { dispatch = value })
    try {
      await setImmediate()
      events.get('dom-ready')()
      await setImmediate()
      start(next)
      finish()
      ready(first)
      await setImmediate()
      assert.equal(states.at(-1), 'loading')
      assert.equal((await dispatch('draft')).status, 'unavailable')
      assert.deepEqual(scripts, [])

      activeUrl = next
      ready(next)
      assert.equal(states.at(-1), 'ready')
      assert.equal((await dispatch('draft')).status, 'sent')
      assert.ok(scripts[0].includes(JSON.stringify(next)))
    } finally { close() }
  }
})

test('a fill-only guest reports unconfirmed filling even after navigation to a send-capable chat', async () => {
  const configured = 'https://copilot.com/'
  const active = 'https://copilot.com/chat'
  const { frame, guest, events, start, ready } = viewport()
  let dispatch
  let attempted = false
  const bridge = {
    acquire: async () => ({ lease: 'fill-only', partition: 'native-browser-partition' }),
    release: async () => {},
    onOpenRequested: () => () => {},
  }
  guest.getURL = () => active
  guest.executeJavaScript = async () => {
    attempted = true
    throw new Error('Guest result could not be read')
  }
  const close = mountWebChatGuest(bridge, frame, configured, () => {}, value => { dispatch = value })
  try {
    await setImmediate()
    events.get('dom-ready')()
    await setImmediate()
    start(active)
    ready(active)
    assert.equal((await dispatch('draft')).status, 'fill-uncertain')
    assert.equal(attempted, true)
  } finally { close() }
})

function webBroadcastFixture(t) {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  })
  const sites = webChatPresets.slice(0, 4).map((site, index) => ({ ...site, id: String(index) }))
  const storage = new Map([['dsh-multipane.web-chat', JSON.stringify({layout: 'quad', sites})]])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } })
  return sites
}

function webBroadcastView(getBrowser = () => ({})) {
  let cursor = 0
  const slots = []
  const React = {
    createElement(type, props, ...children) { return {type, props, children} },
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
    },
    useRef(initial) {
      const index = cursor++
      return slots[index] ??= {current: initial}
    },
    useEffect(effect) {
      const index = cursor++
      if (!(index in slots)) slots[index] = effect()
    },
  }
  function find(node, test) {
    if (!node || typeof node !== 'object') return
    return test(node) ? node : node.children.map(child => find(child, test)).find(Boolean)
  }
  const WebChat = createWebChatWorkbench(React, undefined, undefined, getBrowser)
  return function render() {
    cursor = 0
    const tree = WebChat({onBack() {}})
    return {
      composer: find(tree, node => node.props?.textOnly)?.props,
      pane: id => find(tree, node => node.props?.site?.id === id).props,
      clear: find(tree, node => node.children.includes('清空草稿和状态') && node.props?.onClick)?.props.onClick,
      review: find(tree, node => typeof node.children[0] === 'string' && node.children[0].includes('确认没有发送')),
      settings: find(tree, node => node.children.includes('设置') && node.props?.onClick)?.props.onClick,
      editor: find(tree, node => node.props?.onSave)?.props,
    }
  }
}

test('a partial broadcast keeps the draft and selects only sites that can be retried', async t => {
  const sites = webBroadcastFixture(t)
  let browser
  const render = webBroadcastView(() => browser)
  assert.equal(render().composer, undefined, 'a host without an embedded browser cannot broadcast to websites')
  browser = {}
  const calls = []
  const dispatches = render().pane('0').dispatches
  function deliver(id, status) {
    dispatches.set(id, async text => {
      calls.push([id, text])
      return {status}
    })
  }
  deliver('0', 'sent')
  deliver('1', 'unavailable')
  deliver('2', 'uncertain')
  render().composer.onSelectRecipient('3', false)
  render().composer.onTextChange('broadcast draft')
  render().composer.onSend()
  await setImmediate()

  const partial = render()
  assert.equal(partial.composer.text, 'broadcast draft')
  assert.deepEqual(partial.composer.selectedPaneIds, ['1'])
  assert.deepEqual(sites.map(({id}) => partial.pane(id).result?.status), ['sent', 'unavailable', 'uncertain', undefined])

  deliver('1', 'sent')
  partial.composer.onSend()
  assert.equal(render().composer.busy, true)
  assert.deepEqual(render().composer.selectedPaneIds, ['1'], 'an in-flight retry still shows its actual recipient')
  await setImmediate()
  assert.deepEqual(calls, ['0', '1', '2', '1'].map(id => [id, 'broadcast draft']))
  const retried = render()
  assert.equal(retried.composer.text, 'broadcast draft', 'keep the original draft while one send is unconfirmed')
  assert.deepEqual(retried.composer.selectedPaneIds, [])
  assert.equal(retried.composer.sendBlocked, '没有选中的网页')
  assert.ok(retried.review)
  assert.equal(typeof retried.clear, 'function')
  retried.composer.onSend()
  await setImmediate()
  assert.equal(calls.length, 4, 'clicking with no confirmed recipient does not dispatch')
  assert.deepEqual(sites.map(({id}) => retried.pane(id).result?.status), ['sent', 'sent', 'uncertain', undefined])

  deliver('2', 'sent')
  retried.composer.onSelectRecipient('2', true)
  render().composer.onSend()
  await setImmediate()
  assert.equal(render().composer.text, '')
  assert.deepEqual(render().composer.selectedPaneIds, ['0', '1', '2'], 'normal recipient choices resume after retry')

  deliver('2', 'uncertain')
  render().composer.onTextChange('another broadcast')
  render().composer.onSend()
  await setImmediate()
  assert.equal(render().pane('2').result.status, 'uncertain')
  render().settings()
  render().editor.onSave({layout: 'quad', sites: sites.map(site =>
    site.id === '2' ? {...site, url: 'https://other.example/chat'} : site)})
  assert.equal(render().pane('2').result, undefined, 'a changed website does not inherit an old result')
  assert.deepEqual(render().composer.selectedPaneIds, [], 'a changed website is not selected for the old draft')

  render().composer.onTextChange('new draft')
  assert.deepEqual(render().composer.selectedPaneIds, [], 'editing the retained draft does not select unavailable or already sent sites')
  render().clear()
  assert.equal(render().composer.text, '')
  assert.deepEqual(render().composer.selectedPaneIds, ['0', '1', '2'], 'explicitly clearing restores manual recipient choices')
  assert.ok(sites.every(({id}) => !render().pane(id).result))
})

test('a reloaded broadcast restores its draft, recipients and delivery status without resending', async t => {
  const sites = webBroadcastFixture(t)
  const render = webBroadcastView()
  render().composer.onTextChange('draft across reload')
  render().pane('3').toggle(false)
  let restored = webBroadcastView()
  assert.equal(restored().composer.text, 'draft across reload')
  assert.deepEqual(restored().composer.selectedPaneIds, ['0', '1', '2'])
  restored().composer.onSelectRecipient('3', true)
  assert.equal(restored().pane('3').checked, true)
  restored().pane('3').toggle(false)

  const calls = []
  const pending = Promise.withResolvers()
  const dispatches = restored().pane('0').dispatches
  for (const [id, result] of [['0', {status: 'sent'}], ['1', {status: 'unavailable'}], ['2', pending.promise]]) {
    dispatches.set(id, async text => {
      calls.push([id, text])
      return result
    })
  }
  restored().composer.onSend()
  const interrupted = webBroadcastView()
  assert.equal(interrupted().composer.text, 'draft across reload')
  assert.deepEqual(interrupted().composer.selectedPaneIds, [], 'nothing is known safe to retry yet')
  assert.deepEqual(sites.map(({id}) => interrupted().pane(id).result?.status),
    ['uncertain', 'uncertain', 'uncertain', undefined])
  let unexpectedDispatches = 0
  interrupted().pane('0').dispatches.set('0', async () => {
    unexpectedDispatches += 1
    return {status: 'sent'}
  })
  interrupted().composer.onSend()
  await setImmediate()

  const partial = webBroadcastView()
  assert.equal(unexpectedDispatches, 0, 'an interrupted delivery cannot be retried by default')
  assert.deepEqual(calls, ['0', '1', '2'].map(id => [id, 'draft across reload']))
  assert.deepEqual(partial().composer.selectedPaneIds, ['1'])
  assert.deepEqual(sites.map(({id}) => partial().pane(id).result?.status), ['sent', 'unavailable', 'uncertain', undefined])
  pending.resolve({status: 'uncertain'})
  await setImmediate()

  restored = webBroadcastView()
  assert.equal(restored().composer.text, 'draft across reload')
  assert.deepEqual(restored().composer.selectedPaneIds, ['1'])
  assert.deepEqual(sites.map(({id}) => restored().pane(id).result?.status), ['sent', 'unavailable', 'uncertain', undefined])
  restored().clear()
  const cleared = webBroadcastView()
  assert.equal(cleared().composer.text, '')
  assert.deepEqual(cleared().composer.selectedPaneIds, ['0', '1', '2'])
  assert.ok(sites.every(({id}) => !cleared().pane(id).result))
})

test('a reloaded successful broadcast can clear its retained delivery status', async t => {
  const sites = webBroadcastFixture(t)
  const render = webBroadcastView()
  const dispatches = render().pane('0').dispatches
  for (const {id} of sites) dispatches.set(id, async () => ({status: 'sent'}))
  render().composer.onTextChange('all sent')
  render().composer.onSend()
  await setImmediate()
  const reloaded = webBroadcastView()
  assert.deepEqual(sites.map(({id}) => reloaded().pane(id).result?.status), ['sent', 'sent', 'sent', 'sent'])
  assert.equal(typeof reloaded().clear, 'function', 'successful delivery can still be cleared')
  reloaded().clear()
  const cleared = webBroadcastView()
  assert.equal(cleared().composer.text, '')
  assert.ok(sites.every(({id}) => !cleared().pane(id).result))
})

test('replacing or removing a site clears its exclusion while other recipient choices survive reload', t => {
  const sites = webBroadcastFixture(t)
  const render = webBroadcastView()
  const saveSites = next => {
    render().settings()
    const saved = saveWebChatSettings({layout: 'quad', sites: next})
    render().editor.onSave(saved)
  }
  render().pane('0').toggle(false)
  render().pane('1').toggle(false)
  render().pane('2').toggle(false)
  assert.deepEqual(render().composer.selectedPaneIds, ['3'])
  saveSites(sites.slice(1).map(site => site.id === '2' ? {...site, url: 'https://replacement.example/'} : site))
  assert.deepEqual(render().composer.selectedPaneIds, ['2', '3'])
  saveSites(sites)
  assert.deepEqual(render().composer.selectedPaneIds, ['0', '2', '3'])
  assert.deepEqual(webBroadcastView()().composer.selectedPaneIds, ['0', '2', '3'])
})

test('a fresh web workspace has all Qask presets in order; saved choices can remove any or all of them', () => {
  const key = 'dsh-multipane.web-chat'
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const data = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  } })
  try {
    const initial = readWebChatSettings()
    assert.equal(initial.layout, 'dual')
    assert.deepEqual(initial.sites.map(({ name, url }) => ({ name, url })), webChatPresets)
    assert.deepEqual(initial.sites.map(site => site.name), ['ChatGPT', 'Gemini', '豆包', 'Claude', 'Copilot', 'DeepSeek', 'Kimi'])
    assert.equal(new Set(initial.sites.map(site => site.id)).size, 7)
    assert.deepEqual(initial.sites, readWebChatSettings().sites)
    assert.equal(data.has(key), false)
    const selected = [{ ...initial.sites[6], name: '我的 Kimi' }, { id: 'my-site', name: '自定义', url: 'https://example.com/' }]
    saveWebChatSettings({ sites: selected, layout: 'triple' })
    assert.deepEqual(readWebChatSettings(), { layout: 'triple', sites: selected })
    saveWebChatSettings({ sites: [] })
    assert.deepEqual(readWebChatSettings().sites, [])
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  }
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

test('unreadable web preferences still open the default sites without overwriting saved data', t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  for (const getItem of [() => '{', () => { throw new Error('Storage is unavailable') }]) {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem, setItem: () => assert.fail('reading preferences must not overwrite them'),
    } })
    const {layout, sites} = readWebChatSettings()
    assert.equal(layout, 'dual')
    assert.deepEqual(sites.map(({name, url}) => ({name, url})), webChatPresets)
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

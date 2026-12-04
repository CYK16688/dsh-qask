import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import { browserLink } from '../lib/adapters.js'

const source = await readFile(new URL('../lib/dsh-client.js', import.meta.url), 'utf8')
const { plugin: { parseReply } } = instantiateClient()
assert.deepEqual(structuredClone(parseReply('{"ok":true,"value":42}', 200)), { ok: true, value: 42 })
assert.equal(parseReply('{"ok":true,"value":42}', 403).ok, false)
assert.equal(parseReply('<not-json>', 200).error.code, 'bad-reply')
assert.equal(browserLink('https://example.com'), 'https://example.com/')
assert.equal(browserLink('https://user:password@example.com'), null)
assert.equal(browserLink('javascript:alert(1)'), null)
assert.equal(browserLink('file:///private/tmp/a'), null)

function instantiateClient(React, globals = {}) {
  let plugin
  const dependencies = []
  const loader = { load({ id, factory }) {
    assert.equal(id, 'dsh-qask')
    plugin = factory((dependency) => {
      dependencies.push(dependency)
      if (dependency === '@deepseek-ai/dsh-client-ui-primitives') return {}
      assert.equal(dependency, 'react')
      return React
    })
  } }
  runInNewContext(source, { window: { __ModuleLoader__: loader }, URL, ...globals })
  return { plugin, dependencies }
}

export async function loadClient(React, globals = {}, layout = {}, context = {},
  { sidebarLabel = '请外援', strictWorkspaceAccess = false } = {}) {
  const { plugin, dependencies } = instantiateClient(React, globals)
  const { SIDEBAR_SLOT, SLOT } = plugin
  const slots = new Map()
  const panels = new Map()
  const ctx = { layout, sessions: {}, ...context, slots: {
    inject(slot, register) {
      const dispose = register()
      assert.ok([...slots.values()].some(({ spec }) => spec.name === slot))
      return dispose
    },
    register(spec, component) {
      const id = spec.name + ':' + (spec.key ?? spec.id)
      slots.set(id, { spec, component })
      if (spec.name === SLOT) panels.set(spec.key, component)
      return () => {
        slots.delete(id)
        if (spec.name === SLOT) panels.delete(spec.key)
      }
    },
    entriesOfSlot(name) {
      return [...slots.values()].filter(({ spec }) => spec.name === name).map(({ spec }) => ({ options: spec }))
    },
  } }
  if (strictWorkspaceAccess) assert.ok(plugin.inject.includes('workspaces'), 'Cordis must wait for the workspace provider')
  plugin.apply(strictWorkspaceAccess ? new Proxy(ctx, {
    get(target, key, receiver) {
      if (key === 'workspaces') throw new Error('cannot get property "workspaces" without inject')
      return Reflect.get(target, key, receiver)
    },
  }) : ctx)
  assert.deepEqual(dependencies, ['react', '@deepseek-ai/dsh-client-ui-primitives'])
  const sidebarEntries = [...slots.values()].filter(({ spec }) => spec.name === SIDEBAR_SLOT)
  const [sidebar] = sidebarEntries
  const sessionMenu = slots.get('sidebar.workspaces.session.menu.item:multipane.open-workbench')?.component
  const deleteMenu = slots.get('sidebar.workspaces.session.menu.item:multipane.delete-session')?.component
  assert.deepEqual([...panels.keys()], [sidebar.spec.id, 'multipane-web'])
  assert.equal(sidebar.spec.label(), sidebarLabel)
  assert.equal(typeof sessionMenu, 'function')
  for (const { spec, component } of slots.values()) {
    if (spec.name !== SLOT) continue
    if (spec.key !== 'multipane-web') {
      assert.ok(Object.values(spec.children).some((entry) => entry.scope === 'session'))
    }
    assert.equal(typeof component, 'function')
  }
  assert.equal(typeof sidebar.component, 'function')
  return { panels, panelId: sidebar.spec.id, sessionMenu, deleteMenu, sidebarLabel: sidebar.spec.label,
    sidebarEntries: sidebarEntries.map(({spec}) => ({id: spec.id, label: spec.label()})), parseReply: plugin.parseReply }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  test('web chat opens from the workspace menu without adding a second plugin sidebar entry', async t => {
    const React = {
      createElement: (type, props, ...children) => ({type, props, children}),
      useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
      useEffect() {},
      useRef: value => ({current: value}),
    }
    const browser = {acquire() {}, release() {}, onOpenRequested() {}}
    for (const [bridge, capable] of [[undefined, false], [{acquire() {}}, false], [browser, true]]) {
      let panelId = 'existing-panel', update, workspaceMenu
      const selected = []
      const layout = {
        panelInfo: {getSnapshot: () => ({activePanelId: panelId}), subscribe: listener => { update = listener; return () => {} }},
        selectPanel(id) { selected.push(id); panelId = id; update?.() },
      }
      const client = await loadClient(React, {
        dshDesktop: {browser: bridge},
        fetch: () => assert.fail('opening the web panel must not open a project or a workbench'),
      }, layout, {
        effect(callback, label) {
          if (label === 'multipane: panel selection') t.after(callback())
        },
        inject(keys, callback) {
          if (!keys.includes('contextMenus')) return
          callback({
            get: () => ({register(spec) {
              if (spec.target === 'workspace') workspaceMenu = spec
              return () => {}
            }}),
            effect(register) { t.after(register()) },
          })
        },
      })
      assert.deepEqual(client.sidebarEntries.map(entry => entry.id), ['multipane'])
      const action = workspaceMenu.resolve({path: '/workspace'}).find(entry => entry.id === 'web')
      assert.equal(action?.label === '网页对话', capable)
      assert.equal(typeof client.panels.get(client.panelId)({}).props.onWeb === 'function', capable)
      if (action) action.run()
      else layout.selectPanel('multipane-web')
      const web = client.panels.get('multipane-web')()
      assert.equal(web.props.standalone, true)
      if (!capable) {
        const rendered = web.type(web.props)
        assert.equal(rendered.children.length, 1)
        assert.deepEqual(Array.from(rendered.children[0].children[0].children), ['此宿主未提供内嵌浏览器'])
      }
      web.props.onBack()
      assert.deepEqual(selected, ['multipane-web', 'existing-panel'])
    }
  })

  test('first activation registers the workbench when an optional service read returns undefined', async () => {
    let mounted = 0
    let dispose
    const { panels, panelId } = await loadClient({ createElement() {} }, { document: { body: {} } }, {}, {
      get: () => undefined,
      effect(register, label) {
        if (label !== 'multipane: project workbench rows') return
        mounted++
        dispose = register()
      },
    }, { strictWorkspaceAccess: true })
    assert.equal(mounted, 1)
    assert.ok(panels.has(panelId))
    assert.equal(typeof dispose, 'function')
    dispose()
  })

  test('follows the native selection while the previous and next main views are both retained', async t => {
    const retained = new Set()
    const requests = []
    const sessionListeners = new Set()
    const selectionListeners = new Set()
    let selected = 'old'
    const workspace = { selection: {
      getSnapshot: () => selected ? {sessionId: selected} : {},
      subscribe(listener) {
        selectionListeners.add(listener)
        return () => selectionListeners.delete(listener)
      },
    } }
    const client = await loadClient({
      createElement: (type, props) => ({type, props}),
      useState: initial => [typeof initial === 'function' ? initial() : initial],
      useEffect() {},
    }, {
      AbortController,
      setTimeout() { return 1 },
      clearTimeout() {},
      setInterval() { return 1 },
      clearInterval() {},
      async fetch(url, {body}) {
        assert.equal(url, '/multipane/api/comparison.notifications')
        requests.push(JSON.parse(body).sourceSessionId)
        return {status: 200, text: async () => '{"ok":true,"value":{}}'}
      },
    }, {
      panelInfo: {getSnapshot: () => ({activePanelId: null})},
    }, {
      sessions: {list: {
        getSnapshot: () => ({byId: {
          old: {retainedBy: {mainView: Number(retained.has('old'))}},
          next: {retainedBy: {mainView: Number(retained.has('next'))}},
        }}),
        subscribe(listener) {
          sessionListeners.add(listener)
          return () => sessionListeners.delete(listener)
        },
      }},
      get: name => name === 'uiWorkspace' ? workspace : undefined,
      inject(names, callback) {
        if (names.includes('uiWorkspace')) callback({
          get: () => workspace,
          effect: register => { t.after(register()) },
        })
      },
      effect(register, label) {
        if (label === 'multipane: comparison notifications') t.after(register())
      },
    })
    const workbench = client.panels.get(client.panelId)
    await new Promise(setImmediate)
    assert.deepEqual(requests, [], 'persisted selection alone is not a mounted session')
    // Origin capture may trust the persisted selection while the conversation
    // owns the main panel; polling must keep requiring a retained view.
    assert.equal(workbench({sessionId: 'old'}).props.intent.contextSessionId, 'old',
      'the origin capture uses the persisted selection before the view is retained')

    retained.add('old')
    sessionListeners.forEach(listener => listener())
    await new Promise(setImmediate)
    assert.deepEqual(requests, ['old'])

    // rc.5 retains the next view, updates uiWorkspace.selection, then releases the old view.
    retained.add('next')
    sessionListeners.forEach(listener => listener())
    selected = 'next'
    selectionListeners.forEach(listener => listener())
    assert.equal(workbench({sessionId: 'old'}).props.intent.contextSessionId, 'next')
    await new Promise(setImmediate)
    assert.deepEqual(requests, ['old', 'next'])

    selected = undefined
    selectionListeners.forEach(listener => listener())
    assert.equal(workbench({sessionId: 'old'}).props.intent.contextSessionId, undefined)
    await new Promise(setImmediate)
    assert.deepEqual(requests, ['old', 'next'])
  })

  test('closing a standalone workbench restores the native session selected during startup', async () => {
    let selected = 'original'
    const opened = []
    const workspace = {
      selection: {getSnapshot: () => ({sessionId: selected})},
      openSession(id) { opened.push(id); selected = id },
    }
    const {panels, panelId} = await loadClient({
      createElement: (type, props) => ({type, props}),
      useState: initial => [typeof initial === 'function' ? initial() : initial],
      useEffect() {},
    }, {}, {
      panelInfo: {getSnapshot: () => ({activePanelId: null})},
      beginNavigation: () => new AbortController().signal,
      selectPanel() {},
    }, {
      sessions: {list: {getSnapshot: () => ({byId: {}})}},
      get: name => name === 'uiWorkspace' ? workspace : name === 'sidebarRight' ? {mounted: {}} : undefined,
    })
    panels.get(panelId)({}).props.onStandalone('/fixture/project')
    const workbench = panels.get('conversation')({})
    workbench.props.onOpenSession('candidate')
    workbench.props.onExit()
    assert.deepEqual(opened, ['candidate', 'original'])
    assert.equal(panels.has('conversation'), false)
  })

  let state, effect, selectedPanel, openedSession
  let requestedSession
  let includePending
  let groupRequestFailed = false
  const cwd = '/fixture/project'
  const groups = ['recent', 'last-opened'].map(id => ({
    id, entry: 'standalone', sourceCwd: cwd, members: [{ sessionId: 'member' }],
  }))
  const { panels, panelId, sessionMenu } = await loadClient({
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      if (state === undefined) state = typeof initial === 'function' ? initial() : initial
      return [state, (value) => { state = value }]
    },
    useEffect(callback) { effect = callback },
  }, {
    AbortController,
    localStorage: { getItem: (key) => key === 'dsh-multipane:last-workbench:' + cwd ? 'last-opened' : null },
    async fetch(_url, { body }) {
      const payload = JSON.parse(body)
      requestedSession = payload.sessionId
      includePending = payload.includePending
      if (groupRequestFailed) return {status: 500, text: async () => '{}'}
      const value = requestedSession === 'source' ? [{ id: 'pending', entry: 'task', sourceCwd: cwd, sourceSessionId: 'source',
        pendingPreparation: true, members: [{ sessionId: 'source' }] }] : groups
      return { status: 200, text: async () => JSON.stringify({ ok: true, value }) }
    },
  }, { selectPanel: (id) => { selectedPanel = id } }, {
    get: (name) => name === 'uiWorkspace' ? { openSession: (id) => { openedSession = id } } : undefined,
  })
  let menuOpen = true
  const menuProps = { sessionId: 'member', useMenuOpenState: () => [menuOpen, (value) => { menuOpen = value }] }
  assert.equal(sessionMenu(menuProps), null)
  const cleanup = effect()
  await new Promise(setImmediate)
  assert.equal(requestedSession, 'member')
  assert.equal(includePending, true)
  const menuItem = sessionMenu(menuProps)
  assert.equal(menuItem.children[0], '打开所属工作台')
  menuItem.props.onClick()
  assert.equal(menuOpen, false)
  assert.equal(selectedPanel, panelId)
  cleanup()
  state = undefined
  const workbench = panels.get(panelId)({})
  assert.equal(workbench.props.intent.runId, 'last-opened')
  assert.equal(workbench.props.onOpenSession('member'), true)
  assert.equal(openedSession, 'member')

  menuOpen = true
  groups.forEach(group => { group.deletionPending = true })
  assert.equal(sessionMenu(menuProps), null)
  await effect()
  await new Promise(setImmediate)
  assert.equal(sessionMenu(menuProps), null, 'deletion pending workbenches are unavailable in the native menu')
  groups.forEach(group => { delete group.deletionPending })
  effect()
  await new Promise(setImmediate)
  assert.ok(sessionMenu(menuProps))
  groupRequestFailed = true
  effect()
  await new Promise(setImmediate)
  assert.equal(sessionMenu(menuProps), null, 'a failed lookup clears the earlier native menu entry')
  groupRequestFailed = false

  state = undefined
  menuOpen = true
  const pendingProps = { ...menuProps, sessionId: 'source' }
  assert.equal(sessionMenu(pendingProps), null)
  const stopPendingMenu = effect()
  await new Promise(setImmediate)
  const pendingMenuItem = sessionMenu(pendingProps)
  assert.equal(pendingMenuItem.children[0], '继续准备请外援')
  pendingMenuItem.props.onClick()
  assert.equal(selectedPanel, panelId)
  stopPendingMenu()
  state = undefined
  const task = panels.get(selectedPanel)({})
  assert.equal(task.props.intent.runId, 'pending')
  assert.equal(task.props.intent.sourceSessionId, 'source')

  let poll, noticePanel = null
  const notices = []
  let phase = 'waiting_source'
  const incoming = await loadClient({ createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial], useEffect() {},
  }, {
    AbortController,
    setTimeout() { return 1 },
    clearTimeout() {},
    setInterval(callback) { poll = callback; return 1 },
    clearInterval() {},
    async fetch(url, {body}) {
      assert.equal(url, '/multipane/api/comparison.notifications')
      notices.push(JSON.parse(body))
      return {status: 200, text: async () => JSON.stringify({ok: true, value: {cursor: 'from-tool',
        run: {id: 'from-tool', phase, sourceSessionId: 'source', createdAt: new Date(Date.now() + 1000).toISOString()}}})}
    },
  }, {panelInfo: {getSnapshot: () => ({activePanelId: noticePanel})}, selectPanel: (id) => { noticePanel = id }}, {
    sessions: {list: {getSnapshot: () => ({byId: {source: {retainedBy: {mainView: 1}}}})}},
    effect(callback, label) { if (label === 'multipane: comparison notifications') callback() },
  })
  await new Promise(setImmediate)
  notices.length = 0
  await poll()
  assert.equal(noticePanel, null, 'waiting for source settlement does not interrupt the source panel')
  phase = 'waiting_layout'
  await poll()
  assert.deepEqual(notices, [{sourceSessionId: 'source', summaryOnly: true}, {sourceSessionId: 'source', summaryOnly: true}],
    'a deferred notice must not advance the cursor')
  assert.equal(noticePanel, 'multipane', 'a layout choice opens without a source event boundary')
  assert.equal(incoming.panels.get(noticePanel)({}).props.intent.runId, 'from-tool')

  function element() {
    const listeners = new Map()
    const attributes = new Map()
    let text = ''
    return {children: [], dataset: {}, isConnected: true,
      get textContent() { return this.children.length ? this.children.map(child => child.textContent).join('') : text },
      set textContent(value) { text = value; this.children = [] },
      append(...children) {
        for (const child of children) { child.parentNode = this; this.children.push(child) }
      },
      before(child) {
        child.parentNode = this.parentNode
        const siblings = this.parentNode.children
        siblings.splice(siblings.indexOf(this), 0, child)
      },
      prepend(...children) { this.children.unshift(...children) },
      replaceChildren(...children) { this.children = children },
      setAttribute(name, value) { attributes.set(name, value) },
      getAttribute(name) { return attributes.get(name) },
      removeAttribute(name) { attributes.delete(name) },
      toggleAttribute(name, force) { if (force) attributes.set(name, ''); else attributes.delete(name) },
      getBoundingClientRect() { return {left: 12, bottom: 34} },
      matches(selector) { return selector === ':focus-visible' },
      contains() { return false }, focus() {},
      addEventListener(type, listener) { listeners.set(type, listener) },
      removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type) },
      showModal() { this.open = true },
      close() { this.open = false; listeners.get('close')?.() },
      remove() {
        this.isConnected = false
        if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this)
      },
      dispatch(type, event) { listeners.get(type)?.(event) },
      click() { if (!this.disabled) return listeners.get('click')?.({stopPropagation() {}}) }}
  }
  function findNode(root, predicate) {
    const queue = [...(root.children ?? [])]
    while (queue.length) {
      const node = queue.shift()
      if (predicate(node)) return node
      queue.push(...(node.children ?? []))
    }
    return undefined
  }
  function dialogDocument(body) {
    const document = {
      body,
      activeElement: body,
      createElement(tag) {
        const node = element()
        node.tagName = tag.toUpperCase()
        node.focus = () => { document.activeElement = node }
        if (tag === 'dialog') {
          const showModal = node.showModal
          node.showModal = function () {
            showModal.call(this)
            findNode(this, (child) => child.autofocus && !child.disabled)?.focus()
          }
        }
        return node
      },
    }
    return document
  }
  const dialogReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect() {},
  }
  const body = element()
  const nativeDocument = dialogDocument(body)
  const trigger = nativeDocument.createElement('button')
  body.append(trigger)
  trigger.focus()
  const deleted = []
  let previewCount = 0
  const native = await loadClient(dialogReact, {
    document: nativeDocument,
    async fetch(url, args) {
      const payload = JSON.parse(args.body)
      deleted.push({url, payload})
      let value = {status: 'removed'}
      if (url.endsWith('.preview')) {
        previewCount++
        if (previewCount === 1) {
          return {status: 409, text: async () => JSON.stringify({ok: false, error: {code: 'busy', message: '会话仍在运行。'}})}
        }
        value = {title: '原生会话', directories: [previewCount === 2 ? '/tmp/native' : '/tmp/refreshed'],
          workbenches: [], token: 'token-' + previewCount}
        if (previewCount === 4) value = {title: '', directories: [], workbenches: [], token: 'token-4', pending: true}
      } else if (payload.token === 'token-2') {
        return {status: 409, text: async () => JSON.stringify({ok: false, error: {code: 'stale', message: '删除确认已过期。'}})}
      } else if (payload.token === 'token-3') {
        return {status: 409, text: async () => JSON.stringify({ok: false, error: {code: 'pending', message: '删除尚未完成，请重新核对后再试。'}})}
      }
      return {status: 200, text: async () => JSON.stringify({ok: true, value})}
    },
  }, {}, {effect() {}})
  let nativeMenuOpen = true
  const item = native.deleteMenu({sessionId: 'ordinary', useMenuOpenState: () => [nativeMenuOpen, (open) => { nativeMenuOpen = open }]})
  item.props.onClick()
  assert.equal(nativeMenuOpen, false)
  const dialog = findNode(body, (node) => node.tagName === 'DIALOG')
  assert.ok(dialog?.open, 'the native confirmation opens as a modal')
  assert.equal(nativeDocument.activeElement.textContent, '取消')
  assert.equal(dialog.getAttribute('aria-labelledby'), 'multipane-delete-title')
  assert.match(findNode(dialog, (node) => node.tagName === 'H2').textContent, /永久删除会话|永久删除「原生会话」？/)
  assert.equal(findNode(dialog, (node) => node.tagName === 'BUTTON' && node.textContent === '永久删除').disabled, true,
    'deletion waits for the preview before it can be confirmed')
  await new Promise(setImmediate)
  const confirmation = findNode(dialog, (node) => node.tagName === 'BUTTON' && node.textContent === '永久删除')
  const retryPreview = () => findNode(dialog, (node) => node.tagName === 'BUTTON' && node.textContent === '重新核对')
  const error = findNode(dialog, (node) => node.getAttribute('role') === 'alert')
  assert.equal(error.textContent, '会话仍在运行。')
  assert.doesNotMatch(dialog.textContent, /正在核对/)
  assert.equal(confirmation.disabled, true)
  assert.ok(retryPreview())
  retryPreview().click()
  await new Promise(setImmediate)
  assert.equal(confirmation.disabled, false)
  assert.ok(findNode(dialog, (node) => node.children?.some(child => child.textContent === '/tmp/native')), 'preserved locations stay visible')
  confirmation.click()
  await new Promise(setImmediate)
  assert.equal(error.textContent, '删除确认已过期。')
  assert.equal(confirmation.disabled, true)
  assert.doesNotMatch(dialog.textContent, /\/tmp\/native/)
  assert.equal(nativeDocument.activeElement, retryPreview(), 'expired confirmation focuses preview retry')
  confirmation.click()
  assert.equal(deleted.length, 3, 'the expired token cannot be submitted again')
  retryPreview().click()
  await new Promise(setImmediate)
  assert.equal(deleted.length, 4, 'refresh asks for a preview only')
  assert.equal(confirmation.disabled, false)
  assert.equal(nativeDocument.activeElement.textContent, '取消', 'the refreshed preview leaves focus on a safe action')
  assert.match(dialog.textContent, /\/tmp\/refreshed/)
  confirmation.click()
  await new Promise(setImmediate)
  assert.equal(nativeDocument.activeElement, retryPreview())
  retryPreview().click()
  await new Promise(setImmediate)
  assert.equal(confirmation.textContent, '继续永久删除')
  assert.equal(confirmation.disabled, false)
  assert.match(dialog.textContent, /此会话已确认删除。继续完成剩余步骤。/)
  confirmation.click()
  await new Promise(setImmediate)
  assert.deepEqual(deleted, [
    {url: '/multipane/api/native.session.delete.preview', payload: {sessionId: 'ordinary'}},
    {url: '/multipane/api/native.session.delete.preview', payload: {sessionId: 'ordinary'}},
    {url: '/multipane/api/native.session.delete', payload: {sessionId: 'ordinary', token: 'token-2'}},
    {url: '/multipane/api/native.session.delete.preview', payload: {sessionId: 'ordinary'}},
    {url: '/multipane/api/native.session.delete', payload: {sessionId: 'ordinary', token: 'token-3'}},
    {url: '/multipane/api/native.session.delete.preview', payload: {sessionId: 'ordinary'}},
    {url: '/multipane/api/native.session.delete', payload: {sessionId: 'ordinary', token: 'token-4'}},
  ])
  assert.deepEqual(body.children, [trigger], 'a removed session closes the dialog')
  assert.equal(nativeDocument.activeElement, trigger, 'closing restores focus to its trigger')

  const groupBody = element()
  const tree = element()
  const section = Object.assign(element(), {parentElement: tree,
    insertBefore(child) { child.parentElement = this; this.append(child) }})
  const row = Object.assign(element(), {parentElement: {parentElement: section}, closest: () => tree})
  row.setAttribute('data-row-key', 'workspace:project')
  row.setAttribute('aria-expanded', 'true')
  const nativeRows = ['archive-exclusive', 'archive-source', 'archive-pinned', 'archive-shared'].map(id => {
    const session = element()
    session.setAttribute('data-row-key', 'session:' + id)
    return session
  })
  tree.querySelectorAll = (selector) => selector.includes('workspace:') ? [row] : nativeRows
  const registeredMenus = new Map()
  const openedMenus = []
  const archiveNotices = []
  const menus = {
    register(provider) { registeredMenus.set(provider.target, provider) },
    open(target, point) { openedMenus.push(structuredClone({target, point})) },
    notify(text, success, action) { archiveNotices.push({text, success, action}) },
  }
  let nativeMenusAvailable = false
  const changeEvents = new EventTarget()
  let changeCount = 0
  changeEvents.addEventListener('qask-workbenches-changed', () => { changeCount++ })
  let reducedMotion = true
  let nextFrame
  const groupRequests = []
  const timers = new Map()
  let timerId = 0
  const navigation = []
  let activePanel = null
  let panelChanged
  let workspaceChanged
  let sessionListChanged
  let sessionRunning = false
  let workspacePath = cwd
  let disposeGroupRows
  let activeNativeSessionId
  let sessionStatuses = new Map()
  const statusListeners = new Set()
  const nativeSessionStatus = {
    getSnapshot: () => sessionStatuses,
    subscribe(listener) { statusListeners.add(listener); return () => statusListeners.delete(listener) },
  }
  function setSessionStatuses(entries) {
    sessionStatuses = new Map(entries)
    for (const listener of statusListeners) listener()
  }
  let releaseLateDelete
  const lateDelete = new Promise((resolve) => { releaseLateDelete = resolve })
  const runSidebarTimer = () => {
    assert.equal(timers.size, 1)
    const [id, {callback, delay}] = timers.entries().next().value
    timers.delete(id)
    callback()
    return delay
  }
  const flushSidebar = async () => {
    assert.equal(runSidebarTimer(), 120)
    await new Promise(setImmediate)
  }
  const memberUpdatedAt = Date.now() - 75 * 60_000
  const groupFixtures = [
    {id: 'legacy', title: '旧组合', phase: 'running'},
    {id: 'adopted', title: '已采用组合', phase: 'ready', selectedRouteId: 'chosen', canForget: false},
    {id: 'failed', title: '删除失败组合'},
    {id: 'background', title: '后台组合'},
    {id: 'task', title: '任务组合', entry: 'task', sourceSessionId: 'task-source'},
    {id: 'late', title: '延迟删除组合'},
    {id: 'dissolve', title: '待解散组合', phase: 'ready'},
    {id: 'archive', title: '归档组合', sourceSessionId: 'archive-source', updatedAt: new Date(memberUpdatedAt - 3_600_000).toISOString(), members: [
      {sessionId: 'archive-exclusive', title: '专属会话', createdByWorkbench: true},
      {sessionId: 'archive-source', title: '来源会话'},
      {sessionId: 'archive-pinned', title: '置顶会话', createdByWorkbench: true},
      {sessionId: 'archive-shared', title: '共享会话', createdByWorkbench: true},
    ]},
    {id: 'other', title: '共享所在组合', members: [{sessionId: 'archive-shared', title: '共享会话'}]},
  ].map((group) => ({entry: 'standalone', sourceCwd: cwd, ...group, workspaceId: 'project', createdAt: '2025-01-01',
    members: group.members ?? [{sessionId: group.id + '-session', title: group.title + '成员'}]}))
  let groupListBehavior = 'pending'
  let groupListRead
  const groupListReply = (value) => ({status: 200, text: async () => JSON.stringify({ok: true, value})})
  let dissolveBlocked = true
  const documentEvents = new EventTarget()
  const groupDocument = Object.assign(dialogDocument(groupBody), {
    createDocumentFragment: element,
    querySelector: () => row,
    visibilityState: 'visible',
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    removeEventListener: documentEvents.removeEventListener.bind(documentEvents),
  })
  const {panels: groupPanels} = await loadClient(dialogReact, {
    document: groupDocument,
    AbortController,
    Event,
    addEventListener: changeEvents.addEventListener.bind(changeEvents),
    dispatchEvent: changeEvents.dispatchEvent.bind(changeEvents),
    removeEventListener: changeEvents.removeEventListener.bind(changeEvents),
    matchMedia: () => ({matches: reducedMotion}),
    requestAnimationFrame(callback) { nextFrame = callback; return 1 },
    cancelAnimationFrame() { nextFrame = undefined },
    MutationObserver: class { observe() {} disconnect() {} },
    queueMicrotask,
    setTimeout(callback, delay) { timers.set(++timerId, {callback, delay}); return timerId },
    clearTimeout(id) { timers.delete(id) },
    async fetch(url, {body, signal}) {
      const method = url.split('/').at(-1)
      const payload = JSON.parse(body)
      groupRequests.push({method, payload})
      let value
      switch (method) {
        case 'comparison.workbenches':
          assert.equal(payload.archiveFilter, 'all')
          if (groupListBehavior === 'pending') return new Promise(resolve => {
            groupListRead = {signal, respond: (groups) => resolve(groupListReply(groups))}
          })
          if (groupListBehavior === 'error') {
            return {status: 500, text: async () => JSON.stringify({ok: false, error: {message: '暂时无法读取列表。'}})}
          }
          value = groupFixtures
          break
        case 'comparison.workbench.archive':
          value = {id: payload.runId, archivedAt: '2026-11-19T09:00:00.000Z'}
          groupFixtures.find(group => group.id === payload.runId).archivedAt = value.archivedAt
          break
        case 'comparison.workbench.unarchive':
          delete groupFixtures.find(group => group.id === payload.runId).archivedAt
          value = {id: payload.runId}
          break
        case 'comparison.workbench.dissolve': {
          assert.deepEqual(payload, {runId: 'dissolve'})
          if (dissolveBlocked) {
            dissolveBlocked = false
            return {status: 409, text: async () => JSON.stringify({ok: false, error: {message: '会话仍在执行，请稍后重试。'}})}
          }
          groupFixtures.splice(groupFixtures.findIndex(group => group.id === payload.runId), 1)
          value = {dissolved: true}
          break
        }
        case 'comparison.workbench.delete.preview':
          value = {title: groupFixtures.find(group => group.id === payload.runId).title, directories: ['/project'],
            workbenches: [], token: payload.runId + '-token', requiresRestart: false,
            sessionCount: 2, preservedSessionCount: 1}
          break
        case 'comparison.workbench.delete':
          if (payload.runId === 'legacy') {
            groupFixtures.find(group => group.id === payload.runId).deletionPending = true
            value = {status: 'pending'}
          } else {
            if (payload.runId === 'failed') {
              return {status: 409, text: async () => JSON.stringify({ok: false, error: {message: '删除失败'}})}
            }
            if (payload.runId === 'late') await lateDelete
            const index = groupFixtures.findIndex(group => group.id === payload.runId)
            assert.notEqual(index, -1)
            groupFixtures.splice(index, 1)
            value = {status: 'removed'}
          }
          break
        default: assert.fail('Unexpected method ' + method)
      }
      return {status: 200, text: async () => JSON.stringify({ok: true, value})}
    },
  }, {
    panelInfo: {
      getSnapshot: () => ({activePanelId: activePanel}),
      subscribe(listener) { panelChanged = listener; return () => { panelChanged = undefined } },
    },
    selectPanel(id) {
      activePanel = id
      navigation.push(['panel', id])
      panelChanged?.()
    },
  }, {
    sessions: {list: {getSnapshot: () => ({byId: {
      'archive-exclusive': {updatedAt: memberUpdatedAt, running: sessionRunning,
        retainedBy: {mainView: Number(activeNativeSessionId === 'archive-exclusive')}},
      'archive-pinned': {updatedAt: memberUpdatedAt + 3_600_000, blank: true,
        retainedBy: {mainView: Number(activeNativeSessionId === 'archive-pinned')}},
    }, projectionsBySession: {
      'archive-exclusive': {values: {subagentCatalog: [{id: 'child'}]}},
      'archive-source': {values: {subagentCatalog: [{id: 'child'}]}},
    }}), subscribe(listener) { sessionListChanged = listener; return () => { sessionListChanged = undefined } }}},
    get(name) {
      if (name === 'uiWorkspace') return {openSession(id) {
        navigation.push(['session', id])
        activeNativeSessionId = id
        if (sessionStatuses.has(id)) setSessionStatuses([...sessionStatuses].filter(([sessionId]) => sessionId !== id))
      }}
      if (name === 'contextMenus' && nativeMenusAvailable) return menus
      if (name === 'workspaces') return {list: {
        getSnapshot: () => ({pinnedSessionIds: ['archive-pinned'], items: [{workspaceId: 'project', path: workspacePath}]}),
        subscribe(listener) { workspaceChanged = listener; return () => { workspaceChanged = undefined } },
      }}
    },
    inject(names, callback) {
      if (names.includes('contextMenus')) callback({get: () => menus, effect: (register) => register()})
      if (names.includes('uiSession')) callback({get: () => ({sessionStatus: nativeSessionStatus}), effect: (register) => register()})
    },
    effect(callback, label) {
      if (label === 'multipane: project workbench rows') disposeGroupRows = callback()
      else if (label === 'multipane: panel selection') callback()
    },
  })
  function findElement(node, matches) {
    if (matches(node)) return node
    return node.children.map((child) => findElement(child, matches)).find(Boolean)
  }
  const findAction = (node, label) => findElement(node, (child) => child.getAttribute('aria-label') === label)
  function showGroup(title, runId) {
    findAction(section, '打开工作台 ' + title).click()
    assert.equal(activePanel, 'multipane')
    const {props} = groupPanels.get(activePanel)({})
    assert.equal(props.intent.runId, runId)
    props.onVisibleRun(props.intent.key, runId)
    navigation.length = 0
    return props
  }

  const currentDialog = () => findNode(groupBody, (node) => node.tagName === 'DIALOG')
  const dialogButton = (text) => findNode(currentDialog(), (node) => node.tagName === 'BUTTON' && node.textContent === text)
  const dialogHeading = () => findNode(currentDialog(), (node) => node.tagName === 'H2')
  const dialogDescription = () => findNode(currentDialog(), (node) => node.tagName === 'P')
  const dialogDetails = () => {
    const dialog = currentDialog()
    return dialog && (dialog.children[0].children[1].children.find((node) => node.className === 'dsh-comparison__session-delete-details'))
  }
  const settleGroupDialog = () => new Promise(setImmediate)

  async function prepareGroupDeletion(title) {
    const action = findAction(section, '删除组合会话「' + title + '」')
    assert.equal(action.type, 'button')
    action.click()
    assert.ok(currentDialog()?.open, 'the native confirmation opens as a modal')
    return {
      heading: dialogHeading,
      description: dialogDescription,
      details: dialogDetails,
      settle: settleGroupDialog,
    }
  }

  await flushSidebar()
  const firstGroupRead = groupListRead
  assert.equal(runSidebarTimer(), 12_000)
  await new Promise(setImmediate)
  assert.equal(firstGroupRead.signal.aborted, true, 'a stalled first read is cancelled')
  const retryGroupList = () => findAction(section, '重试加载工作台')
  assert.match(section.textContent, /无法加载工作台/)
  assert.equal(nativeRows[0].getAttribute('data-dsh-workbench-grouped-session'), undefined)
  retryGroupList().click()
  retryGroupList().click()
  await flushSidebar()
  assert.notEqual(groupListRead, firstGroupRead)
  assert.match(section.textContent, /正在重新加载工作台/)
  assert.equal(retryGroupList().getAttribute('aria-disabled'), 'true')
  retryGroupList().click()
  groupListBehavior = 'ready'
  groupListRead.respond(groupFixtures)
  await new Promise(setImmediate)
  assert.equal(retryGroupList(), undefined)
  assert.equal(timers.size, 0, 'repeated retry clicks do not queue more requests')
  const archiveGroupRow = findAction(section, '打开工作台 归档组合')
  assert.ok(archiveGroupRow)
  firstGroupRead.respond([])
  await new Promise(setImmediate)
  assert.equal(findAction(section, '打开工作台 归档组合'), archiveGroupRow, 'late timed-out data cannot replace recovered rows')
  const requestsBeforeActivity = groupRequests.length
  sessionRunning = true
  sessionListChanged()
  workspaceChanged()
  await new Promise(setImmediate)
  assert.equal(timers.size, 0, 'session activity and unchanged workspace structure do not schedule a list reload')
  assert.equal(groupRequests.length, requestsBeforeActivity)
  sessionRunning = false
  sessionListChanged()
  groupListBehavior = 'error'
  workspacePath = cwd + '/updated-project'
  workspaceChanged()
  await flushSidebar()
  assert.match(section.textContent, /工作台列表未更新/)
  assert.doesNotMatch(section.textContent, /无法加载工作台/)
  assert.ok(findAction(section, '打开工作台 归档组合'), 'already loaded workbenches are still available')
  assert.equal(nativeRows[0].getAttribute('data-dsh-workbench-grouped-session'), '')
  assert.deepEqual(archiveNotices, [], 'a background failure does not show a toast')
  groupListBehavior = 'pending'
  retryGroupList().click()
  await flushSidebar()
  assert.equal(retryGroupList().getAttribute('aria-disabled'), 'true')
  assert.ok(findAction(section, '打开工作台 归档组合'))
  groupListBehavior = 'ready'
  groupListRead.respond(groupFixtures)
  await new Promise(setImmediate)
  assert.equal(retryGroupList(), undefined)
  const groupTime = () => findElement(findAction(section, '打开工作台 归档组合'), node => node.tagName === 'TIME')
  const groupStatus = () => findAction(section, '打开工作台 归档组合').getAttribute('data-dsh-workbench-status')
  assert.equal(groupStatus(), undefined, 'idle does not display a status')
  assert.equal(groupTime().textContent, '1小时')
  assert.equal(groupTime().getAttribute('datetime'), new Date(memberUpdatedAt).toISOString(), 'recent activity includes non-blank members')
  setSessionStatuses([['archive-exclusive', {running: true, completionUnread: false}]])
  await new Promise(setImmediate)
  assert.equal(groupStatus(), 'ongoing')
  assert.equal(groupTime().textContent, '1小时', 'running marker does not replace the time')
  setSessionStatuses([
    ['archive-exclusive', {running: false, completionUnread: true}],
    ['archive-source', {running: true, completionUnread: false}],
  ])
  await new Promise(setImmediate)
  assert.equal(groupStatus(), 'ongoing', 'a running member takes priority')
  assert.match(findAction(section, '打开工作台 归档组合').getAttribute('aria-description'), /有成员完成待查看/)
  setSessionStatuses([
    ['archive-exclusive', {running: false, completionUnread: true, pendingInteraction: {kind: 'approval'}}],
    ['archive-source', {running: true, completionUnread: false, pendingInteraction: {kind: 'question'}}],
    ['child', {running: true, completionUnread: false}],
  ])
  await new Promise(setImmediate)
  assert.equal(groupStatus(), 'warning', 'pending interactions outrank running and completed')
  const warning = findAction(section, '打开工作台 归档组合')
  assert.match(warning.getAttribute('aria-description'), /待回答.*待审批.*进行中.*1 个子智能体运行中.*有成员完成待查看/)
  assert.match(warning.textContent, /2 项待处理/)
  assert.equal(groupTime(), undefined, 'pending label replaces the time')
  setSessionStatuses([['child', {running: true, completionUnread: false}]])
  await new Promise(setImmediate)
  assert.equal(groupStatus(), 'ongoing', 'a subagent can keep a group active by itself')
  setSessionStatuses([['archive-exclusive', {running: false, completionUnread: true}]])
  await new Promise(setImmediate)
  assert.equal(groupStatus(), 'done')
  assert.equal(groupTime().textContent, '1小时', 'time returns after pending interactions finish')
  assert.equal(findAction(section, '展开 归档组合').getAttribute('aria-expanded'), 'false')
  findAction(section, '展开 归档组合').click()
  const completedMember = findAction(section, '打开会话 专属会话')
  assert.equal(completedMember.getAttribute('data-dsh-workbench-status'), 'done')
  assert.equal(findElement(completedMember, node => node.tagName === 'TIME').textContent, '1小时')
  completedMember.click()
  await new Promise(setImmediate)
  assert.deepEqual(navigation.pop(), ['session', 'archive-exclusive'])
  assert.equal(groupStatus(), undefined, 'the host clears the completion after opening the session')
  assert.equal(findAction(section, '打开会话 专属会话').getAttribute('data-dsh-workbench-status'), undefined)
  assert.equal(findAction(section, '打开会话 专属会话').getAttribute('aria-current'), 'true')
  assert.equal(timers.size, 0, 'session status updates do not refetch groups')

  const completion = {running: false, completionUnread: true}
  const exclusiveCompletion = ['archive-exclusive', completion]
  const sourceCompletion = ['archive-source', completion]
  const memberStatus = title => findAction(section, '打开会话 ' + title).getAttribute('data-dsh-workbench-status')
  setSessionStatuses([exclusiveCompletion, sourceCompletion])
  const archiveView = showGroup('归档组合', 'archive')
  archiveView.onVisibleSession(archiveView.intent.key, 'archive-exclusive')
  await new Promise(setImmediate)
  assert.equal(memberStatus('专属会话'), undefined, 'the viewed pane is acknowledged even while its native flag remains set')
  assert.equal(memberStatus('来源会话'), 'done', 'the other pane remains unread')
  assert.equal(groupStatus(), 'done')

  groupDocument.visibilityState = 'hidden'
  documentEvents.dispatchEvent(new Event('visibilitychange'))
  archiveView.onVisibleSession(archiveView.intent.key, 'archive-source')
  await new Promise(setImmediate)
  assert.equal(groupStatus(), 'done', 'a hidden workbench does not acknowledge its selected pane')
  groupDocument.visibilityState = 'visible'
  documentEvents.dispatchEvent(new Event('visibilitychange'))
  await new Promise(setImmediate)
  assert.equal(groupStatus(), undefined, 'reading the last unread pane clears the group marker')
  assert.equal(groupTime().textContent, '1小时')

  setSessionStatuses([exclusiveCompletion, ['archive-source', {running: true, completionUnread: false}]])
  await new Promise(setImmediate)
  changeEvents.dispatchEvent(new Event('blur'))
  assert.equal(groupDocument.visibilityState, 'visible')
  setSessionStatuses([exclusiveCompletion, sourceCompletion])
  await new Promise(setImmediate)
  assert.equal(memberStatus('来源会话'), 'done', 'a pane completing while the DSH window is blurred remains unread')
  assert.equal(groupStatus(), 'done')
  changeEvents.dispatchEvent(new Event('focus'))
  await new Promise(setImmediate)
  assert.equal(groupStatus(), undefined, 'a focused conversation acknowledges its completion')

  setSessionStatuses([['archive-exclusive', {running: true, completionUnread: false}], sourceCompletion])
  await new Promise(setImmediate)
  assert.equal(groupStatus(), 'ongoing')
  setSessionStatuses([exclusiveCompletion, sourceCompletion])
  await new Promise(setImmediate)
  assert.equal(memberStatus('专属会话'), 'done', 'a later completion can notify again')
  archiveView.onVisibleSession(archiveView.intent.key, 'archive-exclusive')
  await new Promise(setImmediate)
  assert.equal(groupStatus(), undefined)
  findAction(section, '收起 归档组合').click()

  for (const [id, title] of [['legacy', '旧组合'], ['adopted', '已采用组合']]) {
    showGroup(title, id)
    await new Promise(setImmediate)
    assert.equal(findAction(section, '打开工作台 ' + title).getAttribute('aria-current'), 'true')
    const groupDialog = await prepareGroupDeletion(title)
    assert.equal(dialogButton('永久删除组合会话').disabled, true)
    await settleGroupDialog()
    assert.equal(groupDialog.heading().textContent, '永久删除组合会话「' + title + '」？')
    assert.match(groupDialog.description().textContent, /2 个会话的聊天消息/)
    assert.match(groupDialog.details().textContent, /独立的来源会话.*共 1 个/)
    assert.match(groupDialog.details().textContent, /原项目、工作树、分支和未提交的改动都会保留/)
    assert.ok(findNode(groupDialog.details(), (node) => node.textContent === '/project'))
    assert.deepEqual(groupRequests.at(-1), {method: 'comparison.workbench.delete.preview', payload: {runId: id}})
    dialogButton('永久删除组合会话').click()
    await settleGroupDialog()
    assert.deepEqual(groupRequests.at(-1), {method: 'comparison.workbench.delete', payload: {runId: id, token: id + '-token'}})
    if (id === 'legacy') {
      assert.deepEqual(navigation, [], 'pending deletion keeps the visible group open')
      assert.ok(currentDialog(), 'pending deletion keeps the dialog open')
      assert.equal(groupDialog.description().textContent, '重新核对后再确认删除。')
      assert.match(currentDialog().textContent, /删除尚未完成，请重新核对后再试。/)
      assert.doesNotMatch(currentDialog().textContent, /重启|退出并重新打开|已安排/)
      assert.equal(dialogButton('永久删除组合会话').disabled, true)
      const status = findNode(currentDialog(), (node) => node.getAttribute?.('role') === 'status')
      assert.equal(status.hidden, true, 'pending deletion hides the in-progress announcement')
      assert.equal(groupDocument.activeElement, dialogButton('重新核对'), 'incomplete deletion focuses retry')
      dialogButton('取消').click()
    } else {
      assert.deepEqual(navigation, [['panel', null]], 'removing the visible standalone group returns to the native panel')
    }
    await settleGroupDialog()
    assert.equal(currentDialog(), undefined)
    await flushSidebar()
    assert.equal(groupRequests.at(-1).method, 'comparison.workbenches')
    assert.equal(Boolean(findAction(section, '删除组合会话「' + title + '」')), id === 'legacy')
  }
  assert.ok(findElement(section, (child) => child.textContent === '待删除'))
  assert.equal(findAction(section, '打开工作台 旧组合').disabled, true)
  assert.equal(findAction(section, '打开会话 旧组合成员').disabled, true)
  const retry = await prepareGroupDeletion('旧组合')
  assert.deepEqual(groupRequests.at(-1), {method: 'comparison.workbench.delete.preview', payload: {runId: 'legacy'}})
  dialogButton('取消').click()
  await settleGroupDialog()

  showGroup('删除失败组合', 'failed')
  const failed = await prepareGroupDeletion('删除失败组合')
  await settleGroupDialog()
  dialogButton('永久删除组合会话').click()
  await settleGroupDialog()
  assert.ok(currentDialog(), 'a failed deletion keeps the dialog open')
  assert.match(findNode(currentDialog(), (node) => node.getAttribute?.('role') === 'alert').textContent, /删除失败/)
  assert.deepEqual(navigation, [], 'failed deletion keeps the visible group open')
  dialogButton('取消').click()
  await settleGroupDialog()

  const background = await prepareGroupDeletion('后台组合')
  await settleGroupDialog()
  dialogButton('永久删除组合会话').click()
  await settleGroupDialog()
  assert.equal(currentDialog(), undefined)
  assert.deepEqual(navigation, [], 'removing a background group keeps the visible group open')
  await flushSidebar()

  showGroup('任务组合', 'task')
  const taskDialog = await prepareGroupDeletion('任务组合')
  await settleGroupDialog()
  assert.ok(taskDialog.heading())
  dialogButton('永久删除组合会话').click()
  await settleGroupDialog()
  assert.deepEqual(navigation, [['panel', null], ['session', 'task-source']], 'removing the visible task returns to its source')
  await flushSidebar()

  const lateView = showGroup('延迟删除组合', 'late')
  const late = await prepareGroupDeletion('延迟删除组合')
  await settleGroupDialog()
  dialogButton('永久删除组合会话').click()
  assert.equal(groupRequests.at(-1).payload.runId, 'late')
  let escapePrevented = false
  currentDialog().dispatch('cancel', {preventDefault() { escapePrevented = true }})
  assert.equal(escapePrevented, true)
  assert.equal(currentDialog().open, true, 'Escape cannot close the dialog while deletion is in progress')
  lateView.onExit()
  assert.equal(activePanel, null)
  releaseLateDelete()
  await settleGroupDialog()
  assert.equal(currentDialog(), undefined)
  assert.deepEqual(navigation, [['panel', null]], 'a late deletion result does not navigate again after leaving the panel')
  await flushSidebar()

  nativeMenusAvailable = true
  changeEvents.dispatchEvent(new Event('qask-workbenches-changed'))
  await flushSidebar()
  const menuTarget = registeredMenus.get('qask.workbench')
  assert.deepEqual(Array.from(menuTarget.resolve({runId: 'archive'}), action => action.label),
    ['重命名', '归档', '解散组合，保留会话', '永久删除组合会话'])
  assert.deepEqual(Array.from(menuTarget.resolve({runId: 'legacy'}), action => action.label), ['永久删除组合会话'])
  const name = findAction(section, '打开工作台 归档组合')
  const label = name.children[0]
  Object.assign(label, {scrollLeft: 0, scrollWidth: 150, clientWidth: 100})
  name.dispatch('focus')
  assert.equal(label.scrollLeft, 50, 'keyboard focus reveals the end immediately with reduced motion')
  name.dispatch('blur')
  assert.equal(label.scrollLeft, 0)
  reducedMotion = false
  const nameRow = findElement(section, child => child.children.includes(name))
  nameRow.dispatch('pointerenter', {pointerType: 'mouse'})
  nextFrame(100)
  nextFrame(1100)
  assert.equal(label.scrollLeft, 30, 'pointer hover scrolls at the native speed')
  nextFrame(2100)
  assert.equal(label.scrollLeft, 50)
  nameRow.dispatch('pointerleave')
  assert.equal(label.scrollLeft, 0)
  let keyboardMenuHandled = false
  name.dispatch('keydown', {key: 'F10', shiftKey: true, stopPropagation() {}, preventDefault() { keyboardMenuHandled = true }})
  assert.equal(keyboardMenuHandled, true)
  assert.deepEqual(openedMenus.at(-1), {target: {kind: 'qask.workbench', value: {runId: 'archive', displayTitle: '归档组合'}},
    point: {x: 12, y: 34}})
  const exclusiveMember = findAction(section, '打开会话 专属会话')
  exclusiveMember.dispatch('contextmenu', {clientX: 31, clientY: 51, preventDefault() {}, stopPropagation() {}})
  assert.deepEqual(openedMenus.at(-1), {target: {kind: 'session', value: {sessionId: 'archive-exclusive', displayTitle: '专属会话'}},
    point: {x: 31, y: 51}})
  findAction(section, '更多操作 专属会话').click()
  assert.deepEqual(openedMenus.at(-1), {target: {kind: 'session', value: {sessionId: 'archive-exclusive', displayTitle: '专属会话'}},
    point: {x: 12, y: 34}})
  assert.equal(nativeRows[0].getAttribute('data-dsh-workbench-grouped-session'), '')
  const beforeArchiveEvent = changeCount
  findAction(section, '归档组合会话 归档组合').click()
  await new Promise(setImmediate)
  assert.deepEqual(groupRequests.at(-1), {method: 'comparison.workbench.archive', payload: {runId: 'archive'}})
  assert.equal(changeCount, beforeArchiveEvent + 1, 'successful archive refreshes both views through the shared event')
  await flushSidebar()
  assert.equal(findAction(section, '打开工作台 归档组合'), undefined)
  assert.ok(findAction(section, '打开工作台 共享所在组合'))
  assert.deepEqual(nativeRows.map(session => session.getAttribute('data-dsh-workbench-grouped-session')), [undefined, undefined, undefined, undefined])

  const recoveredMember = groupFixtures.find(group => group.id === 'archive').members[0]
  recoveredMember.showSeparately = true
  assert.equal(archiveNotices.at(-1).success, true)
  assert.equal(archiveNotices.at(-1).action.label, '撤销')
  await archiveNotices.at(-1).action.run()
  assert.deepEqual(groupRequests.at(-1), {method: 'comparison.workbench.unarchive',
    payload: {runId: 'archive', archivedAt: '2026-11-19T09:00:00.000Z'}})
  await flushSidebar()
  assert.ok(findAction(section, '打开工作台 归档组合'))
  assert.ok(findAction(section, '打开会话 专属会话'))
  assert.equal(nativeRows[0].getAttribute('data-dsh-workbench-grouped-session'), undefined)
  assert.equal(registeredMenus.has('session'), false, 'DSH must not contribute a worktree recovery action')

  showGroup('待解散组合', 'dissolve')
  findAction(section, '组合会话操作 待解散组合').click()
  const nativeGroupMenu = openedMenus.at(-1)
  assert.deepEqual(nativeGroupMenu.target, {kind: 'qask.workbench', value: {runId: 'dissolve', displayTitle: '待解散组合'}})
  const action = menuTarget.resolve(nativeGroupMenu.target.value).find(item => item.id === 'dissolve')
  const requestCount = groupRequests.length
  action.run()
  assert.equal(dialogHeading().textContent, '解散「待解散组合」？')
  assert.match(dialogDescription().textContent, /保留各个会话、归档状态和工作树/)
  dialogButton('取消').click()
  await settleGroupDialog()
  assert.equal(groupRequests.length, requestCount, 'opening and cancelling the confirmation leaves the combination alone')
  action.run()
  const confirmDissolve = dialogButton('解散组合')
  assert.equal(confirmDissolve.textContent, '解散组合')
  confirmDissolve.click()
  await settleGroupDialog()
  assert.ok(currentDialog())
  assert.match(findNode(currentDialog(), (node) => node.getAttribute?.('role') === 'alert').textContent, /会话仍在执行/)
  assert.deepEqual(navigation, [])
  dialogButton('解散组合').click()
  await settleGroupDialog()
  assert.equal(currentDialog(), undefined)
  assert.deepEqual(navigation, [['panel', null]])
  assert.deepEqual(groupRequests.slice(requestCount), [
    {method: 'comparison.workbench.dissolve', payload: {runId: 'dissolve'}},
    {method: 'comparison.workbench.dissolve', payload: {runId: 'dissolve'}},
  ])
  await flushSidebar()
  assert.equal(findAction(section, '打开工作台 待解散组合'), undefined)
  groupListBehavior = 'pending'
  workspacePath = cwd
  workspaceChanged()
  await flushSidebar()
  disposeGroupRows()
  await new Promise(setImmediate)
  assert.equal(groupListRead.signal.aborted, true, 'disposal cancels a pending sidebar read')
  assert.equal(timers.size, 0, 'disposal clears the request deadline')
  assert.equal(findAction(section, '打开工作台 归档组合'), undefined)
  console.log('client loader and protocol OK')
}

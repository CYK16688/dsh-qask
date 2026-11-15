import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { browserLink } from '../lib/adapters.js'

const source = await readFile(new URL('../lib/dsh-client.js', import.meta.url), 'utf8')
const { plugin: { parseReply, paneListOf, sessionChoices } } = instantiateClient()
assert.deepEqual(structuredClone(parseReply('{"ok":true,"value":42}', 200)), { ok: true, value: 42 })
assert.equal(parseReply('{"ok":true,"value":42}', 403).ok, false)
assert.equal(parseReply('<not-json>', 200).error.code, 'bad-reply')
assert.deepEqual(structuredClone(paneListOf({ panes: { panes: [] } })), [])
assert.deepEqual(structuredClone(sessionChoices({ ids: ['real'], byId: { real: { title: 'Session' } } })), [{ id: 'real', title: 'Session' }])
assert.equal(browserLink('https://example.com'), 'https://example.com/')
assert.equal(browserLink('https://user:password@example.com'), null)
assert.equal(browserLink('javascript:alert(1)'), null)
assert.equal(browserLink('file:///private/tmp/a'), null)

function instantiateClient(React, globals = {}) {
  let plugin
  const dependencies = []
  const loader = { load({ id, factory }) {
    assert.equal(id, 'dsh-multipane')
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

export async function loadClient(React, globals = {}, layout = {}, context = {}) {
  const { plugin, dependencies } = instantiateClient(React, globals)
  const { SIDEBAR_SLOT, SLOT } = plugin
  const slots = new Map()
  plugin.apply({ layout, sessions: {}, ...context, slots: {
    inject(slot, register) {
      register()
      assert.ok([...slots.values()].some(({ spec }) => spec.name === slot))
    },
    register(spec, component) { slots.set(spec.name + ':' + (spec.key ?? spec.id), { spec, component }) },
  } })
  assert.deepEqual(dependencies, ['react', '@deepseek-ai/dsh-client-ui-primitives'])
  const panels = new Map([...slots.values()].filter(({ spec }) => spec.name === SLOT)
    .map(({ spec, component }) => [spec.key, component]))
  const sidebar = [...slots.values()].find(({ spec }) => spec.name === SIDEBAR_SLOT)
  const sessionMenu = slots.get('sidebar.workspaces.session.menu.item:multipane.open-workbench')?.component
  assert.deepEqual([...panels.keys()], [sidebar.spec.id, 'multipane-task', 'multipane-ordinary', 'multipane-web'])
  assert.equal(sidebar.spec.label(), '请外援')
  assert.equal(typeof sessionMenu, 'function')
  for (const { spec, component } of slots.values()) {
    if (spec.name !== SLOT) continue
    if (spec.key !== 'multipane-web') {
      assert.ok(Object.values(spec.children).some((entry) => entry.scope === 'session'))
    }
    assert.equal(typeof component, 'function')
  }
  assert.equal(typeof sidebar.component, 'function')
  return { panels, panelId: sidebar.spec.id, sessionMenu }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  let state, effect, selectedPanel, openedSession
  let requestedSession
  let includePending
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

  state = undefined
  menuOpen = true
  const pendingProps = { ...menuProps, sessionId: 'source' }
  assert.equal(sessionMenu(pendingProps), null)
  const stopPendingMenu = effect()
  await new Promise(setImmediate)
  const pendingMenuItem = sessionMenu(pendingProps)
  assert.equal(pendingMenuItem.children[0], '继续准备请外援')
  pendingMenuItem.props.onClick()
  assert.equal(selectedPanel, 'multipane-task')
  stopPendingMenu()
  state = undefined
  const task = panels.get(selectedPanel)({})
  assert.equal(task.props.intent.runId, 'pending')
  assert.equal(task.props.intent.sourceSessionId, 'source')
  console.log('client loader and protocol OK')
}

import assert from 'node:assert/strict'
import { loadClient } from './client-smoke.mjs'
import { LAYOUT_PRESET_LIST } from '../lib/layout.js'

// Minimal renderer for the actual slot functions. The desktop integration
// exercises the same build with DSH's own React and slot renderer.
const hooks = new Map()
let activeHooks, cursor, effects, visited, dirty
const React = {
  createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
  useState(initial) {
    const component = activeHooks
    const index = cursor++
    if (!Object.hasOwn(component, index)) component[index] = typeof initial === 'function' ? initial() : initial
    return [component[index], (value) => {
      const next = typeof value === 'function' ? value(component[index]) : value
      if (!Object.is(component[index], next)) { component[index] = next; dirty = true }
    }]
  },
  useRef(current) { return React.useState(() => ({ current }))[0] },
  useEffect(effect, dependencies) {
    const component = activeHooks
    const index = cursor++
    const previous = component[index]
    if (previous && dependencies.length === previous.dependencies.length && dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) return
    effects.push(() => {
      previous?.cleanup?.()
      component[index] = { dependencies, cleanup: effect() }
    })
  },
}

function evaluate(node, path) {
  if (node == null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((item, index) => evaluate(item, path + '.' + index))
  if (typeof node.type === 'function') {
    const key = path + ':' + node.type.name + ':' + (node.props.key ?? '')
    visited.add(key)
    activeHooks = hooks.get(key) ?? []
    hooks.set(key, activeHooks)
    cursor = 0
    return evaluate(node.type(node.props), key)
  }
  if (node.type === 'article' && typeof node.props.ref === 'function') {
    node.props.ref({ scrollIntoView() {}, querySelector: () => ({
      focus() { focusedPane = node.props['aria-label'] },
    }) })
  }
  return { ...node, children: node.children.map((child, i) => evaluate(child, path + '.' + (child?.props?.key ?? i))) }
}

function render() {
  do {
    dirty = false
    effects = []
    visited = new Set()
    workbench = panels.has(selectedPanel)
      ? evaluate(React.createElement(panels.get(selectedPanel), { useSessions: (select) => select(sessions) }), 'main')
      : null
    for (const [key, component] of hooks) {
      if (visited.has(key)) continue
      for (const hook of component) hook?.cleanup?.()
      hooks.delete(key)
    }
    effects.forEach((effect) => effect())
  } while (dirty)
}

function find(node, predicate) {
  if (!node || typeof node !== 'object' || node.props?.hidden) return undefined
  if (Array.isArray(node)) return node.map((item) => find(item, predicate)).find(Boolean)
  if (predicate(node)) return node
  for (const child of node.children ?? []) {
    const match = find(child, predicate)
    if (match) return match
  }
}
const byName = (label) => find(workbench, (node) => node.props['aria-label'] === label)
const byText = (text, type) => find(workbench, (node) => node.type === type && node.children.includes(text))
const userInput = (node, value) => node.props.onChange({ currentTarget: { value } })
async function settle() {
  for (let tick = 0; tick < 4; tick++) {
    render()
    await new Promise(setImmediate)
  }
  render()
}
function broadcastForm() {
  return byName('广播输入框')
}
function openSettings() {
  const trigger = byName('工作台操作')
  if (!trigger.props['aria-expanded']) {
    trigger.props.onClick()
    render()
  }
}
async function openOrdinaryPanes() {
  layoutService.selectPanel(panelId)
  await settle()
  byText('普通对话窗口', 'button').props.onClick()
  await settle()
}

const sessions = { ids: ['other', 'hub'], byId: { other: { title: 'Another session' }, hub: { displayTitle: 'Current session', retainedBy: { mainView: 1 } } } }
const agentPane = { id: 'p1', kind: 'session', sessionId: 'child', title: 'Agent pane' }
const secondPane = { id: 'p2', kind: 'session', sessionId: 'second', title: 'Second pane' }
const webPane = { id: 'p3', kind: 'web', sessionId: '', title: 'Example website', web: { url: 'https://example.com' } }
let panes = [agentPane, secondPane, webPane]
const trees = [{ path: '/example/tree', branch: 'tree' }]
let history = [{ seq: 1, role: 'assistant', text: 'First answer' }]
let disposition = 'sent'
let turnGate
let loseTurnResponse = false
let now = Date.now()
let layout = { preset: 'dual' }
const batches = [
  { id: 'test-broadcast', createdAt: '2025-01-03T09:00:00Z', text: 'retry later' },
  { id: 'old-broadcast', createdAt: '2025-01-02T09:00:00Z', text: 'earlier broadcast' },
]
let historicalDelivery = 'cancelled'
const projectRuns = new Map()
const requests = []
const timers = new Map()
let timerId = 0
const storedSettings = new Map()
let workbench
let focusedPane
let selectedPanel = null
const layoutService = { selectPanel(id) { selectedPanel = id } }
const { panels, panelId } = await loadClient(React, {
  AbortController, AbortSignal, setTimeout, clearTimeout,
  __DSH_DIRECTORY_PICKER__: { pick: async () => '/picked-project' },
  Date: class extends Date { static now() { return now } },
  localStorage: { getItem: key => storedSettings.get(key), setItem: (key, value) => { storedSettings.set(key, value) } },
  setInterval(callback) { timers.set(++timerId, callback); return timerId },
  clearInterval(id) { timers.delete(id) },
  async fetch(route, init) {
    const method = route.split('/').at(-1)
    const payload = JSON.parse(init.body)
    requests.push({ method, payload })
    let value
    switch (method) {
      case 'comparison.standalone.prepare':
        if (payload.cwd === '/missing-directory') return { status: 400, text: async () => JSON.stringify({
          ok: false, error: { code: 'bad-request', message: '项目目录不存在。' },
        }) }
        value = { source: { sessionId: '', cwd: payload.cwd ?? '', active: false }, workspaceRequired: !payload.cwd, models: [],
          capabilities: { plan: true, trial: false },
          settings: { automatic: 'explicit', defaultPresetId: '', presets: [], stopOthersOnSelect: false } }
        break
      case 'comparison.list': value = { runs: [] }; break
      case 'comparison.projects': value = [{ path: '/registered-project', name: '示例项目' }]; break
      case 'comparison.standalone.open': {
        const preset = LAYOUT_PRESET_LIST.find(({ id }) => id === payload.layout)
        assert.ok(preset)
        const id = `project-run:${payload.cwd}:${payload.layout}`
        value = { id, layout: payload.layout, entry: 'standalone', sourceCwd: payload.cwd,
          phase: 'ready', mode: 'plan', question: '', attachments: [],
          routes: Array.from({ length: preset.count }, (_, index) => ({ title: `窗口 ${index + 1}`, instruction: '',
            id: String(index), sessionId: `${id}:${index}`,
            cwd: payload.cwd, phase: 'idle', attempt: 1, dispatches: [] })),
        }
        projectRuns.set(id, value)
        break
      }
      case 'comparison.get': value = projectRuns.get(payload.runId); break
      case 'comparison.git.status': value = {}; break
      case 'state':
        value = { workspace: '/example', panes: { layout, panes } }
        break
      case 'pane.messages': value = { messages: history }; break
      case 'worktree.list': value = trees; break
      case 'pane.worktree': {
        if (payload.mode === 'create') trees.push({ path: '/example/new', branch: 'new-tree' })
        const tree = payload.mode === 'current' ? null : trees.find((tree) => tree.path === (payload.path ?? '/example/new'))
        const pane = { ...panes.find((item) => item.id === payload.paneId), worktree: tree }
        panes = panes.map((item) => item.id === pane.id ? pane : item)
        value = { pane, applied: true }
        break
      }
      case 'layout.set':
        layout = { preset: payload.preset, paneCount: panes.length }
        value = { layout }
        break
      case 'broadcast.results': {
        const older = payload.broadcastId === 'old-broadcast'
        value = { batches, batch: { ...batches[older ? 1 : 0], mode: 'queue', attachments: [],
          targets: [{ paneId: 'p1', title: agentPane.title, sessionId: agentPane.sessionId,
            delivery: older ? historicalDelivery : 'steered', canContinue: true,
            retry: older && historicalDelivery === 'cancelled' ? 'ready' : undefined }] } }
        break
      }
      case 'turn':
        await turnGate
        if (loseTurnResponse) throw new Error('response interrupted')
        if (payload.retryStored && payload.broadcastId === 'old-broadcast') historicalDelivery = 'sent'
        value = { broadcastId: payload.recordBroadcast ? payload.broadcastId ?? 'test-broadcast' : undefined,
          results: payload.paneIds.map((paneId) => ({ paneId, sessionId: panes.find((pane) => pane.id === paneId).sessionId,
          status: typeof disposition === 'string' ? disposition : disposition[paneId] })) }
        break
      case 'pane.remove':
        panes = panes.filter((pane) => pane.id !== payload.paneId)
        value = { panes }
        break
      default: throw new Error('unexpected route ' + method)
    }
    return { status: 200, text: async () => JSON.stringify({ ok: true, value }) }
  },
}, layoutService)

render()
assert.equal(workbench, null)
assert.equal(requests.length, 0)
layoutService.selectPanel(panelId)
await settle()
assert.equal(byName('配置窗口'), undefined)
assert.equal(byName('窗口 1'), undefined)
assert.equal(byName('窗口 2'), undefined)
assert.ok(byText('请在顶部选择项目', 'span'))
assert.equal(workbench.props['data-maximized'], undefined)
byName('项目').props.onClick()
await settle()
assert.equal(byName('工作目录').props.value, '')
assert.equal(byText('开始对话', 'button'), undefined)
userInput(byName('工作目录'), '/missing-directory')
render()
byText('检查目录', 'button').props.onClick()
await settle()
assert.ok(byText('项目目录不存在。', 'div'))
assert.equal(requests.some(({ method }) => method === 'comparison.standalone.open'), false)
byText('重置目录', 'button').props.onClick()
await settle()
assert.equal(byName('工作目录').props.value, '')
byText('选择目录', 'button').props.onClick()
await settle()
assert.deepEqual(requests.filter(({ method }) => method === 'comparison.standalone.prepare').at(-1).payload,
  { cwd: '/picked-project', layoutManaged: true, nativeWorkbench: true })
assert.equal(byName('项目').props.title, '/picked-project')
assert.equal(byName('双格布局').props['aria-pressed'], true)
assert.ok(byName('窗口 1 的工作树'))
assert.ok(byName('窗口 2 的工作树'))
assert.ok(byName('广播消息'))
assert.equal(byName('选择项目'), undefined)
assert.equal(byName('单格布局'), undefined)
byName('三格布局').props.onClick()
await settle()
assert.equal(byName('窗口 3'), undefined)
assert.equal(byName('三格布局').props['aria-pressed'], true)
byName('双格布局').props.onClick()
await settle()
assert.ok(byName('窗口 2'))
assert.equal(byName('双格布局').props['aria-pressed'], true)
byName('项目').props.onClick()
await settle()
find(byName('选择项目'), (node) => node.type === 'button' && node.props.title === '/registered-project').props.onClick()
await settle()
assert.equal(byName('项目').props.title, '/registered-project')
assert.equal(byName('选择项目'), undefined)
assert.deepEqual(requests.filter(({ method }) => method === 'comparison.standalone.open').map(({ payload }) => [payload.cwd, payload.layout]),
  [['/picked-project', 'dual'], ['/registered-project', 'dual']])
await openOrdinaryPanes()
assert.equal(requests.find(({ method }) => method === 'state').payload.hubSessionId, 'hub')
assert.equal(byName('三格布局').props['aria-pressed'], true)
assert.equal(find(workbench, (node) => node.props['data-layout'] === 'triple').props.style['--qask-columns'],
  'repeat(3, var(--qask-pane-track))')
assert.equal(byName('工作台会话'), undefined)
openSettings()
assert.equal(byName('工作台会话').props.value, 'hub')
assert.ok(byText('添加窗格', 'button'))
assert.equal(byText('引导发送', 'button').props.disabled, true)
byName('工作台操作').props.onClick()
render()
assert.equal(byName('广播发送方式'), undefined)
assert.ok(byText('First answer', 'div'))
const browserLink = byText('在浏览器打开', 'a')
assert.equal(browserLink.props.href, 'https://example.com/')
assert.equal(browserLink.props.rel, 'noopener noreferrer')
assert.equal(find(workbench, (node) => node.type === 'webview'), undefined)

byName('Agent pane 的工作树').props.onClick()
render()
assert.ok(byName('选择工作树'))
assert.equal(byText('使用当前目录', 'span')?.type, 'span')
find(byName('选择工作树'), (node) => node.type === 'button' && node.props.title === '/example/tree').props.onClick()
await settle()
assert.equal(byName('Agent pane 的工作树').props.title, '/example/tree')
assert.equal(requests.find((entry) => entry.method === 'pane.worktree').payload.path, '/example/tree')
byName('Second pane 的工作树').props.onClick()
render()
find(byName('选择工作树'), (node) => node.type === 'button' && find(node, (child) => child.type === 'span' && child.children.includes('新建工作树'))).props.onClick()
await settle()
assert.equal(byName('Second pane 的工作树').props.title, '/example/new')
assert.equal(byName('Agent pane 的工作树').props.title, '/example/tree')
byName('Second pane 的工作树').props.onClick()
render()
find(byName('选择工作树'), (node) => node.type === 'button' && node.props.title === '/example').props.onClick()
await settle()
assert.equal(byName('Second pane 的工作树').props.title, '工作树 · 当前目录')
byName('六格布局').props.onClick()
await settle()
assert.equal(byName('六格布局').props['aria-pressed'], true)
assert.equal(byName('双格布局').props['aria-pressed'], false)
byName('最大化工作台').props.onClick()
render()
assert.equal(workbench.props['data-maximized'], 'true')
byName('还原工作台').props.onClick()
render()
assert.equal(workbench.props['data-maximized'], undefined)
assert.equal(byName('六格布局').props['aria-pressed'], true)

userInput(byName('广播消息'), 'hello')
byName('快速选窗').props.onClick()
render()
const jumpDialog = find(workbench, (node) => node.props.role === 'dialog' && node.props['aria-label'] === '快速选窗')
assert.ok(jumpDialog)
assert.equal(find(jumpDialog, (node) => node.type === 'input'), undefined)
byName('跳到 Agent pane').props.onClick()
render()
assert.equal(focusedPane, 'Agent pane')
assert.equal(byName('快速选窗').props['aria-expanded'], false)
assert.equal(byName('选中 Agent pane 作为广播对象').props.checked, true)
assert.equal(byName('选中 Second pane 作为广播对象').props.checked, true)
assert.equal(find(broadcastForm(), (node) => node.props['aria-label'] === '广播对象').props.role, 'group')
assert.equal(byName('广播给 Agent pane').props.checked, true)
assert.equal(byName('广播给 Example website'), undefined)
byName('广播给 Agent pane').props.onChange({ currentTarget: { checked: false } })
byName('广播给 Second pane').props.onChange({ currentTarget: { checked: false } })
render()
assert.equal(byName('选中 Agent pane 作为广播对象').props.checked, false)
assert.equal(byName('选中 Second pane 作为广播对象').props.checked, false)
assert.equal(byName('发送给选中会话').props.disabled, true)
broadcastForm().props.onSubmit({ preventDefault() {} })
assert.equal(requests.some((entry) => entry.method === 'turn'), false)
byName('选中 Agent pane 作为广播对象').props.onChange({ currentTarget: { checked: true } })
render()
assert.equal(byName('广播给 Agent pane').props.checked, true)
byName('广播给 Second pane').props.onChange({ currentTarget: { checked: true } })
render()
assert.equal(byName('选中 Second pane 作为广播对象').props.checked, true)
byName('广播给 Second pane').props.onChange({ currentTarget: { checked: false } })
render()
assert.equal(byName('选中 Second pane 作为广播对象').props.checked, false)
assert.equal(byName('发送给选中会话').props.disabled, false)
const submit = broadcastForm().props.onSubmit
let finishTurn
turnGate = new Promise((resolve) => { finishTurn = resolve })
submit({ preventDefault() {} })
submit({ preventDefault() {} })
await settle()
openSettings()
byText('返回对话', 'button').props.onClick()
render()
assert.equal(timers.size, 0)
await openOrdinaryPanes()
assert.equal(byName('广播消息').props.value, 'hello')
assert.equal(byName('发送给选中会话').props.disabled, true)
broadcastForm().props.onSubmit({ preventDefault() {} })
finishTurn()
turnGate = undefined
await settle()
assert.equal(requests.filter((entry) => entry.method === 'turn').length, 1)
assert.deepEqual(requests.find((entry) => entry.method === 'turn').payload.paneIds, ['p1'])
assert.equal(requests.find((entry) => entry.method === 'turn').payload.mode, 'queue')
assert.deepEqual(requests.find((entry) => entry.method === 'turn').payload.attachments, [])
assert.ok(byText('已接收', 'span'))
assert.equal(byName('广播消息').props.value, '')
assert.equal(timers.size, 2)
history = [...history, { seq: 2, role: 'assistant', text: 'Calling a tool' }]
await Promise.all([...timers.values()].map((poll) => poll()))
await settle()
assert.ok(byText('Calling a tool', 'div'))
now += 120_000
history = [...history, { seq: 3, role: 'assistant', text: 'Second answer' }]
await Promise.all([...timers.values()].map((poll) => poll()))
await settle()
assert.ok(byText('Second answer', 'div'))

userInput(byName('广播消息'), 'retry later')
byName('广播给 Second pane').props.onChange({ currentTarget: { checked: true } })
render()
assert.equal(byName('选中 Second pane 作为广播对象').props.checked, true)
disposition = { p1: 'steered', p2: 'error' }
byName('广播消息').props.onKeyDown({ key: 'Enter', metaKey: true, preventDefault() {} })
await settle()
assert.ok(byText('已提交引导', 'span'))
assert.ok(byText('发送失败', 'span'))
assert.deepEqual(requests.filter((entry) => entry.method === 'turn').at(-1).payload.paneIds, ['p1', 'p2'])
assert.equal(byName('广播消息').props.value, 'retry later')
assert.equal(byName('重试广播给 Agent pane'), undefined)
assert.equal(byName('广播给 Agent pane').props.checked, false)

userInput(byName('广播消息'), 'a different draft')
render()
disposition = 'sent'
byName('重试广播给 Second pane').props.onClick()
await settle()
assert.deepEqual(requests.filter((entry) => entry.method === 'turn').at(-1).payload,
  { hubSessionId: 'hub', paneIds: ['p2'], retryStored: true, recordBroadcast: true, broadcastId: 'test-broadcast' })
assert.equal(byName('广播消息').props.value, 'a different draft')
assert.equal(byName('重试广播给 Second pane'), undefined)

loseTurnResponse = true
openSettings()
assert.equal(byText('排队发送', 'button').props.disabled, false)
byText('排队发送', 'button').props.onClick()
await settle()
assert.equal(requests.filter((entry) => entry.method === 'turn').at(-1).payload.mode, 'queue')
assert.equal(byName('广播消息').props.value, 'a different draft')
assert.equal(byName('发送给选中会话').props.disabled, true)
assert.ok(byText('1 个投递未确认，请查看对应会话。', 'div'))
assert.equal(byName('重试广播给 Second pane'), undefined)
assert.equal(byName('Agent pane 的广播投递状态'), undefined)

loseTurnResponse = false
byText('广播结果', 'button').props.onClick()
await settle()
userInput(byName('广播批次'), 'old-broadcast')
await settle()
assert.ok(find(workbench, (node) => node.props['data-result-status'] === 'cancelled'))
const retryOlder = byName('重试 Agent pane')
assert.ok(retryOlder)
const previousTurnCount = requests.filter((entry) => entry.method === 'turn').length
retryOlder.props.onClick()
retryOlder.props.onClick()
await settle()
assert.equal(requests.filter((entry) => entry.method === 'turn').length, previousTurnCount + 1)
assert.deepEqual(requests.filter((entry) => entry.method === 'turn').at(-1).payload,
  { hubSessionId: 'hub', paneIds: ['p1'], retryStored: true, recordBroadcast: true, broadcastId: 'old-broadcast' })
assert.equal(byName('广播批次').props.value, 'old-broadcast')
assert.ok(find(workbench, (node) => node.props['data-result-status'] === 'sent'))
assert.equal(byName('重试 Agent pane'), undefined)
byName('在 Agent pane 继续').props.onClick()
await settle()
assert.equal(focusedPane, 'Agent pane')
assert.equal(byName('广播消息').props.value, 'a different draft')

byName('移除 Example website').props.onClick()
await settle()
assert.equal(byText('在浏览器打开', 'a'), undefined)
assert.equal(byName('双格布局').props['aria-pressed'], true)
byName('移除 Second pane').props.onClick()
await settle()
byName('移除 Agent pane').props.onClick()
await settle()
assert.equal(byName('移除 Agent pane'), undefined)
assert.equal(byName('广播消息'), undefined)
assert.ok(byText('添加窗格', 'button'))
openSettings()
byText('返回对话', 'button').props.onClick()
render()
assert.equal(selectedPanel, null)
assert.equal(workbench, null)
assert.equal(timers.size, 0)

await openOrdinaryPanes()
openSettings()
userInput(byName('工作台会话'), 'other')
await settle()
assert.equal(storedSettings.get('dsh-multipane.hub-session-id'), 'other')
assert.equal(requests.filter((entry) => entry.method === 'state').at(-1).payload.hubSessionId, 'other')
console.log('client navigation, workbench controls, broadcast scope, fallback polling and pane changes OK')

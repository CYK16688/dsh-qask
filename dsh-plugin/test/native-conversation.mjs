import { nativeModelDirectory } from './fixtures/dsh-model-directory-select.mjs'
import assert from 'node:assert/strict'
import { createNativeConversation, NATIVE_SLOT_CHILDREN } from '../lib/native-conversation.js'

// Focused controller-lifecycle test. The desktop check exercises the real
// React scope provider and factory components delivered by DSH.
let current
const React = {
  createElement(type, props, ...children) { return { type, props, children } },
  useState(initial) {
    const { values } = current
    const index = current.cursor++
    if (!Object.hasOwn(values, index)) values[index] = initial
    return [values[index], (value) => {
      values[index] = typeof value === 'function' ? value(values[index]) : value
    }]
  },
  useEffect(effect, deps) {
    const instance = current
    const index = instance.cursor++
    const previous = instance.effects[index]
    if (previous && deps.every((value, index) => Object.is(value, previous.deps[index]))) return
    instance.pending.push(() => {
      previous?.cleanup?.()
      instance.effects[index] = { deps, cleanup: effect() }
    })
  },
}

const leases = []
const sessions = {
  retain(sessionId, options) {
    assert.deepEqual(options, { source: 'multipane' })
    let resolve, reject
    const ready = new Promise((accept, fail) => { resolve = accept; reject = fail })
    const lease = { sessionId, ready, resolve, reject, released: 0, release() { this.released++ } }
    leases.push(lease)
    return lease
  },
}

const factoryCalls = []
const preserved = []
const NativeConversation = createNativeConversation(React, sessions, undefined, undefined, id => {
  assert.equal(leases.findLast(lease => lease.sessionId === id).released, 0)
  preserved.push(id)
  return true
})
const SessionProvider = () => null
const renderFactorySlot = (...args) => {
  factoryCalls.push(args)
  return { type: 'stock-conversation' }
}
const fallback = { type: 'fallback' }
const props = (sessionId) => ({ sessionId, SessionProvider, renderFactorySlot, fallback })

function mount(sessionId, Conversation = NativeConversation, options = {}) {
  const entry = Conversation({ ...props(sessionId), ...options })
  const instance = { values: [], effects: [], pending: [] }
  function render() {
    current = instance
    instance.cursor = 0
    const tree = entry.type(entry.props)
    for (const commit of instance.pending.splice(0)) commit()
    return tree
  }
  const first = render()
  return { first, render, unmount: () => instance.effects.forEach((entry) => entry.cleanup?.()) }
}

assert.equal(NATIVE_SLOT_CHILDREN['multipane.session-anchor'].scope, 'session')
assert.equal(NativeConversation({ ...props('closed'), active: false }), null)
assert.equal(NativeConversation({ sessionId: 'unavailable', fallback }), fallback)

const first = mount('first')
const second = mount('second')
assert.equal(first.first.type, 'p')
assert.equal(second.first.type, 'p')
assert.equal(factoryCalls.length, 0)
assert.deepEqual(leases.map(({ sessionId }) => sessionId), ['first', 'second'])
leases[1].resolve()
await Promise.resolve()
assert.equal(first.render().type, 'p')
const secondTree = second.render()
assert.equal(secondTree.props['data-multipane-native-conversation'], 'second')
assert.equal(secondTree.children[0].type, SessionProvider)
assert.equal(secondTree.children[0].props.session, leases[1])
assert.equal(secondTree.children[0].children[0].type, 'stock-conversation')
assert.deepEqual(factoryCalls[0], [
  'conversation.content', { variant: 'embedded', phase: 'active', hero: false }, { fallback },
])

first.unmount()
assert.deepEqual(preserved, [])
leases[0].resolve()
await Promise.resolve()
assert.equal(leases[0].released, 1)
assert.equal(leases[1].released, 0)
assert.equal(factoryCalls.length, 1)
second.unmount()
assert.deepEqual(preserved, ['second'])
assert.equal(leases[1].released, 1)

const retry = mount('retry')
leases[2].reject(new Error('failed to open'))
await Promise.resolve()
const failed = retry.render()
assert.match(failed.children[0].children[0], /failed to open/)
assert.equal(failed.children[2], fallback)
assert.equal(leases[2].released, 1)
failed.children[1].props.onClick()
retry.render()
assert.equal(retry.render().type, 'p')
assert.equal(leases[3].sessionId, 'retry')
retry.unmount()
assert.equal(leases[3].released, 1)

const nativeDefault = { provider: 'provider', model: 'default' }
let selected
const baseState = { current: nativeDefault, routable: true, retainedEffort: 'High' }
const storeMethods = { subscribe: () => () => {}, update() {}, set() {} }
const directory = {
  store: { ...storeMethods, getSnapshot: () => baseState },
  projected: { getSnapshot: () => ({ next: selected }) },
  sessions: { selectModel: () => assert.fail('scoped selection must use the comparison endpoint') },
}
const originalStore = directory.store
const originalSessions = directory.sessions
const selects = []
let ready = 0
const LayoutConversation = createNativeConversation(React, sessions, {
  directoryFor: (sessionId) => { assert.equal(sessionId, 'layout'); return directory },
  selectModel: async (sessionId, selection) => { selects.push({ sessionId, selection }); return { ok: true } },
})
const layoutPane = mount('layout', LayoutConversation, { layoutManaged: true, onReady: () => { ready += 1 } })
const duplicatePane = mount('layout', LayoutConversation, { layoutManaged: true })
leases[4].resolve()
leases[5].resolve()
await Promise.resolve()
assert.equal(layoutPane.render().props['data-multipane-native-conversation'], 'layout')
assert.equal(ready, 1)
assert.deepEqual(directory.store.getSnapshot(), { current: null, routable: null })
assert.equal(directory.store.getSnapshot(), directory.store.getSnapshot(), 'React receives a stable snapshot')
await directory.sessions.selectModel({ sessionId: 'other', ...nativeDefault, reasoningEffort: 'low' })
assert.deepEqual(selects, [{ sessionId: 'layout', selection: { ...nativeDefault, reasoningEffort: 'low' } }])
selected = nativeDefault
assert.equal(directory.store.getSnapshot(), baseState)
layoutPane.unmount()
assert.notEqual(directory.store, originalStore)
duplicatePane.unmount()
assert.equal(directory.store, originalStore)
assert.equal(directory.sessions, originalSessions)
assert.deepEqual(baseState, { current: nativeDefault, routable: true, retainedEffort: 'High' })

let rejectsSessionPatch = true
const patchedTarget = {store: originalStore, sessions: originalSessions, projected: directory.projected}
const incompatible = new Proxy(patchedTarget, {
  defineProperty(target, key, descriptor) {
    return !(key === 'sessions' && rejectsSessionPatch) && Reflect.defineProperty(target, key, descriptor)
  },
})
let recoveredReady = 0
const RecoverableConversation = createNativeConversation(React, sessions, {
  directoryFor: () => incompatible,
  selectModel: async () => {},
})
const degraded = mount('layout-degraded', RecoverableConversation, {layoutManaged: true, onReady: () => { recoveredReady++ }})
leases.at(-1).resolve()
await Promise.resolve()
const degradedTree = degraded.render()
assert.equal(degradedTree.props['data-multipane-history-only'], true)
assert.equal(degradedTree.children[0].type, SessionProvider, 'the native transcript stays mounted')
assert.equal(recoveredReady, 0, 'an unavailable model does not trigger pending composer actions')
assert.equal(patchedTarget.store, originalStore, 'a failed second property patch rolls back the first')
assert.equal(patchedTarget.sessions, originalSessions)
rejectsSessionPatch = false
degradedTree.children[1].children[1].props.onClick()
degraded.render()
leases.at(-1).resolve()
await Promise.resolve()
assert.equal(degraded.render().props['data-multipane-history-only'], undefined)
assert.equal(recoveredReady, 1)
degraded.unmount()
assert.equal(patchedTarget.store, originalStore)

console.log('native conversation scopes, retain/release and fallback OK')

// Forked task history contains a model, but only the child's suffix selects its model.
let ownTaskModel
let rejectSelection = false
const sourceSnapshot = { current: nativeDefault, routable: true, retainedEffort: 'High' }
const taskDirectory = {
  store: { ...storeMethods, getSnapshot: () => sourceSnapshot },
  projected: { getSnapshot: () => ({ next: nativeDefault }) },
  sessions: { selectModel: () => assert.fail('managed tasks select through their scoped endpoint') },
}
const taskStore = taskDirectory.store
const taskSessions = taskDirectory.sessions
const taskRequests = []
let taskLookupStarted = false
const TaskConversation = createNativeConversation(React, sessions, {
  directoryFor: () => taskDirectory,
  selectModel: () => assert.fail('task does not write layout preferences'),
  readTaskModel: async () => {
    taskLookupStarted = true
    return { managed: true, model: ownTaskModel }
  },
  selectTaskModel: async (sessionId, selection) => {
    if (rejectSelection) throw new Error('selection rejected')
    taskRequests.push({ sessionId, selection })
    ownTaskModel = selection
  },
})
const archivedTask = mount('archived-task', TaskConversation, {
  taskModelManaged: true, historyOnly: true, onReady: () => assert.fail('read-only history has no ready composer'),
})
leases.at(-1).resolve()
await new Promise(setImmediate)
const archivedTaskView = archivedTask.render()
assert.equal(taskLookupStarted, false, 'read-only history skips the task model lookup')
assert.equal(archivedTaskView.props['data-multipane-native-conversation'], 'archived-task')
assert.equal(archivedTaskView.props['data-multipane-history-only'], true)
assert.equal(taskDirectory.store, taskStore)
archivedTask.unmount()
const taskPane = mount('task-child', TaskConversation, { taskModelManaged: true })
await Promise.resolve()
assert.equal(taskLookupStarted, true, 'task model lookup starts without waiting for the conversation reference')
assert.equal(taskPane.render().type, 'p', 'the composer waits for the verified conversation reference')
leases.at(-1).resolve()
await new Promise(setImmediate)
assert.equal(taskPane.render().props['data-multipane-native-conversation'], 'task-child')
assert.deepEqual(taskDirectory.store.getSnapshot(), { current: null, routable: null })
let updates = 0
const unsubscribe = taskDirectory.store.subscribe(() => updates++)
const ownSelection = { provider: 'other', model: 'child-model' }
await taskDirectory.sessions.selectModel({ sessionId: 'ignored', ...ownSelection })
assert.deepEqual(taskRequests, [{ sessionId: 'task-child', selection: ownSelection }])
assert.deepEqual(taskDirectory.store.getSnapshot().current, ownSelection)
assert.equal(updates, 1)
rejectSelection = true
assert.deepEqual(await taskDirectory.sessions.selectModel({ sessionId: 'task-child', ...nativeDefault }),
  { ok: false, error: { code: 'selection-failed', message: 'selection rejected' } })
assert.deepEqual(taskDirectory.store.getSnapshot().current, ownSelection)
unsubscribe()
taskPane.unmount()
assert.equal(taskDirectory.store, taskStore)
assert.equal(taskDirectory.sessions, taskSessions)
assert.equal(taskDirectory.store.getSnapshot(), sourceSnapshot)
const restoredTask = mount('task-child', TaskConversation, { taskModelManaged: true })
leases.at(-1).resolve()
await new Promise(setImmediate)
restoredTask.render()
assert.deepEqual(taskDirectory.store.getSnapshot().current, ownSelection, 'own selection survives reopen without using the inherited model')
restoredTask.unmount()
const LegacyTask = createNativeConversation(React, sessions, {
  directoryFor: () => taskDirectory,
  selectModel: () => assert.fail('legacy uses native selector'),
  readTaskModel: async () => ({ managed: false }),
})
const oldTask = mount('legacy-task', LegacyTask, { taskModelManaged: true })
leases.at(-1).resolve()
await new Promise(setImmediate)
oldTask.render()
assert.equal(taskDirectory.store, taskStore)
assert.equal(taskDirectory.sessions, taskSessions)
oldTask.unmount()

// A slow or stale model response cannot evict history or enable the wrong picker.
const originalSetTimeout = globalThis.setTimeout
const originalClearTimeout = globalThis.clearTimeout
const timeouts = new Map()
globalThis.setTimeout = (callback, delay) => {
  const id = Symbol()
  timeouts.set(id, {callback, delay})
  return id
}
globalThis.clearTimeout = id => { timeouts.delete(id) }
try {
  const lookups = []
  let slowReady = 0
  const SlowConversation = createNativeConversation(React, sessions, {
    directoryFor: () => taskDirectory,
    selectModel: () => assert.fail('not layout'),
    readTaskModel(_id, signal) {
      return new Promise(resolve => lookups.push({resolve, signal}))
    },
    selectTaskModel: () => assert.fail('no selection during the model lookup'),
  })
  const slow = mount('slow-task', SlowConversation, { taskModelManaged: true, onReady: () => { slowReady++ } })
  const reference = leases.at(-1)
  reference.resolve()
  await new Promise(setImmediate)
  assert.equal(slow.render().props['data-multipane-history-only'], true)
  assert.equal(slow.render().children[0].props.session, reference)
  assert.deepEqual([...timeouts.values()].map(x => x.delay), [35_000], 'retention deadline ended when history was ready')
  const [modelDeadline] = timeouts.values()
  modelDeadline.callback()
  assert.equal(lookups[0].signal.aborted, true)
  assert.equal(reference.released, 0)
  assert.equal(slowReady, 0)
  slow.render().children[1].children[1].props.onClick()
  await new Promise(setImmediate)
  lookups[0].resolve({ managed: true, model: nativeDefault })
  await new Promise(setImmediate)
  assert.equal(slow.render().props['data-multipane-history-only'], true)
  assert.equal(taskDirectory.store, taskStore)
  lookups[1].resolve({ managed: true, model: ownSelection })
  await new Promise(setImmediate)
  assert.equal(slow.render().props['data-multipane-history-only'], undefined)
  assert.equal(slowReady, 1)
  assert.equal(leases.at(-1), reference)
  assert.deepEqual(taskDirectory.store.getSnapshot().current, ownSelection)
  slow.unmount()
  assert.equal(reference.released, 1)
} finally {
  globalThis.setTimeout = originalSetTimeout
  globalThis.clearTimeout = originalClearTimeout
}

// Execute the installed host's actual select() implementation against the adapter.
// It must settle both pending state and the menu's result.ok close contract.
let fixtureState = { current: nativeDefault, routable: true, status: 'ready', pending: null, error: null }
let fixtureReject = false
const fixtureDirectory = {
  sessionId: 'native-contract', generation: 0, disposed: false,
  assertAvailable() {}, syncInputs() {}, isBlank: () => false,
  catalog: { reasoningFor: () => undefined },
  store: {
    getSnapshot: () => fixtureState,
    update(change) { const next = { ...fixtureState }; change(next); fixtureState = next },
    set(snapshot) { fixtureState = snapshot },
    subscribe: () => () => {},
  },
  projected: { getSnapshot: () => ({ next: nativeDefault }) },
  sessions: { selectModel: () => assert.fail('must use task adapter') },
}
const ContractConversation = createNativeConversation(React, sessions, {
  directoryFor: () => fixtureDirectory,
  selectModel: () => assert.fail('not layout'),
  readTaskModel: async () => ({ managed: true }),
  selectTaskModel: async () => {
    if (fixtureReject) throw Object.assign(new Error('Host rejected model'), { code: 'invalid-model' })
    return { selected: ownSelection }
  },
})
const contractPane = mount('native-contract', ContractConversation, { taskModelManaged: true })
leases.at(-1).resolve()
await new Promise(setImmediate)
contractPane.render()
const nativeSelect = nativeModelDirectory.select.call(fixtureDirectory, ownSelection)
assert.equal(fixtureDirectory.store.getSnapshot().status, 'selecting')
assert.notEqual(fixtureDirectory.store.getSnapshot().pending, null)
const selectionReply = await nativeSelect
assert.deepEqual(selectionReply, { ok: true, value: undefined }, 'native menu closes on result.ok')
assert.equal(fixtureDirectory.store.getSnapshot().pending, null, 'aria-busy clears after success')
assert.equal(fixtureDirectory.store.getSnapshot().status, 'ready')
assert.deepEqual(fixtureDirectory.store.getSnapshot().current, ownSelection)
fixtureReject = true
const failedReply = await nativeModelDirectory.select.call(fixtureDirectory, nativeDefault)
assert.deepEqual(failedReply, { ok: false, error: { code: 'invalid-model', message: 'Host rejected model' } })
assert.equal(fixtureDirectory.store.getSnapshot().pending, null, 'aria-busy clears after failure too')
assert.equal(fixtureDirectory.store.getSnapshot().status, 'error')
assert.equal(fixtureDirectory.store.getSnapshot().error, 'invalid-model: Host rejected model')
assert.deepEqual(fixtureDirectory.store.getSnapshot().current, ownSelection)
contractPane.unmount()

const selectedSessions = []
const openedLinks = []
let opensWebInSidebar = true
const NativeLinkConversation = createNativeConversation(React, sessions, undefined, {
  opensWebInSidebar: () => opensWebInSidebar,
  select(sessionId) { selectedSessions.push(sessionId); return true },
  afterSelection(sessionId, run) { selectedSessions.push(sessionId); run() },
})
const linkPane = mount('links', NativeLinkConversation, { nativeLinkSidebar: true })
leases.at(-1).resolve()
await Promise.resolve()
const { onClickCapture, onContextMenuCapture, onKeyDownCapture } = linkPane.render().props
const markdownLink = ({ tag, href, title, target = '_blank', classList = [], attributes = [], inChat = true }) => {
  const values = { href, title }
  const element = {
    classList,
    isConnected: true,
    click() {
      assert.equal(clickLink(element), false, 'native replay is allowed through capture')
      openedLinks.push({ href, title })
    },
    closest(selector) { return (selector === '[data-chat-flow]' ? inChat : true) ? this : null },
    getAttribute(name) { return values[name] ?? null },
    matches(selector) {
      return selector.startsWith('a[')
        ? tag === 'a' && href !== undefined && target === '_blank' && !attributes.includes('download')
        : tag === 'button' && !attributes.includes('data-ref-chip')
    },
  }
  return element
}
function clickLink(element, options = {}, capture = onClickCapture) {
  const { outside = false, ...fields } = options
  const event = {
    button: 0, target: { closest: () => element }, currentTarget: { contains: item => !outside && item === element },
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this.propagationStopped = true },
    ...fields,
  }
  capture(event)
  return event.propagationStopped ?? false
}

const github = markdownLink({ tag: 'a', href: 'https://github.com/CYK16688/dsh-qask#readme' })
const local = markdownLink({ tag: 'button', title: './notes/复核 #1.md', classList: ['_fileMention_13jw0_92', '_fileLink_13jw0_59'] })
const mention = markdownLink({ tag: 'button', title: '/project/different/README.md', classList: ['_fileMention_13jw0_92'] })
assert.equal(clickLink(github), true, 'pointer activation enters the workbench preview')
assert.equal(clickLink(local, { detail: 0 }), true, 'keyboard activation uses the same capture path')
assert.equal(clickLink(mention), true)
assert.equal(clickLink(github, { metaKey: true }), false, 'the host keeps modified clicks')
assert.equal(clickLink(local, { metaKey: true }), true, 'modifier keys still open file buttons like the native renderer')
assert.equal(clickLink(github, { button: 2 }), false)
assert.equal(clickLink(github, { outside: true }), false, 'React portal events cannot open a workbench preview')
assert.equal(clickLink(markdownLink({ tag: 'a', href: 'mailto:hello@example.com' })), false)
assert.equal(clickLink(markdownLink({ tag: 'a', href: 'https://example.com', attributes: ['download'] })), false)
assert.equal(clickLink(markdownLink({ tag: 'a', href: 'https://example.com', target: '_self' })), false)
assert.equal(clickLink(markdownLink({ tag: 'a', href: 'https://example.com', inChat: false })), false)
assert.equal(clickLink(markdownLink({ tag: 'button', classList: ['_fileLink_13jw0_59'] })), true, 'native file actions also support links without titles')
assert.equal(clickLink(markdownLink({ tag: 'button', title: 'menu', classList: ['_fileMention_13jw0_92'], attributes: ['data-ref-chip'] })), false)
assert.equal(clickLink(markdownLink({ tag: 'button', title: 'menu', classList: ['ordinary-button'] })), false)
opensWebInSidebar = false
assert.equal(clickLink(github), false, 'the host browser preference handles the original click')
assert.equal(clickLink(github, { type: 'contextmenu', button: 2 }, onContextMenuCapture), false)
assert.equal(clickLink(local, { type: 'keydown', key: 'F10', shiftKey: true }, onKeyDownCapture), false)
assert.equal(clickLink(local, { type: 'keydown', key: 'Enter' }, onKeyDownCapture), false)
assert.deepEqual(openedLinks, [
  { href: 'https://github.com/CYK16688/dsh-qask#readme', title: undefined },
  { href: undefined, title: './notes/复核 #1.md' },
  { href: undefined, title: '/project/different/README.md' },
  { href: undefined, title: './notes/复核 #1.md' },
  { href: undefined, title: undefined },
])
assert.deepEqual(selectedSessions, Array(7).fill('links'))
linkPane.unmount()

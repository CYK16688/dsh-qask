import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createBroadcastVoiceInput} from '../lib/broadcast-voice.js'

const react = {
  Component: class {},
  useMemo: factory => factory(),
  useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  createElement: (type, props, ...children) => ({type, props, children}),
}
const store = value => ({subscribe: () => () => {}, getSnapshot: () => value})
const locale = {...store({revision: 1}), bind: ns => name => ns + '.' + name}
function initialize(entry) {
  const slots = {subscribe: () => () => {}, entriesOfSlot(key) {
    assert.equal(key, 'conversation.input.activity')
    return entry ? [entry] : []
  }}
  return createBroadcastVoiceInput(react, slots, locale)
}
function mountedControl(component, props) {
  const boundary = component(props)
  if (!boundary) return null
  const [bound] = boundary.children
  return bound.type(bound.props)
}

test('broadcast mounts the elected voice plugin with its original recording service and a broadcast-owned insertion', async () => {
  const Official = () => {}
  const bookmark = {start: 2}
  const inserts = []
  const readiness = {connected: true}
  const services = {
    createRecording: () => 'configured microphone',
    transcribe: async () => ({text: 'recognized'}),
    hooks: {speechReadiness: store(readiness), pluginNavigation: store(true)},
    openSettings: () => 'existing settings',
  }
  const component = initialize({locale: 'voice-input', component: Official,
    inject(id) { assert.equal(id, 'anchor'); return services }})
  const inputActions = {captureInsertion: () => bookmark, insertText(text, span) {inserts.push([text,span]); return true}}
  const node = mountedControl(component, {sessionId: 'anchor', inputActions, locked: true, onActiveChange() {}})
  assert.equal(node.type, Official)
  assert.equal(node.props.transcribe, services.transcribe)
  assert.equal(node.props.createRecording, services.createRecording)
  assert.equal(node.props.openSettings, services.openSettings)
  assert.equal(node.props.t('start'), 'voice-input.start')
  assert.equal(node.props.useSpeechReadiness(value => value.connected), true)
  assert.equal(node.props.usePluginNavigation(value => value), true)
  assert.equal(node.props.locked, true)
  node.props.inputActions.insertText((await node.props.transcribe()).text, node.props.inputActions.captureInsertion())
  assert.deepEqual(inserts, [['recognized', bookmark]])
})

test('unavailable, shadowed or incompatible native voice contributions leave broadcast usable', () => {
  const props = {sessionId: 'anchor', locked: false, inputActions: {}, onActiveChange() {}}
  for (const entry of [
    undefined, {locale: 'other-provider', inject() {assert.fail('other slot contribution invoked')}},
    {locale: 'voice-input', component() {}, inject() {throw new Error('not available')}},
    {locale: 'voice-input', component() {}, inject() {return {transcribe() {}, createRecording() {},
      hooks: {speechReadiness: {}, pluginNavigation: store(true)}}}},
  ]) assert.equal(mountedControl(initialize(entry), props), null)
  assert.equal(createBroadcastVoiceInput(react, {subscribe() {}, entriesOfSlot() {return []}}, {bind() {}}), undefined)
})

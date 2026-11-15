import assert from 'node:assert/strict'
import test from 'node:test'
import { createBroadcastComposer, prepareBroadcastAttachments } from '../lib/broadcast-composer.js'

const makeFile = (name, type) => Object.assign(new Blob(['test'], { type }), { name })
const image = { id: 'image', file: makeFile('example.png', 'image/png') }
const document = { id: 'file', file: makeFile('notes.txt', 'text/plain') }
const targets = [{ id: 'p1', sessionId: 'session-1' }, { id: 'p2', sessionId: 'session-2' }]
const receipt = (receiptId) => ({ ok: true, value: { receiptId } })

test('native image and file uploads create ordered, session-specific receipts', async () => {
  const progress = []
  const signal = new AbortController().signal
  const result = await prepareBroadcastAttachments({
    async upload(sessionId, file, name, requestSignal) {
      assert.equal(file, document.file)
      assert.equal(name, 'notes.txt')
      assert.equal(requestSignal, signal)
      return receipt(`${sessionId}-document`)
    },
    async uploadImage(sessionId, file, mediaType, name, requestSignal) {
      assert.equal(file, image.file)
      assert.equal(mediaType, 'image/png')
      assert.equal(name, 'example.png')
      assert.equal(requestSignal, signal)
      return receipt(`${sessionId}-image`)
    },
  }, targets, [image, document], signal, (...args) => progress.push(args))

  assert.deepEqual({ ...result.attachmentReceipts }, {
    p1: ['session-1-image', 'session-1-document'],
    p2: ['session-2-image', 'session-2-document'],
  })
  assert.deepEqual({ ...result.errors }, {})
  assert.deepEqual(progress, [[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]])
})

test('a failed upload omits the pane instead of exposing a partial attachment list', async () => {
  const result = await prepareBroadcastAttachments({
    async upload(sessionId) {
      return sessionId === 'session-2' ? { ok: false, error: { message: 'upload denied' } } : receipt('p1-document')
    },
    async uploadImage(sessionId) { return receipt(`${sessionId}-image`) },
  }, targets, [image, document])
  assert.deepEqual({ ...result.attachmentReceipts }, { p1: ['session-1-image', 'p1-document'] })
  assert.deepEqual({ ...result.errors }, { p2: 'notes.txt：upload denied' })
})

test('broadcast Enter queues and Cmd/Ctrl+Enter steers attachment-only drafts', () => {
  const Composer = createBroadcastComposer({
    createElement(type, props, ...children) { return { type, props, children } },
    useEffect() {},
    useRef(current) { return { current } },
    useState(initial) { return [initial, () => {}] },
  })
  const sends = []
  const render = (busy, selectedPaneIds = ['p1']) => Composer({ text: '', files: [image], busy,
    recipients: [{ id: 'p1', title: 'Pane 1' }], selectedPaneIds,
    onSend(mode) { sends.push(mode) }, onTextChange() {}, onFilesChange() {} })
  const editable = render(false)
  const textarea = editable.children.find((node) => node?.type === 'textarea')
  const key = (modifiers = {}) => textarea.props.onKeyDown({ key: 'Enter', preventDefault() {}, ...modifiers })
  key({ metaKey: true, nativeEvent: { isComposing: true }, preventDefault() { assert.fail('IME Enter intercepted') } })
  key({ shiftKey: true, preventDefault() { assert.fail('Shift+Enter intercepted') } })
  key({ repeat: true })
  assert.deepEqual(sends, [])
  key()
  key({ metaKey: true })
  key({ ctrlKey: true })
  editable.props.onSubmit({ preventDefault() {} })
  render(true).props.onSubmit({ preventDefault() {} })
  render(false, []).props.onSubmit({ preventDefault() {} })
  assert.deepEqual(sends, ['queue', 'steer', 'steer', 'queue'])
})

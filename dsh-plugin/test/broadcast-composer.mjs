import assert from 'node:assert/strict'
import test from 'node:test'
import { broadcastSuggestionToken, createBroadcastComposer, prepareBroadcastAttachments } from '../lib/broadcast-composer.js'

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
      assert.ok(requestSignal instanceof AbortSignal && !requestSignal.aborted)
      return receipt(`${sessionId}-document`)
    },
    async uploadImage(sessionId, file, mediaType, name, requestSignal) {
      assert.equal(file, image.file)
      assert.equal(mediaType, 'image/png')
      assert.equal(name, 'example.png')
      assert.ok(requestSignal instanceof AbortSignal && !requestSignal.aborted)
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

test('an aborted upload settles even when the host never returns a receipt', async () => {
  const controller = new AbortController()
  let nativeSignal
  const sending = prepareBroadcastAttachments({
    upload(_sessionId, _file, _name, signal) {
      nativeSignal = signal
      return new Promise(() => {})
    },
  }, targets.slice(0, 1), [document], controller.signal)
  assert.equal(nativeSignal.aborted, false)
  controller.abort()
  const result = await sending
  assert.equal(nativeSignal.aborted, true)
  assert.equal(result.errors.p1, '附件上传已取消')
  assert.deepEqual({...result.attachmentReceipts}, {})
})

const Composer = createBroadcastComposer({
  createElement(type, props, ...children) { return { type, props, children } },
  useEffect() {},
  useRef(current) { return { current } },
  useState(initial) { return [initial, () => {}] },
})

test('broadcast Enter queues and Cmd/Ctrl+Enter steers attachment-only drafts', () => {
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

test('compare stays a visible labelled action while history and collapse reuse icon slots', () => {
  const clicks = []
  const compareRound = { scope: 'round', onClick: () => clicks.push('compare') }
  const onOpenBroadcastHistory = () => clicks.push('history')
  function renderActions(props = {}) {
    const form = Composer({
      text: 'Draft', files: [], busy: false, recipients: [{ id: 'p1', title: 'Pane 1' }], selectedPaneIds: ['p1'],
      onCollapse() {}, attachmentProgress: { completed: 1, total: 2 },
      onSelectRecipient() {}, onTextChange() {}, onFilesChange() {}, onSend() { assert.fail('Unexpected broadcast') },
      ...props,
    })
    const row = form.children.find((node) => node?.props?.className === 'dsh-broadcast__actions')
    return row.children.filter((node) => node && !node.props.hidden)
  }
  const actionNames = (nodes) => nodes.map((node) => node.props.className.replace('dsh-broadcast__', ''))
  // Collapse and history share the compact round icon slot.
  assert.deepEqual(actionNames(renderActions()), ['add', 'tool', 'status', 'target'])
  const compareOnly = renderActions({ compare: compareRound })
  assert.deepEqual(actionNames(compareOnly), ['add', 'compare', 'tool', 'status', 'target'])
  const [, compare] = compareOnly
  assert.deepEqual(compare.children.slice(1), ['对比本轮'])
  const latest = renderActions({ compare: { ...compareRound, scope: 'latest' } })[1]
  assert.equal(latest.props['aria-label'], '对比最新结果')
  assert.deepEqual(latest.children.slice(1), ['对比最新结果'])
  const historyOnly = renderActions({ onOpenBroadcastHistory })
  assert.deepEqual(actionNames(historyOnly), ['add', 'tool', 'tool', 'status', 'target'])
  const history = historyOnly[1]
  assert.equal(history.props['aria-label'], '广播记录')
  assert.equal(history.children[0].props['aria-hidden'], true)

  const actions = renderActions({ compare: compareRound, onOpenBroadcastHistory })
  assert.deepEqual(actionNames(actions), ['add', 'compare', 'tool', 'tool', 'status', 'target'])
  const [, visibleCompare, visibleHistory, , , target] = actions
  assert.deepEqual(visibleCompare.children.slice(1), ['对比本轮'])
  assert.equal(visibleHistory.props['aria-label'], '广播记录')
  assert.equal(target.children.find((node) => node?.props.type === 'submit').props.disabled, false)
  for (const button of [visibleCompare, visibleHistory]) {
    assert.equal(button.type, 'button')
    assert.equal(button.props.type, 'button')
    button.props.onClick()
  }
  assert.deepEqual(clicks, ['compare', 'history'])
})

test('skill and file completion replace only the token at the caret', () => {
  const token = (text) => {
    const caret = text.indexOf('|')
    return broadcastSuggestionToken(text.replace('|', ''), caret)
  }
  assert.deepEqual(token('请用 /fr|ont 审查'), {kind: 'skill', query: 'fr', start: 3, end: 9})
  assert.deepEqual(token('读 @"a b| c.txt" 后继续'), {kind: 'file', query: 'a b', start: 2, end: 14})
  assert.deepEqual(token('读 @src/n|ame.ts'), {kind: 'file', query: 'src/n', start: 2, end: 14})
  assert.deepEqual(token('读 @src/a|，然后比较'), {kind: 'file', query: 'src/a', start: 2, end: 8})
  for (const text of ['user@example|', '请看@readme|', 'https://abc|', '/usr/bin|', 'email me |', 'x @README.md |']) {
    assert.equal(token(text), undefined)
  }
  assert.deepEqual(broadcastSuggestionToken('用 /skill:front 审查', 11, 'skill:'),
    {kind: 'skill', query: 'fr', start: 2, end: 14})
  assert.equal(broadcastSuggestionToken('用 /skill:front 审查', 11), undefined)
})

test('an open candidate menu blocks sending while loading, empty, or failed', async () => {
  const states = []
  const refs = []
  const effects = []
  let stateIndex, refIndex, effectIndex
  const sent = []
  const replies = new Map()
  const Composer = createBroadcastComposer({
    createElement(type, props, ...children) { return {type, props, children} },
    useState(initial) {
      const index = stateIndex++
      if (!(index in states)) states[index] = initial
      return [states[index], (value) => { states[index] = value }]
    },
    useRef(initial) {
      const index = refIndex++
      return refs[index] ??= {current: initial}
    },
    useEffect(effect, deps) {
      const index = effectIndex++
      const previous = effects[index]
      if (previous && deps.every((value, index) => Object.is(value, previous.deps[index]))) return
      previous?.cleanup?.()
      effects[index] = {deps, cleanup: effect()}
    },
  }, {search: (_kind, query) => replies.get(query).promise})
  const props = {text: '@missing', files: [], busy: false, recipients: [{id: '1', sessionId: 'chat-1'}],
    selectedPaneIds: ['1'], onTextChange: () => {}, onSend: (mode) => sent.push(mode)}
  function render() {
    stateIndex = refIndex = effectIndex = 0
    const form = Composer(props)
    return {form, textarea: form.children.find(node => node?.type === 'textarea')}
  }
  function press(view, key, modifiers = {}) {
    let prevented = false
    view.textarea.props.onKeyDown({key, ...modifiers, stopPropagation() {}, preventDefault() { prevented = true }})
    assert.equal(prevented, true)
  }
  function checkBlocked(view) {
    press(view, 'Enter')
    press(view, 'Enter', {metaKey: true})
    press(view, 'Enter', {ctrlKey: true})
    view.form.props.onSubmit({preventDefault() {}})
    assert.deepEqual(sent, [])
  }
  try {
    for (const [query, fail] of [['missing', false], ['unavailable', true]]) {
      const pending = Promise.withResolvers()
      const started = Promise.withResolvers()
      replies.set(query, {get promise() { started.resolve(); return pending.promise }})
      props.text = '@' + query
      render().textarea.props.onChange({currentTarget: {value: props.text,
        selectionStart: props.text.length, selectionEnd: props.text.length}})
      checkBlocked(render())
      await started.promise
      if (fail) pending.reject(new Error('offline'))
      else pending.resolve([])
      await pending.promise.catch(() => {})
      const settled = render()
      const menu = settled.form.children.find(node => node?.props?.className === 'dsh-broadcast__suggestions')
      assert.match(menu.children[1].children[0], fail ? /暂时无法/ : /没有匹配/)
      checkBlocked(settled)
    }
    press(render(), 'Escape')
    press(render(), 'Enter')
    press(render(), 'Enter', {metaKey: true})
    assert.deepEqual(sent, ['queue', 'steer'])
  } finally {
    for (const entry of effects) entry.cleanup?.()
  }
})

test('native dictation edits the captured broadcast selection and detects a changed draft', () => {
  const VoiceInput = () => null
  const VoiceComposer = createBroadcastComposer({
    createElement(type, props, ...children) { return {type, props, children} },
    useRef(current) { return {current} },
    useState(initial) { return [initial, () => {}] },
    useEffect() {},
  }, undefined, VoiceInput)
  const writes = []
  const props = {text: '比较两个方案', files: [], busy: false, recipients: [{id: '1', sessionId: 'chat-1'}],
    selectedPaneIds: ['1'], onTextChange: text => writes.push(text), onSend() { assert.fail('Dictation sent the draft') }}
  function find(node, type) {
    if (!node) return
    if (node.type === type) return node
    return node.children?.map(child => find(child, type)).find(Boolean)
  }
  const form = VoiceComposer(props)
  const voice = find(form, VoiceInput)
  assert.equal(voice.props.sessionId, 'chat-1')
  const textarea = {value: props.text, selectionStart: 2, selectionEnd: 4,
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end) },
    focus() {}}
  const ref = find(form, 'textarea').props.ref
  ref.current = textarea
  const {captureInsertion, insertText} = voice.props.inputActions
  const span = captureInsertion()
  textarea.value = '用户改写的草稿'
  assert.equal(insertText('三种', span), false)
  assert.deepEqual(writes, [])
  textarea.value = props.text
  assert.equal(insertText('三种', span), true)
  assert.deepEqual(writes, ['比较三种方案'])
  ref.current = null
  assert.equal(insertText('迟到的识别结果', span), false)
  let prevented = false
  form.props.onSubmit({nativeEvent: {submitter: {closest: () => true}}, preventDefault() { prevented = true }})
  assert.equal(prevented, true)
  assert.equal(find(VoiceComposer({...props, textOnly: true}), VoiceInput), undefined)
  assert.equal(find(VoiceComposer({...props, nativeInput: true}), VoiceInput), undefined)
})

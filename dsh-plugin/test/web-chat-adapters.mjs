import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { buildWebChatDispatchScript, canDispatchWebChat, getWebChatAdapter, webChatPresets } from '../lib/web-chat-adapters.js'

const chatGpt = 'https://chatgpt.com/'
const gemini = 'https://gemini.google.com/app'
const doubao = 'https://www.doubao.com/chat/'
const claude = 'https://claude.ai/new'
const copilot = 'https://copilot.microsoft.com/'
const deepSeek = 'https://chat.deepseek.com/'
const kimi = 'https://www.kimi.com/'
const custom = 'https://chat.example.test/'
const prompt = '第一行\n第二行 "`" ${justText}'

function fixture(currentUrl, { draft = '', disabled = false, hidden = false, topFrame = true, editable = false,
  onInput, beforeSend, multipleEditors = false, labelled = false, competingButton = false, authenticationForm = false, chromeLineBreaks = false,
  outsideComposer = false, stopControl = false, editorSelector, sendSelector, controlReadyAfter = 0, rejectInsertion = false } = {}) {
  const location = new URL(currentUrl)
  const events = []
  const writes = []
  const clicks = []
  const queries = []
  const navigation = new EventTarget()
  let waits = 0
  const form = { querySelector: () => authenticationForm ? {} : null, contains: () => !outsideComposer }
  const composer = { contains: () => !outsideComposer }
  const base = {
    isConnected: true,
    getClientRects: () => hidden ? [] : [{}],
    closest: selector => selector === 'form' && !competingButton ? form : selector === '._77cefa5' ? composer : null,
    matches: () => false,
    dispatchEvent(event) {
      events.push(event.type)
      if (event.type === 'input') onInput?.(location, navigation)
    },
  }
  class HTMLTextAreaElement {
    get value() { return draft }
    set value(value) { writes.push(value); draft = value }
  }
  class HTMLInputElement {}
  const target = editable
    ? { ...base, isContentEditable: true, get innerText() { return chromeLineBreaks ? draft.replaceAll('\n', '\n\n') : draft },
      focus: () => { document.activeElement = target },
      contains: element => element === target }
    : Object.assign(new HTMLTextAreaElement(), base)
  const control = {
    ...base,
    matches: () => disabled,
    click: () => clicks.push(draft),
  }
  const document = {
    activeElement: null,
    querySelectorAll(selector) {
      queries.push(selector)
      if (editorSelector) {
        if (selector === editorSelector) return [target]
        if (selector.includes(sendSelector) && waits >= controlReadyAfter) return [control]
        return []
      }
      if (currentUrl === doubao) {
        if (selector.includes('chat_input_send_button')) return competingButton ? [{ ...control }, control] : [control]
        return selector === 'textarea[data-testid="chat_input_input"]' ? [target] : []
      }
      if (currentUrl === deepSeek) {
        if (selector.includes('._52c986b')) {
          if (stopControl && selector.includes('path[d^="M8.3125 0.980206"]')) return []
          return [control]
        }
        return selector === 'textarea[name="search"]' ? [target] : []
      }
      if (selector.includes('send-button')) return [control]
      if (editable && selector.includes('#prompt-textarea')) return [target]
      if (labelled && selector.startsWith('textarea[aria-label')) return multipleEditors ? [target, target] : [target]
      if (!editable && selector.includes('textarea[data-id="prompt-textarea"]')) return multipleEditors ? [target, target] : [target]
      if (selector === 'textarea, [contenteditable="true"]') return multipleEditors ? [target, target] : [target]
      return []
    },
    createRange: () => ({ selectNodeContents: node => assert.equal(node, target) }),
    execCommand(command, _, value) {
      assert.equal(command, 'insertText')
      if (rejectInsertion) return false
      writes.push(value)
      draft = value
      return true
    },
  }
  const selection = { removeAllRanges() {}, addRange() {}, toString: () => draft }
  const window = { getSelection: () => selection, navigation }
  window.top = topFrame ? window : {}
  const run = (configuredUrl, message = prompt, activeUrl = location.href, expiresAt) =>
    vm.runInNewContext(buildWebChatDispatchScript(configuredUrl, message, activeUrl, expiresAt), {
      location, window, document, HTMLTextAreaElement, HTMLInputElement,
      getComputedStyle: () => ({ visibility: 'visible' }),
      Event: class { constructor(type) { this.type = type } },
      setTimeout: resolve => { waits++; beforeSend?.(location, target); resolve() },
    })
  return { run, events, writes, clicks, queries }
}

test('supported domains authorize only exact chat destinations', () => {
  assert.equal(webChatPresets.length, 7)
  for (const site of webChatPresets) {
    assert.equal(getWebChatAdapter(site.url).autoSend, true)
    assert.equal(canDispatchWebChat(site.url, site.url), true)
  }
  assert.equal(canDispatchWebChat('https://chat.openai.com/', 'https://chatgpt.com/c/123'), true)
  assert.equal(canDispatchWebChat(chatGpt, 'https://chatgpt.com:444/'), false)
  assert.equal(canDispatchWebChat(chatGpt, 'https://chatgpt.com.example.test/'), false)
  assert.equal(canDispatchWebChat(chatGpt, 'https://chatgpt.com/auth/login'), false)
  assert.equal(canDispatchWebChat(copilot, 'https://copilot.com/chat'), true)
  assert.equal(canDispatchWebChat(copilot, 'https://copilot.com/chat/123'), true)
  assert.equal(canDispatchWebChat(copilot, 'https://copilot.com/'), false)
  assert.equal(canDispatchWebChat(copilot, 'https://copilot.com/login'), false)
  assert.equal(canDispatchWebChat(copilot, 'https://copilot.cloud.microsoft/'), false)
  assert.equal(canDispatchWebChat('https://kimi.moonshot.cn/', 'https://www.kimi.com/en'), true)
  assert.equal(canDispatchWebChat(kimi, 'https://www.kimi.com/zh'), true)
  assert.equal(canDispatchWebChat(kimi, 'https://www.kimi.com/chat/123'), true)
  assert.equal(canDispatchWebChat(kimi, 'https://www.kimi.com/chat/history'), false)
  assert.equal(canDispatchWebChat(custom, 'https://chat.example.test/#/login?next=chat'), false)
  assert.equal(canDispatchWebChat(custom, 'https://chat.example.test/login.html'), false)
  assert.equal(canDispatchWebChat(custom, 'https://chat.example.test/room/1'), true)
  assert.equal(canDispatchWebChat(custom, 'https://user:secret@chat.example.test/'), false)
  assert.equal(getWebChatAdapter(custom).autoSend, false)
  assert.equal(getWebChatAdapter('http://chatgpt.com/').autoSend, false)
})

test('a recognized chat fills and clicks the send control exactly once', async () => {
  for (const editable of [false, true]) {
    const view = fixture(chatGpt, { editable })
    assert.equal((await view.run(chatGpt)).status, 'sent')
    assert.deepEqual(view.writes, [prompt])
    assert.deepEqual(view.clicks, [prompt])
  }
  const redirected = fixture('https://chatgpt.com/c/123')
  assert.equal((await redirected.run('https://chat.openai.com/')).status, 'sent')
  assert.deepEqual(redirected.clicks, [prompt])
})

test('Doubao and DeepSeek send through their unlabelled composer buttons', async () => {
  for (const url of [doubao, deepSeek]) {
    const view = fixture(url)
    const result = await view.run(url)
    assert.equal(result.status, 'sent', url + ': ' + result.message + ' (' + view.queries.join('; ') + ')')
    assert.deepEqual(view.writes, [prompt])
    assert.deepEqual(view.clicks, [prompt])
  }
})

test('DeepSeek preserves the draft if the action is Stop or belongs to another composer', async () => {
  for (const options of [{ stopControl: true }, { outsideComposer: true }]) {
    const view = fixture(deepSeek, options)
    const result = await view.run(deepSeek)
    assert.equal(result.status, 'filled', result.message + ' (' + view.queries.join('; ') + ')')
    assert.deepEqual(view.writes, [prompt])
    assert.deepEqual(view.clicks, [])
  }
})

test('Gemini, Claude, Copilot and Kimi submit through their provider controls', async () => {
  const geminiEditor = 'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]'
  const cases = [
    { url: gemini, editable: true, editorSelector: geminiEditor, sendSelector: ' button.send-button.submit:not(.stop, .waiting' },
    { url: gemini, editable: true, editorSelector: geminiEditor, sendSelector: 'gem-icon-button.send-button.submit:not(.stop, .waiting' },
    { url: claude, editable: true, editorSelector: '.tiptap.ProseMirror[contenteditable="true"]', sendSelector: 'button[aria-label="Enviar mensaje" i]' },
    { url: 'https://copilot.com/chat', configured: copilot, editorSelector: 'textarea#userInput, textarea#searchbox',
      sendSelector: 'button[aria-label="Submit" i]' },
    { url: kimi, editable: true, editorSelector: '.chat-input-editor[contenteditable="true"]',
      sendSelector: '.send-button-container:not(.disabled, .stop, .loading)' },
  ]
  for (const { url, configured = url, ...options } of cases) {
    const view = fixture(url, options)
    const result = await view.run(configured)
    assert.equal(result.status, 'sent', url + ': ' + result.message)
    assert.deepEqual(view.writes, [prompt])
    assert.deepEqual(view.clicks, [prompt])
  }
})

test('a configured fill-only destination stays fill-only after reaching a recognized chat route', async () => {
  const configured = 'https://copilot.com/'
  const active = 'https://copilot.com/chat'
  const sendSelector = 'button[aria-label="Submit" i]'
  const view = fixture(active, { editorSelector: 'textarea#userInput, textarea#searchbox', sendSelector })

  assert.equal(getWebChatAdapter(configured).autoSend, false)
  assert.equal(canDispatchWebChat(configured, active), true)
  assert.equal((await view.run(configured)).status, 'filled')
  assert.deepEqual(view.writes, [prompt])
  assert.deepEqual(view.clicks, [])
  assert.equal(view.queries.some(selector => selector.includes(sendSelector)), false)
})

test('a composer that enables Send after filling gets one bounded retry and one click', async () => {
  const view = fixture(kimi, { editable: true, editorSelector: '.chat-input-editor[contenteditable="true"]',
    sendSelector: '.send-button-container:not(.disabled, .stop, .loading)', controlReadyAfter: 2 })
  assert.equal((await view.run(kimi)).status, 'sent')
  assert.deepEqual(view.writes, [prompt])
  assert.deepEqual(view.clicks, [prompt])
})

test('multiline contenteditable drafts preserve their exact copyable text', async () => {
  const view = fixture(chatGpt, { editable: true, chromeLineBreaks: true })
  const multiline = '第一行\n\n第二行\n'
  assert.equal((await view.run(chatGpt, multiline)).status, 'sent')
  assert.deepEqual(view.writes, [multiline])
  assert.deepEqual(view.clicks, [multiline])
})

test('custom destinations fill a unique editor without clicking a send control', async () => {
  const view = fixture(custom)
  assert.equal((await view.run(custom)).status, 'filled')
  assert.deepEqual(view.writes, [prompt])
  assert.deepEqual(view.events, ['input'])
  assert.deepEqual(view.clicks, [])
  assert.equal(view.queries.some(selector => selector.includes('send-button')), false)

  const incomplete = fixture(custom, { editable: true, rejectInsertion: true })
  assert.equal((await incomplete.run(custom)).status, 'fill-uncertain')
  assert.deepEqual(incomplete.clicks, [])

  const ambiguous = fixture(custom, { multipleEditors: true })
  assert.equal((await ambiguous.run(custom)).status, 'unavailable')
  assert.deepEqual(ambiguous.writes, [])
})

test('competing chat editors and send buttons leave control with the user', async () => {
  for (const url of [custom, chatGpt]) {
    const view = fixture(url, { multipleEditors: true, labelled: true })
    assert.equal((await view.run(url)).status, 'unavailable')
    assert.deepEqual(view.writes, [])
    assert.deepEqual(view.clicks, [])
  }
  const view = fixture(doubao, { competingButton: true })
  assert.equal((await view.run(doubao)).status, 'filled')
  assert.deepEqual(view.writes, [prompt])
  assert.deepEqual(view.clicks, [])
})

test('redirects and nested frames are blocked before reading or writing any editor', async () => {
  for (const view of [fixture('https://untrusted.example.test/'), fixture('https://chatgpt.com/auth/login'),
    fixture(chatGpt, { topFrame: false })]) {
    assert.equal((await view.run(chatGpt)).status, 'blocked')
    assert.deepEqual(view.queries, [])
    assert.deepEqual(view.writes, [])
    assert.deepEqual(view.clicks, [])
  }
  const redirect = fixture(chatGpt, { beforeSend: location => { location.pathname = '/auth/login' } })
  assert.equal((await redirect.run(chatGpt)).status, 'fill-uncertain')
  assert.deepEqual(redirect.writes, [prompt])
  assert.deepEqual(redirect.clicks, [])
})

test('broadcast stays bound to the conversation that was open when sending began', async () => {
  const initialUrl = 'https://chatgpt.com/c/old'
  const nextUrl = 'https://chatgpt.com/c/next'
  const beforeFill = fixture(nextUrl)
  assert.equal((await beforeFill.run(chatGpt, prompt, initialUrl)).status, 'blocked')
  assert.deepEqual(beforeFill.writes, [])
  const beforeClick = fixture(initialUrl, { beforeSend: location => { location.href = nextUrl } })
  assert.equal((await beforeClick.run(chatGpt)).status, 'fill-uncertain')
  assert.deepEqual(beforeClick.writes, [prompt])
  assert.deepEqual(beforeClick.clicks, [])
  const roundTrip = fixture(initialUrl, { onInput(location, navigation) {
    location.href = nextUrl
    navigation.dispatchEvent(new Event('navigate'))
    location.href = initialUrl
  } })
  assert.equal((await roundTrip.run(chatGpt)).status, 'fill-uncertain')
  assert.deepEqual(roundTrip.clicks, [])
  const expired = fixture(initialUrl)
  assert.equal((await expired.run(chatGpt, prompt, initialUrl, Date.now() - 1)).status, 'unavailable')
  assert.deepEqual(expired.writes, [])
})

test('unavailable controls preserve webpage drafts and never fall back to pressing Enter', async () => {
  for (const view of [fixture(chatGpt, { draft: '未发送的原始草稿' }), fixture(chatGpt, { hidden: true }),
    fixture(chatGpt, { authenticationForm: true })]) {
    assert.equal((await view.run(chatGpt)).status, 'unavailable')
    assert.deepEqual(view.writes, [])
    assert.deepEqual(view.clicks, [])
  }
  const disabled = fixture(chatGpt, { disabled: true })
  assert.equal((await disabled.run(chatGpt)).status, 'filled')
  assert.deepEqual(disabled.writes, [prompt])
  assert.deepEqual(disabled.clicks, [])
})

// Optional integration test. A local Chromium test binary renders seven in-memory webpages.
// Every page request is intercepted. The browser has no account profile or usable network proxy.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWebChatDispatchScript, webChatPresets } from '../lib/web-chat-adapters.js'

const binary = process.argv[2]
if (!binary) throw new Error('Pass the path to the local Chromium test executable')
const profile = await mkdtemp(join(tmpdir(), 'qask-web-fixtures-'))
const client = spawn(binary, ['--headless', '--remote-debugging-pipe', '--disable-background-networking',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-gpu', '--disable-sync',
  '--disable-quic', '--disable-extensions', '--no-first-run', '--proxy-server=http://127.0.0.1:1',
  '--host-resolver-rules=MAP * ~NOTFOUND', '--user-data-dir=' + profile, 'about:blank'],
{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
const exit = once(client, 'close').catch(() => {})
const reader = client.stdio[4]
const writer = client.stdio[3]
const pending = new Map()
const loads = new Map()
const pages = new Map()
const unexpected = []
function disconnected(error) {
  const packet = {error: {message: 'Local Chromium stopped: ' + error}}
  for (const notify of pending.values()) notify(packet)
  pending.clear()
}
client.once('error', disconnected)
client.once('close', (code, signal) => disconnected(signal || code))
writer.on('error', disconnected)
let id = 0
let buffered = ''
function request(method, params = {}, sessionId) {
  const key = ++id
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(key)
      reject(new Error('Browser test timed out: ' + method))
    }, 15_000)
    pending.set(key, packet => {
      clearTimeout(timer)
      if (packet.error) reject(new Error(packet.error.message))
      else resolve(packet.result)
    })
    writer.write(JSON.stringify({ id: key, method, params, sessionId }) + '\0')
  })
}
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; connect-src 'none'"
async function receive(packet) {
  if (packet.id) {
    pending.get(packet.id)?.(packet)
    pending.delete(packet.id)
    return
  }
  const session = packet.sessionId
  if (packet.method === 'Page.loadEventFired') loads.get(session)?.()
  if (packet.method !== 'Fetch.requestPaused') return
  const { requestId, request: resource, resourceType } = packet.params
  const page = pages.get(session)
  if (page?.url === resource.url && resource.method === 'GET' && resourceType === 'Document') {
    await request('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' },
        { name: 'Content-Security-Policy', value: csp }],
      body: Buffer.from(page.html).toString('base64') }, session)
  } else {
    unexpected.push([resource.method, resourceType, resource.url])
    await request('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, session)
  }
}
reader.setEncoding('utf8').on('data', chunk => {
  buffered += chunk
  let boundary
  while ((boundary = buffered.indexOf('\0')) >= 0) {
    const raw = buffered.slice(0, boundary)
    buffered = buffered.slice(boundary + 1)
    void receive(JSON.parse(raw)).catch(error => { unexpected.push(error.message) })
  }
})
const forms = {
  ChatGPT: '<form><textarea data-id="prompt-textarea"></textarea><button data-testid="send-button">Send</button></form>',
  Gemini: '<input-area-v2><rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea><div data-test-id="send-button-container"><button class="send-button submit">Send</button></div></input-area-v2>',
  '豆包': '<textarea data-testid="chat_input_input"></textarea><button data-testid="chat_input_send_button">Send</button>',
  Claude: '<div data-testid="composer"><div class="tiptap ProseMirror" contenteditable="true"></div><button aria-label="Enviar mensaje">Send</button></div>',
  Copilot: '<form><textarea id="userInput"></textarea><button aria-label="Submit">Send</button></form>',
  DeepSeek: '<div class="_77cefa5"><textarea name="search"></textarea><button data-testid="send-button">Send</button></div>',
  Kimi: '<div data-testid="chat-editor"><div class="chat-input-editor" contenteditable="true"></div><button data-testid="chat-send">Send</button></div>',
}
const fixture = form => `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>[contenteditable]{display:block;min-height:32px}</style>
  ${form}<output></output><script>
  const editor = document.querySelector('textarea,[contenteditable]')
  const output = document.querySelector('output')
  window.clicks = 0
  document.querySelector('button').onclick = event => {
    event.preventDefault(); window.clicks++
    const value = editor.value ?? editor.innerText
    queueMicrotask(() => { output.textContent = '本地回执 ' + value })
  }
  </script>`

async function page(url, html) {
  const { targetId } = await request('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await request('Target.attachToTarget', { targetId, flatten: true })
  await request('Page.enable', {}, sessionId)
  await request('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId)
  pages.set(sessionId, { url, html })
  let timer
  const loaded = new Promise((resolve, reject) => {
    loads.set(sessionId, resolve)
    timer = setTimeout(() => reject(new Error('Fixture page did not load')), 12_000)
  })
  try {
    await Promise.all([loaded, request('Page.navigate', { url }, sessionId)])
  } finally { clearTimeout(timer); loads.delete(sessionId) }
  return async expression => {
    const { result, exceptionDetails } = await request('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    }, sessionId)
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description)
    return result.value
  }
}
try {
  for (const { name, url } of webChatPresets) {
    assert.ok(forms[name], name)
    const run = await page(url, fixture(forms[name]))
    const localPrompt = 'fixture-' + name
    assert.equal((await run(buildWebChatDispatchScript(url, localPrompt, url))).status, 'sent', name)
    assert.deepEqual(await run('[window.clicks,document.querySelector("output").textContent]'),
      [1, '本地回执 ' + localPrompt], name)
    console.log(name + ' · 本地回执 1 次')
  }
  const configured = webChatPresets[0].url
  const login = new URL('/auth/login', configured).href
  const auth = await page(login, fixture(forms.ChatGPT))
  assert.equal((await auth(buildWebChatDispatchScript(configured, 'fixture', login))).status, 'blocked')
  assert.deepEqual(await auth('[window.clicks, document.querySelector("textarea").value]'), [0, ''])
  const draft = 'https://fixture.invalid/'
  const custom = await page(draft, fixture('<textarea aria-label="message"></textarea><button>Send</button>'))
  assert.equal((await custom(buildWebChatDispatchScript(draft, 'draft', draft))).status, 'filled')
  assert.deepEqual(await custom('[window.clicks, document.querySelector("textarea").value]'), [0, 'draft'])
  const split = await page(draft, fixture('<textarea aria-label="Message support"></textarea><textarea placeholder="Message the team"></textarea><button>Send</button>'))
  assert.equal((await split(buildWebChatDispatchScript(draft, 'which chat?', draft))).status, 'unavailable')
  assert.deepEqual(await split('[window.clicks, ...Array.from(document.querySelectorAll("textarea"), editor => editor.value)]'), [0, '', ''])
  const doubao = webChatPresets.find(site => site.name === '豆包').url
  const competing = await page(doubao, fixture('<button data-testid="chat_input_send_button">Other conversation</button>' + forms['豆包']))
  assert.equal((await competing(buildWebChatDispatchScript(doubao, 'manual send', doubao))).status, 'filled')
  assert.deepEqual(await competing('[window.clicks, document.querySelector("textarea").value]'), [0, 'manual send'])
  assert.deepEqual(unexpected, [])
  console.log('登录页未填入；自定义站仅填入；额外网页请求为零。')
} finally {
  client.kill('SIGKILL')
  await exit
  await rm(profile, { recursive: true, force: true })
}

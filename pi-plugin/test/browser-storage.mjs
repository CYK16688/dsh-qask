import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, open, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { startWorkbench } from '../dist/server.mjs'

const webChat = 'dsh-multipane.web-chat'
const hub = 'dsh-multipane.hub-session-id'
const id = 'comparison:test-run:broadcast:test-batch'
const wireType = 'application/octet-stream'
const wireHeader = (files) => {
  const metadata = Buffer.from(JSON.stringify(files), 'utf8')
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32BE(metadata.byteLength)
  return Buffer.concat([prefix, metadata])
}
const cachePath = (cacheId) => 'api/browser/attachments?' + new URLSearchParams({ cacheId })

async function loadBrowserCodec() {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/browser-storage-wire.ts', import.meta.url))],
    bundle: true, write: false, platform: 'browser', format: 'esm',
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
}

async function withHost(t) {
  const dir = await mkdtemp(join(tmpdir(), 'qask-browser-storage-'))
  const dataDir = join(dir, 'data')
  const agentDir = join(dir, 'agent')
  await Promise.all([mkdir(dataDir), mkdir(agentDir)])
  let server
  async function close() {
    await server?.close()
    server = undefined
  }
  t.after(async () => {
    await close()
    await rm(dir, { recursive: true, force: true })
  })
  return {
    dataDir, close,
    async open() {
      server = await startWorkbench({ dataDir, agentDir })
      const url = server.url
      const html = await (await fetch(url)).text()
      const token = html.match(/name="qask-token" content="([^"]+)"/)?.[1]
      assert.ok(token)
      const request = (path, body, type, authenticated = true) => fetch(new URL(path, url), {
        method: 'POST', body, headers: {
          ...(type ? { 'content-type': type } : {}),
          ...(authenticated ? { 'x-qask-token': token } : {}),
        },
      })
      return {
        url, request,
        async preferences(body = {}) {
          const response = await request('api/browser/preferences', JSON.stringify(body), 'application/json')
          const reply = await response.json()
          assert.equal(reply.ok, true, JSON.stringify(reply))
          return reply.value
        },
        async save(cacheId, body) {
          const response = await request(cachePath(cacheId), body, wireType)
          const reply = await response.json()
          assert.equal(reply.ok, true, JSON.stringify(reply))
        },
        load: (cacheId) => request(cachePath(cacheId)),
      }
    },
  }
}

test('the authenticated storage routes recover DSH preferences and original attachments across workbench restarts', async (t) => {
  const host = await withHost(t)
  const legacy = JSON.stringify({ layout: 'triple', sites: [{ id: 'existing', url: 'https://example.com/', name: '原网站' }] })
  await writeFile(join(host.dataDir, 'web-chat.json'), legacy)
  const first = await host.open()
  assert.deepEqual(await first.preferences(), { [webChat]: legacy })

  const webChatValue = JSON.stringify({ layout: 'quad', sites: [{ id: 'custom', url: 'https://example.com/', name: '保留网站' }] })
  const expected = {
    [webChat]: webChatValue,
    [hub]: 'pi-live-test',
    'dsh-multipane:last-workbench:/projects/同一目录': 'test-run',
    'dsh-multipane:last-layout:/projects/同一目录': 'hexa',
    'dsh-multipane.presentation.test-run': '{"layout":"single","defaultLayout":"auto","focused":"mainline"}',
  }
  await Promise.all(Object.entries(expected).map(([key, value]) => first.preferences({ key, value })))

  const rejected = await first.request('api/browser/preferences',
    JSON.stringify({ key: '../../../other.json', value: 'malformed' }), 'application/json')
  assert.equal(rejected.status, 400)
  assert.equal((await first.request('api/browser/preferences', '{}', 'application/json', false)).status, 403)
  assert.equal((await first.request(cachePath(id), undefined, undefined, false)).status, 403)

  const created = await first.request('api/session/create', JSON.stringify({ cwd: host.dataDir }), 'application/json')
  const { ok, value: { sessionId } } = await created.json()
  assert.equal(ok, true)
  const { packAttachmentWire, unpackAttachmentWire } = await loadBrowserCodec()
  const attachments = [
    { id: 'a', file: new File(['text'], '测试.txt', { type: 'text/plain' }) },
    { id: 'b', file: new File([Uint8Array.of(0, 1, 2)], 'image.png', { type: 'image/png' }) },
  ]
  const body = Buffer.from(await packAttachmentWire(attachments).arrayBuffer())
  const malformed = await first.request(cachePath(id), body.subarray(0, -1), wireType)
  assert.equal(malformed.status, 400)
  assert.equal((await first.load(id)).status, 404)
  await first.save(id, body)

  await host.close()
  const resumed = await host.open()
  assert.notEqual(resumed.url, first.url)
  assert.deepEqual(await resumed.preferences(), expected)
  const recovered = await resumed.load(id)
  assert.equal(recovered.status, 200)
  assert.equal(recovered.headers.get('content-type'), wireType)
  const blob = await recovered.blob()
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), body)
  const recoveredFiles = await unpackAttachmentWire(blob)
  assert.deepEqual(recoveredFiles.map(({ id, file }) => [id, file.name, file.type, file.size, file.lastModified]),
    attachments.map(({ id, file }) => [id, file.name, file.type, file.size, file.lastModified]))
  const [original] = recoveredFiles
  const query = new URLSearchParams({ sessionId, name: original.file.name })
  const upload = await resumed.request('api/attachment?' + query, original.file, original.file.type)
  const receipt = await upload.json()
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.match(receipt.value.receiptId, /^[0-9a-f-]{36}$/)
})

test('attachment storage applies the DSH age, entry count, and total bytes limits', async (t) => {
  const host = await withHost(t)
  const api = await host.open()
  const path = join(host.dataDir, 'browser-storage', 'attachments')
  const filename = (id) => join(path, createHash('sha256').update(id).digest('hex') + '.cache')
  const oneByte = Buffer.concat([wireHeader([{ id: 'a', name: 'one.txt', type: 'text/plain', size: 1 }]), Buffer.from('a')])

  await api.save('expired', oneByte)
  const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
  await utimes(filename('expired'), expired, expired)
  assert.equal((await api.load('expired')).status, 404)

  await api.save('oldest', oneByte)
  const previousDay = new Date(Date.now() - 24 * 60 * 60 * 1000)
  await utimes(filename('oldest'), previousDay, previousDay)
  await Promise.all(Array.from({ length: 48 }, (_, index) => api.save('entry-' + index, oneByte)))
  assert.equal((await api.load('oldest')).status, 404)
  assert.equal((await readdir(path)).length, 48)

  const largeBytes = 70 * 1024 * 1024
  const largeHeader = wireHeader([{ id: 'large', name: 'fixture.bin', type: wireType, size: largeBytes }])
  const afterTiny = Date.now() + 1000
  for (const [id, time] of [['large-old', afterTiny], ['large-new', afterTiny + 1000]]) {
    const handle = await open(filename(id), 'wx')
    try {
      await handle.writeFile(largeHeader)
      await handle.truncate(largeHeader.length + largeBytes)
    } finally { await handle.close() }
    await utimes(filename(id), new Date(time), new Date(time))
  }
  await api.save('latest', oneByte)
  assert.equal((await api.load('large-old')).status, 404)
  const names = await readdir(path)
  assert.ok(names.includes(basename(filename('large-new'))))
  assert.equal(names.length, 48)
})

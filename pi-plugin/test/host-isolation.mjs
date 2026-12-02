import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { startWorkbench } from '../dist/server.mjs'

test('Pi keeps settings and histories in its explicit dataDir even when DSH_HOME is set', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'qask-host-isolation-'))
  const oldHome = process.env.DSH_HOME
  const decoy = join(directory, 'other-host')
  const protectedDirectory = join(decoy, 'plugin-data', 'dsh-multipane', 'comparisons')
  await mkdir(protectedDirectory, { recursive: true })
  const protectedFile = join(protectedDirectory, 'state.json')
  const sentinel = JSON.stringify({ version: 1, settings: { automatic: 'manual', defaultPresetId: '', presets: [], stopOthersOnSelect: false },
    runs: [], continuations: {}, preserved: 'must stay byte-for-byte identical' })
  await writeFile(protectedFile, sentinel)
  process.env.DSH_HOME = decoy
  let host
  t.after(async () => {
    await host?.close()
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
    await rm(directory, { recursive: true, force: true })
  })
  const dataDir = join(directory, 'pi')
  const agentDir = join(directory, 'agent')
  await mkdir(agentDir)
  host = await startWorkbench({ dataDir, agentDir })
  const token = (await (await fetch(host.url)).text()).match(/name="qask-token" content="([^"]+)"/)[1]
  async function core(method, body = {}) {
    const reply = await (await fetch(new URL('multipane/api/comparison.' + method, host.url), {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-qask-token': token }, body: JSON.stringify(body),
    })).json()
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return reply.value
  }
  const settings = await core('settings.get')
  assert.equal(settings.automatic, 'explicit')
  await core('settings.save', { settings: { ...settings, automatic: 'manual', taskWindowCount: 4 } })
  await host.close(); host = undefined
  const stored = JSON.parse(await readFile(join(dataDir, 'plugin-data', 'dsh-multipane', 'comparisons', 'state.json'), 'utf8'))
  assert.equal(stored.settings.taskWindowCount, 4)
  assert.equal(await readFile(protectedFile, 'utf8'), sentinel)
})

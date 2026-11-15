import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { readPanes, storePath, updatePanes } from '../lib/store.js'

const exec = promisify(execFile)

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'qask-state-migration-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh')
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(root, { recursive: true, force: true })
  })
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  const git = (args) => exec('git', ['-c', 'core.excludesFile=', ...args], { cwd: workspace })
  await git(['-c', 'init.templateDir=', 'init', '--quiet'])
  return { root, workspace, git }
}

function legacyFile(workspace, hub) {
  return join(workspace, '.dsh', 'multipane', `${hub}.json`)
}

const legacyState = { version: 1, panes: [], layout: { columns: 2 }, broadcasts: [
  { id: 'broadcast-1', text: 'private fixture', mode: 'queue', createdAt: '2026-01-01T00:00:00Z', targets: [] },
] }

test('migrates untracked state outside Git and resolves equivalent workspace paths', async (t) => {
  const { root, workspace, git } = await fixture(t)
  const hub = 'session-legacy'
  const legacy = legacyFile(workspace, hub)
  await mkdir(dirname(legacy), { recursive: true })
  await writeFile(legacy, JSON.stringify(legacyState))
  const unopened = legacyFile(workspace, 'session-unopened')
  await writeFile(unopened, JSON.stringify(legacyState))
  assert.match((await git(['add', '--dry-run', '-A'])).stdout, /session-unopened\.json/)
  const alias = join(root, 'workspace-alias')
  await symlink(workspace, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const destination = storePath(workspace, hub)
  assert.equal(storePath(alias, hub), destination)
  assert.ok(destination.startsWith(process.env.DSH_HOME))

  const reads = await Promise.all([readPanes(workspace, hub), readPanes(alias, hub)])
  for (const file of reads) assert.deepEqual(file.broadcasts, legacyState.broadcasts)
  await assert.rejects(stat(legacy), { code: 'ENOENT' })
  assert.equal(await readFile(unopened, 'utf8'), JSON.stringify(legacyState))
  await updatePanes(workspace, hub, (file) => { file.layout = { preset: 'quad' } })
  assert.deepEqual(JSON.parse(await readFile(destination, 'utf8')).layout, { preset: 'quad' })
  if (process.platform !== 'win32') assert.equal((await stat(destination)).mode & 0o777, 0o600)
  assert.equal((await git(['add', '--dry-run', '-A'])).stdout, '')
})

test('preserves indexed or invalid legacy state without changing the index', async (t) => {
  const { workspace, git } = await fixture(t)
  const hub = 'session-tracked'
  const legacy = legacyFile(workspace, hub)
  await mkdir(dirname(legacy), { recursive: true })
  const original = JSON.stringify(legacyState)
  await writeFile(legacy, original)
  await git(['add', '--', legacy])
  const before = (await git(['ls-files', '--stage'])).stdout
  assert.deepEqual((await readPanes(workspace, hub)).broadcasts, legacyState.broadcasts)
  assert.equal(await readFile(legacy, 'utf8'), original)
  assert.equal((await git(['ls-files', '--stage'])).stdout, before)

  const corruptHub = 'session-invalid'
  const corrupt = legacyFile(workspace, corruptHub)
  await writeFile(corrupt, '{invalid')
  await assert.rejects(readPanes(workspace, corruptHub), /invalid JSON/)
  assert.equal(await readFile(corrupt, 'utf8'), '{invalid')
  await assert.rejects(stat(storePath(workspace, corruptHub)), { code: 'ENOENT' })
  assert.equal((await git(['add', '--dry-run', '-A'])).stdout, '')
})

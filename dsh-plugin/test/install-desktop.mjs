import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { dailyDesktopRunning, prepareSnapshot } from '../scripts/install-desktop.mjs'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh install desktop-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const packageRoot = join(root, 'source')
  const dshHome = join(root, 'isolated')
  const files = {
    'package.json': '{"name":"dsh-multipane","type":"module"}',
    'cordis.patch.yml': 'plugins: []',
    'icon.svg': '<svg/>',
    'lib/index.js': 'export const name = "dsh-multipane"',
    'lib/dsh-client.js': 'bundle one',
    'lib/nested/module.js': 'export {}',
    'lib/.dsh-client-123.js': 'partial build',
    'locale/en.json': '{}',
    'locale/scratch.txt': 'local data',
    'src/client.tsx': 'local source',
    'test/fixture.json': 'local test data',
    'node_modules/a/package.json': '{}',
    '.git/config': 'local git data',
  }
  for (const [name, contents] of Object.entries(files)) {
    const path = join(packageRoot, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents)
  }
  return { root, packageRoot, dshHome }
}

test('prepares only published files and reuses a snapshot for identical bytes', async (t) => {
  const options = await fixture(t)
  const sourceBundle = join(options.packageRoot, 'lib', 'dsh-client.js')
  const [original, concurrent] = await Promise.all([prepareSnapshot(options), prepareSnapshot(options)])
  assert.equal(concurrent, original)
  assert.match(basename(original), /^[a-f0-9]{64}$/)
  assert.equal(dirname(original), join(options.dshHome, 'local-plugins', 'dsh-multipane'))
  assert.deepEqual((await readdir(original)).sort(), ['cordis.patch.yml', 'icon.svg', 'lib', 'locale', 'package.json'])
  assert.deepEqual((await readdir(join(original, 'lib'))).sort(), ['dsh-client.js', 'index.js', 'nested'])
  assert.deepEqual(await readdir(join(original, 'locale')), ['en.json'])

  const originalBundle = join(original, 'lib', 'dsh-client.js')
  const originalMtime = (await stat(originalBundle)).mtimeMs
  await utimes(sourceBundle, 1, 1)
  await writeFile(join(options.packageRoot, 'test', 'fixture.json'), 'updated test data')
  assert.equal(await prepareSnapshot(options), original)
  assert.equal((await stat(originalBundle)).mtimeMs, originalMtime)

  await writeFile(sourceBundle, 'bundle two')
  assert.equal(await readFile(originalBundle, 'utf8'), 'bundle one')
  const updated = await prepareSnapshot(options)
  assert.notEqual(updated, original)
  assert.equal(await readFile(join(updated, 'lib', 'dsh-client.js'), 'utf8'), 'bundle two')

  await rename(join(options.packageRoot, 'lib', 'nested', 'module.js'), join(options.packageRoot, 'lib', 'nested', 'renamed.js'))
  const renamed = await prepareSnapshot(options)
  assert.notEqual(renamed, updated)
  assert.deepEqual((await readdir(dirname(original))).sort(), [original, updated, renamed].map((path) => basename(path)).sort())
})

test('refuses to overwrite a damaged or empty snapshot', async (t) => {
  const options = await fixture(t)
  const snapshot = await prepareSnapshot(options)
  const bundle = join(snapshot, 'lib', 'dsh-client.js')
  await writeFile(bundle, 'damaged')
  await assert.rejects(prepareSnapshot(options), /Existing snapshot has unexpected contents/)
  assert.equal(await readFile(bundle, 'utf8'), 'damaged')

  await rename(snapshot, `${snapshot}.damaged`)
  await mkdir(snapshot)
  await assert.rejects(prepareSnapshot(options), /Existing snapshot has unexpected contents/)
  assert.deepEqual(await readdir(snapshot), [])
})

test('refuses to follow a symbolic link in the publish tree', async (t) => {
  const options = await fixture(t)
  await symlink(join(options.packageRoot, 'test', 'fixture.json'), join(options.packageRoot, 'lib', 'fixture.json'))
  await assert.rejects(prepareSnapshot(options), /Expected a regular file/)
  await assert.rejects(stat(options.dshHome), { code: 'ENOENT' })
})

async function cliFixture(t) {
  const options = await fixture(t)
  const script = join(options.packageRoot, 'scripts', 'install-desktop.mjs')
  await mkdir(dirname(script))
  await copyFile(new URL('../scripts/install-desktop.mjs', import.meta.url), script)

  const bin = join(options.root, 'bin')
  const capture = join(options.root, 'cli-args.json')
  const cli = join(bin, 'dsh stub')
  await mkdir(bin)
  await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync(process.env.DSH_TEST_CAPTURE, JSON.stringify({ args: process.argv.slice(2), home: process.env.DSH_HOME }))
`, { mode: 0o755 })
  return {
    ...options,
    capture,
    script,
    env: {
      ...process.env,
      DSH_CLI: cli,
      DSH_TEST_CAPTURE: capture,
    },
  }
}

test('prepares without calling the CLI and installs into a custom home via the desktop profile', async (t) => {
  const { capture, dshHome, env, root, script } = await cliFixture(t)
  const isolatedEnv = { ...env, DSH_HOME: 'isolated' }
  const prepared = spawnSync(process.execPath, [script, '--prepare-only'], { cwd: root, env: isolatedEnv, encoding: 'utf8' })
  assert.equal(prepared.status, 0, prepared.stderr)
  const snapshot = prepared.stdout.trim()
  assert.equal(dirname(snapshot), join(dshHome, 'local-plugins', 'dsh-multipane'))
  assert.equal(await readFile(join(snapshot, 'lib', 'dsh-client.js'), 'utf8'), 'bundle one')
  await assert.rejects(stat(capture), { code: 'ENOENT' })

  const installed = spawnSync(process.execPath, [script], { cwd: root, env: isolatedEnv, encoding: 'utf8' })
  assert.equal(installed.status, 0, installed.stderr)
  assert.equal(installed.stdout.trim(), snapshot)
  assert.deepEqual(JSON.parse(await readFile(capture, 'utf8')), {
    args: ['plugin', '--profile', 'desktop', 'add', snapshot],
    home: dshHome,
  })
})

test('distinguishes the daily Desktop main process from isolated instances and workers', () => {
  const desktop = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
  const isolatedProcesses = [
    `${desktop} --user-data-dir=/tmp/isolated`,
    `${desktop} --user-data-dir /tmp/isolated`,
    `${desktop} --expose-internals /Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/host.js`,
    `${desktop} --max-old-space-size=512 /Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/worker.js`,
  ].join('\n')
  assert.equal(dailyDesktopRunning(isolatedProcesses), false)
  assert.equal(dailyDesktopRunning(`${isolatedProcesses}\n${desktop}`), true)
})

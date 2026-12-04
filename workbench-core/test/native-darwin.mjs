import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const binary = fileURLToPath(new URL('../src/native/qask-darwin', import.meta.url))
test('macOS recognizes cwd, open descriptors and mapped executables, and releases reaped processes', {
  skip: process.platform !== 'darwin',
}, async t => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'qask-native-busy-')))
  t.after(() => rm(tmp, {recursive: true, force: true}))
  const root = join(tmp, 'worktree')
  const deep = join(root, 'src', 'module')
  await mkdir(deep, {recursive: true})
  const nested = join(deep, 'sample')
  const outside = join(tmp, 'outside')
  await writeFile(nested, 'content')
  await writeFile(outside, 'external')
  await symlink(outside, join(root, 'external-link'))
  const check = () => execFileSync(binary, ['busy', root], {encoding: 'utf8'}).trim()
  assert.equal(check(), '')
  for (const [cwd, held, expected] of [[deep, undefined, true], [tmp, nested, true], [tmp, outside, false]]) {
    const started = Math.floor(Date.now() / 1000)
    const child = spawn(process.execPath, ['-e', `
      if (process.argv[1]) require('node:fs').openSync(process.argv[1], 'r')
      console.log('ready')
      setInterval(() => {}, 60000)
    `, ...(held ? [held] : [])], {cwd, stdio: ['ignore', 'pipe', 'inherit']})
    const closed = once(child, 'close')
    try {
      await once(child.stdout, 'data')
      const seconds = +execFileSync(binary, ['start', String(child.pid)], {encoding: 'utf8'})
      assert.ok(seconds >= started && seconds <= Math.floor(Date.now() / 1000))
      assert.equal(check(), expected ? String(child.pid) : '')
    } finally {
      child.kill()
      await closed
    }
    assert.equal(check(), '')
    assert.throws(() => execFileSync(binary, ['start', String(child.pid)]), {status: 1})
  }
  // The executable remains mapped even after the kernel closes its descriptor.
  const executable = join(deep, 'sleep')
  await copyFile('/bin/sleep', executable)
  await chmod(executable, 0o755)
  const mapped = spawn(executable, ['60'], {cwd: tmp, stdio: 'ignore'})
  const closed = once(mapped, 'close')
  try {
    await once(mapped, 'spawn')
    assert.equal(check(), String(mapped.pid))
  } finally {
    mapped.kill()
    await closed
  }
  assert.equal(check(), '')
})

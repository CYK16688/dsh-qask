import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { link, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  cleanupManagedRoute, findQuarantinedRoute, inspectManagedRoute, inspectQuarantinedRoute, purgeManagedRoute, restoreManagedRoute,
} from '../lib/comparison-cleanup.js'
import {
  captureComparisonSnapshot, captureResultSnapshot, materializeComparisonSnapshot, readComparisonSnapshot,
} from '../lib/comparison-snapshot.js'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-comparison-cleanup-')))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh-home')
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(root, { recursive: true, force: true })
  })

  const source = join(root, 'source')
  await mkdir(join(source, 'src'), { recursive: true })
  git(source, 'init', '-q')
  await writeFile(join(source, '.gitignore'), '*.ignored\n')
  await writeFile(join(source, 'src', 'tracked.txt'), 'original\n')
  git(source, 'add', '.')
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Initial')
  const snapshot = await captureComparisonSnapshot(join(source, 'src'))
  const target = { snapshotId: snapshot.id, routeKey: 'candidate-1', sourceRoot: source }
  const route = await materializeComparisonSnapshot(snapshot, target.routeKey)
  const sibling = await materializeComparisonSnapshot(snapshot, 'chosen-1')
  return { root, source, snapshot, target, route, sibling }
}

const approve = async () => undefined

test('quarantines exact reviewed files and restores the route without touching the source or snapshots', async (t) => {
  const { source, snapshot, target, route, sibling } = await fixture(t)
  const initial = await inspectManagedRoute(target)
  assert.equal(initial.dirty, false)
  assert.equal(initial.worktreePath, route.path)
  assert.equal(initial.cwd, route.cwd)
  assert.ok(initial.files > 2)
  assert.ok(initial.bytes > 0)
  assert.equal(await findQuarantinedRoute(target), undefined)

  await writeFile(join(route.cwd, 'tracked.txt'), 'route result\n')
  const result = await captureResultSnapshot(route.cwd)
  await writeFile(join(route.cwd, 'runtime.ignored'), 'only in this live worktree\n')
  const reviewed = await inspectManagedRoute(target)
  assert.equal(reviewed.dirty, true)
  assert.notEqual(reviewed.fingerprint, initial.fingerprint)
  assert.equal(reviewed.files, initial.files + 1)

  const moved = await cleanupManagedRoute({ ...target, expectedFingerprint: reviewed.fingerprint, beforeWrite: async (current) => {
    assert.deepEqual(current, reviewed)
    assert.equal(await readFile(join(current.cwd, 'tracked.txt'), 'utf8'), 'route result\n')
  } })
  await assert.rejects(lstat(reviewed.wrapperPath), { code: 'ENOENT' })
  const quarantine = { ...target, quarantinePath: moved.quarantinePath }
  const held = await inspectQuarantinedRoute(quarantine)
  assert.deepEqual(await findQuarantinedRoute(target), held)
  assert.equal(held.fingerprint, reviewed.fingerprint)
  assert.equal(held.wrapperPath, moved.quarantinePath)
  assert.equal(await readFile(join(held.cwd, 'runtime.ignored'), 'utf8'), 'only in this live worktree\n')
  assert.equal(await readFile(join(source, 'src', 'tracked.txt'), 'utf8'), 'original\n')
  assert.equal(await readFile(join(sibling.cwd, 'tracked.txt'), 'utf8'), 'original\n')
  assert.deepEqual(await readComparisonSnapshot(snapshot.id), snapshot)
  assert.deepEqual(await readComparisonSnapshot(result.id), result)
  const historical = await materializeComparisonSnapshot(result, 'historical-1')
  assert.equal(await readFile(join(historical.cwd, 'tracked.txt'), 'utf8'), 'route result\n')

  await mkdir(reviewed.wrapperPath, { mode: 0o700 })
  assert.equal(await findQuarantinedRoute(target), undefined)
  await assert.rejects(restoreManagedRoute({ ...quarantine, expectedFingerprint: held.fingerprint, beforeWrite: approve }), { code: 'EEXIST' })
  assert.equal(await readFile(join(held.cwd, 'runtime.ignored'), 'utf8'), 'only in this live worktree\n')
  await rm(reviewed.wrapperPath, { recursive: true })
  const restored = await restoreManagedRoute({ ...quarantine, expectedFingerprint: held.fingerprint, beforeWrite: approve })
  assert.equal(restored.cwd, route.cwd)
  assert.deepEqual(await inspectManagedRoute(target), reviewed)
  await assert.rejects(lstat(moved.quarantinePath), { code: 'ENOENT' })
})

test('refuses stale content, filesystem changes during final host guard, and archive refusal', async (t) => {
  const { target, route } = await fixture(t)
  const initial = await inspectManagedRoute(target)
  const file = join(route.cwd, 'tracked.txt')
  await writeFile(file, 'changed!\n')
  await assert.rejects(cleanupManagedRoute({ ...target, expectedFingerprint: initial.fingerprint, beforeWrite: async () => {
    assert.fail('stale confirmation must not run the host guard')
  } }), /changed since cleanup preview/)
  const reviewed = await inspectManagedRoute(target)
  await assert.rejects(cleanupManagedRoute({ ...target, expectedFingerprint: reviewed.fingerprint, beforeWrite: async () => {
    throw new Error('session resumed')
  } }), /session resumed/)
  await assert.rejects(cleanupManagedRoute({ ...target, expectedFingerprint: reviewed.fingerprint, beforeWrite: async () => {
    await writeFile(file, 'changed?\n')
  } }), /changed during cleanup inspection/)
  assert.equal(await readFile(file, 'utf8'), 'changed?\n')
})

test('rejects traversal, source overlaps, symlink substitutions, hardlinks and nested Git checkouts', async (t) => {
  const { root, target, route } = await fixture(t)
  const { wrapperPath } = await inspectManagedRoute(target)
  await assert.rejects(inspectManagedRoute({ ...target, routeKey: '../candidate-1' }), /invalid.*ID/i)
  await assert.rejects(inspectManagedRoute({ ...target, sourceRoot: route.path }), /overlaps a source worktree/)

  const movedWrapper = join(root, 'moved-wrapper')
  await rename(wrapperPath, movedWrapper)
  await symlink(movedWrapper, wrapperPath)
  await assert.rejects(inspectManagedRoute(target), /unexpected path or ownership/)
  await rm(wrapperPath)
  await rename(movedWrapper, wrapperPath)

  const marker = join(wrapperPath, 'route.json')
  const originalMarker = join(root, 'original-marker')
  await rename(marker, originalMarker)
  await symlink(originalMarker, marker)
  await assert.rejects(inspectManagedRoute(target), /non-regular file/)
  await rm(marker)
  await rename(originalMarker, marker)

  const gitDir = join(route.path, '.git')
  const otherGit = join(root, 'original-git')
  await rename(gitDir, otherGit)
  await symlink(otherGit, gitDir)
  await assert.rejects(inspectManagedRoute(target), /own \.git directory/)
  await rm(gitDir)
  await rename(otherGit, gitDir)

  const shared = join(root, 'shared.txt')
  const hardlink = join(route.cwd, 'shared.txt')
  await writeFile(shared, 'outside the route\n')
  await link(shared, hardlink)
  await assert.rejects(inspectManagedRoute(target), /unexpected shared or non-regular file/i)
  await rm(hardlink)
  await writeFile(join(route.cwd, '.git'), 'gitdir: ' + otherGit + '\n')
  await assert.rejects(inspectManagedRoute(target), /linked or nested Git repository/)
  assert.equal(await readFile(shared, 'utf8'), 'outside the route\n')
})

test('permanent cleanup requires a separate current fingerprint and unlinks only the inventoried quarantine', async (t) => {
  const { root, target, route, sibling, snapshot } = await fixture(t)
  const external = join(root, 'outside.txt')
  await writeFile(external, 'untouched\n')
  await symlink(external, join(route.cwd, 'symlink.txt'))
  const reviewed = await inspectManagedRoute(target)
  assert.equal(reviewed.dirty, true)
  const moved = await cleanupManagedRoute({ ...target, expectedFingerprint: reviewed.fingerprint, beforeWrite: approve })
  const quarantine = { ...target, quarantinePath: moved.quarantinePath }
  const ambiguous = join(moved.quarantinePath, '..', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
  await mkdir(ambiguous, { mode: 0o700 })
  await assert.rejects(findQuarantinedRoute(target), /quarantine is ambiguous/)
  await rm(ambiguous, { recursive: true })
  assert.equal(await readlink(join(moved.quarantinePath, 'worktree', 'src', 'symlink.txt')), external)
  await assert.rejects(inspectQuarantinedRoute({ ...quarantine, quarantinePath: reviewed.wrapperPath }), /invalid comparison quarantine path/i)
  await assert.rejects(purgeManagedRoute({ ...quarantine, expectedFingerprint: 'stale', beforeWrite: approve }), /changed since cleanup preview/)
  await purgeManagedRoute({ ...quarantine, expectedFingerprint: reviewed.fingerprint, beforeWrite: approve })
  await assert.rejects(lstat(moved.quarantinePath), { code: 'ENOENT' })
  assert.equal(await findQuarantinedRoute(target), undefined)
  assert.equal(await readFile(external, 'utf8'), 'untouched\n')
  assert.equal(await readFile(join(sibling.cwd, 'tracked.txt'), 'utf8'), 'original\n')
  assert.deepEqual(await readComparisonSnapshot(snapshot.id), snapshot)
})

test('a local process holding the route as cwd or an open file prevents cleanup', async (t) => {
  const { root, target, route } = await fixture(t)
  const preview = await inspectManagedRoute(target)
  const attempts = [
    { cwd: route.cwd, code: 'process.stdout.write("ready"); setInterval(() => {}, 1000)', args: [] },
    { cwd: root, code: 'require("node:fs").openSync(process.argv[1]); process.stdout.write("ready"); setInterval(() => {}, 1000)',
      args: [join(route.cwd, 'tracked.txt')] },
  ]
  for (const { cwd, code, args } of attempts) {
    const child = spawn(process.execPath, ['-e', code, ...args], { cwd })
    const exited = once(child, 'exit')
    try {
      await once(child.stdout, 'data')
      await assert.rejects(cleanupManagedRoute({ ...target, expectedFingerprint: preview.fingerprint, beforeWrite: approve }),
        new RegExp(`进程 ${child.pid} 正在使用此目录`))
    } finally {
      child.kill()
      await exited
    }
  }
  await cleanupManagedRoute({ ...target, expectedFingerprint: preview.fingerprint, beforeWrite: approve })
  await assert.rejects(lstat(preview.wrapperPath), { code: 'ENOENT' })
})

test('a fully exited Linux process awaiting reaping cannot hold a worktree', {skip: process.platform !== 'linux'}, async (t) => {
  const { root, target, route } = await fixture(t)
  const preview = await inspectManagedRoute(target)
  const release = join(root, 'reap-child')
  const parent = spawn(process.execPath, ['-e', `
    const fs = require('node:fs')
    const child = require('node:child_process').spawn(process.execPath, ['-e', ''], {
      cwd: process.argv[1], stdio: 'ignore',
    })
    fs.writeSync(1, String(child.pid))
    const signal = new Int32Array(new SharedArrayBuffer(4))
    while (!fs.existsSync(process.argv[2])) Atomics.wait(signal, 0, 0, 10)
  `, route.cwd, release], {cwd: root})
  const exited = once(parent, 'exit')
  try {
    const [output] = await once(parent.stdout, 'data')
    const pid = output.toString()
    assert.match(pid, /^\d+$/)
    let state
    for (let n = 0; n < 300; n++) {
      state = await readFile('/proc/' + pid + '/status', 'utf8')
      if (/^State:\s+Z\s/m.test(state)) break
      await delay(10)
    }
    assert.match(state, /^State:\s+Z\s/m)
    await cleanupManagedRoute({...target, expectedFingerprint: preview.fingerprint, beforeWrite: approve})
  } finally {
    await writeFile(release, '')
    await exited
  }
})

test('an interrupted permanent deletion resumes from its approved inventory and refuses new files', async (t) => {
  const { root, target, snapshot, sibling } = await fixture(t)
  const reviewed = await inspectManagedRoute(target)
  const moved = await cleanupManagedRoute({ ...target, expectedFingerprint: reviewed.fingerprint, beforeWrite: approve })
  const quarantine = { ...target, quarantinePath: moved.quarantinePath }
  const confirmation = { ...quarantine, expectedFingerprint: reviewed.fingerprint, beforeWrite: approve }
  const gitHead = join(moved.quarantinePath, 'worktree', '.git', 'HEAD')
  const unlink = fs.unlinkSync
  try {
    fs.unlinkSync = path => {
      if (path === gitHead) throw new Error('interrupted while deleting approved files')
      return unlink(path)
    }
    syncBuiltinESMExports()
    await assert.rejects(purgeManagedRoute(confirmation), /interrupted while deleting approved files/)
  } finally {
    fs.unlinkSync = unlink
    syncBuiltinESMExports()
  }
  await assert.rejects(lstat(join(moved.quarantinePath, 'worktree', '.git', 'config')), { code: 'ENOENT' })
  const partial = await inspectQuarantinedRoute(quarantine)
  assert.equal(partial.purgePending, true)
  assert.equal(partial.purgePartial, true)
  assert.equal(partial.fingerprint, reviewed.fingerprint)
  assert.ok(partial.files < reviewed.files)
  assert.ok(partial.bytes < reviewed.bytes)
  await assert.rejects(restoreManagedRoute(confirmation), /只能继续删除/)
  await assert.rejects(purgeManagedRoute({ ...confirmation, expectedFingerprint: 'different' }), /changed since cleanup preview/)

  const journalPath = join(root, 'dsh-home', 'plugin-data', 'dsh-multipane', 'comparison', 'purges',
    target.snapshotId, target.routeKey, moved.quarantinePath.split('/').at(-1), 'inventory.json')
  const approvedInventory = await readFile(journalPath, 'utf8')
  const modified = JSON.parse(approvedInventory)
  modified.entries.at(-1).digest = '0'.repeat(64)
  await writeFile(journalPath, JSON.stringify(modified))
  await assert.rejects(purgeManagedRoute(confirmation), /删除清单.*不一致/)
  await writeFile(journalPath, approvedInventory)

  const injected = join(moved.quarantinePath, 'worktree', 'new-file.txt')
  await writeFile(injected, 'keep this file')
  await assert.rejects(purgeManagedRoute(confirmation), /新增或替换的文件/)
  assert.equal(await readFile(injected, 'utf8'), 'keep this file')
  assert.ok((await lstat(gitHead)).isFile())
  await rm(injected)

  await purgeManagedRoute(confirmation)
  await assert.rejects(lstat(moved.quarantinePath), { code: 'ENOENT' })
  await assert.rejects(lstat(journalPath), { code: 'ENOENT' })
  assert.equal(await readFile(join(sibling.cwd, 'tracked.txt'), 'utf8'), 'original\n')
  assert.deepEqual(await readComparisonSnapshot(snapshot.id), snapshot)
})

test('keeps custom worktrees in their own local quarantine and protects the user directory', async (t) => {
  const { root, source, snapshot, sibling } = await fixture(t)
  const directory = join(root, 'my-checkouts')
  await mkdir(directory)
  const userFile = join(directory, 'personal.txt')
  await writeFile(userFile, 'keep this\n')
  const options = {
    preferences: { location: 'custom', directory, nameTemplate: '{project}-{window}', branchPrefix: 'local/review' },
    windowTitle: 'Test route',
  }
  const target = { snapshotId: snapshot.id, routeKey: 'custom', sourceRoot: source }
  const route = await materializeComparisonSnapshot(snapshot, target.routeKey, options)
  const original = await inspectManagedRoute(target)
  assert.equal(original.worktreePath, route.path)
  assert.equal(dirname(original.wrapperPath), directory)

  const owned = join(directory, 'original')
  await rename(original.wrapperPath, owned)
  await mkdir(original.wrapperPath)
  const marker = await readFile(join(owned, 'route.json'))
  await writeFile(join(original.wrapperPath, 'route.json'), marker, { mode: 0o600 })
  await assert.rejects(inspectManagedRoute(target), /unexpected path or ownership/)
  await assert.rejects(materializeComparisonSnapshot(snapshot, target.routeKey, options), /unexpected path or ownership/)
  await rm(join(original.wrapperPath, 'route.json'))
  await rm(original.wrapperPath, { recursive: true })
  await rename(owned, original.wrapperPath)

  await writeFile(join(route.cwd, 'tracked.txt'), 'custom result\n')
  const reviewed = await inspectManagedRoute(target)
  const confirm = { ...target, expectedFingerprint: reviewed.fingerprint, beforeWrite: approve }
  const quarantineRoot = join(directory, '.dsh-quarantine')
  await symlink(root, quarantineRoot)
  await assert.rejects(cleanupManagedRoute(confirm), /unexpected path or ownership/)
  assert.equal(await readFile(join(route.cwd, 'tracked.txt'), 'utf8'), 'custom result\n')
  await rm(quarantineRoot)
  const moved = await cleanupManagedRoute(confirm)
  assert.equal(dirname(moved.quarantinePath), join(quarantineRoot, snapshot.id, target.routeKey))
  await assert.rejects(materializeComparisonSnapshot(snapshot, target.routeKey, options), /missing or in quarantine/)
  const held = await findQuarantinedRoute(target)
  assert.equal(held.worktreePath, join(moved.quarantinePath, basename(route.path)))
  assert.equal(held.fingerprint, reviewed.fingerprint)
  assert.equal(await readFile(join(held.cwd, 'tracked.txt'), 'utf8'), 'custom result\n')
  await assert.rejects(inspectQuarantinedRoute({ ...target, quarantinePath: directory }), /invalid comparison quarantine path/i)

  assert.deepEqual(await restoreManagedRoute({ ...confirm, quarantinePath: held.quarantinePath }), reviewed)
  assert.deepEqual(await materializeComparisonSnapshot(snapshot, target.routeKey, options), route)
  const movedAgain = await cleanupManagedRoute(confirm)
  const purge = { ...confirm, quarantinePath: movedAgain.quarantinePath }
  await purgeManagedRoute(purge)
  await assert.rejects(lstat(movedAgain.quarantinePath), { code: 'ENOENT' })
  assert.equal(await findQuarantinedRoute(target), undefined)
  assert.equal(await readFile(userFile, 'utf8'), 'keep this\n')
  assert.equal(await readFile(join(source, 'src', 'tracked.txt'), 'utf8'), 'original\n')
  assert.equal(await readFile(join(sibling.cwd, 'tracked.txt'), 'utf8'), 'original\n')
  assert.deepEqual(await readComparisonSnapshot(snapshot.id), snapshot)
})

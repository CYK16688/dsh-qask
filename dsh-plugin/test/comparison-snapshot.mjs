import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import {
  captureCommittedComparisonSnapshot, captureComparisonSnapshot, captureResultSnapshot, compareSnapshots, inspectSnapshotSource,
  materializeComparisonSnapshot, readComparisonSnapshot,
} from '../lib/comparison-snapshot.js'

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  }).replace(/\n$/, '')
}

async function repository(t) {
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'dsh-comparison-snapshot-')))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = join(fixture, 'dsh-home')
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(fixture, { recursive: true, force: true })
  })

  const source = join(fixture, 'source')
  await mkdir(join(source, 'src'), { recursive: true })
  git(source, 'init', '-q', '-b', 'original')
  git(source, 'config', 'user.email', 'test@example.org')
  git(source, 'config', 'user.name', 'Test')
  git(source, 'config', 'commit.gpgSign', 'false')
  git(source, 'config', 'core.autocrlf', 'false')
  await Promise.all([
    writeFile(join(source, '.gitignore'), '*.ignored\n'),
    writeFile(join(source, '.gitattributes'), 'crlf.txt text eol=crlf\n'),
    writeFile(join(source, 'crlf.txt'), 'original\n'),
    writeFile(join(source, 'src', 'app.txt'), 'original\n'),
    writeFile(join(source, 'moved.txt'), 'rename this content\n'),
    writeFile(join(source, 'delete.txt'), 'delete this content\n'),
    writeFile(join(source, 'run.sh'), '#!/bin/sh\n'),
    writeFile(join(source, 'binary.bin'), Buffer.from([0, 15, 30, 255])),
  ])
  git(source, 'add', '--all')
  git(source, 'commit', '-qm', 'Initial tree')
  return { source, fixture, head: git(source, 'rev-parse', 'HEAD') }
}

test('captures staged and unstaged content once without touching the source and recovers independent routes', async (t) => {
  const { source, head } = await repository(t)
  const src = join(source, 'src')
  await writeFile(join(src, 'app.txt'), 'staged\n')
  await rename(join(source, 'moved.txt'), join(source, 'renamed.txt'))
  git(source, 'add', '-A')
  await writeFile(join(src, 'app.txt'), 'working copy\n')
  await writeFile(join(source, 'crlf.txt'), 'preserve CRLF bytes\r\n')
  await chmod(join(source, 'run.sh'), 0o755)
  await rm(join(source, 'delete.txt'))
  const binary = Buffer.from([0, 10, 170, 255, 0])
  await writeFile(join(source, 'binary.bin'), binary)
  await writeFile(join(src, 'chosen.txt'), 'explicitly included\n')
  await writeFile(join(src, 'hidden.ignored'), 'excluded\n')
  await writeFile(join(src, 'left-out.txt'), 'excluded\n')
  await symlink('app.txt', join(src, 'chosen-link'))

  const originalIndex = await readFile(join(source, '.git', 'index'))
  const originalStatus = git(source, 'status', '--porcelain=v1', '--untracked-files=all')
  const sourceRefs = git(source, 'show-ref')
  const before = await inspectSnapshotSource(src)
  assert.equal(before.repoRoot, source)
  assert.equal(before.cwdRelative, 'src')
  assert.equal(before.head, head)
  assert.equal(before.dirty, true)
  assert.deepEqual(before.untracked, ['src/chosen-link', 'src/chosen.txt', 'src/left-out.txt'])
  assert.deepEqual(before.changedPaths, ['binary.bin', 'crlf.txt', 'delete.txt', 'moved.txt', 'renamed.txt', 'run.sh', 'src/app.txt'])
  const selection = { id: 'first-snapshot', includeUntracked: ['src/chosen.txt', 'src/chosen-link'], expectedFingerprint: before.fingerprint }
  const snapshot = await captureComparisonSnapshot(src, selection)
  assert.deepEqual(await readComparisonSnapshot(snapshot.id), snapshot)
  assert.deepEqual(await captureComparisonSnapshot(src, selection), snapshot)
  assert.equal(snapshot.baseCommit, head)
  assert.deepEqual(snapshot.includedUntracked, ['src/chosen-link', 'src/chosen.txt'])

  const [routeA, routeAAgain, routeB] = await Promise.all([
    materializeComparisonSnapshot(snapshot, 'first'),
    materializeComparisonSnapshot(snapshot, 'first'),
    materializeComparisonSnapshot(snapshot, 'second'),
  ])
  assert.deepEqual(routeAAgain, routeA)
  assert.notEqual(routeA.path, routeB.path)
  for (const route of [routeA, routeB]) {
    assert.equal(route.repoRoot, route.path)
    assert.ok(relative(source, route.path).startsWith('..'))
    assert.equal(route.cwd, join(route.path, 'src'))
    assert.equal(git(route.cwd, 'rev-parse', 'HEAD^{tree}'), snapshot.tree)
    assert.equal(git(route.cwd, 'rev-parse', 'HEAD^'), head)
    assert.equal(git(route.cwd, 'branch', '--show-current'), route.branch)
    assert.equal(git(route.cwd, 'rev-parse', '--absolute-git-dir'), join(route.path, '.git'))
    assert.equal(await readFile(join(route.cwd, 'app.txt'), 'utf8'), 'working copy\n')
    assert.equal(await readFile(join(route.path, 'crlf.txt'), 'utf8'), 'preserve CRLF bytes\r\n')
    assert.equal(await readFile(join(route.path, 'renamed.txt'), 'utf8'), 'rename this content\n')
    assert.deepEqual(await readFile(join(route.path, 'binary.bin')), binary)
    assert.equal(await readlink(join(route.cwd, 'chosen-link')), 'app.txt')
    assert.equal(await readFile(join(route.cwd, 'chosen.txt'), 'utf8'), 'explicitly included\n')
    assert.ok((await lstat(join(route.path, 'run.sh'))).mode & 0o100)
    for (const excluded of ['moved.txt', 'delete.txt', 'src/left-out.txt', 'src/hidden.ignored']) {
      await assert.rejects(lstat(join(route.path, excluded)), { code: 'ENOENT' })
    }
  }
  assert.equal(await readFile(join(src, 'app.txt'), 'utf8'), 'working copy\n')
  assert.deepEqual(await readFile(join(source, '.git', 'index')), originalIndex)
  assert.equal(git(source, 'status', '--porcelain=v1', '--untracked-files=all'), originalStatus)
  assert.equal(git(source, 'branch', '--show-current'), 'original')
  assert.equal(git(source, 'show-ref'), sourceRefs)

  await writeFile(join(src, 'app.txt'), 'new change in source\n')
  const later = await materializeComparisonSnapshot(snapshot, 'third')
  assert.equal(await readFile(join(later.cwd, 'app.txt'), 'utf8'), 'working copy\n')
  await assert.rejects(captureComparisonSnapshot(src, selection), /source changed since snapshot inspection/i)
  await assert.rejects(captureComparisonSnapshot(src, { id: snapshot.id }), /snapshot ID already belongs/i)
})

test('two native worktrees start at the exact source commit without copying staged or untracked files', async (t) => {
  const { source, head } = await repository(t)
  const src = join(source, 'src')
  await writeFile(join(src, 'app.txt'), 'staged user edit\n')
  git(source, 'add', 'src/app.txt')
  await writeFile(join(src, 'app.txt'), 'unstaged user edit\n')
  await writeFile(join(src, 'local-only.txt'), 'untracked user file\n')
  const index = await readFile(join(source, '.git', 'index'))

  const snapshot = await captureCommittedComparisonSnapshot(src, {id: 'common-commit'})
  assert.equal(snapshot.commit, head)
  assert.equal(snapshot.baseCommit, head)
  assert.deepEqual(snapshot.includedUntracked, [])
  assert.deepEqual(await captureCommittedComparisonSnapshot(src, {id: snapshot.id}), snapshot)
  const [first, second] = await Promise.all([
    materializeComparisonSnapshot(snapshot, 'native-first'),
    materializeComparisonSnapshot(snapshot, 'native-second'),
  ])
  assert.notEqual(first.path, second.path)
  for (const route of [first, second]) {
    assert.equal(git(route.cwd, 'rev-parse', 'HEAD'), head)
    assert.equal(git(route.cwd, 'status', '--porcelain'), '')
    assert.equal(await readFile(join(route.cwd, 'app.txt'), 'utf8'), 'original\n')
    await assert.rejects(lstat(join(route.cwd, 'local-only.txt')), {code: 'ENOENT'})
  }
  assert.deepEqual(await readFile(join(source, '.git', 'index')), index)
  assert.equal(await readFile(join(src, 'app.txt'), 'utf8'), 'unstaged user edit\n')
})

test('source inspection invalidates the capture fingerprint when checkout settings change', async (t) => {
  const { source } = await repository(t)
  await writeFile(join(source, 'src', 'app.txt'), 'original\r\n')
  const reviewed = await inspectSnapshotSource(source)
  assert.equal(reviewed.dirty, true)

  git(source, 'config', 'core.autocrlf', 'true')
  const refreshed = await inspectSnapshotSource(source)
  assert.equal(refreshed.dirty, false)
  assert.equal(refreshed.contentFingerprint, reviewed.contentFingerprint)
  assert.notEqual(refreshed.fingerprint, reviewed.fingerprint)
  await assert.rejects(captureComparisonSnapshot(source, {expectedFingerprint: reviewed.fingerprint}),
    /source changed since snapshot inspection/i)
})

test('result versions include route commits, renames, binary changes, and untracked files', async (t) => {
  const { source } = await repository(t)
  const base = await captureComparisonSnapshot(source)
  const route = await materializeComparisonSnapshot(base, 'test-route')
  await rename(join(route.path, 'moved.txt'), join(route.path, 'moved with spaces\nand newline.txt'))
  await writeFile(join(route.path, 'binary.bin'), Buffer.from([0, 99, 200, 0]))
  git(route.path, 'add', '-A')
  git(route.path, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'Result commit')
  const routeCommit = git(route.path, 'rev-parse', 'HEAD')
  await writeFile(join(route.path, 'new.txt'), 'untracked result\n')
  const result = await captureResultSnapshot(route.path)
  assert.equal(result.baseCommit, routeCommit)
  assert.deepEqual(result.includedUntracked, ['new.txt'])
  assert.equal((await inspectSnapshotSource(route.path, { includeUntracked: 'all' })).contentFingerprint, result.contentFingerprint)
  assert.deepEqual(await materializeComparisonSnapshot(base, 'test-route'), route)
  assert.equal(git(route.path, 'rev-parse', 'HEAD'), routeCommit)
  assert.equal(await readFile(join(route.path, 'new.txt'), 'utf8'), 'untracked result\n')

  const diff = await compareSnapshots(base, result)
  assert.equal(diff.truncated, false)
  assert.deepEqual(diff.files, [
    { status: 'M', path: 'binary.bin' },
    { status: 'R100', path: 'moved with spaces\nand newline.txt', oldPath: 'moved.txt' },
    { status: 'A', path: 'new.txt' },
  ])
  assert.match(diff.patch, /GIT binary patch/)
  assert.match(diff.patch, /\+untracked result/)
  await writeFile(join(route.path, 'new.txt'), 'newer follow-up\n')
  assert.deepEqual(await compareSnapshots(base, result), diff)

  const large = Buffer.alloc(2 * 1024 * 1024, 'x')
  await writeFile(join(route.path, 'huge.txt'), large)
  const bounded = await compareSnapshots(base, await captureResultSnapshot(route.path))
  assert.equal(bounded.truncated, true)
  assert.ok(Buffer.byteLength(bounded.patch) <= 1024 * 1024)
  assert.ok(bounded.files.some((file) => file.path === 'huge.txt'))
})

test('blocks source overlaps, path traversal, external symlinks, submodules, and unresolved conflicts', async (t) => {
  const { source, fixture, head } = await repository(t)
  const standardHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(source, 'overlap')
  await assert.rejects(captureComparisonSnapshot(source), /storage overlaps/i)
  await assert.rejects(lstat(process.env.DSH_HOME), { code: 'ENOENT' })
  process.env.DSH_HOME = standardHome
  await mkdir(standardHome)
  await symlink(source, join(standardHome, 'plugin-data'))
  await assert.rejects(captureComparisonSnapshot(source), /storage overlaps/i)
  await rm(join(standardHome, 'plugin-data'))
  await assert.rejects(captureComparisonSnapshot(source, { id: '../invalid' }), /invalid.*ID/i)
  await assert.rejects(captureComparisonSnapshot(source, { includeUntracked: ['../escape'] }), /unsupported snapshot path/i)
  await assert.rejects(captureComparisonSnapshot(source, { includeUntracked: ['src'] }), /not a non-ignored untracked file/i)

  const snapshot = await captureComparisonSnapshot(source)
  await assert.rejects(materializeComparisonSnapshot(snapshot, '../invalid'), /invalid.*ID/i)

  await symlink(join(fixture, 'outside.txt'), join(source, 'external'))
  await assert.rejects(captureComparisonSnapshot(source, { includeUntracked: ['external'] }), /symlink leaves/i)
  await symlink('.', join(source, 'to-root'))
  await symlink('to-root/../outside.txt', join(source, 'indirect'))
  await assert.rejects(captureComparisonSnapshot(source, { includeUntracked: ['indirect'] }), /symlink leaves/i)

  git(source, 'update-index', '--add', '--cacheinfo', '160000,' + head + ',submodule')
  await assert.rejects(captureComparisonSnapshot(source), /submodule.*unsupported/i)
  git(source, 'update-index', '--force-remove', '--', 'submodule')
  const oid = git(source, 'rev-parse', 'HEAD:src/app.txt')
  const indexInfo = execFileSync('git', ['update-index', '--index-info'], {
    cwd: source, input: `0 ${'0'.repeat(oid.length)}\tsrc/app.txt\n100644 ${oid} 2\tsrc/app.txt\n`,
  })
  assert.equal(indexInfo.length, 0)
  await assert.rejects(captureComparisonSnapshot(source), /resolve the Git conflict/i)
})

test('captures from a linked worktree with its own index', async (t) => {
  const { source, fixture, head } = await repository(t)
  const checkout = join(fixture, 'linked')
  git(source, 'worktree', 'add', '-q', '-b', 'linked', checkout)
  const cwd = join(checkout, 'src')
  await writeFile(join(cwd, 'app.txt'), 'linked working files\n')
  const index = git(checkout, 'rev-parse', '--path-format=absolute', '--git-path', 'index')
  const before = await readFile(index)
  assert.equal((await lstat(join(checkout, '.git'))).isFile(), true)
  assert.notEqual(dirname(index), join(source, '.git'))
  const snapshot = await captureComparisonSnapshot(cwd)
  assert.equal(snapshot.baseCommit, head)
  const route = await materializeComparisonSnapshot(snapshot, 'from-linked')
  assert.equal(await readFile(join(route.cwd, 'app.txt'), 'utf8'), 'linked working files\n')
  assert.deepEqual(await readFile(index), before)
  assert.equal(git(checkout, 'branch', '--show-current'), 'linked')
})

test('names independent routes using frozen settings and keeps historical restores next to the original project', async (t) => {
  const { source, fixture } = await repository(t)
  const snapshot = await captureComparisonSnapshot(join(source, 'src'))
  const options = {
    preferences: { location: 'adjacent', nameTemplate: '{project}-{window}-{date}', branchPrefix: 'codex/review/' },
    windowTitle: '检查 路径', createdAt: '2026-11-11T08:00:00Z',
  }
  const [route, same, other] = await Promise.all([
    materializeComparisonSnapshot(snapshot, 'named', options),
    materializeComparisonSnapshot(snapshot, 'named', options),
    materializeComparisonSnapshot(snapshot, 'other', options),
  ])
  assert.deepEqual(same, route)
  assert.deepEqual(await materializeComparisonSnapshot(snapshot, 'named'), route)
  assert.notEqual(other.path, route.path)
  assert.equal(basename(route.path), 'source')
  assert.match(basename(dirname(route.path)), /^source-检查-路径-2026-11-11-[a-f0-9]{20}$/)
  assert.equal(dirname(dirname(route.path)), join(fixture, '.dsh-worktrees'))
  assert.match(route.branch, /^codex\/review\/[a-f0-9]{20}$/)
  assert.equal(git(route.cwd, 'branch', '--show-current'), route.branch)
  assert.equal(git(route.cwd, 'rev-parse', '--absolute-git-dir'), join(route.path, '.git'))
  assert.equal(git(source, 'branch', '--show-current'), 'original')
  assert.equal(git(source, 'status', '--porcelain=v1'), '')
  await assert.rejects(materializeComparisonSnapshot(snapshot, 'named', { ...options, windowTitle: '另一个窗口' }),
    /preferences differ from the stored route/)

  await writeFile(join(route.cwd, 'app.txt'), 'saved result\n')
  const result = await captureResultSnapshot(route.cwd)
  assert.equal(result.projectRoot, source)
  await rename(dirname(route.path), join(fixture, 'retired-route'))
  const recovered = await materializeComparisonSnapshot(result, 'recovered', options)
  assert.equal(dirname(dirname(recovered.path)), join(fixture, '.dsh-worktrees'))
  assert.match(basename(dirname(recovered.path)), /^source-检查-路径-/)
  assert.equal(await readFile(join(recovered.cwd, 'app.txt'), 'utf8'), 'saved result\n')

  const managed = await materializeComparisonSnapshot(snapshot, 'managed', {
    ...options, preferences: { ...options.preferences, location: 'managed' },
  })
  assert.equal(dirname(dirname(managed.path)), join(process.env.DSH_HOME, 'plugin-data', 'dsh-multipane', 'comparison',
    'routes', snapshot.id))
  assert.match(basename(dirname(managed.path)), /^source-检查-路径-/)
})

test('rejects invalid worktree locations, unsafe names and existing user paths', async (t) => {
  const { source, fixture } = await repository(t)
  const snapshot = await captureComparisonSnapshot(source)
  const directory = join(fixture, 'custom')
  const options = { preferences: { location: 'custom', directory, nameTemplate: 'checkout', branchPrefix: 'work/review' },
    windowTitle: 'Window' }
  const configured = (preferences) => ({ ...options, preferences: { ...options.preferences, ...preferences } })
  for (const [preferences, error] of [
    [{ directory: 'relative' }, /absolute path/],
    [{ directory: directory + '/../escape' }, /without traversal/],
    [{ directory: directory + '\0' }, /absolute path/],
    [{ directory: join(source, 'output') }, /overlaps a source worktree/],
    [{ nameTemplate: '../{project}' }, /invalid.*name template/i],
    [{ nameTemplate: '{unknown}' }, /invalid.*name template/i],
    [{ branchPrefix: 'codex/../unsafe' }, /invalid.*branch prefix/i],
    [{ branchPrefix: 'codex/unsafe.lock' }, /invalid.*branch prefix/i],
  ]) {
    await assert.rejects(materializeComparisonSnapshot(snapshot, 'invalid', configured(preferences)), error)
  }
  await assert.rejects(lstat(directory), { code: 'ENOENT' })
  const linked = join(fixture, 'linked-directory')
  await symlink(fixture, linked)
  await assert.rejects(materializeComparisonSnapshot(snapshot, 'invalid', configured({ directory: join(linked, 'custom') })),
    /symbolic link/)
  await assert.rejects(lstat(directory), { code: 'ENOENT' })

  const suffix = createHash('sha256').update(snapshot.id + '\0collision').digest('hex').slice(0, 20)
  const occupied = join(directory, 'checkout-' + suffix)
  await mkdir(occupied, { recursive: true })
  await assert.rejects(materializeComparisonSnapshot(snapshot, 'collision', options), /worktree path already exists/)
  assert.ok((await lstat(occupied)).isDirectory())
  const marker = join(occupied, 'user-file.txt')
  await writeFile(marker, 'keep\n')
  await assert.rejects(materializeComparisonSnapshot(snapshot, 'collision', options), /worktree path already exists/)
  assert.equal(await readFile(marker, 'utf8'), 'keep\n')

  const route = await materializeComparisonSnapshot(snapshot, 'named', options)
  assert.equal(dirname(dirname(route.path)), directory)
  assert.match(route.branch, /^work\/review-[a-f0-9]{20}$/)
  await assert.rejects(materializeComparisonSnapshot(snapshot, 'nested', configured({ directory: dirname(route.path) })),
    /inside another comparison route/)
})

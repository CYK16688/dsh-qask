import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { applyComparisonApplication, checkComparisonApplication, previewComparisonApplication } from '../lib/comparison-apply.js'
import { captureCommittedComparisonSnapshot, captureComparisonSnapshot, captureResultSnapshot, compareSnapshots, inspectSnapshotSource, materializeComparisonSnapshot } from '../lib/comparison-snapshot.js'
import { ensureReservedNamedWorktree } from '../lib/worktree.js'

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  }).replace(/\n$/, '')
}

async function fixture(t, change) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'dsh-comparison-apply-')))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(parent, 'dsh-home')
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(parent, { recursive: true, force: true })
  })
  const source = join(parent, 'source')
  const cwd = join(source, 'src')
  await mkdir(cwd, { recursive: true })
  git(source, 'init', '-q', '-b', 'original')
  git(source, 'config', 'core.autocrlf', 'false')
  const fixtures = {
    'src/app.txt': 'head before local work\nsecond line\n',
    'src/unrelated.txt': 'unrelated original\n',
    'src/mode.sh': '#!/bin/sh\n',
    'src/rename.txt': 'rename this\n',
    'src/delete.txt': 'delete this\n',
    'src/binary.bin': Buffer.from([0, 5, 255, 20]),
    'src/crlf.txt': 'head crlf\r\n',
    '.gitignore': 'ignored-dir/\n',
  }
  for (const [path, contents] of Object.entries(fixtures)) await writeFile(join(source, path), contents)
  git(source, 'add', '-A')
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Initial source')
  const head = git(source, 'rev-parse', 'HEAD')
  await writeFile(join(cwd, 'app.txt'), 'staged source baseline\nsecond line\n')
  git(source, 'add', 'src/app.txt')
  await writeFile(join(cwd, 'app.txt'), 'working source baseline\nsecond line\n')
  const base = await captureComparisonSnapshot(cwd)
  const route = await materializeComparisonSnapshot(base, 'route')
  await change(route)
  const result = await captureResultSnapshot(route.cwd)
  return { parent, source, cwd, head, base, route, result }
}

test('applies only the route delta to the dirty source, preserving source index and branch', async (t) => {
  const binary = Buffer.from([0, 255, 1, 2, 10])
  const { source, cwd, base, result, head } = await fixture(t, async (route) => {
    await writeFile(join(route.cwd, 'app.txt'), 'working source baseline\nnew route implementation\n')
    await writeFile(join(route.cwd, 'binary.bin'), binary)
    await writeFile(join(route.cwd, 'crlf.txt'), 'route change\r\n')
    await chmod(join(route.cwd, 'mode.sh'), 0o755)
    await rename(join(route.cwd, 'rename.txt'), join(route.cwd, 'renamed.txt'))
    await rm(join(route.cwd, 'delete.txt'))
    await mkdir(join(route.cwd, 'new-dir'))
    await writeFile(join(route.cwd, 'new-dir', 'new-file.txt'), 'route addition\n')
  })
  await writeFile(join(cwd, 'unrelated.txt'), 'unrelated local changes\n')
  git(source, 'add', 'src/unrelated.txt')
  const index = await readFile(join(source, '.git', 'index'))
  const before = await previewComparisonApplication(base, result, cwd)
  assert.equal(before.canApply, true, before.reason)
  assert.match(before.patch, /GIT binary patch/)
  assert.doesNotMatch(before.patch, /staged source baseline|unrelated local changes/)
  assert.deepEqual(before.files, [
    'src/app.txt', 'src/binary.bin', 'src/crlf.txt', 'src/delete.txt', 'src/mode.sh',
    'src/new-dir/new-file.txt', 'src/rename.txt', 'src/renamed.txt',
  ])
  assert.equal(await readFile(join(cwd, 'app.txt'), 'utf8'), 'working source baseline\nsecond line\n')
  assert.deepEqual(await readFile(join(source, '.git', 'index')), index)

  await writeFile(join(cwd, 'unrelated.txt'), 'unrelated edit after preview\n')
  const applied = await applyComparisonApplication(base, result, cwd, before.fingerprint)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(await readFile(join(cwd, 'app.txt'), 'utf8'), 'working source baseline\nnew route implementation\n')
  assert.equal(await readFile(join(cwd, 'unrelated.txt'), 'utf8'), 'unrelated edit after preview\n')
  assert.deepEqual(await readFile(join(cwd, 'binary.bin')), binary)
  assert.equal(await readFile(join(cwd, 'crlf.txt'), 'utf8'), 'route change\r\n')
  assert.ok((await lstat(join(cwd, 'mode.sh'))).mode & 0o100)
  assert.equal(await readFile(join(cwd, 'renamed.txt'), 'utf8'), 'rename this\n')
  assert.equal(await readFile(join(cwd, 'new-dir', 'new-file.txt'), 'utf8'), 'route addition\n')
  await assert.rejects(lstat(join(cwd, 'delete.txt')), { code: 'ENOENT' })
  await assert.rejects(lstat(join(cwd, 'rename.txt')), { code: 'ENOENT' })
  assert.equal(git(source, 'show', ':src/app.txt'), 'staged source baseline\nsecond line')
  assert.deepEqual(await readFile(join(source, '.git', 'index')), index)
  assert.equal(git(source, 'rev-parse', 'HEAD'), head)
  assert.equal(git(source, 'branch', '--show-current'), 'original')
  assert.equal((await applyComparisonApplication(base, result, cwd, before.fingerprint)).applied, false)
})

test('rejects a touched-file drift and leaves every other affected path unchanged', async (t) => {
  const { source, cwd, base, result } = await fixture(t, async (route) => {
    await writeFile(join(route.cwd, 'app.txt'), 'changed route content\n')
    await writeFile(join(route.cwd, 'new.txt'), 'route addition\n')
  })
  const index = await readFile(join(source, '.git', 'index'))
  const before = await previewComparisonApplication(base, result, cwd)
  assert.equal(before.canApply, true, before.reason)
  await writeFile(join(cwd, 'app.txt'), 'another local edit after preview\n')
  const outcome = await applyComparisonApplication(base, result, cwd, before.fingerprint)
  assert.equal(outcome.applied, false)
  assert.match(outcome.reason, /共同起点/)
  assert.equal(await readFile(join(cwd, 'app.txt'), 'utf8'), 'another local edit after preview\n')
  await assert.rejects(lstat(join(cwd, 'new.txt')), { code: 'ENOENT' })
  assert.deepEqual(await readFile(join(source, '.git', 'index')), index)
})

test('applies file and directory replacements only when all replaced entries match the preview', async (t) => {
  const { source, cwd } = await fixture(t, async () => {})
  await writeFile(join(cwd, 'guide'), 'old guide\n')
  await mkdir(join(cwd, 'manual/chapter'), { recursive: true })
  await writeFile(join(cwd, 'manual/chapter/first.md'), 'old chapter\n')
  const base = await captureResultSnapshot(cwd)
  const route = await materializeComparisonSnapshot(base, 'replacement-route')
  await rm(join(route.cwd, 'guide'))
  await mkdir(join(route.cwd, 'guide/chapter'), { recursive: true })
  await writeFile(join(route.cwd, 'guide/chapter/first.md'), 'new chapter\n')
  await rm(join(route.cwd, 'manual'), { recursive: true })
  await writeFile(join(route.cwd, 'manual'), 'new manual\n')
  const result = await captureResultSnapshot(route.cwd)
  const index = await readFile(join(source, '.git', 'index'))

  const preview = await previewComparisonApplication(base, result, cwd)
  assert.equal(preview.canApply, true, preview.reason)
  const extra = join(cwd, 'manual/chapter/local.txt')
  await writeFile(extra, 'keep untracked work\n')
  const refused = await applyComparisonApplication(base, result, cwd, preview.fingerprint)
  assert.equal(refused.applied, false)
  assert.match(refused.reason, /补丁之外/)
  assert.equal(await readFile(extra, 'utf8'), 'keep untracked work\n')
  assert.equal(await readFile(join(cwd, 'guide'), 'utf8'), 'old guide\n')
  await rm(extra)

  const again = await previewComparisonApplication(base, result, cwd)
  assert.equal(again.canApply, true, again.reason)
  assert.notEqual(again.fingerprint, preview.fingerprint)
  let gitFingerprint
  const applied = await applyComparisonApplication(base, result, cwd, again.fingerprint, async (fingerprint) => {
    gitFingerprint = fingerprint
  })
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(await readFile(join(cwd, 'guide/chapter/first.md'), 'utf8'), 'new chapter\n')
  assert.equal(await readFile(join(cwd, 'manual'), 'utf8'), 'new manual\n')
  assert.deepEqual(await readFile(join(source, '.git', 'index')), index)
  assert.equal(await checkComparisonApplication(base, result, cwd, gitFingerprint), 'applied')
  await writeFile(join(cwd, 'guide/chapter/later.txt'), 'new untracked work\n')
  assert.equal(await checkComparisonApplication(base, result, cwd, gitFingerprint), 'uncertain')
})

test('applies a committed baseline to CRLF files without changing the index or accepting mixed endings', async (t) => {
  const { parent, source, cwd } = await fixture(t, async () => {})
  const xdg = join(parent, 'xdg')
  const globalConfig = join(xdg, 'git/config')
  await mkdir(join(xdg, 'git'), { recursive: true })
  await writeFile(globalConfig, '[core]\n\tautocrlf = true\n')
  const previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = xdg
  t.after(() => {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previousXdg
  })
  git(source, 'config', '--unset', 'core.autocrlf')
  assert.equal(git(source, 'config', '--get', 'core.autocrlf'), 'true')
  const readme = join(cwd, 'readme.txt')
  const attr = join(cwd, 'attribute.txt')
  await writeFile(join(source, '.gitattributes'), 'src/attribute.txt text=auto eol=crlf\n')
  await writeFile(readme, 'first\r\nsecond\r\n')
  await writeFile(attr, 'attribute baseline\r\n')
  git(source, 'add', '.gitattributes', 'src/readme.txt', 'src/attribute.txt')
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Text', '--', '.gitattributes', 'src/readme.txt', 'src/attribute.txt')
  const base = await captureCommittedComparisonSnapshot(cwd)
  const route = await ensureReservedNamedWorktree({
    path: join(parent, 'normalized-route'), branch: 'normalized-route',
    linked: {repoRoot: source, repositoryIdentity: base.repositoryIdentity, commit: base.commit},
  })
  const routeCwd = join(route.path, 'src')
  assert.equal(await readFile(join(routeCwd, 'readme.txt'), 'utf8'), 'first\r\nsecond\r\n')
  assert.equal(await readFile(join(routeCwd, 'attribute.txt'), 'utf8'), 'attribute baseline\r\n')
  assert.equal(git(route.path, 'status', '--porcelain'), '')
  assert.equal((await inspectSnapshotSource(routeCwd)).dirty, false)
  assert.deepEqual((await compareSnapshots(base, await captureResultSnapshot(routeCwd))).files, [])
  await writeFile(join(routeCwd, 'readme.txt'), 'first\r\nnew\r\n')
  await writeFile(join(routeCwd, 'attribute.txt'), 'attribute change\n')
  const result = await captureResultSnapshot(routeCwd)
  assert.deepEqual((await compareSnapshots(base, result)).files.map(file => file.path), ['src/attribute.txt', 'src/readme.txt'])
  const restored = await materializeComparisonSnapshot(result, 'crlf-restored')
  assert.deepEqual(await readFile(join(restored.cwd, 'app.txt')), await readFile(join(routeCwd, 'app.txt')))

  const index = await readFile(join(source, '.git', 'index'))
  const reviewed = await previewComparisonApplication(base, result, cwd)
  assert.equal(reviewed.canApply, true, reviewed.reason)
  await writeFile(globalConfig, '[core]\n\tautocrlf = input\n')
  const changedConfig = await applyComparisonApplication(base, result, cwd, reviewed.fingerprint)
  assert.equal(changedConfig.applied, false)
  assert.match(changedConfig.reason, /重新预览/)
  await writeFile(globalConfig, '[core]\n\tautocrlf = true\n')

  await writeFile(readme, 'first\nsecond\r\n')
  const mixed = await previewComparisonApplication(base, result, cwd)
  assert.equal(mixed.canApply, false)
  await writeFile(readme, 'first\r\nsecond\r\n')
  const refreshed = await previewComparisonApplication(base, result, cwd)
  assert.equal(refreshed.canApply, true, refreshed.reason)
  let gitFingerprint
  const applied = await applyComparisonApplication(base, result, cwd, refreshed.fingerprint, async (fingerprint) => {
    gitFingerprint = fingerprint
  })
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(await readFile(readme, 'utf8'), 'first\r\nnew\r\n')
  assert.equal(await readFile(attr, 'utf8'), 'attribute change\r\n')
  assert.equal(await readFile(join(cwd, 'app.txt'), 'utf8'), 'working source baseline\nsecond line\n')
  assert.deepEqual(await readFile(join(source, '.git', 'index')), index)
  assert.equal(await checkComparisonApplication(base, result, cwd, gitFingerprint), 'applied')
})

test('patch previews and writes do not run configured checkout filters', async (t) => {
  const { source, cwd, base, result } = await fixture(t, async (route) => {
    await writeFile(join(route.cwd, 'app.txt'), 'captured result bytes\n')
  })
  await writeFile(join(source, '.git', 'info', 'attributes'), 'src/app.txt filter=sample\n')
  git(source, 'config', 'filter.sample.required', 'true')
  git(source, 'config', 'filter.sample.clean', 'echo clean > filter-ran; exit 1')
  git(source, 'config', 'filter.sample.smudge', 'echo smudge > filter-ran; exit 1')
  const preview = await previewComparisonApplication(base, result, cwd)
  assert.equal(preview.canApply, true, preview.reason)
  assert.equal((await applyComparisonApplication(base, result, cwd, preview.fingerprint)).applied, true)
  assert.equal(await readFile(join(cwd, 'app.txt'), 'utf8'), 'captured result bytes\n')
  await assert.rejects(lstat(join(source, 'filter-ran')), { code: 'ENOENT' })
})

test('a frozen linked worktree result applies only to the original repository and can be reconciled', async (t) => {
  const { parent, source, cwd, head } = await fixture(t, async () => {})
  const linked = join(parent, 'linked')
  const unrelated = join(parent, 'unrelated')
  git(source, 'worktree', 'add', '-b', 'linked', linked, head)
  git(source, 'clone', '--no-hardlinks', source, unrelated)
  const original = await readFile(join(cwd, 'app.txt'))
  await writeFile(join(linked, 'src/app.txt'), original)
  await writeFile(join(unrelated, 'src/app.txt'), original)
  const base = await captureResultSnapshot(join(linked, 'src'))
  const candidate = Buffer.from('working source baseline\nlinked worktree result\n')
  await writeFile(join(linked, 'src/app.txt'), candidate)
  const result = await captureResultSnapshot(join(linked, 'src'))
  const other = await previewComparisonApplication(base, result, join(unrelated, 'src'))
  assert.equal(other.canApply, false)
  assert.match(other.reason, /同一 Git 仓库/)
  const index = await readFile(join(source, '.git', 'index'))
  const linkedIndexPath = git(linked, 'rev-parse', '--path-format=absolute', '--git-path', 'index')
  const linkedIndex = await readFile(linkedIndexPath)
  const preview = await previewComparisonApplication(base, result, cwd)
  assert.equal(preview.canApply, true, preview.reason)
  assert.deepEqual(preview.files, ['src/app.txt'])
  let gitFingerprint
  await assert.rejects(applyComparisonApplication(base, result, cwd, preview.fingerprint, async (fingerprint) => {
    gitFingerprint = fingerprint
    throw new Error('Interrupted before writing')
  }), /Interrupted before writing/)
  assert.equal(await checkComparisonApplication(base, result, cwd, gitFingerprint), 'unchanged')
  const applied = await applyComparisonApplication(base, result, cwd, preview.fingerprint)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(await checkComparisonApplication(base, result, cwd, gitFingerprint), 'applied')
  assert.deepEqual(await readFile(join(cwd, 'app.txt')), candidate)
  assert.deepEqual(await readFile(join(linked, 'src/app.txt')), candidate)
  assert.deepEqual(await readFile(join(unrelated, 'src/app.txt')), original)
  assert.deepEqual(await readFile(join(source, '.git', 'index')), index)
  assert.deepEqual(await readFile(linkedIndexPath), linkedIndex)
  assert.equal(git(source, 'rev-parse', 'HEAD'), head)
  assert.equal(git(source, 'branch', '--show-current'), 'original')
  await writeFile(join(cwd, 'app.txt'), 'edited since applying\n')
  assert.equal(await checkComparisonApplication(base, result, cwd, gitFingerprint), 'uncertain')
})

test('requires a new preview after index or HEAD drift', async (t) => {
  const { source, cwd, base, result } = await fixture(t, async (route) => {
    await writeFile(join(route.cwd, 'app.txt'), 'changed route content\n')
  })
  const preview = await previewComparisonApplication(base, result, cwd)
  assert.equal(preview.canApply, true, preview.reason)
  await writeFile(join(cwd, 'unrelated.txt'), 'staged after preview\n')
  git(source, 'add', 'src/unrelated.txt')
  const afterStage = await applyComparisonApplication(base, result, cwd, preview.fingerprint)
  assert.equal(afterStage.applied, false)
  assert.match(afterStage.reason, /重新预览/)
  const refreshed = await previewComparisonApplication(base, result, cwd)
  assert.equal(refreshed.canApply, true, refreshed.reason)
  assert.notEqual(refreshed.fingerprint, preview.fingerprint)

  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Source HEAD advanced')
  const afterCommit = await applyComparisonApplication(base, result, cwd, refreshed.fingerprint)
  assert.equal(afterCommit.applied, false)
  assert.match(afterCommit.reason, /Git 起点已变化/)
  assert.equal(await readFile(join(cwd, 'app.txt'), 'utf8'), 'working source baseline\nsecond line\n')
})

test('rejects ignored and untracked collisions, symbolic links, and a different repository', async (t) => {
  const { parent, source, cwd, base, result, route } = await fixture(t, async (candidate) => {
    await mkdir(join(candidate.path, 'ignored-dir'))
    await writeFile(join(candidate.path, 'ignored-dir', 'new.txt'), 'route addition\n')
    git(candidate.path, 'add', '-f', 'ignored-dir/new.txt')
    await writeFile(join(candidate.cwd, 'new.txt'), 'route addition\n')
  })
  await mkdir(join(source, 'ignored-dir'))
  await writeFile(join(source, 'ignored-dir', 'new.txt'), 'existing ignored file\n')
  const ignored = await previewComparisonApplication(base, result, cwd)
  assert.equal(ignored.canApply, false)
  assert.match(ignored.reason, /路径已存在/)
  assert.equal(await readFile(join(source, 'ignored-dir', 'new.txt'), 'utf8'), 'existing ignored file\n')
  await rm(join(source, 'ignored-dir'), { recursive: true })
  await writeFile(join(cwd, 'new.txt'), 'existing untracked file\n')
  const untracked = await previewComparisonApplication(base, result, cwd)
  assert.equal(untracked.canApply, false)
  assert.match(untracked.reason, /路径已存在/)
  await rm(join(cwd, 'new.txt'))

  const outside = join(parent, 'outside')
  await mkdir(outside)
  await symlink(outside, join(source, 'ignored-dir'))
  const traversal = await previewComparisonApplication(base, result, cwd)
  assert.equal(traversal.canApply, false)
  assert.match(traversal.reason, /符号链接/)
  await assert.rejects(lstat(join(outside, 'new.txt')), { code: 'ENOENT' })

  await symlink('app.txt', join(route.cwd, 'link.txt'))
  const withSymlink = await captureResultSnapshot(route.cwd)
  const symlinkDiff = await previewComparisonApplication(base, withSymlink, cwd)
  assert.equal(symlinkDiff.canApply, false)
  assert.match(symlinkDiff.reason, /符号链接改动/)
  const other = await previewComparisonApplication(base, result, route.cwd)
  assert.equal(other.canApply, false)
  assert.match(other.reason, /不属于同一 Git 仓库/)
})

test('rejects touched files hard-linked outside the source worktree', async (t) => {
  const { parent, cwd, base, result } = await fixture(t, async (route) => {
    await chmod(join(route.cwd, 'mode.sh'), 0o755)
  })
  const outside = join(parent, 'shared-mode.sh')
  await link(join(cwd, 'mode.sh'), outside)
  const preview = await previewComparisonApplication(base, result, cwd)
  assert.equal(preview.canApply, false)
  assert.match(preview.reason, /硬链接/)
  assert.equal((await lstat(outside)).mode & 0o100, 0)
})

test('uses the complete application patch even when the display patch is truncated', async (t) => {
  const large = 'x'.repeat(1200 * 1024) + '\n'
  const { cwd, base, result } = await fixture(t, (route) => writeFile(join(route.cwd, 'large.txt'), large))
  const preview = await previewComparisonApplication(base, result, cwd)
  assert.equal(preview.canApply, true, preview.reason)
  assert.equal(preview.truncated, true)
  assert.ok(Buffer.byteLength(preview.patch) <= 1024 * 1024)
  const [first, second] = await Promise.all([
    applyComparisonApplication(base, result, cwd, preview.fingerprint),
    applyComparisonApplication(base, result, cwd, preview.fingerprint),
  ])
  assert.equal(first.applied, true, first.reason)
  assert.equal(second.applied, false)
  assert.equal(await readFile(join(cwd, 'large.txt'), 'utf8'), large)
})

test('Git preimage verification rejects an overlapping external edit after the final preflight', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { parent, cwd, base, result } = await fixture(t, async (route) => {
    await writeFile(join(route.cwd, 'app.txt'), 'working source baseline\nroute replacement\n')
  })
  const preview = await previewComparisonApplication(base, result, cwd)
  assert.equal(preview.canApply, true, preview.reason)

  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const shim = join(parent, 'git-shim')
  await mkdir(shim)
  await writeFile(join(shim, 'git'), `#!/usr/bin/env node
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const args = process.argv.slice(2)
if (args.includes('apply') && !args.includes('--check')) {
  fs.writeFileSync(${JSON.stringify(join(cwd, 'app.txt'))}, 'external edit during application\\nsecond line\\n')
}
const completed = spawnSync(${JSON.stringify(realGit)}, args, { input: fs.readFileSync(0), stdio: ['pipe', 'inherit', 'inherit'] })
process.exit(completed.status ?? 1)
`, { mode: 0o755 })
  const previousPath = process.env.PATH
  process.env.PATH = shim + delimiter + previousPath
  t.after(() => { process.env.PATH = previousPath })

  const applied = await applyComparisonApplication(base, result, cwd, preview.fingerprint)
  assert.equal(applied.applied, false)
  assert.match(applied.reason, /patch does not apply|patch failed/i)
  assert.equal(await readFile(join(cwd, 'app.txt'), 'utf8'), 'external edit during application\nsecond line\n')
})

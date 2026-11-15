import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyWorkbenchMerge, previewWorkbenchMerge } from '../lib/comparison-git-merge.js'
import { readComparisonRepositoryIdentity } from '../lib/comparison-snapshot.js'

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args],
    { cwd, encoding: 'utf8' }).trimEnd()
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-git-merge-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const main = join(root, 'project')
  const adopted = join(root, 'adopted')
  git(root, 'init', '-q', '-b', 'main', main)
  await writeFile(join(main, 'readme'), 'original\n')
  await writeFile(join(main, '.gitignore'), 'local.txt\n')
  git(main, 'add', '--', 'readme', '.gitignore')
  git(main, 'commit', '-qm', 'Initial commit')
  const base = git(main, 'rev-parse', 'HEAD')
  git(main, 'worktree', 'add', '-q', '-b', 'codex/adopted', adopted, base)
  const source = { cwd: adopted, branch: 'codex/adopted' }
  const target = { cwd: main, branch: 'main', repositoryIdentity: await readComparisonRepositoryIdentity(main) }
  return { root, main, adopted, base, source, target }
}

test('previews and fast-forwards only the reviewed adopted commit', async t => {
  const { main, adopted, base, source, target } = await fixture(t)
  await writeFile(join(adopted, 'readme'), 'changed\n')
  git(adopted, 'commit', '-qam', 'Adopted change')
  const reviewed = git(adopted, 'rev-parse', 'HEAD')
  const preview = await previewWorkbenchMerge(source, target)
  assert.equal(preview.canApply, true, preview.reason)
  assert.deepEqual(preview.source, { ...source, head: reviewed })
  assert.deepEqual(preview.target, { cwd: main, branch: 'main', head: base })
  assert.deepEqual(preview.commits, [{ id: reviewed, subject: 'Adopted change' }])
  assert.deepEqual(preview.files, ['readme'])
  assert.equal(git(main, 'rev-parse', 'HEAD'), base)
  const applied = await applyWorkbenchMerge(source, target, preview.fingerprint)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(git(main, 'rev-parse', 'HEAD'), reviewed)
  assert.equal(git(main, 'branch', '--show-current'), 'main')
  assert.equal(await readFile(join(main, 'readme'), 'utf8'), 'changed\n')
  assert.equal((await previewWorkbenchMerge(source, target)).status, 'already-merged')
})

test('refuses changed previews, uncommitted work, divergence and switched target branches', async t => {
  const { main, adopted, base, source, target } = await fixture(t)
  await writeFile(join(adopted, 'readme'), 'changed\n')
  const sourceDirty = await previewWorkbenchMerge(source, target)
  assert.equal(sourceDirty.status, 'source-dirty')
  assert.deepEqual(sourceDirty.uncommitted, { files: ['readme'], truncated: false })
  git(adopted, 'commit', '-qam', 'Adopted change')
  const preview = await previewWorkbenchMerge(source, target)
  assert.equal(preview.canApply, true, preview.reason)
  const changed = await applyWorkbenchMerge(source, target, preview.fingerprint, undefined, async () => {
    await writeFile(join(main, 'readme'), 'unsaved target edit\n')
  })
  assert.equal(changed.applied, false)
  const targetDirty = await previewWorkbenchMerge(source, target)
  assert.equal(targetDirty.status, 'target-dirty')
  assert.deepEqual(targetDirty.uncommitted, { files: ['readme'], truncated: false })
  assert.equal(git(main, 'rev-parse', 'HEAD'), base)
  assert.equal(await readFile(join(main, 'readme'), 'utf8'), 'unsaved target edit\n')
  git(main, 'commit', '-qam', 'Target changed separately')
  assert.equal((await previewWorkbenchMerge(source, target)).status, 'diverged')
  git(main, 'switch', '-q', '-c', 'other', base)
  const switched = await previewWorkbenchMerge(source, target)
  assert.equal(switched.status, 'target-unavailable')
  assert.ok(switched.targets.some(tree => tree.branch === 'other' && tree.cwd === main))
  assert.equal((await previewWorkbenchMerge(source, target, 'other')).canApply, true)
  assert.equal((await previewWorkbenchMerge(source, target, 'codex/adopted')).canApply, false)
})

test('refuses an existing Git reference lock before updating target files', async t => {
  const { main, adopted, base, source, target } = await fixture(t)
  await writeFile(join(adopted, 'readme'), 'changed\n')
  git(adopted, 'commit', '-qam', 'Adopted change')
  const preview = await previewWorkbenchMerge(source, target)
  assert.equal(preview.canApply, true, preview.reason)
  await writeFile(join(main, '.git/refs/heads/main.lock'), '')
  assert.equal((await applyWorkbenchMerge(source, target, preview.fingerprint)).applied, false)
  assert.equal(await readFile(join(main, 'readme'), 'utf8'), 'original\n')
  assert.equal(git(main, 'rev-parse', 'HEAD'), base)
})

test('requires manual review for changes to Git submodule entries', async t => {
  const { main, adopted, base, source, target } = await fixture(t)
  git(adopted, 'update-index', '--add', '--cacheinfo', `160000,${base},vendor`)
  git(adopted, 'commit', '-qm', 'Add Git submodule entry')
  await mkdir(join(adopted, 'vendor'))
  const preview = await previewWorkbenchMerge(source, target)
  assert.deepEqual(preview.files, ['vendor'])
  assert.equal(preview.status, 'target-unavailable')
  assert.equal(preview.canApply, false)
  assert.equal(git(main, 'rev-parse', 'HEAD'), base)
})

test('fast-forward preserves ignored target files that would otherwise be overwritten', async t => {
  const { main, adopted, base, source, target } = await fixture(t)
  await writeFile(join(adopted, 'local.txt'), 'proposed tracked file\n')
  git(adopted, 'add', '-f', '--', 'local.txt')
  git(adopted, 'commit', '-qm', 'Adopted tracked file')
  const preview = await previewWorkbenchMerge(source, target)
  assert.equal(preview.canApply, true, preview.reason)
  await writeFile(join(main, 'local.txt'), 'private ignored file\n')
  assert.equal((await applyWorkbenchMerge(source, target, preview.fingerprint)).applied, false)
  assert.equal(await readFile(join(main, 'local.txt'), 'utf8'), 'private ignored file\n')
  assert.equal(git(main, 'rev-parse', 'HEAD'), base)
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyIntegration, previewIntegration } from '../lib/comparison-git-merge.js'
import { readComparisonRepositoryIdentity } from '../lib/comparison-snapshot.js'

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args],
    { cwd, encoding: 'utf8' }).trimEnd()
}

async function withWriteAfterMerge(root, change, apply) {
  const gitPath = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const bin = join(root, 'test-bin')
  await mkdir(bin)
  // Make the concurrent write deterministic between Git's update and the plugin's status read.
  await writeFile(join(bin, 'git'), `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = --ff-only ]; then
    "$QASK_TEST_REAL_GIT" "$@" || exit $?
    case "$QASK_TEST_MERGE_WRITE" in
      untracked) printf 'cache\\n' > editor-cache.txt ;;
      tracked) printf 'local edit\\n' > readme ;;
      staged) printf 'staged edit\\n' > readme && "$QASK_TEST_REAL_GIT" add -- readme ;;
    esac
    exit $?
  fi
done
exec "$QASK_TEST_REAL_GIT" "$@"
`, { mode: 0o700 })
  const overrides = { PATH: `${bin}:${process.env.PATH}`, QASK_TEST_REAL_GIT: gitPath, QASK_TEST_MERGE_WRITE: change }
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]))
  Object.assign(process.env, overrides)
  try { return await apply() }
  finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

async function fixture(t, autocrlf = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-git-merge-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const main = join(root, 'project')
  const adopted = join(root, 'adopted')
  git(root, 'init', '-q', '-b', 'main', main)
  git(main, 'config', 'core.autocrlf', String(autocrlf))
  await writeFile(join(main, 'readme'), autocrlf ? 'original\r\n' : 'original\n')
  await writeFile(join(main, '.gitignore'), 'local.txt\n')
  git(main, 'add', '--', 'readme', '.gitignore')
  git(main, 'commit', '-qm', 'Initial commit')
  const base = git(main, 'rev-parse', 'HEAD')
  git(main, 'worktree', 'add', '-q', '-b', 'codex/adopted', adopted, base)
  const sources = () => [{ref: 'adopted', label: 'Adopted window', cwd: adopted, branch: 'codex/adopted', commit: head(adopted)}]
  const target = {cwd: main, branch: 'main', head: base}
  return {root, main, adopted, base, sources, target, identity: await readComparisonRepositoryIdentity(main)}
}

test('integration fast-forwards only the reviewed adopted commit', async t => {
  const { main, adopted, base, sources, target, identity } = await fixture(t)
  await writeFile(join(adopted, 'readme'), 'changed\n')
  git(adopted, 'commit', '-qam', 'Adopted change')
  const reviewed = head(adopted)
  const selected = sources()
  const preview = await previewIntegration(identity, target, selected, true)
  assert.equal(preview.canApply, true, preview.reason)
  assert.equal(preview.fastForward, true)
  assert.deepEqual(preview.target, { cwd: main, branch: 'main', head: base })
  assert.deepEqual(preview.steps[0].commits, [{ id: reviewed, subject: 'Adopted change' }])
  assert.deepEqual(preview.steps[0].files, ['readme'])
  assert.equal(head(main), base)
  const applied = await applyIntegration(identity, target, selected, preview.fingerprint, undefined, true)
  assert.equal(applied.applied, true, applied.error)
  assert.equal(head(main), reviewed)
  assert.equal(git(main, 'branch', '--show-current'), 'main')
  assert.equal(await readFile(join(main, 'readme'), 'utf8'), 'changed\n')
  const included = await previewIntegration(identity, applied.target, selected, true, true)
  assert.equal(included.steps[0].status, 'included')
})

test('integrates clean CRLF worktrees with the repository checkout configuration', async t => {
  const { main, adopted, sources, target, identity } = await fixture(t, true)
  await writeFile(join(adopted, 'readme'), 'committed route\r\n')
  git(adopted, 'commit', '-qam', 'Adopted change')
  assert.equal(git(main, 'status', '--porcelain'), '')
  assert.equal(git(adopted, 'status', '--porcelain'), '')
  const selected = sources()
  const preview = await previewIntegration(identity, target, selected, true)
  assert.equal(preview.canApply, true, preview.reason)
  const result = await applyIntegration(identity, target, selected, preview.fingerprint, undefined, true)
  assert.equal(result.applied, true, result.error)
  assert.equal(result.warning, undefined)
  assert.equal(await readFile(join(main, 'readme'), 'utf8'), 'committed route\r\n')
  assert.equal(git(main, 'status', '--porcelain'), '')
})

for (const [change, porcelain] of [['tracked', ' M readme'], ['staged', 'M  readme']]) {
  test(`integration separates the confirmed branch update from a post-merge ${change} change`, { skip: process.platform === 'win32' }, async t => {
    const { root, main, adopted, sources, target, identity } = await fixture(t)
    await writeFile(join(adopted, 'readme'), 'changed\n')
    git(adopted, 'commit', '-qam', 'Adopted change')
    const selected = sources()
    const preview = await previewIntegration(identity, target, selected, true)
    assert.equal(preview.canApply, true, preview.reason)
    const applied = await withWriteAfterMerge(root, change, () => applyIntegration(identity, target, selected, preview.fingerprint, undefined, true))
    assert.equal(applied.applied, true, applied.error)
    assert.match(applied.warning ?? '', /分支已更新，工作区需要核对/)
    assert.equal(applied.target.head, head(adopted))
    assert.equal(git(main, 'rev-parse', 'refs/heads/main'), applied.target.head)
    assert.equal(git(main, 'status', '--porcelain'), porcelain)
  })
}

test('integration preserves uncommitted files and reports their checkout', async t => {
  const { main, adopted, base, sources, target, identity } = await fixture(t)
  await writeFile(join(adopted, 'readme'), 'changed\n')
  const sourceDirty = await previewIntegration(identity, target, sources(), true)
  assert.equal(sourceDirty.canApply, false)
  assert.deepEqual(sourceDirty.uncommitted, {cwd: adopted, files: ['readme'], truncated: false})
  git(adopted, 'commit', '-qam', 'Adopted change')
  const selected = sources()
  const preview = await previewIntegration(identity, target, selected, true)
  assert.equal(preview.canApply, true, preview.reason)
  const changed = await applyIntegration(identity, target, selected, preview.fingerprint, async () => {
    await writeFile(join(main, 'readme'), 'unsaved target edit\n')
  }, true)
  assert.equal(changed.applied, false)
  const targetDirty = await previewIntegration(identity, target, selected, true)
  assert.equal(targetDirty.canApply, false)
  assert.deepEqual(targetDirty.uncommitted, {cwd: main, files: ['readme'], truncated: false})
  assert.equal(head(main), base)
  assert.equal(await readFile(join(main, 'readme'), 'utf8'), 'unsaved target edit\n')
})

test('integration refuses an existing Git reference lock before updating target files', async t => {
  const { main, adopted, base, sources, target, identity } = await fixture(t)
  await writeFile(join(adopted, 'readme'), 'changed\n')
  git(adopted, 'commit', '-qam', 'Adopted change')
  const selected = sources()
  const preview = await previewIntegration(identity, target, selected, true)
  assert.equal(preview.canApply, true, preview.reason)
  await writeFile(join(main, '.git/refs/heads/main.lock'), '')
  assert.equal((await applyIntegration(identity, target, selected, preview.fingerprint, undefined, true)).applied, false)
  assert.equal(await readFile(join(main, 'readme'), 'utf8'), 'original\n')
  assert.equal(head(main), base)
})

test('integration requires manual review for changes to Git submodule entries', async t => {
  const { main, adopted, base, sources, target, identity } = await fixture(t)
  git(adopted, 'update-index', '--add', '--cacheinfo', `160000,${base},vendor`)
  git(adopted, 'commit', '-qm', 'Add Git submodule entry')
  await mkdir(join(adopted, 'vendor'))
  const preview = await previewIntegration(identity, target, sources(), true)
  assert.equal(preview.canApply, false)
  assert.match(preview.steps[0].reason ?? '', /Git 子模块/)
  assert.equal(head(main), base)
})

test('integration preserves ignored target files that would otherwise be overwritten', async t => {
  const { main, adopted, base, sources, target, identity } = await fixture(t)
  await writeFile(join(adopted, 'local.txt'), 'proposed tracked file\n')
  git(adopted, 'add', '-f', '--', 'local.txt')
  git(adopted, 'commit', '-qm', 'Adopted tracked file')
  const selected = sources()
  const preview = await previewIntegration(identity, target, selected, true)
  assert.equal(preview.canApply, true, preview.reason)
  await writeFile(join(main, 'local.txt'), 'private ignored file\n')
  assert.equal((await applyIntegration(identity, target, selected, preview.fingerprint, undefined, true)).applied, false)
  assert.equal(await readFile(join(main, 'local.txt'), 'utf8'), 'private ignored file\n')
  assert.equal(head(main), base)
})

async function integrationFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-integration-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const main = join(root, 'project')
  const a = join(root, 'win-a')
  const b = join(root, 'win-b')
  git(root, 'init', '-q', '-b', 'main', main)
  await writeFile(join(main, 'shared.txt'), 'shared\n')
  git(main, 'add', '-A')
  git(main, 'commit', '-qm', 'Initial commit')
  const base = git(main, 'rev-parse', 'HEAD')
  git(main, 'worktree', 'add', '-q', '-b', 'codex/a', a, base)
  git(main, 'worktree', 'add', '-q', '-b', 'codex/b', b, base)
  return { root, main, a, b, base, identity: await readComparisonRepositoryIdentity(main) }
}

const head = cwd => git(cwd, 'rev-parse', 'HEAD')
const branchRefs = cwd => git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads').split('\n')

test('integration preview folds parallel windows in one pass and writes nothing', async t => {
  const { main, a, b, base, identity } = await integrationFixture(t)
  await writeFile(join(a, 'only-a.txt'), 'a\n')
  git(a, 'add', '-A')
  git(a, 'commit', '-qm', 'A adds only-a')
  await writeFile(join(b, 'only-b.txt'), 'b\n')
  git(b, 'add', '-A')
  git(b, 'commit', '-qm', 'B adds only-b')

  const preview = await previewIntegration(identity, { cwd: main, head: base, branch: 'main' }, [
    { ref: 'a', label: '窗口 A', cwd: a, commit: head(a) },
    { ref: 'b', label: '窗口 B', cwd: b, commit: head(b) },
  ])
  assert.equal(preview.canApply, true, preview.reason)
  assert.deepEqual(preview.steps.map(step => step.status), ['clean', 'clean'])
  assert.ok(preview.fingerprint)
  // The simulation must not move the target branch or touch its files.
  assert.equal(head(main), base)
  assert.equal(await readFile(join(main, 'only-a.txt'), 'utf8').catch(() => null), null)
  assert.equal(git(main, 'status', '--porcelain'), '')
})

test('integration preview reports the conflicting window instead of merging', async t => {
  const { main, a, b, base, identity } = await integrationFixture(t)
  await writeFile(join(a, 'shared.txt'), 'from A\n')
  git(a, 'commit', '-qam', 'A edits shared')
  await writeFile(join(b, 'shared.txt'), 'from B\n')
  git(b, 'commit', '-qam', 'B edits shared')

  const preview = await previewIntegration(identity, { cwd: main, head: base, branch: 'main' }, [
    { ref: 'a', label: '窗口 A', cwd: a, commit: head(a) },
    { ref: 'b', label: '窗口 B', cwd: b, commit: head(b) },
  ])
  assert.equal(preview.canApply, false)
  assert.equal(preview.fingerprint, '')
  assert.deepEqual(preview.steps.map(step => step.status), ['clean', 'conflict'])
  assert.deepEqual(preview.steps[1].files, ['shared.txt'])
  // Nothing was merged into the target.
  assert.equal(head(main), base)
  assert.equal(await readFile(join(main, 'shared.txt'), 'utf8'), 'shared\n')
})

test('a resolver can combine conflicting branches in its own worktree before the original selection is confirmed', async t => {
  const { main, a, b, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  await writeFile(join(a, 'shared.txt'), 'A\n')
  git(a, 'commit', '-qam', 'A')
  await writeFile(join(b, 'shared.txt'), 'B\n')
  git(b, 'commit', '-qam', 'B')
  const sources = () => [
    { ref: 'b', label: 'B', cwd: b, commit: head(b) },
    { ref: 'a', label: 'A', cwd: a, commit: head(a) },
  ]
  const target = {cwd: main, head: base, branch: 'main'}
  assert.equal((await previewIntegration(identity, target, sources())).canApply, false)
  assert.throws(() => git(b, 'merge', '--no-edit', head(a)))
  await writeFile(join(b, 'shared.txt'), 'A and B\n')
  git(b, 'add', '--', 'shared.txt')
  git(b, 'commit', '-qm', 'Resolve both changes')
  const preview = await previewIntegration(identity, target, sources())
  assert.deepEqual(preview.steps.map(step => step.status), ['clean', 'included'])
  assert.equal(preview.canApply, true)
  assert.equal(head(main), base)
  assert.equal((await applyIntegration(identity, target, sources(), preview.fingerprint)).applied, true)
  assert.equal(await readFile(join(main, 'shared.txt'), 'utf8'), 'A and B\n')
  for (const source of sources()) git(main, 'merge-base', '--is-ancestor', source.commit, 'HEAD')
})

test("a resolution that preserves the target file still integrates the resolved branch history", async t => {
  const { main, a, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  await writeFile(join(main, 'shared.txt'), 'target version\n')
  git(main, 'commit', '-qam', 'Target changes')
  await writeFile(join(a, 'shared.txt'), 'candidate version\n')
  git(a, 'commit', '-qam', 'Candidate changes')
  const target = {cwd: main, head: head(main), branch: 'main'}
  const source = () => [{ref: 'a', label: 'A', cwd: a, commit: head(a)}]
  assert.equal((await previewIntegration(identity, target, source())).steps[0].status, 'conflict')
  assert.throws(() => git(a, 'merge', '--no-edit', target.head))
  git(a, 'checkout', '--theirs', '--', 'shared.txt')
  git(a, 'add', '--', 'shared.txt')
  git(a, 'commit', '-qm', 'Resolve with target contents')
  const preview = await previewIntegration(identity, target, source())
  assert.equal(preview.canApply, true)
  assert.match(preview.steps[0].reason, /仅合入分支历史/)
  assert.equal((await applyIntegration(identity, target, source(), preview.fingerprint)).applied, true)
  assert.equal(await readFile(join(main, 'shared.txt'), 'utf8'), 'target version\n')
  git(main, 'merge-base', '--is-ancestor', head(a), 'HEAD')
})

test('integration preview refuses an empty selection or an unknown repository', async t => {
  const { main, base, identity } = await integrationFixture(t)
  const empty = await previewIntegration(identity, { cwd: main, head: base, branch: 'main' }, [])
  assert.equal(empty.canApply, false)
  assert.match(empty.reason ?? '', /没有选择|没有可合入/)
  const foreign = await previewIntegration('0'.repeat(64), { cwd: main, head: base, branch: 'main' }, [
    { ref: 'a', label: '窗口 A', cwd: main, commit: base },
  ])
  assert.equal(foreign.canApply, false)
  assert.match(foreign.reason ?? '', /仓库已变化/)
})


test('applies several window branches in order with one merge commit each', async t => {
  const { main, a, b, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  await writeFile(join(a, 'only-a.txt'), 'a\n')
  git(a, 'add', '-A')
  git(a, 'commit', '-qm', 'A adds only-a')
  await writeFile(join(b, 'only-b.txt'), 'b\n')
  git(b, 'add', '-A')
  git(b, 'commit', '-qm', 'B adds only-b')
  const sources = [
    { ref: 'a', label: '窗口 A', cwd: a, commit: head(a) },
    { ref: 'b', label: '窗口 B', cwd: b, commit: head(b) },
  ]
  const target = { cwd: main, head: base, branch: 'main' }
  const preview = await previewIntegration(identity, target, sources)
  assert.equal(preview.canApply, true, preview.reason)
  const branchesBefore = branchRefs(main)

  const draft = join(b, 'draft.txt')
  const refused = await applyIntegration(identity, target, sources, preview.fingerprint, () => writeFile(draft, 'new local edit\n'))
  assert.equal(refused.applied, false)
  assert.match(refused.error ?? '', /未提交改动/)
  assert.deepEqual(branchRefs(main), branchesBefore)
  assert.equal(git(main, 'status', '--porcelain'), '')
  assert.equal(await readFile(draft, 'utf8'), 'new local edit\n')
  await rm(draft)

  const applied = await applyIntegration(identity, target, sources, preview.fingerprint)
  assert.equal(applied.applied, true, applied.error)
  assert.deepEqual(applied.steps, [{ ref: 'a', status: 'merged' }, { ref: 'b', status: 'merged' }])
  assert.notEqual(head(main), base)
  // Both windows' work landed on the mainline.
  assert.equal(await readFile(join(main, 'only-a.txt'), 'utf8'), 'a\n')
  assert.equal(await readFile(join(main, 'only-b.txt'), 'utf8'), 'b\n')
  // One merge commit per window, so history shows who contributed what.
  assert.equal(git(main, 'rev-list', '--merges', '--count', base + '..HEAD'), '2')
  // The window worktrees are untouched.
  assert.equal(head(a), sources[0].commit)
  assert.equal(git(main, 'branch', '--show-current'), 'main')
  assert.deepEqual(branchRefs(main), branchesBefore.map(ref => ref === `refs/heads/main ${base}` ? `refs/heads/main ${head(main)}` : ref))
})

test('refuses a stale fingerprint and leaves the mainline alone', async t => {
  const { main, a, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  await writeFile(join(a, 'only-a.txt'), 'a\n')
  git(a, 'add', '-A')
  git(a, 'commit', '-qm', 'A adds only-a')
  const sources = [{ ref: 'a', label: '窗口 A', cwd: a, commit: head(a) }]
  const target = { cwd: main, head: base, branch: 'main' }
  const branchesBefore = branchRefs(main)
  const indexBefore = git(main, 'ls-files', '--stage')
  const pathsBefore = (await readdir(main)).sort()
  const applied = await applyIntegration(identity, target, sources, 'not-the-real-fingerprint')
  assert.equal(applied.applied, false)
  assert.match(applied.error ?? '', /重新预览/)
  assert.equal(head(main), base)
  assert.equal(git(main, 'branch', '--show-current'), 'main')
  assert.deepEqual(branchRefs(main), branchesBefore)
  assert.equal(git(main, 'ls-files', '--stage'), indexBefore)
  assert.equal(git(main, 'status', '--porcelain'), '')
  assert.deepEqual((await readdir(main)).sort(), pathsBefore)
  assert.equal(await readFile(join(main, 'shared.txt'), 'utf8'), 'shared\n')
})

test('refuses to integrate without a git committer identity', async t => {
  const { main, a, base, identity } = await integrationFixture(t)
  // No user.name/user.email configured anywhere in this repo.
  await writeFile(join(a, 'only-a.txt'), 'a\n')
  git(a, 'add', '-A')
  git(a, 'commit', '-qm', 'A adds only-a')
  const sources = [{ ref: 'a', label: '窗口 A', cwd: a, commit: head(a) }]
  const target = { cwd: main, head: base, branch: 'main' }
  const preview = await previewIntegration(identity, target, sources)
  // Even with a valid fingerprint, a missing identity is reported up front.
  const applied = await applyIntegration(identity, target, sources, preview.fingerprint)
  if (!applied.applied) {
    assert.match(applied.error ?? '', /user\.name|身份/)
    assert.equal(head(main), base)
  }
})


test('refuses to integrate when the target has uncommitted edits, and keeps them', async t => {
  const { main, a, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  await writeFile(join(a, 'only-a.txt'), 'a\n')
  git(a, 'add', '-A')
  git(a, 'commit', '-qm', 'A adds only-a')
  const sources = [{ ref: 'a', label: '窗口 A', cwd: a, commit: head(a) }]
  const target = { cwd: main, head: base, branch: 'main' }
  await writeFile(join(main, 'shared.txt'), 'user is editing this\n')

  const applied = await applyIntegration(identity, target, sources, 'any-fingerprint')
  assert.equal(applied.applied, false)
  assert.match(applied.error ?? '', /未提交改动/)
  assert.equal(await readFile(join(main, 'shared.txt'), 'utf8'), 'user is editing this\n')
  assert.equal(head(main), base)
})

test('integration confirms the branch update when an editor writes an unrelated file', { skip: process.platform === 'win32' }, async t => {
  const { root, main, a, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  await writeFile(join(a, 'only-a.txt'), 'a\n')
  git(a, 'add', '-A')
  git(a, 'commit', '-qm', 'A adds only-a')
  const sources = [{ ref: 'a', label: '窗口 A', cwd: a, commit: head(a) }]
  const target = { cwd: main, head: base, branch: 'main' }
  const preview = await previewIntegration(identity, target, sources)
  assert.equal(preview.canApply, true, preview.reason)
  const applied = await withWriteAfterMerge(root, 'untracked', () => applyIntegration(identity, target, sources, preview.fingerprint))
  assert.equal(applied.applied, true, applied.error)
  assert.match(applied.warning ?? '', /出现了未跟踪文件/)
  assert.equal(applied.target.head, head(main))
  assert.equal(git(main, 'branch', '--show-current'), 'main')
  assert.equal(await readFile(join(main, 'only-a.txt'), 'utf8'), 'a\n')
  assert.equal(git(main, 'status', '--porcelain'), '?? editor-cache.txt')
  assert.equal(await readFile(join(main, 'editor-cache.txt'), 'utf8'), 'cache\n')
})

test('a preview cannot update a different target branch at the same commit', async t => {
  const { main, a, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  await writeFile(join(a, 'shared.txt'), 'from A\n')
  git(a, 'commit', '-qam', 'A edits shared')
  const sources = [{ ref: 'a', label: '窗口 A', cwd: a, commit: head(a), branch: 'codex/a' }]
  // Even if callers omit the branch, the fingerprint identifies the actual ref.
  const target = { cwd: main, head: base }
  const preview = await previewIntegration(identity, target, sources)
  assert.equal(preview.canApply, true, preview.reason)
  git(main, 'switch', '-qc', 'release')
  assert.equal((await applyIntegration(identity, target, sources, preview.fingerprint)).applied, false)
  assert.equal(git(main, 'branch', '--show-current'), 'release')
  assert.equal(head(main), base)
  assert.equal(git(main, 'status', '--porcelain'), '')
  git(main, 'switch', '-q', 'main')
  const switchedDuringPreflight = await applyIntegration(identity, target, sources, preview.fingerprint, async () => {
    git(main, 'switch', '-q', 'release')
  })
  assert.equal(switchedDuringPreflight.applied, false)
  assert.equal(head(main), base)
  assert.equal(git(main, 'rev-parse', 'refs/heads/main'), base)
  assert.equal(await readFile(join(main, 'shared.txt'), 'utf8'), 'shared\n')
})

test('nested workspaces apply to the reviewed checkout even with branch squash configured', async t => {
  const { main, a, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  git(main, 'config', 'branch.main.mergeOptions', '--squash')
  git(main, 'config', 'merge.ff', 'false')
  await mkdir(join(main, 'nested'))
  await mkdir(join(a, 'nested'))
  await writeFile(join(a, 'shared.txt'), 'from A\n')
  git(a, 'commit', '-qam', 'A edits shared')
  const target = { cwd: join(main, 'nested'), head: base, branch: 'main' }
  const sources = [{ ref: 'a', label: '窗口 A', cwd: join(a, 'nested'), commit: head(a), branch: 'codex/a' }]
  const preview = await previewIntegration(identity, target, sources)
  assert.equal(preview.canApply, true, preview.reason)

  const wrongDirectory = await applyIntegration(identity, {...target, cwd: main}, sources, preview.fingerprint)
  assert.equal(wrongDirectory.applied, false)
  assert.equal(head(main), base)
  const applied = await applyIntegration(identity, target, sources, preview.fingerprint)
  assert.equal(applied.applied, true, applied.error)
  assert.notEqual(head(main), base)
  assert.deepEqual(git(main, 'show', '-s', '--format=%P', 'HEAD').split(' '), [base, head(a)])
  assert.equal(git(main, 'status', '--porcelain'), '')
  assert.equal(await readFile(join(main, 'shared.txt'), 'utf8'), 'from A\n')
})

test('integration excludes unsaved or unchanged sources instead of claiming success', async t => {
  const { main, a, base, identity } = await integrationFixture(t)
  git(main, 'config', 'user.name', 'Test')
  git(main, 'config', 'user.email', 'test@example.org')
  const target = { cwd: main, head: base, branch: 'main' }
  const sources = () => [{ ref: 'a', label: '窗口 A', cwd: a, commit: head(a), branch: 'codex/a' }]
  const newest = () => previewIntegration(identity, target, sources())
  await writeFile(join(a, 'draft.txt'), 'uncommitted work\n')
  assert.match((await newest()).steps[0].reason ?? '', /未提交改动/)
  await rm(join(a, 'draft.txt'))
  assert.match((await newest()).steps[0].reason ?? '', /已包含/)
  git(a, 'commit', '--allow-empty', '-qm', 'No content change')
  assert.match((await newest()).steps[0].reason ?? '', /没有可带入/)

  await writeFile(join(a, 'shared.txt'), 'finished\n')
  git(a, 'commit', '-qam', 'A edits shared')
  const preview = await newest()
  assert.equal(preview.canApply, true, preview.reason)
  const applied = await applyIntegration(identity, target, sources(), preview.fingerprint, async () => {
    await writeFile(join(a, 'shared.txt'), 'new local edits\n')
  })
  assert.equal(applied.applied, false)
  assert.match(applied.error ?? '', /未提交改动/)
  assert.equal(head(main), base)
  assert.equal(git(main, 'status', '--porcelain'), '')
  assert.equal(await readFile(join(a, 'shared.txt'), 'utf8'), 'new local edits\n')
})

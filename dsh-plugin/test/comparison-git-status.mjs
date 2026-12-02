import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { comparisonGitStatus, readGitStatus } from '../lib/comparison-git-status.js'
import { gitWorktreeRoot } from '../lib/worktree.js'

test('worktree summaries count paths once, preserve spaces, distinguish shared directories, and leave the index untouched', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'comparison-status-'))
  const git = (...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
  try {
    git('init', '-b', 'main')
    git('config', 'user.name', 'Status test')
    git('config', 'user.email', 'status@example.test')
    await writeFile(join(cwd, 'tracked file'), 'original\n')
    await writeFile(join(cwd, 'old name'), 'contents\n')
    git('add', '--', 'tracked file', 'old name')
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture')
    git('mv', 'old name', 'new  name')
    await writeFile(join(cwd, 'tracked file'), 'staged\n')
    git('add', '--', 'tracked file')
    await writeFile(join(cwd, 'tracked file'), 'further changes\n')
    await mkdir(join(cwd, 'untracked'))
    await writeFile(join(cwd, 'untracked', 'with space'), 'new\n')
    assert.equal(await gitWorktreeRoot(join(cwd, 'untracked')), await realpath(cwd))
    const index = await readFile(join(cwd, '.git', 'index'))
    const result = await comparisonGitStatus({ routes: [
      { sessionId: 'one', cwd }, { sessionId: 'two', cwd }, { sessionId: 'recycled', cwd, cleanedAt: 'done' },
    ], mainline: { sessionId: 'main', cwd: join(cwd, 'untracked'), phase: 'idle' } })
    assert.deepEqual(Object.keys(result), ['one', 'two', 'main'])
    assert.deepEqual(result.one, result.two)
    assert.deepEqual(result.one, result.main)
    assert.equal(result.one.branch, 'main')
    assert.equal(result.one.shared, true)
    assert.equal(result.one.changed, 3)
    assert.equal(result.one.conflicts, 0)
    assert.deepEqual(result.one.files.map(({ path, staged, unstaged, untracked }) => [path, staged, unstaged, untracked]).sort(), [
      ['new  name', true, false, false], ['tracked file', true, true, false], ['untracked/with space', false, false, true],
    ])
    assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
    const detached = {sessionId: 'detached', cwd, detachedAt: 'earlier'}
    const workbench = {routes: [{sessionId: 'one', cwd}, detached]}
    assert.deepEqual(Object.keys(await comparisonGitStatus(workbench)), ['one', 'detached'])
    const active = await comparisonGitStatus(workbench, undefined, undefined, true)
    assert.deepEqual(Object.keys(active), ['one'])
    assert.equal(active.one.shared, true, 'a detached window can still share an inspected directory')
    const previousGitDir = process.env.GIT_DIR
    const previousGitWorkTree = process.env.GIT_WORK_TREE
    try {
      process.env.GIT_DIR = join(cwd, 'not-the-repository')
      process.env.GIT_WORK_TREE = join(cwd, 'untracked')
      assert.equal((await readGitStatus(cwd)).changed, 3, 'an inherited Git environment cannot redirect the probe')
    } finally {
      if (previousGitDir === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = previousGitDir
      if (previousGitWorkTree === undefined) delete process.env.GIT_WORK_TREE
      else process.env.GIT_WORK_TREE = previousGitWorkTree
    }
    git('checkout', '--detach', 'HEAD')
    assert.equal((await readGitStatus(cwd)).branch, undefined)
    assert.equal((await readGitStatus(cwd)).commit, git('rev-parse', 'HEAD'))
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

test('Git status preserves SHA-1 and SHA-256 OIDs and compares complete commits against the target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'comparison-status-oid-'))
  try {
    async function createRepo(name, format, message) {
      const cwd = join(root, name)
      await mkdir(cwd)
      const git = (args, input) => execFileSync('git', args, {cwd, input, stdio: ['pipe', 'pipe', 'pipe']}).toString().trim()
      git(['init', '--template=', '--initial-branch=main', '--object-format=' + format])
      const tree = git(['write-tree'])
      const who = 'Status test <status@example.test> 1700000000 +0000'
      const commit = git(['hash-object', '-t', 'commit', '-w', '--stdin'],
        `tree ${tree}\nauthor ${who}\ncommitter ${who}\n\n${message}\n`)
      git(['update-ref', 'refs/heads/main', commit])
      return {cwd, commit}
    }
    // Two unrelated commits intentionally share the first eight hex digits.
    const target = await createRepo('target', 'sha1', 'Commit 4522')
    const other = await createRepo('other', 'sha1', 'Commit 24484')
    assert.equal(target.commit.slice(0, 8), other.commit.slice(0, 8))
    assert.notEqual(target.commit, other.commit)
    const status = await comparisonGitStatus({mergeTarget: {cwd: target.cwd, branch: 'main'}, routes: [
      {sessionId: 'target', cwd: target.cwd}, {sessionId: 'other', cwd: other.cwd},
    ]})
    assert.equal(status.target.commit, target.commit)
    assert.equal(status.target.includedInTarget, true)
    assert.equal(status.other.commit, other.commit)
    assert.equal(status.other.includedInTarget, false)

    const sha256 = await createRepo('sha256', 'sha256', 'SHA-256 commit')
    assert.equal(sha256.commit.length, 64)
    assert.equal((await readGitStatus(sha256.cwd)).commit, sha256.commit)
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('statuses stream large inventories with a bounded file list and distinguish failures from a clean checkout', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'comparison-status-large-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], {cwd, stdio: ['ignore', 'pipe', 'pipe']})
    const generated = join(cwd, 'generated')
    await mkdir(generated)
    const count = 24_000
    for (let offset = 0; offset < count; offset += 200) {
      await Promise.all(Array.from({length: 200}, (_, index) =>
        writeFile(join(generated, String(offset + index) + '-' + '工作'.repeat(16)), '')))
    }
    const status = await readGitStatus(cwd)
    assert.equal(status.changed, count)
    assert.equal(status.files.length, 60)
    assert.ok(status.files.every(entry => entry.untracked && entry.path.includes('工作')))
    const missing = join(cwd, 'absent-directory')
    assert.deepEqual(await readGitStatus(missing), {unavailable: true})
    const run = {routes: [{sessionId: 'missing', cwd: missing}], mergeTarget: {cwd, branch: 'main'}}
    assert.deepEqual(await comparisonGitStatus(run), {missing: {unavailable: true}})
  } finally { await rm(cwd, {recursive: true, force: true}) }
})

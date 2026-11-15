import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { comparisonGitStatus, readGitStatus } from '../lib/comparison-git-status.js'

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
    git('checkout', '--detach', 'HEAD')
    assert.equal((await readGitStatus(cwd)).branch, undefined)
    assert.equal((await readGitStatus(cwd)).commit, git('rev-parse', 'HEAD').slice(0, 8))
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ComparisonService } from '../lib/comparison.js'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-first-commit-')))
  t.after(() => rm(root, {recursive: true, force: true}))
  const service = new ComparisonService({}, {async validateModel() {}})
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'})
  const write = (path, text) => writeFile(join(root, path), text)
  return {root, service, git, write}
}

test('previews a non-Git project without creating repository metadata or including private paths', async (t) => {
  const {root, service, git, write} = await fixture(t)
  await write('.gitignore', 'ignored.txt\n')
  await write('ignored.txt', 'excluded')
  await write('.env', 'not a commit candidate')
  await write('project file.txt', 'previewed version')
  await mkdir(join(root, 'node_modules'))
  await write('node_modules/dependency.txt', 'installed dependency')
  await mkdir(join(root, 'nested'))
  git('-C', 'nested', 'init', '-q', '--template=')
  await write('nested/main.txt', 'belongs to a separate repository')
  await symlink('project file.txt', join(root, 'link'))

  assert.equal((await service.inspectGit(root)).status, 'missing')
  const preview = await service.previewInitialGit(root)
  assert.deepEqual(preview.files.map(file => file.path), ['.gitignore', 'project file.txt'])
  assert.ok(!(await readdir(root)).includes('.git'))

  await write('project file.txt', 'changed after preview')
  await assert.rejects(service.commitInitialGit(root, preview.fingerprint, ['project file.txt']), /重新预览/)
  assert.ok(!(await readdir(root)).includes('.git'))
})

test('commits selected staged bytes in an unborn repository and preserves unrelated index entries', async (t) => {
  const {root, service, git, write} = await fixture(t)
  git('init', '-q', '--template=', '-b', 'project')
  git('config', 'user.name', 'Qask Test')
  git('config', 'user.email', 'qask@example.invalid')
  git('config', 'commit.gpgSign', 'false')
  await write('staged.txt', 'staged content')
  await write('later.txt', 'preserve this staged path')
  await write('.env', 'preserve this staged path without committing it')
  await write('intent.txt', 'content to commit')
  git('add', 'staged.txt', 'later.txt', '.env')
  git('add', '-N', 'intent.txt')
  await write('staged.txt', 'unstaged content')
  const before = await readFile(join(root, '.git', 'index'))

  const preview = await service.previewInitialGit(root)
  assert.equal(preview.status, 'unborn')
  assert.deepEqual(preview.files.map(file => [file.path, Boolean(file.staged)]), [
    ['intent.txt', false], ['later.txt', true], ['staged.txt', true],
  ])
  assert.deepEqual(await readFile(join(root, '.git', 'index')), before)
  const result = await service.commitInitialGit(root, preview.fingerprint, ['intent.txt', 'staged.txt'])
  assert.equal(result.branch, 'project')
  assert.equal((await service.inspectGit(root)).head, result.head)
  assert.equal(git('show', 'HEAD:staged.txt'), 'staged content')
  assert.equal(git('show', 'HEAD:intent.txt'), 'content to commit')
  assert.equal(await readFile(join(root, 'staged.txt'), 'utf8'), 'unstaged content')
  assert.equal(git('diff', '--cached', '--name-only'), '.env\nlater.txt\n')
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { ComparisonService } from '../lib/comparison.js'
import { ComparisonStore } from '../lib/comparison-store.js'
import { captureCommittedComparisonSnapshot } from '../lib/comparison-snapshot.js'

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'qask-first-commit-')))
  t.after(() => rm(home, {recursive: true, force: true}))
  const root = join(home, 'project')
  await mkdir(root)
  let sourceCwd = root
  let candidateCreations = 0
  const sourceId = 'session-preflight-source'
  const service = new ComparisonService({}, {store: new ComparisonStore(join(home, 'store')), async validateModel() {},
    native: {
      canCreateWorkbench: () => true,
      capabilities: () => ({plan: true, trial: true}),
      async observe(sessionId) {
        assert.equal(sessionId, sourceId)
        return {sessionId, cwd: sourceCwd, events: [], activeTurnStartSeq: 0, latestCompletedSeq: null,
          queued: false, children: [], childrenKnown: true}
      },
      async createCandidate() { candidateCreations++; assert.fail('an incompatible project must not create a session') },
    }})
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'})
  const write = (path, text) => writeFile(join(root, path), text)
  return {home, root, service, git, write, sourceId, setSourceCwd(cwd) { sourceCwd = cwd },
    candidateCreations: () => candidateCreations}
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
  await assert.rejects(service.commitInitialGit(root, preview.fingerprint, []), /请选择要纳入首个提交的文件/)
  assert.ok(!(await readdir(root)).includes('.git'))

  await write('project file.txt', 'changed after preview')
  await assert.rejects(service.commitInitialGit(root, preview.fingerprint, ['project file.txt']), /重新预览/)
  assert.ok(!(await readdir(root)).includes('.git'))
})

test('creates an empty first commit in an unborn repository without touching excluded staged files', async (t) => {
  const {root, service, git, write} = await fixture(t)
  git('init', '-q', '--template=', '-b', 'project')
  git('config', 'user.name', 'Qask Test')
  git('config', 'user.email', 'qask@example.invalid')
  await write('.env', 'reserved for the current directory')
  git('add', '.env')
  const before = await readFile(join(root, '.git', 'index'))
  const subdir = join(root, 'empty-subdir')
  await mkdir(subdir)
  const nested = await service.previewInitialGit(subdir)
  assert.deepEqual(nested.files, [])
  await assert.rejects(service.commitInitialGit(subdir, nested.fingerprint, []), /当前工作目录/)
  assert.equal((await service.inspectGit(root)).status, 'unborn')

  const preview = await service.previewInitialGit(root)
  assert.deepEqual(preview.files, [])
  const {head, branch} = await service.commitInitialGit(root, preview.fingerprint, [])
  assert.equal(branch, 'project')
  assert.equal((await service.inspectGit(root)).head, head)
  assert.equal(git('ls-tree', '-r', 'HEAD'), '')
  assert.deepEqual(await readFile(join(root, '.git', 'index')), before)
  assert.equal(git('diff', '--cached', '--name-only'), '.env\n')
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

test('a first commit from a subdirectory requires a selected file inside that exact directory', async t => {
  const {root, service, git, write} = await fixture(t)
  git('init', '-q', '--template=', '-b', 'main')
  git('config', 'user.name', 'Qask Test')
  git('config', 'user.email', 'qask@example.invalid')
  await mkdir(join(root, 'app'))
  await mkdir(join(root, 'app-copy'))
  await write('app/file.txt', 'inside')
  await write('app-copy/file.txt', 'sibling')
  await write('root.txt', 'outside')
  git('add', 'root.txt')
  const before = await readFile(join(root, '.git', 'index'))
  const cwd = join(root, 'app')
  const preview = await service.previewInitialGit(cwd)
  assert.equal(preview.requiredDirectory, 'app')
  await assert.rejects(service.commitInitialGit(cwd, preview.fingerprint, ['app-copy/file.txt', 'root.txt']),
    {code: 'workspace-subdirectory', message: /从仓库根目录打开/})
  assert.equal((await service.inspectGit(root)).status, 'unborn')
  assert.deepEqual(await readFile(join(root, '.git', 'index')), before)
  await service.commitInitialGit(cwd, preview.fingerprint, ['app/file.txt'])
  assert.equal(git('ls-tree', '-r', '--name-only', 'HEAD'), 'app/file.txt\n')
  assert.equal(git('diff', '--cached', '--name-only'), 'root.txt\n')
})

test('opening an untracked or replaced subdirectory stops before registering a run or creating a worktree', async t => {
  const {root, service, git, write} = await fixture(t)
  git('init', '-q', '--template=', '-b', 'main')
  git('config', 'user.name', 'Qask Test')
  git('config', 'user.email', 'qask@example.invalid')
  await write('was-file', 'old file')
  await mkdir(join(root, 'tracked'))
  await write('tracked/file.txt', 'tracked file')
  git('add', '.')
  git('commit', '-qm', 'First')
  await rm(join(root, 'was-file'))
  await mkdir(join(root, 'was-file'))
  await mkdir(join(root, 'tracke[d]'))
  await write('tracke[d]/new.txt', 'untracked file')
  const worktrees = git('worktree', 'list', '--porcelain')
  const branches = git('show-ref', '--heads')
  for (const name of ['was-file', 'tracke[d]']) {
    const cwd = join(root, name)
    const expected = {code: 'workspace-subdirectory', message: /从仓库根目录打开.*先提交此目录中的文件/}
    await assert.rejects(service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
      cwd, clientRequestId: 'invalid-subdir-' + name, layout: 'dual'}), expected)
    await assert.rejects(captureCommittedComparisonSnapshot(cwd), expected)
  }
  assert.equal((await service.store.read()).runs.length, 0)
  assert.equal(git('worktree', 'list', '--porcelain'), worktrees)
  assert.equal(git('show-ref', '--heads'), branches)
  assert.equal(await readFile(join(root, 'tracke[d]', 'new.txt'), 'utf8'), 'untracked file')
})

test('a shallow clone and a commit with gitlinks fail before creating DSH workbench records or sessions', async t => {
  const {home, root, service, git, write, sourceId, setSourceCwd, candidateCreations} = await fixture(t)
  git('init', '-q', '--template=', '-b', 'main')
  const commit = title => git('-c', 'user.name=Qask Test', '-c', 'user.email=qask@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', title)
  await write('project.txt', 'first revision')
  git('add', '.')
  commit('First')
  await write('project.txt', 'second revision')
  git('add', '.')
  commit('Second')
  const shallow = join(home, 'shallow')
  git('clone', '-q', '--depth=1', pathToFileURL(root).href, shallow)
  assert.equal(git('-C', shallow, 'rev-parse', '--is-shallow-repository').trim(), 'true')
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD').trim()},vendor/sub`)
  commit('A commit with a gitlink')

  for (const [cwd, code, message] of [
    [shallow, 'workspace-git-shallow', /补齐 Git 历史/],
    [root, 'workspace-git-submodule', /请选择不含子模块的项目或提交/],
  ]) {
    const trees = git('-C', cwd, 'worktree', 'list', '--porcelain')
    const refs = git('-C', cwd, 'show-ref', '--heads')
    setSourceCwd(cwd)
    await assert.rejects(service.openStandalone({nativeWorkbench: true, requireGitChoice: true, cwd,
      clientRequestId: 'standalone-' + code, layout: 'dual'}), {code, message})
    const task = {sourceSessionId: sourceId, nativeWorkbench: true, requireGitChoice: true, question: 'Preflight'}
    await assert.rejects(service.start({...task, clientRequestId: 'manual-' + code}), {code, message})
    await assert.rejects(service.start(task, {kind: 'tool', key: code, callId: 'preflight-call'}), {code, message})
    assert.equal(git('-C', cwd, 'worktree', 'list', '--porcelain'), trees)
    assert.equal(git('-C', cwd, 'show-ref', '--heads'), refs)
  }
  assert.equal((await service.store.read()).runs.length, 0)
  assert.equal(candidateCreations(), 0)
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { startWorkbench } from '../dist/server.mjs'

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=Qask Test',
    '-c', 'user.email=qask@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', ...args], {encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']}).trim()
}

test('a Pi window verifies its exact native Git conflict and can integrate the resolution', {
  skip: !['darwin', 'linux'].includes(process.platform), timeout: 30_000,
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-pi-conflict-')))
  const cwd = join(root, 'project')
  await mkdir(cwd)
  let host
  t.after(async () => {
    await host?.close()
    await rm(root, {recursive: true, force: true})
  })
  git(cwd, 'init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'shared.txt'), 'base\n')
  git(cwd, 'add', 'shared.txt')
  git(cwd, 'commit', '-qm', 'Base')
  host = await startWorkbench({dataDir:join(root, 'state'), agentDir:join(root, 'agent')})
  const call = (name, payload) => host.request('comparison.' + name, payload)
  const preparation = await call('standalone.prepare', {cwd, nativeWorkbench:true})
  if (!preparation.capabilities.trial) {
    assert.notEqual(process.env.QASK_REQUIRE_WORKSPACE_SANDBOX, '1', preparation.capabilities.reason)
    return t.skip('Workspace write sandbox is unavailable')
  }
  const opened = await call('standalone.open', {cwd, layout:'dual', nativeWorkbench:true, requireGitChoice:true, clientRequestId:'conflict-test'})
  const scope = {runId:opened.id}
  let route
  for (let i = 0; i < 100; i++) {
    const run = await call('get', scope)
    route = run.routes.find(item => item.cwd !== cwd && item.allocatedWorktree?.linked?.ready && item.cwd)
    if (route) break
    await delay(50)
  }
  assert.ok(route?.cwd, 'candidate with its own Git worktree')
  await writeFile(join(route.cwd, 'shared.txt'), 'candidate\n')
  git(route.cwd, 'commit', '-qam', 'Candidate')
  const sourceHead = git(route.cwd, 'rev-parse', 'HEAD')
  await writeFile(join(cwd, 'shared.txt'), 'main\n')
  git(cwd, 'commit', '-qam', 'Main change')
  const targetHead = git(cwd, 'rev-parse', 'HEAD')

  const merge = {...scope, routeIds:[route.id]}
  const before = await call('git.integration.preview', merge)
  assert.equal(before.steps[0]?.status, 'conflict', JSON.stringify(before))
  assert.deepEqual(before.steps[0].files, ['shared.txt'])
  const conflict = {...scope, routeId:route.id, sourceHead, targetHead}
  assert.deepEqual(await call('git.conflict.ready', conflict), {ready:false})
  assert.throws(() => git(route.cwd, 'merge', '--no-commit', '--no-ff', targetHead), {status:1})
  assert.deepEqual(await call('git.conflict.ready', {...conflict, targetHead:sourceHead}), {ready:false})
  assert.deepEqual(await call('git.conflict.ready', conflict), {ready:true})

  await writeFile(join(route.cwd, 'shared.txt'), 'main and candidate\n')
  git(route.cwd, 'add', 'shared.txt')
  git(route.cwd, 'commit', '-qm', 'Resolve shared file')
  const reviewed = await call('git.integration.preview', merge)
  assert.equal(reviewed.canApply, true, reviewed.reason)
  const applied = await call('git.integration.apply', {...merge, fingerprint:reviewed.fingerprint})
  assert.equal(applied.applied, true, applied.error)
  assert.equal(git(cwd, 'show', 'HEAD:shared.txt'), 'main and candidate')
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { startWorkbench } from '../dist/server.mjs'

test('Pi preflights Git, exposes exact checkout cleanup, and preserves worktrees with uncertain references', {
  skip: !['darwin', 'linux'].includes(process.platform), timeout: 40_000,
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-pi-git-parity-')))
  const cwd = join(root, 'project')
  const dataDir = join(root, 'state')
  const agentDir = join(root, 'agent')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Qask Test',
    '-c', 'user.email=qask@example.invalid', '-c', 'commit.gpgsign=false', ...args], {encoding: 'utf8'}).trim()
  git('init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'readme'), 'fixture\n')
  git('add', 'readme')
  git('commit', '-qm', 'Fixture')
  const head = git('rev-parse', 'HEAD')
  let host = await startWorkbench({ dataDir, agentDir })
  t.after(async () => {
    await host?.close()
    await rm(root, { force: true, recursive: true })
  })
  const comparison = (method, payload) => host.request('comparison.' + method, payload)
  const launch = (project, clientRequestId, chatOnly = false) => comparison('standalone.open', {
    cwd: project, layout: 'dual', nativeWorkbench: true, requireGitChoice: true, clientRequestId, chatOnly,
  })
  const shallow = join(root, 'shallow')
  git('clone', '--quiet', '--depth=1', pathToFileURL(cwd).href, shallow)
  await assert.rejects(launch(shallow, 'reject-shallow'), /浅克隆/)
  assert.deepEqual(await comparison('workbenches', {cwd: shallow, includePending: true}), [])

  const opened = await launch(cwd, 'worktree-actions', true)
  const inspect = () => comparison('get', {runId: opened.id, view: 'workbench'})
  let ready
  for (let attempt = 0; attempt < 120; attempt += 1) {
    ready = await inspect()
    if (ready.phase === 'ready') break
    await delay(25)
  }
  assert.equal(ready.phase, 'ready')
  const pointer = ready.routes[0]
  const html = await (await fetch(host.url)).text()
  const token = html.match(/name="qask-token" content="([^"]+)"/)?.[1]
  assert.ok(token)
  const post = (method, payload) => fetch(new URL('multipane/api/comparison.' + method, host.url), {
    method: 'POST', headers: {'content-type': 'application/json', 'x-qask-token': token}, body: JSON.stringify(payload),
  })
  const unavailable = await post('layout.model.select', {
    sessionId: pointer.sessionId, selection: {provider: 'absent-fixture', model: 'absent-fixture'},
  })
  assert.equal(unavailable.status, 400)
  assert.equal((await unavailable.json()).error.code, 'model-unavailable')
  const missing = await post('task.model.get', {sessionId: 'missing-session-fixture'})
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error.code, 'not-found')

  async function worktree(branch) {
    const path = join(root, branch)
    git('worktree', 'add', '-qb', branch, path, 'main')
    const tree = (await comparison('worktree.list', {runId: opened.id})).worktrees.find(item => item.path === path)
    assert.ok(tree?.cleanupId, branch + ' is available for exact cleanup')
    return { path, id: tree.cleanupId }
  }
  async function preview({id}) {
    const result = await comparison('cleanup.project.delete.preview', {cwd, id})
    assert.equal(result.items[0]?.canRemove, true, result.items[0]?.reason)
    return result.items[0]
  }
  async function remove(review, deleteBranch = false) {
    const {id, fingerprint, branchFingerprint} = review
    await comparison('cleanup.project.delete', {cwd, skipProjectPreview: true,
      items: [{id, fingerprint, ...(deleteBranch && {deleteBranch, branchFingerprint})}]})
    await assert.rejects(lstat(review.path), {code: 'ENOENT'})
  }

  const kept = await worktree('kept-branch')
  const keptReview = await preview(kept)
  assert.equal(keptReview.canDeleteBranch, true)
  await remove(keptReview)
  assert.equal(git('rev-parse', 'refs/heads/kept-branch'), head)
  assert.ok(!(await comparison('worktree.list', {runId: opened.id})).resumableBranches.includes('kept-branch'))

  const removed = await worktree('removed-branch')
  const removedReview = await preview(removed)
  assert.equal(removedReview.canDeleteBranch, true)
  await remove(removedReview, true)
  assert.equal(git('branch', '--list', 'removed-branch'), '')

  const protectedTree = await worktree('native-history-checkout')
  const log = join(agentDir, 'sessions', '--fixture--', 'native-session.jsonl')
  await mkdir(dirname(log), {recursive: true})
  await writeFile(log, JSON.stringify({type: 'session', version: 3, id: 'stable-session', cwd: protectedTree.path}) + '\n')
  const protectedReview = await preview(protectedTree)
  assert.equal(protectedReview.canDeleteBranch, undefined)
  await remove(protectedReview)
  assert.ok((await comparison('worktree.list', {runId: opened.id})).resumableBranches.includes('native-history-checkout'))
  assert.equal(git('rev-parse', 'refs/heads/native-history-checkout'), head)

  const uncertain = await worktree('uncertain-reference')
  await writeFile(log, '{unreadable native session')
  assert.equal((await preview(uncertain)).canDeleteBranch, undefined)
  assert.equal(git('rev-parse', 'refs/heads/uncertain-reference'), head)
  await rm(log)

  const stale = await worktree('approval-before-native-reference')
  const staleReview = await preview(stale)
  assert.equal(staleReview.canDeleteBranch, true)
  await writeFile(log, JSON.stringify({type: 'session', version: 3, id: 'late', cwd: stale.path}) + '\n')
  await assert.rejects(comparison('cleanup.project.delete', {cwd, skipProjectPreview: true,
    items: [{id: stale.id, fingerprint: staleReview.fingerprint, deleteBranch: true,
      branchFingerprint: staleReview.branchFingerprint}]}), /变化|核对|保留/)
  assert.ok((await lstat(stale.path)).isDirectory())
  assert.equal(git('rev-parse', 'refs/heads/approval-before-native-reference'), head)

  const missingDestination = join(root, 'missing-target')
  // Simulate the durable record from an interrupted switch before candidate creation.
  await host.close()
  host = undefined
  const state = join(dataDir, 'plugin-data', 'dsh-multipane', 'comparisons', 'state.json')
  const data = JSON.parse(await readFile(state, 'utf8'))
  const route = data.runs.find(run => run.id === opened.id).routes.find(route => route.id === pointer.id)
  route.workspaceTransition = {choice: {mode: 'existing', path: missingDestination}, destinationCwd: missingDestination,
    sourceCwd: pointer.cwd, sourceSessionId: pointer.sessionId, atSeq: 0, attempt: pointer.attempt + 1}
  await writeFile(state, JSON.stringify(data))
  host = await startWorkbench({dataDir, agentDir})
  await comparison('workbench.delete.preview', {runId: opened.id})
  const current = (await inspect()).routes.find(route => route.id === pointer.id)
  assert.equal(current.workspaceTransition, undefined)
  assert.equal(current.sessionId, pointer.sessionId)
  assert.equal(current.cwd, pointer.cwd)
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { probeWorkspaceSandbox } from '../src/pi-sandbox.ts'
import { startWorkbench } from '../dist/server.mjs'

async function waitFor(read, accept) {
  let last
  for (let index = 0; index < 200; index += 1) {
    last = await read()
    if (accept(last)) return last
    await delay(35)
  }
  assert.fail('Expected state was not reached: ' + JSON.stringify(last).slice(0, 2000))
}

test('Pi runs the shared trial, apply, verification and cleanup lifecycle against real worktrees', {
  skip: !await probeWorkspaceSandbox(), timeout: 75000,
}, async (t) => {
  // A native shell exercising a project's node --test must launch a new runner.
  const testContext = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT
  t.after(() => { if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext })
  const home = await realpath(await mkdtemp(join(homedir(), '.qask-trial-fixture-')))
  const cwd = join(home, 'project')
  const agentDir = join(home, 'agent')
  const dataDir = join(home, 'state')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('config', 'user.name', 'Qask Test')
  git('config', 'user.email', 'qask@example.invalid')
  await writeFile(join(cwd, 'README.md'), 'original\n')
  await writeFile(join(cwd, 'verify.test.mjs'), `import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
test('applied result', () => assert.equal(readFileSync('result.txt', 'utf8'), 'approved\\n'))
`)
  git('add', 'README.md', 'verify.test.mjs')
  git('-c', 'user.name=Qask Test', '-c', 'user.email=qask@example.invalid', 'commit', '-qm', 'fixture')
  await writeFile(join(cwd, 'README.md'), 'user-staged\n')
  git('add', 'README.md')
  await writeFile(join(cwd, 'local.txt'), 'user-untracked\n')
  const beforeIndex = await readFile(join(cwd, '.git', 'index'))
  const beforeHead = git('rev-parse', 'HEAD').toString()
  const modeFile = join(home, 'retest-mode')
  const startedFile = join(home, 'retest-started')
  const moduleTest = `import assert from 'node:assert/strict'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
const modeFile = ${JSON.stringify(modeFile)}
const mode = existsSync(modeFile) ? readFileSync(modeFile, 'utf8') : ''
if (mode === 'hold') {
  writeFileSync(${JSON.stringify(startedFile)}, 'started')
  for (let n = 0; n < 500 && existsSync(modeFile); n++) await delay(20)
  assert.ok(!existsSync(modeFile))
}
assert.notEqual(mode, 'fail')
assert.equal(readFileSync('result.txt', 'utf8'), 'approved\\n')
`
  let providerRequests = 0
  const server = createServer(async (req, res) => {
    providerRequests++
    const chunks = []
    for await (const part of req) chunks.push(part)
    const request = JSON.parse(Buffer.concat(chunks).toString())
    const last = request.messages.at(-1)
    const question = JSON.stringify(last?.content)
    const tool = question.includes('用命令生成另一结果')
      ? { name: 'bash', arguments: JSON.stringify({ command: "printf 'spare\\n' > result.txt" }) }
      : question.includes('复测组合') ? {name: 'bash', arguments: JSON.stringify({command: 'node --test'})}
      : question.includes('补充模块测试') ? {name: 'write', arguments: JSON.stringify({path: 'module.test.mjs',
        content: moduleTest})}      : question.includes('请运行验收命令') ? { name: 'bash', arguments: JSON.stringify({ command: 'node --test' }) }
      : { name: 'write', arguments: JSON.stringify({ path: 'result.txt', content: 'approved\n' }) }
    const deltas = last?.role === 'tool'
      ? [[{ role: 'assistant', content: '轮次结束' }, null], [{}, 'stop']]
      : [[{ role: 'assistant', tool_calls: [{ index: 0, id: 'call_approval_' + request.messages.length,
        type: 'function', function: tool }] }, null], [{}, 'tool_calls']]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of deltas) {
      res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture',
        choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let host
  t.after(async () => {
    await host?.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(home, { recursive: true, force: true })
  })
  const model = { provider: 'approval-fixture', model: 'fixture' }
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [model.provider]: {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', api: 'openai-completions', apiKey: 'local-test-key',
    models: [{ id: model.model, name: 'Approval fixture', contextWindow: 8192, maxTokens: 1024 }],
  } } }))
  const options = { dataDir, agentDir }
  host = await startWorkbench(options)
  async function loadToken() {
    const index = await (await fetch(host.url)).text()
    return index.match(/name="qask-token" content="([^"]+)"/)[1]
  }
  let token = await loadToken()
  async function request(path, body = {}) {
    const response = await fetch(new URL(path, host.url), { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-qask-token': token }, body: JSON.stringify(body) })
    return response.json()
  }
  async function api(path, body = {}) {
    const reply = await request(path, body)
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return reply.value
  }
  const core = (path, body) => api('multipane/api/comparison.' + path, body)
  async function commitFiles(runId, route, paths, message) {
    const binding = {runId, routeId: route.id}
    const preview = await core('git.commit.preview', binding)
    assert.deepEqual(preview.files.map(file => file.path), paths)
    const payload = {...binding, fingerprint: preview.fingerprint, paths, message}
    const receipt = await core('git.commit.apply', payload)
    assert.equal(receipt.head, git('-C', route.repoRoot, 'rev-parse', 'HEAD').toString().trim())
    assert.deepEqual(await core('git.commit.apply', payload), receipt)
    return receipt
  }
  const prepare = await core('standalone.prepare', { cwd })
  assert.equal(prepare.capabilities.trial, true)
  const { sessionId } = await api('api/session/create', { cwd })
  await api('api/session/model', { sessionId, selection: model })
  const preset = { id: 'trial-fixture', name: '试做', mode: 'trial', testCommand: 'node --test',
    slots: ['试做', '另一方案'].map(title => ({ title, model, instruction: '' })) }
  await core('settings.save', { settings: { ...await core('settings.get'), presets: [preset],
    defaultPresetId: '', standalonePresetId: '', taskPresetId: preset.id, taskWindowCount: 3 } })
  const openedRuns = [
    await core('standalone.open', { cwd, mode: 'trial', clientRequestId: 'trial-standalone', slots: preset.slots.slice(0, 1) }),
    await core('start', { sourceSessionId: sessionId, nativeWorkbench: true, mode: 'trial', question: '',
      clientRequestId: 'trial-current' }),
  ]
  for (const opened of openedRuns) {
    const readRun = () => core('get', { runId: opened.id })
    const run = await waitFor(readRun, value => value.phase === 'ready')
    const route = run.routes.find(item => item.id !== 'mainline')
    assert.ok(route?.cwd, JSON.stringify(run))
    assert.notEqual(route.cwd, cwd)
    const output = join(route.cwd, 'result.txt')
    for (const [index, approved] of [false, true].entries()) {
      await core('followup', { runId: run.id, routeIds: [route.id], text: '请写入文件', clientRequestId: 'trial-' + index })
      const [request] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
      assert.equal(request.tool, 'write')
      assert.equal(request.sessionId, route.sessionId)
      assert.equal(request.target, output)
      await assert.rejects(readFile(output), { code: 'ENOENT' })
      assert.equal(await api('api/approval/decide', { id: request.id, approved }), true)
      await waitFor(readRun, current =>
        current.routes.find(item => item.id === route.id).dispatches.filter(dispatch => dispatch.result).length >= index + 1)
      if (!approved) await assert.rejects(readFile(output), { code: 'ENOENT' })
    }
    assert.equal(await readFile(output, 'utf8'), 'approved\n')
  }
  await assert.rejects(readFile(join(cwd, 'result.txt')), { code: 'ENOENT' })

  const runId = openedRuns[1].id
  const readCurrent = () => core('get', { runId })
  const current = await readCurrent()
  const [, chosen, spare] = current.routes
  const projectWorktrees = await core('worktree.list', { runId })
  assert.equal(projectWorktrees.projectWorktree, cwd)
  assert.ok(projectWorktrees.worktrees.some(tree => tree.path === spare.repoRoot))
  const manual = await core('worktree.create', { runId,
    workspace: { mode: 'create', branch: 'codex/manual-checkout' } })
  const manualEntry = (await core('worktree.list', { runId })).worktrees.find(tree => tree.path === manual.path)
  assert.equal(manualEntry?.branch, manual.branch)
  assert.match(manualEntry?.cleanupId ?? '', /^git-worktree:/)
  assert.equal(await readFile(join(manual.path, 'README.md'), 'utf8'), 'original\n')
  assert.ok(chosen.result?.snapshot)
  assert.equal(await readFile(join(chosen.cwd, 'README.md'), 'utf8'), 'original\n')
  assert.equal(await readFile(join(spare.cwd, 'README.md'), 'utf8'), 'original\n')
  await assert.rejects(readFile(join(spare.cwd, 'local.txt')), { code: 'ENOENT' })
  await core('followup', { runId, routeIds: [spare.id], text: '用命令生成另一结果', clientRequestId: 'spare-shell' })
  const [shell] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
  assert.equal(shell.tool, 'bash')
  assert.equal(shell.sessionId, spare.sessionId)
  await api('api/approval/decide', { id: shell.id, approved: true })
  const finished = await waitFor(readCurrent, run => run.routes[2].result?.status === 'completed')
  const spareResult = finished.routes[2].result
  assert.deepEqual(spareResult.roundDiff?.files, ['result.txt'])
  assert.match(spareResult.roundDiff?.patch, /\+spare/)
  assert.match(spareResult.roundDiff?.note, /轮次前后快照/)

  assert.equal((await core('cleanup.preview', { runId })).items.some(item => item.canRemove), false)
  const application = { runId, routeId: chosen.id, resultId: chosen.result.id, toMainline: true }
  const preview = await core('application.preview', application)
  assert.equal(preview.canApply, true, preview.reason)
  assert.deepEqual(preview.files, ['result.txt'])
  await assert.rejects(readFile(join(cwd, 'result.txt')), { code: 'ENOENT' })
  const applied = await core('application.apply', { ...application, fingerprint: preview.fingerprint })
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(applied.sessionId, sessionId)
  assert.equal(await readFile(join(cwd, 'result.txt'), 'utf8'), 'approved\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'user-staged\n')
  assert.equal(await readFile(join(cwd, 'local.txt'), 'utf8'), 'user-untracked\n')
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), beforeIndex)
  assert.equal(git('rev-parse', 'HEAD').toString(), beforeHead)
  await api('api/session/send', { sessionId, text: '请运行验收命令' })
  await waitFor(readCurrent, run => run.appliedResult?.verification?.status === 'passed')

  const initial = await core('cleanup.preview', { runId })
  assert.deepEqual(initial.items.filter(item => item.canRemove).map(item => item.routeId), [spare.id],
    JSON.stringify(initial.items.map(({ routeId, reason }) => ({ routeId, reason }))))
  const extraFile = join(spare.cwd, 'unfrozen.txt')
  await writeFile(extraFile, 'changed after preview')
  const stale = await request('multipane/api/comparison.cleanup.apply', { runId, fingerprint: initial.fingerprint })
  assert.equal(stale.error?.code, 'stale-preview')
  await rm(extraFile)
  const clean = async () => {
    const next = await core('cleanup.preview', { runId })
    const cleaned = await core('cleanup.apply', { runId, fingerprint: next.fingerprint })
    assert.ok(cleaned.routes[2].cleanedAt)
    assert.ok((await api('api/sessions')).find(row => row.id === spare.sessionId)?.archived)
    return cleaned.routes[2]
  }
  const recycled = await clean()
  await assert.rejects(readFile(join(spare.cwd, 'result.txt')), { code: 'ENOENT' })
  assert.equal(await readFile(join(recycled.quarantinePath, basename(spare.repoRoot), 'result.txt'), 'utf8'), 'spare\n')

  await host.close()
  host = await startWorkbench(options)
  token = await loadToken()
  const recyclePreview = async () => (await core('cleanup.preview', { runId })).items.find(item => item.routeId === spare.id)
  const restorable = await recyclePreview()
  assert.equal(restorable.canRestore, true)
  assert.equal(restorable.canPurge, false)
  const blocked = await request('multipane/api/comparison.cleanup.purge', { runId, routeId: spare.id, fingerprint: restorable.fingerprint })
  assert.equal(blocked.error?.code, 'in-use')
  await core('cleanup.restore', { runId, routeId: spare.id, fingerprint: restorable.fingerprint })
  assert.equal(await readFile(join(spare.cwd, 'result.txt'), 'utf8'), 'spare\n')
  assert.equal((await api('api/sessions')).find(row => row.id === spare.sessionId)?.archived, false)

  await commitFiles(runId, spare, ['result.txt'], 'Preserve the spare result')
  const preservedCommit = git('-C', spare.cwd, 'rev-parse', 'HEAD').toString()
  const recycledAgain = await clean()
  const recycledTree = join(recycledAgain.quarantinePath, basename(spare.repoRoot))
  const purge = await recyclePreview()
  assert.equal(purge.canPurge, true, purge.reason)
  const purged = await core('cleanup.purge', { runId, routeId: spare.id, fingerprint: purge.fingerprint })
  assert.ok(purged.routes[2].purgedAt)
  assert.equal(git('rev-parse', 'refs/heads/' + spare.branch).toString(), preservedCommit)
  await assert.rejects(readFile(join(recycledTree, 'result.txt')), { code: 'ENOENT' })
  const historical = await core('restore', { runId, routeId: spare.id, resultId: spareResult.id })
  assert.equal(historical.phase, 'ready', JSON.stringify(historical))
  assert.equal(await readFile(join(historical.routes[0].cwd, 'result.txt'), 'utf8'), 'spare\n')
  assert.notEqual(historical.routes[0].sessionId, spare.sessionId)
  assert.equal(await readFile(join(cwd, 'result.txt'), 'utf8'), 'approved\n')
  assert.equal(await readFile(join(manual.path, 'README.md'), 'utf8'), 'original\n')

  const mergeTarget = join(home, 'destination')
  git('worktree', 'add', '-qb', 'merge-destination', mergeTarget)
  const mergeWorkbench = await core('standalone.open', {cwd: mergeTarget, clientRequestId: 'pi-merge-continuation',
    nativeWorkbench: true, requireGitChoice: true, layout: 'dual'})
  const mergeRunId = mergeWorkbench.id
  const readMergeRun = () => core('get', {runId: mergeRunId})
  const mergeReady = await waitFor(readMergeRun, value => value.phase === 'ready')
  const selectedWindow = mergeReady.routes[1]
  await core('layout.model.select', {sessionId: selectedWindow.sessionId, selection: model})
  await core('followup', {runId: mergeRunId, routeIds: [selectedWindow.id], clientRequestId: 'before-merge', text: '请写入文件'})
  const [write] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
  await api('api/approval/decide', {id: write.id, approved: true})
  const written = await waitFor(readMergeRun, value => value.routes[1].result?.status === 'completed')
  await commitFiles(mergeRunId, selectedWindow, ['result.txt'], 'Ready to merge')
  const integration = {runId: mergeRunId, routeIds: [selectedWindow.id], continuationResultId: written.routes[1].result.id}
  const mergePreview = await core('git.integration.preview', integration)
  assert.equal(mergePreview.canApply, true, mergePreview.reason)
  const submitted = providerRequests
  const merge = await core('git.integration.apply', {...integration, fingerprint: mergePreview.fingerprint})
  assert.ok(merge.applied, merge.reason)
  assert.equal(merge.receipt.continuationSource.resultId, integration.continuationResultId)
  const continued = await core('git.integration.continue', {runId: mergeRunId, integrationId: merge.receipt.id})
  assert.equal(providerRequests, submitted)
  assert.equal(continued.routeId, selectedWindow.id)
  const resumed = continued.run.routes[1]
  assert.equal(resumed.cwd, mergeTarget)
  assert.equal(resumed.branch, 'merge-destination')
  assert.equal(continued.sessionId, resumed.sessionId)
  assert.notEqual(resumed.sessionId, selectedWindow.sessionId)
  const transcript = await api('api/session/get', {sessionId: resumed.sessionId})
  assert.match(JSON.stringify(transcript.events), /请写入文件/)
  assert.equal(git('-C', mergeTarget, 'rev-parse', 'HEAD').toString().trim(), merge.target.head)
  await core('followup', {runId: mergeRunId, routeIds: [resumed.id], clientRequestId: 'after-merge', text: '用命令生成另一结果'})
  const [runCommand] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
  assert.equal(runCommand.sessionId, resumed.sessionId)
  assert.equal(runCommand.cwd, mergeTarget)
  await api('api/approval/decide', {id: runCommand.id, approved: true})
  await waitFor(readMergeRun, value => value.routes[1].result?.status === 'completed')
  assert.equal(await readFile(join(mergeTarget, 'result.txt'), 'utf8'), 'spare\n')
  assert.equal(await readFile(join(selectedWindow.cwd, 'result.txt'), 'utf8'), 'approved\n')
  const originalBranch = git('rev-parse', 'refs/heads/' + selectedWindow.branch).toString()
  const cleanedMerge = await core('git.integration.cleanup', {runId: mergeRunId, integrationId: merge.receipt.id})
  assert.deepEqual(cleanedMerge, {removed: [selectedWindow.id], kept: []})
  await assert.rejects(readFile(join(selectedWindow.cwd, 'result.txt')), {code: 'ENOENT'})
  assert.equal(git('rev-parse', 'refs/heads/' + selectedWindow.branch).toString(), originalBranch)
  assert.match(JSON.stringify((await api('api/session/get', {sessionId: selectedWindow.sessionId})).events), /请写入文件/)

  const beforeSwitch = providerRequests
  const changed = await core('worktree.set', {runId: mergeRunId, routeId: resumed.id,
    workspace: {mode: 'create', branch: 'continue-work', baseRef: 'merge-destination'}})
  const moved = changed.routes.find(route => route.id === resumed.id)
  assert.equal(providerRequests, beforeSwitch)
  assert.notEqual(moved.sessionId, resumed.sessionId)
  assert.equal(changed.selection.sessionId, moved.sessionId)
  assert.match(JSON.stringify((await api('api/session/get', {sessionId: moved.sessionId})).events), /用命令生成另一结果/)
  await core('followup', {runId: mergeRunId, routeIds: [moved.id], clientRequestId: 'after-worktree-switch', text: '请写入文件'})
  const [writeInMovedTree] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
  assert.equal(writeInMovedTree.sessionId, moved.sessionId)
  assert.equal(writeInMovedTree.cwd, moved.repoRoot)
  await api('api/approval/decide', {id: writeInMovedTree.id, approved: true})
  await waitFor(readMergeRun, run => run.routes.find(route => route.id === moved.id)?.result?.status === 'completed')
  assert.equal(await readFile(join(moved.cwd, 'result.txt'), 'utf8'), 'approved\n')
  assert.equal(await readFile(join(mergeTarget, 'result.txt'), 'utf8'), 'spare\n')

  // Independently approve two model edits, commit each through the user surface,
  // integrate both sources in one operation and execute their combined tests on the target.
  const modulesTarget = join(home, 'modules-target')
  git('worktree', 'add', '-qb', 'modules-target', modulesTarget)
  const modules = await core('standalone.open', {cwd: modulesTarget, clientRequestId: 'pi-module-delivery',
    nativeWorkbench: true, requireGitChoice: true, layout: 'triple'})
  const readModules = () => core('get', {runId: modules.id})
  const readyModules = await waitFor(readModules, value => value.phase === 'ready')
  const candidates = readyModules.routes.filter(route => route.allocatedWorktree?.linked?.ready).slice(0, 2)
  assert.equal(candidates.length, 2)
  const commits = []
  for (const [index, route] of candidates.entries()) {
    await core('layout.model.select', {sessionId: route.sessionId, selection: model})
    await core('followup', {runId: modules.id, routeIds: [route.id], clientRequestId: 'module-' + index,
      text: index ? '补充模块测试' : '请写入文件'})
    const [approval] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
    assert.equal(approval.sessionId, route.sessionId)
    await api('api/approval/decide', {id: approval.id, approved: true})
    await waitFor(readModules, run => run.routes.find(item => item.id === route.id)?.result?.status === 'completed')
    commits.push(await commitFiles(modules.id, route, [index ? 'module.test.mjs' : 'result.txt'], 'Deliver module ' + index))
  }
  const {sessionId: targetSession} = await api('api/session/create', {cwd: modulesTarget})
  await api('api/session/model', {sessionId: targetSession, selection: model})
  const delivery = {runId: modules.id, routeIds: candidates.map(route => route.id)}
  const combined = await core('git.integration.preview', delivery)
  assert.equal(combined.canApply, true, combined.reason)
  const delivered = await core('git.integration.apply', {...delivery, fingerprint: combined.fingerprint})
  assert.ok(delivered.applied, JSON.stringify(delivered))
  for (const {head} of commits) git('-C', modulesTarget, 'merge-base', '--is-ancestor', head, 'HEAD')
  assert.equal(delivered.receipt.targetSessionId, targetSession)
  const receipt = () => readModules().then(run => run.integrations.find(record => record.id === delivered.receipt.id))
  const retest = () => api('api/session/send', {sessionId: targetSession, text: '复测组合'})
  await core('followup', {runId: modules.id, routeIds: [candidates[0].id], clientRequestId: 'wrong-checkout-retest',
    text: '复测组合'})
  const [otherTest] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
  assert.equal(otherTest.cwd, candidates[0].cwd)
  await api('api/approval/decide', {id: otherTest.id, approved: true})
  await waitFor(() => api('api/session/get', {sessionId: candidates[0].sessionId}), value => value.status === 'idle' &&
    JSON.stringify(value.events).includes('pass 1'))
  const wrongCheckout = await receipt()
  assert.equal(wrongCheckout.verification.status, 'pending')
  assert.equal(wrongCheckout.verification.evidence, undefined)
  await writeFile(modeFile, 'hold')
  await retest()
  await waitFor(() => readFile(startedFile, 'utf8').catch(() => undefined), value => value === 'started')
  git('-C', modulesTarget, 'switch', '-qc', 'during-retest')
  git('-C', modulesTarget, 'switch', '-q', 'modules-target')
  await rm(modeFile)
  const interrupted = await waitFor(receipt, record => record.verification?.evidence?.provenance?.exitCode === 0)
  assert.equal(interrupted.verification.status, 'pending')
  assert.equal(interrupted.verification.evidence.provenance.checkout, undefined)
  await writeFile(modeFile, 'fail')
  await retest()
  const failed = await waitFor(receipt, record => record.verification?.status === 'failed')
  assert.equal(failed.verification.evidence.provenance.exitCode, 1)
  assert.equal(failed.verification.evidence.provenance.checkout.head, delivered.target.head)
  await rm(modeFile)
  await retest()
  const verified = await waitFor(receipt, record => record.verification?.status === 'passed')
  assert.equal(verified.verification.command, 'node --test')
  assert.equal(verified.verification.evidence.provenance.exitCode, 0)
  assert.equal(verified.verification.evidence.provenance.checkout.head, delivered.target.head)
  assert.equal(verified.verification.evidence.provenance.checkout.root, modulesTarget)
  assert.match(verified.verification.evidence.output, /pass 2/)
  assert.match(verified.verification.evidence.output, /fail 0/)
  git('-C', modulesTarget, 'commit', '--allow-empty', '-qm', 'Advance the target')
  const staleReceipt = await waitFor(receipt, record => record.targetChanged === true)
  assert.equal(staleReceipt.verification.evidence.provenance.checkout.head, delivered.target.head)
  assert.notEqual(staleReceipt.verification.evidence.provenance.checkout.head, git('-C', modulesTarget, 'rev-parse', 'HEAD').toString().trim())

  const endTarget = join(home, 'end-target')
  git('worktree', 'add', '-qb', 'end-test', endTarget)
  const endRun = await core('standalone.open', {cwd: endTarget, clientRequestId: 'pi-end-cleanup',
    nativeWorkbench: true, requireGitChoice: true, layout: 'dual'})
  const readyEnd = await waitFor(() => core('get', {runId: endRun.id}), run => run.phase === 'ready')
  const window = readyEnd.routes[1]
  const {items} = await core('dismiss.preview', {runId: endRun.id})
  const removable = items.find(item => item.routeId === window.id)
  assert.equal(removable.canRemove, true, removable.reason)
  await core('dismiss', {runId: endRun.id})
  const ended = await core('dismiss.cleanup', {runId: endRun.id,
    items: [{routeId: window.id, fingerprint: removable.fingerprint}]})
  assert.equal(ended.results[0].directoryRemoved, true, JSON.stringify(ended))
  await assert.rejects(readFile(join(window.cwd, 'README.md')), {code: 'ENOENT'})
  assert.ok((await core('worktree.released')).some(session => session.sessionIds.includes(window.sessionId)))
  await core('worktree.resume', {runId: endRun.id, routeId: window.id})
  assert.equal(await readFile(join(window.cwd, 'README.md'), 'utf8'), 'original\n')

  await api('api/session/send', {sessionId: selectedWindow.sessionId, text: '接着处理原工作树'})
  const [continuedWrite] = await waitFor(() => api('api/approval/list'), rows => rows.length === 1)
  assert.equal(continuedWrite.sessionId, selectedWindow.sessionId)
  assert.equal(continuedWrite.cwd, selectedWindow.repoRoot)
  assert.equal(await readFile(join(selectedWindow.cwd, 'result.txt'), 'utf8'), 'approved\n')
  await api('api/approval/decide', {id: continuedWrite.id, approved: false})
  await waitFor(() => api('api/session/get', {sessionId: selectedWindow.sessionId}), result => result.status === 'idle')
})

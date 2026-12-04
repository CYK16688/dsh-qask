import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fixtureRoot, testWithWorkbenchData as test } from './fixtures/workbench-data.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { ComparisonService } from '../lib/comparison.js'
import { createComparisonNative } from '../lib/comparison-native.js'
import { mergeTestExecution } from '../lib/merge-test-execution.js'
import { validateComparisonModel } from '../lib/model-catalog.js'
import { ComparisonStore } from '../lib/comparison-store.js'
import { comparisonAdoptionEligibility } from '../lib/comparison-types.js'
import { dshWorkbenchAdoption } from '../lib/workbench-adoption.js'
import { captureComparisonSnapshot, comparisonStorageRoot, inspectSnapshotSource, materializeComparisonSnapshot, readComparisonSnapshot } from '../lib/comparison-snapshot.js'

const dshWorkbenchOptions = { directWorktreeCleanupOnly: true, adoption: dshWorkbenchAdoption }
const modelA = { provider: 'local-provider', model: 'model-a' }
const modelB = { provider: 'local-provider', model: 'model-b' }
const slots = [
  { title: '路线 A', model: modelA, instruction: '最小改动' },
  { title: '路线 B', model: modelB, instruction: '检查根因' },
]
const question = '修复输入边界并核对现有约束'
const sourceId = 'session-source'
const blocks = (text) => [{ type: 'text', text }]
const badState = (error) => error.code === 'bad-state'

function append(session, type, data) {
  const event = { type, data, seq: session.events.length }
  session.events.push(event)
  return event
}

function begin(session, text, requestId) {
  const turn = ++session.turn
  const start = append(session, 'turn/start', { turn })
  append(session, 'user/message', {
    turn, message: { content: blocks(text), source: { kind: 'user', rpcId: requestId } },
  })
  return start
}

function end(session, reply, reason = 'completed', model = 'native-model') {
  append(session, 'assistant/message', {
    turn: session.turn, message: { content: blocks(reply), source: { kind: 'assistant', model } },
  })
  return append(session, 'turn/end', { turn: session.turn, reason: { kind: reason } })
}

function toolCall(session, callId, name = 'start_comparison') {
  return append(session, 'tool/call', { turn: session.turn, step: 1, name, callId })
}

function toolResult(session, callId, content, isError = false) {
  const event = append(session, 'tool/result', {
    turn: session.turn, step: 1,
    message: { source: { kind: 'tool', callId }, toolCallId: callId, isError, content: blocks(content) },
  })
  event.surfaceOp = 'append'
}

function fakeNative(cwd) {
  const source = { cwd, turn: 0, events: [], queue: [] }
  append(source, 'session/header', { cwd })
  begin(source, 'Prior question')
  end(source, 'Prior completed work')
  const sessions = new Map([[sourceId, source]])
  const createAttempts = []
  const deliveries = []
  const contextRecords = []
  const adoptionSessionRemovals = []
  const writableChecks = []
  const failCreate = new Set()
  const beforeCreate = new Map()
  const admission = new Map()
  const capabilities = { plan: true, trial: true }
  const session = (id) => {
    const value = sessions.get(id)
    if (!value) throw new Error('Unknown fixture session: ' + id)
    return value
  }
  const activeTurn = (value) => {
    const lastStart = value.events.findLast((event) => event.type === 'turn/start')
    const lastEnd = value.events.findLast((event) => event.type === 'turn/end')
    return lastStart && (!lastEnd || lastStart.seq > lastEnd.seq) ? lastStart.seq : null
  }

  const native = {
    capabilities: () => capabilities,
    canCreateWorkbench: () => true,
    async observe(id) {
      const value = session(id)
      return {
        sessionId: id, cwd: value.cwd, model: value.model ?? modelA,
        permissionMode: value.permissionMode, origin:value.origin,status:value.status, children:structuredClone(value.children??[]),childrenKnown:value.childrenKnown??true,
        childSettlements:structuredClone(value.childSettlements??[]),
        events: structuredClone(value.events), queued: value.queue.length > 0,
        activeTurnStartSeq: activeTurn(value),
        latestCompletedSeq: value.events.findLast((event) => event.type === 'turn/end' && event.data.reason.kind === 'completed')?.seq ?? null,
      }
    },
    async readEvents(id) { return structuredClone(session(id).events) },
    async readOwnEvents(id) { const value=session(id);return structuredClone(value.events.slice(value.inheritedEventCount??0)) },
    async readDurableEvents(id) { return structuredClone(session(id).events) },
    async getAgent(id) { return session(id) },
    async sessionExists(id) { return sessions.has(id) },
    async readSelectedModel(id, nativeSource) { return session(id).model ?? (nativeSource ? modelA : undefined) },
    async readManagedModelSelection(id) { return {managed: true, model: session(id).model} },
    async selectTaskModel(id, selection) {
      if (![modelA.model, modelB.model].includes(selection?.model)) throw new Error('Fixture model unavailable')
      const value = session(id)
      value.model = selection
      append(value, 'model/selection', selection)
      return {selected: selection}
    },
    async readLayoutModelSelection(id) { return session(id).layoutSelection },
    async selectLayoutModel(id, selection) {
      const value = session(id)
      value.model = selection
      const event = append(value, 'model/selection', selection)
      value.layoutSelection = { model: selection, seq: event.seq, time: Date.now() }
      return { selected: selection }
    },
    async createCandidate(input) {
      createAttempts.push(input)
      await beforeCreate.get(input.title)?.(input)
      if (failCreate.delete(input.title)) throw new Error('Fixture directory refused')
      if (!sessions.has(input.sessionId)) {
        const events = input.standalone && !input.implementationContinuation && !input.mergeContinuation && !input.workspaceContinuation
          ? [] : session(input.sourceSessionId).events.slice(0, input.atSeq + 1)
        const lastTurn = events.findLast((event) => event.type === 'turn/end')
        sessions.set(input.sessionId, { cwd: input.cwd, model: input.model, title: input.title, turn: lastTurn?.data.turn ?? 0,
          events: structuredClone(events), queue: [] })
      }
      return { sessionId: input.sessionId }
    },
    async deliver(input) {
      deliveries.push(input)
      const value = session(input.sessionId)
      const outcome = admission.get(value.title)
      if (outcome === 'timeout') return { status: 'timeout' }
      if (outcome === 'error') throw new Error('Fixture response disconnected after admission')
      const id = 'msg-' + input.requestId
      const occurrence = { id, content: blocks(input.text), source: { kind: 'user', rpcId: input.requestId } }
      append(value, 'agent/inbox/spliced', { target: 'next-turn', start: value.queue.length, removedCount: 0, inserted: [occurrence] })
      value.queue.push(occurrence)
      return { status: 'queued', occurrenceId: id }
    },
    async recordAdoptionContext(input) {
      contextRecords.push(input)
      const value = session(input.sessionId)
      assert.equal(value.cwd, input.cwd)
      if (value.queue.some(item => item.source.rpcId === input.requestId)) await this.cancelQueued(input.sessionId, input.requestId)
      const existing = value.events.find(event => event.type === 'plugin:dsh-multipane/adoption-context' &&
        event.data.requestId === input.requestId)
      const event = existing ?? append(value, 'plugin:dsh-multipane/adoption-context', {
        version: 1, requestId: input.requestId, text: input.text, cwd: input.cwd,
      })
      event.ignorable = true
      return {status: 'recorded', seq: event.seq}
    },
    async cancelQueued(id, requestId) {
      const value = session(id)
      const index = value.queue.findIndex((item) => item.source.rpcId === requestId)
      if (index === -1) return false
      value.queue.splice(index, 1)
      append(value, 'agent/inbox/spliced', { target: 'next-turn', start: index, removedCount: 1, inserted: [], outcome: 'canceled' })
      return true
    },
    async assertRouteWritable(id, path, root) { writableChecks.push({id, path, root}) },
    async readSessionReferences(path) {
      return [...sessions].filter(([,s])=>s.cwd===path || s.cwd.startsWith(path+'/')).map(([sessionId,s])=>({sessionId,archived:Boolean(s.archived)}))
    },
    async readActiveWorktreeReferences(path) {
      return [...sessions].filter(([, value]) => (value.cwd === path || value.cwd.startsWith(path + '/')) &&
        (activeTurn(value) !== null || value.queue.length > 0)).map(([sessionId]) => sessionId)
    },
    async canDeleteWorktreeBranch(path) {
      return ![...sessions.values()].some(value => value.cwd === path || value.cwd.startsWith(path + '/'))
    },
    async worktreeDirectoriesWithoutSessionReferences(paths) {
      return paths.filter(path => ![...sessions.values()].some(value => value.cwd === path || value.cwd.startsWith(path + '/')))
    },
    sessionCwd(id) { return session(id).cwd },
    idOf(agent) {
      if (typeof agent === 'string') return agent
      const header = agent?.session?.header?.id ?? agent?.header?.id ?? agent?.id
      if (header) return header
      for (const [id, value] of sessions) if (value === agent) return id
      return undefined
    },
    async setWorkingDirectory(id, directory) {
      const value = session(id)
      value.cwd = directory
      append(value, 'session/working-directory', { cwd: directory })
      return directory
    },
    async readCandidateArchiveTree({sessionId}) { return {sessionIds:[sessionId,...(session(sessionId).children??[]).map(child=>child.sessionId)]} },
    async archiveCandidate(input) {
      const {sessionIds}=await this.readCandidateArchiveTree(input)
      const archivedSessionIds=sessionIds.filter(id=>!session(id).archived)
      for(const id of archivedSessionIds) session(id).archived=true
      return {archivedSessionIds}
    },
    async unarchiveCandidate({sessionId,sessionIds}) { for(const id of sessionIds??[sessionId]) session(id).archived=false },
    async previewAdoptionSessions(input) {
      const {sessionIds} = await this.readCandidateArchiveTree(input)
      return sessionIds.slice().reverse().filter(id => sessions.has(id)).map(id => ({sessionId: id, title: session(id).title ?? id,
        revision: createHash('sha256').update(JSON.stringify(session(id).events)).digest('hex')}))
    },
    async removeAdoptionSession({sessionId, revision}) {
      const value = sessions.get(sessionId)
      if (!value) return
      assert.equal(createHash('sha256').update(JSON.stringify(value.events)).digest('hex'), revision, 'the approved session content cannot drift')
      assert.equal(value.queue.length, 0)
      assert.equal(value.children?.some(child => child.active) ?? false, false)
      adoptionSessionRemovals.push(sessionId)
      sessions.delete(sessionId)
    },
  }

  function complete(id, requestId, reply, { reason, testCommand } = {}) {
    const value = session(id)
    const pending = value.queue.findIndex((item) => item.source.rpcId === requestId)
    const delivered = deliveries.find((entry) => entry.requestId === requestId)
    assert.ok(delivered)
    if (pending !== -1) {
      value.queue.splice(pending, 1)
      append(value, 'agent/inbox/spliced', { target: 'next-turn', start: pending, removedCount: 1, inserted: [] })
    }
    begin(value, delivered.text, requestId)
    if (testCommand) {
      const turn = value.turn
      append(value, 'tool/call', { turn, name: 'bash', callId: 'test-command', arguments: { command: testCommand } })
      append(value, 'tool/result', { turn, meta: { exitCode: 0 },
        message: { source: { kind: 'tool', callId: 'test-command' }, content: blocks('all tests passed'), isError: false } })
    }
    return end(value, reply, reason, (value.model ?? modelA).model)
  }

  return { source, native, session, sessions, createAttempts, deliveries, contextRecords, adoptionSessionRemovals, failCreate, beforeCreate, admission, capabilities, writableChecks, complete }
}

async function fixture(t) {
  const root = fixtureRoot(t)
  const cwd = join(root, 'repository')
  await mkdir(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).toString().trim()
  git('init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  git('add', 'README.md')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Initial fixture')
  await writeFile(join(cwd, 'README.md'), 'common uncommitted work\n')
  const fake = fakeNative(cwd)
  const options = {
    native: fake.native,
    async validateModel(model) { assert.ok([modelA.model, modelB.model].includes(model.model)) },
    async models() { return [modelA, modelB] },
  }
  // The plugin's ComparisonService is the DSH adapter: it builds its own host from ctx services. Worktree switching goes
  // through ctx.get('workingDirectory').set(agent, cwd); back it with the fake sessions.
  const workingDirectory = {
    get: (agent) => { const id = fake.native.idOf(agent); return id ? fake.native.sessionCwd(id) : undefined },
    set: (agent, cwd) => fake.native.setWorkingDirectory(fake.native.idOf(agent), cwd),
  }
  const host = { get: (name) => name === 'workingDirectory' ? workingDirectory : undefined, workingDirectory }
  const service = new ComparisonService(host, options)
  // Cover the direct launch path by default. Confirmation has its own tests.
  await service.saveSettings({ ...await service.settings(), agentAutoLayout: 'direct' })
  const input = { sourceSessionId: sourceId, question, mode: 'trial', slots, testCommand: 'npm test', startFrom: 'latest-completed' }
  return { root, cwd, fake, service, input, git, options }
}

async function settledStart(service, input) {
  const started = await service.start(input)
  return service.get(started.id)
}

test('DSH rejects temporary source and checkout locations before recording a launch or allocating Git worktrees', async t => {
  const {cwd, root, git, fake, service} = await fixture(t)
  fake.native.worktreeLocationError = createComparisonNative({}).worktreeLocationError
  const safe = await realpath(await mkdtemp(join(homedir(), '.qask-workbench-path-test-')))
  t.after(() => rm(safe, {recursive: true, force: true}))
  const project = join(safe, 'project')
  git('clone', '--quiet', '--no-hardlinks', '--', cwd, project)
  const launch = {clientRequestId: 'retry-path', nativeWorkbench: true, requireGitChoice: true, layout: 'dual'}
  const task = {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId, question: '', clientRequestId: 'retry-task-path'}
  const beforeTrees = git('worktree', 'list', '--porcelain')
  const beforeBranches = git('branch', '--list')
  const reason = (await service.prepareStandalone(cwd, undefined, true, true)).worktreeError
  assert.match(reason, /来源项目.*临时目录/)
  assert.equal((await service.prepare(sourceId, true)).worktreeError, reason)
  await assert.rejects(service.openStandalone({...launch, cwd}), {code: 'worktree-location', message: reason})
  await assert.rejects(service.start(task), {code: 'worktree-location', message: reason})
  assert.equal(git('worktree', 'list', '--porcelain'), beforeTrees)
  assert.equal(git('branch', '--list'), beforeBranches)

  fake.source.cwd = project
  const beforeSafeTrees = git('-C', project, 'worktree', 'list', '--porcelain')
  const beforeSafeBranches = git('-C', project, 'branch', '--list')
  const destinationError = (await service.prepareStandalone(project, undefined, true, true)).worktreeError
  assert.match(destinationError, /工作树位置.*临时目录/, 'the managed worktrees are under the temporary DSH profile')
  await assert.rejects(service.openStandalone({...launch, cwd: project}), {code: 'worktree-location', message: destinationError})
  await assert.rejects(service.start(task), {code: 'worktree-location', message: destinationError})
  assert.equal(git('-C', project, 'worktree', 'list', '--porcelain'), beforeSafeTrees)
  assert.equal(git('-C', project, 'branch', '--list'), beforeSafeBranches)
  assert.deepEqual((await service.store.readMetadata()).runs, [])
  assert.deepEqual(fake.createAttempts, [])
  assert.equal(fake.sessions.size, 1)
  await assert.rejects(lstat(join(service.store.directory, 'worktrees')), {code: 'ENOENT'})

  const wrapper = join(safe, 'alias')
  await symlink(root, wrapper, 'dir')
  assert.equal(fake.native.worktreeLocationError(join(wrapper, 'not-created'), project), destinationError)
  const settings = await service.settings()
  await assert.rejects(service.checkWorktreeDirectory(wrapper), {code: 'worktree-location', message: destinationError})
  await assert.rejects(service.saveSettings({...settings, worktree: {...settings.worktree, location: 'custom', directory: wrapper}}),
    {code: 'worktree-location', message: destinationError})
  await service.store.update(db => { db.settings.worktree = {...settings.worktree, location: 'custom', directory: root} })
  const legacy = await service.settings()
  assert.equal((await service.saveSettings({...legacy, collapseUnselected: false})).worktree.directory, root)
  await assert.rejects(service.openStandalone({...launch, cwd: project}), {code: 'worktree-location', message: destinationError})
  await service.saveSettings({...settings, worktree: {...settings.worktree, location: 'adjacent'}})
  const observe = fake.native.observe
  fake.native.observe = async id => ({...await observe(id), initialCwd: cwd})
  assert.equal((await service.prepare(sourceId, true)).worktreeError, reason)
  await assert.rejects(service.start(task), {code: 'worktree-location', message: reason})
  fake.native.observe = observe
  assert.equal((await service.prepare(sourceId, true)).worktreeError, undefined)
  assert.equal((await service.prepareStandalone(project, undefined, true, true)).worktreeError, undefined)
  const opened = await service.get((await service.openStandalone({...launch, cwd: project})).id)
  assert.ok(opened.routes.every(route => route.phase === 'idle' && route.allocatedWorktree?.linked?.ready))
  const resumed = await settledStart(service, task)
  assert.ok(resumed.routes.some(route => route.phase === 'idle' && route.allocatedWorktree?.linked?.ready))
})

test('window commits bind reviewed content to an owned branch and preserve unrelated index and working changes', async t => {
  const {cwd, git, service} = await fixture(t)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'qask@example.invalid')
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'commit-review', cwd, layout: 'dual'})).id)
  const route = run.routes.find(item => item.allocatedWorktree?.linked?.ready)
  const root = route.repoRoot
  const inWindow = (...args) => git('-C', root, ...args)
  const write = (name, content) => writeFile(join(root, name), content)
  await write('README.md', 'staged version\n')
  await write('other.txt', 'unrelated staged file\n')
  inWindow('add', 'README.md', 'other.txt')
  await write('README.md', 'later working version\n')
  await write('-draft', 'draft\n')
  await write('loose', 'keep untracked\n')
  await write('.gitignore', 'ignored\n')
  await write('ignored', 'never include\n')
  const preview = () => service.previewCandidateCommit(run.id, route.id)
  const before = await preview()
  assert.deepEqual(before.files.find(entry => entry.path === 'README.md'), {path: 'README.md', staged: true, deleted: false})
  assert.ok(!before.files.some(entry => entry.path === 'ignored'))
  const commit = (fingerprint, paths) => service.commitCandidateFiles(run.id, route.id, fingerprint, paths, 'Selected files')
  await assert.rejects(commit(before.fingerprint, ['ignored']), {code: 'bad-request'})
  await write('-draft', 'newer draft\n')
  await assert.rejects(commit(before.fingerprint, ['-draft']), {code: 'stale-preview'})
  assert.equal(inWindow('rev-parse', 'HEAD'), before.head)
  const refreshed = await preview()
  const paths = ['-draft', 'README.md']
  const applied = await commit(refreshed.fingerprint, paths)
  assert.equal(applied.branch, route.branch)
  assert.deepEqual(await commit(refreshed.fingerprint, paths), applied)
  assert.equal(inWindow('show', 'HEAD:README.md'), 'staged version')
  assert.equal(inWindow('show', 'HEAD:-draft'), 'newer draft')
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'later working version\n')
  assert.equal(inWindow('diff', '--cached', '--name-only'), 'other.txt')
  assert.deepEqual(inWindow('ls-files', '--others', '--exclude-standard').split('\n'), ['.gitignore', 'loose'])
  assert.equal(git('status', '--porcelain'), 'M README.md')

  // A deletion and an untracked replacement can coexist at one filename.
  inWindow('rm', '--cached', '--', 'README.md')
  const deletion = await preview()
  assert.deepEqual(deletion.files.filter(entry => entry.path === 'README.md'), [{path: 'README.md', staged: true, deleted: true}])
  await commit(deletion.fingerprint, ['README.md'])
  assert.equal(inWindow('ls-tree', '--name-only', 'HEAD', '--', 'README.md'), '')
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'later working version\n')
  assert.equal(inWindow('diff', '--cached', '--name-only'), 'other.txt')
})

async function completePlan(service, fake, runId, route, requestId, reply) {
  const sent = await service.followup(runId, {clientRequestId: requestId, routeIds: [route.id], text: requestId})
  const dispatch = sent.routes.find(candidate => candidate.id === route.id).dispatches.at(-1)
  fake.complete(route.sessionId, dispatch.requestId, reply)
  return (await service.get(runId)).routes.find(candidate => candidate.id === route.id).result
}

async function recordMergeTest(source, cwd, callId, {exitCode = 0, workdir = cwd, witness = true, during} = {}) {
  begin(source, 'Verify the target', 'verify-' + callId)
  const turn = source.turn
  const args = {command: 'npm test', workdir}
  append(source, 'tool/call', {turn, name: 'bash', callId, arguments: args})
  const wrap = mergeTestExecution(async () => witness, async (_session, type, data) => append(source, type, data))
  await wrap({name: 'bash', arguments: args, callId, agent: {session: {header: {id: sourceId}},
    ctx: {get: () => ({get: () => cwd})}}}, async () => {
    await during?.()
    return {isError: false, value: {kind: 'foreground', cwd: workdir, exitCode}}
  })
  append(source, 'tool/result', {turn, meta: {exitCode, cwd: workdir},
    message: {source: {kind: 'tool', callId}, toolCallId: callId, content: blocks('Test output')}}).surfaceOp = 'append'
  end(source, 'Verification finished')
}

async function seedLegacyMerge(service, fake, git, runId, routeId, {targetCwd, targetBranch, targetSessionId, continueInTarget}) {
  // Exercise receipts that were saved before all new merges moved to integration.
  const run = await service.get(runId)
  const route = run.routes.find(item => item.id === routeId)
  const version = await inspectSnapshotSource(route.cwd, {includeUntracked: 'all'})
  git('-C', targetCwd, 'merge', '--ff-only', version.head)
  const at = new Date().toISOString()
  const source = {cwd: route.cwd, branch: route.branch, head: version.head}
  const record = {
    id: 'legacy-' + runId, routeId, resultId: run.selection.resultId, decisionId: run.selection.decisionId,
    fingerprint: 'legacy-fingerprint', status: 'applied', startedAt: at, appliedAt: at, source,
    target: {cwd: targetCwd, branch: targetBranch, head: version.head}, targetSessionId,
    ...(continueInTarget && {continueInTarget: true,
      continuationSource: {...source, routeId, sessionId: route.sessionId, attempt: route.attempt}}),
    verification: {status: 'pending', command: run.testCommand,
      sourceAtSeq: targetSessionId ? (fake.session(targetSessionId).events.at(-1)?.seq ?? -1) : -1,
      version: {head: version.head, contentFingerprint: version.contentFingerprint}},
  }
  await service.store.update(db => { db.runs.find(item => item.id === runId).merges = [record] })
  return record
}

async function integrationFixture(t, requestId) {
  const fixtureState = await fixture(t)
  const {cwd, fake, service, git} = fixtureState
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: requestId, testCommand: 'npm test'})
  assert.equal(run.phase, 'ready', run.error ?? run.waitReason)
  const route = run.routes[1]
  fake.session(route.sessionId).model = modelB
  const sent = await service.followup(run.id, {clientRequestId: requestId + '-implementation', routeIds: [route.id], text: 'Implement the fix'})
  await writeFile(join(route.cwd, 'README.md'), 'candidate change\n')
  git('-C', route.cwd, 'add', 'README.md')
  git('-C', route.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Candidate implementation')
  fake.complete(route.sessionId, sent.routes[1].dispatches.at(-1).requestId, 'Candidate ready')
  await service.select(run.id, route.id, (await service.get(run.id)).routes[1].result.id)
  const preview = await service.previewIntegration(run.id, [route.id])
  assert.equal(preview.canApply, true, preview.reason)
  const targetTest = callId => recordMergeTest(fake.source, cwd, callId)
  return {...fixtureState, run, route, preview, targetTest}
}

test('saved workbench groups retain original members and layout while names can change', async (t) => {
  const { cwd, fake, service, options } = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'grouped', cwd, layout: 'dual'})
  const standalone = await service.get(opened.id)
  begin(fake.session(standalone.routes[0].sessionId), 'A real standalone conversation', 'standalone-message')
  await service.get(standalone.id)
  append(fake.source, 'session/title', {title: '主会话标题'})
  const taskDraft = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '', clientRequestId: 'grouped-task'})
  assert.deepEqual((await service.workbenches(cwd)).map(group => group.id), [standalone.id])
  begin(fake.source, 'A new question in the mainline window', 'mainline-message')
  assert.deepEqual((await service.workbenches(cwd)).map(group => group.id), [standalone.id])
  const task = await service.get(taskDraft.id, true)
  assert.equal(task.workbenchName, '主会话标题')
  await service.store.update(db => {
    db.runs.push({...task, id: 'legacy-task', entry: undefined, nativeWorkbench: undefined, workbenchName: undefined,
      createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', question: '旧工作台标题\n旧问题的其余内容',
      mainline: {sessionId: sourceId, title: '原主线', cwd, phase: 'completed', children: [], childrenKnown: true}})
  })
  const statePath = join(service.store.directory, 'state.json')
  const beforeListing = await readFile(statePath)
  const groups = await service.workbenches(cwd)
  assert.deepEqual(await readFile(statePath), beforeListing, 'older records need no migration to appear')
  assert.deepEqual(groups.map(group => group.id), [task.id, standalone.id, 'legacy-task'])
  const [nativeGroup, dualGroup, legacyGroup] = groups
  assert.equal(nativeGroup.title, '主会话标题')
  assert.equal(nativeGroup.generatedTitle, undefined)
  assert.equal(nativeGroup.hasConversation, true)
  assert.equal(nativeGroup.members[0].createdByWorkbench, undefined)
  assert.ok(nativeGroup.members.slice(1).every(member => member.createdByWorkbench))
  assert.equal(dualGroup.title, '2 窗口工作台')
  assert.equal(dualGroup.generatedTitle, true)
  assert.ok(dualGroup.members.every(member => member.generatedTitle === true))
  assert.ok(dualGroup.members.every(member => member.createdByWorkbench))
  assert.equal(dualGroup.layout, 'dual')
  assert.equal(dualGroup.hasConversation, true)
  assert.equal(legacyGroup.title, '旧工作台标题')
  assert.equal(legacyGroup.entry, 'task')
  assert.deepEqual(legacyGroup.members.map(member => member.sessionId), task.routes.map(route => route.sessionId))
  const childId = standalone.routes[1].sessionId
  assert.deepEqual((await service.workbenches(undefined, childId)).map(group => group.id), [standalone.id])
  assert.deepEqual(await service.workbenches(join(cwd, 'other-project'), childId), [])
  assert.deepEqual(await service.workbenches(cwd, standalone.sourceSessionId), [], 'a standalone source marker is not a native member')

  const renamed = await service.renameWorkbench(standalone.id, '  窗口 1  ')
  assert.equal(renamed.title, '窗口 1')
  assert.equal(renamed.generatedTitle, undefined)
  assert.deepEqual(renamed.members, dualGroup.members)
  assert.equal(renamed.layout, dualGroup.layout)
  const reopened = new ComparisonService({workspaceRegistry: {archivedSessionIds: [childId]}}, options)
  const [saved] = await reopened.workbenches(cwd, childId)
  assert.equal(saved.title, '窗口 1')
  assert.equal(saved.generatedTitle, undefined)
  assert.deepEqual(saved.members.map(member => member.sessionId), standalone.routes.map(route => route.sessionId))
  assert.equal(saved.members[1].archived, true)
  assert.equal(saved.members[1].unavailable, undefined)
  await assert.rejects(service.renameWorkbench(standalone.id, '多行\n名称'), {code: 'bad-request'})
})

test('a host without native member archiving can still archive a running workbench and restore its group', async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'archive-group', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const activeSessionId = run.routes[0].sessionId
  const running = fake.session(activeSessionId)
  begin(running, 'Keep processing this question', 'archive-message')
  running.events.at(-1).surfaceOp = 'append'
  const started = await service.get(run.id)
  assert.equal(started.routes[0].dispatches.at(-1).phase, 'running')
  const [original] = await service.workbenches(cwd)
  assert.equal(original.id, run.id)

  const archived = await service.setWorkbenchArchived(run.id, true)
  assert.equal(archived.id, run.id)
  assert.ok(Number.isFinite(Date.parse(archived.archivedAt)))
  assert.deepEqual(await service.setWorkbenchArchived(run.id, true), archived)
  const restarted = new ComparisonService({}, {...options, store: new ComparisonStore(service.store.directory)})
  assert.deepEqual(await restarted.workbenches(cwd), [])
  assert.deepEqual(await restarted.workbenches(cwd, activeSessionId, true), [])
  assert.deepEqual((await restarted.list('', 'standalone')).runs, [])
  const [saved] = await restarted.workbenches(cwd, activeSessionId, false, 'archived')
  assert.equal(saved.archivedAt, archived.archivedAt)
  assert.equal(saved.title, original.title)
  assert.equal(saved.layout, original.layout)
  assert.deepEqual(saved.members, original.members)
  assert.deepEqual(await restarted.workbenches(cwd, activeSessionId, false, 'all'), [saved])
  assert.ok((await restarted.sessionRemovalImpact(activeSessionId)).workbenches.includes(saved.title))

  end(running, 'I finished while the workbench was archived')
  await restarted.tick()
  const finished = (await restarted.store.read()).runs.find(saved => saved.id === run.id)
  assert.deepEqual(finished.routes[0].result?.replies, ['I finished while the workbench was archived'])
  assert.deepEqual(await restarted.setWorkbenchArchived(run.id, false), {id: run.id})
  assert.deepEqual(await restarted.setWorkbenchArchived(run.id, false), {id: run.id})
  assert.deepEqual(await restarted.workbenches(cwd, undefined, false, 'archived'), [])
  const [restored] = await restarted.workbenches(cwd)
  assert.equal(restored.id, original.id)
  assert.equal(restored.archivedAt, undefined)
  assert.deepEqual(restored.members, original.members)
})

function nativeGroupArchive(service, fake) {
  const archived = new Set()
  service.ctx.workspaceRegistry = {get archivedSessionIds() { return [...archived] }}
  const changes = []
  fake.native.setWorkbenchMemberArchived = async input => {
    assert.ok(fake.sessions.has(input.sessionId), 'only existing native sessions can be archived')
    if (archived.has(input.sessionId) === input.archived) return false
    if (input.archived) archived.add(input.sessionId)
    else archived.delete(input.sessionId)
    changes.push(input)
    return true
  }
  return {archived, changes}
}

test('workbench restore follows its archive receipt across individual session restores and rearchives', async (t) => {
  const {fake, service, options} = await fixture(t)
  const {archived, changes} = nativeGroupArchive(service, fake)
  await service.saveSettings({...await service.settings(), taskWindowCount: 6})
  const run = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '',
    clientRequestId: 'archive-exclusive-members'})
  const [mainline, exclusive, sharedLater, preArchived, shared, detached] = run.routes
  assert.equal(mainline.sessionId, sourceId)
  const oldAttempt = 'session-comparison-' + exclusive.id + '-2'
  fake.sessions.set(oldAttempt, structuredClone(fake.session(exclusive.sessionId)))
  await service.store.update(db => {
    const saved = db.runs.find(item => item.id === run.id)
    saved.conversationStarted = true
    saved.routes.find(route => route.id === exclusive.id).priorAttempts = [{sessionId: oldAttempt, cwd: exclusive.cwd}]
    saved.routes.find(route => route.id === detached.id).detachedAt = saved.updatedAt
    db.runs.push({...saved, id: 'shared-window-owner', sourceSessionId: shared.sessionId, taskId: shared.sessionId,
      mainline: undefined, routes: [], archivedAt: saved.createdAt})
  })
  archived.add(preArchived.sessionId)

  const result = await service.setWorkbenchArchived(run.id, true)
  assert.ok(result.archivedAt)
  assert.deepEqual(archived, new Set([preArchived.sessionId, exclusive.sessionId, sharedLater.sessionId]))
  assert.deepEqual(changes.map(change => change.sessionId).sort(), [exclusive.sessionId, sharedLater.sessionId].sort())
  assert.ok(changes.every(change => change.archived && change.runId === run.id))
  assert.deepEqual(await service.setWorkbenchArchived(run.id, true), result)

  // DSH can restore and rearchive a single session without changing the workbench.
  await service.noteIndividuallyRestoredMember(exclusive.sessionId)
  archived.delete(exclusive.sessionId)
  const archivedGroup = (await service.workbenches(undefined, undefined, false, 'archived')).find(group => group.id === run.id)
  assert.equal(archivedGroup?.archivedAt, result.archivedAt)
  assert.ok(archivedGroup.members.some(member => member.sessionId === exclusive.sessionId && !member.unavailable))
  archived.add(exclusive.sessionId)

  await service.store.update(db => {
    const other = db.runs.find(item => item.id === 'shared-window-owner')
    other.routes = [structuredClone(sharedLater)]
  })
  const restarted = new ComparisonService(service.ctx, {...options, store: new ComparisonStore(service.store.directory)})
  await restarted.setWorkbenchArchived(run.id, false)
  assert.deepEqual(archived, new Set([preArchived.sessionId, sharedLater.sessionId]))
  assert.deepEqual(changes.filter(change => !change.archived).map(change => change.sessionId), [exclusive.sessionId])
  assert.ok(!(await restarted.get(run.id)).archivedAt)
  assert.deepEqual(await restarted.setWorkbenchArchived(run.id, false), {id: run.id})
})

test('an individual native restore keeps its separate sidebar entry after restart and group restore', async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const {archived} = nativeGroupArchive(service, fake)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'separate-restore', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const [individualId, groupedId] = run.routes.map(route => route.sessionId)
  await service.store.update(db => { db.runs.find(item => item.id === run.id).conversationStarted = true })
  const {archivedAt} = await service.setWorkbenchArchived(run.id, true)

  await service.noteIndividuallyRestoredMember(individualId)
  archived.delete(individualId)

  const restarted = new ComparisonService(service.ctx, {...options, store: new ComparisonStore(service.store.directory)})
  const saved = (await restarted.store.read()).runs.find(item => item.id === run.id)
  assert.equal(saved.archivedAt, archivedAt)
  assert.deepEqual(new Set(saved.workbenchArchivedSessionIds), new Set([individualId, groupedId]))
  const [archivedGroup] = await restarted.workbenches(cwd, undefined, false, 'archived')
  const [individual, grouped] = archivedGroup.members
  assert.equal(individual.showSeparately, true)
  assert.equal(individual.archived, undefined)
  assert.equal(grouped.archived, true)
  assert.equal(grouped.unavailable, undefined)

  const setArchived = fake.native.setWorkbenchMemberArchived
  fake.native.setWorkbenchMemberArchived = async input => {
    if (!input.archived) await restarted.noteIndividuallyRestoredMember(input.sessionId)
    return setArchived(input)
  }
  await restarted.setWorkbenchArchived(run.id, false)
  assert.deepEqual(archived, new Set())
  const [restored] = await restarted.workbenches(cwd)
  assert.deepEqual(restored.members.filter(member => member.showSeparately).map(member => member.sessionId), [individualId])
})

test('restoring a workbench waits for the native archive registry and retains its receipts', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const {archived} = nativeGroupArchive(service, fake)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'archive-registry-offline', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const originalIds = run.routes.map(route => route.sessionId)
  const result = await service.setWorkbenchArchived(run.id, true)
  const registry = service.ctx.workspaceRegistry
  service.ctx.workspaceRegistry = undefined
  await assert.rejects(service.setWorkbenchArchived(run.id, false), /无法读取原生会话归档状态/)
  assert.equal((await service.get(run.id)).archivedAt, result.archivedAt)
  assert.deepEqual(archived, new Set(originalIds))
  service.ctx.workspaceRegistry = registry
  await service.setWorkbenchArchived(run.id, false)
  assert.equal(archived.size, 0)
})

test('restoring a legacy archived group without member receipts leaves native sessions untouched', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const {archived, changes} = nativeGroupArchive(service, fake)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'legacy-group-archive', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const previouslyArchived = run.routes[0].sessionId
  archived.add(previouslyArchived)
  await service.store.update(db => { db.runs.find(item => item.id === run.id).archivedAt = '2026-11-01T00:00:00Z' })
  await service.setWorkbenchArchived(run.id, false)
  assert.deepEqual(changes, [])
  assert.deepEqual(archived, new Set([previouslyArchived]))
})

test('a failed native member change rolls back its workbench operation and can be retried after restart', async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const {archived} = nativeGroupArchive(service, fake)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'archive-retry', cwd, layout: 'triple'})
  const run = await service.get(opened.id)
  const ids = run.routes.map(route => route.sessionId)
  archived.add(ids[2])
  const setArchived = fake.native.setWorkbenchMemberArchived
  let failAt = 2
  fake.native.setWorkbenchMemberArchived = async input => {
    if (--failAt === 0) throw new Error('native member refused change')
    return setArchived(input)
  }

  await assert.rejects(service.setWorkbenchArchived(run.id, true))
  assert.equal((await service.store.read()).runs.find(item => item.id === run.id).archivedAt, undefined)
  assert.deepEqual(archived, new Set([ids[2]]))
  const restarted = new ComparisonService(service.ctx, {...options, store: new ComparisonStore(service.store.directory)})
  const result = await restarted.setWorkbenchArchived(run.id, true)
  assert.deepEqual(archived, new Set(ids))
  failAt = 2
  await assert.rejects(restarted.setWorkbenchArchived(run.id, false))
  assert.deepEqual(archived, new Set(ids))
  assert.equal((await restarted.store.read()).runs.find(item => item.id === run.id).archivedAt, result.archivedAt)
  await restarted.setWorkbenchArchived(run.id, false)
  assert.deepEqual(archived, new Set([ids[2]]))
})

test('startup and explicit recovery undo an unacknowledged archive without changing the group state', {timeout: 10000}, async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const {archived} = nativeGroupArchive(service, fake)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'archive-lost-reply', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const [alreadyArchived, interrupted] = run.routes.map(route => route.sessionId)
  archived.add(alreadyArchived)
  const setArchived = fake.native.setWorkbenchMemberArchived
  const disconnect = async input => {
    if (input.archived) await setArchived(input)
    throw new Error('native registry disconnected')
  }
  fake.native.setWorkbenchMemberArchived = disconnect

  await assert.rejects(service.setWorkbenchArchived(run.id, true))
  assert.deepEqual(archived, new Set([alreadyArchived, interrupted]))
  assert.equal((await service.store.read()).runs.find(item => item.id === run.id).archivedAt, undefined)

  const recovered = Promise.withResolvers()
  fake.native.setWorkbenchMemberArchived = async input => {
    const changed = await setArchived(input)
    if (input.sessionId === interrupted && !input.archived && changed) recovered.resolve()
    return changed
  }
  const restarted = new ComparisonService(service.ctx, {...options, store: new ComparisonStore(service.store.directory)})
  const stop = restarted.activate()
  try {
    await recovered.promise
    assert.deepEqual(archived, new Set([alreadyArchived]))
  } finally { await stop() }

  fake.native.setWorkbenchMemberArchived = disconnect
  await assert.rejects(service.setWorkbenchArchived(run.id, true))
  assert.deepEqual(archived, new Set([alreadyArchived, interrupted]))
  fake.native.setWorkbenchMemberArchived = setArchived
  assert.deepEqual(await service.recoverWorkbenchArchive(run.id), { id: run.id })
  const restored = (await service.store.read()).runs.find(item => item.id === run.id)
  assert.equal(restored.workbenchArchiveRollback, undefined)
  assert.equal(restored.archivedAt, undefined)
  assert.deepEqual(archived, new Set([alreadyArchived]))
  assert.deepEqual(await service.recoverWorkbenchArchive(run.id), { id: run.id })
})

test('workbench groups project onto exact or nearest registered DSH workspace IDs', async (t) => {
  const { root, cwd, fake, service } = await fixture(t)
  const nestedProject = join(cwd, 'nested')
  const nestedCwd = join(nestedProject, 'src')
  const sibling = join(root, 'repository-sibling')
  const alias = join(root, 'alias')
  await mkdir(nestedCwd, {recursive: true})
  await mkdir(sibling)
  await symlink(nestedCwd, alias, 'junction')
  service.ctx.workspaceRegistry = {list: () => [
    {id: 'outer-workspace', path: cwd},
    {id: 'inner-workspace', path: nestedProject},
  ]}
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'workspace-group', cwd, layout: 'dual'})
  const draft = await service.get(opened.id)
  begin(fake.session(draft.routes[0].sessionId), 'A real message', 'workspace-message')
  const run = await service.get(opened.id)
  await service.store.update(db => {
    db.runs.push({...run, id: 'nested-group', sourceCwd: nestedCwd})
    db.runs.push({...run, id: 'aliased-group', sourceCwd: alias})
    db.runs.push({...run, id: 'sibling-group', sourceCwd: sibling})
  })

  const groups = new Map((await service.workbenches()).map(group => [group.id, group.workspaceId]))
  assert.equal(groups.get(run.id), 'outer-workspace')
  assert.equal(groups.get('nested-group'), 'inner-workspace')
  assert.equal(groups.get('aliased-group'), 'inner-workspace')
  assert.equal(groups.get('sibling-group'), undefined)
  assert.equal((await service.renameWorkbench('nested-group', '新组合名')).workspaceId, 'inner-workspace')
})

test('project-scoped workbench history matches both sides of a directory alias', async (t) => {
  const {root, cwd, service} = await fixture(t)
  const alias = join(root, 'project-alias')
  const missing = join(root, 'removed-project')
  await symlink(cwd, alias, 'junction')
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'archive-alias', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  await service.store.update(db => {
    const saved = db.runs.find(item => item.id === run.id)
    saved.conversationStarted = true
    db.runs.push({...saved, id: 'archived-alias', sourceCwd: alias, archivedAt: saved.createdAt})
    db.runs.push({...saved, id: 'archived-missing', sourceCwd: missing, archivedAt: saved.createdAt})
  })

  const restarted = new ComparisonService({}, {store: new ComparisonStore(service.store.directory)})
  for (const project of [cwd, alias]) {
    assert.deepEqual((await restarted.workbenches(project)).map(group => group.id), [run.id])
    const archived = await restarted.workbenches(project, undefined, false, 'archived')
    assert.deepEqual(archived.map(group => [group.id, group.sourceCwd]), [['archived-alias', alias]])
    const all = await restarted.workbenches(project, undefined, false, 'all')
    assert.deepEqual(new Set(all.map(group => group.id)), new Set([run.id, 'archived-alias']))
  }
  assert.deepEqual((await restarted.workbenches(missing, undefined, false, 'archived')).map(group => group.id), ['archived-missing'])
})

test('empty layouts and unconsumed messages do not publish groups, but the first native user message does', async (t) => {
  const { cwd, fake, options } = await fixture(t)
  let listener
  const service = new ComparisonService({on(_, callback) { listener = callback }}, options)
  const stop = service.activate()
  t.after(stop)
  const drafts = []
  for (const layout of ['dual', 'triple', 'quad', 'hexa']) {
    const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: layout, cwd, layout})
    drafts.push(await service.get(opened.id))
  }
  const [run, legacy] = drafts
  const [first, second] = run.routes
  await service.store.update(db => {
    const old = db.runs.find(item => item.id === legacy.id)
    delete old.conversationStarted
    old.workbenchName = 'Previously named empty workbench'
  })
  await service.selectLayoutModel(first.sessionId, modelA)
  await service.reserveFollowup(run.id, {clientRequestId: 'reserved-only', routeIds: [first.id], text: 'Never sent'})
  await service.cancel(run.id, first.id)
  await service.followup(run.id, {clientRequestId: 'queued-only', routeIds: [first.id], text: 'Cancelled before execution'})
  assert.deepEqual(await service.workbenches(cwd), [])
  assert.deepEqual(await service.workbenches(undefined, second.sessionId), [])
  assert.deepEqual((await service.list('', 'standalone')).runs, [])
  await assert.rejects(service.renameWorkbench(run.id, 'Empty'), {code: 'bad-state'})
  await service.cancel(run.id, first.id)
  assert.deepEqual(await service.workbenches(cwd), [])

  const message = { id: 'file-only', source: { kind: 'user' }, content: [{ type: 'file', attachment: { attachmentId: 'example' } }] }
  const pane = fake.session(second.sessionId)
  consumeComposerMessage(pane, message)
  listener({header: {id: second.sessionId}}, pane.events.at(-1))
  const [published] = await service.workbenches(cwd)
  assert.equal(published.id, run.id, 'the host event publishes even after closing the panel')
  assert.equal(published.layout, 'dual')
  assert.deepEqual(published.members.map(member => member.sessionId), [first.sessionId, second.sessionId])
  assert.deepEqual((await service.list('', 'standalone')).runs.map(item => item.id), [run.id])
  const restarted = new ComparisonService({}, options)
  assert.deepEqual((await restarted.workbenches(undefined, second.sessionId)).map(item => item.id), [run.id])
})

test('old workbenches can recover from native history even when no dispatch was saved', async (t) => {
  const { cwd, fake, service, options } = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'old-run', cwd, layout: 'dual'})
  const draft = await service.get(opened.id)
  await service.store.update(db => { delete db.runs.find(run => run.id === draft.id).conversationStarted })
  const pane = fake.session(draft.routes[1].sessionId)
  begin(pane, 'An old message', 'old-message')
  const reopened = new ComparisonService({}, options)
  assert.deepEqual((await reopened.workbenches(cwd)).map(group => group.id), [draft.id])
})

test('opens ordinary native task windows from a blank source and compares broadcast replies including the original', async (t) => {
  const { cwd, fake, service, git } = await fixture(t)
  fake.source.events.length = 1
  fake.source.turn = 0
  const fresh = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '', clientRequestId: 'blank'})
  assert.equal(fresh.phase, 'ready')
  assert.equal(fresh.sourceAtSeq, -1)
  assert.equal(fresh.routes.length, 2)
  assert.equal(fresh.routes[0].sessionId, sourceId)
  assert.equal(fresh.routes[0].id, 'mainline')
  assert.equal(fresh.mainline.sessionId, sourceId)
  assert.equal(fake.createAttempts[0].atSeq, -1)
  assert.equal(fake.createAttempts[0].nativeWorkbench, true)
  assert.deepEqual(fake.session(fresh.routes[1].sessionId).events, [])
  assert.deepEqual(fake.deliveries, [])

  const preset = {id: 'external', name: '双外援', mode: 'plan', slots}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  begin(fake.source, 'Earlier native context')
  const boundary = end(fake.source, 'Earlier completed reply')
  const run = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '', clientRequestId: 'after-history'})
  assert.equal(run.sourceAtSeq, boundary.seq)
  assert.equal(run.baseCommit, git('rev-parse', 'HEAD'))
  assert.equal(run.routes[0].cwd, cwd)
  assert.equal(new Set(run.routes.map(route => route.cwd)).size, 3)
  for (const route of run.routes.slice(1)) assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), run.baseCommit)
  assert.deepEqual(run.routes.slice(1).map(route => fake.session(route.sessionId).events), [fake.source.events, fake.source.events])
  assert.deepEqual(fake.deliveries, [])

  const message = `  ${question}\n第二行  `
  const broadcast = {clientRequestId: 'three-native', routeIds: run.routes.map(route => route.id), text: message}
  await service.followup(run.id, broadcast)
  await service.followup(run.id, broadcast)
  assert.equal(fake.deliveries.length, 3)
  // Independent windows may reach the host in either order.
  const deliveries = new Map(fake.deliveries.map(delivery => [delivery.sessionId, delivery]))
  for (const [index, route] of run.routes.entries()) {
    const delivery = deliveries.get(route.sessionId)
    assert.ok(delivery)
    assert.equal(delivery.nativeSource, route.sessionId === sourceId ? true : undefined)
    assert.equal(delivery.text, message)
    fake.complete(route.sessionId, delivery.requestId, 'Reply ' + index)
  }
  const complete = await service.get(run.id)
  assert.deepEqual(complete.routes.map(route => route.result.replies[0]), ['Reply 0', 'Reply 1', 'Reply 2'])
  const continuation = await service.select(run.id, complete.routes[2].id)
  assert.equal(continuation.sessionId, complete.routes[2].sessionId)
  assert.equal(continuation.run.selection.routeId, complete.routes[2].id)
  assert.equal((await service.list(sourceId)).continuationSessionId, complete.routes[2].sessionId)
})

test('native tool activation waits for its own durable turn and sends one grouped request to extra windows', async (t) => {
  const { fake, service } = await fixture(t)
  const preset = {id: 'external', name: '双外援', mode: 'plan', slots}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  const source = fake.source
  const active = begin(source, '请外援')
  toolCall(source, 'native-open')
  const trigger = {kind: 'tool', key: 'native-ack', callId: 'native-open'}
  const input = {nativeWorkbench: true, sourceSessionId: sourceId, question}
  const pending = await service.start(input, trigger)
  assert.equal(pending.phase, 'waiting_source')
  assert.equal(pending.sourceTurnStartSeq, active.seq)
  assert.equal((await service.start(input, trigger)).id, pending.id)
  assert.equal(fake.createAttempts.length, 0)
  toolResult(source, trigger.callId, JSON.stringify({runId: pending.id}))
  const boundary = end(source, 'The workbench will open.')
  await service.tick()
  const ready = await service.get(pending.id)
  assert.equal(ready.sourceAtSeq, boundary.seq)
  assert.deepEqual(fake.createAttempts.map(item => item.atSeq), [boundary.seq, boundary.seq])
  assert.equal(ready.broadcasts.length, 1)
  assert.deepEqual(ready.broadcasts[0].routeIds, ready.routes.slice(1).map(route => route.id))
  assert.equal(ready.mainline.results.find(result => result.id === ready.broadcasts[0].mainlineResultId)?.endSeq, boundary.seq)
  assert.equal(fake.deliveries.length, 2)
  assert.ok(fake.deliveries.every(item => item.sessionId !== sourceId))
  // No mode switch any more, so no "just give a plan first" hint is injected.
  assert.ok(fake.deliveries.every(item => !item.text.includes('请先给出方案')))
  assert.ok(fake.deliveries.every(item => item.text.includes(question)))
  await service.tick()
  assert.equal(fake.deliveries.length, 2)
})

test('a source session reopens its pending workbench without publishing an empty group or duplicating the request', async (t) => {
  const { root, fake, service, options } = await fixture(t)
  const cwd = join(root, 'awaiting-git')
  await mkdir(cwd)
  fake.source.cwd = cwd
  append(fake.source, 'working-directory/change', {cwd})
  begin(fake.source, '请外援')
  const trigger = {kind: 'tool', key: 'awaiting-git-tool', callId: 'awaiting-git-tool'}
  toolCall(fake.source, trigger.callId)
  const input = {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId, question}
  const pending = await service.start(input, trigger)
  assert.equal(pending.phase, 'waiting_source')
  assert.deepEqual(await service.workbenches(), [])
  assert.deepEqual(await service.workbenches(undefined, sourceId), [])
  assert.deepEqual((await service.workbenches(undefined, sourceId, true)).map(group => [group.id, group.pendingPreparation]), [[pending.id, true]])
  assert.deepEqual(await service.workbenches(undefined, pending.routes[1].sessionId, true), [])

  toolResult(fake.source, trigger.callId, JSON.stringify({runId: pending.id}))
  end(fake.source, '待选择 Git 方式')
  const restarted = new ComparisonService({}, {...options, store: new ComparisonStore(service.store.directory)})
  await restarted.tick()
  const reopen = {...input, question: '', resumeExisting: true}
  const resumed = await Promise.all([
    restarted.start({...reopen, clientRequestId: 'reopen-1'}),
    restarted.start({...reopen, clientRequestId: 'reopen-2'}),
  ])
  assert.deepEqual(resumed.map(run => [run.id, run.question, run.gitSetupRequired]), [
    [pending.id, question, true], [pending.id, question, true],
  ])
  assert.equal((await restarted.store.read()).runs.length, 1)
  assert.equal(fake.deliveries.length, 0)

  await restarted.setWorkbenchArchived(pending.id, true)
  assert.deepEqual(await restarted.workbenches(undefined, sourceId, true), [])
  assert.equal((await restarted.notifications(sourceId)).run, undefined)
  assert.equal((await restarted.notifications(sourceId)).cursor, pending.id)
  const instead = await restarted.start({...reopen, clientRequestId: 'archived-resume'})
  assert.notEqual(instead.id, pending.id)
  await restarted.get(instead.id)
  await restarted.cancel(instead.id)
  await restarted.setWorkbenchArchived(pending.id, false)
  assert.equal((await restarted.start({...reopen, clientRequestId: 'restored-resume'})).id, pending.id)

  const explicit = await restarted.start({...input, question: '', clientRequestId: 'explicit-new'})
  assert.notEqual(explicit.id, pending.id)
  await restarted.get(explicit.id)
  await restarted.cancel(explicit.id)
  await restarted.cancel(pending.id)
  assert.deepEqual(await restarted.workbenches(undefined, sourceId, true), [])
  const fresh = await restarted.start({...reopen, clientRequestId: 'reopen-3'})
  assert.notEqual(fresh.id, pending.id)
  await restarted.get(fresh.id)
})

test('native activation keeps missing-model targets and explicitly resumes the original request without duplicate delivery', async (t) => {
  const {fake, service, options} = await fixture(t)
  const preset = {id: 'missing-model', name: '双外援', mode: 'plan', slots}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  begin(fake.source, '请外援')
  toolCall(fake.source, 'missing-model-open')
  const pending = await service.start({nativeWorkbench: true, sourceSessionId: sourceId, question},
    {kind: 'tool', key: 'missing-model-ack', callId: 'missing-model-open'})
  const missing = pending.routes[2]
  const readSelectedModel = fake.native.readSelectedModel.bind(fake.native)
  let modelAvailable = false
  fake.native.readSelectedModel = (id, source) => id === missing.sessionId && !modelAvailable
    ? Promise.resolve(undefined) : readSelectedModel(id, source)
  toolResult(fake.source, 'missing-model-open', JSON.stringify({runId: pending.id}))
  end(fake.source, 'Opening external windows.')
  await service.tick()
  const ready = await service.get(pending.id)
  assert.equal(ready.phase, 'running', 'one window is already processing the initial question')
  const first = ready.routes[1]
  fake.complete(first.sessionId, first.dispatches.at(-1).requestId, 'Completed while the other window waits.')
  const finished = (await service.get(pending.id)).routes[1]
  assert.deepEqual(finished.result.replies, ['Completed while the other window waits.'])
  const adoption = await service.previewTaskAdoption(pending.id, first.id, finished.result.id)
  assert.equal(adoption.canApply, true, adoption.reason)
  assert.equal((await service.confirmTaskAdoption(pending.id, first.id, finished.result.id, adoption.fingerprint)).confirmed, true)
  const batch = ready.broadcasts[0]
  assert.deepEqual(batch.routeIds, ready.routes.slice(1).map(route => route.id))
  assert.equal(fake.deliveries.length, 1)
  const dispatch = ready.routes[2].dispatches.at(-1)
  assert.equal(dispatch.phase, 'not-sent')
  assert.match(dispatch.error, /选择模型/)
  assert.equal(dispatch.question, question)
  const updated = (await service.get(pending.id)).routes[2].dispatches.at(-1)
  assert.equal(updated.id, dispatch.id)
  assert.equal(updated.requestId, dispatch.requestId)
  assert.equal(updated.question, question)
  assert.ok(!updated.text.includes('请先给出方案'))
  modelAvailable = true
  const resumed = new ComparisonService({}, options)
  await resumed.get(pending.id)
  await resumed.tick()
  assert.equal(fake.deliveries.length, 1, 'choosing a model must not implicitly send the saved request')
  await resumed.retryBroadcastTarget(pending.id, batch.id, missing.id, dispatch.id, [])
  assert.equal(fake.deliveries.length, 2)
  assert.equal(fake.deliveries[1].requestId, dispatch.requestId)
  assert.equal(fake.deliveries[1].text, updated.text)
  await resumed.retryBroadcastTarget(pending.id, batch.id, missing.id, dispatch.id, [])
  assert.equal(fake.deliveries.length, 2, 'accepted windows are not resent')
})

test('choosing a task model clears only the missing-model error without sending or changing preferences', async (t) => {
  const {fake, service} = await fixture(t)
  await service.saveSettings({...await service.settings(), taskPresetId: '', defaultPresetId: '', taskWindowCount: 3, presets: []})
  const settingsBefore = await service.settings()
  begin(fake.source, '请外援')
  toolCall(fake.source, 'model-selection-open')
  const pending = await service.start({nativeWorkbench: true, sourceSessionId: sourceId, question},
    {kind: 'tool', key: 'model-selection-ack', callId: 'model-selection-open'})
  toolResult(fake.source, 'model-selection-open', JSON.stringify({runId: pending.id}))
  end(fake.source, 'Opening external windows.')
  await service.tick()
  const ready = await service.get(pending.id)
  const route = ready.routes[1]
  const original = structuredClone(route.dispatches.at(-1))
  assert.equal(original.phase, 'not-sent')
  assert.match(original.error, /选择模型/)
  await assert.rejects(service.selectTaskModel(route.sessionId, {provider: 'local-provider', model: 'invalid'}), /unavailable/)
  const rejected = (await service.get(ready.id)).routes[1]
  assert.equal(rejected.error, route.error)
  assert.deepEqual(rejected.dispatches.at(-1), original)
  assert.equal(fake.deliveries.length, 0)
  assert.deepEqual(await service.selectTaskModel(route.sessionId, modelA), {selected: modelA})
  const selected = (await service.get(ready.id)).routes[1]
  assert.equal(selected.error, undefined)
  assert.deepEqual({...selected.dispatches.at(-1), error: undefined}, {...original, error: undefined})
  assert.equal(selected.dispatches.at(-1).phase, 'not-sent')
  assert.equal(fake.deliveries.length, 0)
  assert.deepEqual(await service.settings(), settingsBefore)
})

test('native activation retains a preparation-failed target in the original batch for retry', async (t) => {
  const {fake, service} = await fixture(t)
  const preset = {id: 'failed-window', name: '双外援', mode: 'plan', slots}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  begin(fake.source, '请外援')
  toolCall(fake.source, 'failed-window-open')
  const pending = await service.start({nativeWorkbench: true, sourceSessionId: sourceId, question},
    {kind: 'tool', key: 'failed-window-ack', callId: 'failed-window-open'})
  fake.failCreate.add(pending.routes[2].title)
  toolResult(fake.source, 'failed-window-open', JSON.stringify({runId: pending.id}))
  end(fake.source, 'Opening external windows.')
  await service.tick()
  const ready = await service.get(pending.id)
  const failed = ready.routes[2]
  assert.equal(failed.phase, 'failed')
  assert.equal(ready.broadcasts[0].routeIds.length, 2)
  assert.equal(fake.deliveries.length, 1)
  const original = failed.dispatches.at(-1)
  const retried = await service.retry(ready.id, failed.id)
  assert.equal(retried.broadcasts.length, 1)
  assert.equal(fake.deliveries.length, 2)
  assert.equal(fake.deliveries[1].requestId, original.requestId)
  assert.equal(retried.routes[2].dispatches.length, 1)
})

test('the native Git task starts writable by default and honors explicit planning before the first message', async t => {
  const {cwd, fake, service} = await fixture(t)
  const input = {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId, question: ''}
  const writable = await settledStart(service, input)
  assert.equal(writable.mode, 'trial')
  assert.equal(fake.createAttempts[0].taskMode, 'trial')
  assert.notEqual(fake.createAttempts[0].cwd, cwd)
  const planned = await settledStart(service, {...input, mode: 'plan'})
  assert.equal(planned.mode, 'plan')
  assert.equal(fake.createAttempts.at(-1).taskMode, 'plan')
  assert.equal(fake.deliveries.length, 0)
  fake.session(planned.routes[1].sessionId).permissionMode = 'danger-full-access'
  assert.equal((await service.get(planned.id)).routes[1].permissionMode, 'danger-full-access')
})

test('a task opened through the Git launch entry uses read-only permissions when continuing without Git', async t => {
  const {cwd, fake, service} = await fixture(t)
  await rm(join(cwd, '.git'), {recursive: true})
  const input = {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId, question: ''}
  const waiting = await settledStart(service, input)
  assert.equal(waiting.gitSetupRequired, true)
  assert.equal(fake.createAttempts.length, 0)
  const chat = await service.resumeGitLaunch(waiting.id, true)
  assert.equal(chat.mode, 'plan')
  assert.equal(chat.chatOnly, true)
  assert.equal(fake.createAttempts[0].cwd, cwd)
  assert.equal(fake.createAttempts[0].taskMode, 'plan')
  assert.equal(fake.createAttempts[0].chatOnly, true)
})

test('a task exposes ready windows while a sibling opens after the first Git commit', {timeout: 12_000}, async t => {
  const {cwd, fake, service, git} = await fixture(t)
  git('symbolic-ref', 'HEAD', 'refs/heads/first-commit')
  git('read-tree', '--empty')
  await service.saveSettings({...await service.settings(), taskWindowCount: 3})
  const waiting = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId, question: ''})
  assert.equal(waiting.gitSetupRequired, true)
  git('add', 'README.md')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Confirm first commit')
  let releaseSlow
  const slow = new Promise(resolve => { releaseSlow = resolve })
  fake.beforeCreate.set(waiting.routes[1].title, () => slow)
  const launch = service.resumeGitLaunch(waiting.id)
  try {
    const configured = await Promise.race([launch, delay(5000, undefined, {ref: false})])
    assert.ok(configured, 'confirming Git returns before the slow window is created')
    assert.equal(configured.gitSetupRequired, undefined)
    const progress = await readPreparedWindow(service, waiting.id, 2)
    assert.ok(progress, 'preparation shows the other window as soon as it is ready')
    assert.deepEqual(progress.routes.map(route => route.phase), ['idle', 'preparing', 'idle'])
    assert.equal(progress.routes[0].cwd, cwd)
    assert.equal(progress.routes[1].cwd, undefined)
    assert.equal(progress.routes[2].cwd, fake.session(progress.routes[2].sessionId).cwd)
  } finally {
    releaseSlow()
    await launch
    await service.get(waiting.id)
  }
})

test('the workbench no longer switches a window between read-only and writable modes', async (t) => {
  const {fake, service} = await fixture(t)
  const preset = {id: 'task-mode', name: '双外援', mode: 'plan', slots}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  const opened = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: ''})
  assert.equal(opened.mode, 'plan')
  assert.deepEqual(fake.createAttempts.map(input => input.taskMode), ['plan', 'plan'])
  // The removed mode endpoint is no longer exposed by the service.
  assert.equal(typeof service.setTaskMode, 'undefined')
  // Merely being a writable (trial-mode) window no longer blocks a worktree switch — the window is idle.
  const route = opened.routes[1]
  await service.store.update(db => {
    db.runs.find(run => run.id === opened.id).routes.find(item => item.id === route.id).taskMode = 'trial'
  })
  const switched = await service.setWorktree(opened.id, route.id, {mode: 'current'})
  assert.equal(switched.routes.find(item => item.id === route.id).cwd, (await service.get(opened.id)).sourceCwd)
  const current = switched.routes.find(item => item.id === route.id)
  assert.equal(fake.createAttempts.at(-1).chatOnly, true)
  begin(fake.session(current.sessionId), 'Working in the current directory')
  await assert.rejects(service.setWorktree(opened.id, route.id, {mode: 'create', branch: 'codex/pinned'}), {code: 'busy'})
  // And a worktree change never reaches the write-permission path at all.
  assert.equal(fake.writableChecks.length, 0)
})

test('native task waits for a parent summary, compares both isolated results, and applies and recycles only after confirmation', async (t) => {
  const { cwd, fake, service, git } = await fixture(t)
  service.ctx.get = (key) => {
    if (key === 'comparisonNativeTrialSandbox') throw new Error(`cannot get property "${key}" without inject`)
  }
  await writeFile(join(cwd, 'README.md'), 'user-staged sentinel\n')
  git('add', 'README.md')
  await writeFile(join(cwd, 'local.txt'), 'user-untracked sentinel\n')
  const index = await readFile(join(cwd, '.git', 'index'))
  const head = git('rev-parse', 'HEAD')
  const preset = {id: 'native-pair', name: '双外援修复', mode: 'trial', slots, testCommand: 'npm test'}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  begin(fake.source, 'Ask the official child to analyze the bug', 'current')
  const child = {sessionId: 'official-child', parentSessionId: sourceId, title: '检查边界', status: 'running', active: true}
  fake.source.children = [child]
  const childSession = {cwd, turn: 0, events: [], queue: []}
  fake.sessions.set(child.sessionId, childSession)
  const started = await settledStart(service, {sourceSessionId: sourceId, nativeWorkbench: true, question: ''})
  assert.equal(started.phase, 'waiting_source')
  assert.equal(started.routes[0].sessionId, sourceId)
  assert.equal(fake.createAttempts.length, 0)

  end(fake.source, 'Awaiting report')
  begin(childSession, 'Analyze the regression')
  append(childSession, 'working-directory/change', {cwd})
  toolCall(childSession, 'child-test', 'bash').data.arguments = {command: 'npm test'}
  const childTest = append(childSession, 'tool/result', {turn: childSession.turn, meta: {exitCode: 1},
    message: {source: {kind: 'tool', callId: 'child-test'}, toolCallId: 'child-test', content: blocks('Original regression')}})
  assert.equal(childTest.data.meta.exitCode, 1)
  end(childSession, 'Found the boundary bug')
  fake.source.children = [{...child, status: 'completed', active: false, lastTurnEndAt: 200}]
  await service.tick()
  assert.equal((await service.get(started.id)).phase, 'waiting_source')
  assert.equal(fake.createAttempts.length, 0)

  append(fake.source, 'turn/start', {turn: ++fake.source.turn})
  const notice = append(fake.source, 'user/message', {turn: fake.source.turn,
    message: {content: blocks('The child verified the boundary bug'), source: {kind: 'agent', senderSessionId: child.sessionId, form: 'subagent-settled'}}})
  fake.source.childSettlements = [{sessionId: child.sessionId, seq: notice.seq, time: 201}]
  await service.tick()
  assert.equal(fake.createAttempts.length, 0)
  const summary = end(fake.source, 'Summary: the official child found the boundary bug')
  await service.tick()
  const ready = await service.get(started.id)
  assert.equal(ready.sourceAtSeq, summary.seq)
  assert.equal(ready.baseCommit, head)
  await assert.rejects(service.setWorktree(ready.id, 'mainline', {mode: 'create'}), {code: 'bad-state'})
  assert.equal(fake.source.cwd, cwd)
  assert.equal(ready.mainline.result.replies.at(-1), 'Summary: the official child found the boundary bug')
  assert.equal(ready.mainline.result.tests.find(test => test.provenance?.sessionId === child.sessionId)?.status, 'failed')
  const [, first, second] = ready.routes
  assert.notEqual(first.cwd, second.cwd)
  for (const route of [first, second]) {
    assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), head)
    assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'common original\n')
    await assert.rejects(readFile(join(route.cwd, 'local.txt')), {code: 'ENOENT'})
  }
  const sent = await service.followup(ready.id, {clientRequestId: 'native-fix', routeIds: [first.id, second.id], text: 'Fix the same bug'})
  assert.deepEqual(sent.broadcasts.at(-1).routeIds, [first.id, second.id])
  for (const [number, route] of sent.routes.slice(1).entries()) {
    await writeFile(join(route.cwd, 'fix.js'), `export const fix = ${number + 1}\n`)
    fake.complete(route.sessionId, route.dispatches.at(-1).requestId, `External fix ${number + 1}`, {testCommand: 'npm test'})
  }
  const complete = await service.get(ready.id)
  const [chosen, spare] = complete.routes.slice(1)
  assert.equal(chosen.result.tests[0].status, 'passed')
  assert.deepEqual(chosen.result.files, ['fix.js'])
  assert.deepEqual(spare.result.files, ['fix.js'])
  assert.equal((await service.previewCleanup(ready.id)).items.some(item => item.canRemove), false)
  const preview = await service.previewApplication(ready.id, chosen.id, chosen.result.id, true)
  assert.equal(preview.canApply, true, preview.reason)
  assert.deepEqual(preview.files, ['fix.js'])
  await assert.rejects(readFile(join(cwd, 'fix.js')), {code: 'ENOENT'})
  const applied = await service.applyApplication(ready.id, chosen.id, chosen.result.id, preview.fingerprint, true)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(applied.sessionId, sourceId)
  assert.equal(await readFile(join(cwd, 'fix.js'), 'utf8'), 'export const fix = 1\n')
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'user-staged sentinel\n')
  assert.equal(await readFile(join(cwd, 'local.txt'), 'utf8'), 'user-untracked sentinel\n')

  begin(fake.source, 'Verify the applied version')
  toolCall(fake.source, 'verify-native', 'bash').data.arguments = {command: 'npm test'}
  append(fake.source, 'tool/result', {turn: fake.source.turn, meta: {exitCode: 0},
    message: {source: {kind: 'tool', callId: 'verify-native'}, toolCallId: 'verify-native', content: blocks('Verified')}})
  end(fake.source, 'Mainline verified')
  assert.equal((await service.get(ready.id)).appliedResult.verification.status, 'passed')
  const initialCleanup = await service.previewCleanup(ready.id)
  assert.deepEqual(initialCleanup.items.filter(item => item.canRemove).map(item => item.routeId), [spare.id])
  await writeFile(join(spare.cwd, 'local-review.txt'), 'not in the frozen result\n')
  await assert.rejects(service.cleanup(ready.id, initialCleanup.fingerprint), {code: 'stale-preview'})
  const changed = await service.previewCleanup(ready.id)
  assert.match(changed.items.find(item => item.routeId === spare.id).reason, /未保存到结果/)
  await rm(join(spare.cwd, 'local-review.txt'))
  const cleanup = await service.previewCleanup(ready.id)
  assert.deepEqual(cleanup.items.filter(item => item.canRemove).map(item => item.routeId), [spare.id])
  assert.equal(await readFile(join(spare.cwd, 'fix.js'), 'utf8'), 'export const fix = 2\n')
  const cleaned = await service.cleanup(ready.id, cleanup.fingerprint)
  const recycled = cleaned.routes.find(route => route.id === spare.id)
  assert.ok(recycled.cleanedAt)
  const recycledTree = join(recycled.quarantinePath, basename(spare.repoRoot))
  assert.equal(await readFile(join(recycledTree, 'fix.js'), 'utf8'), 'export const fix = 2\n')
  assert.equal(await readFile(join(chosen.cwd, 'fix.js'), 'utf8'), 'export const fix = 1\n')
  const recycledPreview = async () => (await service.previewCleanup(ready.id)).items.find(item => item.routeId === spare.id)
  const restorable = await recycledPreview()
  assert.equal(restorable.canRestore, true, restorable.reason)
  assert.equal(restorable.canPurge, false)
  await assert.rejects(service.purgeCleaned(ready.id, spare.id, restorable.fingerprint), {code: 'in-use'})
  await service.restoreCleaned(ready.id, spare.id, restorable.fingerprint)
  assert.equal(await readFile(join(spare.cwd, 'fix.js'), 'utf8'), 'export const fix = 2\n')
  assert.equal(fake.session(spare.sessionId).archived, false)

  git('-C', spare.cwd, 'add', 'fix.js')
  git('-C', spare.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Preserve external result before purge')
  const preservedCommit = git('-C', spare.cwd, 'rev-parse', 'HEAD')
  const ignored = join(spare.cwd, 'private-result.txt')
  await writeFile(join(cwd, '.git', 'info', 'exclude'), 'private-result.txt\n')
  await writeFile(ignored, 'ignored local output\n')
  await service.cleanup(ready.id, (await service.previewCleanup(ready.id)).fingerprint)
  const ignoredPreview = await recycledPreview()
  assert.equal(ignoredPreview.canPurge, false)
  assert.match(ignoredPreview.reason, /忽略/)
  assert.equal(await readFile(join(recycledTree, 'private-result.txt'), 'utf8'), 'ignored local output\n')
  await service.restoreCleaned(ready.id, spare.id, ignoredPreview.fingerprint)
  await rm(ignored)
  await service.cleanup(ready.id, (await service.previewCleanup(ready.id)).fingerprint)
  const purge = await recycledPreview()
  assert.equal(purge.canPurge, true, purge.reason)
  const purged = await service.purgeCleaned(ready.id, spare.id, purge.fingerprint)
  assert.ok(purged.routes.find(route => route.id === spare.id).purgedAt)
  assert.equal(git('rev-parse', 'refs/heads/' + spare.branch), preservedCommit)
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${recycledTree}`), false)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
})

test('native task worktrees requested by the preset also use the pinned commit unless a base was specified', async (t) => {
  const {fake, service, git} = await fixture(t)
  const head = git('rev-parse', 'HEAD')
  const configured = slots.map(slot => ({...slot, workspace: {mode: 'create'}}))
  const preset = {id: 'explicit-worktrees', name: '新工作树', mode: 'trial', slots: configured}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  fake.beforeCreate.set(slots[0].title, () => {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
      'commit', '--allow-empty', '-qm', 'Mainline moved after the first checkout')
  })
  const run = await settledStart(service, {sourceSessionId: sourceId, nativeWorkbench: true, question: ''})
  assert.notEqual(git('rev-parse', 'HEAD'), head)
  assert.equal(run.baseCommit, head)
  assert.equal(run.routes.length, 3)
  for (const route of run.routes.slice(1)) {
    assert.equal(route.phase, 'idle', route.error)
    assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), head)
    assert.equal(route.workspaceSnapshot.baseCommit, head)
  }
})

test('an empty project can initialize Git and open an independent native worktree', async (t) => {
  const {root, fake, service, git} = await fixture(t)
  const cwd = join(root, 'blank-project')
  const configHome = join(root, 'config')
  await mkdir(cwd)
  await mkdir(join(configHome, 'git'), {recursive: true})
  await writeFile(join(configHome, 'git', 'config'), '[user]\nname = Qask Test\nemail = qask@example.invalid\n')
  const oldConfigHome = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = configHome
  t.after(() => {
    if (oldConfigHome === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = oldConfigHome
  })
  const request = {nativeWorkbench: true, requireGitChoice: true, clientRequestId: 'standalone-blank-project', layout: 'dual', cwd}
  await assert.rejects(service.openStandalone(request), {code: 'git-setup-required'})
  const preview = await service.previewInitialGit(cwd)
  assert.equal(preview.status, 'missing')
  assert.deepEqual(preview.files, [])
  assert.deepEqual(await readdir(cwd), [])
  const newFile = join(cwd, 'README.md')
  await writeFile(newFile, 'Added while the dialog is open\n')
  await assert.rejects(service.commitInitialGit(cwd, preview.fingerprint, []), /重新预览/)
  assert.deepEqual(await readdir(cwd), ['README.md'])
  await rm(newFile)

  const {head} = await service.commitInitialGit(cwd, preview.fingerprint, [])
  assert.equal(git('-C', cwd, 'ls-tree', '-r', 'HEAD'), '')
  const opened = await service.openStandalone(request)
  const ready = await service.get(opened.id)
  assert.equal(ready.baseCommit, head, ready.error)
  assert.equal(new Set(ready.routes.map(route => route.cwd)).size, 2)
  for (const route of ready.routes) {
    assert.notEqual(route.cwd, cwd)
    assert.equal(route.phase, 'idle', route.error)
    assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), head)
    assert.equal(git('-C', route.cwd, 'ls-tree', '-r', 'HEAD'), '')
  }
  assert.equal(fake.createAttempts.length, 2)
  assert.deepEqual(fake.deliveries, [])
})

test('continues the adopted conversation from a legacy merge receipt without sending a message', async (t) => {
  const {root, cwd, fake, service, options, git} = await fixture(t)
  git('restore', '--', 'README.md')
  const base = git('rev-parse', 'HEAD')
  const target = join(root, 'release')
  git('worktree', 'add', '-q', '-b', 'release', target)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'merge-continuation', layout: 'dual', cwd})
  const route = (await service.get(opened.id)).routes[1]
  fake.session(route.sessionId).model = modelA
  await writeFile(join(route.cwd, 'README.md'), 'merged from the adopted window\n')
  git('-C', route.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qam', 'Ready to merge')
  const result = await completePlan(service, fake, opened.id, route, 'explain-before-merge', 'This reply stays in the conversation.')
  const selected = await service.select(opened.id, route.id, result.id)
  const abandonedWorktree = join(root, 'abandoned-switch')
  await service.store.update(db => {
    const candidate = db.runs.find(run => run.id === opened.id).routes[1]
    candidate.workspaceAttempt = 4
    candidate.workspaceTransition = {choice: {mode: 'create'}, sourceSessionId: route.sessionId, sourceCwd: route.cwd,
      atSeq: result.endSeq, attempt: 4, allocated: {...candidate.allocatedWorktree, path: abandonedWorktree, branch: 'abandoned'}}
  })
  await assert.rejects(service.continueAfterMerge(opened.id, 'unconfirmed'), {code: 'bad-state'})
  const merged = await seedLegacyMerge(service, fake, git, opened.id, route.id,
    {targetCwd: target, targetBranch: 'release', continueInTarget: true})
  const mergeId = merged.id
  const savedEvents = await fake.native.readDurableEvents(route.sessionId)
  const sent = fake.deliveries.length

  const changed = join(target, 'added-after-merge')
  await writeFile(changed, 'target changed')
  await assert.rejects(service.continueAfterMerge(opened.id, mergeId), {code: 'source-changed'})
  await rm(changed)
  fake.failCreate.add(route.title)
  await assert.rejects(service.continueAfterMerge(opened.id, mergeId), /Fixture directory refused/)
  const pending = await service.get(opened.id)
  assert.equal(pending.selection.sessionId, route.sessionId)
  assert.equal(pending.merges.at(-1).status, 'applied')
  assert.equal(git('-C', target, 'rev-parse', 'HEAD'), merged.target.head)

  const restarted = new ComparisonService({}, options)
  const [continued, repeated] = await Promise.all([
    restarted.continueAfterMerge(opened.id, mergeId), restarted.continueAfterMerge(opened.id, mergeId),
  ])
  const resumed = continued.run.routes.find(item => item.id === route.id)
  assert.equal(continued.routeId, route.id)
  assert.equal(repeated.sessionId, continued.sessionId)
  assert.equal(resumed.attempt, 5)
  assert.equal(resumed.workspaceTransition, undefined)
  assert.ok(continued.run.retainedWorktrees.some(worktree => worktree.path === abandonedWorktree && worktree.routeId === route.id))
  assert.notEqual(resumed.sessionId, route.sessionId)
  assert.equal(resumed.cwd, target)
  assert.equal(resumed.branch, 'release')
  assert.equal(continued.run.selection.sessionId, resumed.sessionId)
  assert.equal(continued.run.selection.decisionId, selected.run.selection.decisionId)
  assert.equal(continued.run.merges.at(-1).targetSessionId, resumed.sessionId)
  assert.equal(resumed.priorAttempts.at(-1).sessionId, route.sessionId)
  assert.equal(resumed.priorAttempts.at(-1).result.id, result.id)
  assert.deepEqual(await fake.native.readDurableEvents(resumed.sessionId), savedEvents)
  assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'merged from the adopted window\n')
  assert.equal(git('rev-parse', 'HEAD'), base)
  assert.equal(fake.deliveries.length, sent)
  assert.deepEqual(fake.createAttempts.filter(input => input.mergeContinuation).map(input => input.sessionId),
    [resumed.sessionId, resumed.sessionId], 'a retry after partial success reuses the prepared native ID')
  git('-C', target, 'switch', '-qc', 'unrelated-release')
  await assert.rejects(restarted.continueAfterMerge(opened.id, mergeId), {code: 'source-changed'})
  git('-C', target, 'switch', '-q', 'release')
  assert.equal((await restarted.continueAfterMerge(opened.id, mergeId)).sessionId, resumed.sessionId)
})

test('native standalone defaults to the project in window 1 and independent worktrees from one commit', async (t) => {
  const {cwd, fake, service, git} = await fixture(t)
  const head = git('rev-parse', 'HEAD')
  const index = await readFile(join(cwd, '.git', 'index'))
  await service.saveSettings({...await service.settings(), defaultLayout: 'triple'})
  fake.beforeCreate.set('窗口 2', () => {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
      'commit', '--allow-empty', '-qm', 'Project moved after the first independent checkout')
  })
  const request = {nativeWorkbench: true, clientRequestId: 'standalone-independent', cwd}
  const opened = await service.openStandalone(request)
  const ready = await service.get(opened.id)
  assert.equal(ready.baseCommit, head)
  assert.notEqual(git('rev-parse', 'HEAD'), head)
  assert.equal(ready.routes[0].cwd, cwd)
  assert.equal(ready.routes[0].workspace.mode, 'current')
  assert.equal(new Set(ready.routes.map(route => route.repoRoot)).size, 3)
  const registered = git('worktree', 'list', '--porcelain').split('\n')
  const commonDir = git('rev-parse', '--path-format=absolute', '--git-common-dir')
  for (const route of ready.routes.slice(1)) {
    assert.equal(route.phase, 'idle', route.error)
    assert.ok(registered.includes(`worktree ${route.repoRoot}`))
    assert.equal(git('-C', route.cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'), commonDir)
    assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), head)
    assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'common original\n')
  }
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  const resumed = await service.openStandalone(request)
  assert.deepEqual(resumed.routes.map(route => route.cwd), ready.routes.map(route => route.cwd))
  assert.equal(fake.createAttempts.length, 3)
})

test('adopting an independent native window preserves both variants and resumes the same session after restart', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  const head = git('rev-parse', 'HEAD')
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'standalone-adopt', cwd, layout: 'dual'})
  const [first, second] = (await service.get(opened.id)).routes
  fake.session(first.sessionId).model = modelA
  fake.session(second.sessionId).model = modelB
  const sent = await service.followup(opened.id, {clientRequestId: 'standalone-variants',
    routeIds: [first.id, second.id], text: 'Try two implementations'})
  await writeFile(join(first.cwd, 'README.md'), 'window 1 variant\n')
  git('add', 'README.md')
  const index = await readFile(join(cwd, '.git', 'index'))
  await writeFile(join(second.cwd, 'README.md'), 'window 2 variant\n')
  for (const route of sent.routes) {
    fake.complete(route.sessionId, route.dispatches.at(-1).requestId, `Variant from ${route.title}`)
  }
  const current = await service.get(opened.id)
  const result = current.routes[1].result
  const adopted = await service.select(opened.id, second.id, result.id)
  assert.equal(adopted.sessionId, second.sessionId)
  assert.equal(adopted.cwd, second.cwd)
  assert.equal(adopted.run.selection.resultId, result.id)
  assert.equal(adopted.run.appliedResult, undefined)

  const restarted = new ComparisonService({}, options)
  const restored = await restarted.get(opened.id)
  assert.equal(restored.selection.sessionId, second.sessionId)
  assert.equal((await restarted.list(second.sessionId, 'standalone')).continuationSessionId, second.sessionId)
  assert.ok(restored.routes.every(route => !route.cleanedAt))
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  assert.equal(await readFile(join(first.cwd, 'README.md'), 'utf8'), 'window 1 variant\n')
  assert.equal(await readFile(join(second.cwd, 'README.md'), 'utf8'), 'window 2 variant\n')
  await restarted.followup(opened.id, {clientRequestId: 'continue-adopted', routeIds: [second.id], text: 'Continue with this implementation'})
  assert.equal(fake.deliveries.at(-1).sessionId, second.sessionId)
  const delivered = fake.deliveries.length
  await restarted.followup(opened.id, {clientRequestId: 'expanded-broadcast', routeIds: [first.id, second.id], text: 'Ask both again'})
  const recorded = (await restarted.get(opened.id)).broadcasts.find(batch => batch.id === 'expanded-broadcast')
  assert.deepEqual(recorded.routeIds, [first.id, second.id])
  assert.deepEqual(fake.deliveries.slice(delivered).map(item => item.sessionId).sort(), [first.sessionId, second.sessionId].sort())
})

test('DSH workbench adoption retires previous replies and accepts only the next completed native turn', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const opened = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'result-adoption-turn-boundaries', cwd, layout: 'dual'})).id)
  const [a, b] = opened.routes
  fake.session(a.sessionId).model = modelA
  fake.session(b.sessionId).model = modelB
  const firstA = await completePlan(service, fake, opened.id, a, 'first-result-a', 'A first result')
  const firstB = await completePlan(service, fake, opened.id, b, 'first-result-b', 'B first result')
  const nativeB = fake.session(b.sessionId)
  begin(nativeB, 'Question already sent before adoption', 'b-delayed-native')
  nativeB.events.at(-1).surfaceOp = 'append'
  const first = await service.select(opened.id, a.id, firstA.id, true, undefined, null)
  const firstDecision = first.run.selection.decisionId
  assert.equal(first.run.selection.replyBoundaries.find(item => item.sessionId === b.sessionId).seq, nativeB.events.at(-1).seq)
  assert.equal((await service.select(opened.id, a.id, firstA.id, true, undefined, null)).run.selection.decisionId, firstDecision)
  await assert.rejects(service.select(opened.id, b.id, firstB.id, true, undefined, firstDecision), {code: 'comparison-old-result'})

  end(nativeB, 'An old question finishing after adoption')
  const delayed = await service.get(opened.id)
  assert.notEqual(delayed.routes[1].result.id, firstB.id)
  assert.equal(comparisonAdoptionEligibility(delayed, delayed.routes[1]), 'old')
  await assert.rejects(service.select(opened.id, b.id, delayed.routes[1].result.id, true, undefined, firstDecision), {code: 'comparison-old-result'})

  begin(nativeB, 'A new question in the unused window', 'b-new-native')
  nativeB.events.at(-1).surfaceOp = 'append'
  const during = await service.get(opened.id)
  assert.equal(comparisonAdoptionEligibility(during, during.routes[1]), 'old')
  end(nativeB, 'A new answer from B')
  const reloaded = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const refreshed = await reloaded.get(opened.id)
  const freshB = refreshed.routes[1].result
  assert.equal(comparisonAdoptionEligibility(refreshed, refreshed.routes[1]), 'eligible')
  await assert.rejects(reloaded.select(opened.id, b.id, freshB.id, true, undefined, null), {code: 'comparison-stale-selection'})
  const second = await reloaded.select(opened.id, b.id, freshB.id, true, undefined, firstDecision)
  const secondDecision = second.run.selection.decisionId
  assert.notEqual(secondDecision, firstDecision)
  assert.equal(comparisonAdoptionEligibility(second.run, second.run.routes[0]), 'old')
  assert.equal(comparisonAdoptionEligibility(second.run, second.run.routes[1]), 'adopted')

  const updateB = await completePlan(reloaded, fake, opened.id, b, 'second-result-b', 'B second adopted result')
  const third = await reloaded.select(opened.id, b.id, updateB.id, true, undefined, secondDecision)
  assert.equal(third.run.selection.resultId, updateB.id)
  assert.deepEqual(third.run.selectionHistory.map(item => item.resultId), [firstA.id, freshB.id])
  assert.deepEqual(third.run.routes.map(route => [route.sessionId, route.cwd, route.branch]),
    opened.routes.map(route => [route.sessionId, route.cwd, route.branch]))
  assert.equal(git('branch', '--show-current'), 'main')
})

test('DSH rc.5 flat user messages keep pre-adoption queued work old and unlock a completed new broadcast', async t => {
  const {cwd, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', chatOnly: true, clientRequestId: 'rc5-flat-broadcast'})).id)
  const [a, b] = run.routes
  fake.session(a.sessionId).model = modelA
  const session = fake.session(b.sessionId)
  session.model = modelB
  const answerA = await completePlan(service, fake, run.id, a, 'pick-a', 'First answer from A')
  const pending = await service.followup(run.id, {clientRequestId: 'older-broadcast', routeIds: [b.id], text: 'First question'})
  function completeFlat(requestId, text) {
    const message = session.queue.find(item => item.source.rpcId === requestId)
    assert.ok(message)
    session.queue.splice(session.queue.indexOf(message), 1)
    append(session, 'turn/start', {turn: ++session.turn})
    append(session, 'agent/inbox/spliced', {target: 'next-turn', start: 0, removedCount: 1, inserted: []})
    append(session, 'user/message', {role: 'user', id: message.id, source: message.source, content: message.content}).surfaceOp = 'append'
    append(session, 'assistant/message', {turn: session.turn, step: 1, message: {role: 'assistant', content: blocks(text)}}).surfaceOp = 'append'
    append(session, 'turn/end', {turn: session.turn, reason: {kind: 'completed'}})
  }
  const queuedSeq = session.events.at(-1).seq
  const {run: selected} = await service.select(run.id, a.id, answerA.id, true)
  completeFlat(pending.routes[1].dispatches.at(-1).requestId, 'Earlier answer from B')
  const old = await service.get(run.id)
  assert.equal(old.routes[1].result.adoptionRequest?.seq, queuedSeq)
  assert.equal(comparisonAdoptionEligibility(old, old.routes[1]), 'old')
  const roundDecisionId = selected.selection.decisionId
  await service.prepareAdoptionRound(run.id, roundDecisionId)
  const next = await service.followup(run.id, {clientRequestId: 'new-broadcast', roundDecisionId, routeIds: [a.id, b.id], text: 'New question'})
  const newQueuedSeq = session.events.at(-1).seq
  completeFlat(next.routes[1].dispatches.at(-1).requestId, 'New answer from B')
  const completed = await service.get(run.id)
  assert.equal(completed.routes[1].result.adoptionRequest?.seq, newQueuedSeq)
  assert.equal(comparisonAdoptionEligibility(completed, completed.routes[1]), 'eligible')
  const winner = await service.select(run.id, b.id, completed.routes[1].result.id, true, undefined, selected.selection.decisionId)
  assert.equal(winner.run.selection.routeId, b.id)
  append(session, 'turn/start', {turn: ++session.turn})
  const direct = append(session, 'user/message', {role: 'user', id: 'composer-message', source: {kind: 'user'}, content: blocks('Refine it')})
  direct.surfaceOp = 'append'
  append(session, 'assistant/message', {turn: session.turn, step: 1, message: {role: 'assistant', content: blocks('Updated native reply')}}).surfaceOp = 'append'
  append(session, 'turn/end', {turn: session.turn, reason: {kind: 'completed'}})
  const continued = await service.get(run.id)
  assert.deepEqual(continued.routes[1].result.replies, ['Updated native reply'])
  assert.equal(continued.routes[1].result.adoptionRequest?.seq, direct.seq)
  assert.equal(comparisonAdoptionEligibility(continued, continued.routes[1]), 'eligible')
})

test('DSH rc.5 journal backfill never attributes a later completed turn to a flat message outside that turn', async t => {
  const {cwd, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', clientRequestId: 'rc5-journal-boundaries'})).id)
  const [a, b] = run.routes
  fake.session(a.sessionId).model = modelA
  const session = fake.session(b.sessionId)
  session.model = modelB
  const answerA = await completePlan(service, fake, run.id, a, 'first-answer-a', 'First answer from A')
  await service.select(run.id, a.id, answerA.id, true)
  begin(session, 'Question in the native composer', 'malformed-journal')
  session.events.at(-1).surfaceOp = 'append'
  end(session, 'Stored answer without linked request')
  const result = (await service.get(run.id)).routes[1].result
  const user = session.events.find(event => event.type === 'user/message')
  const message = {role: 'user', ...user.data.message}
  const prefix = session.events.slice(0, session.events.findIndex(event => event.type === 'turn/start'))
  const start = ['turn/start', {turn: 1}]
  const close = ['turn/end', {turn: 1, reason: {kind: 'completed'}}]
  const outside = ['user/message', message]
  const unrelated = [['turn/start', {turn: 2}], ['turn/end', {turn: 2, reason: {kind: 'completed'}}]]
  for (const [name, journal] of [
    ['after an already closed turn', [start, close, outside, ...unrelated]],
    ['interrupted turn followed by another completion', [start, outside, ['turn/end', {turn: 1, reason: {kind: 'error'}}], ...unrelated]],
    ['unclosed turn superseded by another start', [start, outside, ...unrelated]],
  ]) {
    session.events = structuredClone(prefix)
    for (const [type, data] of journal) {
      const event = append(session, type, data)
      if (type === 'user/message') event.surfaceOp = 'append'
    }
    await service.store.update(db => {
      const route = db.runs.find(candidate => candidate.id === run.id).routes[1]
      const saved = {...result, endSeq: session.events.at(-1).seq}
      delete saved.adoptionRequest
      route.result = saved
      route.dispatches.find(dispatch => dispatch.result?.id === result.id).result = saved
    })
    const reopened = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
    const restored = await reopened.get(run.id)
    assert.equal(restored.routes[1].result.id, result.id, name)
    assert.equal(restored.routes[1].result.adoptionRequest, undefined, name)
    assert.equal(comparisonAdoptionEligibility(restored, restored.routes[1]), 'old', name)
  }
})

test('legacy DSH adoption dates are compared with native user requests, not result capture time', async t => {
  const {cwd, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const opened = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'legacy-result-adoption', cwd, layout: 'dual'})).id)
  const [a, b] = opened.routes
  fake.session(a.sessionId).model = modelA
  const firstA = await completePlan(service, fake, opened.id, a, 'legacy-result-a', 'A restored result')
  const first = await service.select(opened.id, a.id, firstA.id, true)
  const selectedAt = Date.parse(first.run.selection.selectedAt)
  await service.store.update(db => { delete db.runs.find(run => run.id === opened.id).selection.replyBoundaries })
  const nativeB = fake.session(b.sessionId)
  const reply = (requestId, time) => {
    begin(nativeB, requestId, requestId)
    Object.assign(nativeB.events.at(-1), {surfaceOp: 'append', time})
    end(nativeB, 'Reply for ' + requestId)
  }
  reply('legacy-old-request', selectedAt - 100)
  const old = await service.get(opened.id)
  assert.equal(old.routes[1].result.adoptionRequest.time, selectedAt - 100)
  assert.equal(comparisonAdoptionEligibility(old, old.routes[1]), 'old')
  reply('legacy-new-request', selectedAt + 1)
  const fresh = await service.get(opened.id)
  await service.store.update(db => {
    const route = db.runs.find(run => run.id === opened.id).routes[1]
    delete route.result.adoptionRequest
    delete route.dispatches.at(-1).result.adoptionRequest
  })
  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const hydrated = await restarted.get(opened.id)
  assert.equal(hydrated.routes[1].result.adoptionRequest.time, selectedAt + 1)
  const next = await restarted.select(opened.id, b.id, fresh.routes[1].result.id, true)
  assert.equal(next.run.selection.routeId, b.id)
})

test('DSH adoption and mainline integration preserve both worktree histories across successive rounds', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  const opened = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'two-round-integration', cwd, layout: 'dual'})).id)
  const [a, b] = opened.routes
  fake.session(a.sessionId).model = modelA
  fake.session(b.sessionId).model = modelB
  const cleanupsNeverAuthorized = async () => {
    for (const route of [a, b]) {
      assert.ok((await lstat(route.cwd)).isDirectory())
      assert.equal(git('-C', route.cwd, 'branch', '--show-current'), route.branch)
    }
  }
  const commitWindow = async (route, file) => {
    await writeFile(join(route.cwd, file), file + '\n')
    git('-C', route.cwd, 'add', '--', file)
    git('-C', route.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', `Save ${file}`)
    return git('-C', route.cwd, 'rev-parse', 'HEAD')
  }
  const adoptAndMerge = async (route, resultId, expectedDecisionId) => {
    const selected = await service.select(opened.id, route.id, resultId, true, undefined, expectedDecisionId)
    const preview = await service.previewIntegration(opened.id, [route.id], undefined, resultId, true)
    assert.equal(preview.canApply, true, preview.reason)
    const merge = await service.applyIntegration(opened.id, preview.fingerprint, [route.id], undefined, resultId, true)
    assert.equal(merge.applied, true, merge.error)
    assert.equal(merge.receipt.decisionId, selected.run.selection.decisionId)
    const continued = await service.continueAfterIntegration(opened.id, merge.receipt.id)
    assert.equal(continued.run.routes.find(item => item.id === route.id).cwd, cwd)
    return {decisionId: selected.run.selection.decisionId, receiptId: merge.receipt.id}
  }

  const headA = await commitWindow(a, 'first-window.txt')
  const resultA = await completePlan(service, fake, opened.id, a, 'first-integrated-result', 'Completed A changes')
  const oldResultB = await completePlan(service, fake, opened.id, b, 'unused-old-result', 'Old B result')
  const first = await adoptAndMerge(a, resultA.id, null)
  await cleanupsNeverAuthorized()
  assert.equal(git('rev-parse', 'HEAD'), headA)
  await assert.rejects(service.select(opened.id, b.id, oldResultB.id, true, undefined, first.decisionId), {code: 'comparison-old-result'})

  const headB = await commitWindow(b, 'second-window.txt')
  const nativeB = fake.session(b.sessionId)
  begin(nativeB, 'Continue directly in window B', 'second-integrated-result')
  nativeB.events.at(-1).surfaceOp = 'append'
  end(nativeB, 'B new changes')
  const resultB = (await service.get(opened.id)).routes[1].result
  const second = await adoptAndMerge(b, resultB.id, first.decisionId)
  assert.notEqual(second.decisionId, first.decisionId)
  await cleanupsNeverAuthorized()
  assert.equal(git('-C', b.cwd, 'rev-parse', 'HEAD'), headB)
  git('merge-base', '--is-ancestor', headA, 'HEAD')
  git('merge-base', '--is-ancestor', headB, 'HEAD')
  assert.equal(await readFile(join(cwd, 'first-window.txt'), 'utf8'), 'first-window.txt\n')
  assert.equal(await readFile(join(cwd, 'second-window.txt'), 'utf8'), 'second-window.txt\n')

  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const after = await restarted.get(opened.id)
  assert.deepEqual(after.integrations.map(record => [record.id, record.decisionId]),
    [[first.receiptId, first.decisionId], [second.receiptId, second.decisionId]])
  assert.equal(after.selection.decisionId, second.decisionId)
  assert.equal(after.selection.routeId, b.id)
  assert.equal(after.retainedWorktrees.filter(tree => tree.path === a.cwd || tree.path === b.cwd).length, 2)
  await assert.rejects(restarted.continueAfterIntegration(opened.id, first.receiptId), {code: 'comparison-stale-selection'})
})

async function adoptedRoundFixture(t, keepSecondRunning = false) {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  const run = await service.get((await service.openStandalone({
    nativeWorkbench: true, requireGitChoice: true, cwd, layout: 'dual', clientRequestId: 'adopted-round',
  })).id)
  const [a, b] = run.routes
  fake.session(a.sessionId).model = modelA
  fake.session(b.sessionId).model = modelB
  async function commitFile(route, name) {
    await writeFile(join(route.cwd, name), name + '\n')
    git('-C', route.cwd, 'add', '--', name)
    git('-C', route.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', name)
    return git('-C', route.cwd, 'rev-parse', 'HEAD')
  }
  const winningHead = await commitFile(a, 'accepted-navigation')
  const unusedHead = await commitFile(b, 'rejected-colors')
  const broadcast = await service.followup(run.id, {clientRequestId: 'compare-navigation', routeIds: [a.id, b.id], text: 'First question'})
  for (const route of broadcast.routes) {
    const requestId = route.dispatches.at(-1).requestId
    if (keepSecondRunning && route.id === b.id) {
      const session = fake.session(route.sessionId)
      session.queue.splice(0)
      append(session, 'agent/inbox/spliced', {target: 'next-turn', start: 0, removedCount: 1, inserted: []})
      begin(session, 'First question', requestId)
    } else {
      fake.complete(route.sessionId, requestId, 'First reply from ' + route.title)
    }
  }
  const resultId = (await service.get(run.id)).routes[0].result.id
  const {run: selected} = await service.select(run.id, a.id, resultId, true, undefined, null)
  return {service, cwd, fake, git, a, b, runId: run.id, resultId, decisionId: selected.selection.decisionId,
    winningHead, unusedHead, commitFile, restart: () => new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})}
}

test('a running window can finish its old turn while ready recipients broadcast and retry from the adopted commit', async t => {
  const {service, fake, git, a, b, runId, decisionId, winningHead, restart} = await adoptedRoundFixture(t, true)
  const oldB = fake.session(b.sessionId)
  const before = fake.deliveries.length
  const prepared = await service.prepareAdoptionRound(runId, decisionId, [a.id])
  const nextA = prepared.routes[0]
  assert.notEqual(nextA.sessionId, a.sessionId)
  assert.equal(prepared.routes[1].sessionId, b.sessionId)
  assert.equal(prepared.adoptionRound.ready, false)
  assert.equal(git('-C', nextA.cwd, 'rev-parse', 'HEAD'), winningHead)
  const stillRunning = await service.prepareAdoptionRound(runId, decisionId)
  assert.equal(stillRunning.routes[1].sessionId, b.sessionId)
  assert.deepEqual(await service.getAdoptionRoundProgress(runId, decisionId), {
    runId, decisionId, readyCount: 1, total: 2, ready: false,
    waitingRoutes: [{id: b.id, title: b.title, generatedTitle: b.generatedTitle}],
  })

  const request = {clientRequestId: 'ready-recipient-only', routeIds: [a.id], text: 'Second question', roundDecisionId: decisionId}
  await assert.rejects(service.reserveFollowup(runId, {...request, routeIds: [a.id, b.id]}), {code: 'round-not-ready'})
  const reserved = await service.reserveFollowup(runId, request)
  const dispatch = reserved.routes[0].dispatches.at(-1)
  await service.cancel(runId, a.id, dispatch.id)
  const resumed = restart()
  await resumed.retryBroadcastTarget(runId, request.clientRequestId, a.id, dispatch.id)
  await resumed.followup(runId, request)
  assert.deepEqual(fake.deliveries.slice(before).map(item => item.sessionId), [nextA.sessionId])

  const reply = 'Second window finishes its original task'
  const endSeq = end(oldB, reply).seq
  const ready = await resumed.prepareAdoptionRound(runId, decisionId)
  const nextB = ready.routes[1]
  assert.equal(ready.adoptionRound.ready, true)
  assert.equal(ready.routes[0].sessionId, nextA.sessionId)
  assert.notEqual(nextB.sessionId, b.sessionId)
  assert.equal(git('-C', nextB.cwd, 'rev-parse', 'HEAD'), winningHead)
  assert.equal(nextB.inheritedThroughSeq, endSeq)
  assert.deepEqual(fake.session(nextB.sessionId).events[endSeq - 1].data.message.content, blocks(reply))
})

test('a stale multi-window broadcast cannot register against pre-adoption worktrees', async t => {
  const {service, runId, a, b} = await adoptedRoundFixture(t)
  const submission = {clientRequestId: 'bound-round-text', routeIds: [a.id, b.id], text: 'Second question'}
  await assert.rejects(service.reserveFollowup(runId, submission), {code: 'round-not-ready'})
  await assert.rejects(service.followup(runId, {...submission, routeIds: [b.id]}), {code: 'round-not-ready'})
  assert.ok(!(await service.get(runId)).broadcasts.some(batch => batch.id === submission.clientRequestId))
})

test('round broadcasts stay on their prepared branch through reservation, delivery and retry', async t => {
  const {service, git, fake, runId, a, b, decisionId, restart} = await adoptedRoundFixture(t)
  const before = fake.deliveries.length
  const prepared = await service.prepareAdoptionRound(runId, decisionId)
  const currentB = prepared.routes[1]
  const request = {clientRequestId: 'bound-round-text', routeIds: [a.id, b.id], text: 'Second question', roundDecisionId: decisionId}
  const reserved = await service.reserveFollowup(runId, request)
  const dispatch = reserved.routes[1].dispatches.at(-1)
  git('-C', currentB.cwd, 'switch', '-qc', 'different-checkout')
  const resumed = restart()
  const delivered = await resumed.followup(runId, request)
  assert.deepEqual(fake.deliveries.slice(before).map(item => item.sessionId), [prepared.routes[0].sessionId])
  assert.equal(delivered.routes[1].dispatches.at(-1).phase, 'not-sent')
  assert.match(delivered.routes[1].dispatches.at(-1).error, /分支或会话已变化/)
  await resumed.retryBroadcastTarget(runId, request.clientRequestId, b.id, dispatch.id, [])
  assert.equal(fake.deliveries.length, before + 1)
  git('-C', currentB.cwd, 'switch', '-q', currentB.branch)
  await resumed.retryBroadcastTarget(runId, request.clientRequestId, b.id, dispatch.id, [])
  assert.deepEqual(fake.deliveries.slice(before).map(item => item.sessionId), prepared.routes.map(route => route.sessionId))
})

test('two services reserving a round broadcast keep a single batch and one request per recipient', async t => {
  const {service, runId, decisionId, a, b, restart} = await adoptedRoundFixture(t)
  await service.prepareAdoptionRound(runId, decisionId)
  const request = {clientRequestId: 'shared-round-reservation', routeIds: [a.id, b.id], text: 'Second question', roundDecisionId: decisionId}
  await Promise.all([service.reserveFollowup(runId, request), restart().reserveFollowup(runId, request)])
  const saved = await service.store.readRun(runId)
  assert.equal(saved.broadcasts.filter(batch => batch.id === request.clientRequestId).length, 1)
  for (const route of saved.routes) assert.equal(route.dispatches.filter(item => item.broadcastId === request.clientRequestId).length, 1)
})

test('a new adoption round isolates every broadcast recipient and merges only the new winning code', async t => {
  const {service, cwd, fake, git, a, b, runId, resultId, decisionId, winningHead, unusedHead, commitFile, restart} =
    await adoptedRoundFixture(t)
  await commitFile({cwd}, 'target-only')
  const firstPreview = await service.previewIntegration(runId, [a.id], undefined, resultId, true)
  assert.equal(firstPreview.canApply, true, firstPreview.reason)
  const firstMerge = await service.applyIntegration(runId, firstPreview.fingerprint, [a.id], undefined, resultId, true)
  assert.equal(firstMerge.applied, true, firstMerge.error)
  const targetHead = firstMerge.receipt.after
  assert.notEqual(targetHead, winningHead, 'the adopted candidate and the integrated target are distinguishable')
  const continued = await service.continueAfterIntegration(runId, firstMerge.receipt.id)
  assert.equal(continued.run.routes[0].cwd, cwd)
  await writeFile(join(b.cwd, 'local-draft'), 'unfinished colors\n')

  const before = fake.deliveries.length
  const [prepared, simultaneous] = await Promise.all([
    service.prepareAdoptionRound(runId, decisionId), service.prepareAdoptionRound(runId, decisionId),
  ])
  const bindings = run => run.routes.map(({id, cwd, sessionId, branch}) => ({id, cwd, sessionId, branch}))
  assert.deepEqual(bindings(simultaneous), bindings(prepared))
  assert.equal(prepared.adoptionRound.baseCommit, targetHead)
  assert.equal(prepared.adoptionRound.decisionId, decisionId)
  assert.equal(prepared.selection.resultSessionId, a.sessionId)
  assert.equal(prepared.selection.sessionId, prepared.routes[0].sessionId)
  assert.equal(prepared.adoptionRound.ready, true)
  assert.deepEqual(new Set(prepared.adoptionRound.routeIds), new Set([a.id, b.id]))
  const registered = git('worktree', 'list', '--porcelain')
  const resumed = restart()
  assert.deepEqual(bindings(await resumed.prepareAdoptionRound(runId, decisionId)), bindings(prepared))
  assert.equal(git('worktree', 'list', '--porcelain'), registered)
  assert.equal(fake.deliveries.length, before, 'opening the multi-window view sends no prompt')
  for (const [index, route] of prepared.routes.entries()) {
    const previous = [a, b][index]
    assert.equal(route.id, previous.id)
    assert.equal(route.title, previous.title)
    assert.notEqual(route.cwd, cwd)
    assert.notEqual(route.cwd, previous.cwd)
    assert.notEqual(route.branch, previous.branch)
    assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), targetHead)
    assert.equal(git('-C', route.cwd, 'branch', '--show-current'), route.branch)
    assert.equal(git('-C', route.cwd, 'status', '--porcelain'), '')
    assert.ok((await fake.native.readDurableEvents(route.sessionId)).some(event =>
      event.type === 'assistant/message' && event.data.message.content[0].text === 'First reply from ' + route.title))
  }
  const [newA, newB] = prepared.routes
  assert.notEqual(newA.branch, newB.branch)
  assert.equal(git('-C', b.cwd, 'rev-parse', 'HEAD'), unusedHead)
  assert.equal(await readFile(join(b.cwd, 'local-draft'), 'utf8'), 'unfinished colors\n')

  const second = await resumed.followup(runId, {
    clientRequestId: 'compare-search', roundDecisionId: decisionId, routeIds: [a.id, b.id], text: 'Add search',
  })
  assert.deepEqual(new Set(fake.deliveries.slice(before).map(item => item.sessionId)), new Set([newA.sessionId, newB.sessionId]))
  await commitFile(newA, 'other-search')
  const finalHead = await commitFile(newB, 'winning-search')
  assert.equal(git('rev-parse', 'HEAD'), targetHead, 'both candidates can work without writing to the main branch')
  for (const route of second.routes) fake.complete(route.sessionId, route.dispatches.at(-1).requestId, 'Search from ' + route.title)
  const answerB = (await resumed.get(runId)).routes[1].result
  const adoptedB = await resumed.select(runId, b.id, answerB.id, true, undefined, decisionId)
  assert.notEqual(adoptedB.run.selection.decisionId, decisionId)
  const beforeStaleRequest = git('worktree', 'list', '--porcelain')
  await assert.rejects(resumed.prepareAdoptionRound(runId, decisionId))
  const delivered = fake.deliveries.length
  await assert.rejects(resumed.followup(runId, {
    clientRequestId: 'stale-round-broadcast', roundDecisionId: decisionId, routeIds: [a.id, b.id], text: 'Old tab',
  }))
  assert.equal(fake.deliveries.length, delivered)
  assert.equal(git('worktree', 'list', '--porcelain'), beforeStaleRequest)
  const secondPreview = await resumed.previewIntegration(runId, [b.id], undefined, answerB.id, true)
  assert.equal(secondPreview.canApply, true, secondPreview.reason)
  assert.deepEqual(secondPreview.steps[0].files, ['winning-search'])
  const secondMerge = await resumed.applyIntegration(runId, secondPreview.fingerprint, [b.id], undefined, answerB.id, true)
  assert.equal(secondMerge.applied, true, secondMerge.error)
  assert.equal(git('rev-parse', 'HEAD'), finalHead)
  assert.deepEqual(git('ls-tree', '--name-only', 'HEAD').split('\n'), ['README.md', 'accepted-navigation', 'target-only', 'winning-search'])
  assert.equal(git('-C', b.cwd, 'rev-parse', 'HEAD'), unusedHead)
  assert.equal(await readFile(join(b.cwd, 'local-draft'), 'utf8'), 'unfinished colors\n')
})

test('a new adoption round without merging uses the selected commit and preserves the original target', async t => {
  const {service, git, a, runId, decisionId, winningHead} = await adoptedRoundFixture(t)
  const originalMain = git('rev-parse', 'main')
  assert.notEqual(originalMain, winningHead)
  await writeFile(join(a.cwd, 'uncommitted-winner'), 'keep pending\n')
  const before = git('worktree', 'list', '--porcelain')
  await assert.rejects(service.prepareAdoptionRound(runId, decisionId), {code: 'worktree-dirty'})
  assert.equal(git('worktree', 'list', '--porcelain'), before)
  assert.equal(await readFile(join(a.cwd, 'uncommitted-winner'), 'utf8'), 'keep pending\n')
  await rm(join(a.cwd, 'uncommitted-winner'))
  const ready = await service.prepareAdoptionRound(runId, decisionId)
  assert.deepEqual(ready.routes.map(route => git('-C', route.cwd, 'rev-parse', 'HEAD')), [winningHead, winningHead])
  assert.equal(git('rev-parse', 'main'), originalMain)
})

test('a new adoption round retains its integrated commit after the same target branch advances', async t => {
  const {service, cwd, git, a, runId, resultId, decisionId, commitFile, restart} = await adoptedRoundFixture(t)
  const preview = await service.previewIntegration(runId, [a.id], undefined, resultId, true)
  const merged = await service.applyIntegration(runId, preview.fingerprint, [a.id], undefined, resultId, true)
  assert.equal(merged.applied, true, merged.error)
  await service.continueAfterIntegration(runId, merged.receipt.id)
  const newer = await commitFile({cwd}, 'later-mainline-work')
  const originalCheckouts = git('worktree', 'list', '--porcelain')
  const resumed = restart()
  git('switch', '-qc', 'other-target')
  await assert.rejects(resumed.prepareAdoptionRound(runId, decisionId), {code: 'source-changed'})
  git('switch', '-q', 'main')
  git('reset', '--hard', merged.receipt.before)
  await assert.rejects(resumed.prepareAdoptionRound(runId, decisionId), {code: 'source-changed'})
  git('reset', '--hard', newer)
  assert.equal(git('worktree', 'list', '--porcelain'), originalCheckouts)
  const ready = await resumed.prepareAdoptionRound(runId, decisionId)
  assert.deepEqual(ready.routes.map(route => git('-C', route.cwd, 'rev-parse', 'HEAD')),
    [merged.receipt.after, merged.receipt.after])
  assert.equal(git('rev-parse', 'main'), newer)
})

test('a worktree switch during broadcast reservation cannot deliver to the replacement session', async t => {
  const {cwd, fake, service: shared, options} = await fixture(t)
  const openService = () => new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const service = openService()
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'broadcast-bindings', cwd, layout: 'dual'})).id)
  const [route, other] = run.routes
  fake.session(route.sessionId).model = modelA
  fake.session(other.sessionId).model = modelB
  const readModel = fake.native.readSelectedModel
  const switcher = openService()
  let moved = false
  t.mock.method(fake.native, 'readSelectedModel', async (...args) => {
    if (args[0] === route.sessionId && !moved) {
      moved = true
      await switcher.setWorktree(run.id, route.id, {mode: 'create'})
    }
    return readModel(...args)
  })
  const submission = {clientRequestId: 'bound-recipients', routeIds: [other.id, route.id], text: 'Inspect this checkout'}
  await assert.rejects(service.followup(run.id, submission), {code: 'broadcast-changed'})
  const current = await service.store.readRun(run.id)
  assert.notEqual(current.routes[0].sessionId, route.sessionId)
  assert.ok(!current.broadcasts?.some(batch => batch.id === submission.clientRequestId))
  assert.ok(current.routes.every(item => !item.dispatches.some(dispatch => dispatch.broadcastId === submission.clientRequestId)))
  assert.equal(fake.deliveries.length, 0)
  await service.followup(run.id, submission)
  assert.deepEqual(fake.deliveries.map(item => item.sessionId).sort(), current.routes.map(item => item.sessionId).sort())
})

test('a new adoption round resumes interrupted session creation before admitting a broadcast', async t => {
  const {service, fake, git, a, b, runId, decisionId, winningHead, restart} = await adoptedRoundFixture(t)
  const request = {clientRequestId: 'after-round-recovery', routeIds: [a.id, b.id], text: 'Next question', roundDecisionId: decisionId}
  const deliveries = fake.deliveries.length
  const expected = {runId, decisionId, total: 2, readyCount: 0, ready: false}
  assert.deepEqual(await service.getAdoptionRoundProgress(runId, decisionId), expected)
  await assert.rejects(service.getAdoptionRoundProgress(runId, 'previous-decision'), {code: 'comparison-stale-selection'})

  let release, entered
  const hold = new Promise(resolve => { release = resolve })
  const creatingSecond = new Promise(resolve => { entered = resolve })
  fake.beforeCreate.set(b.title, () => { entered(); return hold })
  fake.failCreate.add(b.title)
  const preparing = service.prepareAdoptionRound(runId, decisionId)
  try {
    await Promise.race([creatingSecond, preparing.then(() => assert.fail('second window was not prepared'))])
    const progress = await Promise.race([service.getAdoptionRoundProgress(runId, decisionId), delay(2000, null, {ref: false})])
    assert.deepEqual(progress, {...expected, readyCount: 1, activeRoute: {id: b.id, title: b.title, generatedTitle: b.generatedTitle}},
      'progress remains readable while session creation holds the run lock')
  } finally {
    release()
    await assert.rejects(preparing)
  }
  const partial = {...expected, readyCount: 1}
  assert.deepEqual(await service.getAdoptionRoundProgress(runId, decisionId), partial)
  assert.equal(fake.deliveries.length, deliveries)
  const resumed = restart()
  assert.deepEqual(await resumed.getAdoptionRoundProgress(runId, decisionId), partial)
  const ready = await resumed.prepareAdoptionRound(runId, decisionId)
  assert.deepEqual(await resumed.getAdoptionRoundProgress(runId, decisionId), {...expected, readyCount: 2, ready: true})
  assert.deepEqual(ready.routes.map(route => git('-C', route.cwd, 'rev-parse', 'HEAD')), [winningHead, winningHead])
  const checkouts = git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree '))
  assert.equal(checkouts.length, 5, 'a retry leaves just the main checkout and the two complete generations')
  await resumed.followup(runId, request)
  assert.deepEqual(new Set(fake.deliveries.slice(deliveries).map(item => item.sessionId)), new Set(ready.routes.map(item => item.sessionId)))
})

test('a new adoption round for a text-only workbench keeps both conversations and the project directory', async t => {
  const {root, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const cwd = join(root, 'notes')
  await mkdir(cwd)
  const opened = await service.openStandalone({clientRequestId: 'round-without-git', cwd, nativeWorkbench: true,
    requireGitChoice: true, layout: 'dual', chatOnly: true})
  const run = await service.get(opened.id)
  assert.equal(run.chatOnly, true)
  const [a, b] = run.routes
  fake.session(a.sessionId).model = modelA
  fake.session(b.sessionId).model = modelB
  const reply = await completePlan(service, fake, run.id, a, 'first-chat', 'First discussion')
  const {run: selected} = await service.select(run.id, a.id, reply.id, true)
  const ready = await service.prepareAdoptionRound(run.id, selected.selection.decisionId)
  assert.deepEqual(ready.routes.map(route => [route.sessionId, route.cwd]), [[a.sessionId, cwd], [b.sessionId, cwd]])
  assert.deepEqual(await readdir(cwd), [])
})

test('detaching or cleaning the last unbound window does not leave round readiness stale', async t => {
  const {service, runId, a, b, decisionId} = await adoptedRoundFixture(t)
  await service.prepareAdoptionRound(runId, decisionId, [a.id])
  assert.deepEqual(await service.getAdoptionRoundProgress(runId, decisionId),
    {runId, decisionId, total: 2, readyCount: 1, ready: false})
  await service.setWorkbenchWindowAttached(runId, b.id, false)
  assert.deepEqual(await service.getAdoptionRoundProgress(runId, decisionId),
    {runId, decisionId, total: 1, readyCount: 1, ready: true},
    'detaching the last pending window completes the round for the remaining candidates')
  await service.setWorkbenchWindowAttached(runId, b.id, true)
  assert.deepEqual(await service.getAdoptionRoundProgress(runId, decisionId),
    {runId, decisionId, total: 2, readyCount: 1, ready: false},
    'reattaching the window restores its pending binding')
})

test('a new adoption round prepares added windows without moving existing work or recreating a reattached window', async t => {
  const {service, fake, git, a, b, runId, decisionId, winningHead, commitFile} = await adoptedRoundFixture(t)
  const ready = await service.prepareAdoptionRound(runId, decisionId)
  const [currentA, currentB] = ready.routes
  const activeHead = await commitFile(currentA, 'ongoing-work')
  await writeFile(join(currentB.cwd, 'unfinished-work'), 'in progress\n')
  await service.resizeWorkbench(runId, 'triple', [a.id, b.id], [])
  assert.deepEqual(await service.getAdoptionRoundProgress(runId, decisionId),
    {runId, decisionId, total: 3, readyCount: 2, ready: false})
  const added = (await service.get(runId)).routes[2]
  fake.session(added.sessionId).model = modelA
  const expanded = await service.prepareAdoptionRound(runId, decisionId)
  const [expandedA, expandedB, expandedC] = expanded.routes
  assert.deepEqual(expanded.adoptionRound.routeIds, [a.id, b.id, added.id])
  assert.equal(expandedA.sessionId, currentA.sessionId)
  assert.equal(expandedB.sessionId, currentB.sessionId)
  assert.notEqual(expandedC.cwd, added.cwd)
  assert.equal(git('-C', expandedA.cwd, 'rev-parse', 'HEAD'), activeHead)
  assert.equal(await readFile(join(expandedB.cwd, 'unfinished-work'), 'utf8'), 'in progress\n')
  assert.equal(git('-C', expandedC.cwd, 'rev-parse', 'HEAD'), winningHead)

  const registered = git('worktree', 'list', '--porcelain')
  await service.setWorkbenchWindowAttached(runId, added.id, false)
  const withoutC = await service.prepareAdoptionRound(runId, decisionId)
  assert.deepEqual(withoutC.adoptionRound.routeIds, [a.id, b.id])
  await service.setWorkbenchWindowAttached(runId, added.id, true)
  const reattached = await service.prepareAdoptionRound(runId, decisionId)
  assert.equal(reattached.routes[2].sessionId, expandedC.sessionId)
  assert.deepEqual(reattached.adoptionRound.routeIds, [a.id, b.id, added.id])
  assert.equal(git('worktree', 'list', '--porcelain'), registered)
  const before = fake.deliveries.length
  await service.followup(runId, {clientRequestId: 'expanded-round-broadcast', roundDecisionId: decisionId,
    routeIds: [a.id, b.id, added.id], text: 'Check all three solutions'})
  assert.deepEqual(fake.deliveries.slice(before).map(item => item.sessionId).sort(), expanded.routes.map(route => route.sessionId).sort())
})

test('a new adoption round in a task keeps the native mainline outside the candidate broadcast', async t => {
  const {cwd, fake, service: shared, options, run, route: a, result} = await taskAdoptionFixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const [mainline, , b] = run.routes
  fake.session(b.sessionId).model = modelB
  const {run: selected} = await service.select(run.id, a.id, result.id, true, undefined, null)
  const decisionId = selected.selection.decisionId
  const ready = await service.prepareAdoptionRound(run.id, decisionId)
  assert.deepEqual(new Set(ready.adoptionRound.routeIds), new Set([a.id, b.id]))
  assert.equal(ready.routes[0].sessionId, mainline.sessionId)
  assert.equal(ready.routes[0].cwd, cwd)
  assert.ok(ready.routes.slice(1).every(route => route.cwd !== cwd))
  const delivered = fake.deliveries.length
  const command = {clientRequestId: 'candidate-broadcast', roundDecisionId: decisionId, text: 'Change the project', routeIds: [a.id, b.id]}
  await assert.rejects(service.followup(run.id, {...command, routeIds: [mainline.id, ...command.routeIds]}))
  assert.equal(fake.deliveries.length, delivered)
  await service.followup(run.id, command)
  assert.deepEqual(new Set(fake.deliveries.slice(delivered).map(item => item.sessionId)),
    new Set(ready.routes.slice(1).map(route => route.sessionId)))
})

test('a bound workbench lists all repository worktrees and can create one without moving any session', async (t) => {
  const {root, cwd, fake, service, git} = await fixture(t)
  const external = join(root, 'external-checkout')
  git('worktree', 'add', '-q', '--detach', external, 'HEAD')
  await writeFile(join(external, 'README.md'), 'external commit\n')
  git('-C', external, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qam', 'External worktree commit')
  const externalHead = git('-C', external, 'rev-parse', 'HEAD')
  await writeFile(join(external, 'local.txt'), 'external changes\n')
  const settings = await service.settings()
  await service.saveSettings({...settings, worktree: {...settings.worktree, branchPrefix: 'review/'}})
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'standalone-manage-worktrees', cwd})
  const ready = await service.get(opened.id)
  assert.equal(ready.gitLaunch, true)
  const [first] = ready.routes
  await writeFile(join(first.cwd, 'README.md'), 'window changes\n')
  const status = await service.worktreeOptions(ready.id)
  assert.equal(status.projectWorktree, cwd)
  assert.equal(status.canCreate, true)
  assert.deepEqual(new Set(status.worktrees.map(tree => tree.path)),
    new Set([cwd, external, ...ready.routes.map(route => route.repoRoot)]))
  assert.deepEqual(status.worktrees.find(tree => tree.path === external), {path: external, branch: ''})
  assert.equal(status.worktrees.find(tree => tree.path === first.repoRoot)?.inUse, first.title)

  const head = git('rev-parse', 'HEAD')
  const index = await readFile(join(cwd, '.git', 'index'))
  const created = await service.createProjectWorktree(ready.id, {mode: 'create',
    baseRef: externalHead, branch: 'codex/manual-worktree', directoryName: 'manual-worktree'})
  assert.equal(basename(created.path), 'manual-worktree')
  assert.equal(created.branch, 'codex/manual-worktree')
  assert.equal(git('-C', created.path, 'rev-parse', 'HEAD'), externalHead)
  assert.equal(await readFile(join(created.path, 'README.md'), 'utf8'), 'external commit\n')
  assert.deepEqual((await service.worktreeOptions(ready.id)).worktrees.find(tree => tree.path === created.path), created)
  const automatic = await service.createProjectWorktree(ready.id, {mode: 'create'})
  assert.match(automatic.branch, /^review\//)
  assert.equal(git('-C', automatic.path, 'rev-parse', 'HEAD'), head)
  assert.equal(await readFile(join(automatic.path, 'README.md'), 'utf8'), 'common original\n')
  await assert.rejects(service.createProjectWorktree(ready.id, {mode: 'create', directoryName: 'manual-worktree'}), /目录已存在/)
  await assert.rejects(service.createProjectWorktree(ready.id, {mode: 'create', branch: 'codex/manual-worktree'}))

  const bindings = run => run.routes.map(({id, sessionId, cwd, repoRoot, branch}) => ({id, sessionId, cwd, repoRoot, branch}))
  assert.deepEqual(bindings(await service.get(ready.id)), bindings(ready))
  assert.equal(fake.createAttempts.length, ready.routes.length)
  assert.equal(fake.deliveries.length, 0)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.equal(await readFile(join(first.cwd, 'README.md'), 'utf8'), 'window changes\n')
  assert.equal(await readFile(join(external, 'local.txt'), 'utf8'), 'external changes\n')
})

test('adopted chat can confirm its first Git commit and continue the same window on an isolated branch', async (t) => {
  const {root, fake, service, options} = await fixture(t)
  const cwd = join(root, 'no-git')
  await mkdir(cwd)
  await writeFile(join(cwd, 'answer.txt'), '41\n')
  await writeFile(join(cwd, 'keep-local.txt'), 'local only\n')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, chatOnly: true,
    layout: 'dual', clientRequestId: 'implement-after-git', cwd})
  const [route, sibling] = (await service.get(opened.id)).routes
  fake.session(route.sessionId).model = modelA
  const sent = await service.followup(opened.id, {clientRequestId: 'no-git-plan', routeIds: [route.id], text: 'Plan the fix'})
  fake.complete(route.sessionId, sent.routes[0].dispatches.at(-1).requestId, 'Change answer.txt to 42')
  const result = (await service.get(opened.id)).routes[0].result
  const adopted = await service.select(opened.id, route.id, result.id)
  const args = [opened.id, route.id, route.sessionId, adopted.run.selection.decisionId]
  await assert.rejects(service.prepareImplementation(...args), {code: 'git-setup-required'})
  await assert.rejects(readFile(join(cwd, '.git', 'HEAD')), {code: 'ENOENT'})
  const previous = [process.env.GIT_AUTHOR_NAME, process.env.GIT_AUTHOR_EMAIL, process.env.GIT_COMMITTER_NAME, process.env.GIT_COMMITTER_EMAIL]
  const names = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']
  for (const [index, key] of names.entries()) process.env[key] = index % 2 ? 'test@example.org' : 'Test'
  t.after(() => names.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key]
    else process.env[key] = previous[index]
  }))
  const preview = await service.previewInitialGit(cwd)
  await assert.rejects(service.prepareImplementation(opened.id, route.id, route.sessionId, 'outdated-decision',
    {fingerprint: preview.fingerprint, paths: ['answer.txt']}), {code: 'bad-state'})
  await assert.rejects(readFile(join(cwd, '.git', 'HEAD')), {code: 'ENOENT'})
  fake.failCreate.add(route.title)
  await assert.rejects(service.prepareImplementation(...args, {fingerprint: preview.fingerprint, paths: ['answer.txt']}), /Fixture directory refused/)
  const pending = (await service.get(opened.id)).routes[0].implementationPreparation
  assert.equal((await service.get(opened.id)).selection.sessionId, route.sessionId)
  const restarted = new ComparisonService({}, options)
  const deliveries = fake.deliveries.length
  const prepared = await restarted.prepareImplementation(...args)
  const selected = prepared.run.routes[0]
  assert.equal(prepared.run.id, opened.id)
  assert.equal(selected.id, route.id)
  assert.equal(selected.cwd, pending.allocated.path)
  assert.notEqual(selected.sessionId, route.sessionId)
  assert.equal(prepared.run.routes[1].sessionId, sibling.sessionId)
  assert.equal(prepared.run.routes[1].cwd, cwd)
  assert.equal(prepared.run.selection.resultId, result.id)
  assert.equal(prepared.run.selection.sessionId, selected.sessionId)
  assert.equal(selected.priorAttempts[0].result.id, result.id)
  assert.ok(fake.session(selected.sessionId).events.some(event => JSON.stringify(event).includes('Change answer.txt to 42')))
  assert.equal(fake.deliveries.length, deliveries, 'preparation never sends an implementation instruction')
  await writeFile(join(selected.cwd, 'answer.txt'), '42\n')
  await completePlan(restarted, fake, opened.id, selected, 'continue-edits', 'Implemented and verified')
  const finished = await restarted.get(opened.id)
  assert.equal(finished.routes[0].dispatches.length, 1, 'inherited history is not a second dispatch')
  assert.equal(finished.routes[0].result.status, 'completed')
  assert.deepEqual(finished.routes[0].result.files, ['answer.txt'])
  assert.equal(await readFile(join(cwd, 'answer.txt'), 'utf8'), '41\n')
  assert.equal(await readFile(join(cwd, 'keep-local.txt'), 'utf8'), 'local only\n')
  assert.equal(execFileSync('git', ['-C', cwd, 'ls-files'], {encoding: 'utf8'}).trim(), 'answer.txt')
})

test('a newer reply after adoption requires selecting the current plan before preparing its worktree', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'implementation-plan-changed', cwd})
  const route = (await service.get(opened.id)).routes[0]
  fake.session(route.sessionId).model = modelA
  const original = await completePlan(service, fake, opened.id, route, 'original-plan', 'The original proposal')
  const adopted = await service.select(opened.id, route.id, original.id)
  const current = await completePlan(service, fake, opened.id, route, 'updated-discussion', 'The updated proposal')
  const count = fake.deliveries.length
  await assert.rejects(service.prepareImplementation(opened.id, route.id, route.sessionId, adopted.run.selection.decisionId),
    {code: 'comparison-stale-result'})
  assert.equal(fake.deliveries.length, count)
  const selected = await service.select(opened.id, route.id, current.id)
  const prepared = await service.prepareImplementation(opened.id, route.id, route.sessionId, selected.run.selection.decisionId)
  assert.equal(prepared.run.selection.resultId, current.id)
  assert.equal(fake.deliveries.length, count)
})

test('implementation preparation recovers after a failed fork and model changes while keeping existing files', async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, chatOnly: true,
    layout: 'dual', clientRequestId: 'implementation-reprepare', cwd})
  const route = (await service.get(opened.id)).routes[0]
  fake.session(route.sessionId).model = modelA
  const result = await completePlan(service, fake, opened.id, route, 'prepare-plan', 'Keep the full chosen plan')
  const adopted = await service.select(opened.id, route.id, result.id)
  const args = [opened.id, route.id, route.sessionId, adopted.run.selection.decisionId]
  fake.failCreate.add(route.title)
  await assert.rejects(service.prepareImplementation(...args), /Fixture directory refused/)
  const pending = (await service.get(opened.id)).routes[0].implementationPreparation
  const marker = join(pending.allocated.path, 'recover-this-output.txt')
  await writeFile(marker, 'Preserve the output in the pending worktree\n')
  await fake.native.selectLayoutModel(route.sessionId, modelB)
  await fake.native.selectLayoutModel(route.sessionId, modelA)
  const restarted = new ComparisonService({}, options)
  const deliveries = fake.deliveries.length
  const resumed = await restarted.prepareImplementation(...args)
  const selected = resumed.run.routes[0]
  assert.equal(resumed.run.selection.sessionId, selected.sessionId)
  assert.equal(selected.implementationPreparation, undefined)
  assert.equal(fake.deliveries.length, deliveries)
  assert.ok(fake.session(selected.sessionId).events.some(event => JSON.stringify(event).includes('Keep the full chosen plan')))
  assert.equal(await readFile(marker, 'utf8'), 'Preserve the output in the pending worktree\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
})

test('an older task workbench cannot prepare its worktree after the mainline adopted another workbench', async (t) => {
  const {fake, service} = await fixture(t)
  const first = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '',
    clientRequestId: 'older-task-workbench'})
  const a = first.routes[1]
  fake.session(a.sessionId).model = modelA
  const oldResult = await completePlan(service, fake, first.id, a, 'older-task-plan', 'Earlier adopted proposal')
  const older = await service.select(first.id, a.id, oldResult.id)
  const second = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '',
    clientRequestId: 'newer-task-workbench'})
  const b = second.routes[1]
  fake.session(b.sessionId).model = modelB
  const currentResult = await completePlan(service, fake, second.id, b, 'newer-task-plan', 'Current adopted proposal')
  await service.select(second.id, b.id, currentResult.id)
  const count = fake.deliveries.length
  await assert.rejects(service.prepareImplementation(first.id, a.id, a.sessionId, older.run.selection.decisionId),
    {code: 'comparison-stale-selection'})
  assert.equal((await service.list(sourceId)).continuationSessionId, b.sessionId)
  assert.equal(fake.deliveries.length, count)
})

test('a newer adoption during an older implementation fork keeps the mainline continuation and existing output', async (t) => {
  const {root, fake, service} = await fixture(t)
  const cwd = join(root, 'fork-race-project')
  await mkdir(cwd)
  await writeFile(join(cwd, 'answer.txt'), '41\n')
  fake.source.cwd = cwd
  append(fake.source, 'working-directory/change', {cwd})
  const first = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '',
    clientRequestId: 'fork-race-older'})
  const a = first.routes[1]
  fake.session(a.sessionId).model = modelA
  const oldResult = await completePlan(service, fake, first.id, a, 'fork-race-old-plan', 'Older plan awaiting a worktree')
  const older = await service.select(first.id, a.id, oldResult.id)
  const second = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '',
    clientRequestId: 'fork-race-newer'})
  const b = second.routes[1]
  fake.session(b.sessionId).model = modelB
  const currentResult = await completePlan(service, fake, second.id, b, 'fork-race-current-plan', 'New choice')
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim()
  git('init', '-q', '-b', 'main')
  git('add', 'answer.txt')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Initial')
  let forkPath
  fake.beforeCreate.set(a.title, async input => {
    if (!input.implementationContinuation) return
    forkPath = input.cwd
    await writeFile(join(forkPath, 'keep-fork-output.txt'), 'Pending fork output\n')
    await service.select(second.id, b.id, currentResult.id)
  })
  const count = fake.deliveries.length
  await assert.rejects(service.prepareImplementation(first.id, a.id, a.sessionId, older.run.selection.decisionId),
    {code: 'comparison-stale-selection'})
  assert.equal((await service.list(sourceId)).continuationSessionId, b.sessionId)
  assert.equal(fake.deliveries.length, count)
  assert.equal((await service.get(first.id)).routes[1].sessionId, a.sessionId)
  assert.equal(await readFile(join(forkPath, 'keep-fork-output.txt'), 'utf8'), 'Pending fork output\n')
})

test('legacy Git merge receipts survive restart and verification only accepts new target tests for the merged content', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  const targetTest = (callId, exitCode, workdir = cwd) => recordMergeTest(fake.source, cwd, callId, {exitCode, workdir})
  await targetTest('old-test-before-merge', 0)
  const opened = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'merge-verification', testCommand: 'npm test'})
  assert.equal(opened.phase, 'ready', opened.error ?? opened.waitReason)
  const route = opened.routes[1]
  fake.session(route.sessionId).model = modelB
  const sent = await service.followup(opened.id, {clientRequestId: 'merge-result', routeIds: [route.id], text: 'Implement the fix'})
  await writeFile(join(route.cwd, 'README.md'), 'verified candidate change\n')
  git('-C', route.cwd, 'add', 'README.md')
  git('-C', route.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Candidate implementation')
  const candidateHead = git('-C', route.cwd, 'rev-parse', 'HEAD')
  fake.complete(route.sessionId, sent.routes[1].dispatches.at(-1).requestId, 'Implemented and candidate tests passed', {testCommand: 'npm test'})
  await service.select(opened.id, route.id, (await service.get(opened.id)).routes[1].result.id)
  const applied = await seedLegacyMerge(service, fake, git, opened.id, route.id,
    {targetCwd: cwd, targetBranch: 'main', targetSessionId: sourceId})
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'verified candidate change\n')

  const restarted = new ComparisonService({}, options)
  const restored = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(restored.id, applied.id)
  assert.equal(restored.status, 'applied')
  assert.equal(restored.source.head, candidateHead)
  assert.equal(restored.target.head, candidateHead)
  assert.equal(restored.targetSessionId, sourceId)
  assert.equal(restored.verification.status, 'pending', 'candidate tests and old target tests do not verify the merge')
  assert.equal((await restarted.get(opened.id)).merges.length, 1)

  await targetTest('wrong-worktree-test', 0, route.cwd)
  assert.equal((await restarted.get(opened.id)).merges.at(-1).verification.status, 'pending')
  git('switch', '-qc', 'another-test-version', 'HEAD^')
  await targetTest('different-test-version', 0)
  git('switch', '-q', 'main')
  const mismatched = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(mismatched.targetChanged, false)
  assert.equal(mismatched.verification.status, 'pending')
  assert.match(mismatched.verification.note, /命令成功，执行版本与目标不符/)
  await recordMergeTest(fake.source, cwd, 'missing-witness', {witness: false})
  const unknown = (await restarted.get(opened.id)).merges.at(-1).verification
  assert.equal(unknown.status, 'pending')
  assert.match(unknown.note, /命令成功，目标版本待核验/)
  await recordMergeTest(fake.source, cwd, 'switch-and-return-during-execution', {during() {
    git('switch', '-q', 'another-test-version')
    git('switch', '-q', 'main')
  }})
  const interrupted = (await restarted.get(opened.id)).merges.at(-1).verification
  assert.equal(interrupted.status, 'pending')
  assert.equal(interrupted.evidence.provenance.checkout, undefined)
  await targetTest('failed-target-test', 1)
  assert.equal((await restarted.get(opened.id)).merges.at(-1).verification.status, 'failed')
  await targetTest('passed-target-test', 0)
  const verified = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(verified.verification.status, 'passed')
  assert.equal(verified.targetChanged, false)

  await writeFile(join(cwd, 'README.md'), 'unverified changes after merge\n')
  const changed = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(changed.targetChanged, true)
  assert.equal(changed.verification.status, 'passed', 'the historical result remains recorded with a changed-target marker')
  assert.equal(changed.id, applied.id)
  await restarted.store.update(db => {
    const saved = db.runs.find(item => item.id === opened.id).merges.at(-1)
    delete saved.verification.evidence.provenance.checkout
  })
  const legacy = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(legacy.verification.status, 'pending', 'a saved pre-upgrade pass cannot verify an unknown checkout')
  assert.equal(legacy.verification.evidence.provenance.exitCode, 0)
})

test('tests run while an integration is being prepared cannot verify the new target and repeated refreshes keep evidence stable', async (t) => {
  const {fake, service, run, route, preview, targetTest, git} = await integrationFixture(t, 'integration-time-boundary')
  const initialHead = git('rev-parse', 'HEAD')
  const update = service.store.update.bind(service.store)
  let injected = false
  service.store.update = async callback => {
    const result = await update(callback)
    const saved = (await service.store.read()).runs.find(item => item.id === run.id)
    if (!injected && saved.integrationIntents?.length) {
      injected = true
      assert.equal(git('rev-parse', 'HEAD'), initialHead)
      await targetTest('tests-on-old-code-during-merge')
    }
    return result
  }
  const applied = await service.applyIntegration(run.id, preview.fingerprint, [route.id])
  assert.equal(injected, true)
  assert.equal(applied.applied, true, applied.error)
  assert.equal(applied.receipt.verification.status, 'pending')
  assert.ok(applied.receipt.verification.sourceAtSeq >= fake.source.events.at(-1).seq)
  assert.equal((await service.get(run.id)).integrations.at(-1).verification.status, 'pending')
  await targetTest('tests-after-merge')
  const verified = (await service.get(run.id)).integrations.at(-1)
  assert.equal(verified.verification.status, 'passed')
  assert.equal(verified.verification.evidence.provenance.callSeq,
    fake.source.events.find(event => event.type === 'tool/call' && event.data.callId === 'tests-after-merge').seq)
  await delay(5)
  const repeated = (await service.get(run.id)).integrations.at(-1)
  assert.deepEqual(repeated, verified)
})

test('adopting a window can immediately delete confirmed worktrees while retaining protected results and Git refs', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  git('add', 'README.md')
  const index = await readFile(join(cwd, '.git', 'index'))
  await writeFile(join(cwd, '.git', 'info', 'exclude'), 'private-output.txt\n')
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'adopt-and-delete',
    cwd, layout: 'quad'})
  const [original, winner, discard, protectedRoute] = (await service.get(opened.id)).routes
  const routes = [original, winner, discard, protectedRoute]
  for (const route of routes) fake.session(route.sessionId).model = modelA
  const sent = await service.followup(opened.id, {clientRequestId: 'variants-before-deletion',
    routeIds: routes.map(route => route.id), text: 'Try several implementations'})
  for (const [index, route] of sent.routes.entries()) {
    if (index > 0) await writeFile(join(route.cwd, 'README.md'), `variant ${index}\n`)
    if (route.id === discard.id) await writeFile(join(route.cwd, 'extra.txt'), 'untracked part of the saved result\n')
    fake.complete(route.sessionId, route.dispatches.at(-1).requestId, `Result for ${route.title}`)
  }
  const finished = await service.get(opened.id)
  const result = finished.routes[1].result
  const discardedResult = finished.routes[2].result
  assert.deepEqual([...discardedResult.files].sort(), ['README.md', 'extra.txt'])
  const preview = () => service.previewSelectionCleanup(opened.id, winner.id)
  const firstPreview = await preview()
  assert.deepEqual(firstPreview.items.filter(item => item.canRemove).map(item => item.routeId), [discard.id, protectedRoute.id])

  const latePath = join(discard.cwd, 'late-output.txt')
  await writeFile(latePath, 'created after the deletion preview\n')
  await assert.rejects(service.select(opened.id, winner.id, result.id, false, firstPreview.fingerprint), {code: 'stale-preview'})
  assert.equal(await readFile(latePath, 'utf8'), 'created after the deletion preview\n')
  assert.equal(await readFile(join(protectedRoute.cwd, 'README.md'), 'utf8'), 'variant 3\n')
  const secondPreview = await preview()
  assert.equal(secondPreview.items.find(item => item.routeId === discard.id).canRemove, false)
  await rm(latePath)

  git('-C', protectedRoute.cwd, 'add', 'README.md')
  const stagedPreview = await preview()
  assert.equal(stagedPreview.items.find(item => item.routeId === protectedRoute.id).canRemove, false)
  git('-C', protectedRoute.cwd, 'reset', '-q', 'HEAD', '--', 'README.md')
  const privatePath = join(protectedRoute.cwd, 'private-output.txt')
  await writeFile(privatePath, 'ignored output outside the result\n')
  const confirmed = await preview()
  assert.deepEqual(confirmed.items.filter(item => item.canRemove).map(item => item.routeId), [discard.id])
  const adopted = await service.select(opened.id, winner.id, result.id, false, confirmed.fingerprint)
  assert.equal(adopted.sessionId, winner.sessionId)
  assert.equal(adopted.cwd, winner.cwd)
  assert.deepEqual(adopted.cleanup.removed, [discard.id])
  assert.ok(adopted.cleanup.kept.some(item => item.routeId === protectedRoute.id))
  assert.equal(adopted.run.appliedResult, undefined)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  assert.equal(await readFile(join(winner.cwd, 'README.md'), 'utf8'), 'variant 1\n')
  assert.equal(await readFile(privatePath, 'utf8'), 'ignored output outside the result\n')
  await assert.rejects(readdir(discard.repoRoot), {code: 'ENOENT'})
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${discard.repoRoot}`), false)
  assert.equal(git('rev-parse', `refs/heads/${discard.branch}`), finished.baseCommit)

  const restarted = new ComparisonService({}, options)
  const restored = await restarted.get(opened.id)
  assert.equal(restored.selection.sessionId, winner.sessionId)
  assert.ok(restored.routes[2].purgedAt)
  assert.equal(restored.routes[2].result.id, discardedResult.id)
  assert.deepEqual(restored.routes[2].result.replies, discardedResult.replies)
  const history = fake.session(discard.sessionId).events.findLast(event => event.type === 'assistant/message')
  assert.deepEqual(history.data.message.content, blocks(`Result for ${discard.title}`))
})

test('native standalone brings an independent result back to window 1 and records verification there', async (t) => {
  const {cwd, fake, service, git} = await fixture(t)
  const head = git('rev-parse', 'HEAD')
  await writeFile(join(cwd, 'README.md'), 'user-staged sentinel\n')
  git('add', 'README.md')
  await writeFile(join(cwd, 'README.md'), 'user-unstaged sentinel\n')
  await writeFile(join(cwd, 'local.txt'), 'user-untracked sentinel\n')
  const index = await readFile(join(cwd, '.git', 'index'))
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'standalone-bring-back',
    cwd, layout: 'dual', testCommand: 'npm test'})
  const ready = await service.get(opened.id)
  const [first, second] = ready.routes
  assert.equal(first.cwd, cwd)
  assert.notEqual(second.cwd, cwd)
  fake.session(first.sessionId).model = modelA
  fake.session(second.sessionId).model = modelB

  const sent = await service.followup(opened.id, {clientRequestId: 'standalone-fix',
    routeIds: [first.id, second.id], text: 'Find and fix the boundary bug'})
  fake.complete(first.sessionId, sent.routes[0].dispatches.at(-1).requestId, 'Window 1 analyzed the bug', {testCommand: 'npm test'})
  await writeFile(join(second.cwd, 'fix.js'), 'export const fix = 2\n')
  fake.complete(second.sessionId, sent.routes[1].dispatches.at(-1).requestId, 'Window 2 fixed the bug', {testCommand: 'npm test'})
  const complete = await service.get(opened.id)
  const chosen = complete.routes[1]
  assert.equal(complete.selection, undefined)
  assert.deepEqual(chosen.result.files, ['fix.js'])
  assert.equal(chosen.result.tests[0].status, 'passed')
  await writeFile(join(second.cwd, 'fix.js'), 'export const fix = 3\n')

  const preview = await service.previewApplication(opened.id, chosen.id, chosen.result.id, true)
  assert.equal(preview.canApply, true, preview.reason)
  assert.equal(preview.targetCwd, cwd)
  assert.equal(preview.targetBranch, 'main')
  assert.deepEqual(preview.files, ['fix.js'])
  await assert.rejects(readFile(join(cwd, 'fix.js')), {code: 'ENOENT'})
  const applied = await service.applyApplication(opened.id, chosen.id, chosen.result.id, preview.fingerprint, true)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(applied.sessionId, first.sessionId)
  assert.equal(applied.run.appliedResult.targetSessionId, first.sessionId)
  assert.equal(applied.run.appliedResult.verification.status, 'pending')
  assert.equal(await readFile(join(cwd, 'fix.js'), 'utf8'), 'export const fix = 2\n')
  assert.equal(await readFile(join(second.cwd, 'fix.js'), 'utf8'), 'export const fix = 3\n')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'user-unstaged sentinel\n')
  assert.equal(await readFile(join(cwd, 'local.txt'), 'utf8'), 'user-untracked sentinel\n')

  const target = fake.session(first.sessionId)
  begin(target, 'Verify the applied result')
  toolCall(target, 'verify-window-1', 'bash').data.arguments = {command: 'npm test'}
  append(target, 'tool/result', {turn: target.turn, meta: {exitCode: 0},
    message: {source: {kind: 'tool', callId: 'verify-window-1'}, toolCallId: 'verify-window-1', content: blocks('Verified')}})
  end(target, 'Window 1 verified the applied result')
  const verified = (await service.get(opened.id)).appliedResult.verification
  assert.equal(verified.status, 'passed')
  assert.equal(verified.evidence.provenance.sessionId, first.sessionId)
})

for (const initialized of [false, true]) {
  const projectType = initialized ? 'an unborn Git repository' : 'a non-Git folder'
  test(`native standalone and task workbenches share the project in ${projectType}`, async (t) => {
    const {root, fake, service} = await fixture(t)
    const cwd = join(root, 'project-without-commits')
    await mkdir(cwd)
    if (initialized) execFileSync('git', ['init', '-q', '-b', 'main'], {cwd})
    await writeFile(join(cwd, 'notes.txt'), 'project notes\n')

    const standalone = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'shared-project', cwd, layout: 'dual'})
    const ready = await service.get(standalone.id)
    assert.equal(ready.baseCommit, undefined)
    assert.equal(ready.routes.length, 2)
    for (const [index, route] of ready.routes.entries()) {
      assert.equal(route.phase, 'idle', route.error)
      assert.equal(route.cwd, cwd)
      assert.equal(route.workspace.mode, 'current')
      fake.session(route.sessionId).model = [modelA, modelB][index]
    }
    const worktrees = await service.worktreeOptions(standalone.id)
    assert.equal(worktrees.git, initialized)
    assert.equal(worktrees.canCreate, false)
    assert.deepEqual(worktrees.worktrees.map(tree => ({path: tree.path, branch: tree.branch})),
      initialized ? [{path: cwd, branch: 'main'}] : [])
    const prompt = 'Read the project notes.\nList two options.'
    const sent = await service.followup(standalone.id, {clientRequestId: 'read-notes',
      routeIds: ready.routes.map(route => route.id), text: prompt})
    assert.deepEqual(fake.deliveries.map(delivery => delivery.text), [prompt, prompt])
    for (const route of sent.routes) {
      fake.complete(route.sessionId, route.dispatches.at(-1).requestId, `Reply from ${route.title}`)
    }
    const complete = await service.get(standalone.id)
    for (const route of complete.routes) {
      assert.deepEqual(route.result.replies, [`Reply from ${route.title}`])
      assert.equal(route.result.snapshot, undefined)
    }
    const candidate = complete.routes[1]
    await assert.rejects(service.previewApplication(standalone.id, candidate.id, candidate.result.id, true), {code: 'unavailable'})
    const standaloneIds = complete.routes.map(route => route.id)
    assert.equal((await service.previewWorkbenchResize(standalone.id, 'triple', standaloneIds)).git, undefined)
    await service.resizeWorkbench(standalone.id, 'triple', standaloneIds, [])
    const expanded = await service.get(standalone.id)
    assert.deepEqual(expanded.routes.slice(0, 2).map(route => route.sessionId), complete.routes.map(route => route.sessionId))
    assert.equal(expanded.routes.length, 3)
    assert.equal(expanded.routes[2].cwd, cwd)

    const preset = {id: 'shared-task', name: '外援', mode: 'trial',
      slots: slots.map(slot => ({...slot, workspace: {mode: 'create'}}))}
    await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
    fake.source.cwd = cwd
    append(fake.source, 'working-directory/change', {cwd})
    begin(fake.source, '请外援阅读项目笔记')
    const trigger = {kind: 'tool', key: 'shared-task-tool', callId: 'shared-task-tool'}
    toolCall(fake.source, trigger.callId)
    const task = await service.start({nativeWorkbench: true, sourceSessionId: sourceId, question: prompt}, trigger)
    assert.equal(task.phase, 'waiting_source')
    toolResult(fake.source, trigger.callId, JSON.stringify({runId: task.id}))
    const boundary = end(fake.source, 'Mainline summarized the notes')
    await service.tick()
    const taskReady = await service.get(task.id)
    assert.equal(taskReady.baseCommit, undefined)
    assert.equal(taskReady.mode, 'plan')
    assert.equal(taskReady.sourceAtSeq, boundary.seq)
    assert.equal(taskReady.routes[0].sessionId, sourceId)
    assert.equal(taskReady.routes.length, 3)
    for (const route of taskReady.routes) {
      assert.equal(route.cwd, cwd, route.error)
      assert.equal(route.workspace.mode, 'current')
    }
    const candidates = taskReady.routes.slice(1)
    assert.deepEqual(taskReady.broadcasts[0].routeIds, candidates.map(route => route.id))
    assert.equal(fake.deliveries.length, 4)
    assert.ok(fake.deliveries.slice(2).every(delivery => delivery.text.startsWith(prompt)))
    for (const route of candidates) {
      fake.complete(route.sessionId, route.dispatches.at(-1).requestId, `Task reply from ${route.title}`)
    }
    const taskComplete = await service.get(task.id)
    for (const route of taskComplete.routes.slice(1)) {
      assert.deepEqual(route.result.replies, [`Task reply from ${route.title}`])
      assert.equal(route.result.snapshot, undefined)
    }

    assert.deepEqual((await readdir(cwd)).sort(), initialized ? ['.git', 'notes.txt'] : ['notes.txt'])
    assert.equal(await readFile(join(cwd, 'notes.txt'), 'utf8'), 'project notes\n')
    if (initialized) {
      assert.throws(() => execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {cwd}), {status: 1})
      const listed = execFileSync('git', ['worktree', 'list', '--porcelain'], {cwd, encoding: 'utf8'})
      assert.deepEqual(listed.split('\n').filter(line => line.startsWith('worktree ')), [`worktree ${cwd}`])
    }
  })
}

test('opens native standalone layouts and retains the conversation when changing sandbox roots', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  service.ctx.get = (name) => name === 'workingDirectory' ? {
    async set(agent, path) {
      agent.cwd = path
      append(agent, 'working-directory/change', {cwd: path})
      return path
    },
  } : undefined
  await service.saveSettings({...await service.settings(), defaultLayout: 'triple', taskWindowCount: 6, standaloneWorktree: 'current'})
  const opened = await service.openStandalone({nativeWorkbench: true, clientRequestId: 'native-three', contextSessionId: sourceId})
  const ready = await service.get(opened.id)
  assert.equal(ready.layout, 'triple')
  assert.equal(ready.routes.length, 3)
  assert.ok(ready.routes.every(route => route.cwd === cwd && route.phase === 'idle'))
  assert.ok(fake.createAttempts.every(input => input.nativeWorkbench && input.atSeq === -1))
  const route = ready.routes[0]
  fake.session(route.sessionId).model = modelA
  await service.followup(opened.id, {clientRequestId: 'history', routeIds: [route.id], text: 'First message'})
  const delivered = fake.deliveries[0]
  fake.complete(route.sessionId, delivered.requestId, 'Conversation stays')
  const switched = await service.setWorktree(opened.id, route.id, {mode: 'create', branch: 'codex/native-worktree'})
  assert.notEqual(switched.routes[0].sessionId, route.sessionId)
  assert.equal(switched.routes[0].branch, 'codex/native-worktree')
  assert.notEqual(switched.routes[0].cwd, cwd)
  assert.equal(switched.routes[0].priorAttempts.at(-1).result.replies[0], 'Conversation stays')
  assert.ok(fake.session(switched.routes[0].sessionId).events.some(event =>
    event.type === 'assistant/message' && event.data.message.content[0].text === 'Conversation stays'))
  assert.equal(fake.createAttempts.length, 4)
  assert.equal(fake.deliveries.length, 1)
  const task = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: ''})
  assert.equal(task.routes.length, 6)
})

test('switches to an existing worktree whose branch also names a tag', async t => {
  const {cwd, root, service, git} = await fixture(t)
  const borrowed = join(root, 'existing-release-checkout')
  const branch = 'release/topic'
  git('worktree', 'add', '-qb', branch, borrowed)
  git('tag', branch, 'refs/heads/main')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', clientRequestId: 'switch-with-matching-tag'})
  const route = (await service.get(opened.id)).routes[1]

  const switched = (await service.setWorktree(opened.id, route.id, {mode: 'existing', path: borrowed})).routes[1]

  assert.equal(switched.repoRoot, borrowed)
  assert.equal(switched.branch, branch)
  assert.notEqual(switched.sessionId, route.sessionId)
})

test('DSH adopts the current window after worktree switches without adopting an old result', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'adopt-switched-window', cwd, layout: 'dual'})).id)
  const [route] = run.routes
  fake.session(route.sessionId).model = modelA
  const previous = await completePlan(service, fake, run.id, route, 'before-switch', 'Keep this reply in the conversation')
  const switchTo = async branch => (await service.setWorktree(run.id, route.id, {mode: 'create', branch}))
    .routes.find(candidate => candidate.id === route.id)
  const first = await switchTo('codex/adopt-first-checkout')
  const current = await switchTo('codex/adopt-current-checkout')
  assert.notEqual(first.sessionId, route.sessionId)
  assert.notEqual(current.sessionId, first.sessionId)
  assert.notEqual(current.cwd, first.cwd)
  assert.equal(first.result, undefined)
  assert.equal(current.result, undefined)
  assert.ok(current.priorAttempts.some(attempt => attempt.result?.id === previous.id))
  assert.ok((await fake.native.readDurableEvents(current.sessionId)).some(event =>
    event.type === 'assistant/message' && event.data.message.content[0].text === previous.replies[0]))
  assert.equal(git('-C', current.cwd, 'branch', '--show-current'), 'codex/adopt-current-checkout')

  const pendingFile = join(current.cwd, 'in-progress.txt')
  await writeFile(pendingFile, 'current worktree changes\n')
  const gitState = () => [
    git('worktree', 'list', '--porcelain'),
    git('show-ref', '--heads'),
    git('-C', current.cwd, 'status', '--porcelain', '--untracked-files=all'),
  ]
  const before = gitState()
  const deliveries = fake.deliveries.length
  await assert.rejects(service.select(run.id, route.id, previous.id, true), /结果/)
  await assert.rejects(service.select(run.id, route.id), {code: 'bad-state'})
  const adopted = await service.select(run.id, route.id, undefined, true)
  assert.equal(adopted.sessionId, current.sessionId)
  assert.equal(adopted.cwd, current.cwd)
  assert.equal(adopted.run.selection.routeId, route.id)
  assert.equal(adopted.run.selection.sessionId, current.sessionId)
  assert.equal(adopted.run.selection.resultId, undefined)
  assert.equal(adopted.run.selection.continuedFromCurrent, true)
  assert.equal(adopted.run.routes.find(candidate => candidate.id === route.id).result, undefined)
  assert.equal(fake.deliveries.length, deliveries)
  assert.deepEqual(gitState(), before)
  assert.equal(await readFile(pendingFile, 'utf8'), 'current worktree changes\n')

  const fresh = await completePlan(service, fake, run.id, current, 'after-switch', 'A new reply in the current checkout')
  assert.notEqual(fresh.id, previous.id)
  const adoptedFresh = await service.select(run.id, route.id, fresh.id)
  assert.equal(adoptedFresh.sessionId, current.sessionId)
  assert.equal(adoptedFresh.cwd, current.cwd)
  assert.equal(adoptedFresh.run.selection.resultId, fresh.id)
  assert.equal(fake.deliveries.length, deliveries + 1)
})

test('switching a local branch preserves the current session and refuses dirty files', async (t) => {
  const {cwd, fake, service, git} = await fixture(t)
  git('branch', 'topic')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', clientRequestId: 'switch-local-branch'})
  const run = await service.get(opened.id)
  const route = run.routes[1]
  assert.ok((await service.worktreeOptions(run.id)).branches.includes('topic'))
  const pending = join(route.cwd, 'untracked.txt')
  await writeFile(pending, 'preserve the working copy')
  await assert.rejects(service.switchWorktreeBranch(run.id, route.id, 'topic'), /未提交/)
  assert.equal(await readFile(pending, 'utf8'), 'preserve the working copy')
  assert.equal(git('-C', route.cwd, 'branch', '--show-current'), route.branch)
  await rm(pending)
  const switched = (await service.switchWorktreeBranch(run.id, route.id, 'topic')).routes[1]
  assert.equal(switched.sessionId, route.sessionId)
  assert.equal(switched.branch, 'topic')
  assert.equal(switched.allocatedWorktree.branch, 'topic')
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(fake.deliveries.length, 0)
  git('-C', route.cwd, 'switch', '-q', route.branch)
  assert.equal((await service.gitStatus(run.id))[route.sessionId].includedInTarget, true)
  assert.equal((await service.get(run.id)).routes[1].branch, route.branch)
})

test('reattaches a moved window to a registered checkout with its original conversation', async (t) => {
  const {cwd, fake, service, git, root} = await fixture(t)
  const borrowed = join(root, 'detached-window')
  git('worktree', 'add', '-qb', 'reattach-worktree', borrowed)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', clientRequestId: 'reattach-after-directory-change'})
  const run = await service.get(opened.id)
  const route = run.routes[1]
  fake.session(route.sessionId).model = modelA
  await completePlan(service, fake, run.id, route, 'detached-question', 'Keep the reply')
  await service.setWorkbenchWindowAttached(run.id, route.id, false)
  await fake.native.setWorkingDirectory(route.sessionId, borrowed)
  const attached = (await service.setWorkbenchWindowAttached(run.id, route.id, true)).routes[1]
  assert.equal(attached.detachedAt, undefined)
  assert.equal(attached.cwd, borrowed)
  assert.equal(attached.branch, 'reattach-worktree')
  assert.notEqual(attached.sessionId, route.sessionId)
  assert.equal(attached.priorAttempts.at(-1).sessionId, route.sessionId)
  assert.equal(attached.priorAttempts.at(-1).result.replies[0], 'Keep the reply')
  assert.equal(fake.deliveries.length, 1)
})

test('a failed target session keeps the source usable and cancellation retains the created tree for cleanup', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', clientRequestId: 'cancel-directory-switch'})
  const run = await service.get(opened.id)
  const route = run.routes[1]
  fake.session(route.sessionId).model = modelA
  fake.failCreate.add(route.title)
  await assert.rejects(service.setWorktree(run.id, route.id, {mode: 'create', branch: 'new-cancelled-workspace'}), /Fixture directory refused/)
  const waiting = (await service.get(run.id)).routes[1]
  assert.equal(waiting.sessionId, route.sessionId)
  assert.equal(waiting.pendingWorkspace, undefined)
  const allocation = waiting.workspaceTransition.allocated
  assert.ok(allocation.linked.ready)
  const result = await completePlan(service, fake, run.id, route, 'still-available', 'Continue in the source')
  assert.equal(result.replies[0], 'Continue in the source')
  const cancelled = await service.cancelWorktreeTransition(run.id, route.id)
  assert.equal(cancelled.routes[1].workspaceTransition, undefined)
  assert.ok(cancelled.retainedWorktrees.some(item => item.path === allocation.path))
  assert.equal(cancelled.routes[1].cwd, route.cwd)
})

test('a native window resumes the same switch after restart without creating another worktree', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', clientRequestId: 'recover-directory-switch'})
  const run = await service.get(opened.id)
  const route = run.routes[1]
  const choice = {mode: 'create', branch: 'resume-directory-switch'}
  fake.session(route.sessionId).model = modelA
  fake.failCreate.add(route.title)
  await assert.rejects(service.setWorktree(run.id, route.id, choice), /Fixture directory refused/)
  const {workspaceTransition: pending} = (await service.get(run.id)).routes[1]
  const reopened = new ComparisonService({}, {...options, store: new ComparisonStore(service.store.directory)})
  const moved = (await reopened.setWorktree(run.id, route.id, choice)).routes[1]
  assert.equal(moved.repoRoot, pending.allocated.path)
  assert.equal(moved.sessionId, fake.createAttempts.at(-2).sessionId)
  assert.equal(moved.workspaceTransition, undefined)
  assert.equal(git('worktree', 'list', '--porcelain').match(/branch refs\/heads\/resume-directory-switch/g).length, 1)
  assert.equal(fake.deliveries.length, 0)
})

test('successive directory changes preserve the read-only boundary of a shared window', async (t) => {
  const {cwd, fake, service, git, root} = await fixture(t)
  const borrowed = join(root, 'read-only-destination')
  git('worktree', 'add', '-qb', 'read-only-destination', borrowed)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    cwd, layout: 'dual', clientRequestId: 'continue-without-elevating'})
  const route = (await service.get(opened.id)).routes[1]
  await service.setWorktree(opened.id, route.id, {mode: 'current'})
  await service.setWorktree(opened.id, route.id, {mode: 'existing', path: borrowed})
  const moved = (await service.setWorktree(opened.id, route.id, {mode: 'create', branch: 'another-read-only-destination'})).routes[1]
  assert.equal(moved.workspaceReadOnly, true)
  assert.equal(moved.branch, 'another-read-only-destination')
  assert.ok(fake.createAttempts.slice(-3).every(input => input.chatOnly === true && input.taskMode === 'plan'))
  assert.equal(fake.deliveries.length, 0)
})

test('starts both routes from the native completed boundary and keeps results and selection separate from follow-ups', async (t) => {
  const { cwd, fake, service, input, git, options } = await fixture(t)
  const changes = new Map()
  service.ctx.get = (name) => name === 'workspaceChanges' ? {
    summary(sessionId, seq) { return changes.get(`${sessionId}:${seq}`)?.summary },
    async diff(sessionId, seq) { return changes.get(`${sessionId}:${seq}`)?.diff },
  } : undefined
  const recordChange = (route, path, line) => {
    const session = fake.session(route.sessionId)
    const event = append(session, 'workspace/changes', { turn: session.turn })
    changes.set(`${route.sessionId}:${event.seq}`, {
      summary: { cwd: route.cwd, files: [{ path }], total: 1 },
      diff: { kind: 'text', before: false, after: true, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+' + line] }] },
    })
  }
  const index = await readFile(join(cwd, '.git', 'index'))
  const prepared = await service.prepare(sourceId)
  assert.equal(prepared.source.cwd, cwd)
  assert.equal(prepared.source.active, false)
  assert.deepEqual(prepared.models, [modelA, modelB])
  assert.equal(prepared.code.dirty, true)
  const run = await settledStart(service, { ...input, expectedFingerprint: prepared.code.fingerprint })
  const [a, b] = run.routes
  const atSeq = fake.source.events.at(-1).seq
  assert.equal(run.sourceAtSeq, atSeq)
  assert.equal(run.phase, 'running')
  assert.equal(run.snapshot.baseCommit, git('rev-parse', 'HEAD'))
  assert.deepEqual(fake.createAttempts.map(({ atSeq, model, mode }) => ({ atSeq, model, mode })), [
    { atSeq, model: modelA, mode: 'trial' }, { atSeq, model: modelB, mode: 'trial' },
  ])
  assert.notEqual(a.cwd, b.cwd)
  for (const route of [a, b]) {
    assert.equal(route.phase, 'queued')
    assert.equal(route.dispatches.length, 1)
    assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
    const sent = fake.deliveries.find((item) => item.sessionId === route.sessionId)
    assert.equal(sent.mode, 'queue')
    assert.ok(sent.text.startsWith(question))
    assert.ok(sent.text.includes(route.cwd))
    assert.ok(sent.text.includes(route.instruction))
  }
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)

  await writeFile(join(a.cwd, 'result.txt'), 'first route code\n')
  const firstEnd = fake.complete(a.sessionId, a.dispatches[0].requestId, 'First reply', { testCommand: 'npm test' })
  recordChange(a, 'result.txt', 'first route code')
  let current = await service.get(run.id)
  const result = current.routes[0].result
  assert.equal(current.phase, 'running')
  assert.equal(result.endSeq, firstEnd.seq)
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.replies, ['First reply'])
  assert.deepEqual(result.tests.map(({ command, output, status }) => ({ command, output, status })),
    [{ command: 'npm test', output: 'all tests passed', status: 'passed' }])
  assert.equal(result.tests[0].provenance.exitCode, 0)
  assert.equal(result.tests[0].provenance.sessionId, a.sessionId)
  assert.equal(result.tests[0].provenance.cwd, a.cwd)
  assert.deepEqual(result.files, ['result.txt'])
  assert.match(result.patch, /\+first route code/)
  assert.doesNotMatch(result.patch, /common uncommitted work/)

  append(fake.session(a.sessionId), 'workspace/changes', { turn: fake.session(a.sessionId).turn })
  const selected = await service.select(run.id, a.id, result.id)
  assert.equal(selected.sessionId, a.sessionId)
  assert.equal(selected.cwd, a.cwd)
  assert.equal(selected.run.selection.resultId, result.id)
  assert.equal((await service.list(sourceId)).continuationSessionId, a.sessionId)
  assert.equal(fake.deliveries.length, 2, 'selection does not send a native message')
  const restarted = new ComparisonService({}, { ...options, store: new ComparisonStore(service.store.directory) })
  assert.equal((await restarted.list(sourceId)).continuationSessionId, a.sessionId)

  const followup = await service.followup(run.id, { routeIds: [a.id], text: '补充验证边界' })
  assert.equal(fake.deliveries.at(-1).text, '补充验证边界')
  assert.equal(followup.routes[1].dispatches.length, 1)
  await writeFile(join(a.cwd, 'second.txt'), 'revised route code\n')
  fake.complete(a.sessionId, followup.routes[0].dispatches[1].requestId, 'Follow-up reply')
  recordChange(a, 'second.txt', 'revised route code')
  fake.complete(b.sessionId, b.dispatches[0].requestId, 'Other route')
  current = await service.get(run.id)
  assert.equal(current.phase, 'ready')
  assert.deepEqual(current.routes[0].dispatches[0].result, result)
  const secondResult = current.routes[0].dispatches[1].result
  assert.match(secondResult.patch, /\+revised route code/)
  assert.match(secondResult.patch, /\+first route code/)
  assert.deepEqual(secondResult.files, ['result.txt', 'second.txt'])
  assert.deepEqual(secondResult.roundDiff.files, ['second.txt'])
  assert.match(secondResult.roundDiff.patch, /\+revised route code/)
  assert.doesNotMatch(secondResult.roundDiff.patch, /first route code/)
  assert.equal(current.selection.resultId, result.id)
  assert.equal((await service.list(sourceId)).continuationSessionId, a.sessionId)
})

test('same-path untracked edits after a result require accepting current route progress', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  await writeFile(join(route.cwd, 'new-file.txt'), 'code at reply\n')
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'Result')
  const finished = (await service.get(run.id)).routes[0].result
  await writeFile(join(route.cwd, 'new-file.txt'), 'edited on disk later\n')
  await assert.rejects(service.select(run.id, route.id, finished.id), (error) => error.code === 'comparison-stale-result')
  const adopted = await service.select(run.id, route.id, finished.id, true)
  assert.equal(adopted.run.selection.continuedFromCurrent, true)
  assert.equal(adopted.run.selection.resultId, finished.id)
  assert.match(adopted.run.routes[0].result.patch, /\+code at reply/)
})

test('tool requests deduplicate and wait for their own source turn to finish', async (t) => {
  const { cwd, fake, service, input } = await fixture(t)
  await service.saveSettings({
    automatic: 'explicit', defaultPresetId: 'trial',
    presets: [{ id: 'trial', name: '双路试做', mode: 'trial', slots }],
  })
  const sourceTurn = begin(fake.source, 'Start two routes from the results of this investigation')
  toolCall(fake.source, 'first-call')
  const [first, repeated] = await Promise.all([
    service.start(input, { kind: 'tool', key: 'tool-call-1', callId: 'first-call' }),
    service.start(input, { kind: 'tool', key: 'tool-call-1', callId: 'repeated-call' }),
  ])
  assert.equal(first.id, repeated.id)
  assert.equal(first.sourceTurnStartSeq, sourceTurn.seq)
  await service.tick()
  assert.equal((await service.get(first.id)).phase, 'waiting_source')
  assert.equal(fake.createAttempts.length, 0)
  assert.equal(fake.deliveries.length, 0)
  const fullRead = t.mock.method(service.store, 'read', () => assert.fail('notifications must read metadata only'))
  try {
    assert.deepEqual(await service.notifications(sourceId, undefined, true), {
      run: {id: first.id, sourceSessionId: sourceId, phase: 'waiting_source', createdAt: first.createdAt,
        gitSetupRequired: undefined, sourceAtSeq: undefined},
      cursor: first.id,
    })
    assert.deepEqual(await service.notifications(sourceId, first.id, true), {run: undefined, cursor: first.id})
  } finally { fullRead.mock.restore() }
  assert.equal((await service.notifications(sourceId)).run.routes.length, slots.length)

  await writeFile(join(cwd, 'README.md'), 'progress from source tool turn\n')
  toolResult(fake.source, 'first-call', JSON.stringify({ runId: first.id }))
  const completed = end(fake.source, 'Source investigation completed')
  await service.tick()
  const running = await service.get(first.id)
  assert.equal(running.sourceAtSeq, completed.seq)
  assert.equal(running.phase, 'running')
  assert.equal(fake.createAttempts.length, 2)
  for (const route of running.routes) {
    assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'progress from source tool turn\n')
    assert.deepEqual(fake.session(route.sessionId).events.find((event) => event.seq === completed.seq), completed)
  }
  assert.equal((await service.start(input, { kind: 'tool', key: 'tool-call-1', callId: 'repeated-call' })).id, first.id)
  assert.equal(fake.deliveries.length, 2)
})

test('does not use a newer source turn for a tool request that was waiting on its own turn', async (t) => {
  const { fake, service, input } = await fixture(t)
  await service.saveSettings({
    automatic: 'explicit', defaultPresetId: 'trial', presets: [{ id: 'trial', name: '双路试做', mode: 'trial', slots }],
  })
  begin(fake.source, 'Tool call in this turn')
  toolCall(fake.source, 'expected-tool')
  const run = await service.start(input, { kind: 'tool', key: 'expected-boundary', callId: 'expected-tool' })
  await service.tick()
  toolResult(fake.source, 'expected-tool', JSON.stringify({ runId: run.id }))
  end(fake.source, 'The source turn ended')
  begin(fake.source, 'A separate newer source turn')
  end(fake.source, 'Newer unrelated reply')
  await service.tick()
  const state = await service.get(run.id)
  assert.equal(state.phase, 'needs_attention')
  assert.equal(state.sourceAtSeq, undefined)
  assert.equal(fake.deliveries.length, 0)
})

test('a preparation failure leaves the sibling working, and execution retry creates a fresh attempt', async (t) => {
  const { fake, service, input } = await fixture(t)
  fake.failCreate.add('路线 B')
  const run = await settledStart(service, input)
  const [a, b] = run.routes
  assert.equal(a.phase, 'queued')
  assert.equal(b.phase, 'failed')
  assert.match(b.error, /Fixture directory refused/)
  assert.equal(fake.deliveries.length, 1)

  let state = await service.retry(run.id, b.id)
  assert.equal(state.routes[1].phase, 'queued')
  assert.equal(state.routes[0].dispatches[0].requestId, a.dispatches[0].requestId)
  assert.equal(fake.deliveries.length, 2)
  assert.equal(fake.createAttempts.filter((attempt) => attempt.sessionId === a.sessionId).length, 1)

  const bFirst = state.routes[1]
  await writeFile(join(bFirst.cwd, 'failed-work.txt'), 'retained attempt\n')
  fake.complete(bFirst.sessionId, bFirst.dispatches[0].requestId, 'Partial failed response', { reason: 'error' })
  state = await service.get(run.id)
  assert.equal(state.routes[1].phase, 'failed')
  const priorResult = state.routes[1].result
  state = await service.retry(run.id, b.id)
  const bSecond = state.routes[1]
  assert.equal(bSecond.attempt, bFirst.attempt + 1)
  assert.notEqual(bSecond.sessionId, bFirst.sessionId)
  assert.notEqual(bSecond.cwd, bFirst.cwd)
  assert.notEqual(bSecond.dispatches[0].requestId, bFirst.dispatches[0].requestId)
  assert.equal(state.snapshotId, run.snapshotId)
  assert.equal(await readFile(join(bFirst.cwd, 'failed-work.txt'), 'utf8'), 'retained attempt\n')
  await assert.rejects(readFile(join(bSecond.cwd, 'failed-work.txt')), { code: 'ENOENT' })
  assert.deepEqual(bSecond.priorAttempts[0].result, priorResult)
})

test('an uncertain admission survives restart and reconciles native evidence without duplicate sends', async (t) => {
  const { fake, service, input, options } = await fixture(t)
  fake.admission.set('路线 B', 'error')
  const run = await settledStart(service, input)
  const uncertain = run.routes[1]
  assert.equal(uncertain.phase, 'uncertain')
  assert.equal(fake.deliveries.length, 2)
  const restarted = new ComparisonService({}, { ...options, store: new ComparisonStore(service.store.directory) })
  await restarted.tick()
  assert.equal((await restarted.get(run.id)).routes[1].phase, 'uncertain')
  await assert.rejects(restarted.retry(run.id, uncertain.id), badState)
  assert.equal(fake.deliveries.length, 2)
  fake.complete(uncertain.sessionId, uncertain.dispatches[0].requestId, 'Native received the first request')
  const state = await restarted.get(run.id)
  assert.equal(state.routes[1].phase, 'completed')
  assert.equal(state.routes[1].dispatches.length, 1)
  assert.deepEqual(state.routes[1].result.replies, ['Native received the first request'])
  assert.equal(fake.deliveries.length, 2)
})

test('non-Git plan sessions read the selected project without bypassing unsupported Git checks', async (t) => {
  const { root, fake, service, input, git } = await fixture(t)
  const plan = { ...input, mode: 'plan' }
  fake.capabilities.plan = false
  await assert.rejects(service.start(plan), (error) => error.code === 'unavailable')
  assert.equal(fake.createAttempts.length, 0)
  fake.capabilities.plan = true

  const head = git('rev-parse', 'HEAD')
  git('update-index', '--add', '--cacheinfo', '160000,' + head + ',unsupported-submodule')
  const unsupported = await settledStart(service, plan)
  assert.equal(unsupported.phase, 'needs_attention')
  assert.match(unsupported.error, /submodule/i)
  assert.equal(fake.createAttempts.length, 0)

  const discussion = join(root, 'non-git-discussion')
  await mkdir(discussion)
  await writeFile(join(discussion, 'local-only.txt'), 'local material outside the shared prompt\n')
  fake.source.cwd = discussion
  const run = await settledStart(service, plan)
  assert.equal(run.phase, 'running')
  assert.equal(run.snapshot, undefined)
  for (const route of run.routes) {
    assert.equal(route.cwd, discussion)
    assert.equal(await readFile(join(route.cwd, 'local-only.txt'), 'utf8'), 'local material outside the shared prompt\n')
  }
  assert.ok(fake.createAttempts.every((attempt) => attempt.mode === 'plan'))
  assert.ok(fake.deliveries.every((item) => item.text.includes('实时文件') && !item.text.includes('未复制来源目录文件')))
})

test('each route waits for its own complete attachment receipts and only sends once', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, { ...input, attachments: [{ name: 'requirement.md', type: 'text/markdown', size: 42 }] })
  assert.deepEqual(run.routes.map((route) => route.phase), ['needs-attachments', 'needs-attachments'])
  assert.equal(fake.deliveries.length, 0)
  const [a, b] = run.routes
  await assert.rejects(service.dispatch(run.id, a.id, []), (error) => error.code === 'bad-request')
  assert.equal(fake.deliveries.length, 0)

  const receiptA = '123e4567-e89b-12d3-a456-426614174001'
  const receiptB = '123e4567-e89b-12d3-a456-426614174002'
  const afterA = await service.dispatch(run.id, a.id, [receiptA])
  assert.deepEqual(afterA.routes.map((route) => route.phase), ['queued', 'needs-attachments'])
  assert.equal(fake.deliveries[0].sessionId, a.sessionId)
  assert.deepEqual(fake.deliveries[0].receipts, [receiptA])
  await assert.rejects(service.dispatch(run.id, a.id, [receiptA]), badState)

  const afterB = await service.dispatch(run.id, b.id, [receiptB])
  assert.deepEqual(afterB.routes.map((route) => route.phase), ['queued', 'queued'])
  assert.equal(fake.deliveries[1].sessionId, b.sessionId)
  assert.deepEqual(fake.deliveries[1].receipts, [receiptB])
  assert.equal(fake.deliveries.length, 2)
})

test('restoring an old result branches its exact event prefix and code without resending the original question', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  const file = 'version.txt'
  await writeFile(join(route.cwd, file), 'first version\n')
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'First version reply')
  const first = (await service.get(run.id)).routes[0].result
  const next = await service.followup(run.id, { routeIds: [route.id], text: 'Change the implementation' })
  await writeFile(join(route.cwd, file), 'second version\n')
  fake.complete(route.sessionId, next.routes[0].dispatches[1].requestId, 'Second version reply')
  const second = (await service.get(run.id)).routes[0].result
  const sends = fake.deliveries.length

  const restored = await service.restore(run.id, route.id, first.id)
  assert.equal(restored.phase, 'ready')
  assert.equal(restored.parentRunId, run.id)
  assert.equal(restored.sourceAtSeq, first.endSeq)
  assert.equal(restored.snapshotId, first.snapshotId)
  assert.equal(restored.routes.length, 1)
  const child = restored.routes[0]
  assert.notEqual(child.sessionId, route.sessionId)
  assert.notEqual(child.cwd, route.cwd)
  assert.deepEqual(child.result.replies, first.replies)
  assert.equal(await readFile(join(child.cwd, file), 'utf8'), 'first version\n')
  assert.equal(await readFile(join(route.cwd, file), 'utf8'), 'second version\n')
  assert.deepEqual(fake.session(child.sessionId).events, fake.session(route.sessionId).events.slice(0, first.endSeq + 1))
  await service.tick()
  assert.equal(fake.deliveries.length, sends)
  assert.equal((await service.list(sourceId)).continuationSessionId, undefined)

  const followup = 'Continue from this historical version'
  const continued = await service.followup(restored.id, { routeIds: [child.id], text: followup })
  assert.equal(fake.deliveries.length, sends + 1)
  assert.equal(fake.deliveries.at(-1).text, followup)
  assert.equal(fake.deliveries.at(-1).sessionId, child.sessionId)
  fake.complete(child.sessionId, continued.routes[0].dispatches[0].requestId, 'Restored route follow-up')
  const updated = (await service.get(restored.id)).routes[0]
  assert.deepEqual(updated.result.replies, ['Restored route follow-up'])
  assert.deepEqual(updated.restoredResult, child.result)
  const original = (await service.get(run.id)).routes[0]
  assert.deepEqual(original.dispatches[0].result, first)
  assert.deepEqual(original.result, second)
})

test('a failed historical restore does not get processed as a new prompt by the scheduler', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const [route, sibling] = run.routes
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'Historical result')
  fake.complete(sibling.sessionId, sibling.dispatches[0].requestId, 'Sibling completed')
  const completed = await service.get(run.id)
  assert.equal(completed.phase, 'ready')
  const result = completed.routes[0].result
  const sendCount = fake.deliveries.length
  const restoreTitle = route.title + ' · 恢复'
  let enter
  let release
  let calls = 0
  const entered = new Promise((resolve) => { enter = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  fake.beforeCreate.set(restoreTitle, async () => {
    if (++calls !== 1) return
    enter()
    await gate
    throw new Error('Fixture historical creation failed')
  })
  const restoring = service.restore(run.id, route.id, result.id)
  await Promise.race([
    entered,
    restoring.then(() => { throw new Error('Historical restore failed before invoking native creation') }),
  ])
  const ticking = service.tick()
  // This timer releases the mock native operation when tick waits on its lock.
  try { await Promise.race([ticking, delay(500)]) }
  finally { release() }
  const failed = await restoring
  await ticking
  await service.tick()

  assert.equal(failed.phase, 'needs_attention')
  assert.match(failed.error, /Fixture historical creation failed/)
  assert.equal(calls, 1)
  assert.equal(fake.deliveries.length, sendCount)
  assert.equal((await service.get(failed.id)).routes[0].dispatches.length, 0)
  const retried = await service.retry(failed.id, failed.routes[0].id)
  assert.equal(retried.phase, 'ready')
  assert.equal(retried.routes[0].sessionId, failed.routes[0].sessionId)
  assert.equal(fake.deliveries.length, sendCount)
})

test('revoking an older adoption leaves the new continuation in place and cannot later revive the revoked route', async (t) => {
  const { fake, service, input } = await fixture(t)
  const first = await settledStart(service, input)
  const a = first.routes[0]
  fake.complete(a.sessionId, a.dispatches[0].requestId, 'Earlier selection')
  const earlier = (await service.get(first.id)).routes[0].result
  await service.select(first.id, a.id, earlier.id)

  const second = await settledStart(service, { ...input, question: 'A different comparison' })
  const b = second.routes[0]
  fake.complete(b.sessionId, b.dispatches[0].requestId, 'Newer selection')
  const newer = (await service.get(second.id)).routes[0].result
  await service.select(second.id, b.id, newer.id)
  assert.equal((await service.list(sourceId)).continuationSessionId, b.sessionId)

  const revoked = await service.unselect(first.id)
  assert.equal(revoked.run.selection, undefined)
  assert.equal(revoked.run.selectionHistory.at(-1).resultId, earlier.id)
  assert.ok(revoked.run.selectionHistory.at(-1).revokedAt)
  assert.equal((await service.list(sourceId)).continuationSessionId, b.sessionId)
  assert.equal(revoked.sessionId, b.sessionId)

  const undoNewer = await service.unselect(second.id)
  assert.equal(undoNewer.sessionId, sourceId)
  assert.equal((await service.list(sourceId)).continuationSessionId, undefined)
})

test('undoing a route change in the same comparison restores its earlier result selection', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const [a, b] = run.routes
  fake.complete(a.sessionId, a.dispatches[0].requestId, 'Earlier route')
  fake.complete(b.sessionId, b.dispatches[0].requestId, 'Later route')
  const [first, second] = (await service.get(run.id)).routes.map((route) => route.result)
  await service.select(run.id, a.id, first.id)
  await service.select(run.id, b.id, second.id)

  const reverted = await service.unselect(run.id)
  assert.equal(reverted.sessionId, a.sessionId)
  assert.equal((await service.list(sourceId)).continuationSessionId, a.sessionId)
  assert.equal(reverted.run.selection?.routeId, a.id)
  assert.equal(reverted.run.selection?.resultId, first.id)
  const original = await service.unselect(run.id)
  assert.equal(original.sessionId, sourceId)
  assert.equal((await service.list(sourceId)).continuationSessionId, undefined)
})

test('application authorizes only the adopted fixed version, and refuses to write while the source is active', async (t) => {
  const { cwd, fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  const file = 'selected-result.txt'
  await writeFile(join(route.cwd, file), 'selected older version\n')
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'Selected reply')
  const selected = (await service.get(run.id)).routes[0].result
  await assert.rejects(service.previewApplication(run.id, route.id, selected.id), badState)
  await service.select(run.id, route.id, selected.id)
  const next = await service.followup(run.id, { routeIds: [route.id], text: 'Revise the result' })
  await writeFile(join(route.cwd, file), 'later version not adopted\n')
  fake.complete(route.sessionId, next.routes[0].dispatches[1].requestId, 'Later reply')
  const later = (await service.get(run.id)).routes[0].result
  assert.notEqual(selected.id, later.id)
  await assert.rejects(service.previewApplication(run.id, route.id, later.id), badState)

  const index = await readFile(join(cwd, '.git', 'index'))
  const preview = await service.previewApplication(run.id, route.id, selected.id)
  assert.equal(preview.targetCwd, cwd)
  assert.equal(preview.canApply, true, preview.reason)
  assert.match(preview.patch, /selected older version/)
  assert.doesNotMatch(preview.patch, /later version/)
  await assert.rejects(service.applyApplication(run.id, route.id, later.id, preview.fingerprint), badState)

  begin(fake.source, 'Source is still working')
  await assert.rejects(service.applyApplication(run.id, route.id, selected.id, preview.fingerprint), (error) => error.code === 'busy')
  await assert.rejects(readFile(join(cwd, file)), { code: 'ENOENT' })
  end(fake.source, 'Source is idle again')

  const applied = await service.applyApplication(run.id, route.id, selected.id, preview.fingerprint)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(await readFile(join(cwd, file), 'utf8'), 'selected older version\n')
  assert.equal(await readFile(join(route.cwd, file), 'utf8'), 'later version not adopted\n')
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
})

test('bringing an unadopted result back to mainline writes only on confirmation and continues the source', async (t) => {
  const { cwd, fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const [candidate, other] = run.routes
  const file = 'candidate-result.txt'
  await writeFile(join(candidate.cwd, file), 'candidate fix\n')
  fake.complete(candidate.sessionId, candidate.dispatches[0].requestId, 'Fixed in candidate')
  fake.complete(other.sessionId, other.dispatches[0].requestId, 'Other candidate finished')
  const result = (await service.get(run.id)).routes[0].result
  const index = await readFile(join(cwd, '.git', 'index'))
  const preview = await service.previewApplication(run.id, candidate.id, result.id, true)
  assert.equal(preview.canApply, true, preview.reason)
  assert.equal(preview.targetBranch, 'main')
  assert.deepEqual(preview.files, [file])
  assert.equal((await service.get(run.id)).selection, undefined)
  await assert.rejects(readFile(join(cwd, file)), { code: 'ENOENT' })

  const unconfirmed = await service.applyApplication(run.id, candidate.id, result.id, 'wrong-fingerprint', true)
  assert.equal(unconfirmed.applied, false)
  assert.equal((await service.get(run.id)).selection, undefined)
  await assert.rejects(readFile(join(cwd, file)), { code: 'ENOENT' })

  const applied = await service.applyApplication(run.id, candidate.id, result.id, preview.fingerprint, true)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(applied.sessionId, sourceId)
  assert.equal(applied.run.selection.routeId, 'mainline')
  assert.equal(applied.run.appliedResult.routeId, candidate.id)
  assert.equal(applied.run.appliedResult.resultId, result.id)
  assert.equal(applied.run.appliedResult.verification.status, 'pending')
  assert.equal(applied.run.applicationIntent, undefined)
  assert.equal((await service.list(sourceId)).continuationSessionId, sourceId)
  assert.equal(await readFile(join(cwd, file), 'utf8'), 'candidate fix\n')
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  const cleanup = await service.previewCleanup(run.id)
  assert.equal(cleanup.items.find(item => item.routeId === candidate.id).canRemove, false)
  assert.equal(cleanup.items.find(item => item.routeId === other.id).canRemove, true)

  const verify = (command, exitCode, directory = cwd) => {
    begin(fake.source, 'Verify the applied code')
    const turn = fake.source.turn
    const callId = 'verify-' + turn
    append(fake.source, 'tool/call', {turn, name: 'bash', callId, arguments: {command}})
    append(fake.source, 'tool/result', {turn, meta: {exitCode, cwd: directory},
      message: {toolCallId: callId, isError: exitCode !== 0, content: blocks('verification output')}})
    end(fake.source, 'Verification finished')
    return service.get(run.id).then(value => value.appliedResult.verification)
  }
  assert.equal((await verify('npm test || true', 0)).status, 'pending')
  assert.equal((await verify('npm test', 0, candidate.cwd)).status, 'pending')
  assert.equal((await verify('npm test', 1)).status, 'failed')
  const verified = await verify('npm test', 0)
  assert.equal(verified.status, 'passed')
  assert.equal(verified.evidence.provenance.cwd, cwd)
  assert.equal(verified.evidence.provenance.sessionId, sourceId)
})

test('a lost application receipt is reconciled after restart without writing again', async (t) => {
  const {cwd, fake, service, input, options} = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  await writeFile(join(route.cwd, 'fix.txt'), 'verified candidate\n')
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'Fixed')
  const result = (await service.get(run.id)).routes[0].result
  const preview = await service.previewApplication(run.id, route.id, result.id, true)
  assert.equal(preview.canApply, true, preview.reason)
  const index = await readFile(join(cwd, '.git', 'index'))
  const update = service.store.update.bind(service.store)
  service.store.update = (change) => update(db => {
    const output = change(db)
    if (db.runs.find(item => item.id === run.id)?.appliedResult) throw Error('receipt write unavailable')
    return output
  })
  const application = await service.applyApplication(run.id, route.id, result.id, preview.fingerprint, true)
  assert.equal(application.applied, true)
  assert.match(application.warning, /receipt write unavailable/)
  assert.ok((await service.store.read()).runs[0].applicationIntent)
  assert.equal(await readFile(join(cwd, 'fix.txt'), 'utf8'), 'verified candidate\n')

  const restarted = new ComparisonService({}, options)
  const recovered = await restarted.get(run.id)
  assert.equal(recovered.appliedResult.resultId, result.id)
  assert.equal(recovered.appliedResult.verification.status, 'pending')
  assert.equal(recovered.applicationIntent, undefined)
  assert.equal(recovered.selection.routeId, 'mainline')
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
})

test('re-adopting an older batch records the actual continuation as its undo target', async (t) => {
  const { fake, service, input } = await fixture(t)
  const first = await settledStart(service, input)
  const a = first.routes[0]
  fake.complete(a.sessionId, a.dispatches[0].requestId, 'Older result')
  const earlier = (await service.get(first.id)).routes[0].result
  await service.select(first.id, a.id, earlier.id)

  const second = await settledStart(service, { ...input, question: 'A newer batch' })
  const b = second.routes[0]
  fake.complete(b.sessionId, b.dispatches[0].requestId, 'Newer result')
  const newer = (await service.get(second.id)).routes[0].result
  await service.select(second.id, b.id, newer.id)

  const adopted = await service.select(first.id, a.id, earlier.id)
  assert.equal(adopted.run.selection.priorSessionId, b.sessionId)
  const undone = await service.unselect(first.id)
  assert.equal(undone.sessionId, b.sessionId)
  assert.equal((await service.list(sourceId)).continuationSessionId, b.sessionId)
})

test('retains every result of a superseded attempt and restores or applies it from its original session', async (t) => {
  const { cwd, fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  await writeFile(join(route.cwd, 'version.txt'), 'first version of first attempt\n')
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'First successful result')
  const first = (await service.get(run.id)).routes[0].result
  await service.select(run.id, route.id, first.id)

  const next = await service.followup(run.id, { routeIds: [route.id], text: 'Try a different approach' })
  await writeFile(join(route.cwd, 'version.txt'), 'failed follow-up work\n')
  fake.complete(route.sessionId, next.routes[0].dispatches[1].requestId, 'Follow-up failed', { reason: 'error' })
  const failed = (await service.get(run.id)).routes[0].result
  await assert.rejects(service.retry(run.id, route.id), badState)
  const retried = (await service.retry(run.id, route.id, true)).routes[0]
  assert.notEqual(retried.sessionId, route.sessionId)
  const prior = retried.priorAttempts[0]
  assert.equal(prior.sessionId, route.sessionId)
  assert.deepEqual(prior.dispatches.map((dispatch) => dispatch.result), [first, failed])
  await assert.rejects(service.followup(run.id, { routeIds: [route.id], text: 'Do not send to the new attempt' }), badState)

  const deliveryCount = fake.deliveries.length
  const restored = await service.restore(run.id, route.id, first.id)
  assert.equal(restored.sourceSessionId, route.sessionId)
  assert.equal(restored.sourceAtSeq, first.endSeq)
  assert.equal(fake.createAttempts.at(-1).sourceSessionId, route.sessionId)
  assert.equal(await readFile(join(restored.routes[0].cwd, 'version.txt'), 'utf8'), 'first version of first attempt\n')
  assert.equal(fake.deliveries.length, deliveryCount)
  assert.equal((await service.list(sourceId)).continuationSessionId, route.sessionId)

  const preview = await service.previewApplication(run.id, route.id, first.id)
  assert.equal(preview.canApply, true, preview.reason)
  const applied = await service.applyApplication(run.id, route.id, first.id, preview.fingerprint)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(await readFile(join(cwd, 'version.txt'), 'utf8'), 'first version of first attempt\n')
})

test('source capture ignores late workspace telemetry but rejects a changed model', async (t) => {
  const { fake, service, input } = await fixture(t)
  const observe = fake.native.observe
  let calls = 0
  fake.native.observe = async (id) => {
    if (id === sourceId && ++calls === 3) append(fake.source, 'workspace/changes', { turn: fake.source.turn })
    return observe(id)
  }
  const started = await settledStart(service, input)
  assert.equal(started.phase, 'running')
  assert.equal(fake.deliveries.length, 2)
  assert.ok(started.sourceAtSeq < fake.source.events.at(-1).seq)

  calls = 0
  fake.native.observe = async (id) => {
    if (id === sourceId && ++calls === 3) fake.source.model = modelB
    return observe(id)
  }
  const blocked = await settledStart(service, { ...input, question: 'Test model changes at capture' })
  assert.equal(blocked.phase, 'needs_attention')
  assert.equal(blocked.sourceAtSeq, undefined)
  assert.equal(fake.deliveries.length, 2)
})

test('a failed tool acknowledgement cannot be replaced by another call in the same source turn', async (t) => {
  const { fake, service, input } = await fixture(t)
  await service.saveSettings({
    automatic: 'explicit', defaultPresetId: 'trial', presets: [{ id: 'trial', name: '双路试做', mode: 'trial', slots }],
  })
  begin(fake.source, 'Start the comparison')
  toolCall(fake.source, 'own-call')
  const run = await service.start(input, { kind: 'tool', key: 'failed-ack', callId: 'own-call' })
  await service.get(run.id)
  toolResult(fake.source, 'own-call', JSON.stringify({ runId: run.id }), true)
  toolCall(fake.source, 'another-call')
  toolResult(fake.source, 'another-call', JSON.stringify({ runId: run.id }))
  end(fake.source, 'The turn completed despite a failed tool')

  await service.tick()
  const failed = await service.get(run.id)
  assert.equal(failed.phase, 'needs_attention')
  assert.match(failed.error, /未能从来源记录确认/)
  assert.equal(failed.sourceAtSeq, undefined)
  assert.equal(fake.createAttempts.length, 0)
  assert.equal(fake.deliveries.length, 0)
  await service.tick()
  assert.equal(fake.deliveries.length, 0)
})

test('an unpersisted tool result requires an explicit user retry after restart', async (t) => {
  const { fake, service, input, options } = await fixture(t)
  await service.saveSettings({
    automatic: 'explicit', defaultPresetId: 'trial', presets: [{ id: 'trial', name: '双路试做', mode: 'trial', slots }],
  })
  begin(fake.source, 'Start the comparison')
  toolCall(fake.source, 'partially-written-call')
  const run = await service.start(input, { kind: 'tool', key: 'unpersisted-ack', callId: 'partially-written-call' })
  await service.get(run.id)
  const durablePrefix = structuredClone(fake.source.events)
  fake.native.readDurableEvents = async () => structuredClone(durablePrefix)
  toolResult(fake.source, 'partially-written-call', JSON.stringify({ runId: run.id }))
  end(fake.source, 'Live success is visible, but has not been persisted')

  const restarted = new ComparisonService({}, { ...options, store: new ComparisonStore(service.store.directory) })
  await restarted.tick()
  const failed = await restarted.get(run.id)
  assert.equal(failed.phase, 'needs_attention')
  assert.equal(failed.sourceAtSeq, undefined)
  assert.equal(fake.createAttempts.length, 0)
  const manuallyRetried = await restarted.retry(run.id)
  assert.equal(manuallyRetried.phase, 'running')
  assert.equal(manuallyRetried.manualSourceRetry, true)
  assert.equal(manuallyRetried.sourceToolCallId, 'partially-written-call')
  assert.equal(fake.deliveries.length, 2)
})

test('PTC starts only when both the matching nested dispatch and its wrapper succeeded durably', async (t) => {
  const { fake, service, input } = await fixture(t)
  await service.saveSettings({
    automatic: 'explicit', defaultPresetId: 'trial', presets: [{ id: 'trial', name: '双路试做', mode: 'trial', slots }],
  })

  for (const wrapperFailed of [true, false]) {
    const parentCallId = wrapperFailed ? 'failed-wrapper' : 'completed-wrapper'
    begin(fake.source, 'Start the comparison with a PTC call')
    toolCall(fake.source, parentCallId, 'run_code')
    const nested = { rootCallId: parentCallId, parentCallId, subCallId: parentCallId + ':ptc:1',
      name: 'start_comparison', arguments: { question } }
    append(fake.source, 'tool/ptc-dispatch-start', nested)
    const run = await service.start(input, { kind: 'tool', key: parentCallId, callId: nested.subCallId })
    await service.get(run.id)
    append(fake.source, 'tool/ptc-dispatch', { ...nested, isError: false, content: blocks(JSON.stringify({ runId: run.id })) })
    toolResult(fake.source, parentCallId, wrapperFailed ? 'run_code failed after inner call' : 'PTC completed', wrapperFailed)
    end(fake.source, 'The source turn finished')
    await service.tick()
    const result = await service.get(run.id)
    assert.equal(result.phase, wrapperFailed ? 'needs_attention' : 'running')
    assert.equal(fake.deliveries.length, wrapperFailed ? 0 : 2)
  }
})

function composerMessage(session, id, question, rpcId, target = 'next-turn') {
  const message = { id, content: blocks(question), source: { kind: 'user', ...(rpcId ? { rpcId } : {}) } }
  append(session, 'agent/inbox/spliced', { target, start: 0, inserted: [message] })
  return message
}

function consumeComposerMessage(session, message, target = 'next-turn') {
  append(session, 'agent/inbox/spliced', { target, start: 0, removedCount: 1, inserted: [] })
  append(session, 'user/message', message).surfaceOp = 'append'
}

test('adopted native composer follow-ups freeze exact implementation evidence and preserve the prior result', async (t) => {
  const { cwd, fake, service, input, options } = await fixture(t)
  const inherited = fake.source.events.find((event) => event.type === 'user/message')
  inherited.surfaceOp = 'append'
  inherited.data.message.id = 'inherited-user'
  inherited.data.message.source.rpcId = 'inherited-rpc'
  const run = await settledStart(service, { ...input, mode: 'plan' })
  const [route, sibling] = run.routes
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'First, propose a plan')
  fake.complete(sibling.sessionId, sibling.dispatches[0].requestId, 'Other route plan')
  const first = (await service.get(run.id)).routes[0].result
  await service.select(run.id, route.id, first.id)
  const deliveries = fake.deliveries.length
  const native = fake.session(route.sessionId)
  append(native, 'user/message', { id: 'runtime-context', source: { kind: 'runtime-context', rpcId: 'irrelevant' },
    content: blocks('Host context') }).surfaceOp = 'append'
  const message = composerMessage(native, 'composer-uuid', '按方案实施', 'native-rpc')
  await service.tick()
  const queued = (await service.store.read()).runs.find((value) => value.id === run.id).routes[0]
  assert.equal(queued.phase, 'queued')
  assert.equal(queued.dispatches.length, 2)
  const discovery = queued.dispatches[1]
  assert.equal(discovery.origin, 'native')
  assert.equal(discovery.requestId, 'native-rpc')
  assert.equal(discovery.nativeMessageId, 'composer-uuid')

  append(native, 'turn/start', { turn: ++native.turn })
  consumeComposerMessage(native, message)
  await writeFile(join(route.cwd, 'implementation.txt'), 'from the actual native follow-up\n')
  append(native, 'tool/call', { turn: native.turn, name: 'bash', callId: 'verify', arguments: { command: 'npm test' } })
  append(native, 'tool/result', { turn: native.turn, meta: { exitCode: 0 },
    message: { source: { kind: 'tool', callId: 'verify' }, content: blocks('passed'), isError: false } })
  const finished = end(native, 'Implemented in this same native session')
  const restarted = new ComparisonService({}, { ...options, store: new ComparisonStore(service.store.directory) })
  await restarted.tick()
  const state = await restarted.get(run.id)
  const updated = state.routes[0]
  assert.equal(updated.dispatches.length, 2)
  assert.equal(updated.dispatches[1].id, discovery.id)
  assert.deepEqual(updated.dispatches[0].result, first)
  assert.equal(updated.result.endSeq, finished.seq)
  assert.equal(updated.result.sharedTurn, false)
  assert.deepEqual(updated.result.replies, ['Implemented in this same native session'])
  assert.deepEqual(updated.result.files, ['implementation.txt'])
  assert.deepEqual(updated.result.tests.map(({ command, output, status }) => ({ command, output, status })),
    [{ command: 'npm test', output: 'passed', status: 'passed' }])
  assert.match(updated.result.patch, /from the actual native follow-up/)
  assert.equal(fake.deliveries.length, deliveries, 'native composer observation did not send a duplicate request')
  assert.equal((await restarted.list(sourceId)).runs.length, 1)
  assert.equal(state.selection.resultId, first.id)

  await restarted.select(run.id, route.id, updated.result.id)
  const preview = await restarted.previewApplication(run.id, route.id, updated.result.id)
  const applied = await restarted.applyApplication(run.id, route.id, updated.result.id, preview.fingerprint)
  assert.equal(applied.applied, true, applied.reason)
  assert.equal(await readFile(join(cwd, 'implementation.txt'), 'utf8'), 'from the actual native follow-up\n')
})

test('native composer messages without RPC IDs use message identity and retain shared turn attribution', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'Initial result')
  await service.get(run.id)
  const native = fake.session(route.sessionId)
  const question = composerMessage(native, 'native-id-only', 'Follow-up without RPC')
  append(native, 'turn/start', { turn: ++native.turn })
  consumeComposerMessage(native, question)
  const steer = composerMessage(native, 'native-steer-id', 'Also check another case', 'native-steer-rpc', 'next-step')
  consumeComposerMessage(native, steer, 'next-step')
  end(native, 'One answer to both human messages')

  const state = await service.get(run.id)
  const nativeDispatches = state.routes[0].dispatches.filter((dispatch) => dispatch.origin === 'native')
  assert.deepEqual(nativeDispatches.map((dispatch) => dispatch.nativeMessageId), ['native-id-only', 'native-steer-id'])
  assert.deepEqual(nativeDispatches.map((dispatch) => dispatch.mode), ['queue', 'steer'])
  assert.ok(nativeDispatches.every((dispatch) => dispatch.result.sharedTurn))
  assert.ok(nativeDispatches.every((dispatch) => dispatch.result.replies[0] === 'One answer to both human messages'))
  await service.select(run.id, route.id, nativeDispatches[1].result.id)
  await assert.rejects(service.previewApplication(run.id, route.id, nativeDispatches[1].result.id), { code: 'unavailable' })
})

test('retries the definitely cancelled latest follow-up on the same session and requires re-upload for attachments', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'Initial reply')
  const original = (await service.get(run.id)).routes[0].result
  const question = 'Retry this follow-up, not the original comparison'
  await service.followup(run.id, { routeIds: [route.id], text: question })
  const cancelled = await service.cancel(run.id, route.id)
  assert.equal(cancelled.routes[0].dispatches.at(-1).phase, 'cancelled')
  const sends = fake.deliveries.length
  const retried = (await service.retry(run.id, route.id)).routes[0]
  assert.equal(retried.sessionId, route.sessionId)
  assert.deepEqual(retried.dispatches[0].result, original)
  assert.equal(fake.deliveries.length, sends + 1)
  assert.equal(fake.deliveries.at(-1).text, question)
  assert.equal(fake.deliveries.at(-1).sessionId, route.sessionId)

  await service.followup(run.id, { routeIds: [route.id], text: 'Review this file',
    attachmentReceipts: { [route.id]: ['123e4567-e89b-12d3-a456-426614174001'] } })
  await service.cancel(run.id, route.id)
  await assert.rejects(service.retry(run.id, route.id), /重新上传/)
  assert.equal(fake.deliveries.length, sends + 2)
})

test('delivers a ready attachment recipient independently without resending or touching other recipients', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const submission = {
    clientRequestId: 'per-window-attachment',
    routeIds: run.routes.map(route => route.id),
    text: 'Read this attachment',
    attachments: [{ name: 'example.txt', type: 'text/plain', size: 8 }],
  }
  const reserved = await service.reserveFollowup(run.id, submission)
  const [first, second] = reserved.routes
  const [firstDispatch, secondDispatch] = reserved.routes.map(route => route.dispatches.at(-1))
  const deliveriesBefore = fake.deliveries.length
  const firstPayload = { ...submission,
    delivery: { routeId: first.id, sessionId: first.sessionId, dispatchId: firstDispatch.id },
    attachmentReceipts: { [first.id]: ['123e4567-e89b-12d3-a456-426614174010'] },
  }
  await assert.rejects(service.deliverFollowup(run.id, { ...firstPayload,
    delivery: { ...firstPayload.delivery, sessionId: second.sessionId },
  }), { code: 'bad-state' })
  await Promise.all([service.deliverFollowup(run.id, firstPayload), service.deliverFollowup(run.id, firstPayload)])
  const delivered = await service.get(run.id)
  assert.deepEqual(delivered.routes.map(route => route.dispatches.at(-1).phase), ['queued', 'not-sent'])
  assert.equal(delivered.routes[1].dispatches.at(-1).error, undefined)
  await service.deliverFollowup(run.id, { ...submission,
    delivery: { routeId: second.id, sessionId: second.sessionId, dispatchId: secondDispatch.id },
    attachmentReceipts: { [second.id]: ['123e4567-e89b-12d3-a456-426614174011'] },
  })
  const final = await service.get(run.id)
  assert.deepEqual(final.routes.map(route => route.dispatches.at(-1).phase), ['queued', 'queued'])
  assert.deepEqual(fake.deliveries.slice(deliveriesBefore).map(delivery => delivery.requestId),
    [firstDispatch.requestId, secondDispatch.requestId])
})

test('attachment delivery stays on its reserved Git branch across plugin and external branch switches', {timeout: 10_000}, async (t) => {
  const {cwd, git, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'attachment-checkout-binding', cwd})
  const run = await service.get(opened.id)
  const [first, second] = run.routes
  for (const route of run.routes) fake.session(route.sessionId).model = modelA
  git('branch', 'before-reservation')
  git('branch', 'alternate-checkout')
  // The saved window still names the initial branch. Bind what Git is actually using.
  git('-C', first.cwd, 'switch', '-q', 'before-reservation')
  const submission = {clientRequestId: 'bound-attachment-broadcast', routeIds: [first.id, second.id],
    text: 'Make the change described in the attachment', attachments: [{name: 'instructions.md', type: 'text/markdown', size: 20}]}
  const reserved = await service.reserveFollowup(run.id, submission)
  const [firstDispatch, secondDispatch] = reserved.routes.map(route => route.dispatches.at(-1))
  assert.equal(firstDispatch.deliveryWorkspace.git.head, 'refs/heads/before-reservation')
  const firstReceipts = ['123e4567-e89b-12d3-a456-426614174010']
  const secondReceipts = ['123e4567-e89b-12d3-a456-426614174011']
  const deliver = (route, dispatch, receipts) => service.deliverFollowup(run.id, {...submission,
    delivery: {routeId: route.id, sessionId: route.sessionId, dispatchId: dispatch.id},
    attachmentReceipts: {[route.id]: receipts}})
  const switched = (await service.switchWorktreeBranch(run.id, first.id, 'alternate-checkout')).routes[0]
  assert.equal(switched.sessionId, first.sessionId)
  let releaseFirst, startedReading
  const firstGate = new Promise(resolve => { releaseFirst = resolve })
  const firstRead = new Promise(resolve => { startedReading = resolve })
  const observe = fake.native.observe
  fake.native.observe = async id => {
    if (id === first.sessionId) {
      startedReading(true)
      await firstGate
    }
    return observe(id)
  }
  const firstSend = deliver(first, firstDispatch, firstReceipts)
  const secondSend = deliver(second, secondDispatch, secondReceipts)
  try {
    assert.equal(await Promise.race([firstRead, delay(3_000, false, {ref: false})]), true)
    assert.equal(await Promise.race([secondSend.then(() => true), delay(3_000, false, {ref: false})]), true,
      'a slow binding check does not block the other recipient')
  } finally {
    fake.native.observe = observe
    releaseFirst()
    await Promise.all([firstSend, secondSend])
  }
  let state = await service.store.readRun(run.id)
  assert.deepEqual(state.routes.map(route => route.dispatches.at(-1).phase), ['not-sent', 'queued'])
  assert.match(state.routes[0].dispatches.at(-1).error, /Git 分支已变化/)
  assert.deepEqual(fake.deliveries.map(item => item.requestId), [secondDispatch.requestId])

  await service.switchWorktreeBranch(run.id, first.id, 'before-reservation')
  git('-C', first.cwd, 'switch', '-q', 'alternate-checkout')
  // The per-window endpoint does not refresh not-sent dispatches. The checkout check must read Git again.
  await deliver(first, firstDispatch, firstReceipts)
  assert.equal(fake.deliveries.length, 1)

  git('-C', first.cwd, 'switch', '-q', 'before-reservation')
  git('-C', first.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-qm', 'Advance the original branch')
  state = await service.retryBroadcastTarget(run.id, submission.clientRequestId, first.id, firstDispatch.id, firstReceipts)
  assert.deepEqual(state.routes.map(route => route.dispatches.at(-1).phase), ['queued', 'queued'])
  assert.equal(state.routes[0].dispatches.at(-1).error, undefined)
  await deliver(second, secondDispatch, secondReceipts)
  assert.deepEqual(fake.deliveries.map(item => item.requestId), [secondDispatch.requestId, firstDispatch.requestId])
})

test('reserves all broadcast targets before upload and reconnects without resending admitted targets', async (t) => {
  const { fake, service, input, options } = await fixture(t)
  const run = await settledStart(service, input)
  const [first, second] = run.routes
  const batchId = 'stable-client-submission'
  const manifest = [{ name: 'example.png', type: 'image/png', size: 8 }]
  const submission = { clientRequestId: batchId, routeIds: [first.id, second.id],
    text: 'Review the attachment', mode: 'queue', attachments: manifest }
  const before = fake.deliveries.length
  const reserved = await service.reserveFollowup(run.id, submission)
  assert.equal(fake.deliveries.length, before)
  assert.deepEqual(reserved.broadcasts[0].attachments, manifest)
  const [firstDelivery, secondDelivery] = reserved.routes.map(route => route.dispatches.at(-1))
  assert.deepEqual([firstDelivery.phase, secondDelivery.phase], ['not-sent', 'not-sent'])
  assert.equal(firstDelivery.broadcastId, batchId)
  assert.equal(secondDelivery.broadcastId, batchId)
  const restarted = new ComparisonService({}, options)
  assert.deepEqual((await restarted.reserveFollowup(run.id, submission)).routes.map(route => route.dispatches.at(-1).requestId),
    [firstDelivery.requestId, secondDelivery.requestId])
  await assert.rejects(restarted.reserveFollowup(run.id, { ...submission, text: 'Changed question' }), { code: 'broadcast-changed' })

  const nativeDeliver = fake.native.deliver
  fake.native.deliver = async delivery => {
    const admitted = await nativeDeliver(delivery)
    if (delivery.sessionId === first.sessionId) throw new Error('Lost response after native admission')
    return admitted
  }
  const receiptA = '123e4567-e89b-12d3-a456-426614174010'
  const receiptB = '123e4567-e89b-12d3-a456-426614174011'
  const partial = await restarted.followup(run.id, { ...submission,
    attachmentReceipts: { [first.id]: [receiptA] }, uploadErrors: { [second.id]: 'Upload interrupted' } })
  assert.deepEqual(partial.routes.map(route => route.dispatches.at(-1).phase), ['uncertain', 'not-sent'])
  assert.equal(partial.routes[1].dispatches.at(-1).error, 'Upload interrupted')
  const resumed = await new ComparisonService({}, options).followup(run.id, { ...submission,
    attachmentReceipts: { [first.id]: [receiptA], [second.id]: [receiptB] } })
  assert.deepEqual(resumed.routes.map(route => route.dispatches.at(-1).phase), ['queued', 'queued'])
  assert.deepEqual(fake.deliveries.slice(before).map(delivery => delivery.requestId), [firstDelivery.requestId, secondDelivery.requestId])

  const secondSession = fake.session(second.sessionId)
  const unrelated = composerMessage(secondSession, 'native-direct', 'Leave this original DSH queue entry in place', 'native-direct-rpc')
  secondSession.queue.unshift(unrelated)
  const cancelled = await restarted.cancel(run.id, second.id, secondDelivery.id)
  const dispatch = cancelled.routes[1].dispatches.find(item => item.id === secondDelivery.id)
  assert.equal(dispatch.phase, 'cancelled')
  assert(fake.session(second.sessionId).queue.some(message => message.id === unrelated.id))
  const explicitRetry = await restarted.retryBroadcastTarget(run.id, batchId, second.id, dispatch.id, [receiptB])
  const retry = explicitRetry.routes[1].dispatches.at(-1)
  assert.equal(retry.broadcastId, batchId)
  assert.notEqual(retry.requestId, secondDelivery.requestId)
  assert.equal(retry.phase, 'queued')
  await restarted.retryBroadcastTarget(run.id, batchId, second.id, dispatch.id, [receiptB])
  assert.equal(fake.deliveries.length, before + 3)
})

test('broadcast admits independent windows in parallel and reconciles a cancelled in-flight target', {timeout: 10_000}, async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const run = await service.get((await service.openStandalone({
    nativeWorkbench: true, clientRequestId: 'parallel-broadcast', cwd, layout: 'dual',
  })).id)
  const [slow, healthy] = run.routes
  for (const route of run.routes) fake.session(route.sessionId).model = modelA
  const submission = {clientRequestId: 'parallel-send', routeIds: [slow.id, healthy.id], text: 'one answer each'}
  const deliver = fake.native.deliver
  const entered = Promise.withResolvers()
  const healthyDelivered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const attempts = []
  fake.native.deliver = async input => {
    attempts.push(input)
    if (input.sessionId === slow.sessionId && attempts.filter(attempt => attempt.sessionId === slow.sessionId).length === 1) {
      entered.resolve()
      await release.promise
      throw new Error('native admission disconnected')
    }
    const result = await deliver(input)
    if (input.sessionId === healthy.sessionId) healthyDelivered.resolve()
    return result
  }

  const first = service.followup(run.id, submission)
  let duplicate
  let dispatch
  try {
    await entered.promise
    await healthyDelivered.promise
    duplicate = service.followup(run.id, submission)
    const visible = await service.get(run.id)
    dispatch = visible.routes[0].dispatches.at(-1)
    assert.equal(dispatch.phase, 'uncertain')
    assert.equal(visible.routes[1].dispatches.at(-1).phase, 'queued')
    const cancelling = await service.cancel(run.id, slow.id, dispatch.id)
    const pending = cancelling.routes[0].dispatches.at(-1)
    assert.equal(pending.phase, 'uncertain')
    assert.equal(pending.admissionCancelRequested, true)
  } finally {
    release.resolve()
    await Promise.all([first, duplicate])
  }
  const after = await service.followup(run.id, submission)
  assert.equal(after.routes[0].dispatches.at(-1).phase, 'uncertain')
  assert.equal(attempts.length, 2, 'replay cannot restart a target with an unconfirmed cancellation')
  const retry = () => service.retryBroadcastTarget(run.id, submission.clientRequestId, slow.id, dispatch.id)
  const [retried] = await Promise.all([retry(), retry()])
  assert.equal(retried.routes[0].dispatches.at(-1).phase, 'queued')
  assert.equal(retried.routes[0].dispatches.at(-1).admissionCancelRequested, undefined)
  assert.deepEqual(attempts.filter(attempt => attempt.sessionId === slow.sessionId).map(attempt => attempt.requestId),
    [dispatch.requestId, dispatch.requestId])
})

test('a broadcast waits for healthy targets to persist when another target rejects before admission', {timeout: 10_000}, async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const run = await service.get((await service.openStandalone({
    nativeWorkbench: true, clientRequestId: 'partial-rejection', cwd, layout: 'dual',
  })).id)
  const [invalid, healthy] = run.routes
  for (const route of run.routes) fake.session(route.sessionId).model = modelA
  const submission = {clientRequestId: 'invalid-receipt', routeIds: [invalid.id, healthy.id], text: 'later target can still send'}
  await service.reserveFollowup(run.id, submission)
  const deliver = fake.native.deliver
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  fake.native.deliver = async input => {
    entered.resolve()
    await release.promise
    return deliver(input)
  }
  let settled = false
  const request = service.followup(run.id, {
    ...submission, attachmentReceipts: {[invalid.id]: ['invalid']},
  }).finally(() => {settled = true})
  const rejected = assert.rejects(request, {code: 'bad-request'})
  try {
    await entered.promise
    await service.get(run.id)
    assert.equal(settled, false)
    assert.equal(fake.deliveries.length, 0)
  } finally {
    release.resolve()
    await rejected
  }
  const current = await service.get(run.id)
  assert.equal(current.routes[0].dispatches.at(-1).phase, 'not-sent')
  assert.equal(current.routes[1].dispatches.at(-1).phase, 'queued')
  assert.deepEqual(fake.deliveries.map(input => input.sessionId), [healthy.sessionId])
})

test('cancels a waiting retry without claiming a native queue removal was confirmed', {timeout: 10_000}, async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const run = await service.get((await service.openStandalone({
    nativeWorkbench: true, clientRequestId: 'late-native-admission', cwd, layout: 'dual',
  })).id)
  const [route] = run.routes
  fake.session(route.sessionId).model = modelA
  const first = {clientRequestId: 'late-first', routeIds: [route.id], text: 'first'}
  const next = {clientRequestId: 'lane-blocker', routeIds: [route.id], text: 'next'}
  await service.reserveFollowup(run.id, first)
  await service.reserveFollowup(run.id, next)
  const deliver = fake.native.deliver
  const cancelQueued = fake.native.cancelQueued.bind(fake.native)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const attempts = []
  let nativeBusy = false
  let cancelsWhileBusy = 0
  fake.native.deliver = async input => {
    attempts.push(input)
    if (input.text === first.text && attempts.length === 1) return {status: 'timeout'}
    if (input.text === next.text) {
      nativeBusy = true
      entered.resolve()
      await release.promise
      nativeBusy = false
    }
    return deliver(input)
  }
  fake.native.cancelQueued = async (...args) => {
    if (!nativeBusy) return cancelQueued(...args)
    cancelsWhileBusy++
    return false
  }
  const uncertain = await service.followup(run.id, first)
  const original = uncertain.routes[0].dispatches.find(dispatch => dispatch.broadcastId === first.clientRequestId)
  const inFlight = service.followup(run.id, next)
  let waitingRetry
  try {
    await entered.promise
    waitingRetry = service.retryBroadcastTarget(run.id, first.clientRequestId, route.id, original.id)
    await service.get(run.id)
    await deliver(attempts[0])
    await service.get(run.id)
    const cancelled = await service.cancel(run.id, route.id, original.id)
    const target = cancelled.routes[0].dispatches.find(dispatch => dispatch.id === original.id)
    assert.equal(target.phase, 'queued', 'the host has accepted the request but has not cancelled it')
    assert.equal(target.admissionCancelRequested, true)
    assert.match(target.error, /状态未确认/)
    assert.equal(cancelsWhileBusy, 1)
  } finally {
    release.resolve()
    await Promise.all([inFlight, waitingRetry])
  }
  assert.equal(attempts.filter(input => input.text === first.text).length, 1, 'the waiting retry never reached the host')
  await service.retryBroadcastTarget(run.id, first.clientRequestId, route.id, original.id)
  assert.equal(attempts.filter(input => input.text === first.text).length, 1, 'confirmed queue evidence blocks explicit retry')
  const cancelled = await service.cancel(run.id, route.id, original.id)
  assert.equal(cancelled.routes[0].dispatches.find(dispatch => dispatch.id === original.id).phase, 'cancelled')
})

test('broadcast preserves per-session order and skips cancelled and detached targets before contacting the host', {timeout: 10_000}, async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const run = await service.get((await service.openStandalone({
    nativeWorkbench: true, clientRequestId: 'ordered-window', cwd, layout: 'dual',
  })).id)
  const [route] = run.routes
  fake.session(route.sessionId).model = modelA
  const submission = text => ({clientRequestId: `ordered-${text}`, routeIds: [route.id], text})
  const first = submission('first'), second = submission('second'), third = submission('third'), fourth = submission('fourth')
  for (const command of [first, second, third, fourth]) {
    await service.reserveFollowup(run.id, command)
  }
  const deliver = fake.native.deliver
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const fourthEntered = Promise.withResolvers()
  const releaseFourth = Promise.withResolvers()
  const attempts = []
  fake.native.deliver = async input => {
    attempts.push(input.text)
    if (input.text === first.text) {
      entered.resolve()
      await release.promise
    } else if (input.text === fourth.text) {
      fourthEntered.resolve()
      await releaseFourth.promise
    }
    return deliver(input)
  }
  const inFlight = [service.followup(run.id, first)]
  const stop = service.activate()
  let closing
  try {
    await entered.promise
    inFlight.push(service.followup(run.id, second), service.followup(run.id, third), service.followup(run.id, fourth))
    const visible = await service.get(run.id)
    const cancelled = visible.routes[0].dispatches.find(dispatch => dispatch.broadcastId === second.clientRequestId)
    assert.deepEqual(attempts, [first.text])
    await service.cancel(run.id, route.id, cancelled.id)
    await service.setWorkbenchWindowAttached(run.id, route.id, false)
    release.resolve()
    await Promise.all(inFlight)
    assert.deepEqual(attempts, [first.text], 'neither cancelled nor detached targets may be sent')
    await service.setWorkbenchWindowAttached(run.id, route.id, true)
    inFlight.push(service.followup(run.id, fourth))
    await fourthEntered.promise
    let closed = false
    closing = stop().then(() => {closed = true})
    await Promise.resolve()
    assert.equal(closed, false, 'shutdown drains an in-flight broadcast receipt')
  } finally {
    release.resolve()
    releaseFourth.resolve()
    await Promise.all(inFlight)
    await (closing ?? stop())
  }
  assert.deepEqual(attempts, [first.text, fourth.text])
  const after = (await service.store.read()).runs.find(saved => saved.id === run.id).routes[0].dispatches
  assert.equal(after.find(dispatch => dispatch.broadcastId === second.clientRequestId).phase, 'cancelled')
  assert.equal(after.find(dispatch => dispatch.broadcastId === third.clientRequestId).phase, 'not-sent')
  assert.equal(after.find(dispatch => dispatch.broadcastId === fourth.clientRequestId).phase, 'queued')
})

test('resumes an uncertain target on its original request id when the original admission never completed', async (t) => {
  const { fake, service, input, options } = await fixture(t)
  const run = await settledStart(service, input)
  const first = run.routes[0]
  const submission = { clientRequestId: 'unknown-admission', routeIds: [first.id], text: 'Keep the original native request' }
  const reserved = await service.reserveFollowup(run.id, submission)
  assert.equal(reserved.routes[0].dispatches.at(-1).uncertainSince, undefined)
  fake.admission.set(first.title, 'timeout')
  const timedOut = await service.followup(run.id, submission)
  const dispatch = timedOut.routes[0].dispatches.at(-1)
  assert.equal(dispatch.phase, 'uncertain')
  assert.ok(Date.parse(dispatch.uncertainSince) >= Date.parse(dispatch.createdAt))

  const oldUncertainty = new Date(Date.now() - 120_000).toISOString()
  await service.store.update(db => {
    const saved = db.runs.find(item => item.id === run.id).routes[0].dispatches.at(-1)
    saved.createdAt = oldUncertainty
    saved.uncertainSince = oldUncertainty
  })
  const restarted = new ComparisonService({}, options)
  const observed = await restarted.get(run.id)
  assert.equal(observed.routes[0].dispatches.at(-1).uncertainSince, oldUncertainty)
  const repeatedReceipt = (await restarted.followup(run.id, submission)).routes[0].dispatches.at(-1)
  assert.equal(repeatedReceipt.phase, 'uncertain')
  assert.equal(repeatedReceipt.requestId, dispatch.requestId)
  assert.equal(repeatedReceipt.uncertainSince, oldUncertainty)
  const stillUncertain = await restarted.retryBroadcastTarget(run.id, submission.clientRequestId, first.id, dispatch.id)
  const rechecked = stillUncertain.routes[0].dispatches.at(-1)
  assert.equal(rechecked.phase, 'uncertain')
  assert.equal(rechecked.requestId, dispatch.requestId)
  assert.ok(Date.parse(rechecked.uncertainSince) > Date.parse(oldUncertainty))

  fake.admission.delete(first.title)
  const resent = await restarted.retryBroadcastTarget(run.id, submission.clientRequestId, first.id, dispatch.id)
  assert.equal(resent.routes[0].dispatches.at(-1).requestId, dispatch.requestId)
  assert.equal(resent.routes[0].dispatches.at(-1).phase, 'queued')
  assert.equal(resent.routes[0].dispatches.at(-1).uncertainSince, undefined)
  const sends = fake.deliveries.length
  await restarted.followup(run.id, submission)
  assert.equal(fake.deliveries.length, sends)
})

test('DSH adoption preserves another window’s queued request even with the old cancellation preference', async (t) => {
  const {cwd, fake, service: previous, options} = await fixture(t)
  await previous.saveSettings({...await previous.settings(), stopOthersOnSelect: true})
  const run = await previous.get((await previous.openStandalone({nativeWorkbench: true, layout: 'dual',
    clientRequestId: 'adoption-keeps-queued-window', cwd})).id)
  assert.equal(run.stopOthersOnSelect, true, 'the policy also applies to existing workbenches with the old preference')
  const service = new ComparisonService(previous.ctx, {...options, keepOtherWindowsOnAdoption: true})
  const [first, second] = run.routes
  fake.session(first.sessionId).model = modelA
  fake.session(second.sessionId).model = modelB
  const sent = await service.followup(run.id, {clientRequestId: 'broadcast-before-adoption',
    routeIds: [first.id, second.id], text: 'Compare these approaches'})
  const [firstDispatch, secondDispatch] = sent.routes.map(route => route.dispatches.at(-1))
  assert.equal(secondDispatch.phase, 'queued')
  fake.complete(first.sessionId, firstDispatch.requestId, 'First window reply')
  const ready = await service.get(run.id)
  const selected = await service.select(run.id, first.id, ready.routes[0].result.id)
  assert.equal(selected.run.routes[1].dispatches.at(-1).phase, 'queued')
  assert.ok(fake.session(second.sessionId).queue.some(message => message.source.rpcId === secondDispatch.requestId))
  const cancelled = await service.cancel(run.id, second.id, secondDispatch.id)
  assert.equal(cancelled.routes[1].dispatches.at(-1).phase, 'cancelled')
})

test('adoption pauses automatic replay but permits explicit retry of an unsent original broadcast target', async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, layout: 'dual',
    clientRequestId: 'adoption-partial-broadcast', cwd})).id)
  const [first, second] = run.routes
  fake.session(first.sessionId).model = modelA
  fake.session(second.sessionId).model = modelB
  const receiptA = '123e4567-e89b-12d3-a456-426614174021'
  const receiptB = '123e4567-e89b-12d3-a456-426614174022'
  const submission = {clientRequestId: 'partially-uploaded-broadcast', routeIds: [first.id, second.id],
    text: 'Compare this requirement', attachments: [{name: 'requirement.txt', type: 'text/plain', size: 16, sha256: 'a'.repeat(64)}]}
  const sent = await service.followup(run.id, {...submission,
    attachmentReceipts: {[first.id]: [receiptA]}, uploadErrors: {[second.id]: 'Upload interrupted'}})
  const [admitted, pending] = sent.routes.map(route => route.dispatches.at(-1))
  assert.equal(pending.phase, 'not-sent')
  assert.deepEqual(sent.broadcasts[0].attachments, submission.attachments)
  fake.complete(first.sessionId, admitted.requestId, 'A completed result')
  await service.select(run.id, first.id, (await service.get(run.id)).routes[0].result.id)
  const restarted = new ComparisonService({}, options)
  const count = fake.deliveries.length
  const replayed = await restarted.followup(run.id, {...submission,
    attachmentReceipts: {[first.id]: [receiptA], [second.id]: [receiptB]}})
  assert.equal(replayed.routes[1].dispatches.at(-1).phase, 'not-sent')
  assert.equal(fake.deliveries.length, count)
  const retried = await restarted.retryBroadcastTarget(run.id, submission.clientRequestId, second.id, pending.id, [receiptB])
  assert.equal(retried.routes[1].dispatches.at(-1).phase, 'queued')
  assert.equal(retried.routes[1].dispatches.at(-1).requestId, pending.requestId)
  assert.equal(fake.deliveries.length, count + 1)
  assert.equal(fake.deliveries.at(-1).sessionId, second.sessionId)
  await restarted.retryBroadcastTarget(run.id, submission.clientRequestId, second.id, pending.id, [receiptB])
  assert.equal(fake.deliveries.length, count + 1)
  assert.equal((await restarted.get(run.id)).selection.routeId, first.id)
  await assert.rejects(restarted.reserveFollowup(run.id, {...submission,
    attachments: [{...submission.attachments[0], sha256: 'b'.repeat(64)}]}), {code: 'broadcast-changed'})
})

test('keeps a locally cancelled reservation stopped until the original target is explicitly retried', async (t) => {
  const { fake, service, input } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  const submission = { clientRequestId: 'cancel-before-native', routeIds: [route.id], text: 'Reserved text' }
  const reserved = await service.reserveFollowup(run.id, submission)
  const dispatch = reserved.routes[0].dispatches.at(-1)
  const initialSends = fake.deliveries.length
  await service.cancel(run.id, route.id, dispatch.id)
  assert.equal((await service.followup(run.id, submission)).routes[0].dispatches.at(-1).phase, 'cancelled')
  assert.equal(fake.deliveries.length, initialSends)
  const retried = await service.retryBroadcastTarget(run.id, submission.clientRequestId, route.id, dispatch.id)
  assert.equal(retried.routes[0].dispatches.at(-1).requestId, dispatch.requestId)
  assert.equal(retried.routes[0].dispatches.at(-1).phase, 'queued')
  assert.equal(fake.deliveries.length, initialSends + 1)
})

test('retries a cancelled reservation through a timeout and restart on the original request id', async (t) => {
  const { fake, service, input, options } = await fixture(t)
  const run = await settledStart(service, input)
  const route = run.routes[0]
  const submission = { clientRequestId: 'cancel-flag-survives', routeIds: [route.id], text: 'Reserved text' }
  const reserved = await service.reserveFollowup(run.id, submission)
  const dispatch = reserved.routes[0].dispatches.at(-1)
  const initialSends = fake.deliveries.length
  // Cancel before it ever reaches the host: cancelledBeforeAdmission must be set.
  await service.cancel(run.id, route.id, dispatch.id)
  const cancelled = (await service.get(run.id)).routes[0].dispatches.at(-1)
  assert.equal(cancelled.phase, 'cancelled')
  assert.equal(cancelled.cancelledBeforeAdmission, true)
  assert.equal(fake.deliveries.length, initialSends)

  fake.admission.set(route.title, 'timeout')
  const timedOut = await service.retryBroadcastTarget(run.id, submission.clientRequestId, route.id, dispatch.id)
  assert.equal(timedOut.routes[0].dispatches.at(-1).phase, 'uncertain')
  assert.equal(timedOut.routes[0].dispatches.at(-1).cancelledBeforeAdmission, undefined)
  assert.equal(fake.deliveries.length, initialSends + 1)

  // A legacy installation can have persisted the cancellation flag after this timeout.
  await service.store.update(db => {
    db.runs.find(value => value.id === run.id).routes[0].dispatches.at(-1).cancelledBeforeAdmission = true
  })
  const restarted = new ComparisonService({}, options)
  fake.admission.delete(route.title)
  const retried = await restarted.retryBroadcastTarget(run.id, submission.clientRequestId, route.id, dispatch.id)
  const after = retried.routes[0].dispatches
  assert.equal(after.length, reserved.routes[0].dispatches.length, 'retry must not append a duplicate dispatch')
  assert.equal(after.at(-1).requestId, dispatch.requestId)
  assert.equal(after.at(-1).phase, 'queued')
  assert.equal(fake.deliveries.length, initialSends + 2)

  // A second retry on an already-accepted window is a no-op (idempotent).
  await restarted.retryBroadcastTarget(run.id, submission.clientRequestId, route.id, dispatch.id)
  assert.equal(fake.deliveries.length, initialSends + 2, 'accepted windows are not resent')
})

test('adds independent candidates while the original mainline and its official children keep running', async (t) => {
  const {cwd,fake,service,input}=await fixture(t)
  const boundary=fake.source.events.at(-1).seq
  const index=await readFile(join(cwd,'.git','index'))
  begin(fake.source,'Work already in progress','original-work')
  fake.source.children=[{sessionId:'official-child',title:'实现子任务',status:'running',active:true,lastEventSeq:7}]
  const original=structuredClone(fake.source.events)
  const run=await settledStart(service,input)
  assert.equal(run.sourceAtSeq,boundary)
  assert.equal(run.startFrom,'latest-completed')
  assert.equal(run.contextPartial,true)
  assert.equal(run.mainline.sessionId,sourceId)
  assert.equal(run.mainline.phase,'running')
  assert.equal(run.mainline.children[0].active,true)
  assert.equal(run.mainline.result.snapshotId,undefined)
  assert.equal(fake.deliveries.length,2)
  assert.ok(fake.deliveries.every(delivery=>delivery.sessionId!==sourceId))
  assert.deepEqual(fake.source.events,original)
  assert.deepEqual(await readFile(join(cwd,'.git','index')),index)
  for(const route of run.routes) {
    assert.notEqual(route.cwd,cwd)
    assert.deepEqual(fake.session(route.sessionId).events.slice(0,boundary+1),original.slice(0,boundary+1))
    assert.ok(!fake.session(route.sessionId).events.some(event=>event.data.message?.source?.rpcId==='original-work'))
    fake.complete(route.sessionId,route.dispatches[0].requestId,'Candidate complete')
  }
  assert.equal((await service.get(run.id)).phase,'running','candidates finishing must not imply the original team finished')
  const chosen=await service.select(run.id,'mainline')
  assert.equal(chosen.sessionId,sourceId)
  assert.equal(chosen.run.selection.routeId,'mainline')
  assert.equal((await service.list(sourceId)).continuationSessionId,sourceId)
  assert.deepEqual(fake.source.events,original,'choosing mainline must not send, cancel, restart or change its permissions')
})

test('a running child does not block new windows; the original result waits for verified child completion', async (t) => {
  const {cwd,fake,service,input}=await fixture(t)
  const child={cwd,turn:0,events:[],queue:[]}
  begin(child,'Fix the original bug','child-work')
  fake.sessions.set('official-child',child)
  fake.source.children=[{sessionId:'official-child',title:'修复',status:'running',active:true,lastEventSeq:child.events.at(-1).seq}]
  const prepared=await service.prepare(sourceId)
  await writeFile(join(cwd,'README.md'),'ongoing child changes before split\n')
  const run=await settledStart(service,{...input,slots:[slots[0]],expectedFingerprint:prepared.code.fingerprint})
  assert.equal(run.routes.length,1)
  assert.equal(run.mainline.phase,'running')
  assert.equal(run.mainline.result.snapshotId,undefined)
  assert.equal(await readFile(join(run.routes[0].cwd,'README.md'),'utf8'),'ongoing child changes before split\n')
  await writeFile(join(cwd,'README.md'),'final original solution\n')
  append(child,'tool/call',{turn:child.turn,name:'bash',callId:'child-test',arguments:{command:'npm test'}})
  append(child,'tool/result',{turn:child.turn,meta:{exitCode:0},message:{source:{kind:'tool',callId:'child-test'},content:blocks('child tests passed'),isError:false}})
  end(child,'Child fixed it')
  fake.source.children=[{sessionId:'official-child',title:'修复',status:'completed',active:false,lastEventSeq:child.events.at(-1).seq}]
  const completed=await service.get(run.id)
  assert.ok(completed.mainline.result.snapshotId)
  assert.match(completed.mainline.result.patch,/final original solution/)
  assert.match(completed.mainline.result.tests[0].output,/子任务：修复/)
  assert.equal(completed.mainline.result.tests[0].status,'passed')
  const old=structuredClone(completed.mainline.result)
  begin(fake.source,'Continue original work','next-source')
  await writeFile(join(cwd,'README.md'),'later original solution\n')
  const later=await service.get(run.id)
  assert.equal(later.mainline.phase,'running')
  assert.deepEqual(later.mainline.result,old,'a later running source turn must preserve fixed original evidence')
})

test('refreshing an unchanged wait for candidate children leaves the saved revision alone', async t => {
  const {fake, service, input} = await fixture(t)
  const run = await settledStart(service, {...input, slots: [slots[0]]})
  const route = run.routes[0]
  fake.complete(route.sessionId, route.dispatches[0].requestId, 'Candidate delegated work')
  const session = fake.sessions.get(route.sessionId)
  const user = session.events.findLast(event => event.type === 'user/message')
  user.time = Date.now()
  session.children = [{sessionId: 'candidate-child', parentSessionId: route.sessionId,
    status: 'running', active: true, lastTurnStartAt: user.time + 1}]
  const waiting = await service.get(run.id)
  assert.equal(waiting.routes[0].phase, 'running')
  assert.equal(waiting.routes[0].dispatches[0].result, undefined)
  await delay(5)
  const next = await service.get(run.id)
  assert.equal(next.updatedAt, waiting.updatedAt)
  assert.equal(next.routes[0].dispatches[0].result, undefined)
})

test('first-turn comparisons show the mainline and wait without cloning an incomplete context', async (t) => {
  const {fake,service,input}=await fixture(t)
  fake.source.events=fake.source.events.slice(0,1)
  fake.source.turn=0
  begin(fake.source,'First task','first-source')
  const run=await settledStart(service,input)
  assert.equal(run.phase,'waiting_source')
  assert.equal(run.mainline.phase,'running')
  assert.equal(fake.createAttempts.length,0)
  const boundary=end(fake.source,'Initial task delegated')
  fake.source.children=[{sessionId:'still-running-child',status:'running',active:true}]
  await service.tick()
  const parallel=await service.get(run.id)
  assert.equal(parallel.sourceAtSeq,boundary.seq)
  assert.equal(parallel.routes.length,2)
  assert.equal(fake.createAttempts.length,2)
  assert.equal(parallel.mainline.phase,'running')
})

test('selecting a candidate and undoing returns to a deliberately retained mainline', async (t) => {
  const {fake,service,input}=await fixture(t)
  const run=await settledStart(service,input)
  await service.select(run.id,'mainline')
  const route=run.routes[0]
  fake.complete(route.sessionId,route.dispatches[0].requestId,'Alternative reply')
  const ready=await service.get(run.id)
  await service.select(run.id,route.id,ready.routes[0].result.id)
  const undone=await service.unselect(run.id)
  assert.equal(undone.sessionId,sourceId)
  assert.equal(undone.run.selection.routeId,'mainline')
  const restarted=new ComparisonService({}, {native:fake.native,validateModel:async()=>{}})
  assert.equal((await restarted.get(run.id)).mainline.sessionId,sourceId)
  assert.equal((await restarted.list(sourceId)).continuationSessionId,sourceId)
})

test('busy or unknown source descendants block applying a selected candidate to the original workspace', async (t) => {
  const {cwd,fake,service,input}=await fixture(t)
  const run=await settledStart(service,input)
  const route=run.routes[0]
  await writeFile(join(route.cwd,'candidate.txt'),'chosen fix\n')
  fake.complete(route.sessionId,route.dispatches[0].requestId,'Alternative')
  const result=(await service.get(run.id)).routes[0].result
  await service.select(run.id,route.id,result.id)
  const preview=await service.previewApplication(run.id,route.id,result.id)
  assert.equal(preview.canApply,true)
  fake.source.children=[{sessionId:'child',status:'queued',active:true}]
  assert.equal((await service.previewApplication(run.id,route.id,result.id)).canApply,false)
  await assert.rejects(service.applyApplication(run.id,route.id,result.id,preview.fingerprint),error=>error.code==='busy')
  fake.source.children=[]
  fake.source.childrenKnown=false
  assert.equal((await service.previewApplication(run.id,route.id,result.id)).canApply,false)
  await assert.rejects(service.applyApplication(run.id,route.id,result.id,preview.fingerprint),error=>error.code==='busy')
  await assert.rejects(readFile(join(cwd,'candidate.txt')),{code:'ENOENT'})
  fake.source.childrenKnown=true
  const observe=fake.native.observe
  let checks=0
  fake.native.observe=async id=>{
    const source=await observe(id)
    if(id===sourceId && ++checks===2) source.children=[{sessionId:'new-child',status:'running',active:true}]
    return source
  }
  await assert.rejects(service.applyApplication(run.id,route.id,result.id,preview.fingerprint),error=>error.code==='busy')
  assert.equal(checks,2,'child admission is rechecked immediately before applying, after the Git preflight')
  await assert.rejects(readFile(join(cwd,'candidate.txt')),{code:'ENOENT'})
})

test('the manual source must be a mainline, not an official subagent session', async (t) => {
  const {fake,service,input}=await fixture(t)
  fake.source.origin='subagent'
  await assert.rejects(service.start(input),error=>error.code==='subagent-source')
  assert.equal(fake.createAttempts.length,0)
})

test('mainline evidence retries transient capture failures and never attributes inherited tests to a child', async (t) => {
  const {fake,service,input,cwd}=await fixture(t)
  const inherited=structuredClone(fake.source.events)
  const inheritedEnd=inherited.pop()
  inherited.push({type:'tool/call',seq:inherited.length,data:{turn:1,name:'bash',callId:'inherited-test',arguments:{command:'npm test'}}})
  inherited.push({type:'tool/result',seq:inherited.length,data:{turn:1,meta:{exitCode:0},message:{source:{kind:'tool',callId:'inherited-test'},content:blocks('historic parent test'),isError:false}}})
  inherited.push({...inheritedEnd,seq:inherited.length})
  fake.sessions.set('seeded-child',{cwd,events:inherited,inheritedEventCount:inherited.length,queue:[]})
  fake.source.children=[{sessionId:'seeded-child',status:'idle',active:false,lastEventSeq:inherited.at(-1).seq}]
  let unavailable=true
  const readOwn=fake.native.readOwnEvents
  fake.native.readOwnEvents=async id=>{if(unavailable) throw new Error('temporary child read error');return readOwn(id)}
  const run=await settledStart(service,input)
  assert.equal(run.mainline.result.snapshotId,undefined)
  const count=run.mainline.results.length
  assert.equal((await service.get(run.id)).mainline.results.length,count,'repeated failed capture must not manufacture result versions')
  unavailable=false
  const recovered=await service.get(run.id)
  assert.ok(recovered.mainline.result.snapshotId)
  assert.deepEqual(recovered.mainline.result.tests,[])
  const fixed=structuredClone(recovered.mainline.result)
  fake.source.childrenKnown=false
  await writeFile(join(cwd,'README.md'),'unrelated later edit\n')
  assert.deepEqual((await service.get(run.id)).mainline.result,fixed)
  fake.source.childrenKnown=true
  fake.source.children[0].status='completed'
  assert.deepEqual((await service.get(run.id)).mainline.result,fixed,'idle/completed catalog changes cannot overwrite the original fixed files')
})

test('standalone preset opens independent empty windows once and broadcasts the first question without a mainline', async (t) => {
  const {cwd, fake, service, git} = await fixture(t)
  const index = await readFile(join(cwd,'.git','index'))
  await service.saveSettings({automatic:'explicit',defaultPresetId:'pair',stopOthersOnSelect:false,
    presets:[{id:'pair',name:'Two models',mode:'trial',slots,testCommand:'npm test'}]})
  const prepared = await service.prepareStandalone(cwd)
  assert.equal(prepared.source.sessionId,'')
  const input={clientRequestId:'independent-open',cwd,expectedFingerprint:prepared.code.fingerprint}
  const opened=await service.openStandalone(input)
  const run=await service.get(opened.id)
  assert.equal(run.entry,'standalone')
  assert.equal(run.mainline,undefined)
  assert.equal(run.sourceAtSeq,-1)
  assert.equal(run.phase,'ready')
  assert.deepEqual(run.routes.map(r=>r.model),[modelA,modelB])
  assert.deepEqual(run.routes.map(r=>r.phase),['idle','idle'])
  assert.equal(fake.deliveries.length,0,'opening does not spend model calls')
  assert(fake.createAttempts.every(r=>r.standalone===true && r.atSeq===-1))
  assert(fake.createAttempts.every(r=>fake.session(r.sessionId).events.length===0))
  assert.equal((await service.openStandalone(input)).id,run.id)
  assert.equal(fake.createAttempts.length,2,'repeated request does not create more sessions')
  assert.equal((await service.list('', 'standalone')).runs.length,0)
  const sent=await service.followup(run.id,{routeIds:run.routes.map(r=>r.id),text:question})
  assert.equal(sent.question,question)
  assert.ok(sent.routes[0].dispatches[0].broadcastId)
  assert.equal(sent.routes[0].dispatches[0].broadcastId, sent.routes[1].dispatches[0].broadcastId)
  assert.equal(fake.deliveries.length,2)
  assert(fake.deliveries.every(r=>r.text===question))
  assert.deepEqual(await readFile(join(cwd,'.git','index')),index)
  assert.equal(git('status','--porcelain'),'M README.md')
})

test('standalone opens unconfigured native sessions and checks every selected model before broadcasting', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const started = await service.openStandalone({clientRequestId:'unconfigured-pair',cwd})
  const run = await service.get(started.id)
  assert.deepEqual(run.routes.map(route => [route.title,route.phase,route.model]), [
    ['窗口 1','idle',undefined], ['窗口 2','idle',undefined],
  ])
  assert.equal(fake.createAttempts.length,2)
  assert(fake.createAttempts.every(input => input.standalone && input.model === undefined))
  assert.equal(fake.deliveries.length,0)
  const [first,second] = run.routes
  const ids = [first.id,second.id]
  await assert.rejects(service.checkFollowup(run.id,ids), error =>
    error.code === 'model-required' && error.message.includes('窗口 1') && error.message.includes('窗口 2'))
  fake.session(first.sessionId).model = modelA
  await assert.rejects(service.followup(run.id,{routeIds:ids,text:question}), error =>
    error.code === 'model-required' && error.message.includes('窗口 2') && !error.message.includes('窗口 1'))
  assert.deepEqual(await service.checkFollowup(run.id,[first.id]),{ready:true})
  assert.equal(fake.deliveries.length,0,'a missing model never partially sends a broadcast')
  const unsent = await service.get(run.id)
  assert.equal(unsent.question,'')
  assert(unsent.routes.every(route => !route.dispatches.length))
  fake.session(second.sessionId).model = modelB
  await service.followup(run.id,{routeIds:ids,text:question})
  assert.deepEqual(fake.deliveries.map(delivery => delivery.sessionId).sort(), [first.sessionId,second.sessionId].sort())
})

test('each layout opens its own native slots and remembers only explicit model selections', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  await service.saveSettings({automatic:'explicit',defaultPresetId:'legacy',stopOthersOnSelect:false,
    presets:[{id:'legacy',name:'Legacy preset',mode:'plan',slots}]})
  const open = async (layout, suffix = 'first') => service.get((await service.openStandalone({
    clientRequestId:`layout-${layout}-${suffix}`, layout, cwd,
  })).id)
  const pair = await open('dual')
  assert.equal(pair.layout,'dual')
  assert.equal(pair.collapseUnselected,true)
  assert.equal(pair.remindWorktreeCleanup,false)
  assert.deepEqual(pair.routes.map(route => route.model),[undefined,undefined])
  assert(pair.routes.every(route => route.cwd === cwd))
  assert(fake.createAttempts.every(input => input.layoutManaged === true && input.model === undefined))
  const withEffort = {...modelB, reasoningEffort:'high'}
  const selecting = service.selectLayoutModel(pair.routes[1].sessionId,withEffort)
  const opening = open('dual','reopen')
  assert.deepEqual(await selecting,{selected:withEffort})
  assert.deepEqual((await opening).routes.map(route => route.model),[undefined,withEffort])
  assert.deepEqual((await service.settings()).layoutModels,{dual:[null,withEffort]})
  for (const [layout,count] of [['single',1],['triple',3],['quad',4],['hexa',6]]) {
    const first = await open(layout)
    assert.equal(first.routes.length,count)
    assert(first.routes.every(route => route.model === undefined))
  }
  assert.deepEqual((await service.list('', 'standalone')).runs, [])
  assert.equal(fake.deliveries.length,0)
})

test('DSH preflights saved reasoning levels before launching windows and keeps provider diagnostics private', async t => {
  const {cwd, fake, options} = await fixture(t)
  const selected = {...modelA, reasoningEffort: 'high'}
  const allowed = {...modelB, reasoningEffort: 'low'}
  const diagnostic = '/fixture/private/provider-config'
  const registry = {
    async listModels() { return [{id: modelA.model}, {id: modelB.model}] },
    async resolveCallConfig(config) {
      if (config.reasoningEffort === 'high') {
        throw Object.assign(new Error(diagnostic), {name: 'LlmError', code: 'UNSUPPORTED_REASONING_EFFORT'})
      }
    },
  }
  const ctx = {get: key => key === 'llm' ? registry : undefined}
  const validateModel = model => validateComparisonModel(ctx, model)
  const service = new ComparisonService(ctx, {...options, validateModel})
  const preset = {id: 'effort', name: 'Effort', mode: 'plan', slots: [{title: 'One', model: selected}]}
  await service.saveSettings({...await service.settings(), presets: [preset]}, [
    {layout: 'dual', index: 0, model: selected}, {layout: 'dual', index: 1, model: allowed},
  ])
  assert.deepEqual((await service.settings()).presets[0].slots[0].model, selected)
  await assert.rejects(service.openStandalone({clientRequestId: 'invalid-preset', cwd, presetId: preset.id}), {
    code: 'model-unavailable', status: 400, message: '当前模型不支持此推理强度，请重新选择推理强度或模型。',
  })
  assert.equal(fake.createAttempts.length, 0)
  const opened = await service.get((await service.openStandalone({clientRequestId: 'changed-catalog', cwd, layout: 'dual'})).id)
  assert.deepEqual(opened.routes.map(route => route.model), [undefined, allowed])
  assert.equal(fake.createAttempts.length, 2)
  assert.deepEqual((await service.settings()).layoutModels.dual, [selected, allowed])
  registry.listModels = async () => { throw new Error(diagnostic) }
  await assert.rejects(validateModel(allowed), {status: 503, message: '暂时无法校验 DSH 模型，请稍后重试。'})
})

test('a workbench keeps its sessions, common Git start and history while adding and moving windows', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'compose-windows', cwd})
  const original = await service.get(opened.id)
  const [first, second] = original.routes
  begin(fake.session(first.sessionId), 'Keep the original conversation', 'first-workbench-message')
  end(fake.session(first.sessionId), 'Original answer')
  await service.get(original.id)
  const originalIds = original.routes.map(route => route.id)
  const preview = await service.previewWorkbenchResize(original.id, 'triple', originalIds)
  assert.equal(preview.git?.originalCommit, original.baseCommit)
  assert.equal(preview.git?.latestCommit, original.baseCommit)
  const [added, repeated] = await Promise.all([
    service.resizeWorkbench(original.id, 'triple', originalIds, []),
    service.resizeWorkbench(original.id, 'triple', originalIds, []),
  ])
  assert.equal(added.layout, 'triple')
  assert.deepEqual(repeated.routes.map(route => route.id), added.routes.map(route => route.id))
  const expanded = await service.get(original.id)
  const third = expanded.routes[2]
  assert.deepEqual(expanded.routes.slice(0, 2).map(route => route.sessionId), [first.sessionId, second.sessionId])
  assert.equal(expanded.routes.length, 3)
  assert.equal(fake.createAttempts.filter(attempt => attempt.sessionId === third.sessionId).length, 1)
  assert.notEqual(third.cwd, first.cwd)
  assert.equal(execFileSync('git', ['-C', third.cwd, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(), original.baseCommit)
  assert.equal(git('rev-parse', 'HEAD'), original.baseCommit)
  assert.deepEqual((await service.workbenches(cwd))[0].members.map(member => member.sessionId),
    [first.sessionId, second.sessionId, third.sessionId])

  await service.setWorkbenchWindowAttached(original.id, second.id, false)
  assert.deepEqual(await service.workbenches(undefined, second.sessionId), [])
  await assert.rejects(service.checkFollowup(original.id, [second.id]), error => error.code === 'bad-state')
  assert.ok(!(await service.previewSelectionCleanup(original.id, first.id)).items.some(item => item.routeId === second.id))
  assert.equal(fake.session(second.sessionId).cwd, second.cwd)
  assert.equal(await readFile(join(second.cwd, 'README.md'), 'utf8'), 'common original\n')
  const reopened = new ComparisonService({}, options)
  const restored = await reopened.setWorkbenchWindowAttached(original.id, second.id, true)
  assert.deepEqual(restored.routes.map(route => route.sessionId), [first.sessionId, second.sessionId, third.sessionId])
  assert.equal(restored.routes[1].detachedAt, undefined)
  assert.ok(fake.session(first.sessionId).events.some(event => JSON.stringify(event).includes('Original answer')))

  const windowIds = restored.routes.map(route => route.id)
  const [wider, replay] = await Promise.all([
    reopened.resizeWorkbench(original.id, 'hexa', windowIds, []),
    reopened.resizeWorkbench(original.id, 'hexa', windowIds, []),
  ])
  assert.equal(wider.layout, 'hexa')
  assert.equal(wider.routes.length, 6)
  assert.deepEqual(replay.routes.map(route => route.sessionId), wider.routes.map(route => route.sessionId))
  const full = await reopened.get(original.id)
  assert.ok(full.routes.every(route => execFileSync('git', ['-C', route.cwd, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() === original.baseCommit))
  assert.equal((await reopened.workbenches(cwd))[0].members.length, 6)
  const fullIds = full.routes.map(route => route.id)
  await assert.rejects(reopened.resizeWorkbench(original.id, 'dual', fullIds, fullIds.slice(3)), {code: 'bad-request'})
  assert.equal((await reopened.workbenches(cwd))[0].members.length, 6)
  const removeIds = [fullIds[1], ...fullIds.slice(3)]
  const shrunk = await reopened.resizeWorkbench(original.id, 'dual', fullIds, removeIds)
  assert.equal(shrunk.layout, 'dual')
  assert.deepEqual(shrunk.routes.filter(route => !route.detachedAt).map(route => route.sessionId), [first.sessionId, third.sessionId])
  const again = new ComparisonService({}, options)
  const [group] = await again.workbenches(cwd)
  assert.equal(group.id, original.id)
  assert.equal(group.layout, 'dual')
  assert.deepEqual(group.members.map(member => member.sessionId), [first.sessionId, third.sessionId])
  assert.equal(await readFile(join(second.cwd, 'README.md'), 'utf8'), 'common original\n')

  const pair = [first.id, third.id]
  const localNotes = join(first.cwd, 'notes-local.txt')
  await writeFile(localNotes, 'keep the uncommitted changes\n')
  assert.deepEqual(await again.previewWorkbenchResize(original.id, 'single', pair), {})
  await assert.rejects(again.resizeWorkbench(original.id, 'single', pair, []), {code: 'bad-request'})
  await assert.rejects(again.resizeWorkbench(original.id, 'single', [third.id, second.id], [second.id]), {code: 'bad-state'})
  const single = await again.resizeWorkbench(original.id, 'single', pair, [first.id])
  assert.equal(single.layout, 'single')
  assert.deepEqual(single.routes.filter(route => !route.detachedAt).map(route => route.sessionId), [third.sessionId])
  assert.deepEqual(await again.resizeWorkbench(original.id, 'single', pair, [first.id]), single)
  const reopenedSingle = new ComparisonService({}, options)
  const [singleGroup] = await reopenedSingle.workbenches(cwd)
  assert.equal(singleGroup.layout, 'single')
  assert.deepEqual(singleGroup.members.map(member => member.sessionId), [third.sessionId])
  assert.equal(await readFile(localNotes, 'utf8'), 'keep the uncommitted changes\n')
  assert.equal(git('-C', first.cwd, 'branch', '--show-current'), first.branch)
  assert.ok(fake.session(first.sessionId).events.some(event => JSON.stringify(event).includes('Original answer')))
  const addedBack = await reopenedSingle.setWorkbenchWindowAttached(original.id, first.id, true)
  assert.equal(addedBack.layout, 'dual')
  assert.deepEqual(addedBack.routes.filter(route => !route.detachedAt).map(route => route.sessionId), [first.sessionId, third.sessionId])
  const removedByWindowControl = await reopenedSingle.setWorkbenchWindowAttached(original.id, first.id, false)
  assert.equal(removedByWindowControl.layout, 'single')
  await assert.rejects(reopenedSingle.setWorkbenchWindowAttached(original.id, third.id, false), {code: 'bad-state'})
  assert.equal(fake.deliveries.length, 0)
})

async function readPreparedWindow(service, runId, index) {
  const controller = new AbortController()
  const {signal} = controller
  const read = async () => {
    while (!signal.aborted) {
      const progress = await service.get(runId, true, true)
      if (progress.routes[index].cwd) return progress
      await delay(10, undefined, {signal})
    }
  }
  try { return await Promise.race([read(), delay(5000, undefined, {signal, ref: false})]) }
  finally { controller.abort() }
}

test('opening a workbench exposes a verified window before its sibling is ready', async t => {
  const {cwd, fake, service} = await fixture(t)
  let releaseSlow
  let releaseRefresh
  const slow = new Promise(resolve => { releaseSlow = resolve })
  const refreshing = new Promise(resolve => { releaseRefresh = resolve })
  fake.beforeCreate.set('窗口 2', () => slow)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'show-first-ready-window-before-slow-sibling', cwd})
  let completeRead = false
  const fullRead = service.get(opened.id).then(ready => {
    completeRead = true
    return ready
  })
  const observe = fake.native.observe
  fake.native.observe = async id => {
    if (id === opened.routes[1].sessionId) await refreshing
    return observe(id)
  }
  try {
    const progress = await readPreparedWindow(service, opened.id, 0)
    assert.ok(progress, 'the first window can be read while its sibling is still blocked')
    assert.equal(progress.phase, 'preparing')
    assert.deepEqual(progress.routes.map(route => route.phase), ['idle', 'preparing'])
    assert.equal(progress.routes[0].cwd, fake.session(opened.routes[0].sessionId).cwd)
    assert.equal(progress.routes[1].cwd, undefined, 'an allocated worktree does not expose an unverified session')
    assert.equal(completeRead, false, 'authoritative readers still wait for preparation and reconciliation')
    const chosen = await Promise.race([service.selectLayoutModel(opened.routes[0].sessionId, modelA),
      delay(5000, undefined, {ref: false})])
    assert.deepEqual(chosen, {selected: modelA}, 'the verified window can choose its model before its sibling opens')
    releaseSlow()
    const bothBound = await readPreparedWindow(service, opened.id, 1)
    assert.ok(bothBound, 'the last window can be read while the final refresh is still blocked')
    assert.equal(bothBound.routes[1].cwd, fake.session(opened.routes[1].sessionId).cwd)
    assert.equal(completeRead, false)
  } finally {
    releaseSlow()
    releaseRefresh()
    const ready = await fullRead
    assert.deepEqual(ready.routes.map(route => route.phase), ['idle', 'idle'])
  }
})

test('resize prepares the next independent worktree while a sibling session is still opening', async t => {
  const {cwd, fake, service, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'overlap-new-worktree-and-session', cwd})
  const original = await service.get(opened.id)
  let releaseSlow
  let secondStarted
  const slow = new Promise(resolve => { releaseSlow = resolve })
  const second = new Promise(resolve => { secondStarted = resolve })
  fake.beforeCreate.set('窗口 3', () => slow)
  fake.beforeCreate.set('窗口 4', secondStarted)
  fake.failCreate.add('窗口 3')
  const requested = await service.resizeWorkbench(opened.id, 'quad', original.routes.map(route => route.id), [])
  const [firstNew, secondNew] = requested.routes.slice(2)
  try {
    assert.equal(firstNew.phase, 'pending')
    const creating = await Promise.race([second, delay(5000, undefined, {ref: false})])
    assert.equal(creating?.sessionId, secondNew.sessionId, 'the sibling can start without waiting for the slow session')
    assert.equal(fake.sessions.has(firstNew.sessionId), false)
    const saved = (await service.store.read()).runs.find(run => run.id === opened.id)
    const worktrees = saved.routes.slice(2).map(route => route.allocatedWorktree)
    assert.ok(worktrees.every(tree => tree.linked.ready))
    assert.equal(new Set(worktrees.map(tree => tree.path)).size, 2)
    assert.ok(worktrees.every(tree => git('-C', tree.path, 'rev-parse', 'HEAD') === original.baseCommit))
    const progress = await readPreparedWindow(service, opened.id, 3)
    assert.ok(progress, 'the new window can be read while its sibling is still blocked')
    assert.equal(progress.phase, 'preparing')
    assert.equal(progress.routes[2].cwd, undefined)
    assert.equal(progress.routes[3].cwd, fake.session(secondNew.sessionId).cwd)
  } finally {
    releaseSlow()
    await service.get(opened.id)
  }
  const ready = await service.get(opened.id)
  assert.deepEqual(ready.routes.slice(0, 2).map(route => route.sessionId), original.routes.map(route => route.sessionId))
  assert.deepEqual(ready.routes.slice(2).map(route => route.phase), ['failed', 'idle'])
  assert.equal(fake.deliveries.length, 0)
})

test('cancelling resize stops queued preparation and keeps verified windows and in-flight allocations', async t => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'cancel-queued-window-preparation', cwd})
  const original = await service.get(opened.id)
  let finishSession, finishGit, gitEntered, sessionEntered
  const sessionGate = new Promise(resolve => { finishSession = resolve })
  const gitGate = new Promise(resolve => { finishGit = resolve })
  const gitStarted = new Promise(resolve => { gitEntered = resolve })
  const sessionStarted = new Promise(resolve => { sessionEntered = resolve })
  fake.beforeCreate.set('窗口 3', () => { sessionEntered(); return sessionGate })
  const routeDirectory = service.routeDirectory.bind(service)
  service.routeDirectory = async (run, route, ...args) => {
    if (route.title === '窗口 4') { gitEntered(); await gitGate }
    return routeDirectory(run, route, ...args)
  }
  const expansion = await service.resizeWorkbench(opened.id, 'hexa', original.routes.map(route => route.id), [])
  try {
    const stages = await Promise.race([Promise.all([gitStarted, sessionStarted]), delay(5000, undefined, {ref: false})])
    assert.ok(stages, 'one native creation and the following Git allocation are both in progress')
    const closed = await Promise.race([service.closeBlankWorkbench(opened.id, expansion.routes.map(route => route.sessionId)),
      delay(1000, undefined, {ref: false})])
    assert.deepEqual(closed, {status: 'retained'}, 'closing the view does not wait on either preparation stage')
    const stillPreparing = await service.get(opened.id, true, true)
    assert.equal(stillPreparing.phase, 'preparing')
    assert.equal(stillPreparing.keepClosedDraft, true)
    assert.equal(stillPreparing.preparationCancelRequested, undefined, 'leaving is independent from cancellation')

    const pending = await Promise.race([service.cancel(opened.id, undefined, undefined, true), delay(1000, undefined, {ref: false})])
    assert.equal(pending?.preparationCancelRequested, true, 'the cancellation request is saved while work is in progress')
    assert.equal((await service.cancel(opened.id, undefined, undefined, true)).preparationCancelRequested, true)
  } finally {
    finishGit()
    finishSession()
    await service.get(opened.id)
  }
  const completed = await service.get(opened.id)
  assert.equal(completed.preparationCancelRequested, undefined)
  assert.equal(completed.phase, 'ready')
  assert.deepEqual(completed.routes.map(route => route.phase), ['idle', 'idle', 'idle', 'cancelled', 'cancelled', 'cancelled'])
  assert.deepEqual(completed.routes.slice(0, 2).map(route => route.sessionId), original.routes.map(route => route.sessionId))
  assert.equal(completed.routes[2].cwd, fake.session(completed.routes[2].sessionId).cwd)
  assert.ok(completed.routes[3].allocatedWorktree?.linked?.ready, 'the in-flight Git allocation remains tracked')
  assert.ok(completed.routes.slice(4).every(route => !route.allocatedWorktree))
  assert.deepEqual(fake.createAttempts.map(input => input.title).sort(), ['窗口 1', '窗口 2', '窗口 3'])
  assert.equal(fake.deliveries.length, 0)
})

test('cancelling tool preparation prevents the automatic first broadcast', async t => {
  const {fake, service} = await fixture(t)
  await service.saveSettings({...await service.settings(), taskWindowCount: 2, agentAutoLayout: 'direct'})
  const callId = 'cancel-tool-preparation'
  begin(fake.source, 'Open the workbench')
  toolCall(fake.source, callId)
  const opened = await service.start({nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId, question},
    {kind: 'tool', key: callId, callId})
  toolResult(fake.source, callId, JSON.stringify({runId: opened.id}))
  end(fake.source, 'I will open the workbench')
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  fake.beforeCreate.set(opened.routes[1].title, () => { entered(); return gate })
  const preparing = service.tick()
  try {
    const created = await Promise.race([started.then(() => true), delay(5000, false, {ref: false})])
    assert.equal(created, true)
    const cancelled = await service.cancel(opened.id, undefined, undefined, true)
    assert.equal(cancelled.preparationCancelRequested, true)
  } finally {
    release()
    await preparing
  }
  const ready = await service.get(opened.id)
  assert.ok(ready.routes[1].cwd, 'an already-started conversation can finish opening safely')
  assert.equal(ready.broadcasts?.length ?? 0, 0)
  assert.equal(fake.deliveries.length, 0)
  await service.tick()
  assert.equal(fake.deliveries.length, 0, 'host maintenance does not restart the cancelled first broadcast')
  const expanded = await service.resizeWorkbench(opened.id, 'triple', ready.routes.map(route => route.id), [])
  assert.equal(expanded.routes.length, 3)
  assert.equal((await service.get(opened.id)).broadcasts?.length ?? 0, 0, 'later preparation does not revive the cancelled first question')
})

test('a new window in a tool-started workbench can select its model while a sibling opens', async t => {
  const {fake, service} = await fixture(t)
  await service.saveSettings({...await service.settings(), taskWindowCount: 2, agentAutoLayout: 'direct'})
  const callId = 'tool-expand-with-model'
  begin(fake.source, 'Open a workbench')
  toolCall(fake.source, callId)
  const opened = await service.start({nativeWorkbench: true, sourceSessionId: sourceId, question: 'Compare these approaches'},
    {kind: 'tool', key: callId, callId})
  toolResult(fake.source, callId, JSON.stringify({runId: opened.id}))
  end(fake.source, 'Opened the workbench.')
  await service.tick()
  const original = await service.get(opened.id)
  let releaseSlow
  fake.beforeCreate.set('窗口 4', () => new Promise(resolve => { releaseSlow = resolve }))
  const resized = await service.resizeWorkbench(opened.id, 'quad', original.routes.map(route => route.id), [])
  try {
    assert.ok(await readPreparedWindow(service, opened.id, 2))
    const chosen = await Promise.race([service.selectTaskModel(resized.routes[2].sessionId, modelA),
      delay(5000, undefined, {ref: false})])
    assert.deepEqual(chosen, {selected: modelA})
    assert.equal(fake.sessions.has(resized.routes[3].sessionId), false)
  } finally {
    fake.beforeCreate.delete('窗口 4')
    releaseSlow?.()
    await service.get(opened.id)
  }
})

test('workbench refresh starts independent session reads together and tolerates one failed read', async t => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'concurrent-session-observations', cwd})
  const ready = await service.get(opened.id)
  const [first, second] = ready.routes
  const active = fake.session(second.sessionId)
  const prompt = composerMessage(active, 'parallel-observation-message', 'A prompt in the other window')
  append(active, 'turn/start', { turn: ++active.turn })
  consumeComposerMessage(active, prompt)
  end(active, 'The other window completed')
  const observe = fake.native.observe
  let releaseFirst
  let markSecondRead
  const firstRead = new Promise(resolve => { releaseFirst = resolve })
  const secondRead = new Promise(resolve => { markSecondRead = resolve })
  fake.native.observe = async id => {
    if (id === first.sessionId) {
      await firstRead
      throw new Error('First window observation unavailable')
    }
    if (id === second.sessionId) markSecondRead(true)
    return observe(id)
  }
  const refreshing = service.get(opened.id)
  try {
    assert.equal(await Promise.race([secondRead, delay(5000, false, {ref: false})]), true,
      'the second read can start while the first read is blocked')
  } finally {
    releaseFirst()
    await refreshing
    fake.native.observe = observe
  }
  const refreshed = await refreshing
  assert.equal(refreshed.routes[0].phase, 'idle')
  assert.deepEqual(refreshed.routes[1].result?.replies, ['The other window completed'])
})

test('native broadcast replies can be read while the task mainline Git evidence is still pending', {timeout: 10_000}, async t => {
  const {fake, service} = await fixture(t)
  const run = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: '',
    clientRequestId: 'progressive-native-replies'})
  assert.equal(run.routes.length, 2)
  for (const route of run.routes) fake.session(route.sessionId).model = modelA
  const release = Promise.withResolvers()
  const capturing = Promise.withResolvers()
  const captureRoundDiff = service.captureRoundDiff.bind(service)
  service.captureRoundDiff = async (...args) => {
    if (args[0] === sourceId) {
      capturing.resolve()
      await release.promise
    }
    return captureRoundDiff(...args)
  }
  const sent = await service.followup(run.id, {clientRequestId: 'progressive-broadcast', text: 'Compare this',
    routeIds: run.routes.map(route => route.id)})
  for (const [index, route] of sent.routes.entries()) {
    fake.complete(route.sessionId, route.dispatches.at(-1).requestId, 'Reply ' + index)
  }

  // Another caller, such as the host tick, can already be reconciling the workbench.
  let settled = false
  const complete = service.get(run.id).then(value => { settled = true; return value })
  const watching = service.get(run.id, true, true, true, 'workbench')
  let displayedIds
  try {
    assert.equal(await Promise.race([capturing.promise.then(() => true), delay(5000, false, {ref: false})]), true)
    let visible = await Promise.race([watching, delay(5000, undefined, {ref: false})])
    assert.ok(visible, 'the waiting UI read returns before the worktree check finishes')
    for (let count = 0; count < 200 &&
        !visible.routes.every(route => route.dispatches.at(-1)?.result || route.dispatches.at(-1)?.pendingReply); count++) {
      await delay(10)
      visible = await service.get(run.id, true, true, true, 'workbench')
    }
    const dispatches = visible.routes.map(route => route.dispatches.at(-1))
    assert.deepEqual(dispatches.map(dispatch => (dispatch.result ?? dispatch.pendingReply)?.replies[0]), ['Reply 0', 'Reply 1'])
    assert.ok(dispatches[0].pendingReply, 'the pending mainline remains readable while its Git evidence is held')
    assert.ok(dispatches.every(dispatch => !dispatch.pendingReply ||
      !dispatch.pendingReply.snapshotId && !dispatch.pendingReply.roundDiff))
    assert.ok((await service.store.readRun(run.id)).routes.every(route => !route.dispatches.at(-1).pendingReply))
    assert.equal(settled, false, 'canonical reads continue to wait for checked evidence')
    displayedIds = dispatches.map(dispatch => (dispatch.result ?? dispatch.pendingReply).id)
    const reopened = await service.get(run.id, true, true, true, 'workbench')
    assert.deepEqual(reopened.routes.map(route => {
      const dispatch = route.dispatches.at(-1)
      return (dispatch.result ?? dispatch.pendingReply).id
    }), displayedIds)
  } finally {
    release.resolve()
    await complete
  }
  const dispatches = (await complete).routes.map(route => route.dispatches.at(-1))
  assert.deepEqual(dispatches.map(dispatch => dispatch.result.id), displayedIds)
  assert.ok(dispatches.every(dispatch => !dispatch.pendingReply && dispatch.result.roundDiff))
  const display = await service.get(run.id, true, true, true, 'workbench')
  for (const [index, route] of display.routes.entries()) {
    const result = route.dispatches.at(-1).result
    assert.equal(result.id, displayedIds[index])
    assert.deepEqual(result.roundDiff, dispatches[index].result.roundDiff)
    assert.equal(Object.hasOwn(result, 'snapshot'), false)
    assert.equal(Object.hasOwn(result, 'workspaceBaseline'), false)
  }
})

test('a pane freezes its result before a slow sibling observation even when the sibling is first', async t => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'freeze-before-slow-sibling', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const [slow, ready] = run.routes
  fake.session(slow.sessionId).model = modelA
  fake.session(ready.sessionId).model = modelB
  const sent = await service.followup(run.id, {clientRequestId: 'freeze-round', text: 'Make a change',
    routeIds: [slow.id, ready.id]})
  await writeFile(join(ready.cwd, 'README.md'), 'first round change\n')
  for (const route of sent.routes) fake.complete(route.sessionId, route.dispatches.at(-1).requestId, 'Reply ready')
  const observe = fake.native.observe
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  fake.native.observe = async id => {
    if (id === slow.sessionId) {
      entered.resolve()
      await release.promise
    }
    return observe(id)
  }
  const refresh = service.get(run.id, true, true, false, 'workbench')
  let result
  try {
    await entered.promise
    for (let count = 0; count < 200 && !result; count++) {
      const persisted = await service.store.readRunMetadata(run.id)
      result = persisted.routes.find(route => route.id === ready.id).dispatches.at(-1).result
      if (!result) await delay(10)
    }
    assert.equal(result?.replies[0], 'Reply ready')
    assert.ok(result?.snapshotId, 'the ready pane must freeze while the sibling is still blocked')
    assert.match(result.patch, /first round change/)
    const native = fake.session(ready.sessionId)
    begin(native, 'Continue after the first answer', 'continue-before-sibling')
    await writeFile(join(ready.cwd, 'README.md'), 'second round change\n')
    end(native, 'Another reply')
  } finally {
    release.resolve()
    await refresh
  }
  const final = (await service.get(run.id)).routes.find(route => route.id === ready.id)
    .dispatches.find(dispatch => dispatch.broadcastId === 'freeze-round').result
  assert.equal(final.snapshotId, result.snapshotId)
  assert.doesNotMatch(final.patch, /second round change/)
})

for (const choice of ['latest', 'original']) {
  test(`expanding from the ${choice} Git commit adds four windows and preserves the originals`, async (t) => {
    const {cwd, fake, service, options, git} = await fixture(t)
    const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
      clientRequestId: `expansion-base-${choice}`, cwd})
    const original = await service.get(opened.id)
    const ids = original.routes.map(route => route.id)
    const existing = original.routes.map(({id, sessionId, cwd, branch, workspaceSnapshot}) =>
      ({id, sessionId, cwd, branch, workspaceSnapshot}))
    const commitSource = async (contents) => {
      await writeFile(join(cwd, 'README.md'), contents)
      git('add', 'README.md')
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Advance source')
      return git('rev-parse', 'HEAD')
    }
    let committedContent = 'latest committed work\n'
    let latest = await commitSource(committedContent)
    let checkoutHead = latest
    await writeFile(join(cwd, 'README.md'), 'new uncommitted work\n')
    const creationCount = fake.createAttempts.length
    const assertNoExpansion = async (worktreesBefore) => {
      assert.equal(fake.createAttempts.length, creationCount)
      assert.equal(git('worktree', 'list', '--porcelain'), worktreesBefore)
      assert.deepEqual((await service.get(original.id)).routes.map(route => route.id), ids)
    }
    const worktreesBeforePreview = git('worktree', 'list', '--porcelain')
    let preview = await service.previewWorkbenchResize(original.id, 'hexa', ids)
    assert.deepEqual(preview.git, {originalCommit: original.baseCommit, latestCommit: latest, branch: 'main', dirty: true})
    await assertNoExpansion(worktreesBeforePreview)
    if (choice === 'latest') {
      committedContent = 'another committed change after preview\n'
      latest = await commitSource(committedContent)
      await writeFile(join(cwd, 'README.md'), 'new uncommitted work\n')
      const worktreesAfterCommit = git('worktree', 'list', '--porcelain')
      await assert.rejects(service.resizeWorkbench(original.id, 'hexa', ids, [],
        {choice, commit: preview.git.latestCommit}), {code: 'stale'})
      await assertNoExpansion(worktreesAfterCommit)

      git('switch', '-qc', 'unrelated')
      checkoutHead = await commitSource('different branch checked out in the source directory\n')
      assert.notEqual(checkoutHead, latest)
      await writeFile(join(cwd, 'README.md'), 'new uncommitted work\n')
      preview = await service.previewWorkbenchResize(original.id, 'hexa', ids)
      assert.deepEqual(preview.git, {originalCommit: original.baseCommit, latestCommit: latest, branch: 'main', dirty: true})
    }
    const chosenCommit = choice === 'latest' ? preview.git.latestCommit : preview.git.originalCommit
    await service.resizeWorkbench(original.id, 'hexa', ids, [], {choice, commit: chosenCommit})
    const expanded = await service.get(original.id)
    assert.equal(expanded.layout, 'hexa')
    assert.equal(expanded.baseCommit, original.baseCommit)
    assert.equal(expanded.snapshotId, original.snapshotId)
    assert.deepEqual(expanded.routes.slice(0, 2).map(({id, sessionId, cwd, branch, workspaceSnapshot}) =>
      ({id, sessionId, cwd, branch, workspaceSnapshot})), existing)
    assert.equal(expanded.routes.length, 6)
    assert.equal(fake.createAttempts.length, creationCount + 4)
    for (const route of expanded.routes.slice(0, 2)) {
      assert.equal(execFileSync('git', ['-C', route.cwd, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(), original.baseCommit)
    }
    const restarted = new ComparisonService({}, options)
    const saved = await restarted.get(original.id)
    for (const route of saved.routes.slice(2)) {
      assert.equal((route.workspaceSnapshot ?? saved.snapshot).baseCommit, chosenCommit)
      assert.equal(execFileSync('git', ['-C', route.cwd, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(), chosenCommit)
      assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), choice === 'latest' ? committedContent : 'common original\n')
    }
    assert.equal(git('rev-parse', 'refs/heads/main'), latest)
    assert.equal(git('rev-parse', 'HEAD'), checkoutHead)
    assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'new uncommitted work\n')
    assert.equal(fake.deliveries.length, 0)
  })
}

test('repeated expansion reuses one committed inventory and saves only references on its windows', async (t) => {
  const {root, cwd, service, git, options} = await fixture(t)
  let run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'dual', clientRequestId: 'audit-shared-committed-inventory', cwd})).id)
  const original = run.routes.map(route => route.id)
  await writeFile(join(cwd, 'README.md'), 'one new committed version\n')
  git('add', 'README.md')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Advance once')
  const commit = git('rev-parse', 'HEAD')
  for (let cycle = 0; cycle < 3; cycle++) {
    await service.resizeWorkbench(run.id, 'hexa', original, [], {choice: 'latest', commit})
    run = await service.get(run.id)
    const attached = run.routes.filter(route => !route.detachedAt).map(route => route.id)
    run = await service.resizeWorkbench(run.id, 'dual', attached, attached.slice(2))
  }
  const data = join(root, 'dsh-home', 'plugin-data', 'dsh-multipane')
  assert.equal((await readdir(join(data, 'comparison', 'snapshots'))).length, 2)
  const disk = JSON.parse(await readFile(join(data, 'comparisons', 'state.json'), 'utf8')).runs.find(item => item.id === run.id)
  const added = disk.routes.slice(2)
  assert.equal(added.length, 12)
  const reference = added[0].workspaceSnapshot.committedSnapshotRef
  assert.match(reference, /^committed-[a-f0-9]{64}$/)
  assert.ok(added.every(route => JSON.stringify(route.workspaceSnapshot) === JSON.stringify({committedSnapshotRef: reference})))
  const reopened = await new ComparisonService({}, options).get(run.id)
  assert.ok(reopened.routes.slice(2).every(route => route.workspaceSnapshot.id === reference && route.workspaceSnapshot.baseCommit === commit))
})

test('a missing or corrupt committed baseline fails only the affected run and survives unrelated writes', async t => {
  const {cwd, service, git, options} = await fixture(t)
  const open = async clientRequestId => service.get((await service.openStandalone({
    nativeWorkbench: true, requireGitChoice: true, layout: 'dual', clientRequestId, cwd,
  })).id)
  const affected = await open('unavailable-baseline')
  await writeFile(join(cwd, 'README.md'), 'Another committed baseline\n')
  git('add', 'README.md')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Advance')
  const unaffected = await open('available-baseline')
  assert.notEqual(affected.snapshotId, unaffected.snapshotId)
  const manifest = join(comparisonStorageRoot(), 'snapshots', affected.snapshotId + '.json')
  const original = await readFile(manifest)
  const statePath = join(service.store.directory, 'state.json')
  const persistedReference = async () => JSON.parse(await readFile(statePath, 'utf8')).runs.find(run => run.id === affected.id).snapshot

  const display = await service.get(affected.id, true, true, true, 'workbench')
  assert.equal(display.snapshot.repoRoot, affected.snapshot.repoRoot)
  assert.equal(display.snapshot.projectRoot, affected.snapshot.projectRoot)
  assert.equal(Object.hasOwn(display.snapshot, 'files'), false)
  assert.ok(display.routes.every(route => !route.workspaceSnapshot || !Object.hasOwn(route.workspaceSnapshot, 'files')))

  await rm(manifest)
  const afterRemovalDisplay = await service.get(affected.id, true, true, true, 'workbench')
  assert.deepEqual(afterRemovalDisplay.snapshot, display.snapshot, 'the header keeps its immutable location without opening the manifest')
  assert.equal((await service.get(unaffected.id)).snapshot.id, unaffected.snapshotId)
  assert.ok((await service.list('', 'standalone', true)).runs.some(run => run.id === affected.id))
  const settings = await service.settings()
  await service.saveSettings({...settings, stopOthersOnSelect: !settings.stopOthersOnSelect})
  assert.deepEqual(await persistedReference(), {committedSnapshotRef: affected.snapshotId})
  assert.equal((await service.gitStatus(affected.id, affected.routes[0].id)).source.id, affected.routes[0].id)
  assert.equal((await service.worktreeOptions(affected.id)).git, true)
  assert.equal((await service.get(affected.id, true, true, true, 'workbench')).id, affected.id)
  await assert.rejects(service.get(affected.id), /工作台共同起点无法读取/)

  await writeFile(manifest, '{ unparseable manifest')
  await assert.rejects(service.setWorktree(affected.id, affected.routes[0].id, {mode: 'current'}), /工作台共同起点无法读取/)
  await service.saveSettings(settings)
  assert.deepEqual(await persistedReference(), {committedSnapshotRef: affected.snapshotId})
  assert.equal((await service.get(unaffected.id)).snapshot.id, unaffected.snapshotId)

  await writeFile(manifest, original)
  const reopened = new ComparisonService(service.ctx, {...options, store: new ComparisonStore(service.store.directory)})
  assert.equal((await reopened.get(affected.id)).snapshot.id, affected.snapshotId)
})

test('a corrupt baseline still permits safe workbench recovery without discarding uncommitted edits', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'recover-corrupt-baseline', cwd, layout: 'dual'})).id)
  const [clean, dirty] = run.routes
  fake.session(clean.sessionId).model = modelA
  const result = await completePlan(service, fake, run.id, clean, 'select-before-corruption', 'Keep this conversation')
  await service.select(run.id, clean.id, result.id)
  const checkout = git('-C', clean.cwd, 'rev-parse', 'HEAD')
  const draft = join(dirty.cwd, 'draft.txt')
  await writeFile(draft, 'Keep this uncommitted work\n')
  const manifest = join(comparisonStorageRoot(), 'snapshots', run.snapshotId + '.json')
  await writeFile(manifest, '{ corrupt manifest')
  await assert.rejects(service.get(run.id), /工作台共同起点无法读取/)
  await assert.rejects(service.restore(run.id, clean.id, result.id), /工作台共同起点无法读取/)

  const archived = await service.setWorkbenchArchived(run.id, true)
  assert.ok(archived.archivedAt)
  await service.setWorkbenchArchived(run.id, false, archived.archivedAt)
  assert.equal((await service.unselect(run.id)).run.selection, undefined)
  const preview = await service.previewDismissCleanup(run.id)
  const approved = preview.items.find(item => item.routeId === clean.id)
  assert.equal(approved.canRemove, true, approved.reason)
  assert.equal(preview.items.find(item => item.routeId === dirty.id).canRemove, false)
  assert.ok((await service.dismiss(run.id)).dismissedAt)
  const {results: [removed]} = await service.cleanupDismissedWorktrees(run.id,
    [{routeId: clean.id, fingerprint: approved.fingerprint}])
  assert.equal(removed.directoryRemoved, true, removed.reason)
  assert.equal(git('rev-parse', `refs/heads/${clean.branch}`), checkout)
  assert.equal(await readFile(draft, 'utf8'), 'Keep this uncommitted work\n')
  assert.equal(await readFile(manifest, 'utf8'), '{ corrupt manifest')
  assert.deepEqual((await service.store.readRunMetadata(run.id)).snapshot, {committedSnapshotRef: run.snapshotId})
  assert.deepEqual(fake.adoptionSessionRemovals, [])

  // Dissolving the workbench explicitly transfers the surviving checkout to the project.
  assert.deepEqual(await service.dissolveWorkbench(run.id), {dissolved: true})
  assert.ok((await service.store.readMetadata()).projectWorktrees.some(tree => tree.path === dirty.cwd))
  assert.equal(await readFile(draft, 'utf8'), 'Keep this uncommitted work\n')
})

test('a missing baseline does not block closing an explicitly unused workbench', async t => {
  const {cwd, fake, service, git} = await fixture(t)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'close-with-missing-baseline', cwd, layout: 'dual'})).id)
  await rm(join(comparisonStorageRoot(), 'snapshots', run.snapshotId + '.json'))
  const ids = run.routes.map(route => route.sessionId)
  assert.deepEqual(await service.closeBlankWorkbench(run.id, ids), {status: 'removed'})
  assert.deepEqual(fake.adoptionSessionRemovals.sort(), ids.sort())
  assert.equal(await service.store.readRunMetadata(run.id), undefined)
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 1)
})

test('a missing pane baseline preserves completed replies and another pane’s Git evidence', async t => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'missing-pane-baseline', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const [healthy, broken] = run.routes
  for (const route of run.routes) fake.session(route.sessionId).model = modelA
  const sent = await service.followup(run.id, {clientRequestId: 'reply-with-missing-baseline', text: 'Make a change',
    routeIds: [healthy.id, broken.id]})
  await writeFile(join(healthy.cwd, 'README.md'), 'verified healthy change\n')
  for (const route of sent.routes) fake.complete(route.sessionId, route.dispatches.at(-1).requestId, 'Reply from ' + route.title)
  const lostSnapshot = run.snapshotId.slice(0, -1) + (run.snapshotId.endsWith('0') ? '1' : '0')
  await service.store.update(db => {
    const route = db.runs.find(saved => saved.id === run.id).routes.find(route => route.id === broken.id)
    route.workspaceSnapshot = {committedSnapshotRef: lostSnapshot}
  }, false, false)
  const reconciled = await service.get(run.id, true, true, false, 'workbench')
  const replies = reconciled.routes.map(route => route.dispatches.at(-1).result)
  assert.deepEqual(replies.map(reply => reply.replies[0]), run.routes.map(route => 'Reply from ' + route.title))
  assert.ok(replies[0].snapshotId)
  assert.match(replies[0].patch, /verified healthy change/)
  assert.equal(replies[1].snapshotId, undefined)
  assert.match(replies[1].note, /工作台共同起点无法读取/)
  const persisted = await service.store.readRunMetadata(run.id)
  assert.deepEqual(persisted.routes[1].workspaceSnapshot, {committedSnapshotRef: lostSnapshot})
  assert.equal(persisted.routes[1].dispatches.at(-1).result.id, replies[1].id)
  await assert.rejects(service.get(run.id), /工作台共同起点无法读取/)
})

test('dismissing a workbench leaves the native queue of detached sessions alone', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, layout: 'triple',
    clientRequestId: 'dismiss-leaves-detached-queue', cwd})).id)
  const targets = run.routes.slice(1)
  for (const route of targets) fake.session(route.sessionId).model = modelA
  const dispatched = await service.followup(run.id, {clientRequestId: 'queued-before-detach',
    routeIds: targets.map(route => route.id), text: 'already queued'})
  assert.ok(dispatched.routes.slice(1).every(route => route.dispatches.at(-1).phase === 'queued'))
  await service.setWorkbenchWindowAttached(run.id, targets[0].id, false)
  const after = await service.dismiss(run.id)
  assert.equal(after.routes[1].dispatches.at(-1).phase, 'queued')
  assert.equal(after.routes[2].dispatches.at(-1).phase, 'cancelled')
})

test('window display order persists across restart, resize, and adding back detached windows', async (t) => {
  const {cwd, service, options, git} = await fixture(t)
  const run = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'triple',
    clientRequestId: 'pane-order-test', cwd})
  const original = await service.get(run.id)
  const [a, b, c] = original.routes.map(route => route.id)
  const worktrees = git('worktree', 'list', '--porcelain')
  await assert.rejects(service.reorderWorkbenchWindows(run.id, [c, c, b], [a, b, c]), {code: 'bad-request'})
  const sorted = await service.reorderWorkbenchWindows(run.id, [c, b, a], [a, b, c])
  assert.deepEqual(sorted.windowOrder, [c, b, a])
  assert.deepEqual(sorted.routes, original.routes)
  await assert.rejects(service.reorderWorkbenchWindows(run.id, [a, c, b], [a, b, c]), {code: 'stale'})
  const restarted = new ComparisonService({}, options)
  assert.deepEqual((await restarted.get(run.id)).windowOrder, [c, b, a])
  // Resize still validates canonical membership while the UI uses the display order.
  await restarted.resizeWorkbench(run.id, 'dual', [a, b, c], [b])
  await restarted.reorderWorkbenchWindows(run.id, [a, c], [c, a])
  const reattached = await restarted.setWorkbenchWindowAttached(run.id, b, true)
  assert.deepEqual(reattached.windowOrder, [a, b, c])
  assert.deepEqual(reattached.routes.map(route => route.sessionId), original.routes.map(route => route.sessionId))
  assert.equal(git('worktree', 'list', '--porcelain'), worktrees)
})

test('layout settings only edit the targeted slot and older native events cannot override a clear', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const staleSettings = await service.settings()
  const opened = await service.openStandalone({clientRequestId:'remember-settings', layout:'dual', cwd})
  const run = await service.get(opened.id)
  const [first, second] = run.routes
  await service.selectLayoutModel(first.sessionId,modelA)
  await service.selectLayoutModel(second.sessionId,modelB)
  const saved = await service.saveSettings({...staleSettings,collapseUnselected:false,remindWorktreeCleanup:true}, [
    {layout:'dual',index:0,model:null}, {layout:'single',index:0,model:{provider:'offline',model:'missing'}},
  ])
  assert.deepEqual(saved.layoutModels.dual,[null,modelB])
  assert.equal((await service.get(run.id)).collapseUnselected,true)
  assert.deepEqual((await service.settings()).layoutModels.dual,[null,modelB])
  const stale = fake.session(first.sessionId)
  stale.layoutSelection = {...stale.layoutSelection, model:modelB, time:Date.now()-1000}
  await service.get(run.id)
  assert.deepEqual((await service.settings()).layoutModels.dual,[null,modelB])
  const one = await service.get((await service.openStandalone({clientRequestId:'offline-slot', layout:'single', cwd})).id)
  assert.equal(one.routes[0].model,undefined)
  assert.equal(one.collapseUnselected,false)
  assert.equal(one.remindWorktreeCleanup,true)
  await assert.rejects(service.saveSettings(saved,[{layout:'dual',index:2,model:modelA}]), e=>e.code==='bad-request')
  await service.saveSettings({...saved, defaultLayout:'single'}, [{layout:'single',index:0,model:modelB}])
  const defaultSingle = await service.get((await service.openStandalone({clientRequestId:'configured-single-window', nativeWorkbench:true, cwd})).id)
  assert.equal(defaultSingle.layout,'single')
  assert.deepEqual(defaultSingle.routes.map(route=>route.model),[modelB])
})

test('model changes after resizing are remembered for the visible layout without replacing the earlier layout preference', async (t) => {
  const {cwd, service, options} = await fixture(t)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, layout: 'dual',
    clientRequestId: 'layout-preferences-after-resize', cwd})).id)
  await service.selectLayoutModel(run.routes[0].sessionId, modelA)
  await service.selectLayoutModel(run.routes[1].sessionId, modelB)
  await service.resizeWorkbench(run.id, 'triple', run.routes.map(route => route.id), [])
  const expanded = await service.get(run.id)
  assert.deepEqual(expanded.routes.slice(0, 2).map(route => route.sessionId), run.routes.map(route => route.sessionId))
  await service.selectLayoutModel(expanded.routes[0].sessionId, modelB)
  const settings = await service.settings()
  assert.deepEqual(settings.layoutModels.dual, [modelA, modelB])
  assert.deepEqual(settings.layoutModels.triple[0], modelB)
  const restarted = new ComparisonService({}, options)
  const dual = await restarted.get((await restarted.openStandalone({nativeWorkbench: true, layout: 'dual',
    clientRequestId: 'reopen-original-layout', cwd})).id)
  const triple = await restarted.get((await restarted.openStandalone({nativeWorkbench: true, layout: 'triple',
    clientRequestId: 'reopen-resized-layout', cwd})).id)
  assert.deepEqual(dual.routes.map(route => route.model), [modelA, modelB])
  assert.deepEqual(triple.routes[0].model, modelB)
})

test('native model changes in an existing window are saved before opening another workbench', async (t) => {
  const {cwd,fake,options} = await fixture(t)
  let listener
  const service = new ComparisonService({on(name, callback) {
    assert.equal(name,'session/event')
    listener = callback
    return () => { listener = undefined }
  }}, options)
  const stop = service.activate()
  try {
    const opened = await service.openStandalone({clientRequestId:'native-event-first',layout:'single',cwd})
    const [route] = (await service.get(opened.id)).routes
    await fake.native.selectLayoutModel(route.sessionId,modelA)
    listener({header:{id:route.sessionId}}, fake.session(route.sessionId).events.at(-1))
    const next = await service.openStandalone({clientRequestId:'native-event-second',layout:'single',cwd})
    assert.deepEqual(next.routes[0].model,modelA)
    await service.get(next.id)
  } finally { stop() }
  assert.equal(listener,undefined)
})

test('per-window choices use the project, borrow a linked worktree, or create a named worktree from the chosen branch', async (t) => {
  const { root, cwd, fake, service, git } = await fixture(t)
  const borrowed = join(root, 'borrowed')
  git('worktree', 'add', '-qb', 'codex/borrowed', borrowed)
  await writeFile(join(borrowed, 'README.md'), 'borrowed committed content\n')
  git('-C', borrowed, 'add', 'README.md')
  git('-C', borrowed, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Different worktree baseline')
  await writeFile(join(borrowed, 'README.md'), 'borrowed dirty content\n')
  await writeFile(join(borrowed, 'user-note.txt'), 'preexisting untracked note\n')
  const projectIndex = await readFile(join(cwd, '.git', 'index'))
  const prepared = await service.prepareStandalone(cwd)
  assert.equal(prepared.source.branch, 'main')
  assert.deepEqual(prepared.worktrees, [{ path: borrowed, branch: 'codex/borrowed' }])

  const opened = await service.openStandalone({
    clientRequestId: 'workspace-choices',
    cwd,
    mode: 'plan',
    slots: [
      { ...slots[0], workspace: { mode: 'current' } },
      { ...slots[1], workspace: { mode: 'existing', path: borrowed } },
      {
        ...slots[0],
        title: 'Named checkout',
        workspace: { mode: 'create', baseRef: 'codex/borrowed', branch: 'codex/named-checkout', directoryName: 'named-checkout' },
      },
    ],
  })
  const run = await service.get(opened.id)
  assert.deepEqual(run.routes.map(route => route.phase), ['idle', 'idle', 'idle'])
  const [projectRoute, borrowedRoute, createdRoute] = run.routes
  assert.equal(projectRoute.cwd, cwd)
  assert.equal(projectRoute.branch, 'main')
  assert.equal(fake.createAttempts[0].mode, 'plan')
  assert.equal(borrowedRoute.cwd, borrowed)
  assert.equal(borrowedRoute.branch, 'codex/borrowed')
  assert.equal(createdRoute.branch, 'codex/named-checkout')
  assert.ok(createdRoute.cwd.endsWith('/named-checkout'))
  assert.equal(git('-C', createdRoute.cwd, 'rev-parse', 'HEAD'), git('rev-parse', 'codex/borrowed'))
  assert.equal(await readFile(join(createdRoute.cwd, 'README.md'), 'utf8'), 'borrowed committed content\n')
  const available = await service.worktreeOptions(run.id)
  assert.equal(available.git, true)
  assert.ok(available.worktrees.some(tree => tree.path === createdRoute.cwd && tree.branch === 'codex/named-checkout'))
  assert.equal(fake.deliveries.length, 0)

  const sent = await service.followup(run.id, { routeIds: [borrowedRoute.id], text: question })
  await writeFile(join(borrowed, 'route-change.txt'), 'candidate-only change\n')
  fake.complete(borrowedRoute.sessionId, sent.routes[1].dispatches[0].requestId, 'Borrowed worktree result')
  const finished = await service.get(run.id)
  const result = finished.routes[1].result
  assert.deepEqual(result.files, ['route-change.txt'])
  assert.match(result.patch, /candidate-only change/)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), projectIndex)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')

  await service.dismiss(run.id)
  const cleanup = await service.previewCleanup(run.id)
  assert.deepEqual(cleanup.items.filter(item => item.canRemove).map(item => item.routeId), [createdRoute.id])
  const recovered = await service.cleanup(run.id, cleanup.fingerprint)
  assert.ok(recovered.routes.find(route => route.id === createdRoute.id).quarantinePath)
  assert.equal(await readFile(join(borrowed, 'user-note.txt'), 'utf8'), 'preexisting untracked note\n')
  assert.equal(git('rev-parse', createdRoute.branch), git('rev-parse', 'codex/borrowed'))
})

test('an idle window can bind a different worktree and retains its original session once messages exist', async (t) => {
  const { root, cwd, fake, service, git } = await fixture(t)
  const borrowed = join(root, 'rebind-target')
  git('worktree', 'add', '-qb', 'codex/rebind-target', borrowed)
  const opened = await service.openStandalone({ clientRequestId: 'rebind-window', cwd, mode: 'plan', slots: [slots[0]] })
  const before = (await service.get(opened.id)).routes[0]
  const choice = { mode: 'existing', path: borrowed }
  const changed = (await service.setWorktree(opened.id, before.id, choice)).routes[0]
  assert.equal(changed.phase, 'idle')
  assert.equal(changed.cwd, borrowed)
  assert.equal(changed.branch, 'codex/rebind-target')
  assert.notEqual(changed.sessionId, before.sessionId)
  assert.equal(fake.session(before.sessionId).cwd, before.cwd)
  assert.deepEqual(
    changed.priorAttempts.map(attempt => ({ sessionId: attempt.sessionId, cwd: attempt.cwd, branch: attempt.branch })),
    [{ sessionId: before.sessionId, cwd: before.cwd, branch: before.branch }],
  )
  const repeated = (await service.setWorktree(opened.id, before.id, choice)).routes[0]
  assert.equal(repeated.sessionId, changed.sessionId)
  assert.equal(fake.createAttempts.length, 2)
  assert.equal(fake.deliveries.length, 0)

  const sent = await service.followup(opened.id, { routeIds: [before.id], text: question })
  await assert.rejects(service.setWorktree(opened.id, before.id, { mode: 'current' }), badState)
  fake.complete(changed.sessionId, sent.routes[0].dispatches[0].requestId, 'Result stays with its worktree')
  await assert.rejects(service.setWorktree(opened.id, before.id, { mode: 'current' }), badState)
  const finished = (await service.get(opened.id)).routes[0]
  assert.equal(finished.sessionId, changed.sessionId)
  assert.equal(finished.cwd, borrowed)
  assert.deepEqual(finished.result.replies, ['Result stays with its worktree'])
})

test('a failed worktree switch preserves the idle window and reuses its allocated checkout after restart', async (t) => {
  const { cwd, fake, service, git, options } = await fixture(t)
  git('branch', 'codex/occupied')
  const occupiedCommit = git('rev-parse', 'codex/occupied')
  const opened = await service.openStandalone({ clientRequestId: 'failed-worktree-switch', cwd, mode: 'plan', slots: [slots[0]] })
  const before = (await service.get(opened.id)).routes[0]
  const choice = { mode: 'create', branch: 'codex/occupied', directoryName: 'recovered-checkout' }
  await assert.rejects(service.setWorktree(opened.id, before.id, choice), /工作树分支已存在/)
  const conflicted = (await service.get(opened.id)).routes[0]
  assert.equal(conflicted.sessionId, before.sessionId)
  assert.equal(conflicted.cwd, before.cwd)
  assert.equal(conflicted.phase, 'idle')
  assert.equal(git('rev-parse', 'codex/occupied'), occupiedCommit)
  assert.equal(fake.createAttempts.length, 1)

  const corrected = { ...choice, branch: 'codex/recovered-checkout' }
  fake.failCreate.add(before.title)
  await assert.rejects(service.setWorktree(opened.id, before.id, corrected), /Fixture directory refused/)
  const retained = (await service.get(opened.id)).routes[0]
  assert.equal(retained.sessionId, before.sessionId)
  assert.equal(retained.cwd, before.cwd)
  assert.equal(retained.phase, 'idle')
  const allocated = retained.pendingWorkspace?.allocated
  assert.ok(allocated)
  assert.equal(git('-C', allocated.path, 'branch', '--show-current'), corrected.branch)

  const restarted = new ComparisonService({}, { ...options, store: new ComparisonStore(service.store.directory) })
  const recovered = (await restarted.setWorktree(opened.id, before.id, corrected)).routes[0]
  assert.equal(recovered.cwd, allocated.path)
  assert.equal(recovered.branch, corrected.branch)
  assert.equal(recovered.phase, 'idle')
  assert.equal(recovered.pendingWorkspace, undefined)
  assert.equal(recovered.sessionId, fake.createAttempts[1].sessionId)
  assert.equal(recovered.priorAttempts.at(-1).sessionId, before.sessionId)
  assert.equal(fake.deliveries.length, 0)
})

test('default task launch waits for the current child result to be consumed and summarized in the parent', async (t) => {
  const {fake,service,input}=await fixture(t)
  begin(fake.source,'Current task')
  fake.source.children=[{sessionId:'child-current',parentSessionId:sourceId,title:'检查边界',status:'running',active:true,lastTurnStartAt:100,lastEventSeq:3}]
  const started=await service.start({...input,startFrom:undefined})
  await service.get(started.id)
  assert.equal(fake.createAttempts.length,0)
  end(fake.source,'Waiting for my child')
  fake.source.children[0]={...fake.source.children[0],status:'completed',active:false,lastTurnEndAt:200,lastEventSeq:8}
  await service.tick()
  assert.equal((await service.get(started.id)).phase,'waiting_source')
  assert.equal(fake.createAttempts.length,0,'child end alone is not a parent summary')
  fake.source.turn++
  append(fake.source,'turn/start',{turn:fake.source.turn})
  const notice=append(fake.source,'user/message',{turn:fake.source.turn,message:{content:blocks('Child found the boundary bug'),source:{kind:'agent',senderSessionId:'child-current',form:'subagent-settled'}}})
  fake.source.childSettlements=[{sessionId:'child-current',seq:notice.seq,time:201}]
  await service.tick()
  assert.equal(fake.createAttempts.length,0,'a still-open parent summary is not forked')
  const summary=end(fake.source,'Consolidated child findings and existing constraints')
  await service.tick()
  const run=await service.get(started.id)
  assert.equal(run.startFrom,'after-team')
  assert.equal(run.sourceAtSeq,summary.seq)
  assert.equal(run.waitReason,undefined)
  assert.equal(run.contextPartial,false)
  assert.equal(fake.createAttempts.length,2)
  assert(fake.createAttempts.every(r=>r.atSeq===summary.seq))
})

test('waiting for children surfaces failure and refuses a newer unrelated user request', async (t) => {
  const {fake,service,input}=await fixture(t)
  fake.source.children=[{sessionId:'failed-child',parentSessionId:sourceId,status:'running',active:true,lastTurnStartAt:100}]
  const started=await service.start({...input,startFrom:undefined})
  await service.get(started.id)
  fake.source.children[0]={...fake.source.children[0],status:'failed',active:false,lastTurnEndAt:200}
  await service.tick()
  assert.equal((await service.get(started.id)).phase,'needs_attention')
  assert.equal(fake.createAttempts.length,0)
  fake.source.children=[]
  begin(fake.source,'Task before wait')
  const second=await service.start({...input,startFrom:undefined})
  await service.get(second.id)
  end(fake.source,'Completed')
  begin(fake.source,'A newer user request')
  end(fake.source,'Different context')
  await service.tick()
  assert.equal((await service.get(second.id)).phase,'needs_attention')
  assert.equal(fake.createAttempts.length,0)
  const retried=await service.retry(second.id)
  assert.notEqual(retried.phase,'needs_attention')
  assert.equal(retried.sourceAtSeq,fake.source.events.at(-1).seq)
  assert.equal(fake.createAttempts.length,2,'explicit retry uses the current completed request')
})

test('team waiting times out without stopping tasks and retry starts a fresh wait', async (t) => {
  const {fake,service,input}=await fixture(t)
  fake.source.children=[{sessionId:'slow-child',parentSessionId:sourceId,status:'running',active:true}]
  const started=await service.start({...input,startFrom:undefined})
  await service.get(started.id)
  await service.store.update(db=>{db.runs.find(run=>run.id===started.id).waitStartedAt=new Date(Date.now()-11*60_000).toISOString()})
  await service.tick()
  const timedOut=await service.get(started.id)
  assert.equal(timedOut.phase,'needs_attention')
  assert.match(timedOut.error,/10 分钟/)
  assert.equal(fake.source.children[0].active,true)
  assert.equal(fake.createAttempts.length,0)
  const retry=await service.retry(started.id)
  assert.equal(retry.phase,'waiting_source')
  assert(Date.now()-Date.parse(retry.waitStartedAt)<5000)
})

test('cleanup archives a finished owned child tree and preserves prior archive states when restored', async (t) => {
  const {fake,service,input}=await fixture(t)
  let run=await settledStart(service,input)
  for(const route of run.routes) fake.complete(route.sessionId,route.dispatches[0].requestId,'Completed proposal')
  run=await service.get(run.id)
  const [a,b]=run.routes
  await service.select(run.id,a.id)
  const childIds=['finished-child','already-archived-child']
  for(const [index,id] of childIds.entries()) fake.sessions.set(id,{cwd:b.cwd,events:[],queue:[],archived:index===1})
  fake.session(b.sessionId).children=childIds.map(sessionId=>({sessionId,parentSessionId:b.sessionId,status:'completed',active:false}))
  const preview=await service.previewCleanup(run.id)
  assert.equal(preview.items[1].canRemove,true)
  const cleaned=await service.cleanup(run.id,preview.fingerprint)
  assert.deepEqual(cleaned.routes[1].cleanupArchivedSessionIds,[b.sessionId,childIds[0]])
  assert(childIds.every(id=>fake.session(id).archived))
  const restored=await service.restoreCleaned(run.id,b.id)
  assert.equal(restored.routes[1].cleanupArchivedSessionIds,undefined)
  assert.equal(fake.session(b.sessionId).archived,false)
  assert.equal(fake.session(childIds[0]).archived,false)
  assert.equal(fake.session(childIds[1]).archived,true)
})

test('restore remains available after revoking adoption or branching from quarantined history', async (t) => {
  const {fake,service,input}=await fixture(t)
  let run=await settledStart(service,input)
  for(const route of run.routes) fake.complete(route.sessionId,route.dispatches[0].requestId,'Completed proposal')
  run=await service.get(run.id)
  const [a,b]=run.routes
  await service.select(run.id,a.id)
  await service.cleanup(run.id,(await service.previewCleanup(run.id)).fingerprint)
  await service.unselect(run.id)
  await service.store.update(db=>db.runs.push({...structuredClone(run),id:'historical-derived-run',sourceSessionId:b.sessionId,sourceCwd:b.cwd}))
  const preview=await service.previewCleanup(run.id)
  assert.equal(preview.items[1].canRestore,true)
  assert.equal(preview.items[1].canPurge,false)
  await service.restoreCleaned(run.id,b.id,preview.items[1].fingerprint)
  assert.equal(await readFile(join(b.cwd,'README.md'),'utf8'),'common uncommitted work\n')
  assert.equal(fake.session(b.sessionId).archived,false)
})

test('interrupted pre-move archive journals survive retry and changed child trees invalidate cleanup preview', async (t) => {
  const {fake,service,input}=await fixture(t)
  let run=await settledStart(service,input)
  for(const route of run.routes) fake.complete(route.sessionId,route.dispatches[0].requestId,'Completed proposal')
  run=await service.get(run.id)
  const [a,b]=run.routes
  await service.select(run.id,a.id)
  const old=await service.previewCleanup(run.id)
  const child='late-finished-child'
  fake.sessions.set(child,{cwd:b.cwd,events:[],queue:[]})
  fake.session(b.sessionId).children=[{sessionId:child,parentSessionId:b.sessionId,status:'completed',active:false}]
  await assert.rejects(service.cleanup(run.id,old.fingerprint),e=>e.code==='stale-preview')
  await service.store.update(db=>{db.runs.find(r=>r.id===run.id).routes[1].cleanupArchivedSessionIds=[b.sessionId,child]})
  await fake.native.archiveCandidate({sessionId:b.sessionId})
  await service.cleanup(run.id,(await service.previewCleanup(run.id)).fingerprint)
  await service.restoreCleaned(run.id,b.id)
  assert.equal(fake.session(b.sessionId).archived,false)
  assert.equal(fake.session(child).archived,false)
})

test('cleanup preserves adopted code and evidence, refuses changed state, supports recycle restore and explicit purge', async (t) => {
  const {fake,service,input}=await fixture(t)
  let run=await settledStart(service,input)
  for(const route of run.routes) fake.complete(route.sessionId,route.dispatches[0].requestId,'Completed proposal')
  run=await service.get(run.id)
  const [a,b]=run.routes
  await service.select(run.id,a.id)
  const old=await service.previewCleanup(run.id)
  assert.equal(old.items.find(i=>i.routeId===a.id).canRemove,false)
  assert.equal(old.items.find(i=>i.routeId===b.id).canRemove,true)
  begin(fake.session(b.sessionId),'Manual follow-up')
  await assert.rejects(service.cleanup(run.id,old.fingerprint),e=>e.code==='stale-preview')
  end(fake.session(b.sessionId),'Done')
  const preview=await service.previewCleanup(run.id)
  const recycled=await service.cleanup(run.id,preview.fingerprint)
  assert(recycled.routes[1].cleanedAt)
  assert(recycled.routes[1].quarantinePath)
  await assert.rejects(readFile(join(b.cwd,'README.md')),e=>e.code==='ENOENT')
  assert.equal(await readFile(join(a.cwd,'README.md'),'utf8'),'common uncommitted work\n')
  assert.equal(recycled.routes[1].result.id,b.result.id)
  assert.equal(fake.session(b.sessionId).archived,true)
  await assert.rejects(service.select(run.id,b.id),e=>e.code==='bad-state')
  const recoverPreview=await service.previewCleanup(run.id)
  const restored=await service.restoreCleaned(run.id,b.id,recoverPreview.items.find(i=>i.routeId===b.id).fingerprint)
  assert.equal(restored.routes[1].cleanedAt,undefined)
  assert.equal(fake.session(b.sessionId).archived,false)
  assert.equal(await readFile(join(b.cwd,'README.md'),'utf8'),'common uncommitted work\n')
  const again=await service.previewCleanup(run.id)
  await service.cleanup(run.id,again.fingerprint)
  const purgePreview=await service.previewCleanup(run.id)
  const purged=await service.purgeCleaned(run.id,b.id,purgePreview.items.find(i=>i.routeId===b.id).fingerprint)
  assert(purged.routes[1].purgedAt)
  assert.equal(purged.routes[1].result.id,b.result.id)
  await assert.rejects(service.restoreCleaned(run.id,b.id),e=>e.code==='bad-state')
})

test('workspace selection uses the current project and never silently creates a private workspace', async (t) => {
  const {root,cwd,fake,service,options}=await fixture(t)
  const empty=await service.prepareStandalone()
  assert.equal(empty.workspaceRequired,true)
  assert.equal(empty.source.cwd,'')
  await assert.rejects(service.openStandalone({clientRequestId:'no-project',slots}),e=>e.code==='workspace-required')
  const contextual=await service.prepareStandalone(undefined,sourceId)
  assert.equal(contextual.source.cwd,cwd)
  assert.equal(contextual.workspaceOrigin,'context')
  assert.equal(contextual.workspaceRequired,true,'a session outside any project needs directory confirmation')
  const other=join(root,'another-project');await mkdir(other)
  const authoritative=new ComparisonService({workspaceRegistry:{list:()=>[{path:other,title:'测试项目',sessionIds:[sourceId]},
    {path:other},{path:join(root,'unavailable-project')}]}},options)
  assert.deepEqual(await authoritative.projects(),[{path:other,name:'测试项目'}])
  assert.equal((await authoritative.prepareStandalone(undefined,sourceId)).source.cwd,other)
  assert.equal((await authoritative.prepareStandalone(cwd,sourceId)).source.cwd,cwd)
  const suggested = await authoritative.prepareStandalone(undefined, undefined, true, true)
  assert.equal(suggested.source.cwd, other)
  assert.equal(suggested.workspaceRequired, true)
  await assert.rejects(authoritative.openStandalone({clientRequestId: 'implicit-project', nativeWorkbench: true, layout: 'dual'}), {code: 'workspace-required'})
  await authoritative.store.update(db => { db.settings.standaloneCwd = cwd })
  const recent = await authoritative.prepareStandalone(undefined, undefined, true, true)
  assert.equal(recent.source.cwd, cwd)
  assert.equal(recent.workspaceRequired, true)
  assert.equal((await authoritative.prepareStandalone(cwd, undefined, true, true)).workspaceRequired, false)
  assert.equal((await service.prepareStandalone(undefined,undefined,true)).workspaceRequired,true)
  assert.equal((await authoritative.prepareStandalone(undefined,sourceId,true)).source.cwd,other)
  assert.equal((await authoritative.prepareStandalone(cwd,sourceId,true)).source.cwd,cwd)
  await assert.rejects(service.openStandalone({clientRequestId:'missing-layout-project',layout:'dual'}), e=>e.code==='workspace-required')
  await assert.rejects(service.prepareStandalone(join(root,'does-not-exist')),e=>e.code==='bad-request')
  assert.equal(fake.createAttempts.length,0,'directory inspection never creates sessions')
})

test('older launch settings are normalized without redirecting projects or losing saved preferences', async t => {
  const {cwd, root, service, options} = await fixture(t)
  const oldDirectory = join(root, 'old-project')
  await mkdir(oldDirectory)
  const statePath = join(service.store.directory, 'state.json')
  const oldState = JSON.parse(await readFile(statePath, 'utf8'))
  Object.assign(oldState.settings, {
    workspaceSource: 'fixed', fixedWorkspace: oldDirectory, startMaximized: true, agentAutoLayout: 'triple',
    standaloneCwd: oldDirectory, layoutModels: {dual: [modelA, null]}, taskWindowCount: 4,
  })
  const raw = JSON.stringify(oldState)
  await writeFile(statePath, raw)

  const restarted = new ComparisonService({}, options)
  const settings = await restarted.settings()
  assert.equal(settings.agentAutoLayout, 'direct')
  const retired = ['workspaceSource', 'fixedWorkspace', 'startMaximized']
  assert.ok(retired.every(key => !(key in settings)))
  assert.equal(await readFile(statePath, 'utf8'), raw, 'reading settings does not rewrite an older state file')
  const contextual = await restarted.prepareStandalone(undefined, sourceId)
  assert.equal(contextual.source.cwd, cwd)
  assert.equal(contextual.workspaceRequired, true)
  const suggested = await restarted.prepareStandalone(undefined, undefined, true, true)
  assert.equal(suggested.source.cwd, oldDirectory)
  assert.equal(suggested.workspaceRequired, true, 'a recently used project is only a suggestion')

  await restarted.saveSettings({...oldState.settings, fixedWorkspace: 'old relative path', startupBehavior: 'resume'})
  const saved = JSON.parse(await readFile(statePath, 'utf8')).settings
  assert.ok(retired.every(key => !(key in saved)))
  assert.equal(saved.agentAutoLayout, 'direct')
  assert.equal(saved.startupBehavior, 'resume')
  assert.equal(saved.standaloneCwd, oldDirectory)
  assert.deepEqual(saved.layoutModels, {dual: [modelA, null]})
  assert.equal(saved.taskWindowCount, 4)
})

test('independent and task presets, empty test commands and frozen worktree preferences survive settings updates', async (t) => {
  const {cwd,service,input,fake}=await fixture(t)
  const config={automatic:'explicit',defaultPresetId:'solo',standalonePresetId:'solo',taskPresetId:'task',stopOthersOnSelect:false,
    startupBehavior:'preset',defaultLayout:'triple',
    worktree:{location:'adjacent',nameTemplate:'{project}-{window}-{date}',branchPrefix:'codex/review'},
    presets:[{id:'solo',name:'独立',mode:'plan',slots:[slots[0]],testCommand:'old-marker'},
      {id:'task',name:'任务内',mode:'plan',slots:[slots[1]],testCommand:'task-marker'}]}
  await service.saveSettings(config)
  const opened=await service.openStandalone({clientRequestId:'preset-individual',cwd,testCommand:''})
  const standalone=await service.get(opened.id)
  assert.equal(standalone.testCommand,'')
  assert.equal(standalone.routes[0].model.model,modelA.model)
  assert.equal(fake.createAttempts[0].instruction,slots[0].instruction)
  assert.equal(fake.createAttempts[0].testCommand,'')
  assert.match(standalone.routes[0].repoRoot,/\.dsh-worktrees/)
  assert.match(standalone.routes[0].branch,/^codex\/review-/)
  const task=await settledStart(service,{sourceSessionId:sourceId,question,testCommand:'',startFrom:'latest-completed'})
  assert.equal(task.routes[0].model.model,modelB.model)
  assert.equal(task.testCommand,'')
  assert(fake.deliveries.every(delivery=>!delivery.text.includes('task-marker')))
  const saved=await service.saveSettings({...config,worktree:{location:'managed',nameTemplate:'new-{window}',branchPrefix:'codex/'}})
  assert.equal(saved.worktree.branchPrefix,'codex/')
  assert.equal((await service.get(standalone.id)).worktree.location,'adjacent')
  assert.deepEqual((await service.list('', 'standalone')).runs, [])
  assert.equal((await new ComparisonStore(service.store.directory).read()).settings.standaloneCwd,cwd)
  await assert.rejects(service.saveSettings({...config,worktree:{...config.worktree,nameTemplate:'../escape'}}),e=>e.code==='bad-request')
  await assert.rejects(service.saveSettings({...config,worktree:{...config.worktree,branchPrefix:'bad..ref'}}),e=>e.code==='bad-request')
  await assert.rejects(service.saveSettings({...config,taskPresetId:'missing'}),e=>e.code==='bad-request')
})

test('custom worktree parents must be outside Git at save time and remain so when creating worktrees', async t => {
  const {root, cwd, service, git} = await fixture(t)
  const parent = join(root, 'worktrees')
  const parentAlias = join(root, 'worktree-parent-alias')
  const nested = join(cwd, 'nested')
  const alias = join(root, 'checkout-alias')
  const linked = join(root, 'linked-checkout')
  await Promise.all([mkdir(parent), mkdir(nested)])
  await Promise.all([symlink(parent, parentAlias, 'junction'), symlink(nested, alias, 'junction')])
  git('worktree', 'add', '-q', '--detach', linked, 'HEAD')

  const settings = await service.settings()
  const config = directory => ({ ...settings, worktree: { ...settings.worktree, location: 'custom', directory } })
  const saved = await service.saveSettings(config(parentAlias))
  assert.equal(saved.worktree.directory, parent)
  const statePath = join(service.store.directory, 'state.json')
  const before = await readFile(statePath, 'utf8')
  const insideRepository = {code: 'bad-request', message: '请选择其他 Git 项目之外的工作树位置。'}
  for (const directory of [cwd, nested, alias, linked]) {
    await assert.rejects(service.saveSettings(config(directory)), insideRepository)
  }
  assert.equal(await readFile(statePath, 'utf8'), before)

  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'custom-worktree-parent', cwd})
  const run = await service.get(opened.id)
  const created = await service.createProjectWorktree(run.id, {mode: 'create', directoryName: 'manual-worktree'})
  assert.equal(created.path, join(parent, 'manual-worktree'))

  git('-C', parent, 'init', '-q', '-b', 'main')
  await assert.rejects(service.createProjectWorktree(run.id, {mode: 'create', directoryName: 'after-git-init'}),
    insideRepository)
  assert.equal((await service.settings()).worktree.directory, parent)
})

test('brings back the exact result of a user-selected linked worktree without staging it', async (t) => {
  const {root, cwd, service, fake, git, input} = await fixture(t)
  const linked = join(root, 'linked')
  git('worktree','add','-qb','codex/linked',linked)
  const index = await readFile(join(cwd,'.git','index'))
  const head = git('rev-parse','HEAD')
  const run = await settledStart(service,{...input,slots:[{...slots[0],workspace:{mode:'existing',path:linked}}]})
  const [route] = run.routes
  assert.equal(route.cwd,linked)
  assert.equal(route.workspaceSnapshot.repoRoot,linked)
  await writeFile(join(linked,'linked-fix.txt'),'linked result\n')
  fake.complete(route.sessionId,route.dispatches[0].requestId,'Implemented in linked tree')
  const result = (await service.get(run.id)).routes[0].result
  const preview = await service.previewApplication(run.id,route.id,result.id,true)
  assert.equal(preview.canApply,true,preview.reason)
  assert.deepEqual(preview.files,['linked-fix.txt'])
  const applied = await service.applyApplication(run.id,route.id,result.id,preview.fingerprint,true)
  assert.equal(applied.applied,true,applied.reason)
  assert.equal(applied.sessionId,sourceId)
  assert.equal(await readFile(join(cwd,'linked-fix.txt'),'utf8'),'linked result\n')
  assert.equal(await readFile(join(cwd,'README.md'),'utf8'),'common uncommitted work\n')
  assert.deepEqual(await readFile(join(cwd,'.git','index')),index)
  assert.equal(git('rev-parse','HEAD'),head)
})

test('continues a finished shared plan in an isolated working tree without restarting the plan', async (t) => {
  const {cwd, service, fake} = await fixture(t)
  const opened = await service.openStandalone({clientRequestId:'shared-plan',cwd,layout:'single'})
  const run = await service.get(opened.id)
  const [route] = run.routes
  const index = await readFile(join(cwd, '.git', 'index'))
  assert.equal(route.cwd,cwd)
  assert.equal(run.snapshotId,undefined)
  await service.selectLayoutModel(route.sessionId, modelA)
  const sent = await service.followup(run.id,{routeIds:[route.id],text:question})
  fake.complete(route.sessionId,sent.routes[0].dispatches[0].requestId,'Completed independent plan')
  const [original] = (await service.get(run.id)).routes
  await service.select(run.id, original.id, original.result.id)
  const planEvents = await fake.native.readEvents(route.sessionId)
  const restored = await service.restore(run.id, original.id, original.result.id, true)
  const [independent] = restored.routes
  assert.equal(restored.phase,'ready')
  assert.equal(restored.selection.routeId,independent.id)
  assert.equal(restored.sourceAtSeq,original.result.endSeq)
  assert.notEqual(independent.cwd,cwd)
  assert.equal(await readFile(join(independent.cwd, 'README.md'),'utf8'),'common uncommitted work\n')
  assert.deepEqual(independent.result.replies,original.result.replies)
  assert.deepEqual(fake.session(independent.sessionId).events,planEvents.slice(0, original.result.endSeq + 1))
  assert.equal(fake.createAttempts.at(-1).restoredPlan,true)
  assert.equal(fake.deliveries.length,1,'restoring a plan does not send a prompt')
  assert.equal((await service.restore(run.id, original.id, original.result.id, true)).id,restored.id)
  assert.deepEqual(await readFile(join(cwd,'.git','index')),index)
  assert.deepEqual(await fake.native.readEvents(route.sessionId),planEvents)
})

test('non-Git project discussion preserves the chosen directory during cleanup preview', async (t) => {
  const {root,service,fake}=await fixture(t)
  const cwd=join(root,'notes');await mkdir(cwd);await writeFile(join(cwd,'context.md'),'User project context')
  const opened=await service.openStandalone({clientRequestId:'non-git',cwd,mode:'plan',slots:[slots[0]],testCommand:'verify-marker'})
  const run=await service.get(opened.id)
  assert.equal(run.snapshotId,undefined)
  assert.equal(run.routes[0].cwd,cwd)
  assert.equal(fake.createAttempts[0].sourceCwd,cwd)
  assert.equal(fake.createAttempts[0].testCommand,'verify-marker')
  const sent=await service.followup(run.id,{routeIds:[run.routes[0].id],text:question})
  fake.complete(run.routes[0].sessionId,sent.routes[0].dispatches[0].requestId,'Discussion result')
  const result=await service.get(run.id)
  await service.select(run.id,result.routes[0].id,result.routes[0].result.id)
  const cleanup=await service.previewCleanup(run.id)
  assert(cleanup.items.every(item=>!item.canRemove))
  assert.equal(await readFile(join(cwd,'context.md'),'utf8'),'User project context')
})

test('discarding all windows persists the decision and permits safe recycling without adopting a result', async (t) => {
  const {cwd,service,fake}=await fixture(t)
  const opened=await service.openStandalone({clientRequestId:'discard-workspace',cwd,mode:'plan',slots})
  const run=await service.get(opened.id)
  assert((await service.previewCleanup(run.id)).items.every(item=>!item.canRemove))
  const discarded=await service.dismiss(run.id)
  assert.ok(discarded.dismissedAt)
  assert.equal(discarded.selection,undefined)
  await assert.rejects(service.followup(run.id,{routeIds:[run.routes[0].id],text:'stale UI'}),badState)
  await assert.rejects(service.retry(run.id,run.routes[0].id),badState)
  await assert.rejects(service.select(run.id,run.routes[0].id),badState)
  await assert.rejects(service.dispatch(run.id,run.routes[0].id,[]),badState)
  const preview=await service.previewCleanup(run.id)
  assert.equal(preview.items.filter(item=>item.canRemove).length,2)
  const cleaned=await service.cleanup(run.id,preview.fingerprint)
  assert(cleaned.routes.every(route=>route.cleanedAt))
  const restarted = new ComparisonService({}, {native: fake.native})
  assert.deepEqual((await restarted.list('', 'standalone')).runs.map(item => item.id), [run.id])
  const recoveryGroup = (await restarted.workbenches()).find(group => group.id === run.id)
  assert.equal(recoveryGroup.dismissedAt, discarded.dismissedAt)
  assert.equal(recoveryGroup.canForget, false)
  const recovery = await restarted.previewCleanup(run.id)
  assert.equal(recovery.items.filter(item => item.canRestore).length, 2)
  assert.equal(fake.deliveries.length,0,'discard and cleanup never send an agent request')
})

test('unavailable saved models do not block other preferences but cannot start a new window', async (t) => {
  const {cwd,service,fake}=await fixture(t)
  const settings={automatic:'explicit',defaultPresetId:'offline',stopOthersOnSelect:false,
    presets:[{id:'offline',name:'暂不可用',mode:'plan',slots:[{...slots[0],model:{provider:'removed',model:'missing'}}]}]}
  const saved=await service.saveSettings({...settings,taskWindowCount:3})
  assert.equal(saved.taskWindowCount,3)
  await assert.rejects(service.openStandalone({clientRequestId:'offline-preset',cwd}))
  assert.equal(fake.createAttempts.length,0)
})

test('saving preferences freezes legacy adoption behavior and restored-window context resolves to the original project', async (t) => {
  const {cwd,root,service}=await fixture(t)
  const old={id:'old',entry:'standalone',sourceCwd:cwd,sourceSessionId:'old-source',routes:[{id:'original',sessionId:'old-candidate'}]}
  const restored={id:'restored',entry:'standalone',sourceCwd:join(root,'removed-checkout'),sourceSessionId:'old-candidate',parentRunId:'old',restoration:{resultId:'result'},routes:[{id:'restored-route',sessionId:'restored-candidate'}]}
  await service.store.update(db=>{db.settings.stopOthersOnSelect=false;db.runs.push(old,restored)})
  const settings=await service.settings()
  await service.saveSettings({...settings,stopOthersOnSelect:true})
  assert((await service.store.read()).runs.every(run=>run.stopOthersOnSelect===false))
  const prepared=await service.prepareStandalone(undefined,'restored-candidate')
  assert.equal(prepared.source.cwd,cwd)
  assert.equal(prepared.workspaceRequired,false)
})

async function taskAdoptionFixture(t, {noGit = false, code = false} = {}) {
  const state = await fixture(t)
  const {cwd, fake, service} = state
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  if (noGit) await rm(join(cwd, '.git'), {recursive: true})
  await service.saveSettings({...await service.settings(), taskWindowCount: 3})
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: !noGit,
    sourceSessionId: sourceId, question: '', clientRequestId: 'task-adoption-test', startFrom: 'latest-completed'})
  assert.equal(run.phase, 'ready', run.error ?? run.waitReason)
  const route = run.routes[1]
  fake.session(route.sessionId).model = modelB
  const sent = await service.followup(run.id, {clientRequestId: 'adoption-answer', routeIds: [route.id], text: 'Compare a solution'})
  if (code) await writeFile(join(route.cwd, 'README.md'), 'candidate change\n')
  const reply = '原始方案第一行\n\n第二行：保留原文、代码和用户选择。'
  fake.complete(route.sessionId, sent.routes[1].dispatches.at(-1).requestId, reply)
  const result = (await service.get(run.id)).routes[1].result
  return {...state, run, route, result, reply}
}

test('versioned task adoption rejects an unselected older reply with direct cleanup disabled', async t => {
  const {fake, service: shared, options, run, route: a, result: resultA} = await taskAdoptionFixture(t)
  const service = new ComparisonService(shared.ctx, {...options, adoption: {versionedResults: true}})
  const b = run.routes[2]
  fake.session(b.sessionId).model = modelB
  const resultB = await completePlan(service, fake, run.id, b, 'task-selection-boundary', 'Choose B in this round')
  const before = await service.previewTaskAdoption(run.id, a.id, resultA.id, false)
  assert.equal(before.canApply, true, before.reason)
  const selected = await service.select(run.id, b.id, resultB.id, true, undefined, null)
  const blocked = await service.previewTaskAdoption(run.id, a.id, resultA.id, false)
  assert.equal(blocked.canApply, false)
  assert.match(blocked.reason, /本轮未采纳/)
  await assert.rejects(service.confirmTaskAdoption(run.id, a.id, resultA.id, before.fingerprint), {code: 'stale-preview'})

  const same = await service.previewTaskAdoption(run.id, b.id, resultB.id, false)
  assert.equal(same.canApply, true, same.reason)
  const handoff = await service.confirmTaskAdoption(run.id, b.id, resultB.id, same.fingerprint)
  assert.equal(handoff.confirmed, true)
  assert.equal(handoff.run.selection.routeId, 'mainline')
  assert.notEqual(handoff.run.selection.decisionId, selected.run.selection.decisionId)
  assert.ok(handoff.run.selection.replyBoundaries.find(item => item.sessionId === a.sessionId))
})

test('task adoption silently records a no-Git result exactly once without starting a turn or queueing a message', async t => {
  const {cwd, fake, service, options, run, route, result, reply} = await taskAdoptionFixture(t, {noGit: true})
  const calls = fake.deliveries.length
  const originalEvents = structuredClone(fake.source.events)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  assert.equal(preview.kind, 'text')
  assert.equal(preview.canApply, true, preview.reason)
  assert.equal(preview.targetSessionId, sourceId)
  assert.equal(preview.reply, reply)
  assert.equal((await service.get(run.id)).selection, undefined, 'preview must not change the continuation')
  await assert.rejects(service.previewTaskAdoptionRecovery(run.id), badState)
  const accepted = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(accepted.confirmed, true)
  assert.equal(accepted.sessionId, sourceId)
  assert.equal(accepted.run.selection.routeId, 'mainline')
  assert.equal(fake.deliveries.length, calls, 'adoption must not send a prompt or queue a message')
  assert.equal(fake.contextRecords.length, 1)
  const handoff = fake.contextRecords[0]
  assert.equal(handoff.sessionId, sourceId)
  assert.equal(handoff.cwd, cwd)
  assert.deepEqual(fake.source.events.filter(event => event.type !== 'plugin:dsh-multipane/adoption-context'), originalEvents,
    'adoption does not create a user message, assistant reply, inbox entry or model turn')
  assert.deepEqual(fake.source.queue, [])
  assert.ok(handoff.text.includes(reply), 'the selected original reply survives handoff')
  await assert.rejects(readdir(join(cwd, '.git')), {code: 'ENOENT'})
  const restarted = new ComparisonService({}, options)
  const retryPreview = await restarted.previewTaskAdoption(run.id, route.id, result.id)
  assert.equal(retryPreview.fingerprint, preview.fingerprint)
  assert.equal(retryPreview.cleanup, undefined)
  const again = await restarted.confirmTaskAdoption(run.id, route.id, result.id, retryPreview.fingerprint)
  assert.equal(again.confirmed, true)
  assert.equal(fake.deliveries.length, calls)
  assert.equal(fake.contextRecords.length, 1, 'restart/retry does not duplicate an accepted context record')
  assert.equal(fake.source.events.filter(event => event.type === 'plugin:dsh-multipane/adoption-context').length, 1)
  await assert.rejects(restarted.previewTaskAdoptionRecovery(run.id), badState)
  assert.equal((await restarted.list(sourceId)).continuationSessionId, sourceId)
})

test('task adoption keeps every window after a context flush failure and retries the same record after restart', async t => {
  const {fake, service, options, run, route, result} = await taskAdoptionFixture(t)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const record = fake.native.recordAdoptionContext
  const deliveries = fake.deliveries.length
  let first = true
  fake.native.recordAdoptionContext = async input => {
    const outcome = await record(input)
    if (first) { first = false; throw new Error('Fixture context flush failed') }
    return outcome
  }
  const uncertain = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(uncertain.confirmed, false)
  assert.equal(uncertain.run.selection, undefined)
  assert(uncertain.run.routes.every(item => !item.cleanedAt && !item.purgedAt))
  assert.ok(uncertain.run.taskAdoption, 'a failed flush retains the request ID for reconciliation')
  const restarted = new ComparisonService({}, options)
  const retried = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(retried.confirmed, true)
  assert.equal(retried.sessionId, sourceId)
  assert.equal(fake.contextRecords.length, 2, 'retry must ask the native adapter to confirm durable persistence')
  assert.equal(fake.contextRecords[0].requestId, fake.contextRecords[1].requestId)
  assert.equal(fake.source.events.filter(event => event.type === 'plugin:dsh-multipane/adoption-context').length, 1)
  assert.equal(fake.deliveries.length, deliveries, 'a context failure never falls back to delivery')
  assert.deepEqual(fake.source.queue, [])
})

test('task adoption verifies durable context before resuming a failed handoff after a newer turn', async t => {
  const {fake, service, options, run, route, result} = await taskAdoptionFixture(t)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const record = fake.native.recordAdoptionContext
  fake.native.recordAdoptionContext = async input => {await record(input); throw new Error('Fixture context flush failed')}
  const pending = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(pending.confirmed, false)
  assert.equal(fake.contextRecords.length, 1)
  begin(fake.source, 'A newer user request', 'newer-request')
  end(fake.source, 'Newer mainline work')
  fake.native.recordAdoptionContext = record
  const restarted = new ComparisonService({}, options)
  const outcome = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(outcome.confirmed, false)
  assert.equal(outcome.run.selection, undefined)
  assert.equal(fake.contextRecords.length, 1, 'a newer mainline turn needs review even if the old context event exists')
  assert(fake.deliveries.every(input => input.sessionId !== sourceId))
  const reviewed = await restarted.previewTaskAdoptionRecovery(run.id)
  assert.equal(reviewed.context, 'saved')
  assert.equal(reviewed.canContinue, true, reviewed.reason)
  await assert.rejects(restarted.resolveTaskAdoptionRecovery(run.id, 'stale', 'continue'), error => error.code === 'stale-preview')
  const resumed = await restarted.resolveTaskAdoptionRecovery(run.id, reviewed.fingerprint, 'continue')
  assert.equal(resumed.confirmed, true)
  assert.equal(resumed.run.selection.routeId, 'mainline')
  assert.ok(resumed.run.taskAdoption.confirmedAt)
  assert.equal(fake.contextRecords.length, 1)
  assert(fake.deliveries.every(input => input.sessionId !== sourceId))
})

test('ending a pending task handoff preserves written files and invalidates the previous confirmation', async t => {
  const {cwd, fake, service, run, route, result, options, git} = await taskAdoptionFixture(t, {code: true})
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const record = fake.native.recordAdoptionContext
  fake.native.recordAdoptionContext = async () => {throw new Error('Failed before saving context')}
  const pending = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(pending.confirmed, false)
  assert.ok(pending.run.taskAdoption.codeAppliedAt)
  const restarted = new ComparisonService({}, options)
  fake.native.recordAdoptionContext = record
  const ready = await restarted.previewTaskAdoptionRecovery(run.id)
  assert.equal(ready.code, 'applied')
  assert.equal(ready.context, 'missing')
  assert.equal(ready.canContinue, true, ready.reason)
  const head = git('rev-parse', 'HEAD')
  await writeFile(join(cwd, 'README.md'), 'new user work on top\n')
  await assert.rejects(restarted.resolveTaskAdoptionRecovery(run.id, ready.fingerprint, 'end'), error => error.code === 'stale-preview')
  const reviewed = await restarted.previewTaskAdoptionRecovery(run.id)
  assert.equal(reviewed.canContinue, false)
  assert.equal(reviewed.canEnd, true)
  const ended = await restarted.resolveTaskAdoptionRecovery(run.id, reviewed.fingerprint, 'end')
  assert.equal(ended.run.taskAdoption, undefined)
  assert.equal(ended.run.selection, undefined)
  assert.deepEqual(ended.run.routes.map(item => item.sessionId), run.routes.map(item => item.sessionId))
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'new user work on top\n')
  assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'candidate change\n')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(fake.contextRecords, [])
  await assert.rejects(restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint), error => error.code === 'stale-preview')
})

test('continuing an interrupted handoff writes only the previously missing context after explicit review', async t => {
  const {fake, service, run, route, result} = await taskAdoptionFixture(t)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const record = fake.native.recordAdoptionContext
  fake.native.recordAdoptionContext = async () => {throw new Error('Failed before saving context')}
  await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  fake.native.recordAdoptionContext = record
  begin(fake.source, 'A newer user request', 'newer-request')
  end(fake.source, 'Newer mainline work')
  const reviewed = await service.previewTaskAdoptionRecovery(run.id)
  assert.equal(reviewed.context, 'missing')
  assert.equal(reviewed.canContinue, true, reviewed.reason)
  const resumed = await service.resolveTaskAdoptionRecovery(run.id, reviewed.fingerprint, 'continue')
  assert.equal(resumed.confirmed, true)
  assert.equal(fake.contextRecords.length, 1)
  assert(fake.deliveries.every(input => input.sessionId !== sourceId))
})

test('task adoption preserves Git HEAD and index, rejects stale code, and resumes handoff after code was applied', async t => {
  const {cwd, fake, service, run, route, result, git, options} = await taskAdoptionFixture(t, {code: true})
  const head = git('rev-parse', 'HEAD')
  await writeFile(join(cwd, 'user-note.txt'), 'unrelated staged work\n')
  git('add', 'user-note.txt')
  const index = await readFile(join(cwd, '.git', 'index'))
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  assert.equal(preview.kind, 'code')
  assert.equal(preview.canApply, true, preview.reason)
  await writeFile(join(route.cwd, 'README.md'), 'late code after reply\n')
  await assert.rejects(service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint))
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal((await service.get(run.id)).selection, undefined)
  await writeFile(join(route.cwd, 'README.md'), 'candidate change\n')
  const fresh = await service.previewTaskAdoption(run.id, route.id, result.id)
  const record = fake.native.recordAdoptionContext
  fake.native.recordAdoptionContext = async input => {await record(input); throw new Error('Fixture context flush failed')}
  const pending = await service.confirmTaskAdoption(run.id, route.id, result.id, fresh.fingerprint)
  assert.equal(pending.confirmed, false)
  assert.ok(pending.run.taskAdoption.codeAppliedAt)
  assert.equal(pending.run.selection, undefined)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'candidate change\n')
  assert.equal(await readFile(join(cwd, 'user-note.txt'), 'utf8'), 'unrelated staged work\n')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  fake.native.recordAdoptionContext = record
  const restarted = new ComparisonService({}, options)
  await writeFile(join(cwd, 'README.md'), 'mainline changed while handoff was pending\n')
  const deliveriesBeforeRecheck = fake.deliveries.length
  const recordsBeforeRecheck = fake.contextRecords.length
  const changed = await restarted.confirmTaskAdoption(run.id, route.id, result.id, fresh.fingerprint)
  assert.equal(changed.confirmed, false, 'pending code must still be present before reporting a successful handoff')
  assert.equal(changed.run.selection, undefined)
  assert.equal(fake.deliveries.length, deliveriesBeforeRecheck)
  assert.equal(fake.contextRecords.length, recordsBeforeRecheck)
  await writeFile(join(cwd, 'README.md'), 'candidate change\n')
  git('checkout', '-qb', 'different-mainline')
  const movedBranch = await restarted.confirmTaskAdoption(run.id, route.id, result.id, fresh.fingerprint)
  assert.equal(movedBranch.confirmed, false, 'a different branch at the same HEAD is not the original target')
  assert.equal(fake.deliveries.length, deliveriesBeforeRecheck)
  assert.equal(fake.contextRecords.length, recordsBeforeRecheck)
  git('checkout', '-q', 'main')
  const done = await restarted.confirmTaskAdoption(run.id, route.id, result.id, fresh.fingerprint)
  assert.equal(done.confirmed, true)
  assert.equal(done.run.selection.routeId, 'mainline')
  assert.equal(fake.deliveries.length, deliveriesBeforeRecheck)
  assert.equal(fake.contextRecords.length, recordsBeforeRecheck + 1)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'candidate change\n')
  assert.equal(git('diff', '--cached', '--name-only'), 'user-note.txt')
  assert.equal(git('show', ':user-note.txt'), 'unrelated staged work')
})

test('task adoption refuses unsupported silent context before applying code and never falls back to a prompt', async t => {
  const {cwd, fake, service, run, route, result, git} = await taskAdoptionFixture(t, {code: true})
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const deliveries = fake.deliveries.length
  const head = git('rev-parse', 'HEAD')
  const index = await readFile(join(cwd, '.git', 'index'))
  delete fake.native.recordAdoptionContext
  let outcome
  try { outcome = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint) }
  catch (error) { assert.match(error.message, /上下文|context|宿主|记录/) }
  if (outcome) assert.equal(outcome.confirmed, false)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(await readFile(join(cwd, '.git', 'index')), index)
  assert.equal(fake.deliveries.length, deliveries)
  assert.equal((await service.get(run.id)).selection, undefined)
})

for (const legacy of ['not-received', 'queued', 'consumed', 'queued-newer-turn']) {
  test(`task adoption migrates an old ${legacy} handoff without sending a second message`, async t => {
    const {fake, service, options, run, route, result} = await taskAdoptionFixture(t)
    const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
    const record = fake.native.recordAdoptionContext
    fake.native.recordAdoptionContext = async () => {throw new Error('Fixture old handoff pending')}
    const pending = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
    assert.equal(pending.confirmed, false)
    const requestId = pending.run.taskAdoption.requestId
    await service.store.update(db => {
      const saved = db.runs.find(item => item.id === run.id)
      delete saved.taskAdoption.contextAttemptedAt
      saved.taskAdoption.deliveryAttemptedAt = new Date().toISOString()
    })
    if (legacy !== 'not-received') {
      await fake.native.deliver({sessionId: sourceId, requestId, text: pending.run.taskAdoption.text, mode: 'queue', nativeSource: true})
      if (legacy === 'consumed') fake.complete(sourceId, requestId, '旧版交接已经执行过的历史回复')
      if (legacy === 'queued-newer-turn') {begin(fake.source, 'Newer unrelated user request', 'newer-request'); end(fake.source, 'Newer work')}
    }
    const deliveries = fake.deliveries.length
    const originalTurn = fake.source.turn
    fake.native.recordAdoptionContext = record
    const restarted = new ComparisonService({}, options)
    const migrated = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
    if (legacy === 'queued-newer-turn') {
      assert.equal(migrated.confirmed, false, 'an old inbox insertion cannot hide newer mainline progress')
      assert.equal(migrated.run.selection, undefined)
      assert.equal(fake.contextRecords.length, 0)
      assert.equal(fake.deliveries.length, deliveries)
      return
    }
    assert.equal(migrated.confirmed, true, migrated.warning)
    assert.equal(migrated.run.selection.routeId, 'mainline')
    assert.equal(fake.deliveries.length, deliveries, 'migration never invokes deliver')
    assert.equal(fake.source.turn, originalTurn, 'migration never starts a new turn')
    assert.equal(fake.contextRecords.length, legacy === 'consumed' ? 0 : 1,
      'an already consumed old handoff is not appended to context twice')
    assert.deepEqual(fake.source.queue, [])
    if (legacy !== 'consumed') assert.equal(fake.contextRecords[0].requestId, requestId)
    await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
    assert.equal(fake.contextRecords.length, legacy === 'consumed' ? 0 : 1)
  })
}

test('task adoption refuses changed mainline files and busy subagents before mutation', async t => {
  const {cwd, fake, service, run, route, result} = await taskAdoptionFixture(t, {code: true})
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  await writeFile(join(cwd, 'README.md'), 'mainline has its own edit\n')
  const conflicted = await service.previewTaskAdoption(run.id, route.id, result.id)
  assert.equal(conflicted.canApply, false)
  await assert.rejects(service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint))
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'mainline has its own edit\n')
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  fake.source.children = [{sessionId: 'still-running', active: true, status: 'running'}]
  assert.equal((await service.previewTaskAdoption(run.id, route.id, result.id)).canApply, false)
  await assert.rejects(service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint))
  assert.equal((await service.get(run.id)).selection, undefined)
  assert(fake.deliveries.every(input => input.sessionId !== sourceId))
})

test('preparing an adopted worktree for native continuation never sends an implementation prompt', async t => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'prepare-without-prompt', cwd})
  const route = (await service.get(opened.id)).routes[1]
  fake.session(route.sessionId).model = modelB
  const result = await completePlan(service, fake, opened.id, route, 'prepare-plan', 'Ready to continue in the native chat')
  const adopted = await service.select(opened.id, route.id, result.id)
  const args = [opened.id, route.id, route.sessionId, adopted.run.selection.decisionId]
  const deliveries = fake.deliveries.length
  const creations = fake.createAttempts.length
  const events = structuredClone(fake.session(route.sessionId).events)
  const first = await service.prepareImplementation(...args)
  const repeated = await service.prepareImplementation(...args)
  assert.equal(first.run.selection.sessionId, route.sessionId)
  assert.equal(repeated.run.selection.resultId, result.id)
  assert.equal(repeated.run.routes[1].sessionId, route.sessionId)
  assert.equal(repeated.run.routes[1].cwd, route.cwd)
  assert.equal(fake.createAttempts.length, creations)
  assert.equal(fake.deliveries.length, deliveries)
  assert.deepEqual(fake.session(route.sessionId).events, events)
  assert.equal(first.run.routes[1].taskMode, 'trial')
  assert.ok(fake.writableChecks.some(check => check.id === route.sessionId && check.path === route.cwd && check.root === route.repoRoot))
  assert.ok(!first.run.routes[1].dispatches.some(dispatch => dispatch.purpose === 'implementation'))
})

test('task adoption previews exact unselected chats and worktrees while defaulting to preserve them', async t => {
  const {fake, service, run, route, result} = await taskAdoptionFixture(t)
  const other = run.routes[2]
  fake.session(other.sessionId).model = modelA
  const otherResult = await completePlan(service, fake, run.id, other, 'other-plan', '未选方案仍保留聊天')
  const deletionProbe = t.mock.method(fake.native, 'previewAdoptionSessions')
  const handoff = await service.previewTaskAdoption(run.id, route.id, result.id, false)
  assert.equal(handoff.cleanup, undefined)
  assert.equal(deletionProbe.mock.callCount(), 0)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  assert.equal(preview.fingerprint, handoff.fingerprint)
  assert.ok(preview.cleanup?.fingerprint)
  const target = preview.cleanup.items.find(item => item.routeId === other.id)
  assert.equal(target.sessionId, other.sessionId)
  assert.equal(target.path, other.repoRoot ?? other.cwd)
  assert.equal(target.canRemove, true, target.reason)
  assert.equal(target.deleteWorktree, true)
  assert.deepEqual(target.sessionRevisions.map(item => item.sessionId), [other.sessionId])
  assert(preview.cleanup.items.every(item => !item.canRemove || !['mainline', route.id].includes(item.routeId)))
  const original = structuredClone(fake.session(other.sessionId).events)
  const accepted = await service.confirmTaskAdoption(run.id, route.id, result.id, handoff.fingerprint)
  assert.equal(accepted.confirmed, true)
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  assert.equal(accepted.run.routes.find(item => item.id === other.id).result.id, otherResult.id)
  assert.deepEqual(fake.session(other.sessionId).events, original)
  assert.ok((await readdir(other.cwd)).includes('README.md'))
  assert.equal(accepted.run.selection.routeId, 'mainline')
})

test('changing the adopted result authorizes only the new preview’s unselected windows', async t => {
  const {fake, service, run, route, result} = await taskAdoptionFixture(t)
  const other = run.routes[2]
  fake.session(other.sessionId).model = modelB
  const alternate = await completePlan(service, fake, run.id, other, 'alternate', 'Second result')
  const first = await service.previewTaskAdoption(run.id, route.id, result.id)
  await service.confirmTaskAdoption(run.id, route.id, result.id, first.fingerprint)
  const next = await service.previewTaskAdoption(run.id, other.id, alternate.id)
  assert.deepEqual(next.cleanup.items.map(item => [item.routeId, item.canRemove]), [[route.id, true]])
  await assert.rejects(service.confirmTaskAdoption(run.id, other.id, alternate.id, next.fingerprint, first.cleanup.fingerprint), {code: 'stale-preview'})
  assert.equal(fake.contextRecords.length, 1)
  const prepare = fake.native.prepareAdoptionContext
  fake.native.prepareAdoptionContext = async () => { throw new Error('主线暂不可用') }
  const failed = await service.confirmTaskAdoption(run.id, other.id, alternate.id, next.fingerprint, next.cleanup.fingerprint)
  assert.equal(failed.confirmed, false)
  assert.equal(failed.run.taskAdoption.fingerprint, first.fingerprint, 'a failed replacement preserves the accepted receipt')
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  fake.native.prepareAdoptionContext = prepare
  const changed = await service.confirmTaskAdoption(run.id, other.id, alternate.id, next.fingerprint, next.cleanup.fingerprint)
  assert.equal(changed.confirmed, true, changed.warning)
  assert.deepEqual(changed.cleanup.removed, [route.id])
  const repeat = await service.previewTaskAdoption(run.id, other.id, alternate.id)
  await service.confirmTaskAdoption(run.id, other.id, alternate.id, repeat.fingerprint, repeat.cleanup.fingerprint)
  assert.equal(fake.contextRecords.length, 2)
  assert.deepEqual(fake.adoptionSessionRemovals, [route.sessionId])
})

test('task adoption deletes only approved unselected chats and worktrees after code and context are durable', async t => {
  const {cwd, fake, service, run, route, result, options} = await taskAdoptionFixture(t, {code: true})
  const other = run.routes[2]
  fake.session(other.sessionId).model = modelA
  await completePlan(service, fake, run.id, other, 'discarded-answer', 'discarded exclusive answer')
  const winnerEvents = structuredClone(fake.session(route.sessionId).events)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const calls = fake.deliveries.length
  const remove = fake.native.removeAdoptionSession
  fake.native.removeAdoptionSession = async input => {
    const stored = (await service.store.read()).runs.find(item => item.id === run.id)
    assert.ok(stored.taskAdoption.confirmedAt, 'handoff must be durable before any transcript is destroyed')
    assert.equal(fake.source.events.filter(item => item.type === 'plugin:dsh-multipane/adoption-context').length, 1)
    assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'candidate change\n')
    assert.equal(input.sessionId, other.sessionId)
    await remove(input)
  }
  const accepted = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(accepted.confirmed, true, accepted.warning)
  assert.deepEqual(accepted.cleanup.removed, [other.id])
  assert.deepEqual(accepted.cleanup.kept, [])
  assert.deepEqual(fake.adoptionSessionRemovals, [other.sessionId])
  assert.equal(fake.sessions.has(other.sessionId), false)
  assert.deepEqual(fake.session(route.sessionId).events, winnerEvents)
  assert.equal(fake.sessions.has(sourceId), true)
  await assert.rejects(readdir(other.cwd), {code: 'ENOENT'})
  assert.ok((await readdir(route.cwd)).includes('README.md'))
  assert.ok((await readdir(cwd)).includes('README.md'))
  assert.equal(accepted.run.selection.routeId, 'mainline')
  assert.equal(accepted.run.taskAdoption.routeId, route.id)
  assert.ok(accepted.run.taskAdoption.cleanup.completedAt)
  assert.equal(accepted.run.routes.some(item => item.id === other.id), false)
  assert.doesNotMatch(JSON.stringify(accepted.run), /discarded exclusive answer/)
  assert.equal(fake.deliveries.length, calls)
  const restarted = new ComparisonService({}, options)
  const repeated = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(repeated.confirmed, true)
  assert.deepEqual(fake.adoptionSessionRemovals, [other.sessionId], 'retry never repeats deletion or handoff')
  assert.equal(fake.contextRecords.length, 1)
})

test('task adoption with delete selected preserves every loser on context failure and resumes the approved deletion after restart', async t => {
  const {cwd, fake, service, run, route, result, options} = await taskAdoptionFixture(t, {code: true})
  const other = run.routes[2]
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const record = fake.native.recordAdoptionContext
  fake.native.recordAdoptionContext = async input => { await record(input); throw new Error('Context flush failed') }
  const first = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(first.confirmed, false)
  assert.equal(first.run.selection, undefined)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'candidate change\n')
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  assert.equal(fake.sessions.has(other.sessionId), true)
  assert.ok((await readdir(other.cwd)).includes('README.md'))
  assert.equal(first.run.taskAdoption.cleanup.fingerprint, preview.cleanup.fingerprint)
  fake.native.recordAdoptionContext = record
  const restarted = new ComparisonService({}, options)
  const done = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(done.confirmed, true, done.warning)
  assert.deepEqual(fake.adoptionSessionRemovals, [other.sessionId])
  assert.equal(fake.source.events.filter(item => item.type === 'plugin:dsh-multipane/adoption-context').length, 1)
  assert(fake.deliveries.every(item => item.sessionId !== sourceId))
})

for (const change of ['worktree', 'chat']) {
  test(`task adoption refuses an outdated ${change} deletion preview before applying code or recording context`, async t => {
    const {cwd, fake, service, run, route, result} = await taskAdoptionFixture(t, {code: true})
    const other = run.routes[2]
    const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
    if (change === 'worktree') await writeFile(join(other.cwd, 'new-after-preview.txt'), 'new work\n')
    else {begin(fake.session(other.sessionId), 'new user message');end(fake.session(other.sessionId), 'new private reply')}
    await assert.rejects(service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint), {code: 'stale-preview'})
    assert.deepEqual(fake.adoptionSessionRemovals, [])
    assert.equal(fake.contextRecords.length, 0)
    assert.equal(fake.sessions.has(other.sessionId), true)
    assert.ok((await readdir(other.cwd)).includes('README.md'))
    assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common original\n')
    assert.equal((await service.get(run.id)).selection, undefined)
  })
}

test('task adoption retries partial deletion without a second handoff or expanding the approved window set', async t => {
  const {root, fake, service, run, route, result, options} = await taskAdoptionFixture(t)
  const other = run.routes[2]
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const remove = fake.native.removeAdoptionSession
  fake.native.removeAdoptionSession = async () => {throw new Error('Fixture deletion unavailable')}
  const first = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(first.confirmed, true, 'successful handoff is not rolled back when deletion fails')
  assert.equal(first.run.selection.routeId, 'mainline')
  assert.equal(first.cleanup.kept.some(item => item.routeId === other.id), true)
  assert.ok(first.warning)
  assert.equal(fake.contextRecords.length, 1)
  assert.equal(fake.sessions.has(other.sessionId), true)
  const extra = {id: 'later-window', sessionId: 'later-window-session', cwd: join(root, 'later-window'),
    title: 'Later window', phase: 'idle', attempt: 1, instruction: '', dispatches: []}
  await mkdir(extra.cwd)
  await writeFile(join(extra.cwd, 'keep.txt'), 'not in the approved preview')
  fake.sessions.set(extra.sessionId, {cwd: extra.cwd, turn: 0, events: [], queue: []})
  await service.store.update(db => {db.runs.find(item => item.id === run.id).routes.push(extra)})
  fake.native.removeAdoptionSession = remove
  const restarted = new ComparisonService({}, options)
  const done = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(done.confirmed, true, done.warning)
  assert.deepEqual(done.cleanup.kept, [])
  assert.deepEqual(fake.adoptionSessionRemovals, [other.sessionId])
  assert.equal(fake.contextRecords.length, 1)
  assert.equal(fake.sessions.has(extra.sessionId), true)
  assert.equal(await readFile(join(extra.cwd, 'keep.txt'), 'utf8'), 'not in the approved preview')
  assert.equal(done.run.routes.some(item => item.id === extra.id), true)
})

test('task adoption with no Git can delete the unselected chat without deleting shared project files', async t => {
  const {cwd, fake, service, run, route, result} = await taskAdoptionFixture(t, {noGit: true})
  const other = run.routes[2]
  assert.equal(other.cwd, cwd)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const item = preview.cleanup.items.find(item => item.routeId === other.id)
  assert.equal(item.canRemove, true, item.reason)
  assert.equal(item.deleteWorktree, false)
  const accepted = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(accepted.confirmed, true)
  assert.equal(fake.sessions.has(other.sessionId), false)
  assert.equal(fake.sessions.has(route.sessionId), true)
  assert.equal(fake.sessions.has(sourceId), true)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common original\n')
  await assert.rejects(readdir(join(cwd, '.git')), {code: 'ENOENT'})
})

test('task adoption deletion includes only the explicitly previewed idle child conversations of the unselected window', async t => {
  const {fake, service, run, route, result} = await taskAdoptionFixture(t)
  const other = run.routes[2]
  const childId = 'unselected-owned-child'
  const child = {cwd: other.cwd, turn: 0, origin: 'subagent', parentSessionId: other.sessionId,
    events: [], queue: [], title: 'Child of the discarded window'}
  append(child, 'session/header', {cwd: other.cwd, parentSessionId: other.sessionId})
  begin(child, 'A scoped subtask')
  end(child, 'A finished discarded subtask')
  fake.sessions.set(childId, child)
  fake.session(other.sessionId).children = [{sessionId: childId, parentSessionId: other.sessionId, active: false, status: 'idle'}]
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const item = preview.cleanup.items.find(item => item.routeId === other.id)
  assert.equal(item.canRemove, true, item.reason)
  assert.deepEqual(item.sessionRevisions.map(value => value.sessionId).sort(), [other.sessionId, childId].sort())
  const accepted = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(accepted.confirmed, true, accepted.warning)
  assert.deepEqual(fake.adoptionSessionRemovals.slice().sort(), [other.sessionId, childId].sort())
  assert.equal(fake.sessions.has(childId), false)
  assert.equal(fake.sessions.has(other.sessionId), false)
  assert.equal(fake.sessions.has(sourceId), true)
  assert.equal(fake.sessions.has(route.sessionId), true)
  await assert.rejects(readdir(other.cwd), {code: 'ENOENT'})
})

test('task adoption reconciles a lost chat deletion receipt after restart without resending context', async t => {
  const {fake, service, run, route, result, options} = await taskAdoptionFixture(t)
  const other = run.routes[2]
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const remove = fake.native.removeAdoptionSession
  fake.native.removeAdoptionSession = async input => {
    await remove(input)
    throw new Error('Fixture disconnected after permanent session removal')
  }
  const first = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(first.confirmed, true)
  assert.equal(first.cleanup.kept.some(item => item.routeId === other.id), true)
  assert.equal(fake.sessions.has(other.sessionId), false)
  assert.equal(first.run.routes.some(item => item.id === other.id), true, 'metadata is retained until native removal is acknowledged')
  assert.ok(first.run.taskAdoption.cleanup.deletingSessionIds.includes(other.sessionId))
  fake.native.removeAdoptionSession = remove
  const restarted = new ComparisonService({}, options)
  const done = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint, preview.cleanup.fingerprint)
  assert.equal(done.confirmed, true, done.warning)
  assert.deepEqual(done.cleanup.kept, [])
  assert.deepEqual(done.cleanup.removed, [other.id])
  assert.equal(done.run.routes.some(item => item.id === other.id), false)
  assert.equal(done.run.selection.routeId, 'mainline')
  assert.equal(fake.contextRecords.length, 1)
  assert.deepEqual(fake.adoptionSessionRemovals, [other.sessionId])
  assert.equal(fake.sessions.has(route.sessionId), true)
})

test('host session events freeze successive native replies without a workbench view', {timeout: 10_000}, async t => {
  const {cwd, fake, options} = await fixture(t)
  let emit
  const service = new ComparisonService({on(name, callback) {
    if (name === 'session/event') emit = callback
    return () => {}
  }}, options)
  const stop = service.activate()
  t.after(stop)
  await service.tick()

  const open = async requestId => {
    const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
      clientRequestId: requestId, cwd})
    const ready = await service.get(opened.id)
    assert.equal(ready.phase, 'ready')
    return ready
  }
  const other = await open('unrelated-running-workbench')
  const otherRoute = other.routes[0]
  fake.session(otherRoute.sessionId).model = modelA
  const running = await service.followup(other.id, {clientRequestId: 'unrelated-request', text: 'Unrelated request',
    routeIds: [otherRoute.id]})
  assert.ok(running.routes[0].dispatches.some(dispatch => !dispatch.result))
  const run = await open('native-reply-background-workbench')
  const route = run.routes[0]
  const native = fake.session(route.sessionId)
  const observed = new Set()
  const observe = fake.native.observe
  fake.native.observe = async id => {
    observed.add(id)
    return observe(id)
  }

  async function completeNative(index) {
    const startSeq = native.events.length
    const message = composerMessage(native, `native-background-${index}`, `Request ${index}`, `native-request-${index}`)
    append(native, 'turn/start', {turn: ++native.turn})
    consumeComposerMessage(native, message)
    await writeFile(join(route.cwd, 'background.txt'), `Code for reply ${index}\n`)
    const finished = end(native, `Reply ${index}`)
    for (const event of native.events.slice(startSeq)) emit({header: {id: route.sessionId}}, event)

    for (let attempt = 0; attempt < 150; attempt++) {
      const saved = await service.store.readRun(run.id)
      const result = saved.routes[0].dispatches.at(-1)?.result
      if (result?.endSeq === finished.seq) return result
      await delay(20)
    }
    assert.fail('the host did not save the native reply after receiving its events')
  }

  try {
    const first = await completeNative(1)
    assert.deepEqual(first.replies, ['Reply 1'])
    assert.ok(first.snapshotId)
    assert.match(first.patch, /Code for reply 1/)
    const second = await completeNative(2)
    assert.deepEqual(second.replies, ['Reply 2'])
    assert.ok(second.snapshotId)
    assert.match(second.patch, /Code for reply 2/)
    assert.notEqual(second.snapshotId, first.snapshotId)
    const saved = (await service.store.readRun(run.id)).routes[0]
    assert.equal(saved.dispatches.length, 2)
    assert.deepEqual(saved.dispatches[0].result, first)
    assert.equal(observed.has(otherRoute.sessionId), false, 'session events do not accelerate unrelated running workbenches')
  } finally {
    fake.native.observe = observe
    await stop()
  }
})

test('workbench shutdown drains an in-flight refresh before returning and starts no further ticks', {timeout: 10_000}, async t => {
  const {fake, service, run, route, result} = await taskAdoptionFixture(t)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  let release
  const held = new Promise(resolve => {release = resolve})
  let observed
  const entered = new Promise(resolve => {observed = resolve})
  const observe = fake.native.observe
  let reads = 0
  fake.native.observe = async id => {
    reads += 1
    if (id === sourceId) {observed(); await held}
    return observe(id)
  }
  const stop = service.activate()
  let closing
  try {
    await entered
    let closed = false
    closing = Promise.resolve(stop()).then(() => {closed = true})
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(closed, false, 'closing must await the refresh instead of only clearing its interval')
  } finally {
    release()
    await (closing ?? stop())
  }
  const completedReads = reads
  const after = await service.store.read()
  await service.tick()
  assert.equal(reads, completedReads)
  assert.deepEqual(await service.store.read(), after)
})

test('forgetRun preserves a dismissed run with live worktrees or dependent history', async (t) => {
  const {service} = await fixture(t)
  const started = await service.start({sourceSessionId: sourceId, question, mode: 'trial', slots,
    testCommand: 'npm test', startFrom: 'latest-completed'})
  const live = await service.get(started.id)
  // A run that is still working cannot be forgotten.
  assert.ok(['preparing', 'waiting_source', 'running'].includes(live.phase), live.phase)
  await assert.rejects(() => service.forgetRun(live.id), (error) => badState(error))

  await service.dismiss(live.id)
  await assert.rejects(() => service.forgetRun(live.id), /工作台管理的目录/)
  assert.ok((await service.store.read()).runs.some(item => item.id === live.id))

  await service.store.update(db => {
    for (const route of db.runs.find(run => run.id === live.id).routes) {
      route.cleanedAt = new Date().toISOString()
      route.quarantinePath = join(route.repoRoot, '.missing-recycle-path')
    }
  })
  await assert.rejects(() => service.forgetRun(live.id), /清理工作树.*恢复.*永久删除/)

  const draft = await service.start({sourceSessionId: sourceId, question: '', nativeWorkbench: true})
  await service.cancel(draft.id)
  await service.store.update(db => { db.runs.find(run => run.id === live.id).parentRunId = draft.id })
  await assert.rejects(() => service.forgetRun(draft.id), /后续会话或恢复记录引用/)
})

test('forgetRun waits for native conversations to settle and keeps the sessions', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const started = await service.openStandalone({cwd, layout: 'dual', clientRequestId: 'forget-chat', nativeWorkbench: true,
    requireGitChoice: true, chatOnly: true})
  const live = await service.get(started.id)
  const sessionId = live.routes[0].sessionId
  begin(fake.session(sessionId), 'Use the native input')
  await service.dismiss(live.id)
  await assert.rejects(() => service.forgetRun(live.id), /会话或子任务正在运行/)
  end(fake.session(sessionId), 'Done')
  await service.forgetRun(live.id)
  await assert.rejects(() => service.get(live.id), (error) => error.code === 'not-found')
  assert.ok((await fake.native.readOwnEvents(sessionId)).some(event => event.type === 'turn/end'))
  await assert.rejects(() => service.forgetRun('missing-run'), (error) => error.code === 'not-found')
})

test('forgetRun still sees a managed worktree after the native session changes directory', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({cwd, layout: 'dual', clientRequestId: 'forget-moved', nativeWorkbench: true,
    requireGitChoice: true})
  const run = await service.get(opened.id)
  const route = run.routes[1]
  const previous = route.repoRoot
  const session = fake.session(route.sessionId)
  session.cwd = cwd
  append(session, 'working-directory/change', {cwd})
  const moved = (await service.get(run.id)).routes[1]
  assert.equal(moved.cwd, previous)
  assert.deepEqual(moved.observedWorkspace, {cwd, repoRoot: cwd})
  assert.equal(moved.allocatedWorktree.path, previous)
  await service.dismiss(run.id)
  await assert.rejects(() => service.forgetRun(run.id), /工作台管理的目录/)
})

test('dissolving a combination preserves sessions, local files, and Git branches and transfers its managed trees', async t => {
  const {cwd, fake, git, options, service} = await fixture(t)
  const {archived, changes} = nativeGroupArchive(service, fake)
  const opened = await service.openStandalone({cwd, layout: 'triple', clientRequestId: 'dissolve-owned-worktrees',
    nativeWorkbench: true, requireGitChoice: true})
  const run = await service.get(opened.id)
  const [dirty, legacy] = run.routes
  await service.setWorkbenchWindowAttached(run.id, legacy.id, false)
  const choice = (await service.previewProjectCleanup(cwd)).items.find(item => item.routeId === legacy.id)
  assert.equal(choice.canRemove, true, choice.reason)
  await service.cleanupProjectWorktrees(cwd, [choice])
  assert.equal(fake.session(legacy.sessionId).archived, true)

  const changedPath = join(dirty.cwd, 'local-only.txt')
  await writeFile(changedPath, 'uncommitted content\n')
  const conversation = fake.session(dirty.sessionId)
  begin(conversation, 'Keep this finished conversation')
  end(conversation, 'Finished')
  await service.get(run.id)
  await service.setWorkbenchArchived(run.id, true)
  const groupArchive = [...archived]
  const nativeChanges = changes.length
  const worktreesBefore = git('worktree', 'list', '--porcelain')
  const branchesBefore = git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')

  assert.deepEqual(await service.dissolveWorkbench(run.id), {dissolved: true})
  assert.equal(changes.length, nativeChanges)
  assert.deepEqual([...archived], groupArchive)
  assert.equal(fake.session(legacy.sessionId).archived, true)
  assert.equal(git('worktree', 'list', '--porcelain'), worktreesBefore)
  assert.equal(git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'), branchesBefore)
  assert.equal(await readFile(changedPath, 'utf8'), 'uncommitted content\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.ok((await fake.native.readOwnEvents(dirty.sessionId)).some(event => event.type === 'turn/end'))
  assert.deepEqual(await service.workbenches(cwd, undefined, false, 'all'), [])

  const restarted = new ComparisonService(service.ctx, options)
  await assert.rejects(restarted.get(run.id), {code: 'not-found'})
  const preview = (await restarted.previewDirectProjectCleanup(cwd)).items
  const retained = preview.find(item => item.routeId === dirty.id)
  assert.equal(retained.path, dirty.cwd)
  assert.equal(retained.dirty, true)
  assert.equal(retained.canRemove, false)
  const recycled = preview.find(item => item.routeId === legacy.id)
  assert.equal(recycled.state, 'recycled')
  assert.equal(recycled.canRestore, true, recycled.reason)
  await assert.rejects(restarted.sessionRemovalImpact(legacy.sessionId), /项目的「清理工作树」/)
  const {recoveryKey} = await restarted.previewNativeWorktreeRecovery(legacy.sessionId)
  assert.ok(recoveryKey)
  await restarted.restoreNativeWorktree(legacy.sessionId, recoveryKey)
  assert.equal(fake.session(legacy.sessionId).archived, false)
  assert.deepEqual([...archived], groupArchive, 'restoring the recycled directory leaves the other chats archived')
  assert.equal(await readFile(join(legacy.cwd, 'README.md'), 'utf8'), 'common original\n')
})

test('dissolving a combination respects busy sessions and the current continuation', async t => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({cwd, layout: 'dual', clientRequestId: 'dissolve-busy',
    nativeWorkbench: true, requireGitChoice: true, chatOnly: true})
  const run = await service.get(opened.id)
  const route = run.routes[0]
  const session = fake.session(route.sessionId)
  session.model = modelA
  begin(session, 'Running now')
  await assert.rejects(service.dissolveWorkbench(run.id), /会话或子任务正在运行/)
  end(session, 'Finished native turn')

  const result = await completePlan(service, fake, run.id, route, 'dissolve-active-choice', 'Keep my choice')
  await service.select(run.id, route.id, result.id)
  await assert.rejects(service.dissolveWorkbench(run.id), /已采纳/)
  assert.equal((await service.get(run.id)).selection.sessionId, route.sessionId)
  await service.unselect(run.id)
  assert.deepEqual(await service.dissolveWorkbench(run.id), {dissolved: true})
  assert.equal((await fake.native.readOwnEvents(route.sessionId)).filter(event => event.type === 'turn/end').length, 2)
})

test('dissolving a combination keeps unverified old worktrees discoverable and ignores borrowed directories', async t => {
  const {root, cwd, fake, git, service} = await fixture(t)
  const run = await service.get((await service.openStandalone({cwd, layout: 'dual', clientRequestId: 'dissolve-unverified',
    nativeWorkbench: true, requireGitChoice: true, chatOnly: true})).id)
  const route = run.routes[0]
  const unknown = join(root, 'old-unverified')
  const borrowed = join(root, 'borrowed')
  await mkdir(unknown)
  await writeFile(join(unknown, 'keep.txt'), 'unknown ownership\n')
  git('worktree', 'add', '-qb', 'borrowed', borrowed)
  await service.store.update(state => {
    const saved = state.runs.find(item => item.id === run.id).routes[0]
    saved.previousManagedWorktrees = [unknown]
    saved.priorAttempts = [{sessionId: route.sessionId, cwd: borrowed, workspace: {mode: 'existing', path: borrowed}}]
  })
  await assert.rejects(service.dissolveWorkbench(run.id), error => error.code === 'bad-state' && error.message.includes(unknown))
  assert.equal(await readFile(join(unknown, 'keep.txt'), 'utf8'), 'unknown ownership\n')
  assert.equal((await service.get(run.id)).routes[0].previousManagedWorktrees[0], unknown)
  assert.ok((await service.previewDirectCleanup(run.id)).items.some(item => item.path === unknown))

  await rm(unknown, {recursive: true})
  assert.deepEqual(await service.dissolveWorkbench(run.id), {dissolved: true})
  assert.ok(fake.sessions.has(route.sessionId))
  assert.equal(await readFile(join(borrowed, 'README.md'), 'utf8'), 'common original\n')
  assert.ok(!(await service.previewDirectProjectCleanup(cwd)).items.some(item => item.path === borrowed))
})

test('agent start with the default "ask" layout waits for confirmLayout before creating anything', async (t) => {
  const { fake, service } = await fixture(t)
  const preset = { id: 'external', name: '双外援', mode: 'plan', slots }
  await service.saveSettings({ ...await service.settings(), taskPresetId: preset.id, presets: [preset], agentAutoLayout: 'ask' })
  const source = fake.source
  begin(source, '请外援')
  toolCall(source, 'ask-open')
  const trigger = { kind: 'tool', key: 'ask-ack', callId: 'ask-open' }
  const input = { nativeWorkbench: true, sourceSessionId: sourceId, question }
  const pending = await service.start(input, trigger)
  // Parked before any heavy node: no context, no sessions, no worktree touched.
  assert.equal(pending.phase, 'waiting_layout')
  assert.equal(pending.waitingLayout, true)
  assert.equal(fake.createAttempts.length, 0)
  assert.equal(pending.sourceAtSeq, undefined)
  toolResult(source, trigger.callId, JSON.stringify({ runId: pending.id }))
  end(source, 'The workbench will open after you confirm.')
  await service.tick()
  // Still waiting for the user even after the source turn settles.
  assert.equal((await service.get(pending.id)).phase, 'waiting_layout')
  await assert.rejects(() => service.retry(pending.id, pending.routes[1].id), /先确认窗口布局/)
  assert.equal(fake.createAttempts.length, 0)

  const confirmed = await service.confirmLayout(pending.id, 'quad')
  assert.notEqual(confirmed.phase, 'waiting_layout')
  assert.equal(confirmed.layout, 'quad')
  assert.equal(confirmed.routes.length, 4)
  await service.tick()
  const advanced = await service.get(pending.id)
  assert.notEqual(advanced.sourceAtSeq, undefined)
  // A second confirm is refused (no longer waiting).
  await assert.rejects(() => service.confirmLayout(pending.id, 'dual'), (error) => error.code === 'bad-state')
})

test('the five-window layout keeps four assistants and cancellation cannot affect a confirmed request', async t => {
  const {fake, service} = await fixture(t)
  await service.saveSettings({...await service.settings(), taskWindowCount: 5, agentAutoLayout: 'ask'})
  begin(fake.source, 'Five windows')
  toolCall(fake.source, 'five')
  const input = {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId, question: '', mode: 'plan'}
  const trigger = {kind: 'tool', key: 'five', callId: 'five'}
  const pending = await service.start(input, trigger)
  assert.equal(pending.pendingLayout, 'five')
  assert.equal(pending.mode, 'plan')
  await service.cancelLayout(pending.id)
  assert.equal((await service.cancelLayout(pending.id)).phase, 'cancelled')
  await assert.rejects(service.confirmLayout(pending.id, 'five'), badState)
  assert.equal(fake.createAttempts.length, 0)
  const next = await service.start(input, {...trigger, key: 'new-five'})
  const confirmed = await service.confirmLayout(next.id, next.pendingLayout, 'trial')
  assert.equal(confirmed.mode, 'trial')
  await assert.rejects(service.cancelLayout(next.id), badState)
  assert.equal(confirmed.layout, 'hexa')
  assert.equal(confirmed.routes.length, 5)
  assert.equal(confirmed.routes[0].sessionId, sourceId)
  await service.saveSettings({...await service.settings(), taskWindowCount: 2, agentAutoLayout: 'direct'})
  const remembered = await service.start(input, {...trigger, key: 'remembered-five'})
  assert.equal(remembered.routes.length, 5)
  assert.equal(remembered.layout, 'hexa')
  await service.get(remembered.id)
})

test('legacy Agent layout keeps direct launch and an explicit tool count applies to this run only', async (t) => {
  const {fake, service} = await fixture(t)
  await service.saveSettings({...await service.settings(), taskWindowCount: 3, agentAutoLayout: 'hexa'})
  assert.equal((await service.settings()).agentAutoLayout, 'direct')
  begin(fake.source, '请外援')
  toolCall(fake.source, 'fixed-layout')
  const input = {nativeWorkbench: true, sourceSessionId: sourceId, question: ''}
  const trigger = {kind: 'tool', key: 'fixed-layout', callId: 'fixed-layout'}
  for (const windowCount of [1, 7, '6', 3.5]) {
    await assert.rejects(service.start({...input, windowCount}, trigger), {code: 'bad-request'})
  }
  const pending = await service.start({...input, windowCount: 6}, trigger)
  assert.equal(pending.phase, 'waiting_source')
  assert.equal(pending.layout, 'hexa')
  assert.equal(pending.routes.length, 6)
  assert.equal(pending.routes[0].sessionId, sourceId)
  toolResult(fake.source, 'fixed-layout', JSON.stringify({runId: pending.id}))
  end(fake.source, 'Opening the workbench.')
  await service.tick()
  assert.deepEqual(fake.createAttempts.map(attempt => attempt.layoutManaged), Array(5).fill(undefined))
  assert.equal((await settledStart(service, {...input, clientRequestId: 'manual-after-tool'})).routes.length, 3)
})

test('task window counts follow the default preset, confirmed user changes and explicit tool requests', async t => {
  const {fake, service, options} = await fixture(t)
  const preset = {id: 'default', name: '常用三窗', mode: 'plan', slots}
  const pair = {id: 'pair', name: '双窗', mode: 'plan', slots: slots.slice(0, 1)}
  await service.saveSettings({...await service.settings(), presets: [preset, pair], taskPresetId: preset.id, agentAutoLayout: 'ask'})
  const input = {nativeWorkbench: true, sourceSessionId: sourceId, startFrom: 'latest-completed', question: ''}
  const first = await settledStart(service, {...input, clientRequestId: 'first-use'})
  assert.equal(first.routes.length, 3)
  assert.equal(first.routes[0].sessionId, sourceId)
  assert.equal(first.routes[1].title, slots[0].title)
  await service.resizeWorkbench(first.id, 'quad', first.routes.map(route => route.id), [])
  const expanded = await service.get(first.id)
  const windowIds = expanded.routes.map(route => route.id)
  await assert.rejects(service.resizeWorkbench(first.id, 'single', windowIds, windowIds.slice(0, -1)), {code: 'bad-state'})
  const mainlineOnly = await service.resizeWorkbench(first.id, 'single', windowIds, windowIds.slice(1))
  assert.equal(mainlineOnly.layout, 'single')
  assert.deepEqual(mainlineOnly.routes.filter(route => !route.detachedAt).map(route => route.sessionId), [sourceId])
  const restarted = new ComparisonService({}, options)
  assert.equal((await settledStart(restarted, {...input, clientRequestId: 'reopen-remembered'})).routes.length, 4)

  begin(fake.source, '这次开五个窗口')
  toolCall(fake.source, 'model-count')
  const trigger = {kind: 'tool', callId: 'model-count'}
  const named = await restarted.start({...input, presetId: pair.id}, {...trigger, key: 'named-preset'})
  assert.equal(named.pendingLayout, 'dual')
  await restarted.cancelLayout(named.id)
  const proposed = await restarted.start({...input, windowCount: 5, presetId: pair.id}, {...trigger, key: 'model-five'})
  assert.equal(proposed.pendingLayout, 'five')
  assert.equal(proposed.routes.length, 5)
  await restarted.cancelLayout(proposed.id)
  const remembered = await restarted.start(input, {...trigger, key: 'after-cancel'})
  assert.equal(remembered.pendingLayout, 'quad')
  const confirmed = await restarted.confirmLayout(remembered.id, 'hexa')
  assert.equal(confirmed.routes.length, 6)
  await restarted.saveSettings({...await restarted.settings(), agentAutoLayout: 'direct'})
  const direct = await restarted.start({...input, windowCount: 2}, {...trigger, key: 'direct-two'})
  assert.equal(direct.phase, 'waiting_source')
  assert.equal(direct.routes.length, 2)
  assert.equal((await settledStart(restarted, {...input, clientRequestId: 'after-direct'})).routes.length, 6)
})

test('one completed window can merge independently, then all remaining branches can merge together', async t => {
  const {cwd, service, fake, git} = await fixture(t)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  await service.saveSettings({...await service.settings(), taskWindowCount: 4})
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'separate-then-all'})
  const [a, b, c] = run.routes.slice(1)
  async function commit(route, name) {
    await writeFile(join(route.cwd, name), name)
    git('-C', route.cwd, 'add', '--', name)
    git('-C', route.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', name)
  }
  async function merge(ids) {
    const preview = await service.previewIntegration(run.id, ids)
    assert.equal(preview.canApply, true, JSON.stringify(preview))
    const applied = await service.applyIntegration(run.id, preview.fingerprint, ids)
    assert.equal(applied.applied, true, applied.error)
    assert.deepEqual(applied.receipt.sources.map(source => source.routeId), ids)
  }
  await commit(a, 'first.txt')
  await commit(b, 'second.txt')
  await commit(c, 'third.txt')
  begin(fake.session(b.sessionId), 'Still working in another worktree')
  await merge([a.id])
  assert.equal(git('ls-files', 'second.txt', 'third.txt'), '')
  end(fake.session(b.sessionId), 'Finished')
  const status = await service.gitStatus(run.id)
  assert.equal(status[a.sessionId].includedInTarget, true)
  assert.equal(status[b.sessionId].includedInTarget, false)
  assert.equal(status[c.sessionId].includedInTarget, false)
  const scopedStatus = await service.gitStatus(run.id, a.id)
  assert.deepEqual(new Set(scopedStatus.sessionIds), new Set([a.sessionId, sourceId]))
  assert.deepEqual(scopedStatus.sessions, {[a.sessionId]: status[a.sessionId], [sourceId]: status[sourceId]})
  const chooserStatus = await service.gitStatus(run.id, a.id, false, false)
  assert.deepEqual(chooserStatus.sessions, {[a.sessionId]: status[a.sessionId]})
  assert.deepEqual(chooserStatus.sessionIds, [a.sessionId])
  assert.equal(scopedStatus.source.attempt, a.attempt)
  assert.deepEqual(scopedStatus.target, run.mergeTarget)
  await assert.rejects(service.gitStatus(run.id, 'unknown-window'), {code: 'bad-state'})
  await merge([b.id, c.id])
  assert.equal(git('ls-files', 'first.txt', 'second.txt', 'third.txt'), 'first.txt\nsecond.txt\nthird.txt')
  await commit(a, 'followup.txt')
  assert.equal((await service.gitStatus(run.id))[a.sessionId].includedInTarget, false)
  await merge([a.id])
  assert.equal(git('ls-files', 'followup.txt'), 'followup.txt')
  assert.equal((await service.get(run.id)).selection, undefined)
})

test('DSH cleans only the unchanged worktrees from the confirmed integration', async t => {
  const {cwd, service: shared, options, fake, git} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  await service.saveSettings({...await service.settings(), taskWindowCount: 5})
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'cleanup-confirmed-integration'})
  const [removed, included, advanced, untouched] = run.routes.slice(1)
  async function commit(route, filename) {
    await writeFile(join(route.cwd, filename), filename + '\n')
    git('-C', route.cwd, 'add', '--', filename)
    git('-C', route.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', filename)
    return git('-C', route.cwd, 'rev-parse', 'HEAD')
  }
  await commit(removed, 'first.txt')
  await commit(included, 'already-in-first.txt')
  git('-C', removed.cwd, '-c', 'commit.gpgSign=false', 'merge', '-q', '--no-ff', '-m', 'Include another window', included.branch)
  const originalCommit = git('-C', removed.cwd, 'rev-parse', 'HEAD')
  await commit(advanced, 'second.txt')
  await commit(untouched, 'unselected.txt')
  const routeIds = [removed.id, included.id, advanced.id]
  const preview = await service.previewIntegration(run.id, routeIds)
  assert.equal(preview.canApply, true, preview.reason ?? preview.steps[0]?.reason)
  assert.deepEqual(preview.steps.map(step => step.status), ['clean', 'included', 'clean'])
  const applied = await service.applyIntegration(run.id, preview.fingerprint, routeIds)
  assert.equal(applied.applied, true, applied.error)
  assert.equal(await readFile(join(removed.cwd, 'first.txt'), 'utf8'), 'first.txt\n')
  const advancedCommit = await commit(advanced, 'new.txt')
  await assert.rejects(shared.cleanupAfterIntegration(run.id, applied.receipt.id), {code: 'bad-state'})

  const cleaned = await service.cleanupAfterIntegration(run.id, applied.receipt.id)
  assert.deepEqual(cleaned.removed, [removed.id])
  assert.deepEqual(cleaned.kept.map(item => item.routeId), [included.id, advanced.id])
  assert.match(cleaned.kept[0].reason, /已由其他所选窗口带入/)
  assert.match(cleaned.kept[1].reason, /分支已有变化/)
  assert.deepEqual(await service.cleanupAfterIntegration(run.id, applied.receipt.id), cleaned)
  await assert.rejects(readFile(join(removed.cwd, 'first.txt')), {code: 'ENOENT'})
  assert.equal(git('rev-parse', 'refs/heads/' + removed.branch), originalCommit)
  assert.equal(git('rev-parse', 'refs/heads/' + advanced.branch), advancedCommit)
  assert.equal(await readFile(join(cwd, 'first.txt'), 'utf8'), 'first.txt\n')
  assert.equal(await readFile(join(cwd, 'second.txt'), 'utf8'), 'second.txt\n')
  assert.equal(await readFile(join(included.cwd, 'already-in-first.txt'), 'utf8'), 'already-in-first.txt\n')
  assert.equal(await readFile(join(advanced.cwd, 'new.txt'), 'utf8'), 'new.txt\n')
  assert.equal(await readFile(join(untouched.cwd, 'unselected.txt'), 'utf8'), 'unselected.txt\n')
  assert.ok(!fake.session(removed.sessionId).archived)
  assert.ok(!fake.session(advanced.sessionId).archived)
  assert.ok(!fake.session(untouched.sessionId).archived)
  assert.ok((await service.get(run.id)).routes.find(route => route.id === removed.id).releasedWorktree)
  await assert.rejects(lstat(removed.cwd), {code: 'ENOENT'})
  await service.resumeReleasedWorktree(run.id, removed.id)
  assert.equal(await readFile(join(removed.cwd, 'first.txt'), 'utf8'), 'first.txt\n')
})

test('integrates and verifies checked-out branches whose names also identify tags', async t => {
  const {cwd, git, service, run, route} = await integrationFixture(t, 'integrate-with-matching-tags')
  const originalHead = git('rev-parse', 'refs/heads/main')
  git('tag', route.branch, originalHead)
  git('tag', 'main', originalHead)

  const preview = await service.previewIntegration(run.id, [route.id])
  assert.equal(preview.canApply, true, preview.reason ?? preview.steps[0]?.reason)
  assert.equal(preview.steps[0]?.branch, route.branch)
  const applied = await service.applyIntegration(run.id, preview.fingerprint, [route.id])

  assert.equal(applied.applied, true, applied.error)
  assert.equal(applied.receipt.targetChanged, false)
  assert.equal(applied.receipt.verification.version.head, git('rev-parse', 'refs/heads/main'))
  assert.equal(git('rev-parse', 'refs/tags/main'), originalHead)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'candidate change\n')
})

test('DSH integration preview and apply refresh selected windows independently of an unrelated running window', async t => {
  const {cwd, fake, service: shared, git, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  await service.saveSettings({...await service.settings(), taskWindowCount: 3})
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'preview-selected-dsh-windows'})
  const [selected, other] = run.routes.slice(1)
  await writeFile(join(selected.cwd, 'README.md'), 'selected changes\n')
  git('-C', selected.cwd, 'commit', '-qam', 'Selected changes')
  const otherSession = fake.session(other.sessionId)
  begin(otherSession, 'Work in another window', 'other-native-message')
  otherSession.events.at(-1).surfaceOp = 'append'
  assert.equal((await service.get(run.id)).phase, 'running')

  const observe = fake.native.observe
  const observed = new Set()
  t.mock.method(fake.native, 'observe', async (sessionId) => {
    observed.add(sessionId)
    return observe(sessionId)
  })
  const preview = await service.previewIntegration(run.id, [selected.id])

  assert.equal(preview.canApply, true, preview.reason ?? preview.steps[0]?.reason)
  assert.deepEqual(observed, new Set([selected.sessionId, sourceId]))
  assert.equal((await service.store.readRunMetadata(run.id)).phase, 'running')

  const selectedSession = fake.session(selected.sessionId)
  begin(selectedSession, 'New task in the selected window', 'selected-native-message')
  selectedSession.events.at(-1).surfaceOp = 'append'
  const changed = await service.previewIntegration(run.id, [selected.id])
  assert.equal(changed.canApply, false)
  assert.match(changed.reason, /仍在运行/)
  assert.equal((await service.store.readRunMetadata(run.id)).routes.find(route => route.id === selected.id).phase, 'running')

  await assert.rejects(service.applyIntegration(run.id, preview.fingerprint, [selected.id]), /仍在运行/)
  end(selectedSession, 'Selected window finished')
  observed.clear()
  const references = t.mock.method(fake.native, 'readSessionReferences')
  const applied = await service.applyIntegration(run.id, preview.fingerprint, [selected.id])
  assert.equal(applied.applied, true, applied.error)
  assert.equal(references.mock.callCount(), 1, 'only the final Git write audit needs all target session references')
  assert.deepEqual(observed, new Set([selected.sessionId, sourceId]))
  assert.equal((await service.store.readRunMetadata(run.id)).phase, 'running')
})

test('window integration requires an explicit selection and an idle original target at apply time', async (t) => {
  const {cwd, fake, service, git, options} = await fixture(t)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  await service.saveSettings({...await service.settings(), taskWindowCount: 3})
  const targetTest = (callId, workdir = cwd) => recordMergeTest(fake.source, cwd, callId, {workdir})
  await targetTest('before-merge')
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'window-integration', testCommand: 'npm test'})
  const [route, second] = run.routes.slice(1)
  const targetHead = git('rev-parse', 'HEAD')
  assert.equal((await service.previewIntegration(run.id, [])).canApply, false)
  assert.equal((await service.previewIntegration(run.id, [route.id, 'unknown'])).canApply, false)

  await writeFile(join(route.cwd, 'README.md'), 'candidate change\n')
  git('-C', route.cwd, 'add', 'README.md')
  git('-C', route.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Candidate implementation')
  await writeFile(join(second.cwd, 'notes.txt'), 'Second window\n')
  git('-C', second.cwd, 'add', 'notes.txt')
  git('-C', second.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Independent documentation')
  const ids = [route.id, second.id]
  const preview = await service.previewIntegration(run.id, ids)
  assert.equal(preview.canApply, true, preview.reason)
  assert.equal(preview.target.branch, 'main')

  begin(fake.source, 'Keep working in the target directory')
  await assert.rejects(() => service.applyIntegration(run.id, preview.fingerprint, ids), /正在运行|仍有任务在运行/)
  end(fake.source, 'Done')
  git('switch', '-qc', 'release')
  await assert.rejects(() => service.applyIntegration(run.id, preview.fingerprint, ids), /切回目标分支/)
  assert.equal(git('rev-parse', 'HEAD'), targetHead)
  git('switch', '-q', 'main')

  const update = service.store.update.bind(service.store)
  let interrupt = 'intent'
  service.store.update = change => update(db => {
    const output = change(db)
    const saved = db.runs.find(item => item.id === run.id)
    if (interrupt === 'intent' && saved.integrationIntents?.length) throw new Error('intent write failed')
    if (interrupt === 'receipt' && saved.integrations?.length) throw new Error('lost after Git fast-forward')
    return output
  })
  const refused = await service.applyIntegration(run.id, preview.fingerprint, ids)
  assert.equal(refused.applied, false)
  assert.equal(git('rev-parse', 'HEAD'), targetHead)
  interrupt = 'receipt'
  await assert.rejects(() => service.applyIntegration(run.id, preview.fingerprint, ids), /lost after Git/)
  const pending = (await service.store.read()).runs.find(item => item.id === run.id)
  assert.equal(pending.integrations, undefined)
  assert.equal(pending.integrationIntents[0].target.head, git('rev-parse', 'HEAD'))
  service.store.update = update
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'candidate change\n')
  assert.equal(await readFile(join(cwd, 'notes.txt'), 'utf8'), 'Second window\n')
  assert.equal(git('status', '--porcelain'), '')

  const restarted = new ComparisonService({}, options)
  const receipt = async () => (await restarted.get(run.id)).integrations[0]
  const restored = await receipt()
  const replay = await restarted.applyIntegration(run.id, preview.fingerprint, ids)
  assert.equal(replay.applied, true)
  assert.equal(replay.receipt.id, restored.id)
  assert.deepEqual(replay.steps.map(step => step.ref), ids)
  const state = await restarted.get(run.id)
  assert.equal(state.integrations.length, 1)
  assert.equal(state.integrationIntents, undefined)
  await assert.rejects(() => restarted.applyIntegration(run.id, preview.fingerprint, [...ids].reverse()), /所选窗口/)
  assert.equal(restored.target.branch, 'main')
  assert.equal(restored.target.head, git('rev-parse', 'HEAD'))
  assert.equal(restored.targetSessionId, sourceId)
  assert.deepEqual(restored.sources.map(source => source.routeId), ids)
  assert.equal(restored.verification.status, 'pending', 'a test run before the integration does not verify the new commit')
  assert.equal(restored.verification.version.head, restored.target.head)
  await targetTest('wrong-worktree', route.cwd)
  assert.equal((await receipt()).verification.status, 'pending')
  git('switch', '-qc', 'same-commit-other-branch')
  await targetTest('wrong-branch')
  const changed = await receipt()
  assert.equal(changed.targetChanged, true)
  assert.equal(changed.verification.status, 'pending')
  const stableChangedRun = await restarted.get(run.id)
  assert.equal((await restarted.get(run.id)).updatedAt, stableChangedRun.updatedAt,
    'refreshing an unchanged receipt does not rewrite omitted optional fields')
  git('switch', '-q', 'main')
  assert.equal((await receipt()).verification.status, 'pending', 'returning to the recorded branch cannot credit a test run on another branch')
  await targetTest('verified-target')
  const passed = await receipt()
  assert.equal(passed.verification.status, 'passed')
  assert.equal(passed.verification.evidence.provenance.sessionId, sourceId)

  const readIntegrationTargetVersion = restarted.readIntegrationTargetVersion.bind(restarted)
  const pollReceipt = async () => (await restarted.get(run.id, true, true, false, 'workbench')).integrations[0]
  let fullCheckoutChecks = 0
  restarted.readIntegrationTargetVersion = target => {
    fullCheckoutChecks++
    return readIntegrationTargetVersion(target)
  }
  assert.equal((await pollReceipt()).targetChanged, false)
  assert.equal((await pollReceipt()).targetChanged, false)
  assert.equal(fullCheckoutChecks, 0, 'clean idle reads skip the repository-wide content fingerprint')
  const continuation = (await restarted.store.readMetadata()).continuations[run.taskId]
  await restarted.store.update(db => {
    db.continuations[run.taskId] = {sessionId: sourceId, runId: run.id, routeId: 'mainline'}
  }, false, false)
  try {
    await restarted.tick()
    assert.equal(fullCheckoutChecks, 0, 'background refresh for a continued workbench also skips the full fingerprint')
  } finally {
    await restarted.store.update(db => {
      if (continuation) db.continuations[run.taskId] = continuation
      else delete db.continuations[run.taskId]
    }, false, false)
  }

  git('update-index', '--assume-unchanged', '--', 'README.md')
  await writeFile(join(cwd, 'README.md'), 'changed behind the index\n')
  assert.equal(git('status', '--porcelain'), '')
  assert.equal((await pollReceipt()).targetChanged, true, 'hidden index entries force an exact check')
  assert.equal(fullCheckoutChecks, 1)
  git('update-index', '--no-assume-unchanged', '--', 'README.md')
  git('restore', '--', 'README.md')
  assert.equal((await receipt()).targetChanged, false)

  const readme = await readFile(join(cwd, 'README.md'), 'utf8')
  const lfReadme = readme.replaceAll('\r\n', '\n')
  const differentReadme = readme === lfReadme ? lfReadme.replaceAll('\n', '\r\n') : lfReadme
  const originalAutocrlf = git('config', '--default', 'false', '--get', 'core.autocrlf')
  git('config', 'core.autocrlf', 'true')
  const useGitEquivalentBytes = async () => {
    await writeFile(join(cwd, 'README.md'), differentReadme)
    git('add', '--renormalize', '--', 'README.md')
    assert.equal(git('status', '--porcelain'), '')
  }
  await useGitEquivalentBytes()
  assert.equal((await receipt()).targetChanged, true, 'an explicit read always verifies the exact checkout')
  await writeFile(join(cwd, 'README.md'), readme)
  assert.equal((await pollReceipt()).targetChanged, false)

  await useGitEquivalentBytes()
  restarted.integrationVersionChecks.get(run.id).at = 0
  assert.equal((await pollReceipt()).targetChanged, true, 'an expired check catches Git-normalized byte changes')
  await writeFile(join(cwd, 'README.md'), readme)
  assert.equal((await pollReceipt()).targetChanged, false)

  await useGitEquivalentBytes()
  await targetTest('wrong-raw-checkout')
  const withDifferentBytes = await pollReceipt()
  assert.equal(withDifferentBytes.targetChanged, true, 'the post-test check detects a Git-normalized checkout change immediately')
  assert.equal(withDifferentBytes.verification.evidence.provenance.callSeq, passed.verification.evidence.provenance.callSeq,
    'a Git-clean checkout with different raw bytes cannot replace the previously verified result')
  git('config', 'core.autocrlf', originalAutocrlf)
  await writeFile(join(cwd, 'README.md'), readme)
  assert.equal((await receipt()).targetChanged, false)

  await service.store.update(db => {
    const saved = db.runs.find(item => item.id === run.id).integrations[0]
    delete saved.verification
    delete saved.targetSessionId
    saved.warning = '合入期间有未跟踪文件。'
  })
  const legacy = await receipt()
  assert.equal(legacy.id, restored.id)
  assert.equal(legacy.warning, '合入期间有未跟踪文件。')
  assert.equal(legacy.targetSessionId, sourceId)
  assert.equal(legacy.verification.status, 'pending', 'a legacy receipt needs a new verified test')
  await targetTest('verified-after-legacy-reopen')
  assert.equal((await receipt()).verification.status, 'passed')

  git('reset', '--hard', targetHead)
  const staleReplay = await restarted.applyIntegration(run.id, preview.fingerprint, ids)
  assert.equal(staleReplay.applied, false)
  assert.equal(git('rev-parse', 'HEAD'), targetHead, 'a lost-response retry must not undo an intentional rollback')
  const fresh = await restarted.previewIntegration(run.id, ids)
  assert.equal(fresh.canApply, true)
  assert.notEqual(fresh.fingerprint, preview.fingerprint)
  const reapplied = await restarted.applyIntegration(run.id, fresh.fingerprint, ids)
  assert.equal(reapplied.applied, true)
  assert.notEqual(reapplied.receipt.id, restored.id)
})


test('a fixed-directory workbench still lets a window switch its own worktree and branch', async (t) => {
  const {cwd, service, fake, git} = await fixture(t)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('restore', '--', 'README.md')
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'gitlaunch-switch'})
  assert.equal(run.gitLaunch, true, 'the project opened through Git setup')
  const route = run.routes[1]
  assert.equal(route.phase, 'idle')
  const borrowed = join(cwd, '..', 'switched-worktree')
  git('worktree', 'add', '-qb', 'codex/switched', borrowed)
  const changed = (await service.setWorktree(run.id, route.id, {mode: 'existing', path: borrowed})).routes.find(item => item.id === route.id)
  assert.equal(changed.cwd, borrowed, changed.error)
  assert.equal(changed.branch, 'codex/switched')
  assert.equal(changed.phase, 'idle')
  // The workspace's merge target (the project root) is untouched by a window's own switch.
  assert.equal((await service.get(run.id)).mergeTarget.cwd, await realpath(cwd))
})

test('a DSH window switches to an idle worktree from another workbench with its own conversation', async (t) => {
  const {cwd, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const open = async clientRequestId => {
    const started = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, cwd, layout: 'dual', clientRequestId})
    return service.get(started.id)
  }
  const current = await open('switch-current')
  const other = await open('switch-other')
  const source = current.routes[0]
  const target = other.routes[0]
  const sourceSession = fake.session(source.sessionId)
  const targetSession = fake.session(target.sessionId)
  sourceSession.model = modelA
  begin(sourceSession, 'Keep the current conversation')
  end(sourceSession, 'Current window reply')
  const sourceEvents = structuredClone(sourceSession.events)

  begin(targetSession, 'Work in the destination checkout')
  const choice = {mode: 'existing', path: target.repoRoot}
  const switchWorktree = () => service.setWorktree(current.id, source.id, choice)
  const existingSessions = fake.createAttempts.length
  await assert.rejects(switchWorktree(), {code: 'in-use'})
  const blocked = (await service.get(current.id)).routes[0]
  assert.equal(blocked.sessionId, source.sessionId)
  assert.equal(blocked.cwd, source.cwd)
  assert.equal(fake.createAttempts.length, existingSessions)

  end(targetSession, 'Other window reply')
  const targetEvents = structuredClone(targetSession.events)
  const switched = (await switchWorktree()).routes[0]
  assert.equal(switched.cwd, target.cwd)
  assert.equal(switched.branch, target.branch)
  assert.equal(switched.allocatedWorktree, undefined)
  assert.notEqual(switched.sessionId, source.sessionId)
  assert.deepEqual(fake.session(switched.sessionId).events, sourceEvents)
  assert.equal(sourceSession.cwd, source.cwd)
  assert.equal(targetSession.cwd, target.cwd)
  assert.deepEqual(targetSession.events, targetEvents)
  const owner = (await service.get(other.id)).routes[0]
  assert.equal(owner.sessionId, target.sessionId)
  assert.deepEqual(owner.allocatedWorktree, target.allocatedWorktree)
  assert.equal((await service.gitStatus(current.id))[switched.sessionId].shared, true)
  assert.equal((await service.gitStatus(other.id))[target.sessionId].shared, true)

  const result = await completePlan(service, fake, current.id, switched, 'after-shared-switch', 'Continued in the selected worktree')
  assert.deepEqual(result.replies, ['Continued in the selected worktree'])
  assert.equal(result.snapshot, undefined)
  assert.match(result.roundDiff.note, /共用工作目录/)
})

test('ordinary integration never authorizes a conversation continuation', async (t) => {
  const {service, fake, git} = await fixture(t)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('restore', '--', 'README.md')
  await service.saveSettings({...await service.settings(), taskWindowCount: 3})
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'diverged-continue'})
  const [adopted, other] = run.routes.slice(1)
  fake.session(adopted.sessionId).model = modelA
  const result = await completePlan(service, fake, run.id, adopted, 'diverged-reply', 'This reply should follow the code.')
  const selected = await service.select(run.id, adopted.id, result.id)
  // Both window branches add different files from the same base, so they diverge from the target yet merge cleanly.
  for (const [route, name] of [[adopted, 'adopted.txt'], [other, 'other.txt']]) {
    await writeFile(join(route.cwd, name), 'change in ' + route.title + '\n')
    git('-C', route.cwd, 'add', '--', name)
    git('-C', route.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'change ' + route.title)
  }
  const preview = await service.previewIntegration(run.id, [adopted.id, other.id])
  const applied = await service.applyIntegration(run.id, preview.fingerprint, [adopted.id, other.id])
  assert.equal(applied.applied, true, applied.error)
  assert.equal(applied.receipt.continuationSource, undefined)
  await assert.rejects(service.continueAfterIntegration(run.id, applied.receipt.id), {code: 'bad-state'})
  assert.deepEqual((await service.get(run.id)).selection, selected.run.selection)
  assert.equal(fake.createAttempts.some(input => input.mergeContinuation), false)
})

test('integration targets only independent checked-out branches and rejects a candidate supplied directly', async t => {
  const {root, cwd, service, git} = await fixture(t)
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('branch', 'release')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'triple',
    cwd, clientRequestId: 'independent-integration-target'})
  const [source, candidate] = (await service.get(opened.id)).routes.filter(route => route.allocatedWorktree?.linked?.ready)
  assert.ok(source && candidate)
  await writeFile(join(source.cwd, 'module.txt'), 'source contents\n')
  git('-C', source.cwd, 'add', '--', 'module.txt')
  git('-C', source.cwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Source work')
  const initial = git('rev-parse', 'HEAD')
  const candidateHead = git('-C', candidate.cwd, 'rev-parse', 'HEAD')
  const ids = [source.id]
  const preview = await service.previewIntegration(opened.id, ids)
  assert.equal(preview.canApply, true, preview.reason)
  assert.deepEqual(preview.targets, [{cwd, branch: 'main'}])
  const candidateTarget = {targetBranch: candidate.branch, targetCwd: candidate.repoRoot}
  const blocked = await service.previewIntegration(opened.id, ids, candidateTarget)
  assert.equal(blocked.canApply, false)
  assert.match(blocked.reason, /候选窗口/)
  await assert.rejects(service.applyIntegration(opened.id, preview.fingerprint, ids, candidateTarget), /候选窗口/)
  assert.equal(git('-C', candidate.cwd, 'rev-parse', 'HEAD'), candidateHead)
  const alternate = join(root, 'release-worktree')
  git('worktree', 'add', '-q', alternate, 'release')
  const alternateTarget = {targetBranch: 'release', targetCwd: alternate}
  const next = await service.previewIntegration(opened.id, ids, alternateTarget)
  assert.equal(next.canApply, true, next.reason)
  assert.ok(next.targets.some(target => target.branch === 'release' && target.cwd === alternate))
  assert.ok(!next.targets.some(target => target.branch === candidate.branch))
  assert.equal((await service.applyIntegration(opened.id, next.fingerprint, ids, alternateTarget)).applied, true)
  assert.equal(git('show', 'release:module.txt'), 'source contents')
  assert.equal(git('rev-parse', 'HEAD'), initial)
})

test('standalone single-window merge preserves the active conversation until the user explicitly continues', async t => {
  const {root, cwd, service, fake, git, options} = await fixture(t)
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  const alternate = join(root, 'release')
  git('worktree', 'add', '-qb', 'release', alternate)
  const run = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    cwd, clientRequestId: 'preview-without-selection'})
  const route = (await service.get(run.id)).routes[1]
  const ids = [route.id]
  const merge = {targetBranch: 'release', targetCwd: alternate}
  fake.session(route.sessionId).model = modelA
  await writeFile(join(route.cwd, 'change.txt'), 'source change\n')
  const dirty = await service.previewIntegration(run.id, ids, merge)
  assert.equal(dirty.canApply, false)
  assert.deepEqual(dirty.uncommitted, {cwd: route.cwd, files: ['change.txt'], truncated: false, sessionId: route.sessionId})
  assert(dirty.targets.some(target => target.cwd === alternate && target.branch === 'release'))
  assert(!dirty.targets.some(target => target.branch === route.branch))
  git('-C', route.cwd, 'add', '--', 'change.txt')
  git('-C', route.cwd, 'commit', '-qm', 'New result')
  const sourceHead = git('-C', route.cwd, 'rev-parse', 'HEAD')
  const result = await completePlan(service, fake, run.id, route, 'single-reply', 'Context to continue at the release checkout.')
  const initial = await service.get(run.id)
  const older = await service.previewIntegration(run.id, ids, merge, 'stale-result')
  assert.equal(older.canApply, false)
  assert.match(older.reason, /所选结果已变化/)
  const preview = await service.previewIntegration(run.id, ids, merge, result.id)
  assert.equal(preview.canApply, true, preview.reason ?? preview.steps[0]?.reason)
  assert.equal(preview.fastForward, true)
  assert.deepEqual(preview.steps[0].files, ['change.txt'])
  assert.deepEqual(preview.steps[0].commits, [{id: sourceHead, subject: 'New result'}])
  assert.deepEqual((await service.get(run.id)).selection, initial.selection)
  await assert.rejects(service.applyIntegration(run.id, preview.fingerprint, ids, merge), {code: 'stale-preview'})
  const applied = await service.applyIntegration(run.id, preview.fingerprint, ids, merge, result.id)
  assert.equal(applied.applied, true, applied.error)
  assert.equal(git('-C', alternate, 'rev-parse', 'HEAD'), sourceHead)
  assert.equal(git('rev-parse', 'HEAD'), preview.target.head)
  assert.equal(applied.receipt.continuationSource.sessionId, route.sessionId)
  assert.equal(applied.receipt.continuationSource.resultId, result.id)
  assert.deepEqual((await service.get(run.id)).selection, initial.selection)
  assert.equal(fake.createAttempts.some(input => input.mergeContinuation), false)
  const restarted = new ComparisonService({}, options)
  assert.equal((await restarted.previewMergeContinuation(run.id, applied.receipt.id)).head, sourceHead)
  const continued = await restarted.continueAfterIntegration(run.id, applied.receipt.id)
  assert.equal(continued.routeId, route.id)
  assert.equal(continued.run.selection.sessionId, continued.sessionId)
  assert.equal(fake.session(continued.sessionId).cwd, alternate)
  assert.equal((await restarted.continueAfterIntegration(run.id, applied.receipt.id)).sessionId, continued.sessionId)
  assert.equal((await restarted.applyIntegration(run.id, preview.fingerprint, ids, merge, result.id)).receipt.id, applied.receipt.id)
})

test('continues an adopted standalone window whose commits are already included, preserving Git until optional cleanup', async t => {
  const {cwd, service: shared, fake, git, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual', cwd,
    clientRequestId: 'continue-included-window'})
  const [source, other] = (await service.get(opened.id)).routes
  const head = git('rev-parse', 'HEAD')
  const targetReflog = git('reflog', 'show', '--format=%H', 'refs/heads/main')
  assert.equal(git('-C', source.cwd, 'rev-parse', 'HEAD'), head)
  fake.session(source.sessionId).model = modelA
  const result = await completePlan(service, fake, opened.id, source, 'reply-without-code', 'Keep this conversation without writing code.')
  const originalHistory = structuredClone(fake.session(source.sessionId).events)
  const ids = [source.id]
  assert.equal((await service.previewIntegration(opened.id, ids, undefined, undefined, true)).canApply, false)
  const selected = await service.select(opened.id, source.id, result.id)
  const ordinary = await service.previewIntegration(opened.id, ids)
  assert.equal(ordinary.canApply, false)
  assert.match(ordinary.steps[0].reason, /已包含/)
  const wrongTarget = await service.previewIntegration(opened.id, ids, {targetCwd: cwd, targetBranch: 'main'}, undefined, true)
  assert.equal(wrongTarget.canApply, false)
  assert.equal((await service.previewIntegration(opened.id, [source.id, other.id], undefined, undefined, true)).canApply, false)

  const preview = await service.previewIntegration(opened.id, ids, undefined, undefined, true)
  assert.equal(preview.canApply, true, preview.reason ?? preview.steps[0]?.reason)
  assert.deepEqual(preview.steps.map(({ref, status, files}) => ({ref, status, files})), [
    {ref: source.id, status: 'included', files: []},
  ])
  assert.equal(preview.target.head, head)
  await assert.rejects(service.applyIntegration(opened.id, preview.fingerprint, ids), {code: 'stale-preview'})

  const pendingFile = join(source.cwd, 'uncommitted.txt')
  await writeFile(pendingFile, 'keep this file\n')
  const dirty = await service.previewIntegration(opened.id, ids, undefined, undefined, true)
  assert.equal(dirty.canApply, false)
  assert.deepEqual(dirty.uncommitted?.files, ['uncommitted.txt'])
  const blocked = await service.applyIntegration(opened.id, preview.fingerprint, ids, undefined, undefined, true)
  assert.equal(blocked.applied, false)
  assert.equal(await readFile(pendingFile, 'utf8'), 'keep this file\n')
  assert.equal((await service.get(opened.id)).integrations, undefined)
  await rm(pendingFile)

  const alternative = (await service.previewIntegrationAlternatives(opened.id, source.id, head)).items.find(item => item.routeId === other.id)
  assert.equal(alternative.canRemove, true, alternative.reason)
  const items = [{routeId: other.id, fingerprint: alternative.fingerprint}]
  const applied = await service.applyIntegration(opened.id, preview.fingerprint, ids, undefined, undefined, true)
  assert.equal(applied.applied, true, applied.error)
  assert.deepEqual(applied.steps, [{ref: source.id, status: 'included'}])
  const receipt = applied.receipt
  assert.equal(receipt.before, head)
  assert.equal(receipt.after, head)
  assert.equal(receipt.continueInTarget, true)
  assert.equal(receipt.sources[0].included, true)
  assert.equal(receipt.decisionId, selected.run.selection.decisionId)
  assert.equal((await service.get(opened.id)).integrationIntents, undefined)
  await assert.rejects(service.cleanupIntegrationAlternatives(opened.id, receipt.id, items), {code: 'bad-state'})
  assert.match((await service.cleanupAfterIntegration(opened.id, receipt.id)).kept[0].reason, /先完成对话接续/)

  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const continued = await restarted.continueAfterIntegration(opened.id, receipt.id)
  assert.equal(continued.routeId, source.id)
  assert.equal(continued.run.selection.decisionId, selected.run.selection.decisionId)
  assert.equal(fake.session(continued.sessionId).cwd, cwd)
  assert.deepEqual(fake.session(continued.sessionId).events, originalHistory)
  const retried = await restarted.applyIntegration(opened.id, preview.fingerprint, ids, undefined, undefined, true)
  assert.equal(retried.receipt.id, receipt.id)
  assert.deepEqual(retried.steps, applied.steps)
  assert.ok((await lstat(source.cwd)).isDirectory(), 'the selected window is not cleaned up without an explicit request')
  assert.ok((await lstat(other.cwd)).isDirectory(), 'the alternative is not cleaned up without an explicit request')
  const resultCleanup = await restarted.cleanupIntegrationAlternatives(opened.id, receipt.id, items)
  assert.equal(resultCleanup.results[0].directoryRemoved, true, resultCleanup.results[0].reason)
  assert.equal(git('rev-parse', 'refs/heads/' + other.branch), head)
  assert.deepEqual(await restarted.cleanupAfterIntegration(opened.id, receipt.id), {removed: [source.id], kept: []})
  assert.equal(git('rev-parse', 'refs/heads/' + source.branch), head)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('reflog', 'show', '--format=%H', 'refs/heads/main'), targetReflog)
})

test('standalone merge and continuation can safely delete only the former worktree after the handoff', async t => {
  const {cwd, service: shared, fake, git, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual', cwd,
    clientRequestId: 'continue-then-clean-merged'})
  const [source, sibling] = (await service.get(opened.id)).routes
  fake.session(source.sessionId).model = modelA
  await writeFile(join(source.cwd, 'merge-once.txt'), 'preserved after cleanup\n')
  git('-C', source.cwd, 'add', '--', 'merge-once.txt')
  git('-C', source.cwd, 'commit', '-qm', 'Merge and continue')
  const sourceHead = git('-C', source.cwd, 'rev-parse', 'HEAD')
  const result = await completePlan(service, fake, opened.id, source, 'stay-or-clean-reply', 'Keep this original conversation.')
  const history = structuredClone(fake.session(source.sessionId).events)
  const preview = await service.previewIntegration(opened.id, [source.id], undefined, result.id)
  assert.equal(preview.canApply, true, preview.reason)
  const applied = await service.applyIntegration(opened.id, preview.fingerprint, [source.id], undefined, result.id)
  assert.equal(applied.applied, true, applied.error)
  const receipt = applied.receipt.id
  const early = await service.cleanupAfterIntegration(opened.id, receipt)
  assert.deepEqual(early.removed, [])
  assert.match(early.kept[0].reason, /先完成对话接续/)
  assert.ok((await lstat(source.cwd)).isDirectory())

  const continued = await service.continueAfterIntegration(opened.id, receipt)
  assert.equal(fake.session(continued.sessionId).cwd, cwd)
  assert.ok((await lstat(source.cwd)).isDirectory(), 'continuation alone keeps its former checkout')
  const lateFile = join(source.cwd, 'do-not-remove.txt')
  await writeFile(lateFile, 'new local work\n')
  const blocked = await service.cleanupAfterIntegration(opened.id, receipt)
  assert.deepEqual(blocked.removed, [])
  assert.match(blocked.kept[0].reason, /未跟踪|未提交/)
  assert.equal(await readFile(lateFile, 'utf8'), 'new local work\n')
  await rm(lateFile)

  const cleaned = await service.cleanupAfterIntegration(opened.id, receipt)
  assert.deepEqual(cleaned, {removed: [source.id], kept: []})
  await assert.rejects(lstat(source.cwd), {code: 'ENOENT'})
  assert.equal(git('rev-parse', 'refs/heads/' + source.branch), sourceHead)
  assert.equal(await readFile(join(cwd, 'merge-once.txt'), 'utf8'), 'preserved after cleanup\n')
  assert.ok((await lstat(sibling.cwd)).isDirectory())
  assert.deepEqual(fake.session(source.sessionId).events, history)
  assert.ok(!fake.session(source.sessionId).archived)
  const final = await service.get(opened.id)
  const active = final.routes.find(route => route.id === source.id)
  assert.equal(active.sessionId, continued.sessionId)
  assert.equal(active.cwd, cwd)
  assert.equal(active.priorAttempts.at(-1).sessionId, source.sessionId)
  assert.equal(active.priorAttempts.at(-1).purgedAt, undefined)
  assert.equal(final.retainedWorktrees.find(tree => tree.path === source.cwd).directoryReleased, true)
  assert.deepEqual(await service.cleanupAfterIntegration(opened.id, receipt), cleaned)
  assert.equal((await service.continueAfterIntegration(opened.id, receipt)).sessionId, continued.sessionId)
})

test('a diverged merge binds continuation to the alternate target, active adoption and original history across retries', async (t) => {
  const {root, service, fake, git, cwd, options} = await fixture(t)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('restore', '--', 'README.md')
  const main = git('rev-parse', 'HEAD')
  const targetCwd = join(root, 'release-worktree')
  git('worktree', 'add', '-qb', 'release', targetCwd)
  const commit = (directory, title) => git('-C', directory, '-c', 'commit.gpgSign=false', 'commit', '-qam', title)
  await writeFile(join(targetCwd, 'README.md'), 'release work\n')
  commit(targetCwd, 'Target changes')
  const targetHead = git('-C', targetCwd, 'rev-parse', 'HEAD')

  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'diverged-alternate-continue', layout: 'dual', cwd})
  const adopted = (await service.get(opened.id)).routes[1]
  fake.session(adopted.sessionId).model = modelA
  await writeFile(join(adopted.cwd, 'README.md'), 'adopted work\n')
  commit(adopted.cwd, 'Candidate changes')
  const result = await completePlan(service, fake, opened.id, adopted, 'diverged-reply', 'This reply should follow the code.')
  const selected = await service.select(opened.id, adopted.id, result.id)
  const merge = {targetBranch: 'release', targetCwd, decisionId: selected.run.selection.decisionId}
  const ids = [adopted.id]
  const conflict = await service.previewIntegration(opened.id, ids, merge)
  assert.equal(conflict.steps[0].status, 'conflict', conflict.reason)
  assert.deepEqual(conflict.target, {cwd: targetCwd, branch: 'release', head: targetHead})

  // Resolve the conflict on the source branch and reopen the same target for confirmation.
  git('-C', adopted.cwd, '-c', 'commit.gpgSign=false', 'merge', '--no-edit', '-s', 'ours', targetHead)
  const integrationService = new ComparisonService({}, options)
  const preview = await integrationService.previewIntegration(opened.id, ids, merge)
  assert.equal(preview.canApply, true, preview.reason ?? preview.steps[0]?.reason)
  assert.deepEqual(preview.target, conflict.target)
  await assert.rejects(integrationService.applyIntegration(opened.id, preview.fingerprint, ids), {code: 'stale-preview'})
  assert.equal(git('-C', targetCwd, 'rev-parse', 'HEAD'), targetHead)
  const update = integrationService.store.update.bind(integrationService.store)
  integrationService.store.update = change => update(db => {
    const output = change(db)
    if (db.runs.find(run => run.id === opened.id).integrations?.length) throw new Error('merge receipt write disconnected')
    return output
  })
  await assert.rejects(integrationService.applyIntegration(opened.id, preview.fingerprint, ids, merge), /merge receipt write disconnected/)
  const journal = (await integrationService.store.read()).runs.find(run => run.id === opened.id).integrationIntents[0]
  assert.equal(git('-C', targetCwd, 'rev-parse', 'HEAD'), journal.target.head)
  const restarted = new ComparisonService({}, options)
  const applied = await restarted.applyIntegration(opened.id, preview.fingerprint, ids, merge)
  assert.equal(applied.applied, true, applied.error)
  const {id: integrationId, continuationSource, target} = applied.receipt
  assert.equal(integrationId, journal.id)
  assert.equal(continuationSource.sessionId, adopted.sessionId)
  assert.equal(continuationSource.cwd, adopted.cwd)
  assert.equal(target.branch, 'release')
  assert.equal(target.cwd, targetCwd)
  assert.equal(git('rev-parse', 'HEAD'), main)
  await assert.rejects(restarted.continueAfterIntegration(opened.id, 'missing'), {code: 'bad-state'})

  git('-C', targetCwd, 'switch', '-qc', 'wrong-branch-same-head')
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'source-changed'})
  git('-C', targetCwd, 'switch', '-q', 'release')
  git('-C', targetCwd, 'reset', '--hard', targetHead)
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'source-changed'})
  git('-C', targetCwd, 'reset', '--hard', target.head)
  git('-C', targetCwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Later target head', '--allow-empty')
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'source-changed'})
  git('-C', targetCwd, 'reset', '--hard', target.head)

  const original = fake.session(adopted.sessionId)
  git('-C', adopted.cwd, 'switch', '-qc', 'wrong-source-branch')
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'source-changed'})
  git('-C', adopted.cwd, 'switch', '-q', adopted.branch)
  original.queue.push({id: 'queued-source-work'})
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'busy'})
  original.queue.length = 0
  const savedEvents = await fake.native.readDurableEvents(adopted.sessionId)
  const deliveries = fake.deliveries.length
  const activeTask = selected.run.taskId
  const checkpoint = {runId: opened.id, routeId: adopted.id, sessionId: adopted.sessionId}
  fake.beforeCreate.set(adopted.title, async input => {
    assert.equal(input.mergeContinuation, true)
    await restarted.store.update(db => { delete db.continuations[activeTask] })
  })
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'comparison-stale-selection'})
  const pending = await restarted.get(opened.id)
  assert.equal(pending.selection.sessionId, adopted.sessionId)
  assert.equal(pending.integrations[0].continuation.completedAt, undefined)
  assert.deepEqual(await fake.native.readDurableEvents(adopted.sessionId), savedEvents)
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'comparison-stale-selection'})

  await restarted.store.update(db => {
    db.continuations[activeTask] = checkpoint
    db.runs.find(run => run.id === opened.id).selection.decisionId = 'different-adoption'
  })
  await assert.rejects(restarted.continueAfterIntegration(opened.id, integrationId), {code: 'comparison-stale-selection'})
  await restarted.store.update(db => { db.runs.find(run => run.id === opened.id).selection.decisionId = merge.decisionId })
  const resumedService = new ComparisonService({}, options)
  const advance = title => {
    git('-C', targetCwd, '-c', 'commit.gpgSign=false', 'commit', '-qm', title, '--allow-empty')
    return git('-C', targetCwd, 'rev-parse', 'HEAD')
  }
  const firstHead = advance('Target advanced before confirmation')
  const firstReview = await resumedService.previewMergeContinuation(opened.id, integrationId)
  assert.deepEqual(firstReview, {...target, head: firstHead})
  await assert.rejects(resumedService.continueAfterIntegration(opened.id, integrationId), {code: 'source-changed'})
  const secondHead = advance('Target advanced after preview')
  await assert.rejects(resumedService.continueAfterIntegration(opened.id, integrationId, firstReview.head), {code: 'source-changed'})
  assert.equal(fake.createAttempts.filter(input => input.mergeContinuation).length, 1)

  fake.beforeCreate.set(adopted.title, () => advance('Target advanced during candidate creation'))
  await assert.rejects(resumedService.continueAfterIntegration(opened.id, integrationId, secondHead), {code: 'source-changed'})
  fake.beforeCreate.delete(adopted.title)
  const interrupted = (await resumedService.get(opened.id)).integrations[0]
  assert.equal(interrupted.continuation.targetHead, secondHead)
  assert.equal(interrupted.continuation.completedAt, undefined)
  assert.equal((await resumedService.get(opened.id)).selection.sessionId, adopted.sessionId)
  const lastHead = git('-C', targetCwd, 'rev-parse', 'HEAD')
  git('-C', targetCwd, 'reset', '--hard', firstHead)
  await assert.rejects(resumedService.previewMergeContinuation(opened.id, integrationId), {code: 'source-changed'})
  await assert.rejects(resumedService.continueAfterIntegration(opened.id, integrationId, firstHead), {code: 'source-changed'})
  git('-C', targetCwd, 'reset', '--hard', lastHead)
  const current = await resumedService.previewMergeContinuation(opened.id, integrationId)
  const continued = await resumedService.continueAfterIntegration(opened.id, integrationId, current.head)
  const resumed = continued.run.routes.find(item => item.id === adopted.id)
  assert.notEqual(resumed.sessionId, adopted.sessionId)
  assert.equal(resumed.cwd, applied.receipt.target.cwd)
  assert.equal(continued.run.selection.sessionId, resumed.sessionId)
  assert.equal(continued.run.selection.decisionId, selected.run.selection.decisionId)
  const continuedReceipt = continued.run.integrations.find(item => item.id === integrationId)
  assert.equal(continuedReceipt.continuation.completedAt.length > 0, true)
  assert.equal(continuedReceipt.continuation.sessionId, resumed.sessionId)
  assert.equal(continuedReceipt.continuation.targetHead, lastHead)
  assert.equal(resumed.workspaceSnapshot.baseCommit, lastHead)
  assert.deepEqual(continuedReceipt.target, target)
  assert.deepEqual(continuedReceipt.verification, interrupted.verification)
  assert.equal(continuedReceipt.targetSessionId, interrupted.targetSessionId)
  assert.equal(resumed.priorAttempts.at(-1).sessionId, adopted.sessionId)
  assert.deepEqual(await fake.native.readDurableEvents(resumed.sessionId), savedEvents)
  assert.equal(fake.deliveries.length, deliveries)
  const attempts = fake.createAttempts.filter(input => input.mergeContinuation).map(input => input.sessionId)
  assert.equal(new Set(attempts).size, 3, 'different confirmed commits reserve different candidate IDs')
  assert.equal(attempts.at(-1), resumed.sessionId)
  const later = advance('Work after continuation')
  const repeated = await resumedService.continueAfterIntegration(opened.id, integrationId)
  assert.equal(repeated.sessionId, continued.sessionId, 'repeating the continuation reuses the resumed session')
  assert.deepEqual(repeated.run.integrations[0], continuedReceipt)
  assert.equal(git('-C', targetCwd, 'rev-parse', 'HEAD'), later)
  assert.equal(fake.createAttempts.filter(input => input.mergeContinuation).length, 3)
  assert.equal((await resumedService.applyIntegration(opened.id, preview.fingerprint, ids, merge)).receipt.id, integrationId)
})

test('a lost legacy merge receipt recovers by ancestry and needs confirmation to continue at an advanced HEAD', async (t) => {
  const {root, cwd, service, fake, git, options} = await fixture(t)
  git('restore', '--', 'README.md')
  const base = git('rev-parse', 'HEAD')
  const target = join(root, 'release')
  git('worktree', 'add', '-q', '-b', 'release', target)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'receipt-advanced', layout: 'dual', cwd})
  const route = (await service.get(opened.id)).routes[1]
  fake.session(route.sessionId).model = modelA
  await writeFile(join(route.cwd, 'README.md'), 'merged change\n')
  git('-C', route.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qam', 'ready')
  const result = await completePlan(service, fake, opened.id, route, 'receipt-reply', 'reply keeps history')
  await service.select(opened.id, route.id, result.id)
  const merged = await seedLegacyMerge(service, fake, git, opened.id, route.id,
    {targetCwd: target, targetBranch: 'release', continueInTarget: true})
  const mergeId = merged.id
  await service.store.update(db => {
    const receipt = db.runs.find(run => run.id === opened.id).merges[0]
    receipt.status = 'applying'
    delete receipt.appliedAt
    delete receipt.continuationSource
  })
  // Advance the target branch with a new commit so the checkout no longer equals the merged version.
  await writeFile(join(target, 'after.txt'), 'later work\n')
  git('-C', target, 'add', '--', 'after.txt')
  git('-C', target, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'advance after merge')
  const head = git('-C', target, 'rev-parse', 'HEAD')
  const restarted = new ComparisonService({}, options)
  assert.deepEqual(await restarted.previewMergeContinuation(opened.id, mergeId), {cwd: target, branch: 'release', head})
  const record = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(record.status, 'applied', 'a landed merge stays applied even after the target moves on')
  assert.equal(record.targetChanged, true)
  await assert.rejects(restarted.continueAfterMerge(opened.id, mergeId), {code: 'source-changed'})
  const unsafe = async () => {
    await assert.rejects(restarted.previewMergeContinuation(opened.id, mergeId), {code: 'source-changed'})
    await assert.rejects(restarted.continueAfterMerge(opened.id, mergeId, head), {code: 'source-changed'})
  }
  await writeFile(join(target, 'uncommitted.txt'), 'dirty target')
  await unsafe()
  await rm(join(target, 'uncommitted.txt'))
  git('-C', target, 'switch', '-qc', 'different-release')
  await unsafe()
  git('-C', target, 'switch', '-q', 'release')
  git('-C', target, 'reset', '--hard', base)
  await unsafe()
  git('-C', target, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Rewritten branch without the merge', '--allow-empty')
  await assert.rejects(restarted.previewMergeContinuation(opened.id, mergeId), {code: 'source-changed'})
  const rewritten = git('-C', target, 'rev-parse', 'HEAD')
  await assert.rejects(restarted.continueAfterMerge(opened.id, mergeId, rewritten), {code: 'source-changed'})
  git('-C', target, 'reset', '--hard', head)
  const events = await fake.native.readDurableEvents(route.sessionId)
  const sent = fake.deliveries.length
  const continued = await restarted.continueAfterMerge(opened.id, mergeId, head)
  assert.deepEqual(await fake.native.readDurableEvents(continued.sessionId), events)
  assert.equal(fake.deliveries.length, sent)
  const receipt = continued.run.merges.at(-1)
  assert.deepEqual(receipt.target, record.target)
  assert.deepEqual(receipt.verification, record.verification)
  assert.equal(receipt.continuation.targetHead, head)
})

test('detached worktree cleanup respects the exact preview, restores only its archive, and separates branch deletion', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'quad',
    clientRequestId: 'detached-recovery', cwd})
  const run = await service.get(opened.id)
  const [keep, first, second, spare] = run.routes
  const firstSession = fake.session(first.sessionId)
  firstSession.children = [{sessionId: 'already-archived-child', status: 'completed', active: false}]
  fake.sessions.set('already-archived-child', {...structuredClone(firstSession), children: [], archived: true})
  const preview = async (next, routes = [first]) => (await next.previewDetachedCleanup(run.id, routes.map(route => route.id))).items
  const [firstProof, secondProof] = await preview(service, [first, second])
  assert.equal(firstProof.canRemove, true)
  assert.equal(secondProof.canRemove, true)
  assert.ok(firstProof.fingerprint)
  assert.equal(firstSession.archived, undefined, 'preview does not modify the session')
  await assert.rejects(service.cleanupDetached(run.id, [first.id], [firstProof]), {code: 'bad-state'})
  await service.resizeWorkbench(run.id, 'dual', run.routes.map(route => route.id), [first.id, second.id])
  assert.ok(!(await service.previewCleanup(run.id)).items.some(item => item.routeId === first.id), 'aggregate cleanup never selects live detached worktrees')
  await assert.rejects(service.cleanupDetached(run.id, [first.id], [secondProof]), {code: 'bad-request'})
  await writeFile(join(first.cwd, 'local.txt'), 'retain this edit')
  await assert.rejects(service.cleanupDetached(run.id, [first.id], [firstProof]), {code: 'stale-preview'})
  assert.equal(await readFile(join(first.cwd, 'local.txt'), 'utf8'), 'retain this edit')
  await rm(join(first.cwd, 'local.txt'))
  const approved = await preview(service)
  assert.equal(approved[0].fingerprint, firstProof.fingerprint, 'detaching does not invalidate an otherwise identical approval')
  const applied = await service.cleanupDetached(run.id, [first.id], approved)
  const recycled = applied.routes.find(route => route.id === first.id)
  await assert.rejects(readFile(join(first.cwd, 'README.md'), 'utf8'), {code: 'ENOENT'})
  assert.equal(recycled.detachedAt, applied.routes.find(route => route.id === second.id).detachedAt)
  assert.equal(await readFile(join(second.cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(firstSession.archived, true)
  assert.deepEqual(recycled.cleanupArchivedSessionIds, [first.sessionId])
  assert.ok(fake.session('already-archived-child').archived)
  const reopened = new ComparisonService({}, options)
  const replay = await reopened.cleanupDetached(run.id, [first.id], approved)
  assert.equal(replay.routes.find(route => route.id === first.id).quarantinePath, recycled.quarantinePath)
  const [restorable] = await preview(reopened)
  assert.equal(restorable.canRestore, true)
  assert.equal(restorable.canPurge, true)
  assert.equal(restorable.canDeleteBranch, true)
  await assert.rejects(reopened.purgeCleaned(run.id, first.id, restorable.fingerprint, undefined, undefined, true),
    {code: 'bad-state', message: '旧版工作树目录已保留。'})
  assert.equal(await readFile(join(recycled.quarantinePath, basename(first.repoRoot), 'README.md'), 'utf8'), 'common original\n')
  assert.deepEqual(await reopened.previewNativeWorktreeRecovery(second.sessionId), {})
  assert.deepEqual(await reopened.previewNativeWorktreeRecovery('already-archived-child'), {})
  await reopened.guardNativeWorktreeUnarchive(second.sessionId)
  await assert.rejects(reopened.guardNativeWorktreeUnarchive(first.sessionId), {code: 'worktree-recycled'})
  const {recoveryKey} = await reopened.previewNativeWorktreeRecovery(first.sessionId)
  await assert.rejects(reopened.restoreNativeWorktree(second.sessionId, recoveryKey), {code: 'stale-preview'})
  const nativeUnarchive = fake.native.unarchiveCandidate
  fake.native.unarchiveCandidate = async (input) => {
    assert.equal(await readFile(join(first.cwd, 'README.md'), 'utf8'), 'common original\n', 'directory is restored before releasing the archive')
    for (const id of input.sessionIds) await reopened.guardNativeWorktreeUnarchive(id)
    return nativeUnarchive(input)
  }
  assert.deepEqual(await reopened.restoreNativeWorktree(first.sessionId, recoveryKey), {restored: true})
  fake.native.unarchiveCandidate = nativeUnarchive
  const restored = await reopened.get(run.id)
  assert.ok(restored.routes.find(route => route.id === first.id).detachedAt, 'restoration leaves membership for the user to decide')
  assert.equal(firstSession.archived, false)
  assert.equal(fake.session('already-archived-child').archived, true)
  assert.equal(await readFile(join(first.cwd, 'README.md'), 'utf8'), 'common original\n')

  await reopened.cleanupDetached(run.id, [first.id, second.id], await preview(reopened, [first, second]))
  const [beforeSymbolic] = await preview(reopened)
  const mainCommit = git('rev-parse', 'refs/heads/main')
  const candidateRef = `refs/heads/${first.branch}`
  git('symbolic-ref', candidateRef, 'refs/heads/main')
  assert.notEqual((await preview(reopened))[0].canDeleteBranch, true)
  await assert.rejects(reopened.purgeCleaned(run.id, first.id, beforeSymbolic.fingerprint, undefined, beforeSymbolic.branchFingerprint))
  assert.equal(git('rev-parse', 'refs/heads/main'), mainCommit)
  assert.equal(await readFile(join(beforeSymbolic.quarantinePath, basename(first.cwd), 'README.md'), 'utf8'), 'common original\n')
  git('symbolic-ref', '--delete', candidateRef)
  git('update-ref', candidateRef, mainCommit)
  const [purgeFirst, purgeSecond] = await preview(reopened, [first, second])
  await reopened.purgeCleaned(run.id, second.id, purgeSecond.fingerprint)
  assert.ok(git('branch', '--list', second.branch), 'default purge leaves the branch')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'advance main', '--allow-empty')
  await assert.rejects(reopened.purgeCleaned(run.id, first.id, purgeFirst.fingerprint, undefined, purgeFirst.branchFingerprint), {code: 'stale-preview'})
  const [checked] = await preview(reopened)
  assert.equal(checked.canPurge, true)
  assert.equal(checked.canDeleteBranch, true)
  const purged = await reopened.purgeCleaned(run.id, first.id, checked.fingerprint, undefined, checked.branchFingerprint)
  assert.ok(purged.routes.find(route => route.id === first.id).purgedAt)
  assert.match(purged.routes.find(route => route.id === first.id).cleanupBranchNotice, /目录和分支.*已永久删除/)
  assert.equal(git('branch', '--list', first.branch), '')
  git('update-ref', candidateRef, mainCommit)
  assert.ok(!(await reopened.previewProjectCleanup(cwd)).items.some(item => item.routeId === first.id),
    'a branch recreated after deletion does not inherit the old worktree ownership')
  assert.equal(await readFile(join(keep.cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(await readFile(join(spare.cwd, 'README.md'), 'utf8'), 'common original\n')
})

test('confirmed direct cleanup removes only the selected detached Git worktree and keeps its branch and chat', async t => {
  const {cwd, fake, service, options, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'quad',
    clientRequestId: 'detached-direct-delete', cwd})
  const run = await service.get(opened.id)
  const [keep, selected, spare] = run.routes
  const session = fake.session(selected.sessionId)
  begin(session, 'Keep the completed chat history', 'detached-direct-message')
  end(session, 'Completed without changing files')
  session.children = [{sessionId: 'previously-archived-child', status: 'completed', active: false}]
  fake.sessions.set('previously-archived-child', {...structuredClone(session), children: [], archived: true})
  const history = await fake.native.readDurableEvents(selected.sessionId)
  const head = git('rev-parse', 'HEAD')
  const scope = [selected.id]
  const directProof = async () => (await service.previewDirectCleanup(run.id, scope)).items[0]
  const beforeDetach = await directProof()
  assert.equal(beforeDetach.canRemove, true, beforeDetach.reason)
  assert.equal(session.archived, undefined, 'preview leaves the chat alone')
  await assert.rejects(service.deleteDirectCleanup(run.id, [beforeDetach], scope), {code: 'bad-state'})
  await service.resizeWorkbench(run.id, 'dual', run.routes.map(route => route.id), [selected.id, spare.id])

  await writeFile(join(selected.cwd, 'local-output.txt'), 'local work made after preview\n')
  await assert.rejects(service.deleteDirectCleanup(run.id, [beforeDetach], scope), {code: 'stale-preview'})
  assert.equal(await readFile(join(selected.cwd, 'local-output.txt'), 'utf8'), 'local work made after preview\n')
  assert.equal(session.archived, undefined)
  await rm(join(selected.cwd, 'local-output.txt'))
  const approved = await directProof()
  assert.equal(approved.canRemove, true, approved.reason)
  await service.deleteDirectCleanup(run.id, [approved], scope)

  const reopened = new ComparisonService({}, options)
  const removed = (await reopened.get(run.id)).routes.find(route => route.id === selected.id)
  const repeated = (await reopened.deleteDirectCleanup(run.id, [approved], scope)).routes.find(route => route.id === selected.id)
  assert.ok(removed.detachedAt)
  assert.ok(removed.purgedAt)
  assert.equal(repeated.purgedAt, removed.purgedAt, 'retrying a confirmed removal preserves its original receipt')
  assert.equal(removed.quarantinePath, undefined)
  assert.deepEqual(removed.cleanupArchivedSessionIds, [selected.sessionId])
  assert.equal(session.archived, true)
  assert.equal(fake.session('previously-archived-child').archived, true)
  assert.deepEqual(await fake.native.readDurableEvents(selected.sessionId), history)
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${selected.cwd}`), false)
  await assert.rejects(readFile(join(selected.cwd, 'README.md')), {code: 'ENOENT'})
  assert.equal(git('rev-parse', `refs/heads/${selected.branch}`), head)
  assert.equal(git('rev-parse', 'refs/heads/main'), head)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  for (const route of [keep, spare]) {
    assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'common original\n')
    assert.equal(fake.session(route.sessionId).archived, undefined)
  }
})

test('restoring a recycled window repairs an already unarchived idle native session', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'partially-unarchived-recovery', cwd})
  const run = await service.get(opened.id)
  const [, route] = run.routes
  await service.setWorkbenchWindowAttached(run.id, route.id, false)
  const {items} = await service.previewDetachedCleanup(run.id, [route.id])
  await service.cleanupDetached(run.id, [route.id], items)
  // Simulate a prior Host version that already unarchived this session while its directory was recycled.
  const native = fake.session(route.sessionId)
  native.archived = false
  const [repair] = (await service.previewDetachedCleanup(run.id, [route.id])).items
  assert.equal(repair.canRestore, true)
  assert.equal(repair.canPurge, false)
  native.queue.push({})
  await assert.rejects(service.restoreCleaned(run.id, route.id, repair.fingerprint), {code: 'busy'})
  await assert.rejects(readFile(join(route.cwd, 'README.md'), 'utf8'), {code: 'ENOENT'})
  native.queue.pop()
  await service.restoreCleaned(run.id, route.id, repair.fingerprint)
  assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(native.archived, false)
})

test('direct worktree preview allows a clean unmerged branch while the old recycle preview still requires merge', async (t) => {
  const {cwd, fake, service, git} = await fixture(t)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'quad',
    clientRequestId: 'detached-protected', cwd})).id)
  const [running, dirty, unmerged, shared] = run.routes
  begin(fake.session(running.sessionId), 'Continue in background', 'running-before-detach')
  await writeFile(join(dirty.cwd, 'work.txt'), 'unsaved candidate changes')
  await writeFile(join(unmerged.cwd, 'candidate.txt'), 'committed candidate changes')
  git('-C', unmerged.cwd, 'add', '--', 'candidate.txt')
  git('-C', unmerged.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'keep unique commit')
  fake.sessions.set('another-worktree-user', structuredClone(fake.session(shared.sessionId)))
  const {items} = await service.previewDetachedCleanup(run.id, run.routes.map(route => route.id))
  assert.deepEqual(items.map(item => item.canRemove), [false, false, false, false])
  assert.match(items[0].reason, /仍在运行/)
  assert.match(items[1].reason, /未提交改动/)
  assert.match(items[2].reason, /未合入主线/)
  assert.match(items[3].reason, /其他会话仍引用/)
  const direct = await service.previewDirectCleanup(run.id, run.routes.map(route => route.id))
  assert.deepEqual(direct.items.map(item => item.canRemove), [false, false, true, false])
  assert.ok(run.routes.every(route => !fake.session(route.sessionId).archived))
  git('merge', '--ff-only', unmerged.branch)
  const merged = (await service.previewDetachedCleanup(run.id, [unmerged.id])).items[0]
  assert.equal(merged.canRemove, true, 'dirty-free merged changes need no older result snapshot')
  await service.setWorkbenchWindowAttached(run.id, unmerged.id, false)
  await service.cleanupDetached(run.id, [unmerged.id], [merged])
  assert.equal(await readFile(join(cwd, 'candidate.txt'), 'utf8'), 'committed candidate changes')
})

test('direct cleanup protects ignored local files, borrowed Git worktrees, and the source directory', async t => {
  const {root, cwd, fake, service, git} = await fixture(t)
  await writeFile(join(cwd, '.gitignore'), 'private-result.txt\n')
  git('add', '.gitignore')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Ignore local output')
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'quad', clientRequestId: 'direct-delete-protected-directories', cwd})).id)
  const [ignored, borrowed, original] = run.routes
  const ignoredPath = join(ignored.cwd, 'private-result.txt')
  await writeFile(ignoredPath, 'private output\n')
  assert.equal(git('-C', ignored.cwd, 'status', '--porcelain'), '', 'Git default status hides ignored files')
  const borrowedPath = join(root, 'borrowed-worktree')
  git('worktree', 'add', '-qb', 'borrowed-worktree', borrowedPath)
  await service.setWorktree(run.id, borrowed.id, {mode: 'existing', path: borrowedPath})
  await service.setWorktree(run.id, original.id, {mode: 'current'})

  const scope = [ignored.id, borrowed.id, original.id]
  const {items} = await service.previewDirectCleanup(run.id, scope)
  assert.deepEqual(items.map(item => [item.routeId, item.canRemove]), scope.map(id => [id, false]))
  assert.equal(await readFile(ignoredPath, 'utf8'), 'private output\n')
  assert.equal(await readFile(join(borrowedPath, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.equal(fake.source.archived, undefined)
})

test('cleanup preview lists a worktree a window left behind after switching', async (t) => {
  const {cwd, service, fake, git} = await fixture(t)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('restore', '--', 'README.md')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'cleanup-previous', layout: 'dual', cwd})
  const route = (await service.get(opened.id)).routes[1]
  const original = route.cwd
  // Switch the window to a different worktree; the original tree stays on disk as a previous managed worktree.
  const second = join(cwd, '..', 'second-tree')
  git('worktree', 'add', '-qb', 'codex/second', second)
  await service.setWorktree(opened.id, route.id, {mode: 'existing', path: second})
  // Adopting something makes the preview list removable/labelled rows; previous trees must appear too.
  const preview = await service.previewCleanup(opened.id)
  const paths = preview.items.map(item => item.path)
  assert.ok(paths.some(path => path === original || path.startsWith(original)),
    'the abandoned worktree is listed for reclamation: ' + JSON.stringify(paths))
})

test('deleting a combination transfers remaining project directories and completes cleanup with the branch retained', async t => {
  const {root, cwd, service, fake, git, options} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'manage-deleted-group', layout: 'quad', cwd})
  const run = await service.get(opened.id)
  const [first, recycled, changed, last] = run.routes
  await service.resizeWorkbench(run.id, 'dual', run.routes.map(route => route.id), [recycled.id, changed.id])
  const original = (await service.previewProjectCleanup(root)).items
  assert.deepEqual(original.map(item => item.routeId).sort(), [recycled.id, changed.id].sort())
  const firstChoice = original.find(item => item.routeId === recycled.id)
  const secondChoice = original.find(item => item.routeId === changed.id)
  assert.ok(firstChoice.canRemove, firstChoice.reason)
  await writeFile(join(changed.cwd, 'keep-for-review.txt'), 'local changes\n')
  await assert.rejects(service.cleanupProjectWorktrees(cwd, [firstChoice, secondChoice]), {code: 'stale-preview'})
  assert.ok((await readFile(join(recycled.cwd, 'README.md'))).length, 'an unapproved change prevents starting the batch')
  const recycledProject = await service.cleanupProjectWorktrees(cwd, [firstChoice])
  assert.equal(recycledProject.items.find(item => item.routeId === recycled.id).state, 'recycled')
  assert.equal(fake.session(recycled.sessionId).archived, true)
  const scope = await service.inspectWorkbenchDeletion(run.id)
  assert.deepEqual(scope.sessionIds, [first.sessionId, last.sessionId].sort())
  assert.ok(scope.preservedSessionIds.includes(recycled.sessionId))
  assert.ok(scope.managedBranches.includes(recycled.branch))
  const deletion = await service.deleteWorkbenchConversation(run.id, {
    prepare: async proposed => proposed.sessionIds.map(sessionId => ({sessionId, revision: 'fixture'})),
    finish: async jobs => {
      for (const job of jobs) fake.sessions.delete(job.sessionId)
      return true
    },
  })
  assert.equal(deletion.status, 'removed')
  const restarted = new ComparisonService({}, options)
  await assert.rejects(restarted.get(run.id), {code: 'not-found'})
  const saved = await restarted.previewProjectCleanup(root)
  assert.ok(saved.items.some(item => item.routeId === first.id), 'a tree left by a deleted attached chat is still listed')
  const prior = saved.items.find(item => item.routeId === recycled.id)
  const local = saved.items.find(item => item.routeId === changed.id)
  assert.equal(prior.state, 'recycled')
  assert.equal(prior.canRestore, true, prior.reason)
  assert.equal(local.canRemove, false)
  await assert.rejects(readFile(join(recycled.cwd, 'README.md')), {code: 'ENOENT'})
  assert.equal(await readFile(join(changed.cwd, 'keep-for-review.txt'), 'utf8'), 'local changes\n')
  const restored = (await restarted.changeProjectWorktree(cwd, prior.id, prior.fingerprint, 'restore')).items.find(item => item.id === prior.id)
  assert.equal(restored.state, 'detached')
  assert.equal(fake.session(recycled.sessionId).archived, false)
  assert.equal(await readFile(join(recycled.cwd, 'README.md'), 'utf8'), 'common original\n')
  const again = (await restarted.cleanupProjectWorktrees(cwd, [restored])).items.find(item => item.id === prior.id)
  assert.equal(again.state, 'recycled')
  const storedWorktree = (await restarted.store.read()).projectWorktrees.find(tree => tree.id === prior.id)
  const removed = await restarted.changeProjectWorktree(cwd, prior.id, again.fingerprint, 'purge')
  assert.ok(!removed.items.some(item => item.id === prior.id))
  assert.ok(removed.notice.includes(recycled.branch))
  assert.ok(git('branch', '--list', recycled.branch), 'directory-only deletion leaves the branch')
  assert.ok(git('branch', '--list', 'main'))
  await restarted.store.update(db => {
    // Older versions kept the deleted directory in the project catalog to offer branch removal later.
    db.projectWorktrees.push({...storedWorktree, purgedAt: new Date().toISOString()})
  })
  assert.ok(!(await restarted.previewDirectProjectCleanup(cwd)).items.some(item => item.id === prior.id))
  assert.ok(!(await restarted.store.read()).projectWorktrees.some(tree => tree.id === prior.id))
  assert.ok(git('branch', '--list', recycled.branch))

  const retained = (await restarted.previewDirectProjectCleanup(cwd)).items.find(item => item.routeId === first.id)
  assert.equal(retained.canRemove, true, retained.reason)
  const result = await restarted.deleteProjectWorktrees(cwd, [retained], true)
  assert.deepEqual(result.items, [])
  assert.ok(!(await restarted.store.read()).projectWorktrees.some(tree => tree.id === retained.id),
    'focused deletion removes the purged record without waiting for a project refresh')
  assert.ok(result.notice.includes(first.branch))
  assert.equal(git('branch', '--list', first.branch), first.branch)
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${first.cwd}`), false)
  assert.equal(await readFile(join(last.cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(await readFile(join(changed.cwd, 'keep-for-review.txt'), 'utf8'), 'local changes\n')
})

test('project direct cleanup removes the directory from the list and reports its retained branch', async t => {
  const {cwd, service, fake, git, options} = await fixture(t)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'quad', clientRequestId: 'project-direct-delete', cwd})).id)
  const [clean, changed, legacy] = run.routes
  for (const route of [clean, changed, legacy]) await service.setWorkbenchWindowAttached(run.id, route.id, false)
  const entry = async (instance, route) => (await instance.previewDirectProjectCleanup(cwd)).items.find(item => item.routeId === route.id)
  const cleanProof = await entry(service, clean)
  const changedProof = await entry(service, changed)
  assert.equal(cleanProof.canRemove, true, cleanProof.reason)
  assert.equal(changedProof.canRemove, true, changedProof.reason)
  const available = (await service.worktreeOptions(run.id)).worktrees
  assert.equal(available.find(tree => tree.path === clean.cwd).cleanupId, cleanProof.id)
  assert.equal(available.find(tree => tree.path === run.routes[3].cwd).cleanupId, undefined)
  assert.equal(available.find(tree => tree.path === cwd).cleanupId, undefined)
  const focused = await service.previewDirectProjectCleanup(cwd, cleanProof.id)
  assert.deepEqual(focused.items.map(item => [item.id, item.path, item.fingerprint]), [[cleanProof.id, clean.cwd, cleanProof.fingerprint]])
  await assert.rejects(service.deleteProjectWorktrees(cwd, [cleanProof, changedProof], true), {code: 'bad-request'})

  await writeFile(join(changed.cwd, 'local.txt'), 'keep this\n')
  await assert.rejects(service.deleteProjectWorktrees(cwd, [cleanProof, changedProof]), {code: 'stale-preview'})
  assert.equal(await readFile(join(clean.cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(fake.session(clean.sessionId).archived, undefined, 'stale batches are rejected before applying any entry')
  assert.equal(await readFile(join(changed.cwd, 'local.txt'), 'utf8'), 'keep this\n')

  const oldChoice = (await service.previewProjectCleanup(cwd)).items.find(item => item.routeId === legacy.id)
  const recycled = (await service.cleanupProjectWorktrees(cwd, [oldChoice])).items.find(item => item.id === oldChoice.id)
  assert.equal(recycled.state, 'recycled', 'an old client request stays reversible')
  assert.ok(recycled.quarantinePath)
  assert.equal(recycled.canRestore, true, recycled.reason)
  const oldInNew = await entry(service, legacy)
  assert.equal(oldInNew.canRemove, false)
  assert.equal(oldInNew.canRestore, true)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [oldInNew]), {code: 'stale-preview'})

  const approved = await entry(service, clean)
  const cleanupProbe = t.mock.method(service, 'projectCleanupEntries')
  const deleted = await service.deleteProjectWorktrees(cwd, [approved], true)
  assert.ok(deleted.notice.includes(clean.branch))
  assert.deepEqual(deleted.items, [])
  assert.deepEqual(cleanupProbe.mock.calls.map(call => call.arguments), [[cwd, new Set([approved.id]), true]],
    'single-worktree deletion does not preview other project worktrees')
  const reopened = new ComparisonService({}, options)
  assert.equal(await entry(reopened, clean), undefined)
  assert.equal(fake.session(clean.sessionId).archived, true)
  assert.equal(git('rev-parse', `refs/heads/${clean.branch}`), git('rev-parse', 'HEAD'))
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${clean.cwd}`), false)

  await reopened.changeProjectWorktree(cwd, recycled.id, oldInNew.fingerprint, 'restore')
  assert.equal(await readFile(join(legacy.cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(fake.session(legacy.sessionId).archived, false)
  git('worktree', 'remove', '--', legacy.cwd)
  assert.equal(await entry(reopened, legacy), undefined, 'a checkout removed through Git also leaves the cleanup list')
  assert.ok(git('branch', '--list', legacy.branch))
  assert.ok(git('branch', '--list', clean.branch))
  assert.equal(await readFile(join(changed.cwd, 'local.txt'), 'utf8'), 'keep this\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
})

async function gitBranchCleanupFixture(t) {
  const {root, cwd, git, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'dual', clientRequestId: 'git-branch-cleanup', cwd})).id)
  const preview = async path => {
    const {worktrees} = await service.worktreeOptions(run.id)
    const id = worktrees.find(tree => tree.path === path)?.cleanupId
    assert.ok(id, 'the worktree has a cleanup entry')
    return (await service.previewDirectProjectCleanup(cwd, id)).items[0]
  }
  const checkout = (name, startPoint = 'main') => {
    const branch = `feature/${name}`
    const path = join(root, name)
    git('worktree', 'add', '-qb', branch, '--', path, startPoint)
    return {branch, path}
  }
  const commit = (path, title) => {
    git('-C', path, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
      '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', title)
    return git('-C', path, 'rev-parse', 'HEAD')
  }
  const branchExists = branch => Boolean(git('branch', '--list', '--format=%(refname)', branch))
  const confirm = (item, deleteBranch = false) => service.deleteProjectWorktrees(cwd, [{id: item.id, fingerprint: item.fingerprint,
    ...(deleteBranch ? {deleteBranch: true, branchFingerprint: item.branchFingerprint} : {})}], true)
  return {root, cwd, git, fake, service, run, preview, checkout, commit, branchExists, confirm}
}

test('DSH directory cleanup accepts a live branch change and expires a switch to a missing checkout', async t => {
  const {git, fake, service, run, preview, checkout, confirm} = await gitBranchCleanupFixture(t)
  const [first, second] = run.routes
  const target = checkout('abandoned-switch')
  await service.store.update(db => {
    const route = db.runs.find(item => item.id === run.id).routes.find(item => item.id === first.id)
    route.workspaceTransition = {choice: {mode: 'existing', path: target.path}, destinationCwd: target.path,
      sourceSessionId: first.sessionId, sourceCwd: first.cwd, atSeq: -1, attempt: first.attempt + 1}
  })
  assert.match((await preview(first.repoRoot)).reason, /正在切换/)
  git('worktree', 'remove', '--', target.path)
  git('-C', first.repoRoot, 'switch', '-qc', 'external-switch')
  const item = await preview(first.repoRoot)
  assert.equal(item.canRemove, true, item.reason)
  assert.equal(item.branch, 'external-switch')
  await confirm(item)
  const expired = (await service.get(run.id)).routes.find(item => item.id === first.id)
  assert.equal(expired.workspaceTransition, undefined)
  assert.equal(expired.releasedWorktree.branch, 'external-switch')
  assert.ok((await service.worktreeOptions(run.id)).resumableBranches.includes('external-switch'))
  await assert.rejects(service.switchWorktreeBranch(run.id, second.id, 'external-switch'), /原会话续聊/)
  await service.resumeReleasedWorktree(run.id, first.id)
  assert.equal(git('-C', first.repoRoot, 'branch', '--show-current'), 'external-switch')
  assert.ok(!fake.session(first.sessionId).archived)
  assert.ok(!(await service.worktreeOptions(run.id)).resumableBranches.includes('external-switch'))
})

test('DSH group deletion can be reviewed after an unsuccessful switch loses its destination checkout', async t => {
  const {cwd, git, fake, service, run, checkout} = await gitBranchCleanupFixture(t)
  const [route] = run.routes
  const target = checkout('missing-group-destination')
  const session = fake.session(route.sessionId)
  begin(session, 'Keep working in the original checkout')
  end(session, 'Keep this original reply')
  const history = structuredClone(session.events)
  const originalHead = git('rev-parse', `refs/heads/${route.branch}`)
  const targetHead = git('rev-parse', `refs/heads/${target.branch}`)
  const localPath = join(route.cwd, 'keep-local-file.txt')
  await writeFile(localPath, 'uncommitted work belongs to the original window\n')

  fake.failCreate.add(route.title)
  await assert.rejects(service.setWorktree(run.id, route.id, {mode: 'existing', path: target.path}), /Fixture directory refused/)
  const storedRoute = async () => (await service.store.read()).runs.find(saved => saved.id === run.id)
    .routes.find(saved => saved.id === route.id)
  const {workspaceTransition: pending} = await storedRoute()
  assert.equal(pending.destinationCwd, target.path)
  assert.equal(pending.created, undefined)
  assert.equal(pending.allocated, undefined)
  assert.equal(fake.sessions.has(`session-comparison-${route.id}-${pending.attempt}`), false)
  await assert.rejects(service.inspectWorkbenchDeletion(run.id), {code: 'busy'})
  assert.deepEqual((await storedRoute()).workspaceTransition, pending)

  git('worktree', 'remove', '--', target.path)
  await assert.rejects(lstat(target.path), {code: 'ENOENT'})
  assert.ok(!git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${target.path}`))
  const scope = await service.inspectWorkbenchDeletion(run.id)
  assert.ok(scope.sessionIds.includes(route.sessionId))
  assert.ok(scope.directories.includes(route.cwd))
  assert.ok(!scope.directories.includes(target.path))
  const after = await storedRoute()
  assert.equal(after.workspaceTransition, undefined)
  assert.equal(after.sessionId, route.sessionId)
  assert.equal(after.cwd, route.cwd)
  assert.deepEqual(after.allocatedWorktree, route.allocatedWorktree)
  assert.equal(fake.session(route.sessionId).cwd, route.cwd)
  assert.deepEqual(await fake.native.readDurableEvents(route.sessionId), history)
  assert.equal(git('rev-parse', `refs/heads/${route.branch}`), originalHead)
  assert.equal(git('rev-parse', `refs/heads/${target.branch}`), targetHead)
  assert.equal(await readFile(localPath, 'utf8'), 'uncommitted work belongs to the original window\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
})

test('DSH group deletion preserves a pending switch with an existing candidate session', async t => {
  const {git, fake, service, run, checkout} = await gitBranchCleanupFixture(t)
  const [route] = run.routes
  const target = checkout('missing-group-destination-with-candidate')
  const session = fake.session(route.sessionId)
  begin(session, 'Keep the original chat')
  end(session, 'This is the original reply')
  fake.beforeCreate.set(route.title, () => {
    begin(session, 'Started another turn while changing directories')
    end(session, 'Completed in the original checkout')
  })
  await assert.rejects(service.setWorktree(run.id, route.id, {mode: 'existing', path: target.path}), {code: 'source-changed'})
  const storedRoute = async () => (await service.store.read()).runs.find(saved => saved.id === run.id)
    .routes.find(saved => saved.id === route.id)
  const {workspaceTransition: pending} = await storedRoute()
  assert.equal(pending.created, true)
  const candidate = `session-comparison-${route.id}-${pending.attempt}`
  assert.equal(fake.session(candidate).cwd, target.path)
  const candidateHistory = await fake.native.readDurableEvents(candidate)

  git('worktree', 'remove', '--', target.path)
  await assert.rejects(service.inspectWorkbenchDeletion(run.id), {code: 'busy'})
  assert.deepEqual((await storedRoute()).workspaceTransition, pending)

  // The host created the candidate, but the application stopped before writing the flag.
  const beforeMarker = {...pending}
  delete beforeMarker.created
  await service.store.update(db => {
    db.runs.find(saved => saved.id === run.id).routes.find(saved => saved.id === route.id).workspaceTransition = beforeMarker
  })
  await assert.rejects(service.inspectWorkbenchDeletion(run.id), {code: 'busy'})
  assert.deepEqual((await storedRoute()).workspaceTransition, beforeMarker)
  assert.deepEqual(await fake.native.readDurableEvents(candidate), candidateHistory)
  assert.ok(git('branch', '--list', target.branch))
})

test('DSH can add a removed window back after deleting only its detached Git directory', async t => {
  const {git, fake, service, run} = await gitBranchCleanupFixture(t)
  const route = run.routes[1]
  const session = fake.session(route.sessionId)
  begin(session, 'Keep this chat when the directory is removed')
  end(session, 'The files are clean')
  await service.get(run.id)
  git('-C', route.repoRoot, 'switch', '--detach', 'HEAD')
  const scope = [route.id]
  const [item] = (await service.previewDirectCleanup(run.id, scope)).items
  assert.equal(item.canRemove, true, item.reason)
  await service.setWorkbenchWindowAttached(run.id, route.id, false)
  await service.deleteDirectCleanup(run.id, [item], scope)
  const repeated = (await service.deleteDirectCleanup(run.id, [item], scope)).routes.find(item => item.id === route.id)
  assert.ok(repeated.detachedAt)
  assert.equal(repeated.releasedWorktree.fingerprint, item.fingerprint)
  assert.equal(repeated.releasedWorktree.branch, undefined)
  assert.ok(!session.archived)
  await service.setWorkbenchWindowAttached(run.id, route.id, true)
  await assert.rejects(lstat(route.repoRoot), {code: 'ENOENT'})
  await service.resumeReleasedWorktree(run.id, route.id)
  assert.equal(git('-C', route.repoRoot, 'branch', '--show-current'), '')
  assert.ok(!session.archived)
})

test('DSH refuses to create or switch a checkout while its workbench is archived', async t => {
  const {cwd, git, fake, service, run} = await gitBranchCleanupFixture(t)
  nativeGroupArchive(service, fake)
  const route = run.routes[0]
  begin(fake.session(route.sessionId), 'A conversation to archive')
  end(fake.session(route.sessionId), 'Keep this history')
  await service.get(run.id)
  const receipt = await service.setWorkbenchArchived(run.id, true)
  assert.ok(receipt.archivedAt)
  const before = git('worktree', 'list', '--porcelain')
  await assert.rejects(service.createProjectWorktree(run.id, {mode: 'create', branch: 'audit/archived'}), /已归档/)
  await assert.rejects(service.setWorktree(run.id, route.id, {mode: 'current'}), /已归档/)
  await assert.rejects(service.switchWorktreeBranch(run.id, route.id, 'main'), /已归档/)
  assert.equal(git('worktree', 'list', '--porcelain'), before)
  assert.equal(git('-C', cwd, 'branch', '--show-current'), 'main')
  await service.setWorkbenchArchived(run.id, false, receipt.archivedAt)
  assert.equal((await service.get(run.id)).archivedAt, undefined)
})

test('DSH keeps the local branch by default and deletes a merged one only on explicit opt-in', async t => {
  const {cwd, git, fake, service, run, preview, checkout, commit, branchExists, confirm} = await gitBranchCleanupFixture(t)
  const kept = checkout('keep-merged-branch')
  const removed = checkout('remove-merged-branch')
  await writeFile(join(removed.path, 'saved.txt'), 'saved in main on merge\n')
  git('-C', removed.path, 'add', '--', 'saved.txt')
  const mergedCommit = commit(removed.path, 'Commit the work before merging')
  git('merge', '--ff-only', removed.branch)
  const history = structuredClone(fake.source.events)
  const historyReads = t.mock.method(fake.native, 'readSessionReferences')

  const keepPreview = await preview(kept.path)
  assert.equal(keepPreview.canRemove, true, keepPreview.reason)
  assert.equal(keepPreview.canDeleteBranch, true)
  assert.ok(keepPreview.branchFingerprint)
  // A caller posting a preview item has not checked the optional branch deletion box.
  await service.deleteProjectWorktrees(cwd, [keepPreview], true)
  await assert.rejects(lstat(kept.path), {code: 'ENOENT'})
  assert.equal(branchExists(kept.branch), true)
  assert.ok(!(await service.worktreeOptions(run.id)).resumableBranches.includes(kept.branch))

  const removePreview = await preview(removed.path)
  assert.equal(removePreview.canDeleteBranch, true)
  assert.ok(removePreview.branchFingerprint)
  const result = await confirm(removePreview, true)
  await assert.rejects(lstat(removed.path), {code: 'ENOENT'})
  assert.equal(branchExists(removed.branch), false)
  assert.equal(git('rev-parse', 'main'), mergedCommit)
  assert.equal(await readFile(join(cwd, 'saved.txt'), 'utf8'), 'saved in main on merge\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.deepEqual(fake.source.events, history)
  assert.equal(historyReads.mock.callCount(), 0)
  assert.equal((await confirm(removePreview, true)).notice, result.notice, 'retry preserves the previously confirmed outcome')
  const route = run.routes.find(route => route.repoRoot !== cwd)
  await service.switchWorktreeBranch(run.id, route.id, kept.branch)
  assert.equal(git('-C', route.repoRoot, 'branch', '--show-current'), kept.branch)
})

test('DSH leaves the local branch option out for unmerged, checked out or resumable work', async t => {
  const {root, cwd, git, fake, run, preview, checkout, commit, confirm} = await gitBranchCleanupFixture(t)
  const unmerged = checkout('unmerged-branch')
  commit(unmerged.path, 'Commit outside main')
  const otherCheckout = checkout('branch-checked-out-twice')
  git('worktree', 'add', '--force', '--quiet', '--', join(root, 'same-branch-again'), otherCheckout.branch)
  const ordinary = checkout('ordinary-dsh-history')
  fake.sessions.set('archived-native-history', {cwd: join(ordinary.path, 'child'), archived: true, turn: 0, events: [], queue: []})

  for (const path of [unmerged.path, otherCheckout.path, ordinary.path, run.routes[1].repoRoot]) {
    const item = await preview(path)
    assert.equal(item.canRemove, true, item.reason)
    assert.ok(!item.canDeleteBranch, path)
    assert.equal(item.branchFingerprint, undefined, path)
  }

  // The worktree is gone but its ordinary session still depends on the branch.
  await confirm(await preview(ordinary.path))
  await assert.rejects(lstat(ordinary.path), {code: 'ENOENT'})
  const newLocation = join(root, 'moved-branch-with-released-session')
  git('worktree', 'add', '-q', '--', newLocation, ordinary.branch)
  const protectedBranch = await preview(newLocation)
  assert.equal(protectedBranch.canRemove, true, protectedBranch.reason)
  assert.ok(!protectedBranch.canDeleteBranch)
  assert.equal(protectedBranch.branchFingerprint, undefined)
})

test('DSH preserves both a Git worktree and its local branch if confirmation becomes stale', async t => {
  const {cwd, git, fake, preview, checkout, commit, branchExists, confirm} = await gitBranchCleanupFixture(t)
  const dirty = checkout('file-after-branch-preview')
  const dirtyApproval = await preview(dirty.path)
  assert.equal(dirtyApproval.canDeleteBranch, true)
  const localFile = join(dirty.path, 'new-file.txt')
  await writeFile(localFile, 'preserve this local file\n')
  await assert.rejects(confirm(dirtyApproval, true))
  assert.equal(await readFile(localFile, 'utf8'), 'preserve this local file\n')
  assert.equal(branchExists(dirty.branch), true)

  const attached = checkout('attach-after-branch-preview')
  const attachedApproval = await preview(attached.path)
  assert.equal(attachedApproval.canDeleteBranch, true)
  fake.sessions.set('new-native-continuation', {cwd: attached.path, turn: 0, events: [], queue: []})
  await assert.rejects(confirm(attachedApproval, true))
  assert.ok((await lstat(attached.path)).isDirectory())
  assert.equal(branchExists(attached.branch), true)

  const movedMain = checkout('main-moves-after-branch-preview')
  const base = git('rev-parse', 'main')
  const newHead = commit(movedMain.path, 'Work merged before preview')
  git('merge', '--ff-only', movedMain.branch)
  const changedApproval = await preview(movedMain.path)
  assert.equal(changedApproval.canDeleteBranch, true)
  git('-C', cwd, 'update-ref', 'refs/heads/main', base, newHead)
  await assert.rejects(confirm(changedApproval, true))
  assert.ok((await lstat(movedMain.path)).isDirectory())
  assert.equal(git('rev-parse', `refs/heads/${movedMain.branch}`), newHead)
})

test('DSH reports a retained local branch if it changes after its worktree is removed', async t => {
  const {cwd, git, fake, preview, checkout, commit, confirm} = await gitBranchCleanupFixture(t)
  const selected = checkout('move-branch-during-removal')
  const approvedCommit = git('rev-parse', `refs/heads/${selected.branch}`)
  const replacementCommit = commit(cwd, 'A different commit that is already on main')
  const approval = await preview(selected.path)
  assert.equal(approval.canDeleteBranch, true)

  const originalProof = fake.native.canDeleteWorktreeBranch
  let changedAfterFolderRemoval = false
  t.mock.method(fake.native, 'canDeleteWorktreeBranch', async path => {
    const present = await lstat(path).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error
      return false
    })
    if (!present && path === selected.path && !changedAfterFolderRemoval) {
      assert.equal(git('rev-parse', `refs/heads/${selected.branch}`), approvedCommit,
        'the branch is still present when removal of the directory has finished')
      git('update-ref', `refs/heads/${selected.branch}`, replacementCommit, approvedCommit)
      changedAfterFolderRemoval = true
    }
    return originalProof(path)
  })

  const result = await confirm(approval, true)
  assert.equal(changedAfterFolderRemoval, true)
  assert.deepEqual(result.items, [])
  assert.match(result.notice, /保留.*分支|分支.*保留/)
  await assert.rejects(lstat(selected.path), {code: 'ENOENT'})
  assert.equal(git('rev-parse', `refs/heads/${selected.branch}`), replacementCommit)
  assert.equal(git('rev-parse', 'main'), replacementCommit)
})

test('DSH keeps a removed worktree absent when Git refuses the optional local branch deletion', async t => {
  const {cwd, git, fake, preview, checkout, confirm} = await gitBranchCleanupFixture(t)
  const selected = checkout('lock-branch-after-directory-removal')
  const head = git('rev-parse', `refs/heads/${selected.branch}`)
  const approval = await preview(selected.path)
  assert.equal(approval.canDeleteBranch, true)

  const originalProof = fake.native.canDeleteWorktreeBranch
  const refLock = join(cwd, '.git', 'refs', 'heads', `${selected.branch}.lock`)
  let lockCreated = false
  t.mock.method(fake.native, 'canDeleteWorktreeBranch', async path => {
    const present = await lstat(path).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error
      return false
    })
    if (!present && path === selected.path && !lockCreated) {
      await writeFile(refLock, '', {flag: 'wx'})
      lockCreated = true
    }
    return originalProof(path)
  })

  const result = await confirm(approval, true)
  assert.equal(lockCreated, true)
  assert.deepEqual(result.items, [])
  assert.match(result.notice, /保留.*分支|分支.*保留/)
  await assert.rejects(lstat(selected.path), {code: 'ENOENT'})
  assert.equal(git('rev-parse', `refs/heads/${selected.branch}`), head)
})

test('DSH keeps a worktree when a new detached commit appears during the final activity check', async t => {
  const {git, fake, preview, checkout, commit, confirm} = await gitBranchCleanupFixture(t)
  const selected = checkout('detached-commit-after-confirmation')
  const approval = await preview(selected.path)
  assert.equal(approval.canRemove, true, approval.reason)
  let detachedCommit
  const original = fake.native.readActiveWorktreeReferences
  t.mock.method(fake.native, 'readActiveWorktreeReferences', async path => {
    if (path === selected.path && !detachedCommit) {
      git('-C', path, 'switch', '-q', '--detach')
      detachedCommit = commit(path, 'A new unpublished commit')
    }
    return original(path)
  })

  await assert.rejects(confirm(approval), /保留.*提交|状态已变化/)
  assert.ok(detachedCommit)
  assert.equal(git('-C', selected.path, 'rev-parse', 'HEAD'), detachedCommit)
  assert.ok((await lstat(selected.path)).isDirectory())
})

test('DSH uses native branch protection for a concurrent rebase after its worktree is removed', async t => {
  const {root, cwd, git, fake, preview, checkout, commit, confirm} = await gitBranchCleanupFixture(t)
  const selected = checkout('branch-rebases-after-directory-removal')
  const onto = 'conflicting-target'
  git('branch', onto)
  await writeFile(join(selected.path, 'overlap.txt'), 'window side\n')
  git('-C', selected.path, 'add', 'overlap.txt')
  const tip = commit(selected.path, 'Window change')
  git('restore', '--', 'README.md')
  git('merge', '--ff-only', selected.branch)
  const holder = join(root, 'rebase-holder')
  git('worktree', 'add', '-q', '--', holder, onto)
  await writeFile(join(holder, 'overlap.txt'), 'conflicting side\n')
  git('-C', holder, 'add', 'overlap.txt')
  commit(holder, 'Conflicting change')
  const approval = await preview(selected.path)
  assert.equal(approval.canDeleteBranch, true, approval.reason)

  const original = fake.native.canDeleteWorktreeBranch
  let started = false
  t.mock.method(fake.native, 'canDeleteWorktreeBranch', async path => {
    if (path === selected.path && !started && !await lstat(path).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error
      return false
    })) {
      git('-C', holder, 'switch', '-q', selected.branch)
      assert.throws(() => execFileSync('git', ['-C', holder, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
        '-c', 'commit.gpgSign=false', 'rebase', onto], {cwd, stdio: 'pipe'}), {status: 1})
      started = true
    }
    return original(path)
  })

  const result = await confirm(approval, true)
  assert.equal(started, true)
  assert.equal(git('-C', holder, 'branch', '--show-current'), '')
  assert.equal(git('-C', holder, 'rev-parse', 'REBASE_HEAD'), tip)
  assert.match(result.notice, /保留.*分支|分支.*保留/)
  assert.equal(git('rev-parse', `refs/heads/${selected.branch}`), tip)
  await assert.rejects(lstat(selected.path), {code: 'ENOENT'})
})

test('DSH deletes an idle Git worktree and recreates it for a native session only on continuation', async t => {
  const {root, cwd, git, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const external = join(root, 'created-directly-with-git')
  const sibling = join(root, 'another-linked-worktree')
  const branch = 'feature/external-work'
  git('worktree', 'add', '-qb', branch, '--', external)
  git('worktree', 'add', '-qb', 'feature/sibling', '--', sibling)
  const nativeCwd = join(external, 'source')
  await mkdir(nativeCwd)
  await writeFile(join(nativeCwd, 'saved.txt'), 'committed outside Qask\n')
  git('-C', external, 'add', '--', 'source/saved.txt')
  git('-C', external, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Save the external work')
  const externalHead = git('-C', external, 'rev-parse', 'HEAD')
  const mainHead = git('rev-parse', 'HEAD')
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'dual', clientRequestId: 'external-git-worktree', cwd})).id)
  assert.equal((await shared.worktreeOptions(run.id)).worktrees.find(tree => tree.path === external).cleanupId, undefined)
  const available = (await service.worktreeOptions(run.id)).worktrees
  assert.equal(available.find(tree => tree.path === cwd).cleanupId, undefined)
  const occupied = run.routes.find(route => route.repoRoot && route.repoRoot !== cwd)
  assert.ok(occupied)
  const id = available.find(tree => tree.path === external).cleanupId
  assert.ok(id)
  const nativeSessionId = 'native-session-with-external-worktree'
  const nativeSession = {cwd: nativeCwd, turn: 0, events: [], queue: []}
  begin(nativeSession, 'Work on this branch')
  end(nativeSession, 'Changes committed')
  fake.sessions.set(nativeSessionId, nativeSession)
  const siblingSession = {cwd: sibling, turn: 0, events: [], queue: []}
  begin(siblingSession, 'An unrelated worktree is still busy')
  fake.sessions.set('native-session-on-sibling-worktree', siblingSession)
  const history = structuredClone(nativeSession.events)
  const historyReferences = t.mock.method(fake.native, 'readSessionReferences')
  const liveReferences = t.mock.method(fake.native, 'readActiveWorktreeReferences')
  const {items: [item, extra]} = await service.previewDirectProjectCleanup(cwd, id)
  assert.equal(extra, undefined)
  assert.equal(item.path, external)
  assert.equal(item.branch, branch)
  assert.equal(item.state, 'git')
  assert.equal(item.canRemove, true, item.reason)
  assert.ok(item.fingerprint)
  const state = await service.store.read()
  assert.ok(!(state.projectWorktrees ?? []).some(tree => tree.path === external), 'reading the Git registration needs no saved allocation')
  const cleanupProbe = t.mock.method(service, 'projectCleanupEntries')
  const {items, notice} = await service.deleteProjectWorktrees(cwd, [item], true)
  assert.deepEqual(items, [])
  assert.ok(notice.includes(branch))
  assert.ok(cleanupProbe.mock.calls.every(({arguments: [, selected]}) => selected?.size === 1 && selected.has(item.id)),
    'direct deletion does not preview other project worktrees')
  assert.equal(historyReferences.mock.callCount(), 0)
  assert.ok(liveReferences.mock.callCount() >= 2, 'preview and confirmation both check current use')
  assert.ok(liveReferences.mock.calls.every(({arguments: [path]}) => path === external))

  await assert.rejects(readFile(join(nativeCwd, 'saved.txt')), {code: 'ENOENT'})
  assert.equal(git('rev-parse', `refs/heads/${branch}`), externalHead)
  assert.equal(git('show', `${branch}:source/saved.txt`), 'committed outside Qask')
  assert.equal(git('rev-parse', 'HEAD'), mainHead)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.equal(await readFile(join(sibling, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(await readFile(join(occupied.repoRoot, 'README.md'), 'utf8'), 'common original\n')
  assert.ok(!(await service.worktreeOptions(run.id)).worktrees.some(tree => tree.path === external))

  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  assert.deepEqual(await restarted.native.readEvents(nativeSessionId), history)
  await assert.rejects(lstat(external), {code: 'ENOENT'}, 'reading the conversation leaves its checkout absent')
  const background = t.mock.fn()
  await assert.rejects(restarted.withWorktreeContinuation(nativeSession.cwd, background, false), /工作树|继续/)
  assert.equal(background.mock.callCount(), 0)
  await assert.rejects(lstat(external), {code: 'ENOENT'}, 'background activity does not recreate the checkout')
  const otherTree = await restarted.withWorktreeContinuation(sibling, async () => 'unrelated message admitted', false)
  assert.equal(otherTree, 'unrelated message admitted')
  const send = message => restarted.withWorktreeContinuation(nativeSession.cwd, async () => {
    assert.equal(git('-C', external, 'branch', '--show-current'), branch)
    assert.equal(git('-C', external, 'rev-parse', 'HEAD'), externalHead)
    assert.equal(await readFile(join(nativeCwd, 'saved.txt'), 'utf8'), 'committed outside Qask\n')
    return message
  }, true)
  assert.deepEqual(await Promise.all([send('first message'), send('second message')]), ['first message', 'second message'])
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line === `worktree ${external}`).length, 1)
  assert.deepEqual(await restarted.native.readEvents(nativeSessionId), history)
  assert.equal(fake.session(nativeSessionId).archived, undefined)
})

test('DSH releases a bound worktree directory and reconstructs it only when the original conversation resumes', async t => {
  const {root, cwd, git, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const open = async clientRequestId => service.get((await service.openStandalone({nativeWorkbench: true,
    requireGitChoice: true, layout: 'dual', clientRequestId, cwd})).id)
  const owner = await open('release-bound-worktree')
  const viewer = await open('release-from-another-workbench')
  const route = owner.routes[1]
  assert.ok(route.repoRoot && route.repoRoot !== cwd && route.branch)
  fake.session(route.sessionId).model = modelA
  const committed = join(route.cwd, 'keep-committed.txt')
  await writeFile(committed, 'part of the original branch\n')
  git('-C', route.cwd, 'add', '--', 'keep-committed.txt')
  git('-C', route.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Save work before releasing the checkout')
  const commit = git('-C', route.cwd, 'rev-parse', 'HEAD')
  const result = await completePlan(service, fake, owner.id, route, 'bound-history', 'Keep this conversation')
  assert.ok(result)
  const history = structuredClone(fake.session(route.sessionId).events)
  const childSessionId = 'bound-worktree-finished-child'
  const childSession = {cwd: route.cwd, turn: 0, events: [], queue: []}
  begin(childSession, 'Read the branch', 'child-task')
  end(childSession, 'Completed the read-only task')
  fake.sessions.set(childSessionId, childSession)
  fake.session(route.sessionId).children = [{sessionId: childSessionId, parentSessionId: route.sessionId,
    status: 'completed', active: false}]
  const childHistory = structuredClone(childSession.events)
  const tree = (await service.worktreeOptions(viewer.id)).worktrees.find(item => item.path === route.repoRoot)
  assert.ok(tree?.cleanupId)
  assert.equal(tree.releasable, true)
  const observeProbe = t.mock.method(fake.native, 'observe')
  const familyProbe = t.mock.method(fake.native, 'readCandidateArchiveTree')
  const historyReferences = t.mock.method(fake.native, 'readSessionReferences')
  const liveReferences = t.mock.method(fake.native, 'readActiveWorktreeReferences')
  const projectPreviewProbe = t.mock.method(service, 'projectCleanupEntries')
  const {items: [preview, extra]} = await service.previewDirectProjectCleanup(cwd, tree.cleanupId)
  assert.equal(extra, undefined)
  assert.equal(preview.canRemove, true, preview.reason)
  assert.equal(preview.path, route.repoRoot)
  assert.equal(preview.branch, route.branch)

  const removed = await service.deleteProjectWorktrees(cwd, [preview], true)
  assert.ok(removed.notice.includes(route.branch))
  assert.deepEqual(await service.deleteProjectWorktrees(cwd, [preview], true), removed, 'retrying the same confirmed deletion is safe')
  assert.equal(projectPreviewProbe.mock.callCount(), 0)
  assert.equal(observeProbe.mock.callCount(), 0)
  assert.equal(familyProbe.mock.callCount(), 0)
  assert.equal(historyReferences.mock.callCount(), 0)
  assert.ok(liveReferences.mock.callCount() >= 2, 'preview and confirmation both check current use')
  assert.ok(liveReferences.mock.calls.every(({arguments: [path]}) => path === route.repoRoot))
  observeProbe.mock.restore()
  familyProbe.mock.restore()
  await assert.rejects(readFile(committed), {code: 'ENOENT'})
  assert.equal(git('rev-parse', `refs/heads/${route.branch}`), commit)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.equal((await service.worktreeOptions(viewer.id)).worktrees.some(item => item.path === route.repoRoot), false)

  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const stored = (await restarted.get(owner.id)).routes.find(item => item.id === route.id)
  assert.equal(stored.releasedWorktree?.path, route.repoRoot)
  assert.equal(stored.releasedWorktree?.branch, route.branch)
  assert.equal(stored.releasedWorktree?.commit, commit)
  assert.equal(stored.releasedWorktree?.pending, undefined)
  assert.equal(stored.sessionId, route.sessionId)
  assert.equal(stored.result.id, result.id)
  assert.ok((await restarted.workbenches(cwd)).find(group => group.id === owner.id)?.members.some(member => member.sessionId === route.sessionId))
  assert.deepEqual(await fake.native.readEvents(route.sessionId), history)
  assert.deepEqual(await fake.native.readEvents(childSessionId), childHistory)
  assert.equal(fake.session(route.sessionId).archived, undefined)
  assert.equal(fake.session(childSessionId).archived, undefined)
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  await assert.rejects(readFile(committed), {code: 'ENOENT'}, 'reading history does not create a checkout')
  await assert.rejects(restarted.checkFollowup(owner.id, [route.id]), /工作树/)

  const elsewhere = join(root, 'same-branch-elsewhere')
  git('worktree', 'add', '-q', '--', elsewhere, route.branch)
  await assert.rejects(restarted.resumeReleasedWorktree(owner.id, route.id), /检出|工作树/)
  assert.equal(await readFile(join(elsewhere, 'keep-committed.txt'), 'utf8'), 'part of the original branch\n')
  await assert.rejects(readFile(committed), {code: 'ENOENT'})
  await writeFile(join(elsewhere, 'branch-tip.txt'), 'another commit on the preserved branch\n')
  git('-C', elsewhere, 'add', '--', 'branch-tip.txt')
  git('-C', elsewhere, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Advance the preserved branch')
  const branchTip = git('-C', elsewhere, 'rev-parse', 'HEAD')
  git('worktree', 'remove', '--', elsewhere)

  git('update-ref', '-d', `refs/heads/${route.branch}`, branchTip)
  await assert.rejects(restarted.resumeReleasedWorktree(owner.id, route.id), /分支/)
  await assert.rejects(readFile(committed), {code: 'ENOENT'})
  git('update-ref', `refs/heads/${route.branch}`, branchTip)

  await mkdir(route.repoRoot)
  const replacement = join(route.repoRoot, 'unrelated.txt')
  await writeFile(replacement, 'another directory is here now\n')
  await assert.rejects(restarted.resumeReleasedWorktree(owner.id, route.id), /目录|占用/)
  assert.equal(await readFile(replacement, 'utf8'), 'another directory is here now\n')
  await rm(route.repoRoot, {recursive: true})

  const resumed = (await restarted.resumeReleasedWorktree(owner.id, route.id)).routes.find(item => item.id === route.id)
  assert.equal(resumed.releasedWorktree, undefined)
  assert.equal(resumed.sessionId, route.sessionId)
  assert.equal(resumed.cwd, route.cwd)
  assert.equal(resumed.result.id, result.id)
  assert.equal(git('-C', route.cwd, 'branch', '--show-current'), route.branch)
  assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), branchTip)
  assert.equal(await readFile(committed, 'utf8'), 'part of the original branch\n')
  assert.equal(await readFile(join(route.cwd, 'branch-tip.txt'), 'utf8'), 'another commit on the preserved branch\n')
  assert.deepEqual(await fake.native.readEvents(route.sessionId), history)
  assert.deepEqual(await fake.native.readEvents(childSessionId), childHistory)
  assert.deepEqual(await restarted.checkFollowup(owner.id, [route.id]), {ready: true})

  await restarted.setWorkbenchWindowAttached(owner.id, route.id, false)
  const detached = (await restarted.worktreeOptions(owner.id)).worktrees.find(item => item.path === route.repoRoot)
  assert.equal(detached?.releasable, true)
  assert.equal(detached.inUse, route.title)
  const {items: [detachedPreview]} = await restarted.previewDirectProjectCleanup(cwd, detached.cleanupId)
  assert.equal(detachedPreview.canRemove, true, detachedPreview.reason)
  await restarted.deleteProjectWorktrees(cwd, [detachedPreview], true)
  assert.deepEqual(await fake.native.readEvents(route.sessionId), history)
  const reattached = (await restarted.setWorkbenchWindowAttached(owner.id, route.id, true)).routes.find(item => item.id === route.id)
  assert.equal(reattached.detachedAt, undefined)
  assert.equal(reattached.sessionId, route.sessionId)
  assert.equal(reattached.releasedWorktree?.branch, route.branch)
  await assert.rejects(readFile(committed), {code: 'ENOENT'}, 'attaching for history does not create the directory')
})

test('DSH rebuilds a clean checkout once for multiple idle workbench windows', async t => {
  const {cwd, git, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const open = async clientRequestId => service.get((await service.openStandalone({nativeWorkbench: true,
    requireGitChoice: true, layout: 'dual', clientRequestId, cwd})).id)
  const owner = await open('shared-checkout-owner')
  const viewer = await open('shared-checkout-viewer')
  const route = owner.routes[1]
  await service.setWorktree(viewer.id, viewer.routes[1].id, {mode: 'current'})
  const borrower = (await service.setWorktree(viewer.id, viewer.routes[1].id, {mode: 'existing', path: route.repoRoot})).routes[1]
  assert.equal(borrower.repoRoot, route.repoRoot)
  const sessionIds = [route.sessionId, borrower.sessionId]
  const histories = await Promise.all(sessionIds.map(id => fake.native.readEvents(id)))

  const id = (await service.worktreeOptions(viewer.id)).worktrees.find(item => item.path === route.repoRoot)?.cleanupId
  assert.ok(id)
  const {items: [item]} = await service.previewDirectProjectCleanup(cwd, id)
  assert.equal(item.canRemove, true, item.reason)
  await service.deleteProjectWorktrees(cwd, [item], true)
  const windows = async () => Promise.all([owner.id, viewer.id].map(async runId => (await service.get(runId)).routes[1]))
  assert.ok((await windows()).every(window => window.releasedWorktree?.path === route.repoRoot))
  await assert.rejects(lstat(route.repoRoot), {code: 'ENOENT'})

  await service.resumeReleasedWorktree(viewer.id, borrower.id)
  assert.deepEqual((await windows()).map(window => window.sessionId), sessionIds)
  assert.ok((await windows()).every(window => window.releasedWorktree === undefined))
  assert.equal(git('-C', route.repoRoot, 'branch', '--show-current'), route.branch)
  assert.deepEqual(await Promise.all(sessionIds.map(id => fake.native.readEvents(id))), histories)
})

test('DSH releases and resumes a bound worktree after its recorded device number changes', async t => {
  const {root, cwd, git, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const owner = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'dual', clientRequestId: 'release-bound-worktree-after-device-change', cwd})).id)
  const route = owner.routes[1]
  assert.ok(route.repoRoot && route.repoRoot !== cwd && route.branch)
  fake.session(route.sessionId).model = modelA
  await completePlan(service, fake, owner.id, route, 'remounted-worktree-history', 'Preserve this conversation')
  const history = structuredClone(fake.session(route.sessionId).events)
  const commonDir = await realpath(git('rev-parse', '--path-format=absolute', '--git-common-dir'))
  const repoInfo = await lstat(commonDir, {bigint: true})
  const checkoutInfo = await lstat(route.repoRoot, {bigint: true})
  assert.equal(repoInfo.dev, checkoutInfo.dev)
  const oldDevice = repoInfo.dev + 1n
  const legacyRepositoryIdentity = inode => createHash('sha256')
    .update(JSON.stringify([commonDir, String(oldDevice), String(inode)])).digest('hex')
  const oldRepositoryIdentity = legacyRepositoryIdentity(repoInfo.ino)
  const oldDirectoryIdentity = `${oldDevice}:${checkoutInfo.ino}`
  const savedRoute = db => db.runs.find(run => run.id === owner.id).routes.find(item => item.id === route.id)
  const saveLegacyBinding = (repositoryIdentity, directoryIdentity) => service.store.update(db => {
    Object.assign(savedRoute(db).allocatedWorktree.linked, {repositoryIdentity, directoryIdentity})
  })

  const tree = (await service.worktreeOptions(owner.id)).worktrees.find(item => item.path === route.repoRoot)
  assert.ok(tree?.cleanupId)
  const preview = async () => (await service.previewDirectProjectCleanup(cwd, tree.cleanupId)).items[0]
  await saveLegacyBinding(legacyRepositoryIdentity(repoInfo.ino + 1n), oldDirectoryIdentity)
  assert.equal((await preview()).canRemove, false, 'a different repository inode falls outside the device-rename fallback')
  await saveLegacyBinding(oldRepositoryIdentity, oldDirectoryIdentity)

  const displaced = join(root, 'displaced-checkout')
  git('worktree', 'move', '--', route.repoRoot, displaced)
  git('-C', displaced, 'switch', '-q', '--detach')
  git('worktree', 'add', '-q', '--', route.repoRoot, route.branch)
  assert.notEqual((await lstat(route.repoRoot, {bigint: true})).ino, checkoutInfo.ino)
  assert.equal((await preview()).canRemove, false, 'Git registration cannot authorize a replacement checkout at the saved path')
  git('worktree', 'remove', '--', route.repoRoot)
  git('-C', displaced, 'switch', '-q', route.branch)
  git('worktree', 'move', '--', displaced, route.repoRoot)

  const confirmed = await preview()
  assert.equal(confirmed.canRemove, true, confirmed.reason)
  assert.equal(confirmed.sessionId, route.sessionId)
  const previewed = savedRoute(await service.store.read())
  assert.equal(previewed.allocatedWorktree.linked.directoryIdentity, oldDirectoryIdentity)
  assert.equal(previewed.allocatedWorktree.linked.repositoryIdentity, oldRepositoryIdentity)
  const branchRef = `refs/heads/${route.branch}`
  const branchTip = git('rev-parse', branchRef)
  const removed = await service.deleteProjectWorktrees(cwd, [confirmed], true)
  assert.ok(removed.notice.includes(route.branch))
  await assert.rejects(lstat(route.repoRoot), {code: 'ENOENT'})
  assert.equal(git('rev-parse', branchRef), branchTip)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  assert.deepEqual(await fake.native.readEvents(route.sessionId), history)
  assert.equal(fake.session(route.sessionId).archived, undefined)

  const release = savedRoute(await service.store.read()).releasedWorktree
  assert.ok(release)
  if (checkoutInfo.ino > 0n && checkoutInfo.birthtimeNs > 0n) assert.ok(release.durableDirectoryIdentity)
  if (repoInfo.birthtimeNs > 0n) {
    assert.ok(release.durableRepositoryIdentity)
    const wrongIdentity = release.durableRepositoryIdentity.replace(/[0-9a-f]$/, digit => digit === '0' ? '1' : '0')
    assert.notEqual(wrongIdentity, release.durableRepositoryIdentity)
    await service.store.update(db => {
      db.releasedGitCheckouts[tree.cleanupId].durableRepositoryIdentity = wrongIdentity
      savedRoute(db).releasedWorktree.durableRepositoryIdentity = wrongIdentity
    })
    await assert.rejects(service.resumeReleasedWorktree(owner.id, route.id), /工作树|仓库|绑定/)
    await assert.rejects(lstat(route.repoRoot), {code: 'ENOENT'})
    await service.store.update(db => {
      // An installed older version only saved the release on its workbench route.
      delete db.releasedGitCheckouts[tree.cleanupId]
      const saved = savedRoute(db)
      saved.releasedWorktree.durableRepositoryIdentity = release.durableRepositoryIdentity
      saved.releasedWorktree.repositoryIdentity = oldRepositoryIdentity
      saved.allocatedWorktree.linked.repositoryIdentity = oldRepositoryIdentity
    })
  }

  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const resumed = (await restarted.resumeReleasedWorktree(owner.id, route.id)).routes.find(item => item.id === route.id)
  assert.equal(resumed.releasedWorktree, undefined)
  assert.equal(resumed.sessionId, route.sessionId)
  assert.equal(resumed.cwd, route.cwd)
  assert.equal(git('-C', route.cwd, 'branch', '--show-current'), route.branch)
  assert.equal(git('-C', route.cwd, 'rev-parse', 'HEAD'), branchTip)
  assert.deepEqual(await fake.native.readEvents(route.sessionId), history)
})

test('DSH protects a bound worktree with local changes or active work and allows idle shared history', async t => {
  const {cwd, git, fake, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const owner = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'dual', clientRequestId: 'protect-bound-worktree', cwd})).id)
  const route = owner.routes[1]
  const id = (await service.worktreeOptions(owner.id)).worktrees.find(item => item.path === route.repoRoot)?.cleanupId
  assert.ok(id)
  const preview = async () => (await service.previewDirectProjectCleanup(cwd, id)).items[0]
  const approved = await preview()
  assert.equal(approved.canRemove, true, approved.reason)

  const tracked = join(route.cwd, 'README.md')
  await writeFile(tracked, 'uncommitted edits\n')
  const dirty = await preview()
  assert.equal(dirty.canRemove, false)
  assert.match(dirty.reason, /未提交|本地文件/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [approved], true))
  assert.equal(await readFile(tracked, 'utf8'), 'uncommitted edits\n')
  git('-C', route.cwd, 'restore', '--', 'README.md')

  const untracked = join(route.cwd, 'untouched-draft.txt')
  await writeFile(untracked, 'an untracked draft\n')
  assert.equal((await preview()).canRemove, false)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [approved], true))
  assert.equal(await readFile(untracked, 'utf8'), 'an untracked draft\n')
  await rm(untracked)

  const inProgress = await preview()
  begin(fake.session(route.sessionId), 'A turn starts after confirmation')
  const busy = await preview()
  assert.equal(busy.canRemove, false)
  assert.match(busy.reason, /运行|排队|空闲|占用/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [inProgress], true))
  assert.equal(await readFile(tracked, 'utf8'), 'common original\n')
  end(fake.session(route.sessionId), 'The turn finishes')

  const beforeShared = await preview()
  assert.equal(beforeShared.canRemove, true, beforeShared.reason)
  const second = 'bound-worktree-shared-with-native-session'
  const secondSession = {cwd: route.cwd, turn: 0, events: [], queue: []}
  fake.sessions.set(second, secondSession)
  begin(secondSession, 'The regular session is working here')
  const activeTree = await preview()
  assert.equal(activeTree.canRemove, false)
  assert.match(activeTree.reason, /会话|运行|排队|占用/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [beforeShared], true))
  end(secondSession, 'Finished working')

  secondSession.queue.push({id: 'pending-on-the-shared-checkout'})
  const queuedTree = await preview()
  assert.equal(queuedTree.canRemove, false)
  assert.match(queuedTree.reason, /会话|运行|排队|占用/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [beforeShared], true))
  assert.equal(await readFile(tracked, 'utf8'), 'common original\n')
  secondSession.queue.length = 0

  const history = structuredClone(secondSession.events)
  const sharedTree = await preview()
  assert.equal(sharedTree.canRemove, true, sharedTree.reason)
  await service.deleteProjectWorktrees(cwd, [sharedTree], true)
  assert.equal((await service.get(owner.id)).routes.find(item => item.id === route.id).releasedWorktree?.branch, route.branch)
  assert.equal(fake.session(route.sessionId).archived, undefined)
  assert.deepEqual(await fake.native.readEvents(second), history)
  assert.equal(fake.session(second).archived, undefined)
  await assert.rejects(lstat(route.cwd), {code: 'ENOENT'})
  await service.withWorktreeContinuation(secondSession.cwd, async () => {
    assert.equal(git('-C', route.cwd, 'branch', '--show-current'), route.branch)
    assert.equal(await readFile(tracked, 'utf8'), 'common original\n')
  }, true)
  assert.equal((await service.get(owner.id)).routes.find(item => item.id === route.id).releasedWorktree, undefined)
  assert.deepEqual(await fake.native.readEvents(second), history)
})

test('DSH refuses deletion when a linked Git worktree changes or is in use', async t => {
  const {root, cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const external = join(root, 'linked-with-safety-checks')
  git('worktree', 'add', '-qb', 'feature/safe-external', '--', external)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'dual', clientRequestId: 'external-git-worktree-safety', cwd})).id)
  const id = (await service.worktreeOptions(run.id)).worktrees.find(tree => tree.path === external).cleanupId
  assert.ok(id)
  const preview = async () => (await service.previewDirectProjectCleanup(cwd, id)).items[0]
  const approved = await preview()
  assert.equal(approved.canRemove, true, approved.reason)
  const unrelated = join(root, 'different-repository')
  git('clone', '-q', '--', cwd, unrelated)
  await assert.rejects(service.deleteProjectWorktrees(unrelated, [approved], true))
  assert.equal(await readFile(join(external, 'README.md'), 'utf8'), 'common original\n')

  const untracked = join(external, 'keep-locally.txt')
  await writeFile(untracked, 'working notes\n')
  const dirty = await preview()
  assert.equal(dirty.canRemove, false)
  assert.match(dirty.reason, /未提交|未跟踪|本地文件/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [approved], true))
  assert.equal(await readFile(untracked, 'utf8'), 'working notes\n')
  await rm(untracked)

  const ignored = join(external, 'ignored-build-output')
  await writeFile(join(cwd, '.git', 'info', 'exclude'), '/ignored-build-output\n')
  await writeFile(ignored, 'ignored but still valuable\n')
  assert.equal(git('-C', external, 'check-ignore', 'ignored-build-output'), 'ignored-build-output')
  const ignoredProof = await preview()
  assert.equal(ignoredProof.canRemove, false)
  assert.match(ignoredProof.reason, /忽略|本地文件/)
  await rm(ignored)

  git('worktree', 'lock', '--reason', 'test removal protection', '--', external)
  const locked = await preview()
  assert.equal(locked.canRemove, false)
  assert.match(locked.reason, /锁/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [approved], true))
  git('worktree', 'unlock', '--', external)

  const nativeSessionId = 'native-session-outside-qask'
  const nativeSession = {cwd: external, turn: 0, events: [], queue: []}
  fake.sessions.set(nativeSessionId, nativeSession)
  begin(nativeSession, 'An ordinary conversation is working here')
  const inUse = await preview()
  assert.equal(inUse.canRemove, false)
  assert.match(inUse.reason, /会话|使用|运行|排队|占用/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [approved], true))
  assert.ok(fake.sessions.has(nativeSessionId))
  end(nativeSession, 'Finished working here')
  assert.equal((await preview()).canRemove, true)

  const terminal = spawn(process.execPath, ['-e', 'setInterval(() => {}, 30_000)'], {cwd: external, stdio: 'ignore'})
  const terminalExit = once(terminal, 'close')
  try {
    await once(terminal, 'spawn')
    const processOccupied = await preview()
    assert.equal(processOccupied.canRemove, false)
    assert.match(processOccupied.reason, /进程|占用/)
    await assert.rejects(service.deleteProjectWorktrees(cwd, [approved], true))
    assert.equal(await readFile(join(external, 'README.md'), 'utf8'), 'common original\n')
  } finally {
    terminal.kill()
    await terminalExit
  }

  shared.ctx.workspaceRegistry = {list: async () => [{path: external}]}
  const registeredProject = await preview()
  assert.equal(registeredProject.canRemove, false)
  assert.match(registeredProject.reason, /项目/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [approved], true))
  delete shared.ctx.workspaceRegistry

  const beforeCommit = await preview()
  assert.equal(beforeCommit.canRemove, true, beforeCommit.reason)
  git('-C', external, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'Change after confirmation')
  await assert.rejects(service.deleteProjectWorktrees(cwd, [beforeCommit], true), {code: 'stale-preview'})

  git('-C', external, 'switch', '-q', '--detach')
  const detached = await preview()
  assert.equal(detached.canRemove, true, detached.reason)
  git('-C', external, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'A commit whose only reference is the checkout')
  const unpreserved = await preview()
  assert.equal(unpreserved.canRemove, false)
  assert.match(unpreserved.reason, /提交/)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [detached], true))
  assert.equal(await readFile(join(external, 'README.md'), 'utf8'), 'common original\n')

  const savedDetachedHead = git('-C', external, 'rev-parse', 'HEAD')
  git('tag', 'preserve-detached-commit', savedDetachedHead)
  const saved = await preview()
  assert.equal(saved.canRemove, true, saved.reason)
  await service.deleteProjectWorktrees(cwd, [saved], true)
  await assert.rejects(lstat(external), {code: 'ENOENT'})
  await service.withWorktreeContinuation(nativeSession.cwd, async () => {
    assert.equal(git('-C', external, 'rev-parse', 'HEAD'), savedDetachedHead)
    assert.equal(git('-C', external, 'branch', '--show-current'), '')
  }, true)
})

test('project cleanup deletes a detached unmerged checkout while its combination stays archived', async t => {
  const {root, cwd, service, fake, git} = await fixture(t)
  const {archived, changes} = nativeGroupArchive(service, fake)
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'quad', clientRequestId: 'archived-project-cleanup', cwd})).id)
  const [keep, discard, dirty, other] = run.routes
  const keepSession = fake.session(keep.sessionId)
  begin(keepSession, 'A conversation to keep with the group', 'keep-archived-group')
  end(keepSession, 'Keep the history')
  await service.get(run.id)
  await service.resizeWorkbench(run.id, 'dual', run.routes.map(route => route.id), [discard.id, dirty.id])
  const dirtyPath = join(dirty.cwd, 'local.txt')
  await writeFile(dirtyPath, 'unsaved in the detached checkout\n')
  const main = git('rev-parse', 'HEAD')
  const candidateFile = 'candidate.txt'
  const commitCandidate = () => git('-C', discard.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Save in the local candidate branch')
  await writeFile(join(discard.cwd, candidateFile), 'first saved candidate\n')
  git('-C', discard.cwd, 'add', '--', candidateFile)
  commitCandidate()

  const receipt = await service.setWorkbenchArchived(run.id, true)
  assert.ok(receipt.archivedAt)
  const groupArchive = [...archived]
  const groupChanges = changes.length
  assert.ok(archived.has(keep.sessionId))
  assert.equal(archived.has(discard.sessionId), false)
  const items = async () => (await service.previewDirectProjectCleanup(cwd)).items
  const before = await items()
  const oldProof = before.find(item => item.routeId === discard.id)
  assert.equal(oldProof.canRemove, true, oldProof.reason)
  assert.equal(oldProof.branch, discard.branch)
  assert.match(before.find(item => item.routeId === dirty.id).reason, /未提交改动/)
  assert.ok(!before.some(item => [keep.id, other.id].includes(item.routeId)), 'project cleanup excludes windows still attached')

  await writeFile(join(discard.cwd, candidateFile), 'second saved candidate\n')
  git('-C', discard.cwd, 'add', '--', candidateFile)
  commitCandidate()
  const commit = git('-C', discard.cwd, 'rev-parse', 'HEAD')
  assert.notEqual(commit, main)
  await assert.rejects(service.deleteProjectWorktrees(cwd, [oldProof]), {code: 'stale-preview'})
  assert.equal(fake.session(discard.sessionId).archived, undefined)
  const approved = (await items()).find(item => item.routeId === discard.id)
  const result = await service.deleteProjectWorktrees(cwd, [approved])
  assert.equal(result.items.some(item => item.routeId === discard.id), false)
  assert.ok(result.items.some(item => item.routeId === dirty.id), 'project cleanup still returns the remaining entries')
  assert.ok(result.notice.includes(discard.branch))
  assert.deepEqual([...archived], groupArchive)
  assert.equal(changes.length, groupChanges, 'project cleanup does not touch the group archive receipt')
  const saved = await service.get(run.id)
  assert.equal(saved.archivedAt, receipt.archivedAt)
  assert.ok(saved.routes.find(route => route.id === discard.id).purgedAt)
  assert.equal(fake.session(discard.sessionId).archived, true)
  assert.equal(git('rev-parse', 'HEAD'), main)
  assert.equal(git('rev-parse', `refs/heads/${discard.branch}`), commit)
  assert.ok(!git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${discard.cwd}`))
  await assert.rejects(readFile(join(discard.cwd, candidateFile)), {code: 'ENOENT'})
  assert.equal(await readFile(dirtyPath, 'utf8'), 'unsaved in the detached checkout\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')

  await service.forgetSession(discard.sessionId, async () => { fake.sessions.delete(discard.sessionId) })
  assert.equal((await items()).some(item => item.routeId === discard.id), false)
  assert.equal((await service.get(run.id)).archivedAt, receipt.archivedAt)

  const reopened = join(root, 'reopened-candidate')
  git('worktree', 'add', '-q', '--', reopened, discard.branch)
  assert.equal(await readFile(join(reopened, candidateFile), 'utf8'), 'second saved candidate\n')
})

test('project cleanup preserves the unmerged branch of a worktree left behind when switching directories', async t => {
  const {cwd, service: shared, options, fake, git} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    layout: 'dual', clientRequestId: 'retained-unmerged-project-cleanup', cwd})).id)
  const original = run.routes[1]
  await writeFile(join(original.cwd, 'retained.txt'), 'finished alternative\n')
  git('-C', original.cwd, 'add', '--', 'retained.txt')
  git('-C', original.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false',
    'commit', '-qm', 'Save the alternative')
  const savedCommit = git('-C', original.cwd, 'rev-parse', 'HEAD')
  const swapped = await service.setWorktree(run.id, original.id, {mode: 'current'})
  const currentRoute = swapped.routes[1]
  assert.equal(currentRoute.cwd, cwd)
  const {items} = await service.previewDirectProjectCleanup(cwd)
  const old = items.find(item => item.path === original.cwd)
  assert.ok(old.worktreeId)
  assert.equal(old.canRemove, true, old.reason)
  const result = await service.deleteProjectWorktrees(cwd, [old])
  assert.equal(result.items.some(item => item.id === old.id), false)
  assert.ok(result.notice.includes(original.branch))
  assert.equal(git('rev-parse', `refs/heads/${original.branch}`), savedCommit)
  assert.equal(git('show', `${original.branch}:retained.txt`), 'finished alternative')
  await assert.rejects(readFile(join(original.cwd, 'retained.txt')), {code: 'ENOENT'})
  assert.equal(fake.session(currentRoute.sessionId).archived, undefined)
  assert.ok(!fake.session(original.sessionId).archived)
  assert.equal((await service.get(run.id)).routes[1].priorAttempts.find(attempt => attempt.sessionId === original.sessionId).cleanedAt, undefined)
  await service.withWorktreeContinuation(original.cwd, async () => undefined, true)
  assert.equal(await readFile(join(original.cwd, 'retained.txt'), 'utf8'), 'finished alternative\n')
  assert.equal((await service.get(run.id)).routes[1].cwd, cwd)
})

test('retained owned worktrees survive multiple switches and restart with independent cleanup', async t => {
  const {root, cwd, service, fake, git} = await fixture(t)
  git('restore', '--', 'README.md')
  const run = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'retained-lifecycle', layout: 'dual', cwd})
  const original = (await service.get(run.id)).routes[1]
  const explicit = (await service.setWorktree(run.id, original.id,
    {mode: 'create', branch: 'feature/explicit-retained', directoryName: 'explicit-retained'})).routes[1]
  assert.equal(explicit.allocatedWorktree?.linked?.ready, true)
  const borrowed = join(root, 'borrowed')
  git('worktree', 'add', '-qb', 'feature/borrowed', borrowed)
  const final = (await service.setWorktree(run.id, original.id, {mode: 'existing', path: borrowed})).routes[1]
  await service.setWorktree(run.id, final.id, {mode: 'current'})
  const restarted = new ComparisonService({}, {native: fake.native})
  const saved = await restarted.get(run.id)
  const retained = saved.retainedWorktrees
  assert.deepEqual(retained.map(old => old.path), [original.repoRoot, explicit.repoRoot])
  assert.equal(new Set(retained.map(old => old.id)).size, 2)
  assert.equal(saved.routes[1].cwd, cwd)
  assert.equal(saved.mergeTarget.cwd, cwd)
  assert.ok((await restarted.workbenches()).some(group => group.id === run.id), 'a workbench without chat still exposes retained trees')

  const [first, second] = retained
  const one = id => restarted.previewCleanup(run.id, id).then(preview => {
    assert.equal(preview.worktreeId, id)
    assert.equal(preview.items.length, 1)
    return preview
  })
  assert.deepEqual((await one(first.id)).items[0].sessions, [{sessionId: first.sessionId, archived: false}])
  fake.session(second.sessionId).archived = true
  fake.session(final.sessionId).cwd = first.path
  assert.match((await one(first.id)).items[0].reason, /其他会话仍引用/)
  fake.session(final.sessionId).cwd = borrowed

  const oldFile = join(second.path, 'notes.txt')
  await writeFile(oldFile, 'uncommitted content\n')
  const firstFile = join(first.path, 'changed-before-move.txt')
  const beforeArchive = fake.native.archiveCandidate
  fake.native.archiveCandidate = async function (input) {
    const pending = (await restarted.store.read()).runs.find(item => item.id === run.id).retainedWorktrees[0]
    assert.equal(pending.recyclePending, true)
    assert.deepEqual(pending.cleanupArchivedSessionIds, [first.sessionId])
    await beforeArchive.call(this, input)
    throw new Error('Fixture archive reply lost')
  }
  const beforeInterruption = await one(first.id)
  await assert.rejects(restarted.cleanup(run.id, beforeInterruption.fingerprint, first.id), /archive reply lost/)
  assert.equal(fake.session(first.sessionId).archived, true)
  const afterInterruption = new ComparisonService({}, {native: fake.native})
  await afterInterruption.previewCleanup(run.id, first.id)
  assert.equal(fake.session(first.sessionId).archived, false, 'restart recovers the inverse without an archive receipt')
  assert.equal(fake.session(second.sessionId).archived, true)

  fake.native.archiveCandidate = async function (input) {
    assert.deepEqual(input.expectedSessionIds, [first.sessionId])
    const archived = await beforeArchive.call(this, input)
    await writeFile(firstFile, 'created while confirming\n')
    return archived
  }
  const stale = await one(first.id)
  await assert.rejects(restarted.cleanup(run.id, stale.fingerprint, first.id), /重新预览/)
  fake.native.archiveCandidate = beforeArchive
  await one(first.id)
  assert.equal(fake.session(first.sessionId).archived, false, 'the interrupted cleanup rolls back only its confirmed archive')
  assert.equal(await readFile(firstFile, 'utf8'), 'created while confirming\n')
  await rm(firstFile)
  const firstPreview = await one(first.id)
  assert.equal(firstPreview.items[0].canRemove, true, firstPreview.items[0].reason)
  await assert.rejects(restarted.cleanup(run.id, firstPreview.fingerprint, second.id), {code: 'stale-preview'})
  await restarted.cleanup(run.id, firstPreview.fingerprint, first.id)
  assert.equal(fake.session(first.sessionId).archived, true, 'confirmation archives the verified old session')
  assert.equal(fake.session(saved.routes[1].sessionId).archived, undefined)
  assert.equal(await readFile(oldFile, 'utf8'), 'uncommitted content\n')
  assert.equal((await one(second.id)).items[0].canRemove, true)
  assert.ok((await restarted.inspectWorkbenchDeletion(run.id)).directories.includes(first.path), 'settled recycled trees may be kept by the project')
  await assert.rejects(restarted.forgetRun(run.id), /清理工作树/)
  const firstRecycled = (await one(first.id)).items[0]
  assert.ok(firstRecycled.quarantinePath)
  assert.equal(firstRecycled.canRestore, true, firstRecycled.reason)
  assert.equal(firstRecycled.canPurge, true, firstRecycled.reason)
  assert.ok((await restarted.worktreeOptions(run.id)).worktrees.every(tree => !tree.path.startsWith(firstRecycled.quarantinePath)))
  await mkdir(first.path)
  await writeFile(join(first.path, 'user-data.txt'), 'existing directory\n')
  assert.equal((await one(first.id)).items[0].canRestore, false)
  await assert.rejects(restarted.restoreCleaned(run.id, first.routeId, firstRecycled.fingerprint, first.id), /原位置已被占用/)
  assert.equal(await readFile(join(first.path, 'user-data.txt'), 'utf8'), 'existing directory\n')
  await rm(first.path, {recursive: true})
  const restored = await restarted.restoreCleaned(run.id, first.routeId, firstRecycled.fingerprint, first.id)
  assert.equal(restored.retainedWorktrees[0].quarantinePath, undefined)
  assert.equal(restored.routes[1].sessionId, saved.routes[1].sessionId)
  assert.ok((await restarted.inspectWorkbenchDeletion(run.id)).directories.includes(first.path))
  assert.equal(fake.session(first.sessionId).archived, false, 'restore reverses this cleanup’s archive')

  const secondPreview = await one(second.id)
  assert.equal(secondPreview.items[0].dirty, true)
  await restarted.cleanup(run.id, secondPreview.fingerprint, second.id)
  const reopened = new ComparisonService({}, {native: fake.native})
  const secondRecycled = (await reopened.previewCleanup(run.id, second.id)).items[0]
  assert.equal(secondRecycled.canRestore, true, secondRecycled.reason)
  assert.equal(secondRecycled.canPurge, false)
  await assert.rejects(reopened.purgeCleaned(run.id, second.routeId, secondRecycled.fingerprint, second.id), /未提交|未跟踪/)
  await reopened.restoreCleaned(run.id, second.routeId, secondRecycled.fingerprint, second.id)
  assert.equal(fake.session(second.sessionId).archived, true, 'restore preserves the earlier manual archive')
  assert.equal(await readFile(oldFile, 'utf8'), 'uncommitted content\n')

  await rm(oldFile)
  await reopened.store.update(db => {
    const current = db.runs.find(item => item.id === run.id)
    current.routes[1].attempt += 5 // Versions that changed directory in place could increment this counter without a new ID.
  })
  assert.ok((await reopened.inspectWorkbenchDeletion(run.id)).sessionIds.includes(saved.routes[1].sessionId))
  const clean = (await reopened.previewCleanup(run.id, second.id))
  await reopened.cleanup(run.id, clean.fingerprint, second.id)
  const cleanRecycled = (await reopened.previewCleanup(run.id, second.id)).items[0]
  await reopened.purgeCleaned(run.id, second.routeId, cleanRecycled.fingerprint, second.id)
  assert.ok((await reopened.previewCleanup(run.id, second.id)).items[0].purgedAt)
  assert.equal(git('show-ref', '--verify', 'refs/heads/feature/explicit-retained').endsWith('feature/explicit-retained'), true)
  assert.equal(await readFile(join(borrowed, 'README.md'), 'utf8'), 'common original\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common original\n')
  assert.ok((await reopened.inspectWorkbenchDeletion(run.id)).sessionIds.includes(saved.routes[1].sessionId))
})

test('path-only worktrees use private layout proof, and interrupted recycle blocks group deletion', async t => {
  const {root, cwd, service, fake, git} = await fixture(t)
  git('restore', '--', 'README.md')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'legacy-retained', layout: 'dual', cwd})
  const run = await service.get(opened.id)
  const route = run.routes[1]
  const snapshot = await captureComparisonSnapshot(cwd, {id: 'legacy-retained-snapshot'})
  const legacy = await materializeComparisonSnapshot(snapshot, route.id + '-8')
  const borrowed = join(root, 'legacy-borrowed')
  git('worktree', 'add', '-qb', 'feature/legacy-borrowed', borrowed)
  await service.store.update(db => {
    const target = db.runs.find(item => item.id === run.id)
    target.snapshotId = snapshot.id
    target.routes[1].previousManagedWorktrees = [legacy.repoRoot, borrowed]
  })
  const preview = await service.previewCleanup(run.id)
  const owned = preview.items.find(item => item.path === legacy.repoRoot)
  const user = preview.items.find(item => item.path === borrowed)
  assert.ok(owned?.worktreeId)
  assert.equal(owned.canRemove, true, owned.reason)
  assert.equal(user.canRemove, false)
  assert.equal(user.worktreeId, undefined)

  const scoped = await service.previewCleanup(run.id, owned.worktreeId)
  await service.cleanup(run.id, scoped.fingerprint, owned.worktreeId)
  // Keep the write-ahead record and drop the post-move state to model an interrupted service.
  await service.store.update(db => {
    const retained = db.runs.find(item => item.id === run.id).retainedWorktrees[0]
    delete retained.quarantinePath
    retained.recyclePending = true
  })
  const restarted = new ComparisonService({}, {native: fake.native})
  await assert.rejects(restarted.deleteWorkbenchConversation(run.id, {
    prepare() { assert.fail('deletion must stop before preparing native sessions') },
    finish() { assert.fail('deletion must stop before removing native sessions') },
  }), /清理工作树/)
  const recovered = (await restarted.previewCleanup(run.id, owned.worktreeId)).items[0]
  assert.ok(recovered.quarantinePath)
  assert.equal(recovered.canRestore, true, recovered.reason)
  assert.equal(recovered.canPurge, true, recovered.reason)
  await restarted.purgeCleaned(run.id, route.id, recovered.fingerprint, owned.worktreeId)
  assert.equal(await readFile(join(borrowed, 'README.md'), 'utf8'), 'common original\n')
  assert.ok(await restarted.inspectWorkbenchDeletion(run.id))
})

test('explicitly closing a blank reordered workbench removes its unused sessions and linked trees', async t => {
  const {cwd, fake, service, git} = await fixture(t)
  git('branch', 'unrelated-user-branch')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'close-blank-layout', cwd, layout: 'dual'})
  const original = await service.get(opened.id)
  await service.resizeWorkbench(original.id, 'triple', original.routes.map(route => route.id), [])
  const expanded = await service.get(original.id)
  const routeIds = expanded.routes.map(route => route.id)
  await service.reorderWorkbenchWindows(original.id, [routeIds[2], routeIds[1], routeIds[0]], routeIds)
  const detached = await service.setWorkbenchWindowAttached(original.id, routeIds[1], false)
  assert.ok(detached.routes[1].detachedAt)
  assert.ok(detached.routes.every(route => route.allocatedWorktree?.createdBranch === route.branch))

  const sessionIds = detached.routes.map(route => route.sessionId)
  assert.deepEqual(await service.closeBlankWorkbench(original.id, sessionIds), {status: 'removed'})
  assert.deepEqual(await service.closeBlankWorkbench(original.id, sessionIds), {status: 'removed'})
  assert.deepEqual(fake.adoptionSessionRemovals.sort(), sessionIds.sort())
  assert.ok(!(await service.store.read()).runs.some(run => run.id === original.id))
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 1)
  assert.deepEqual(git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'), ['main', 'unrelated-user-branch'])
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
})

test('explicitly closing an ended blank workbench removes its unused sessions and linked trees', async t => {
  const {cwd, fake, service, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'close-ended-blank', cwd, layout: 'dual'})
  const ready = await service.get(opened.id)
  const sessionIds = ready.routes.map(route => route.sessionId)
  const ended = await service.dismiss(ready.id)
  assert.ok(ended.dismissedAt)
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 3)

  assert.deepEqual(await service.closeBlankWorkbench(ready.id, sessionIds), {status: 'removed'})
  assert.deepEqual(fake.adoptionSessionRemovals.sort(), sessionIds.sort())
  assert.ok(!(await service.store.read()).runs.some(run => run.id === ready.id))
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 1)
  assert.deepEqual(git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'), ['main'])
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
})

test('ending a DSH comparison removes only confirmed worktrees and explicitly discarded local branches', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'end-comparison-cleanup', cwd, layout: 'dual'})).id)
  const [keepBranch, discardBranch] = run.routes
  const originalHead = git('rev-parse', 'HEAD')
  const chats = new Map()
  for (const route of run.routes) {
    const session = fake.session(route.sessionId)
    begin(session, 'Compare these approaches')
    end(session, `Result from ${route.title}`)
    chats.set(route.sessionId, structuredClone(session.events))
    await writeFile(join(route.cwd, 'candidate.txt'), `${route.title}\n`)
    git('-C', route.cwd, 'add', '--', 'candidate.txt')
    git('-C', route.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
      '-c', 'commit.gpgSign=false', 'commit', '-qm', `Save ${route.title} locally`)
  }
  const keptCommit = git('rev-parse', `refs/heads/${keepBranch.branch}`)
  const preview = await service.previewDismissCleanup(run.id)
  const directory = preview.items.find(item => item.routeId === keepBranch.id)
  const branch = preview.items.find(item => item.routeId === discardBranch.id)
  assert.equal(directory.canRemove, true, directory.reason)
  assert.equal(branch.canRemove, true, branch.reason)
  assert.equal(branch.canDeleteBranch, true, branch.branchReason)
  assert.equal(branch.unmergedCommits, 1)
  assert.ok(branch.branchFingerprint)
  const approvals = [{routeId: directory.routeId, fingerprint: directory.fingerprint},
    {routeId: branch.routeId, fingerprint: branch.fingerprint, branchFingerprint: branch.branchFingerprint}]

  await assert.rejects(service.cleanupDismissedWorktrees(run.id, approvals), {code: 'bad-state'})
  const worktrees = git('worktree', 'list', '--porcelain')
  const ended = await service.dismiss(run.id)
  assert.ok(ended.dismissedAt)
  assert.equal(git('worktree', 'list', '--porcelain'), worktrees, 'ending alone preserves both worktrees')
  assert.ok(git('branch', '--list', discardBranch.branch))

  const operationId = 'test-window-cleanup'
  const secondStarted = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const cleanup = service.cleanupDismissedCheckout.bind(service)
  let processed = 0
  service.cleanupDismissedCheckout = async (...args) => {
    if (++processed === 2) {
      secondStarted.resolve()
      await resume.promise
    }
    return cleanup(...args)
  }
  const batch = service.cleanupDismissedWorktrees(run.id, approvals, undefined, operationId)
  assert.deepEqual(service.windowCleanupProgress(run.id, operationId), {results: [], complete: false, total: 2})
  assert.equal(service.windowCleanupProgress('other-run', operationId), null)
  assert.equal(service.windowCleanupProgress(run.id, 'other-operation'), null)
  const duplicate = service.cleanupDismissedWorktrees(run.id, approvals, undefined, operationId)
  await assert.rejects(service.cleanupDismissedWorktrees(run.id, approvals.slice(1), undefined, operationId), {code: 'bad-request'})
  await secondStarted.promise
  try {
    const progress = service.windowCleanupProgress(run.id, operationId)
    assert.equal(progress.complete, false)
    assert.equal(progress.currentRouteId, discardBranch.id)
    assert.deepEqual(progress.results.map(item => [item.routeId, item.directoryRemoved]), [[keepBranch.id, true]])
  } finally { resume.resolve() }
  const {results} = await batch
  assert.deepEqual((await duplicate).results, results)
  assert.equal(processed, 2, 'a duplicate request shares the one locked batch')
  assert.deepEqual(service.windowCleanupProgress(run.id, operationId), {total: 2, complete: true, results})
  const kept = results.find(item => item.routeId === keepBranch.id)
  const discarded = results.find(item => item.routeId === discardBranch.id)
  assert.equal(kept.directoryRemoved, true, kept.reason)
  assert.ok(!kept.branchDeleted)
  assert.equal(discarded.directoryRemoved, true, discarded.reason)
  assert.equal(discarded.branchDeleted, true, discarded.reason)
  assert.equal(git('rev-parse', `refs/heads/${keepBranch.branch}`), keptCommit)
  assert.equal(git('branch', '--list', discardBranch.branch), '')
  assert.equal(git('rev-parse', 'HEAD'), originalHead)
  for (const route of run.routes) {
    await assert.rejects(lstat(route.cwd), {code: 'ENOENT'})
    assert.ok(!git('worktree', 'list', '--porcelain').split('\n').includes(`worktree ${route.cwd}`))
    assert.deepEqual(fake.session(route.sessionId).events, chats.get(route.sessionId))
  }
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  // Reopen after Git removed the branch but before the final receipt was written.
  await service.store.update(db => {
    const release = Object.values(db.releasedGitCheckouts).find(record => record.path === discardBranch.cwd)
    const route = db.runs.find(item => item.id === run.id).routes.find(item => item.id === discardBranch.id)
    release.branchDeletion.status = 'pending'
    route.releasedWorktree = {...release, sessionIds: [route.sessionId]}
    delete route.cleanedAt
    delete route.purgedAt
    delete route.purgedBranchRemoved
    delete route.purgedBranchCommit
  })
  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const reopened = await restarted.get(run.id)
  assert.equal(reopened.routes.find(route => route.id === discardBranch.id).purgedBranchRemoved, true)
  assert.deepEqual((await restarted.cleanupDismissedWorktrees(run.id, approvals)).results, results)
  await assert.rejects(restarted.withWorktreeContinuation(discardBranch.cwd, async () => {
    assert.fail('a discarded branch must not fall through to the host default directory')
  }, true), {code: 'bad-state', message: /已删除原工作树和本地分支/})
  const restoredCommit = await restarted.withWorktreeContinuation(keepBranch.cwd,
    async () => git('-C', keepBranch.cwd, 'rev-parse', 'HEAD'), true)
  assert.equal(restoredCommit, keptCommit)
})

test('an adoption cleanup preview before selection authorizes only confirmed alternatives without merging', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'adopt-without-merge-cleanup', cwd, layout: 'quad'})).id)
  const [adopted, discarded, preserved, changed] = run.routes
  const head = git('rev-parse', 'HEAD')
  const draft = join(changed.cwd, 'untouched.txt')
  await writeFile(join(discarded.cwd, 'opportunity.txt'), 'alternative change\n')
  git('-C', discarded.cwd, 'add', 'opportunity.txt')
  git('-C', discarded.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Save a candidate locally')
  begin(fake.session(discarded.sessionId), 'Try this alternative')
  end(fake.session(discarded.sessionId), 'Available later as conversation history')
  const history = structuredClone(fake.session(discarded.sessionId).events)
  fake.session(adopted.sessionId).model = modelA
  const result = await completePlan(service, fake, run.id, adopted, 'adopted-result', 'Continue here')

  const preview = await service.previewAdoptionCleanup(run.id, adopted.id)
  assert.deepEqual(preview.items.map(item => item.routeId), [discarded.id, preserved.id, changed.id])
  const [discard, , stale] = preview.items
  assert.equal(discard.canRemove, true, discard.reason)
  assert.equal(discard.canDeleteBranch, true, discard.branchReason)
  assert.equal(discard.unmergedCommits, 1)
  assert.equal(stale.canRemove, true, stale.reason)
  const items = [{routeId: discard.routeId, fingerprint: discard.fingerprint, branchFingerprint: discard.branchFingerprint},
    {routeId: stale.routeId, fingerprint: stale.fingerprint}]
  await assert.rejects(service.cleanupAdoptionAlternatives(run.id, adopted.id, 'unconfirmed', items), {code: 'stale-preview'})
  assert.equal((await service.get(run.id)).selection, undefined)

  const {run: selected} = await service.select(run.id, adopted.id, result.id)
  const {decisionId} = selected.selection
  await assert.rejects(service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId,
    [{...items[0], routeId: adopted.id}]), {code: 'bad-request'})
  await assert.rejects(service.cleanupDismissedWorktrees(run.id, items), {code: 'bad-state'})
  await writeFile(draft, 'Saved after review\n')
  const {results} = await service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, items)
  assert.equal(results[0].directoryRemoved, true, results[0].reason)
  assert.equal(results[0].branchDeleted, true, results[0].reason)
  assert.equal(results[1].directoryRemoved, false)
  await assert.rejects(lstat(discarded.cwd), {code: 'ENOENT'})
  assert.equal(git('branch', '--list', discarded.branch), '')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(await readFile(draft, 'utf8'), 'Saved after review\n')
  assert.ok((await lstat(preserved.cwd)).isDirectory())
  assert.ok((await lstat(adopted.cwd)).isDirectory())
  assert.ok(git('branch', '--list', preserved.branch))
  assert.deepEqual(fake.session(discarded.sessionId).events, history)
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  const saved = await service.get(run.id)
  assert.equal(saved.selection.sessionId, adopted.sessionId)
  assert.equal(saved.dismissedAt, undefined)
  assert.equal(saved.integrations, undefined)
  assert.deepEqual((await service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, items)).results, results)
})

test('an adoption cleanup preview stays valid across the confirmed merge after continuation', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('config', 'commit.gpgSign', 'false')
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'adopt-with-merge-cleanup', cwd, layout: 'dual'})).id)
  const [adopted, discarded] = run.routes
  for (const [route, file] of [[adopted, 'selected.txt'], [discarded, 'discarded.txt']]) {
    await writeFile(join(route.cwd, file), file + '\n')
    git('-C', route.cwd, 'add', file)
    git('-C', route.cwd, 'commit', '-qm', `Save ${file}`)
  }
  fake.session(adopted.sessionId).model = modelA
  const result = await completePlan(service, fake, run.id, adopted, 'completed-adoption', 'Use this selected change')
  const {items: [review]} = await service.previewAdoptionCleanup(run.id, adopted.id)
  assert.equal(review.routeId, discarded.id)
  assert.equal(review.canDeleteBranch, true, review.branchReason)
  const items = [{routeId: review.routeId, fingerprint: review.fingerprint, branchFingerprint: review.branchFingerprint}]
  const {run: selected} = await service.select(run.id, adopted.id, result.id)
  const {decisionId} = selected.selection
  const preview = await service.previewIntegration(run.id, [adopted.id], undefined, undefined, true)
  assert.equal(preview.canApply, true, preview.reason)
  const merged = await service.applyIntegration(run.id, preview.fingerprint, [adopted.id], undefined, undefined, true)
  assert.equal(merged.applied, true, merged.error)
  await assert.rejects(service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, items), {code: 'bad-state'})
  assert.ok((await lstat(discarded.cwd)).isDirectory())

  const continued = await service.continueAfterIntegration(run.id, merged.receipt.id)
  assert.equal(continued.run.selection.decisionId, decisionId)
  assert.notEqual(continued.sessionId, adopted.sessionId)
  const {results: [removed]} = await service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, items)
  assert.equal(removed.directoryRemoved, true, removed.reason)
  assert.equal(removed.branchDeleted, true, removed.reason)
  assert.equal(git('branch', '--list', discarded.branch), '')
  assert.ok((await lstat(adopted.cwd)).isDirectory())
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(await readFile(join(cwd, 'selected.txt'), 'utf8'), 'selected.txt\n')
  await assert.rejects(lstat(join(cwd, 'discarded.txt')), {code: 'ENOENT'})
})

test('task adoption cleanup accepts the reviewed single-window integration and keeps the selected chat', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('config', 'commit.gpgSign', 'false')
  await service.saveSettings({...await service.settings(), taskWindowCount: 3})
  const run = await settledStart(service, {nativeWorkbench: true, requireGitChoice: true, sourceSessionId: sourceId,
    question: '', clientRequestId: 'task-adoption-merge-cleanup'})
  const [mainline, adopted, discarded] = run.routes
  for (const [route, file] of [[adopted, 'task-selected.txt'], [discarded, 'task-discarded.txt']]) {
    await writeFile(join(route.cwd, file), file + '\n')
    git('-C', route.cwd, 'add', file)
    git('-C', route.cwd, 'commit', '-qm', `Save ${file}`)
  }
  fake.session(adopted.sessionId).model = modelA
  const result = await completePlan(service, fake, run.id, adopted, 'task-reply-for-merge', 'Use this task change')
  const {items: optionsBeforeSelection} = await service.previewAdoptionCleanup(run.id, adopted.id)
  const protectedMainline = optionsBeforeSelection.find(item => item.routeId === mainline.id)
  assert.equal(protectedMainline.canRemove, false)
  const review = optionsBeforeSelection.find(item => item.routeId === discarded.id)
  assert.equal(review.canDeleteBranch, true, review.branchReason)
  const approval = {routeId: discarded.id, fingerprint: review.fingerprint, branchFingerprint: review.branchFingerprint}
  const {run: selected} = await service.select(run.id, adopted.id, result.id)
  const {decisionId} = selected.selection
  const preview = await service.previewIntegration(run.id, [adopted.id])
  assert.equal(preview.canApply, true, preview.reason)
  const merged = await service.applyIntegration(run.id, preview.fingerprint, [adopted.id])
  assert.equal(merged.applied, true, merged.error)
  assert.equal(merged.receipt.continuationSource, undefined)
  const unbound = await service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, [approval])
  assert.equal(unbound.results[0].directoryRemoved, false)
  await assert.rejects(service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, [approval], 'unknown'), {code: 'stale-preview'})
  assert.ok((await lstat(discarded.cwd)).isDirectory())

  const {results: [removed]} = await service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, [approval], merged.receipt.id)
  assert.equal(removed.directoryRemoved, true, removed.reason)
  assert.equal(removed.branchDeleted, true, removed.reason)
  assert.equal(git('branch', '--list', discarded.branch), '')
  assert.equal((await service.get(run.id)).selection.sessionId, adopted.sessionId)
  assert.equal(await readFile(join(cwd, 'task-selected.txt'), 'utf8'), 'task-selected.txt\n')
  assert.deepEqual(fake.adoptionSessionRemovals, [])
})

test('adoption cleanup rechecks a removed directory and retries only the failed branch after reopening', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'reopen-partial-adoption-cleanup', cwd, layout: 'dual'})).id)
  const [adopted, discarded] = run.routes
  fake.session(adopted.sessionId).model = modelA
  const reply = await completePlan(service, fake, run.id, adopted, 'adopt-before-partial-cleanup', 'Keep this window')
  const {items: [initial]} = await service.previewAdoptionCleanup(run.id, adopted.id)
  assert.equal(initial.canDeleteBranch, true, initial.branchReason)
  const {run: selected} = await service.select(run.id, adopted.id, reply.id)
  const {decisionId} = selected.selection
  const refLock = join(cwd, '.git', 'refs', 'heads', discarded.branch + '.lock')
  const activeReferences = fake.native.readActiveWorktreeReferences
  let lockedBranchAfterDirectoryRemoval = false
  t.mock.method(fake.native, 'readActiveWorktreeReferences', async path => {
    if (path === discarded.cwd && !lockedBranchAfterDirectoryRemoval &&
        await lstat(path).then(() => false, error => error.code === 'ENOENT')) {
      await writeFile(refLock, '', {flag: 'wx'})
      lockedBranchAfterDirectoryRemoval = true
    }
    return activeReferences(path)
  })
  const approval = {routeId: discarded.id, fingerprint: initial.fingerprint, branchFingerprint: initial.branchFingerprint}
  const {results: [partial]} = await service.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, [approval])
  assert.equal(lockedBranchAfterDirectoryRemoval, true)
  assert.equal(partial.directoryRemoved, true, partial.reason)
  assert.equal(partial.branchDeleted, false)
  assert.ok(git('branch', '--list', discarded.branch))
  await rm(refLock)

  const reopened = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const inspect = () => reopened.previewAdoptionCleanup(run.id, adopted.id, decisionId, undefined, [discarded.id])
  const {items: [retry]} = await inspect()
  assert.equal(retry.directoryRemoved, true, retry.reason)
  assert.equal(retry.branchDeleted, false)
  assert.equal(retry.canRemove, false)
  assert.equal(retry.canDeleteBranch, true, retry.branchReason)
  const {results: [stale]} = await reopened.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId,
    [{...approval, branchOnly: true}], undefined, true)
  assert.equal(stale.branchDeleted, false)
  assert.ok(git('branch', '--list', discarded.branch))

  const branchOnly = {routeId: discarded.id, fingerprint: retry.fingerprint, branchFingerprint: retry.branchFingerprint, branchOnly: true}
  await assert.rejects(reopened.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, [branchOnly]), {code: 'bad-request'})
  const {results: [finished]} = await reopened.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, [branchOnly], undefined, true)
  assert.equal(finished.directoryRemoved, true, finished.reason)
  assert.equal(finished.branchDeleted, true, finished.reason)
  await assert.rejects(lstat(discarded.cwd), {code: 'ENOENT'})
  assert.equal(git('branch', '--list', discarded.branch), '')
  assert.ok((await lstat(adopted.cwd)).isDirectory())
  const {items: [completed]} = await inspect()
  assert.equal(completed.directoryRemoved, true, completed.reason)
  assert.equal(completed.branchDeleted, true)
  assert.equal(completed.fingerprint, undefined)
  assert.deepEqual((await reopened.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId, [branchOnly], undefined, true)).results, [finished])
})

test('adoption cleanup requires fresh review on the advanced mainline and refuses another advance before retry', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('config', 'commit.gpgSign', 'false')
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'adoption-cleanup-main-advanced', cwd, layout: 'dual'})).id)
  const [adopted, discarded] = run.routes
  await writeFile(join(adopted.cwd, 'adoption.txt'), 'selected change\n')
  git('-C', adopted.cwd, 'add', 'adoption.txt')
  git('-C', adopted.cwd, 'commit', '-qm', 'Selected change')
  fake.session(adopted.sessionId).model = modelA
  const reply = await completePlan(service, fake, run.id, adopted, 'adopt-before-main-advances', 'Keep this window')
  const {items: [initial]} = await service.previewAdoptionCleanup(run.id, adopted.id)
  const {run: selected} = await service.select(run.id, adopted.id, reply.id)
  const {decisionId} = selected.selection
  const merge = await service.previewIntegration(run.id, [adopted.id], undefined, undefined, true)
  const integrated = await service.applyIntegration(run.id, merge.fingerprint, [adopted.id], undefined, undefined, true)
  assert.equal(integrated.applied, true, integrated.error)
  const receipt = integrated.receipt.id
  const advanceMain = title => git('commit', '--allow-empty', '-qm', title)
  advanceMain('Advance main after merge')
  const head = git('rev-parse', 'main')
  await assert.rejects(service.previewAdoptionCleanup(run.id, adopted.id, decisionId, receipt, [discarded.id]), {code: 'bad-state'})
  await service.continueAfterIntegration(run.id, receipt, head)

  const reopen = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const inspect = () => reopen.previewAdoptionCleanup(run.id, adopted.id, decisionId, receipt, [discarded.id])
  const apply = (item, recheck) => reopen.cleanupAdoptionAlternatives(run.id, adopted.id, decisionId,
    [{routeId: discarded.id, fingerprint: item.fingerprint, branchFingerprint: item.branchFingerprint}], receipt, recheck)
  await assert.rejects(apply(initial, false), {code: 'stale-preview'})
  const {items: [beforeSecondAdvance]} = await inspect()
  assert.equal(beforeSecondAdvance.canDeleteBranch, true, beforeSecondAdvance.branchReason)
  advanceMain('Advance main again after checking cleanup')
  const newestHead = git('rev-parse', 'main')
  const {results: [stale]} = await apply(beforeSecondAdvance, true)
  assert.equal(stale.directoryRemoved, false)
  assert.ok((await lstat(discarded.cwd)).isDirectory())
  assert.ok(git('branch', '--list', discarded.branch))

  git('reset', '--hard', integrated.receipt.before)
  await assert.rejects(inspect(), {code: 'stale-preview'})
  assert.ok((await lstat(discarded.cwd)).isDirectory())
  git('reset', '--hard', newestHead)

  const {items: [fresh]} = await inspect()
  assert.notEqual(fresh.fingerprint, beforeSecondAdvance.fingerprint)
  const {results: [finished]} = await apply(fresh, true)
  assert.equal(finished.directoryRemoved, true, finished.reason)
  assert.equal(finished.branchDeleted, true, finished.reason)
  assert.equal(git('rev-parse', 'main'), newestHead)
  assert.equal(await readFile(join(cwd, 'adoption.txt'), 'utf8'), 'selected change\n')
})

test('a successful mainline integration can discard confirmed alternatives and preserve changes and chats', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  git('restore', '--', 'README.md')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('config', 'commit.gpgSign', 'false')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'merge-and-discard-alternatives', cwd, layout: 'quad'})
  const run = await service.get(opened.id)
  const [selected, discarded, dirty, changed] = run.routes
  for (const [route, filename] of [[selected, 'selected.txt'], [discarded, 'alternative.txt']]) {
    await writeFile(join(route.cwd, filename), `${filename}\n`)
    git('-C', route.cwd, 'add', '--', filename)
    git('-C', route.cwd, 'commit', '-qm', `Save ${filename}`)
  }
  const dirtyFile = join(dirty.cwd, 'draft.txt')
  await writeFile(dirtyFile, 'Keep this local work\n')
  fake.session(selected.sessionId).model = modelA
  const reply = await completePlan(service, fake, run.id, selected, 'selected-result', 'Use this result')
  await service.select(run.id, selected.id, reply.id)
  const discardSession = fake.session(discarded.sessionId)
  begin(discardSession, 'Explore an alternative')
  end(discardSession, 'An alternative with committed changes')
  const chats = new Map(run.routes.map(route => [route.sessionId, structuredClone(fake.session(route.sessionId).events)]))

  const preview = await service.previewIntegration(run.id, [selected.id])
  assert.equal(preview.canApply, true, preview.reason)
  const alternatives = await service.previewIntegrationAlternatives(run.id, selected.id, preview.target.head)
  assert.deepEqual(alternatives.items.map(item => item.routeId), [discarded.id, dirty.id, changed.id])
  const approval = route => {
    const item = alternatives.items.find(row => row.routeId === route.id)
    assert.equal(item.canRemove, true, item.reason)
    assert.equal(item.canDeleteBranch, true, item.branchReason)
    assert.ok(item.fingerprint)
    assert.ok(item.branchFingerprint)
    return {routeId: item.routeId, fingerprint: item.fingerprint, branchFingerprint: item.branchFingerprint}
  }
  assert.equal(alternatives.items.find(item => item.routeId === discarded.id).unmergedCommits, 1)
  assert.equal(alternatives.items.find(item => item.routeId === dirty.id).canRemove, false)
  const approved = [approval(discarded), approval(changed)]
  await assert.rejects(service.cleanupIntegrationAlternatives(run.id, 'missing-receipt', approved))
  await assert.rejects(service.cleanupDismissedWorktrees(run.id, approved), {code: 'bad-state'})
  assert.ok((await lstat(discarded.cwd)).isDirectory())

  const lateFile = join(changed.cwd, 'late.txt')
  await writeFile(lateFile, 'Keep work saved after the preview\n')
  const merge = await service.applyIntegration(run.id, preview.fingerprint, [selected.id])
  assert.equal(merge.applied, true, merge.error)
  assert.notEqual(merge.receipt.before, merge.receipt.after)
  await assert.rejects(service.cleanupIntegrationAlternatives(run.id, merge.receipt.id,
    [{...approved[0], routeId: selected.id}]))

  const {results} = await service.cleanupIntegrationAlternatives(run.id, merge.receipt.id, approved)
  assert.equal(results[0].directoryRemoved, true, results[0].reason)
  assert.equal(results[0].branchDeleted, true, results[0].reason)
  assert.equal(results[1].directoryRemoved, false)
  assert.equal(results[1].branchDeleted, false)
  await assert.rejects(lstat(discarded.cwd), {code: 'ENOENT'})
  assert.equal(git('branch', '--list', discarded.branch), '')
  assert.equal(git('rev-parse', 'HEAD'), merge.receipt.after)
  assert.equal(await readFile(join(cwd, 'selected.txt'), 'utf8'), 'selected.txt\n')
  await assert.rejects(lstat(join(cwd, 'alternative.txt')), {code: 'ENOENT'})
  assert.ok((await lstat(selected.cwd)).isDirectory())
  assert.ok(git('branch', '--list', selected.branch))
  assert.equal(await readFile(dirtyFile, 'utf8'), 'Keep this local work\n')
  assert.equal(await readFile(lateFile, 'utf8'), 'Keep work saved after the preview\n')
  for (const route of [dirty, changed]) assert.ok(git('branch', '--list', route.branch))

  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const reopened = await restarted.get(run.id)
  assert.equal(reopened.dismissedAt, undefined)
  assert.equal(reopened.selection.routeId, selected.id)
  assert.equal(reopened.routes.find(route => route.id === discarded.id).purgedBranchRemoved, true)
  assert.deepEqual((await restarted.cleanupIntegrationAlternatives(run.id, merge.receipt.id, approved)).results, results)
  for (const [sessionId, events] of chats) assert.deepEqual(fake.session(sessionId).events, events)
  assert.deepEqual(fake.adoptionSessionRemovals, [])
})

test('ending a DSH comparison reviews attached, detached and borrowed window worktrees together', async t => {
  const {root, cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'end-comparison-all-windows', cwd, layout: 'triple'})).id)
  const [attached, detached, switching] = run.routes
  const borrowedPath = join(root, 'borrowed-window')
  const borrowedBranch = 'feature/borrowed-window'
  git('worktree', 'add', '-qb', borrowedBranch, borrowedPath)
  const switched = await service.setWorktree(run.id, switching.id, {mode: 'existing', path: borrowedPath})
  const borrowed = switched.routes.find(route => route.id === switching.id)
  assert.equal(borrowed.cwd, borrowedPath)

  const chats = new Map()
  for (const route of [attached, detached, borrowed]) {
    const session = fake.session(route.sessionId)
    begin(session, 'Keep this conversation')
    end(session, `Reply from ${route.title}`)
    chats.set(route.sessionId, structuredClone(session.events))
  }
  const updated = await service.setWorkbenchWindowAttached(run.id, detached.id, false)
  assert.ok(updated.routes.find(route => route.id === detached.id).detachedAt)

  const {items} = await service.previewDismissCleanup(run.id)
  const approvals = [attached, detached].map(route => {
    const row = items.find(item => item.routeId === route.id && item.path === route.repoRoot)
    assert.ok(row, route.title)
    assert.equal(row.canRemove, true, row.reason)
    assert.equal(row.canDeleteBranch, true, row.branchReason)
    assert.ok(row.fingerprint)
    assert.ok(row.branchFingerprint)
    return {routeId: route.id, fingerprint: row.fingerprint, branchFingerprint: row.branchFingerprint}
  })
  const borrowedRow = items.find(item => item.routeId === borrowed.id && item.path === borrowedPath)
  assert.ok(borrowedRow)
  assert.equal(borrowedRow.canRemove, false)
  assert.equal(borrowedRow.fingerprint, undefined)
  assert.equal(borrowedRow.branchFingerprint, undefined)
  assert.match(borrowedRow.reason, /会保留/)

  const retainedRow = items.find(item => item.routeId === switching.id && item.path === switching.repoRoot)
  assert.ok(retainedRow?.worktreeId)
  assert.equal(retainedRow.canRemove, true, retainedRow.reason)
  assert.equal(retainedRow.canDeleteBranch, true, retainedRow.branchReason)
  approvals.push({routeId: switching.id, worktreeId: retainedRow.worktreeId, fingerprint: retainedRow.fingerprint,
    branchFingerprint: retainedRow.branchFingerprint})

  const borrowedHead = git('rev-parse', `refs/heads/${borrowedBranch}`)
  const request = () => service.cleanupDismissedWorktrees(run.id, approvals, undefined, 'end-and-clean', true)
  const [{results, dismissedAt}, replay] = await Promise.all([request(), request()])
  assert.ok(dismissedAt)
  assert.deepEqual(replay.results, results)
  for (const route of [attached, detached]) {
    const result = results.find(item => item.routeId === route.id)
    assert.equal(result.directoryRemoved, true, result.reason)
    assert.equal(result.branchDeleted, true, result.reason)
    await assert.rejects(lstat(route.cwd), {code: 'ENOENT'})
    assert.equal(git('branch', '--list', route.branch), '')
  }
  assert.ok((await lstat(borrowedPath)).isDirectory())
  const retainedResult = results.find(item => item.worktreeId === retainedRow.worktreeId)
  assert.equal(retainedResult.directoryRemoved, true, retainedResult.reason)
  assert.equal(retainedResult.branchDeleted, true, retainedResult.reason)
  await assert.rejects(lstat(switching.cwd), {code: 'ENOENT'})
  assert.equal(git('rev-parse', `refs/heads/${borrowedBranch}`), borrowedHead)
  assert.equal(git('branch', '--list', switching.branch), '')
  const ended = await service.get(run.id)
  assert.equal(ended.routes.find(route => route.id === switching.id).purgedAt, undefined, 'cleanup targets only the old directory')
  assert.equal(ended.retainedWorktrees.find(tree => tree.id === retainedRow.worktreeId).purgedBranchRemoved, true)
  // The retried ref deletion reached Git, but the final receipt never reached disk.
  await service.store.update(db => {
    const saved = db.runs.find(entry => entry.id === run.id)
    assert.ok(saved.routes.every(route => !route.releasedWorktree))
    const tree = saved.retainedWorktrees.find(entry => entry.id === retainedRow.worktreeId)
    const release = Object.values(db.releasedGitCheckouts).find(entry => entry.dismissal?.worktreeId === tree.id)
    release.branchDeletion.status = 'pending'
    tree.releasedWorktree = {...release, branchDeletion: {...release.branchDeletion, status: 'retained'}}
    delete tree.purgedBranchRemoved
    delete tree.purgedBranchCommit
  })
  const restarted = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const restored = await restarted.get(run.id, false, false, false, 'workbench')
  assert.equal(restored.retainedWorktrees.find(tree => tree.id === retainedRow.worktreeId).purgedBranchRemoved, true)
  assert.equal(git('rev-parse', `refs/heads/${borrowedBranch}`), borrowedHead)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
  for (const [sessionId, events] of chats) assert.deepEqual(fake.session(sessionId).events, events)
  assert.deepEqual(fake.adoptionSessionRemovals, [])
})

test('one end confirmation distinguishes a replacement checkout and its old directory, including branch-only retries', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const reopen = () => new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const service = reopen()
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'end-replaced-checkout', cwd, layout: 'dual'})).id)
  const old = run.routes[1]
  const current = (await service.setWorktree(run.id, old.id, {mode: 'create', branch: 'replacement'})).routes[1]
  const rows = (await service.previewDismissCleanup(run.id)).items.filter(item => item.routeId === old.id)
  assert.equal(rows.length, 2)
  const previous = rows.find(item => item.worktreeId)
  const replacement = rows.find(item => !item.worktreeId)
  assert.equal(previous.canDeleteBranch, true, previous.branchReason)
  assert.equal(replacement.canRemove, true, replacement.reason)
  const approval = ({routeId, worktreeId, fingerprint, branchFingerprint}) => ({routeId, worktreeId, fingerprint, branchFingerprint})
  const lateFile = join(old.cwd, 'keep.txt')
  await writeFile(lateFile, 'saved after preview')
  const initial = await service.cleanupDismissedWorktrees(run.id, [
    approval(previous), {routeId: current.id, fingerprint: replacement.fingerprint},
  ], undefined, 'end-one-window-two-directories', true)
  assert.ok(initial.dismissedAt)
  assert.equal(initial.results[0].directoryRemoved, false)
  assert.equal(await readFile(lateFile, 'utf8'), 'saved after preview')
  assert.equal(initial.results[1].directoryRemoved, true, initial.results[1].reason)
  assert.ok(git('branch', '--list', current.branch))
  await rm(lateFile)
  const next = async service => (await service.previewDismissCleanup(run.id)).items.find(item => item.worktreeId === previous.worktreeId)
  const unlocked = await next(service)
  const readReferences = fake.native.readActiveWorktreeReferences
  const refLock = join(cwd, '.git', 'refs', 'heads', old.branch + '.lock')
  let locked = false
  t.mock.method(fake.native, 'readActiveWorktreeReferences', async path => {
    if (!locked && path === old.cwd && await lstat(path).then(() => false, error => error.code === 'ENOENT')) {
      await writeFile(refLock, '', {flag: 'wx'})
      locked = true
    }
    return readReferences(path)
  })
  const {results: [partial]} = await service.cleanupDismissedWorktrees(run.id, [approval(unlocked)])
  assert.equal(partial.directoryRemoved, true, partial.reason)
  assert.equal(partial.branchDeleted, false)
  assert.ok(locked)
  await rm(refLock)
  const restarted = reopen()
  const retry = await next(restarted)
  assert.equal(retry.directoryRemoved, true)
  assert.equal(retry.canDeleteBranch, true, retry.branchReason)
  const {results: [done]} = await restarted.cleanupDismissedWorktrees(run.id, [{...approval(retry), branchOnly: true}])
  assert.equal(done.branchDeleted, true, done.reason)
  assert.equal(git('branch', '--list', old.branch), '')
  assert.ok(git('branch', '--list', current.branch))
  const ended = await restarted.get(run.id)
  assert.equal(ended.routes[1].purgedBranchRemoved, undefined)
  assert.equal(ended.retainedWorktrees.find(tree => tree.id === previous.worktreeId).purgedBranchRemoved, true)
})

test('ending a DSH comparison keeps dirty, active, shared and changed worktrees', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'end-comparison-protections', cwd, layout: 'quad'})).id)
  const [changed, dirty, active, sharedDirectory] = run.routes
  const dirtyFile = join(dirty.cwd, 'draft.txt')
  await writeFile(dirtyFile, 'Keep unsaved edits\n')
  const activeSession = fake.session(active.sessionId)
  begin(activeSession, 'Keep this running')
  fake.sessions.set('other-session-in-checkout', {cwd: sharedDirectory.cwd, turn: 0, events: [], queue: []})

  const {items} = await service.previewDismissCleanup(run.id)
  for (const route of [dirty, active, sharedDirectory]) {
    const protectedItem = items.find(item => item.routeId === route.id)
    assert.equal(protectedItem.canRemove, false, route.title)
    assert.ok(protectedItem.reason, route.title)
    assert.equal(protectedItem.branchFingerprint, undefined, route.title)
  }
  const approval = items.find(item => item.routeId === changed.id)
  assert.equal(approval.canRemove, true, approval.reason)
  assert.ok(approval.branchFingerprint)
  await service.dismiss(run.id)
  git('-C', changed.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'Commit after preview')
  const changedCommit = git('rev-parse', `refs/heads/${changed.branch}`)
  const {results: [stale]} = await service.cleanupDismissedWorktrees(run.id, [{routeId: changed.id,
    fingerprint: approval.fingerprint, branchFingerprint: approval.branchFingerprint}])
  assert.equal(stale.directoryRemoved, false)
  assert.ok(stale.reason)
  assert.equal(git('rev-parse', `refs/heads/${changed.branch}`), changedCommit)
  assert.equal(await readFile(dirtyFile, 'utf8'), 'Keep unsaved edits\n')
  assert.ok(!activeSession.events.some(event => event.type === 'turn/end'))
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  for (const route of run.routes) {
    assert.ok((await lstat(route.cwd)).isDirectory())
    assert.ok(git('branch', '--list', route.branch))
  }
})

test('DSH releases a shared starting snapshot only after its last blank workbench closes', async t => {
  const {cwd, service, git, options} = await fixture(t)
  // An older unregistered manifest can still share objects and must never be treated as garbage.
  const older = await captureComparisonSnapshot(cwd, {id: 'retained-older-snapshot'})
  async function open(clientRequestId) {
    const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, clientRequestId, cwd, layout: 'dual'})
    return service.get(opened.id)
  }
  const first = await open('cleanup-shared-first')
  const second = await open('cleanup-shared-second')
  assert.equal(first.snapshotId, second.snapshotId)
  const close = run => service.closeBlankWorkbench(run.id, run.routes.map(route => route.sessionId))
  assert.deepEqual(await close(first), {status: 'removed'})
  await service.tick()
  assert.ok(await readComparisonSnapshot(first.snapshotId), 'another workbench still owns this snapshot')
  assert.deepEqual(await close(second), {status: 'removed'})
  assert.deepEqual((await service.store.read()).releasedSnapshots, [first.snapshotId])

  // Reopening the store after deletion retains the pending cleanup record.
  const restarted = new ComparisonService({}, {...options, store: new ComparisonStore(service.store.directory)})
  await restarted.tick()
  assert.equal(await readComparisonSnapshot(first.snapshotId), undefined)
  assert.ok(await readComparisonSnapshot(older.id))
  const archive = join(comparisonStorageRoot(), 'sha1.git')
  const refs = execFileSync('git', ['--git-dir=' + archive, 'for-each-ref', '--format=%(objectname)']).toString().trim().split('\n')
  assert.ok(refs.includes(older.commit))
  assert.ok(refs.includes(git('rev-parse', 'HEAD')), 'older source commit is still pinned')
  assert.equal((await restarted.store.read()).releasedSnapshots, undefined)
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
})

test('DSH removes the private objects of a released unique starting snapshot', async t => {
  const {cwd, service, git} = await fixture(t)
  const archive = join(comparisonStorageRoot(), 'sha1.git')
  const commit = git('rev-parse', 'HEAD')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'cleanup-unique-snapshot', cwd, layout: 'dual'})
  const ready = await service.get(opened.id)
  assert.ok(await readComparisonSnapshot(ready.snapshotId))
  assert.deepEqual(await service.closeBlankWorkbench(ready.id, ready.routes.map(route => route.sessionId)), {status: 'removed'})
  await service.tick()
  assert.equal(await readComparisonSnapshot(ready.snapshotId), undefined)
  assert.equal(execFileSync('git', ['--git-dir=' + archive, 'for-each-ref']).toString().trim(), '')
  assert.throws(() => execFileSync('git', ['--git-dir=' + archive, 'cat-file', '-e', commit], {stdio: 'ignore'}))
  assert.equal(git('rev-parse', 'HEAD'), commit)
})

test('DSH protects active snapshot operations and legacy route markers while retiring abandoned scratch files', async t => {
  const {cwd, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'cleanup-protected-snapshot', cwd, layout: 'dual'})
  const ready = await service.get(opened.id)
  const root = comparisonStorageRoot()
  const route = join(root, 'routes', ready.snapshotId)
  await mkdir(route, {recursive: true})
  await writeFile(join(route, 'existing-route.json'), JSON.stringify({snapshotId: ready.snapshotId}))
  await service.closeBlankWorkbench(ready.id, ready.routes.map(route => route.sessionId))
  await service.tick()
  assert.ok(await readComparisonSnapshot(ready.snapshotId))
  assert.deepEqual((await service.store.read()).releasedSnapshots, [ready.snapshotId])
  await rm(route, {recursive: true})

  const stale = join(root, 'capture-zzzzzz')
  const active = join(root, 'capture-yyyyyy')
  const external = join(cwd, 'worktree-data')
  await Promise.all([mkdir(stale), mkdir(active), mkdir(external)])
  await writeFile(join(external, 'user-content'), 'protected')
  if (process.platform !== 'win32') await symlink(external, join(root, 'capture-link01'), 'dir')
  const date = new Date(Date.now() - 48 * 60 * 60_000)
  await utimes(stale, date, date)
  const two = new ComparisonStore(service.store.directory)
  let finish
  const holding = two.withSnapshotActivity(() => new Promise(resolve => { finish = resolve }))
  try {
    await service.store.maintainSnapshots(true)
    assert.ok(await readComparisonSnapshot(ready.snapshotId))
  } finally {
    finish()
    await holding
  }
  await service.store.maintainSnapshots(true)
  assert.equal(await readComparisonSnapshot(ready.snapshotId), undefined)
  const entries = await readdir(root)
  assert.ok(!entries.includes('capture-zzzzzz'))
  assert.ok(entries.includes('capture-yyyyyy'))
  assert.equal(await readFile(join(external, 'user-content'), 'utf8'), 'protected')
})

test('explicitly closing a blank workbench protects a branch switched by the user', async t => {
  const {cwd, fake, service, git} = await fixture(t)
  git('branch', 'user-topic')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'close-blank-user-branch', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const route = run.routes[1]
  const switched = await service.switchWorktreeBranch(run.id, route.id, 'user-topic')
  assert.equal(switched.routes[1].allocatedWorktree.branch, 'user-topic')
  assert.equal(switched.routes[1].allocatedWorktree.createdBranch, route.branch)

  assert.deepEqual(await service.closeBlankWorkbench(run.id, run.routes.map(item => item.sessionId)), {status: 'retained'})
  assert.ok((await service.workbenches(cwd)).some(group => group.id === run.id))
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  assert.equal(git('-C', route.cwd, 'branch', '--show-current'), 'user-topic')
  assert.equal(git('rev-parse', 'user-topic'), git('rev-parse', 'HEAD'))
})

test('explicitly closing with a draft keeps the combination, and Git ignored files also block automatic cleanup', async t => {
  const {cwd, fake, service, git} = await fixture(t)
  git('config', 'core.excludesFile', '/dev/null')
  await writeFile(join(cwd, '.git', 'info', 'exclude'), 'draft-note.txt\n')
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'close-with-draft', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const sessionIds = run.routes.map(route => route.sessionId)
  assert.deepEqual(await service.closeBlankWorkbench(run.id, sessionIds, true), {status: 'retained'})
  assert.ok((await service.workbenches(cwd)).some(group => group.id === run.id), 'kept drafts can be reopened')
  assert.deepEqual(fake.adoptionSessionRemovals, [])

  const savedFile = join(run.routes[1].cwd, 'draft-note.txt')
  await writeFile(savedFile, 'saved outside Git\n')
  assert.deepEqual(await service.closeBlankWorkbench(run.id, sessionIds), {status: 'retained'})
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  assert.equal(await readFile(savedFile, 'utf8'), 'saved outside Git\n')
})

test('explicitly closing preflights every window before deleting and keeps late-arriving native messages', async t => {
  const {cwd, fake, service, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'close-blank-queue-race', cwd, layout: 'dual'})
  const run = await service.get(opened.id)
  const [first, second] = run.routes
  const sessionIds = run.routes.map(route => route.sessionId)
  const later = fake.session(second.sessionId)
  later.queue.push({source: {kind: 'user', rpcId: 'queued-before-close'}})
  assert.deepEqual(await service.closeBlankWorkbench(run.id, sessionIds), {status: 'retained'})
  assert.deepEqual(fake.adoptionSessionRemovals, [], 'a queued second window protects the whole combination')
  later.queue.length = 0

  const remove = fake.native.removeAdoptionSession
  fake.native.removeAdoptionSession = async deletion => {
    if (deletion.sessionId === second.sessionId) {
      begin(later, 'Sent before deletion', 'late-native-message')
      end(later, 'Keep this reply')
    }
    return remove(deletion)
  }
  assert.deepEqual(await service.closeBlankWorkbench(run.id, sessionIds), {status: 'retained'})
  assert.deepEqual(fake.adoptionSessionRemovals, [first.sessionId])
  const reopened = await service.get(run.id)
  assert.deepEqual(reopened.routes.map(route => route.sessionId), [second.sessionId])
  assert.equal(git('-C', second.cwd, 'branch', '--show-current'), second.branch)
  assert.ok(later.events.some(event => event.type === 'user/message'))
})

test('dismiss cleanup previews need only metadata and recheck branch occupancy before deleting', async t => {
  const {root, cwd, git, service: shared, options} = await fixture(t)
  const service = new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'dismiss-preview-occupancy', cwd, layout: 'dual'})).id)
  await service.dismiss(run.id)
  const hydrate = t.mock.method(service.store, 'read', () => {
    throw new Error('Unrelated historical snapshots are unavailable')
  })
  const missing = join(root, 'missing-checkout')
  git('worktree', 'add', '--detach', missing, 'HEAD')
  const missingGitDir = git('-C', missing, 'rev-parse', '--absolute-git-dir')
  await rm(missing, {recursive: true})
  const {items} = await service.previewDismissCleanup(run.id)
  assert.equal(items.length, 2)
  for (const item of items) assert.equal(item.canDeleteBranch, true, item.branchReason)
  assert.equal(hydrate.mock.callCount(), 0)

  const [item, other] = items
  const duplicate = join(root, 'duplicate-checkout')
  git('worktree', 'add', '--force', duplicate, other.branch)
  const inspectOther = async () => (await service.previewDismissCleanup(run.id)).items.find(entry => entry.routeId === other.routeId)
  assert.notEqual((await inspectOther()).canDeleteBranch, true)
  await rm(duplicate, {recursive: true})
  assert.notEqual((await inspectOther()).canDeleteBranch, true)
  git('worktree', 'remove', '--force', duplicate)

  // A checkout can disappear while a detached Git operation still reserves a branch.
  await writeFile(join(missingGitDir, 'BISECT_START'), other.branch + '\n')
  assert.match((await inspectOther()).branchReason, /Git 操作/)
  await rm(join(missingGitDir, 'BISECT_START'))
  const {results: [deleted]} = await service.cleanupDismissedWorktrees(run.id, [
    {routeId: other.routeId, fingerprint: other.fingerprint, branchFingerprint: other.branchFingerprint},
  ])
  assert.equal(deleted.branchDeleted, true, deleted.reason)
  assert.equal(git('branch', '--list', other.branch), '')
  assert.ok(git('worktree', 'list', '--porcelain').includes('worktree ' + missing + '\n'))

  await writeFile(join(cwd, '.git', 'BISECT_START'), 'main\n')
  const {results: [kept]} = await service.cleanupDismissedWorktrees(run.id, [
    {routeId: item.routeId, fingerprint: item.fingerprint, branchFingerprint: item.branchFingerprint},
  ])
  assert.equal(kept.directoryRemoved, false)
  assert.equal(kept.branchDeleted, false)
  assert.match(kept.reason, /Git 操作/)
  assert.ok((await lstat(item.path)).isDirectory())
  assert.equal(git('rev-parse', '--verify', 'refs/heads/' + item.branch), git('-C', item.path, 'rev-parse', 'HEAD'))
  assert.equal(hydrate.mock.callCount(), 0)
})

test('ended comparisons retry only explicitly requested unfinished branches after restart', async t => {
  const {cwd, fake, git, service: shared, options} = await fixture(t)
  const reopen = () => new ComparisonService(shared.ctx, {...options, ...dshWorkbenchOptions})
  const service = reopen()
  const run = await service.get((await service.openStandalone({nativeWorkbench: true, requireGitChoice: true,
    clientRequestId: 'dismiss-branch-recovery', cwd, layout: 'triple'})).id)
  const [keep, retry, changed] = run.routes
  const {items} = await service.previewDismissCleanup(run.id)
  const locked = new Set()
  const readReferences = fake.native.readActiveWorktreeReferences
  const lockFor = route => join(cwd, '.git', 'refs', 'heads', route.branch + '.lock')
  t.mock.method(fake.native, 'readActiveWorktreeReferences', async path => {
    const route = [retry, changed].find(candidate => candidate.cwd === path)
    if (route && !locked.has(route.id) && await lstat(path).then(() => false, error => error.code === 'ENOENT')) {
      await writeFile(lockFor(route), '', {flag: 'wx'})
      locked.add(route.id)
    }
    return readReferences(path)
  })
  const approved = items.map(item => ({routeId: item.routeId, fingerprint: item.fingerprint,
    ...(item.routeId !== keep.id && {branchFingerprint: item.branchFingerprint})}))
  await service.dismiss(run.id)
  const {results} = await service.cleanupDismissedWorktrees(run.id, approved)
  assert.equal(locked.size, 2)
  assert.ok(results.every(item => item.directoryRemoved))
  assert.equal(results.find(item => item.routeId === retry.id).branchDeleted, false)
  await Promise.all([retry, changed].map(route => rm(lockFor(route))))

  const restarted = reopen()
  const preview = async route => (await restarted.previewDismissCleanup(run.id)).items.find(item => item.routeId === route.id)
  const selectBranch = item => ({routeId: item.routeId, branchOnly: true,
    fingerprint: item.fingerprint, branchFingerprint: item.branchFingerprint})
  const apply = async approval => (await restarted.cleanupDismissedWorktrees(run.id, [approval])).results[0]
  assert.equal((await preview(keep)).canDeleteBranch, undefined)
  assert.equal((await apply(selectBranch(items.find(item => item.routeId === keep.id)))).branchDeleted, false)
  assert.ok(git('branch', '--list', keep.branch))

  const initialRetry = await preview(retry)
  assert.equal(initialRetry.canRemove, false)
  assert.equal(initialRetry.directoryRemoved, true)
  assert.equal(initialRetry.canDeleteBranch, true, initialRetry.branchReason)
  const oldApproval = selectBranch(initialRetry)
  assert.equal((await apply({...approved.find(item => item.routeId === retry.id), branchOnly: true})).branchDeleted, false)
  // A later mainline commit changes the unmerged count and the reviewed target.
  const oldHead = git('rev-parse', 'HEAD')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'Advance main')
  assert.equal((await apply(oldApproval)).branchDeleted, false)
  const current = await preview(retry)
  assert.equal(current.canDeleteBranch, true, current.branchReason)
  const approval = selectBranch(current)
  assert.notEqual(approval.branchFingerprint, oldApproval.branchFingerprint)
  // A directory rebuilt at the old path cannot be removed by a branch-only retry.
  await mkdir(retry.cwd)
  await writeFile(join(retry.cwd, 'keep.txt'), 'user contents')
  assert.equal((await apply(approval)).branchDeleted, false)
  assert.equal(await readFile(join(retry.cwd, 'keep.txt'), 'utf8'), 'user contents')
  await rm(retry.cwd, {recursive: true})
  git('worktree', 'add', '-q', '--', retry.cwd + '-borrowed', retry.branch)
  assert.equal((await apply(approval)).branchDeleted, false)
  git('worktree', 'remove', '--', retry.cwd + '-borrowed')
  const finished = await apply(approval)
  assert.equal(finished.directoryRemoved, true, finished.reason)
  assert.equal(finished.branchDeleted, true, finished.reason)
  assert.equal(git('branch', '--list', retry.branch), '')
  // Replaying a completed request must never remove a newly created same-name branch.
  git('branch', retry.branch, 'HEAD')
  assert.deepEqual(await apply(approval), finished)
  assert.ok(git('branch', '--list', retry.branch))

  // Even if the tip returns to the original OID, the branch history has changed.
  const ref = 'refs/heads/' + changed.branch
  git('update-ref', '-m', 'Move branch', ref, git('rev-parse', 'HEAD'), oldHead)
  git('update-ref', '-m', 'Return branch', ref, oldHead)
  const rewritten = await preview(changed)
  assert.equal(rewritten.canDeleteBranch, undefined)
  assert.match(rewritten.branchReason, /已变化/)
  assert.ok(git('branch', '--list', changed.branch))
  // If someone completes the removal in Git, close the original receipt permanently.
  git('branch', '-D', '--', changed.branch)
  const removedExternally = await preview(changed)
  assert.equal(removedExternally.branchDeleted, true)
  git('branch', changed.branch, 'HEAD')
  assert.equal((await preview(changed)).canDeleteBranch, undefined)
  assert.ok(git('branch', '--list', changed.branch))
})

test('an interrupted adoption round retains changes made to its unbound checkout and forks again from its pinned commit', async t => {
  const {service, fake, git, a, b, runId, decisionId, winningHead, commitFile, restart} = await adoptedRoundFixture(t)
  fake.failCreate.add(b.title)
  await assert.rejects(service.prepareAdoptionRound(runId, decisionId))
  const interrupted = await service.store.readRun(runId)
  const readyA = interrupted.routes.find(route => route.id === a.id)
  const abandoned = interrupted.routes.find(route => route.id === b.id).workspaceTransition.allocated
  const changedHead = await commitFile({cwd: abandoned.path}, 'commit-before-binding')
  await writeFile(join(abandoned.path, 'unfinished-draft'), 'keep me')

  const resumed = await restart().prepareAdoptionRound(runId, decisionId)
  const newB = resumed.routes.find(route => route.id === b.id)
  assert.equal(resumed.routes[0].sessionId, readyA.sessionId)
  assert.notEqual(newB.repoRoot, abandoned.path)
  assert.equal(git('-C', newB.cwd, 'rev-parse', 'HEAD'), winningHead)
  assert.equal(git('-C', newB.cwd, 'status', '--porcelain'), '')
  assert.equal(git('-C', abandoned.path, 'rev-parse', 'HEAD'), changedHead)
  assert.equal(await readFile(join(abandoned.path, 'unfinished-draft'), 'utf8'), 'keep me')
  assert.ok(resumed.retainedWorktrees.some(tree => tree.routeId === b.id && tree.path === abandoned.path))
  assert.equal(resumed.adoptionRound.ready, true)
})

test('branching after adopting current progress pins the reviewed commit even when the winning branch advances', async t => {
  const {service, fake, git, b, runId, decisionId, commitFile, restart} = await adoptedRoundFixture(t)
  const session = fake.session(b.sessionId)
  begin(session, 'Follow up in B', 'followup-on-B')
  session.events.at(-1).surfaceOp = 'append'
  end(session, 'B has a new answer')
  const answer = (await service.get(runId)).routes[1].result
  const reviewed = await commitFile(b, 'explicitly-adopted-after-answer')
  const {run} = await service.select(runId, b.id, answer.id, true, undefined, decisionId)
  assert.equal(run.selection.continuedFromCurrent, true)
  const unreviewed = await commitFile(b, 'unreviewed-after-adoption')
  const prepared = await restart().prepareAdoptionRound(runId, run.selection.decisionId)
  assert.deepEqual(prepared.routes.map(route => git('-C', route.cwd, 'rev-parse', 'HEAD')), [reviewed, reviewed])
  assert.equal(git('-C', b.cwd, 'rev-parse', 'HEAD'), unreviewed)
})

test('an adopted draft is usable only after its exact contents are committed', async t => {
  const {service, fake, git, b, runId, decisionId, commitFile, restart} = await adoptedRoundFixture(t)
  await writeFile(join(b.cwd, 'draft'), 'reviewed draft')
  const session = fake.session(b.sessionId)
  begin(session, 'Review the draft', 'select-draft')
  session.events.at(-1).surfaceOp = 'append'
  end(session, 'Draft ready')
  const answer = (await service.get(runId)).routes[1].result
  const {run} = await service.select(runId, b.id, answer.id, true, undefined, decisionId)
  git('-C', b.cwd, 'add', 'draft')
  git('-C', b.cwd, 'commit', '-qm', 'reviewed draft')
  const unreviewed = await commitFile(b, 'unreviewed')
  const resumed = restart()
  await assert.rejects(resumed.prepareAdoptionRound(runId, run.selection.decisionId), {code: 'source-changed'})
  git('-C', b.cwd, 'revert', '--no-edit', unreviewed)
  assert.equal((await resumed.prepareAdoptionRound(runId, run.selection.decisionId)).adoptionRound.baseCommit, git('-C', b.cwd, 'rev-parse', 'HEAD'))
})

test('an older adoption with no saved Git pin recovers its frozen reply commit after the branch advances', async t => {
  const {service, git, a, runId, decisionId, winningHead, commitFile, restart} = await adoptedRoundFixture(t)
  await service.store.update(db => {
    delete db.runs.find(run => run.id === runId).selection.roundSource
  })
  const unreviewed = await commitFile(a, 'unreviewed-later')
  const prepared = await restart().prepareAdoptionRound(runId, decisionId)
  assert.equal(prepared.adoptionRound.baseCommit, winningHead)
  assert.equal(git('-C', a.cwd, 'rev-parse', 'HEAD'), unreviewed)
})

test('independent service instances prepare the same adoption round once and both receive its bindings', async t => {
  const {service, restart, runId, decisionId, git} = await adoptedRoundFixture(t)
  const [first, second] = await Promise.all([
    service.prepareAdoptionRound(runId, decisionId),
    restart().prepareAdoptionRound(runId, decisionId),
  ])
  assert.deepEqual(first.adoptionRound, second.adoptionRound)
  assert.equal(first.adoptionRound.ready, true)
  assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 5)
})

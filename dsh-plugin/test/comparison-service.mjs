import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ComparisonService } from '../lib/comparison.js'
import { ComparisonStore } from '../lib/comparison-store.js'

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
  const implementations = []
  const taskModeChanges = []
  const failCreate = new Set()
  const beforeCreate = new Map()
  const admission = new Map()
  const capabilities = { plan: true, trial: true }
  const session = (id) => {
    const value = sessions.get(id)
    if (!value) throw new Error('Unknown fixture session: ' + id)
    return value
  }

  const native = {
    capabilities: () => capabilities,
    canCreateWorkbench: () => true,
    async observe(id) {
      const value = session(id)
      const lastStart = value.events.findLast((event) => event.type === 'turn/start')
      const lastEnd = value.events.findLast((event) => event.type === 'turn/end')
      return {
        sessionId: id, cwd: value.cwd, model: value.model ?? modelA,
        origin:value.origin,status:value.status, children:structuredClone(value.children??[]),childrenKnown:value.childrenKnown??true,
        childSettlements:structuredClone(value.childSettlements??[]),
        events: structuredClone(value.events), queued: value.queue.length > 0,
        activeTurnStartSeq: lastStart && (!lastEnd || lastStart.seq > lastEnd.seq) ? lastStart.seq : null,
        latestCompletedSeq: value.events.findLast((event) => event.type === 'turn/end' && event.data.reason.kind === 'completed')?.seq ?? null,
      }
    },
    async readEvents(id) { return structuredClone(session(id).events) },
    async readOwnEvents(id) { const value=session(id);return structuredClone(value.events.slice(value.inheritedEventCount??0)) },
    async readDurableEvents(id) { return structuredClone(session(id).events) },
    async getAgent(id) { return session(id) },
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
        const events = input.standalone && !input.implementationContinuation ? [] : session(input.sourceSessionId).events.slice(0, input.atSeq + 1)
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
    async enableImplementation(id, path) { implementations.push({ id, path }) },
    async setTaskMode(id, path, mode) { taskModeChanges.push({id, path, mode}) },
    async readSessionReferences(path) {
      return [...sessions].filter(([,s])=>s.cwd===path || s.cwd.startsWith(path+'/')).map(([sessionId,s])=>({sessionId,archived:Boolean(s.archived)}))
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

  return { source, native, session, sessions, createAttempts, deliveries, contextRecords, adoptionSessionRemovals, failCreate, beforeCreate, admission, capabilities, implementations, taskModeChanges, complete }
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-comparison-service-')))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh-home')
  t.after(async () => {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    await rm(root, { recursive: true, force: true })
  })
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
  const service = new ComparisonService({}, options)
  const input = { sourceSessionId: sourceId, question, mode: 'trial', slots, testCommand: 'npm test', startFrom: 'latest-completed' }
  return { root, cwd, fake, service, input, git, options }
}

async function settledStart(service, input) {
  const started = await service.start(input)
  return service.get(started.id)
}

async function completePlan(service, fake, runId, route, requestId, reply) {
  const sent = await service.followup(runId, {clientRequestId: requestId, routeIds: [route.id], text: requestId})
  const dispatch = sent.routes.find(candidate => candidate.id === route.id).dispatches.at(-1)
  fake.complete(route.sessionId, dispatch.requestId, reply)
  return (await service.get(runId)).routes.find(candidate => candidate.id === route.id).result
}

async function mergeFixture(t, requestId) {
  const fixtureState = await fixture(t)
  const {cwd, fake, service, git} = fixtureState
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
  const preview = await service.previewMerge(run.id)
  assert.equal(preview.canApply, true, preview.reason)
  const targetTest = callId => {
    begin(fake.source, 'Verify the project', callId)
    const turn = fake.source.turn
    append(fake.source, 'tool/call', {turn, name: 'bash', callId, arguments: {command: 'npm test'}})
    append(fake.source, 'tool/result', {turn, meta: {exitCode: 0, cwd},
      message: {source: {kind: 'tool', callId}, toolCallId: callId, content: blocks('Tests passed')}}).surfaceOp = 'append'
    end(fake.source, 'Tests passed')
  }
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
  assert.equal(nativeGroup.hasConversation, true)
  assert.equal(nativeGroup.members[0].createdByWorkbench, undefined)
  assert.ok(nativeGroup.members.slice(1).every(member => member.createdByWorkbench))
  assert.equal(dualGroup.title, '2 窗口工作台')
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

  const renamed = await service.renameWorkbench(standalone.id, '  我的双窗口  ')
  assert.equal(renamed.title, '我的双窗口')
  assert.deepEqual(renamed.members, dualGroup.members)
  assert.equal(renamed.layout, dualGroup.layout)
  const reopened = new ComparisonService({workspaceRegistry: {archivedSessionIds: [childId]}}, options)
  const [saved] = await reopened.workbenches(cwd, childId)
  assert.equal(saved.title, '我的双窗口')
  assert.deepEqual(saved.members.map(member => member.sessionId), standalone.routes.map(route => route.sessionId))
  assert.equal(saved.members[1].unavailable, true)
  await assert.rejects(service.renameWorkbench(standalone.id, '多行\n名称'), {code: 'bad-request'})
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
  assert.equal(fake.deliveries[0].sessionId, sourceId)
  assert.equal(fake.deliveries[0].nativeSource, true)
  assert.deepEqual(fake.deliveries.map(delivery => delivery.text), [message, message, message])
  assert.equal(fake.deliveries[1].nativeSource, undefined)
  for (const [index, item] of fake.deliveries.entries()) fake.complete(item.sessionId, item.requestId, 'Reply ' + index)
  const complete = await service.get(run.id)
  assert.deepEqual(complete.routes.map(route => route.result.replies[0]), ['Reply 0', 'Reply 1', 'Reply 2'])
  const continuation = await service.select(run.id, complete.routes[2].id)
  assert.equal(continuation.sessionId, complete.routes[2].sessionId)
  assert.equal(continuation.run.selection.routeId, complete.routes[2].id)
  assert.equal((await service.list(sourceId)).continuationSessionId, complete.routes[2].sessionId)
  assert.deepEqual(fake.implementations, [])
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
  assert.ok(fake.deliveries.every(item => item.text.includes('请先给出方案')))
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
  // Regression (run.phase): a workbench still waiting for a window to pick a model must not
  // be reported as 'running' — it is 'preparing' with a wait reason.
  assert.equal(ready.phase, 'preparing', 'awaiting model selection must not mark the workbench running')
  assert.match(ready.waitReason ?? '', /选择模型|准备/)
  const batch = ready.broadcasts[0]
  assert.deepEqual(batch.routeIds, ready.routes.slice(1).map(route => route.id))
  assert.equal(fake.deliveries.length, 1)
  const dispatch = ready.routes[2].dispatches.at(-1)
  assert.equal(dispatch.phase, 'not-sent')
  assert.match(dispatch.error, /选择模型/)
  assert.equal(dispatch.question, question)
  await service.setTaskMode(pending.id, missing.id, 'trial')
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

test('native task mode changes stay local unless explicitly remembered and reject unsafe windows', async (t) => {
  const {fake, service} = await fixture(t)
  const preset = {id: 'task-mode', name: '双外援', mode: 'plan', slots}
  await service.saveSettings({...await service.settings(), taskPresetId: preset.id, presets: [preset]})
  const opened = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: ''})
  assert.equal(opened.mode, 'plan')
  assert.deepEqual(fake.createAttempts.map(input => input.taskMode), ['plan', 'plan'])
  const [mainline, first, second] = opened.routes
  const settingsBefore = await service.settings()
  const switched = await service.setTaskMode(opened.id, first.id, 'trial')
  assert.equal(switched.routes[1].taskMode, 'trial')
  assert.equal(switched.routes[2].taskMode ?? switched.mode, 'plan')
  assert.equal(switched.routes[0].taskMode, mainline.taskMode)
  assert.equal(switched.mode, 'plan')
  assert.deepEqual(await service.settings(), settingsBefore)
  assert.deepEqual(fake.taskModeChanges, [{id: first.sessionId, path: first.cwd, mode: 'trial'}])
  await service.setTaskMode(opened.id, first.id, 'trial', true)
  assert.equal((await service.settings()).presets.find(item => item.id === preset.id).mode, 'trial')
  assert.equal((await service.get(opened.id)).routes[2].taskMode ?? opened.mode, 'plan')
  await assert.rejects(service.setTaskMode(opened.id, mainline.id, 'trial'), badState)
  begin(fake.session(second.sessionId), 'Still working')
  await assert.rejects(service.setTaskMode(opened.id, second.id, 'trial'), error => error.code === 'busy')
  end(fake.session(second.sessionId), 'Finished')
  service.ctx.get = name => name === 'workingDirectory' ? {
    async set(agent, cwd) { agent.cwd = cwd; return cwd },
  } : undefined
  await assert.rejects(service.setWorktree(opened.id, first.id, {mode: 'current'}), badState)
  await service.setTaskMode(opened.id, first.id, 'plan')
  await service.setWorktree(opened.id, first.id, {mode: 'current'})
  await assert.rejects(service.setTaskMode(opened.id, first.id, 'trial'), error => error.code === 'unavailable')
  assert.equal(fake.taskModeChanges.length, 3, 'rejected changes never alter native permissions')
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
  assert.deepEqual(fake.deliveries.slice(delivered).map(item => item.sessionId), [first.sessionId, second.sessionId])
})

test('starts implementation in the adopted independent worktree and queues the chosen plan once', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'implement-in-place', cwd})
  const route = (await service.get(opened.id)).routes[1]
  fake.session(route.sessionId).model = modelB
  const sent = await service.followup(opened.id, {clientRequestId: 'implementation-plan', routeIds: [route.id], text: 'Plan a fix'})
  fake.complete(route.sessionId, sent.routes[1].dispatches.at(-1).requestId, 'The chosen implementation plan')
  const result = (await service.get(opened.id)).routes[1].result
  const adopted = await service.select(opened.id, route.id, result.id)
  const args = [opened.id, route.id, route.sessionId, adopted.run.selection.decisionId]
  const [started, repeated] = await Promise.all([service.startImplementation(...args), service.startImplementation(...args)])
  assert.equal(started.run.selection.sessionId, route.sessionId)
  assert.equal(repeated.run.selection.sessionId, route.sessionId)
  assert.equal(started.run.routes[1].cwd, route.cwd)
  assert.equal(started.run.routes[1].taskMode, 'trial')
  assert.equal(started.run.selection.resultId, result.id)
  assert.equal(fake.createAttempts.length, 2)
  assert.deepEqual(fake.taskModeChanges, [{id: route.sessionId, path: route.cwd, mode: 'trial'}])
  assert.equal(fake.deliveries.filter(delivery => delivery.text.includes('The chosen implementation plan')).length, 1)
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
  await assert.rejects(service.startImplementation(...args), {code: 'git-setup-required'})
  await assert.rejects(readFile(join(cwd, '.git', 'HEAD')), {code: 'ENOENT'})
  const previous = [process.env.GIT_AUTHOR_NAME, process.env.GIT_AUTHOR_EMAIL, process.env.GIT_COMMITTER_NAME, process.env.GIT_COMMITTER_EMAIL]
  const names = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']
  for (const [index, key] of names.entries()) process.env[key] = index % 2 ? 'test@example.org' : 'Test'
  t.after(() => names.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key]
    else process.env[key] = previous[index]
  }))
  const preview = await service.previewInitialGit(cwd)
  await assert.rejects(service.startImplementation(opened.id, route.id, route.sessionId, 'outdated-decision',
    {fingerprint: preview.fingerprint, paths: ['answer.txt']}), {code: 'bad-state'})
  await assert.rejects(readFile(join(cwd, '.git', 'HEAD')), {code: 'ENOENT'})
  fake.failCreate.add(route.title)
  await assert.rejects(service.startImplementation(...args, {fingerprint: preview.fingerprint, paths: ['answer.txt']}), /Fixture directory refused/)
  const pending = (await service.get(opened.id)).routes[0].implementationPreparation
  assert.equal((await service.get(opened.id)).selection.sessionId, route.sessionId)
  const restarted = new ComparisonService({}, options)
  const started = await restarted.startImplementation(...args)
  const selected = started.run.routes[0]
  assert.equal(started.run.id, opened.id)
  assert.equal(selected.id, route.id)
  assert.equal(selected.cwd, pending.allocated.path)
  assert.notEqual(selected.sessionId, route.sessionId)
  assert.equal(started.run.routes[1].sessionId, sibling.sessionId)
  assert.equal(started.run.routes[1].cwd, cwd)
  assert.equal(started.run.selection.resultId, result.id)
  assert.equal(started.run.selection.sessionId, selected.sessionId)
  assert.equal(selected.priorAttempts[0].result.id, result.id)
  assert.ok(fake.session(selected.sessionId).events.some(event => JSON.stringify(event).includes('Change answer.txt to 42')))
  await writeFile(join(selected.cwd, 'answer.txt'), '42\n')
  fake.complete(selected.sessionId, selected.dispatches[0].requestId, 'Implemented and verified')
  const finished = await restarted.get(opened.id)
  assert.equal(finished.routes[0].dispatches.length, 1, 'inherited history is not a second dispatch')
  assert.equal(finished.routes[0].result.status, 'completed')
  assert.deepEqual(finished.routes[0].result.files, ['answer.txt'])
  assert.equal(await readFile(join(cwd, 'answer.txt'), 'utf8'), '41\n')
  assert.equal(await readFile(join(cwd, 'keep-local.txt'), 'utf8'), 'local only\n')
  assert.equal(execFileSync('git', ['-C', cwd, 'ls-files'], {encoding: 'utf8'}).trim(), 'answer.txt')
})

test('a newly adopted plan in the same window gets its own implementation and preserves the earlier result', async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'implement-revised-plan', cwd})
  const route = (await service.get(opened.id)).routes[1]
  fake.session(route.sessionId).model = modelB
  const firstResult = await completePlan(service, fake, opened.id, route, 'first-plan', 'First implementation proposal')
  const firstAdoption = await service.select(opened.id, route.id, firstResult.id)
  const first = await service.startImplementation(opened.id, route.id, route.sessionId, firstAdoption.run.selection.decisionId)
  const firstDispatch = first.run.routes[1].dispatches.at(-1)
  fake.complete(route.sessionId, firstDispatch.requestId, 'Finished the first implementation')
  const revisedResult = await completePlan(service, fake, opened.id, route, 'revised-plan', 'Revised implementation proposal')
  const revisedAdoption = await service.select(opened.id, route.id, revisedResult.id)
  assert.notEqual(revisedAdoption.run.selection.decisionId, firstAdoption.run.selection.decisionId)
  const restarted = new ComparisonService({}, options)
  const count = fake.deliveries.length
  const args = [opened.id, route.id, route.sessionId, revisedAdoption.run.selection.decisionId]
  const [revised, repeated] = await Promise.all([restarted.startImplementation(...args), restarted.startImplementation(...args)])
  assert.equal(fake.deliveries.length, count + 1)
  assert.match(revised.text, /Revised implementation proposal/)
  assert.doesNotMatch(revised.text, /First implementation proposal/)
  assert.equal(repeated.text, revised.text)
  assert.notEqual(revised.run.routes[1].dispatches.at(-1).requestId, firstDispatch.requestId)
  assert.equal(revised.run.routes[1].dispatches.find(dispatch => dispatch.id === firstDispatch.id).result.replies[0],
    'Finished the first implementation')
  assert.equal(revised.run.routes[1].sessionId, route.sessionId)
  assert.equal(revised.run.routes[1].cwd, route.cwd)
})

test('a newer reply after adoption requires selecting the current plan before implementation', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'implementation-plan-changed', cwd})
  const route = (await service.get(opened.id)).routes[0]
  fake.session(route.sessionId).model = modelA
  const original = await completePlan(service, fake, opened.id, route, 'original-plan', 'The original proposal')
  const adopted = await service.select(opened.id, route.id, original.id)
  const current = await completePlan(service, fake, opened.id, route, 'updated-discussion', 'The updated proposal')
  const count = fake.deliveries.length
  await assert.rejects(service.startImplementation(opened.id, route.id, route.sessionId, adopted.run.selection.decisionId),
    {code: 'comparison-stale-result'})
  assert.equal(fake.deliveries.length, count)
  const selected = await service.select(opened.id, route.id, current.id)
  const implemented = await service.startImplementation(opened.id, route.id, route.sessionId, selected.run.selection.decisionId)
  assert.match(implemented.text, /The updated proposal/)
})

test('a confirmed cancelled implementation retries once on the same window with a new native request', async (t) => {
  const {cwd, fake, service, options} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'implementation-cancel-retry', cwd})
  const route = (await service.get(opened.id)).routes[0]
  fake.session(route.sessionId).model = modelA
  const result = await completePlan(service, fake, opened.id, route, 'cancelled-plan', 'The selected proposal')
  const adopted = await service.select(opened.id, route.id, result.id)
  const args = [opened.id, route.id, route.sessionId, adopted.run.selection.decisionId]
  const started = await service.startImplementation(...args)
  const dispatch = started.run.routes[0].dispatches.at(-1)
  const cancelled = await service.cancel(opened.id, route.id, dispatch.id)
  assert.equal(cancelled.routes[0].dispatches.at(-1).phase, 'cancelled')
  const restarted = new ComparisonService({}, options)
  const count = fake.deliveries.length
  const [retried] = await Promise.all([restarted.startImplementation(...args), restarted.startImplementation(...args)])
  const next = retried.run.routes[0].dispatches.at(-1)
  assert.notEqual(next.requestId, dispatch.requestId)
  assert.equal(next.phase, 'queued')
  assert.equal(next.text, dispatch.text)
  assert.equal(retried.run.routes[0].sessionId, route.sessionId)
  assert.equal(fake.deliveries.length, count + 1)
  assert.equal(fake.session(route.sessionId).queue.length, 1)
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
  await assert.rejects(service.startImplementation(...args), /Fixture directory refused/)
  const pending = (await service.get(opened.id)).routes[0].implementationPreparation
  const marker = join(pending.allocated.path, 'recover-this-output.txt')
  await writeFile(marker, 'Preserve the output in the pending worktree\n')
  await fake.native.selectLayoutModel(route.sessionId, modelB)
  await fake.native.selectLayoutModel(route.sessionId, modelA)
  const restarted = new ComparisonService({}, options)
  const resumed = await restarted.startImplementation(...args)
  const selected = resumed.run.routes[0]
  assert.equal(resumed.run.selection.sessionId, selected.sessionId)
  assert.equal(selected.implementationPreparation, undefined)
  assert.equal(selected.dispatches.at(-1).phase, 'queued')
  assert.ok(fake.session(selected.sessionId).events.some(event => JSON.stringify(event).includes('Keep the full chosen plan')))
  assert.equal(await readFile(marker, 'utf8'), 'Preserve the output in the pending worktree\n')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'common uncommitted work\n')
})

test('a failed implementation retries in the existing worktree without erasing its partial changes', async (t) => {
  const {cwd, fake, service} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'implementation-failed-retry', cwd})
  const route = (await service.get(opened.id)).routes[0]
  fake.session(route.sessionId).model = modelA
  const result = await completePlan(service, fake, opened.id, route, 'retryable-plan', 'Implement this confirmed plan')
  const adopted = await service.select(opened.id, route.id, result.id)
  const args = [opened.id, route.id, route.sessionId, adopted.run.selection.decisionId]
  const started = await service.startImplementation(...args)
  const initial = started.run.routes[0].dispatches.at(-1)
  await writeFile(join(route.cwd, 'README.md'), 'Useful partial implementation\n')
  fake.complete(route.sessionId, initial.requestId, 'Stopped after a tool error', {reason: 'error'})
  assert.equal((await service.get(opened.id)).routes[0].dispatches.at(-1).result.status, 'failed')
  const count = fake.deliveries.length
  const retried = await service.startImplementation(...args)
  assert.equal(fake.deliveries.length, count + 1)
  assert.notEqual(retried.run.routes[0].dispatches.at(-1).requestId, initial.requestId)
  assert.equal(retried.run.routes[0].cwd, route.cwd)
  assert.equal(retried.run.routes[0].sessionId, route.sessionId)
  assert.equal(await readFile(join(route.cwd, 'README.md'), 'utf8'), 'Useful partial implementation\n')
  assert.match(retried.text, /Implement this confirmed plan/)
})

test('an older task workbench cannot start implementation after the mainline adopted another workbench', async (t) => {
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
  await assert.rejects(service.startImplementation(first.id, a.id, a.sessionId, older.run.selection.decisionId),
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
  await assert.rejects(service.startImplementation(first.id, a.id, a.sessionId, older.run.selection.decisionId),
    {code: 'comparison-stale-selection'})
  assert.equal((await service.list(sourceId)).continuationSessionId, b.sessionId)
  assert.equal(fake.deliveries.length, count)
  assert.equal((await service.get(first.id)).routes[1].sessionId, a.sessionId)
  assert.equal(await readFile(join(forkPath, 'keep-fork-output.txt'), 'utf8'), 'Pending fork output\n')
})

test('Git merge receipts survive restart and verification only accepts new target tests for the merged content', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  await writeFile(join(cwd, 'README.md'), 'common original\n')
  const targetTest = (callId, exitCode, directory = cwd) => {
    begin(fake.source, 'Verify the target branch', 'verify-' + callId)
    const turn = fake.source.turn
    append(fake.source, 'tool/call', {turn, name: 'bash', callId, arguments: {command: 'npm test', cwd: directory}})
    append(fake.source, 'tool/result', {turn, meta: {exitCode, cwd: directory},
      message: {source: {kind: 'tool', callId}, toolCallId: callId, isError: exitCode !== 0, content: blocks('Test output')}}).surfaceOp = 'append'
    end(fake.source, 'Verification finished')
  }
  targetTest('old-test-before-merge', 0)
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
  const preview = await service.previewMerge(opened.id)
  assert.equal(preview.canApply, true, preview.reason)
  const applied = await service.applyMerge(opened.id, preview.fingerprint)
  assert.equal(applied.merge.status, 'applied')
  assert.equal(applied.merge.source.head, candidateHead)
  assert.equal(applied.merge.target.head, candidateHead)
  assert.equal(applied.merge.targetSessionId, sourceId)
  assert.equal(applied.merge.verification.status, 'pending', 'candidate tests and old target tests do not verify the merge')
  assert.equal(await readFile(join(cwd, 'README.md'), 'utf8'), 'verified candidate change\n')

  const restarted = new ComparisonService({}, options)
  const restored = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(restored.id, applied.merge.id)
  assert.equal(restored.verification.status, 'pending')
  const repeated = await restarted.applyMerge(opened.id, preview.fingerprint)
  assert.equal(repeated.merge.id, applied.merge.id)
  assert.equal((await restarted.get(opened.id)).merges.length, 1)

  targetTest('wrong-worktree-test', 0, route.cwd)
  assert.equal((await restarted.get(opened.id)).merges.at(-1).verification.status, 'pending')
  targetTest('failed-target-test', 1)
  assert.equal((await restarted.get(opened.id)).merges.at(-1).verification.status, 'failed')
  targetTest('passed-target-test', 0)
  const verified = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(verified.verification.status, 'passed')
  assert.equal(verified.targetChanged, false)

  await writeFile(join(cwd, 'README.md'), 'unverified changes after merge\n')
  const changed = (await restarted.get(opened.id)).merges.at(-1)
  assert.equal(changed.targetChanged, true)
  assert.equal(changed.verification.status, 'passed', 'the historical result remains recorded with a changed-target marker')
  assert.equal(changed.id, applied.merge.id)
})

test('tests run while a merge is being prepared cannot verify the new target and repeated refreshes keep evidence stable', async (t) => {
  const {fake, service, run, preview, targetTest, git} = await mergeFixture(t, 'merge-time-boundary')
  const initialHead = git('rev-parse', 'HEAD')
  const update = service.store.update.bind(service.store)
  let injected = false
  service.store.update = async callback => {
    const result = await update(callback)
    const saved = (await service.store.read()).runs.find(item => item.id === run.id)
    if (!injected && saved.merges?.some(record => record.status === 'applying')) {
      injected = true
      assert.equal(git('rev-parse', 'HEAD'), initialHead)
      targetTest('tests-on-old-code-during-merge')
    }
    return result
  }
  const applied = await service.applyMerge(run.id, preview.fingerprint)
  assert.equal(injected, true)
  assert.equal(applied.merge.status, 'applied')
  assert.equal(applied.merge.verification.status, 'pending')
  assert.ok(applied.merge.verification.sourceAtSeq >= fake.source.events.at(-1).seq)
  assert.equal((await service.get(run.id)).merges.at(-1).verification.status, 'pending')
  targetTest('tests-after-merge')
  const verified = (await service.get(run.id)).merges.at(-1)
  assert.equal(verified.verification.status, 'passed')
  assert.equal(verified.verification.evidence.provenance.callSeq,
    fake.source.events.find(event => event.type === 'tool/call' && event.data.callId === 'tests-after-merge').seq)
  await delay(5)
  const repeated = (await service.get(run.id)).merges.at(-1)
  assert.deepEqual(repeated, verified)
})

test('a retry after a failed merge intent returns the latest successful receipt on subsequent delivery', async (t) => {
  const {fake, service, options, run, preview} = await mergeFixture(t, 'merge-retry-intent')
  const update = service.store.update.bind(service.store)
  let blocked = false
  service.store.update = async callback => {
    const result = await update(callback)
    const saved = (await service.store.read()).runs.find(item => item.id === run.id)
    if (!blocked && saved.merges?.some(record => record.status === 'applying')) {
      blocked = true
      fake.source.queue.push({id: 'target-became-busy', content: blocks('Another task'), source: {kind: 'user', rpcId: 'other-task'}})
    }
    return result
  }
  await assert.rejects(service.applyMerge(run.id, preview.fingerprint), {code: 'stale-preview'})
  const failed = (await service.get(run.id)).merges.at(-1)
  assert.equal(failed.status, 'uncertain')
  fake.source.queue.length = 0
  const applied = await service.applyMerge(run.id, preview.fingerprint)
  assert.equal(applied.merge.status, 'applied')
  assert.notEqual(applied.merge.id, failed.id)
  const restarted = new ComparisonService({}, options)
  const repeated = await restarted.applyMerge(run.id, preview.fingerprint)
  assert.equal(repeated.merge.id, applied.merge.id)
  assert.equal(repeated.merge.status, 'applied')
  assert.equal((await restarted.get(run.id)).merges.length, 2)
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
    assert.deepEqual(await service.worktreeOptions(standalone.id), {git: initialized, canCreate: false, worktrees: []})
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

test('opens native standalone layouts from settings and changes a window directory without replacing its chat', async (t) => {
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
  assert.equal(switched.routes[0].sessionId, route.sessionId)
  assert.equal(switched.routes[0].branch, 'codex/native-worktree')
  assert.notEqual(switched.routes[0].cwd, cwd)
  assert.equal(switched.routes[0].result.replies[0], 'Conversation stays')
  assert.equal(fake.createAttempts.length, 3)
  const task = await settledStart(service, {nativeWorkbench: true, sourceSessionId: sourceId, question: ''})
  assert.equal(task.routes.length, 6)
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
  assert.equal((await service.notifications(sourceId)).run.id, first.id)
  assert.equal((await service.notifications(sourceId, first.id)).run, undefined)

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
  try { await Promise.race([ticking, delay(500, undefined, { ref: false })]) }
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
  await assert.rejects(service.implement(run.id, route.id), badState)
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
  const implementing = await service.implement(run.id, route.id)
  const implementation = implementing.run.routes[0].dispatches.at(-1)
  assert.equal(implementation.purpose, 'implementation')
  await service.implement(run.id, route.id)
  assert.equal(fake.deliveries.filter(delivery=>delivery.requestId===implementation.requestId).length,1)
  fake.complete(route.sessionId, implementation.requestId, 'Implementation team finished')
  await service.get(run.id)
  const native = fake.session(route.sessionId)
  append(native, 'user/message', { id: 'runtime-context', source: { kind: 'runtime-context', rpcId: 'irrelevant' },
    content: blocks('Host context') }).surfaceOp = 'append'
  const message = composerMessage(native, 'composer-uuid', '按方案实施', 'native-rpc')
  await service.tick()
  const queued = (await service.store.read()).runs.find((value) => value.id === run.id).routes[0]
  assert.equal(queued.phase, 'queued')
  assert.equal(queued.dispatches.length, 3)
  const discovery = queued.dispatches[2]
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
  assert.equal(updated.dispatches.length, 3)
  assert.equal(updated.dispatches[2].id, discovery.id)
  assert.deepEqual(updated.dispatches[0].result, first)
  assert.equal(updated.result.endSeq, finished.seq)
  assert.equal(updated.result.sharedTurn, false)
  assert.deepEqual(updated.result.replies, ['Implemented in this same native session'])
  assert.deepEqual(updated.result.files, ['implementation.txt'])
  assert.deepEqual(updated.result.tests.map(({ command, output, status }) => ({ command, output, status })),
    [{ command: 'npm test', output: 'passed', status: 'passed' }])
  assert.match(updated.result.patch, /from the actual native follow-up/)
  assert.equal(fake.deliveries.length, 3, 'native composer observation did not send a duplicate request')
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

test('resumes an uncertain target on its original request id when the original admission never completed', async (t) => {
  const { fake, service, input, options } = await fixture(t)
  const run = await settledStart(service, input)
  const first = run.routes[0]
  const submission = { clientRequestId: 'unknown-admission', routeIds: [first.id], text: 'Keep the original native request' }
  fake.admission.set(first.title, 'timeout')
  const timedOut = await service.followup(run.id, submission)
  const dispatch = timedOut.routes[0].dispatches.at(-1)
  assert.equal(dispatch.phase, 'uncertain')
  fake.admission.delete(first.title)
  const restarted = new ComparisonService({}, options)
  const resent = await restarted.retryBroadcastTarget(run.id, submission.clientRequestId, first.id, dispatch.id)
  assert.equal(resent.routes[0].dispatches.at(-1).requestId, dispatch.requestId)
  assert.equal(resent.routes[0].dispatches.at(-1).phase, 'queued')
  const sends = fake.deliveries.length
  await restarted.followup(run.id, submission)
  assert.equal(fake.deliveries.length, sends)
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

test('a cancelled-before-admission dispatch keeps its flag through an uncertain reset and is never duplicated', async (t) => {
  const { fake, service, input } = await fixture(t)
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

  // Explicit retry of the original target: because the flag survived, the SAME requestId is
  // resent (never a fresh one), so no duplicate reservation is created.
  const retried = await service.retryBroadcastTarget(run.id, submission.clientRequestId, route.id, dispatch.id)
  const after = retried.routes[0].dispatches
  assert.equal(after.length, reserved.routes[0].dispatches.length, 'retry must not append a duplicate dispatch')
  assert.equal(after.at(-1).requestId, dispatch.requestId, 'flag must survive so the same request id is reused')
  assert.equal(after.at(-1).phase, 'queued')
  assert.equal(fake.deliveries.length, initialSends + 1)

  // A second retry on an already-accepted window is a no-op (idempotent).
  await service.retryBroadcastTarget(run.id, submission.clientRequestId, route.id, dispatch.id)
  assert.equal(fake.deliveries.length, initialSends + 1, 'accepted windows are not resent')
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
  assert.deepEqual(fake.implementations,[])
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
  assert.deepEqual(fake.deliveries.map(delivery => delivery.sessionId),[first.sessionId,second.sessionId])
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

test('a workbench keeps its sessions, common Git start and history while adding and moving windows', async (t) => {
  const {cwd, fake, service, options, git} = await fixture(t)
  const opened = await service.openStandalone({nativeWorkbench: true, requireGitChoice: true, layout: 'dual',
    clientRequestId: 'compose-windows', cwd})
  const original = await service.get(opened.id)
  const [first, second] = original.routes
  begin(fake.session(first.sessionId), 'Keep the original conversation', 'first-workbench-message')
  end(fake.session(first.sessionId), 'Original answer')
  await service.get(original.id)
  const [added, repeated] = await Promise.all([
    service.addWorkbenchWindow(original.id, 'same-click'), service.addWorkbenchWindow(original.id, 'same-click'),
  ])
  assert.equal(added.id, repeated.id)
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
  assert.equal(fake.deliveries.length, 0)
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
  assert(cleanup.items.every(item => !item.canRemove), 'explicitly chosen directories are never reclaimed')
  await assert.rejects(service.cleanup(run.id, cleanup.fingerprint), badState)
  assert.equal(await readFile(join(borrowed, 'user-note.txt'), 'utf8'), 'preexisting untracked note\n')
  assert.equal(git('-C', createdRoute.cwd, 'branch', '--show-current'), 'codex/named-checkout')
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
  await assert.rejects(service.setWorktree(opened.id, before.id, choice), /codex\/occupied/)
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
  const settings=await service.settings()
  await service.saveSettings({...settings,workspaceSource:'fixed',fixedWorkspace:other})
  assert.equal((await service.settings()).startMaximized,false)
  assert.equal((await service.prepareStandalone(undefined,sourceId)).source.cwd,other)
  assert.equal((await service.prepareStandalone(undefined,undefined,true)).workspaceRequired,true)
  assert.equal((await authoritative.prepareStandalone(undefined,sourceId,true)).source.cwd,other)
  assert.equal((await authoritative.prepareStandalone(cwd,sourceId,true)).source.cwd,cwd)
  await assert.rejects(service.openStandalone({clientRequestId:'missing-layout-project',layout:'dual'}), e=>e.code==='workspace-required')
  await service.saveSettings({...await service.settings(),workspaceSource:'ask'})
  assert.equal((await service.prepareStandalone(undefined,sourceId)).workspaceRequired,true)
  await assert.rejects(service.prepareStandalone(join(root,'does-not-exist')),e=>e.code==='bad-request')
  assert.equal(fake.createAttempts.length,0,'directory inspection never creates sessions')
})

test('independent and task presets, empty test commands and frozen worktree preferences survive settings updates', async (t) => {
  const {cwd,service,input,fake}=await fixture(t)
  const config={automatic:'explicit',defaultPresetId:'solo',standalonePresetId:'solo',taskPresetId:'task',stopOthersOnSelect:false,
    startupBehavior:'preset',workspaceSource:'context',defaultLayout:'triple',startMaximized:false,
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
  await assert.rejects(service.implement(run.id, original.id),e=>e.code==='unavailable')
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
  assert.equal(fake.deliveries.length,1,'no prompt is sent until the user authorizes implementation')
  assert.equal((await service.restore(run.id, original.id, original.result.id, true)).id,restored.id)
  const implementation = await service.implement(restored.id,independent.id)
  assert.equal(implementation.run.routes[0].implementationEnabled,true)
  assert.equal(fake.deliveries.at(-1).sessionId,independent.sessionId)
  assert.deepEqual(fake.implementations,[{id:independent.sessionId,path:independent.cwd}])
  assert.deepEqual(await readFile(join(cwd,'.git','index')),index)
  assert.deepEqual(await fake.native.readEvents(route.sessionId),planEvents)
})

test('non-Git project discussion reads the chosen directory and cannot escalate to shared writes', async (t) => {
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
  await assert.rejects(service.implement(run.id,run.routes[0].id),e=>e.code==='unavailable')
  assert.equal(fake.implementations.length,0)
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
  assert.deepEqual((await service.list('', 'standalone')).runs, [])
  assert.equal(fake.deliveries.length,0,'discard and cleanup never send an agent request')
})

test('unavailable saved models do not block other preferences but cannot start a new window', async (t) => {
  const {cwd,service,fake}=await fixture(t)
  const settings={automatic:'explicit',defaultPresetId:'offline',stopOthersOnSelect:false,
    presets:[{id:'offline',name:'暂不可用',mode:'plan',slots:[{...slots[0],model:{provider:'removed',model:'missing'}}]}]}
  const saved=await service.saveSettings({...settings,workspaceSource:'fixed',fixedWorkspace:cwd})
  assert.equal(saved.fixedWorkspace,cwd)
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
  await assert.rejects(service.previewTaskAdoptionCleanup(run.id), badState)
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
  assert.ok(!handoff.text.includes('请按已采用的方案在当前工作树实施并验证'), 'adoption is not the old implementation prompt')
  assert.equal(fake.implementations.length, 0)
  await assert.rejects(readdir(join(cwd, '.git')), {code: 'ENOENT'})
  const restarted = new ComparisonService({}, options)
  const again = await restarted.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(again.confirmed, true)
  assert.equal(fake.deliveries.length, calls)
  assert.equal(fake.contextRecords.length, 1, 'restart/retry does not duplicate an accepted context record')
  assert.equal(fake.source.events.filter(event => event.type === 'plugin:dsh-multipane/adoption-context').length, 1)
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
  await assert.rejects(service.previewTaskAdoptionCleanup(run.id), badState)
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

test('task adoption refuses to acknowledge a failed context flush after the mainline starts a newer turn', async t => {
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
  await assert.rejects(restarted.previewTaskAdoptionCleanup(run.id), badState)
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
  await assert.rejects(service.previewTaskAdoptionCleanup(run.id), badState)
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
  const cleanup = await restarted.previewTaskAdoptionCleanup(run.id)
  assert(!cleanup.items.some(item => item.canRemove && ['mainline', route.id].includes(item.routeId)), 'mainline and selected source remain protected')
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

test('task adoption cleanup only removes confirmed unchosen worktrees and keeps their chat evidence', async t => {
  const {cwd, fake, service, run, route, result} = await taskAdoptionFixture(t)
  const other = (await service.get(run.id)).routes[2]
  fake.session(other.sessionId).model = modelA
  const otherResult = await completePlan(service, fake, run.id, other, 'other-plan', '未选方案仍保留聊天')
  await assert.rejects(service.confirmTaskAdoptionCleanup(run.id, 'not-confirmed'), badState)
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  const accepted = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(accepted.confirmed, true)
  const cleanup = await service.previewTaskAdoptionCleanup(run.id)
  assert.deepEqual(cleanup.items.filter(item => item.canRemove).map(item => item.routeId), [other.id])
  assert.equal(cleanup.items.find(item => item.routeId === 'mainline').canRemove, false)
  await writeFile(join(other.cwd, 'late-file.txt'), 'new file after preview\n')
  await assert.rejects(service.confirmTaskAdoptionCleanup(run.id, cleanup.fingerprint), {code: 'stale-preview'})
  assert.equal(await readFile(join(other.cwd, 'late-file.txt'), 'utf8'), 'new file after preview\n')
  await rm(join(other.cwd, 'late-file.txt'))
  const renewed = await service.previewTaskAdoptionCleanup(run.id)
  const cleaned = await service.confirmTaskAdoptionCleanup(run.id, renewed.fingerprint)
  assert.deepEqual(cleaned.removed, [other.id])
  assert.equal(cleaned.run.selection.routeId, 'mainline')
  assert.equal(cleaned.run.routes[2].result.id, otherResult.id)
  assert.equal(fake.session(other.sessionId).events.findLast(event => event.type === 'assistant/message').data.message.content[0].text,
    '未选方案仍保留聊天')
  await assert.rejects(readdir(other.cwd), {code: 'ENOENT'})
  assert.ok((await readdir(cwd)).includes('README.md'))
  assert.ok((await readdir(route.cwd)).includes('README.md'))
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
  const events = structuredClone(fake.session(route.sessionId).events)
  const first = await service.prepareImplementation(...args)
  const repeated = await service.prepareImplementation(...args)
  assert.equal(first.run.selection.sessionId, route.sessionId)
  assert.equal(repeated.run.routes[1].cwd, route.cwd)
  assert.equal(fake.deliveries.length, deliveries)
  assert.deepEqual(fake.session(route.sessionId).events, events)
  assert.equal(fake.implementations.length, 0)
  assert.equal(first.run.routes[1].taskMode, 'trial')
  assert.ok(!first.run.routes[1].dispatches.some(dispatch => dispatch.purpose === 'implementation'))
})

test('task adoption previews exact unselected chats and worktrees while defaulting to preserve them', async t => {
  const {fake, service, run, route, result} = await taskAdoptionFixture(t)
  const other = run.routes[2]
  const preview = await service.previewTaskAdoption(run.id, route.id, result.id)
  assert.ok(preview.cleanup?.fingerprint)
  const target = preview.cleanup.items.find(item => item.routeId === other.id)
  assert.equal(target.sessionId, other.sessionId)
  assert.equal(target.path, other.repoRoot ?? other.cwd)
  assert.equal(target.canRemove, true, target.reason)
  assert.equal(target.deleteWorktree, true)
  assert.deepEqual(target.sessionRevisions.map(item => item.sessionId), [other.sessionId])
  assert(preview.cleanup.items.every(item => !item.canRemove || !['mainline', route.id].includes(item.routeId)))
  const original = structuredClone(fake.session(other.sessionId).events)
  const accepted = await service.confirmTaskAdoption(run.id, route.id, result.id, preview.fingerprint)
  assert.equal(accepted.confirmed, true)
  assert.deepEqual(fake.adoptionSessionRemovals, [])
  assert.deepEqual(fake.session(other.sessionId).events, original)
  assert.ok((await readdir(other.cwd)).includes('README.md'))
  assert.equal(accepted.run.selection.routeId, 'mainline')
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

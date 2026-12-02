import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ComparisonService } from '../lib/comparison.js'

const model = { provider: 'local-test', model: 'team-fixture' }
const blocks = text => [{ type: 'text', text }]

async function adoptedRoute(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qask-team-results-')))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh')
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(root, { recursive: true, force: true })
  })
  const cwd = join(root, 'source')
  await mkdir(cwd)
  const git = (...args) => execFileSync('git', args, { cwd })
  git('init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'README.md'), 'Original route source\n')
  git('add', 'README.md')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Initial fixture')

  const sessions = new Map()
  let clock = Date.now()
  function append(session, type, data, surfaceOp) {
    clock = Math.max(Date.now(), clock + 1)
    const event = { type, data, seq: session.events.length, time: clock, ...(surfaceOp && { surfaceOp }) }
    session.events.push(event)
    return event
  }
  function begin(session, requestId, prompt) {
    const start = append(session, 'turn/start', { turn: ++session.turn })
    if (requestId) {
      append(session, 'user/message', {
        id: 'msg-' + requestId, source: { kind: 'user', rpcId: requestId }, content: blocks(prompt),
      }, 'append')
    }
    return start
  }
  function complete(session, reply, kind = 'completed') {
    if (reply) {
      append(session, 'assistant/message', {
        turn: session.turn, message: { content: blocks(reply), source: { model: model.model } },
      }, 'append')
    }
    return append(session, 'turn/end', { turn: session.turn, reason: { kind } })
  }
  function notice(session, child) {
    return append(session, 'user/message', {
      source: { kind: 'subagent-settled', form: 'notice', senderSessionId: child.id },
      content: blocks('Child returned a result'),
    }, 'append')
  }
  function lastTurn(session) {
    const start = session.events.findLast(event => event.type === 'turn/start')
    const end = session.events.findLast(event => event.type === 'turn/end')
    return { start, end, active: Boolean(start && (!end || start.seq > end.seq)) }
  }
  function descendants(parent) {
    return [...sessions.values()].filter(session => session.parentSessionId === parent.id).flatMap(session => {
      const { start, end, active } = lastTurn(session)
      return [{
        sessionId: session.id, parentSessionId: parent.id, title: '验证员', active,
        status: active ? 'running' : end?.data.reason.kind === 'error' ? 'failed' : end ? 'completed' : 'idle',
        lastEventSeq: session.events.at(-1)?.seq, lastTurnStartAt: start?.time,
        lastTurnEndAt: active ? undefined : end?.time,
      }, ...descendants(session)]
    })
  }
  function addSession(id, workingDirectory, parentSessionId) {
    const session = { id, cwd: workingDirectory, parentSessionId, events: [], turn: 0 }
    sessions.set(id, session)
    return session
  }
  const native = {
    capabilities: () => ({ plan: true, trial: true }),
    async createCandidate(input) {
      const candidate = addSession(input.sessionId, input.cwd)
      if (!input.standalone) {
        const source = sessions.get(input.sourceSessionId)
        candidate.events = structuredClone(source.events.slice(0, input.atSeq + 1))
        candidate.turn = candidate.events.findLast(event => event.type === 'turn/end')?.data.turn ?? 0
      }
      return { sessionId: input.sessionId }
    },
    async deliver() { return { status: 'sent' } },
    async readSelectedModel() { return model },
    async readEvents(id) { return structuredClone(sessions.get(id).events) },
    async readOwnEvents(id) { return structuredClone(sessions.get(id).events) },
    async observe(id) {
      const session = sessions.get(id)
      const { start, active } = lastTurn(session)
      const end = session.events.findLast(event => event.type === 'turn/end' && event.data.reason.kind === 'completed')
      return {
        sessionId: id, cwd: session.cwd, model, queued: false,
        parentSessionId: session.parentSessionId, origin: session.parentSessionId ? 'subagent' : undefined,
        status: active ? 'running' : 'idle', activeTurnStartSeq: active ? start.seq : null, latestCompletedSeq: end?.seq ?? null,
        children: descendants(session), childrenKnown: true,
        childSettlements: session.events.filter(event => event.type === 'user/message' && event.data.source?.kind === 'subagent-settled')
          .map(event => ({ sessionId: event.data.source.senderSessionId, seq: event.seq, time: event.time })),
        events: structuredClone(session.events),
      }
    },
  }
  const service = new ComparisonService({}, { native, validateModel: async () => {} })
  const started = await service.openStandalone({
    clientRequestId: 'team-result-fixture', cwd, mode: 'trial', slots: [{ title: '独立路线', model, instruction: '' }],
  })
  let run = await service.get(started.id)
  const route = run.routes[0]
  const lead = sessions.get(route.sessionId)
  begin(lead, 'proposal', 'Prepare the proposed fix')
  complete(lead, 'Original proposal response')
  run = await service.get(run.id)
  const originalResult = run.routes[0].result
  assert.ok(originalResult?.snapshotId)
  await service.select(run.id, route.id, originalResult.id)
  return { service, native, run, route, lead, originalResult, addSession, append, begin, complete, notice }
}

test('freezes an adopted route result only after the native child returns and the lead summarizes', async (t) => {
  const { service, run, route, lead, originalResult, addSession, append, begin, complete, notice } = await adoptedRoute(t)
  const child = addSession('child-validation', route.cwd, lead.id)
  begin(lead, 'implementation', 'Delegate verification for the adopted implementation')
  notice(lead, child) // An earlier activation's result cannot settle this new turn.
  begin(child, 'child-start', 'Implement and validate the boundary change')
  complete(lead, 'Verification has been delegated')

  const current = async () => (await service.get(run.id)).routes[0]
  let result = await current()
  assert.equal(result.dispatches.at(-1).result, undefined, 'the lead already ended, but the child still owns work')
  assert.equal(result.result.id, originalResult.id)

  await writeFile(join(route.cwd, 'README.md'), 'Boundary now validated\n')
  append(child, 'tool/call', {
    turn: child.turn, step: 1, name: 'bash', callId: 'child-test', arguments: { command: 'npm test' },
  })
  append(child, 'tool/result', {
    turn: child.turn, step: 1, meta: { exitCode: 0 },
    message: { source: { kind: 'tool', callId: 'child-test' }, isError: false, content: blocks('Child suite passed') },
  }, 'append')
  complete(child, 'Child implementation and validation complete')
  assert.equal((await current()).dispatches.at(-1).result, undefined, 'an old settlement does not cover the current child completion')

  begin(lead)
  notice(lead, child)
  assert.equal((await current()).dispatches.at(-1).result, undefined, 'consuming the notice is not the finished summary')
  complete(lead, 'Partial analysis before a provider error', 'error')
  begin(lead)
  complete(lead)
  assert.equal((await current()).dispatches.at(-1).result, undefined, 'text from a failed turn cannot be reused as the completed summary')
  begin(lead)
  append(lead, 'tool/call', {
    turn: lead.turn, step: 1, name: 'bash', callId: 'lead-test', arguments: { command: 'npm test -- --runInBand' },
  })
  append(lead, 'tool/result', {
    turn: lead.turn, step: 1, meta: { exitCode: 0 },
    message: { source: { kind: 'tool', callId: 'lead-test' }, isError: false, content: blocks('Lead repeated the suite successfully') },
  }, 'append')
  const summary = complete(lead, 'Implemented the boundary change and confirmed the child suite passed')

  result = await current()
  const implementation = result.dispatches.at(-1).result
  assert.ok(implementation?.snapshotId)
  assert.equal(implementation.endSeq, summary.seq)
  assert.match(implementation.replies.join('\n'), /confirmed the child suite passed/)
  assert.match(implementation.patch, /Boundary now validated/)
  assert.ok(implementation.tests.some(item => item.command === 'npm test' && item.status === 'passed' && item.output.includes('Child suite passed')))
  assert.ok(implementation.tests.some(item => item.command === 'npm test -- --runInBand' && item.status === 'passed' &&
    item.output.includes('Lead repeated the suite successfully')))
  assert.equal(result.dispatches[0].result.id, originalResult.id)
})

test('a later native user turn prevents an unfinished team result from claiming newer code', async (t) => {
  const { service, run, route, lead, addSession, begin, complete } = await adoptedRoute(t)
  begin(lead, 'pending-team', 'Delegate the first implementation')
  const child = addSession('child-pending', route.cwd, lead.id)
  begin(child, 'child-start', 'First implementation')
  complete(lead, 'First implementation delegated')
  let state = await service.get(run.id)
  assert.equal(state.routes[0].dispatches.find(item => item.requestId === 'pending-team').result, undefined)

  begin(lead, 'newer-user-request', 'Make a separate change')
  await writeFile(join(route.cwd, 'README.md'), 'Separate later change\n')
  complete(lead, 'The separate change is ready')
  state = await service.get(run.id)
  const earlier = state.routes[0].dispatches.find(item => item.requestId === 'pending-team').result
  assert.ok(earlier, 'the earlier reply remains available after its result window closes')
  assert.equal(earlier.snapshotId, undefined)
  assert.match(earlier.replies.join('\n'), /First implementation delegated/)
})

test('a user turn admitted during snapshot validation is excluded from the earlier team result', async (t) => {
  const { service, native, run, route, lead, addSession, begin, complete, notice } = await adoptedRoute(t)
  begin(lead, 'team-request', 'Ask the team for a fix')
  const child = addSession('child-race', route.cwd, lead.id)
  begin(child, 'child-start', 'Verify the fix')
  complete(lead, 'Verification delegated')
  complete(child, 'Fix verified')
  begin(lead)
  notice(lead, child)
  complete(lead, 'Final team summary')

  const observe = native.observe
  let leadObservations = 0
  let admitted = false
  native.observe = async (id) => {
    // The second observation verifies the finished snapshot against the live conversation.
    if (id === lead.id && ++leadObservations === 2) {
      admitted = true
      begin(lead, 'concurrent-user-request', 'Start unrelated work')
      await writeFile(join(route.cwd, 'README.md'), 'Concurrent unrelated change\n')
      complete(lead, 'Unrelated request completed')
    }
    return observe(id)
  }
  const current = await service.get(run.id)
  const earlier = current.routes[0].dispatches.find(item => item.requestId === 'team-request').result
  assert.ok(admitted)
  assert.ok(earlier)
  assert.equal(earlier.snapshotId, undefined)
  assert.doesNotMatch(earlier.replies.join('\n'), /Unrelated request completed/)
})

test('a failed child stays visible as a failed composite result after the lead summarizes', async (t) => {
  const { service, run, route, lead, addSession, begin, complete, notice } = await adoptedRoute(t)
  begin(lead, 'team-with-failure', 'Verify the proposed change')
  const child = addSession('failed-child', route.cwd, lead.id)
  begin(child, 'child-start', 'Run the validation')
  complete(lead, 'Verification delegated')
  complete(child, 'Verification encountered a failure', 'error')
  begin(lead)
  notice(lead, child)
  const summary = complete(lead, 'The child reported a verification failure')
  const current = (await service.get(run.id)).routes[0]
  const failed = current.dispatches.find(item => item.requestId === 'team-with-failure')
  assert.equal(failed.phase, 'failed')
  assert.equal(failed.result.status, 'failed')
  assert.equal(failed.result.endSeq, summary.seq)
})

test('default task branching waits for a nested result to reach the lead through its immediate parent', async (t) => {
  const { service, route, lead, addSession, begin, complete, notice } = await adoptedRoute(t)
  const middle = addSession('middle', route.cwd, lead.id)
  const leaf = addSession('leaf', route.cwd, middle.id)
  begin(middle, 'middle-start', 'Supervise verification')
  begin(leaf, 'leaf-start', 'Check the failing cases')
  complete(middle, 'Awaiting the leaf result')
  begin(lead, 'task-to-compare', 'Prepare the current task')
  notice(lead, middle) // A stale result cannot cover the middle task's later summary.
  const started = await service.start({
    sourceSessionId: lead.id, question: 'Compare fixes to the task',
    mode: 'plan', slots: [{ title: 'Nested result', model, instruction: '' }],
  })
  assert.equal((await service.get(started.id)).sourceAtSeq, undefined)
  complete(lead, 'Waiting for verification')
  complete(leaf, 'Leaf verification completed')
  begin(middle)
  notice(middle, leaf)
  complete(middle, 'Middle consolidated the leaf verification')
  await service.tick()
  assert.equal((await service.get(started.id)).sourceAtSeq, undefined, 'the nested summary has yet to reach the lead')

  begin(lead)
  notice(lead, middle)
  const summary = complete(lead, 'Lead consolidated the verified results')
  await service.tick()
  assert.equal((await service.get(started.id)).sourceAtSeq, summary.seq)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBroadcastProgress, readNativeWorktreeDiff } from '../lib/broadcast-results.js'
import { verifiedTestStatus } from '../lib/test-evidence.js'

const source = { kind: 'user', rpcId: 'request-1' }
const sessionId = 'session-one'

function recorded(command, options = {}) {
  const { jobOwner = sessionId, jobExit, toolExit, output = 'test command output', isError = false } = options
  const begin = [
    { type: 'working-directory/change', data: { cwd: '/actual/source' } },
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'user/message', data: { turn: 3, message: { source } } },
    { type: 'tool/call', data: { turn: 3, name: 'bash', callId: 'call-one', arguments: JSON.stringify({ command }) } },
  ]
  const job = { jobId: 'bash-one', owner: jobOwner, kind: 'bash', toolCall: { callId: 'call-one' } }
  const exits = jobExit === undefined ? [] : [
    { type: 'job/registered', data: job },
    { type: 'job/settled', data: { ...job, cause: 'producer', producerReported: true, detail: `exit code: ${jobExit}` } },
  ]
  const end = [
    { type: 'tool/result', data: { turn: 3, meta: { cwd: '/actual/execution', exitCode: toolExit },
      message: { toolCallId: 'call-one', isError, content: [{ type: 'text', text: output }] } } },
    { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
  ]
  return [...begin, ...exits, ...end].map((event, seq) => ({ ...event, seq }))
}

const evidence = (events, testCommand) =>
  readBroadcastProgress(events, source.rpcId, undefined, { sessionId, testCommand }).execution.tests

test('compound and wrapped shell statuses cannot establish a test pass', () => {
  for (const command of ['npm test || true', 'npm test; echo done', 'cd src && npm test', 'echo npm test', 'npm test $(true)', 'sh -c \'npm test; echo done\'']) {
    const [result] = evidence(recorded(command, { toolExit: 0, output: 'passed 0; failed 1' }), command.startsWith('sh ') ? command : undefined)
    assert.equal(result.status, 'reported', command)
    assert.equal(result.provenance.standalone, false)
    assert.match(result.note, /无法单独确认/)
  }
})

test('native job exits verify a direct command and preserve tool cwd and event provenance', () => {
  const [result] = evidence(recorded('npm test', { jobExit: 0 }))
  assert.equal(result.status, 'passed')
  assert.deepEqual(result.provenance, { sessionId, turn: 3, cwd: '/actual/execution', standalone: true, callSeq: 3, resultSeq: 6, exitCode: 0 })
  assert.equal(evidence(recorded('npm test', { jobExit: 1, isError: true }))[0].status, 'failed')
  assert.equal(evidence(recorded('npm test', { jobOwner: 'another-session', jobExit: 0 }))[0].status, 'reported')
  assert.equal(evidence(recorded('npm test', { jobExit: 1, toolExit: 0 }))[0].status, 'reported')
  assert.equal(evidence(recorded('npm test', { output: 'exit code: 0' }))[0].status, 'reported')
})

test('configured standalone commands need explicit exit proof, and legacy green labels are not trusted', () => {
  const command = './scripts/verify.sh --fast'
  assert.deepEqual(evidence(recorded(command, { toolExit: 0 })), [])
  assert.equal(evidence(recorded(command, { toolExit: 0 }), command)[0].status, 'passed')
  assert.equal(evidence(recorded(command), command)[0].status, 'reported')
  assert.equal(verifiedTestStatus({ command: 'npm test || true', output: 'old output', status: 'passed' }), 'reported')
})

test('DSH round diff keeps scoped native files even when some hunks are unavailable', async () => {
  let cwd = '/worktree/src'
  const service = {
    summary() { return { cwd, files: [{ path: 'new.ts' }, { path: '../old.ts' }, { path: '../../external' }], total: 3 } },
    async diff(_session, _seq, index) {
      return index === 0 ? { kind: 'text', before: false, after: true,
        hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+code'] }] } : undefined
    },
  }
  const baseline = { cwd, path: '/worktree' }
  const result = await readNativeWorktreeDiff(service, sessionId, 9, baseline)
  assert.deepEqual(result.files, ['src/new.ts', 'old.ts'])
  assert.match(result.patch, /\+code/)
  assert.doesNotMatch(result.patch, /external|old\.ts/)
  assert.equal(result.truncated, true)
  cwd = '/other-worktree'
  const moved = await readNativeWorktreeDiff(service, sessionId, 9, baseline)
  assert.match(moved.note, /工作目录已切换/)
  assert.equal(moved.patch, undefined)
})


test('round statistics use host file counts even after the displayed patch is clipped', async () => {
  const service = {
    summary: () => ({ cwd: '/repo', total: 4, files: [
      { path: 'notes.md' }, { path: 'big', added: 1, deleted: 0 },
      { path: 'more', added: 19, deleted: 7 }, { path: 'image', binary: true, added: 0, deleted: 0 },
    ] }),
    async diff(_id, _seq, index) {
      assert.ok(index < 2)
      const lines = index === 0 ? ['--- old', '+++ new'] : ['+' + 'x'.repeat(65_000)]
      return { kind: 'text', before: true, after: true, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines }] }
    },
  }
  const diff = await readNativeWorktreeDiff(service, sessionId, 9, { cwd: '/repo', path: '/repo' })
  assert.equal(diff.truncated, true)
  assert.deepEqual(diff.stats, [
    { path: 'notes.md', added: 1, removed: 1 }, { path: 'big', added: 1, removed: 0 },
    { path: 'more', added: 19, removed: 7 }, { path: 'image', binary: true },
  ])
})

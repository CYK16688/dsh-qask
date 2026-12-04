import assert from 'node:assert/strict'
import test from 'node:test'

function history(...entries) {
  return entries.map(([type, data, options], seq) => ({ seq, type, data, time: 1000 + seq, ...options }))
}

/** Use the same continuation cases to qualify each host's event projection. */
export function testNativeEventBoundary({ latestSafeBoundary, validateBoundary }) {
  test('event contract rejects open tools and pending input in either queue', () => {
    const message = { id: 'message-1', source: { kind: 'user', rpcId: 'request-1' } }
    const call = { type: 'tool-call', id: 'call-1' }
    const events = history(
      ['turn/start', { turn: 1 }],
      ['step/start', { turn: 1, step: 1 }],
      ['assistant/message', { turn: 1, step: 1, message: { content: [call] } }, { surfaceOp: 'append' }],
      ['tool/call', { turn: 1, step: 1, callId: call.id }],
      ['tool/result', { turn: 1, step: 1, message: { source: { callId: call.id } } }, { surfaceOp: 'append' }],
      ['agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] }],
      ['step/end', { turn: 1, step: 1 }],
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
      ['agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] }],
      ['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] }],
      ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }],
    )
    assert.throws(() => validateBoundary(events, 3), /未结束/)
    assert.throws(() => validateBoundary(events, 7), /待发或引导/)
    assert.doesNotThrow(() => validateBoundary(events, 8))
    assert.throws(() => validateBoundary(events, 9), /待发或引导/)
    assert.doesNotThrow(() => validateBoundary(events, 10))
    const broken = structuredClone(events)
    broken[4].surfaceOp = { op: 'replace', startSeq: 2, endSeq: 3 }
    assert.throws(() => validateBoundary(broken, 10), /缺少工具/)
    broken[4].seq = 91
    assert.throws(() => validateBoundary(broken, 10), /连续/)
  })

  test('event contract recovers only the latest safe completed turn after persistence', () => {
    const events = history(
      ['turn/start', { turn: 1 }],
      ['plugin:host-extension/metadata', { arbitrary: true }, { ignorable: true }],
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
      ['turn/start', { turn: 2 }],
      ['agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [{ id: 'message' }] }],
      ['turn/end', { turn: 2, reason: { kind: 'completed' } }],
      ['agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }],
      ['turn/start', { turn: 3 }],
      ['turn/end', { turn: 3, reason: { kind: 'aborted' } }],
      ['turn/start', { turn: 4 }],
    )
    assert.equal(latestSafeBoundary(JSON.parse(JSON.stringify(events))), 2)
    assert.equal(latestSafeBoundary(events.slice(0, 2)), null)
    const broken = structuredClone(events)
    broken[4].data.start = 8
    assert.throws(() => validateBoundary(broken, 5), /队列记录无法验证/)
  })
}

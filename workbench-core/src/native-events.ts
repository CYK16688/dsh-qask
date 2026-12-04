import type { PersistedEvent } from './broadcast-results.js'

type Target = 'next-turn' | 'next-step'
type PendingMessage = { id: string; source?: { kind?: string; rpcId?: string } }
type Inbox = Record<Target, PendingMessage[]>

/** Payloads required when an adapter emits events that determine a safe continuation. */
interface BoundaryEventPayloads {
  'turn/start': { turn: number }
  'turn/end': { turn: number; reason: { kind: string } }
  'step/start': { turn: number; step: number }
  'step/end': { turn: number; step: number }
  'agent/inbox/spliced': { target: Target; start: number; removedCount?: number; inserted: PendingMessage[] }
}

/** Full history is zero-based and contiguous. Own-event slices retain their original sequence. */
export type ComparisonNativeEvent<Type extends string = string> = {
  type: Type
  seq: number
  time: number
  data: NonNullable<PersistedEvent['data']> & Record<string, any> &
    (Type extends keyof BoundaryEventPayloads ? BoundaryEventPayloads[Type] : unknown)
  surfaceOp?: 'append' | { op: 'replace'; startSeq: number; endSeq: number }
  ignorable?: true
}

function foldInbox(events: readonly ComparisonNativeEvent[]): Inbox {
  const inbox: Inbox = { 'next-turn': [], 'next-step': [] }
  const pendingIds = new Set<string>()
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    const { target, start, removedCount = 0, inserted } = event.data
    if (target !== 'next-turn' && target !== 'next-step') throw new Error('宿主待发队列记录无法验证')
    const queue = inbox[target]
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 ||
      !Number.isSafeInteger(removedCount) || removedCount < 0 || start + removedCount > queue.length ||
      !Array.isArray(inserted)) throw new Error('宿主待发队列记录无法验证')
    for (const message of queue.splice(start, removedCount)) pendingIds.delete(message.id)
    const replacement = inserted as PendingMessage[]
    for (const message of replacement) {
      if (typeof message?.id !== 'string' || pendingIds.has(message.id)) throw new Error('宿主待发队列记录无法验证')
      pendingIds.add(message.id)
    }
    queue.splice(start, 0, ...replacement)
  }
  return inbox
}

/** Replays the two normalized queues. Malformed history cannot authorize continuation. */
export function hasPendingNativeInput(events: readonly ComparisonNativeEvent[]): boolean {
  const inbox = foldInbox(events)
  return inbox['next-turn'].length > 0 || inbox['next-step'].length > 0
}

/** A comparison may inherit only a balanced prefix with no pending input. */
export function validateBoundary(events: readonly ComparisonNativeEvent[], atSeq: number): void {
  if (!Number.isSafeInteger(atSeq) || atSeq < 0 || events[atSeq]?.seq !== atSeq) {
    throw new Error('共同起点在 会话历史中不存在')
  }
  const prefix = events.slice(0, atSeq + 1)
  let turn: number | undefined
  let step: number | undefined
  const pending = new Set<string>()
  const toolKey = (event: ComparisonNativeEvent, id: string) => `${event.data.turn}:${event.data.step}:${id}`
  for (const [index, event] of prefix.entries()) {
    if (event.seq !== index) throw new Error('会话历史缺少连续的事件')
    switch (event.type) {
      case 'turn/start':
        if (turn !== undefined || typeof event.data.turn !== 'number') throw new Error('共同起点包含未结束的轮次')
        turn = event.data.turn
        break
      case 'turn/end':
        if (turn === undefined || turn !== event.data.turn || step !== undefined) throw new Error('共同起点包含未结束的轮次')
        turn = undefined
        break
      case 'step/start':
        if (turn === undefined || turn !== event.data.turn || step !== undefined || typeof event.data.step !== 'number') {
          throw new Error('共同起点包含未结束的步骤')
        }
        step = event.data.step
        break
      case 'step/end':
        if (turn !== event.data.turn || step === undefined || step !== event.data.step) throw new Error('共同起点包含未结束的步骤')
        step = undefined
        break
      case 'assistant/message':
        if (event.surfaceOp === 'append' && Array.isArray(event.data.message?.content)) {
          for (const block of event.data.message.content) {
            if (block?.type === 'tool-call' && typeof block.id === 'string') pending.add(toolKey(event, block.id))
          }
        }
        break
      case 'tool/call':
        if (typeof event.data.callId === 'string') pending.add(toolKey(event, event.data.callId))
        break
      case 'tool/result': {
        const id = event.data.message?.source?.callId
        if (event.surfaceOp === 'append' && typeof id === 'string') pending.delete(toolKey(event, id))
        break
      }
      case 'tool/ptc-dispatch-start':
        if (typeof event.data.subCallId === 'string') pending.add(`ptc:${event.data.subCallId}`)
        break
      case 'tool/ptc-dispatch':
        if (typeof event.data.subCallId === 'string') pending.delete(`ptc:${event.data.subCallId}`)
        break
    }
  }
  if (turn !== undefined || step !== undefined) throw new Error('共同起点包含未结束的轮次')
  if (pending.size > 0) throw new Error('共同起点缺少工具调用结果')
  if (hasPendingNativeInput(prefix)) throw new Error('共同起点仍有待发或引导消息，请先处理 宿主队列')
}

export function latestSafeBoundary(events: readonly ComparisonNativeEvent[]): number | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type !== 'turn/end' || event.data.reason?.kind !== 'completed') continue
    try {
      validateBoundary(events, event.seq)
      return event.seq
    } catch { continue }
  }
  return null
}


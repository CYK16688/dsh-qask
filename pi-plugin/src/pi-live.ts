import { createHash } from 'node:crypto'
import type { AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core'
import type { ImageContent, TextContent } from '@earendil-works/pi-ai'
import { convertToLlm } from '@earendil-works/pi-coding-agent'
import type {
  AgentActivityOutcome, AgentSettledEvent, AgentStartEvent, ExtensionAPI, ExtensionContext, MessageEndEvent,
  MessageUpdateEvent, ToolExecutionEndEvent, ToolExecutionStartEvent,
} from '@earendil-works/pi-coding-agent'
import type { PiSelection } from './pi-runtime.js'
import type { PiTestHooks } from './pi-test-checkout.js'
import type { PiSkillReference } from './session-catalogs.js'

export type PiLiveEvent =
  | AgentStartEvent
  | (AgentSettledEvent & { outcome: AgentActivityOutcome | 'max-tokens' })
  | (MessageEndEvent & { requestId?: string })
  | MessageUpdateEvent
  | ToolExecutionStartEvent
  | ToolExecutionEndEvent
  | { type: 'selection'; selection?: PiSelection }
  | { type: 'title'; title?: string }
  | { type: 'branch_changed' }

export interface PiLiveConnection {
  readonly id: string
  readonly cwd: string
  readonly title?: string
  readonly history: AgentMessage[]
  readonly initialEvents: readonly PiLiveEvent[]
  readonly selection?: PiSelection
  models(): Array<PiSelection & { name: string }>
  skills?(): PiSkillReference[]
  isIdle(): boolean
  hasPending(): boolean
  send(text: string, images: ImageContent[], mode: 'queue' | 'steer', requestId: string): void
  releaseUnconfirmed(requestId: string): void
  abort(): void
  selectModel(selection: PiSelection): Promise<void>
  observeTools?(hooks: PiTestHooks): () => void
  subscribe(listener: (event: PiLiveEvent) => void): () => void
}

interface Submission {
  id: string
  text: string
  images: ImageContent[]
  observed: boolean
  startsRun: boolean
  confirmedRun: boolean
  isolated: boolean
  abandoned: boolean
}

const branchEntryType = 'qask:live-branch'
const thinkingLevels = new Set<string>(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

function selectionFor(ctx: ExtensionContext, effort = ctx.thinkingLevel): PiSelection | undefined {
  if (!ctx.model) return
  return { provider: ctx.model.provider, model: ctx.model.id, ...(effort ? { reasoningEffort: effort } : {}) }
}

function sameImages(left: readonly ImageContent[], right: readonly ImageContent[]): boolean {
  return left.length === right.length && left.every((image, index) =>
    image.mimeType === right[index]?.mimeType && image.data === right[index]?.data)
}

function branchMarker(ctx: ExtensionContext): string | undefined {
  return ctx.sessionManager.getBranch().findLast((entry) => entry.type === 'compaction' ||
    entry.type === 'branch_summary' || entry.type === 'context_edit' ||
    (entry.type === 'custom' && entry.customType === branchEntryType))?.id
}

function persistedMessage(message: AgentMessage): AgentMessage {
  // Pi's session log and the workbench store both use JSON. Match their
  // persisted shape even when live tool events carry undefined fields.
  return JSON.parse(JSON.stringify(message)) as AgentMessage
}

function projectedHistory(ctx: ExtensionContext): AgentMessage[] {
  return ctx.sessionManager.buildSessionProjection().messages.flatMap((message) =>
    message.role === 'branchSummary' || message.role === 'compactionSummary' ? convertToLlm([message]) : [message])
    .map(persistedMessage)
}

function sourceId(nativeId: string, branch?: string): string {
  const digest = createHash('sha256').update(JSON.stringify([nativeId, branch])).digest('hex')
  return 'pi-live-' + digest
}

export function createPiLiveBridge(pi: ExtensionAPI) {
  let context: ExtensionContext | undefined
  let nativeId: string | undefined
  let branch: string | undefined
  let connection: PiLiveConnection | undefined
  let buffered: PiLiveEvent[] | undefined
  let beforeTurn: AgentMessage[] = []
  let submission: Submission | undefined
  let settledOutcome: AgentActivityOutcome | undefined
  let lastOutcome: AgentActivityOutcome | 'max-tokens' = 'completed'
  let testHooks: PiTestHooks | undefined
  const listeners = new Set<(event: PiLiveEvent) => void>()

  function detach(): void {
    if (connection) publish({ type: 'branch_changed' })
    connection = undefined
    listeners.clear()
    testHooks = undefined
    buffered = undefined
    beforeTurn = []
    submission = undefined
    settledOutcome = undefined
    lastOutcome = 'completed'
  }

  function useContext(ctx: ExtensionContext): void {
    const id = ctx.sessionManager.getSessionId()
    if (nativeId !== id) {
      detach()
      branch = branchMarker(ctx)
      nativeId = id
    }
    context = ctx
  }

  function rebase(ctx: ExtensionContext) {
    const marker = branchMarker(ctx)
    if (marker === branch) return
    detach()
    branch = marker
  }

  function publish(event: PiLiveEvent): void {
    // An attachment mid-turn replays from the boundary captured before Pi first
    // sent the prompt. Retain only the latest token update for that message.
    if (buffered) {
      if (event.type === 'message_update' && buffered.at(-1)?.type === 'message_update') {
        buffered[buffered.length - 1] = event
      } else {
        buffered.push(event)
      }
    }
    for (const listener of listeners) {
      try { listener(event) } catch (error) { console.error('Qask live session event:', error instanceof Error ? error.message : String(error)) }
    }
  }

  function bind(ctx: ExtensionContext): PiLiveConnection {
    useContext(ctx)
    if (connection) return connection
    const id = sourceId(nativeId!, branch)
    const active = () => {
      if (connection !== binding || !context) throw new Error('Pi 已离开这个会话')
      return context
    }
    const binding: PiLiveConnection = {
      id,
      cwd: ctx.cwd,
      get title() { return active().sessionManager.getSessionName() },
      get history() {
        return [...(buffered ? beforeTurn : projectedHistory(active()))]
      },
      get initialEvents() { return [...(buffered ?? [])] },
      get selection() { return selectionFor(active(), pi.getThinkingLevel()) },
      models() {
        const current = active()
        const rows = current.scopedModels.length
          ? current.scopedModels
          : current.modelRegistry.getAvailable().map(model => ({ model, thinkingLevel: undefined }))
        return rows.map(({ model, thinkingLevel }) => ({
          provider: model.provider, model: model.id, name: model.name,
          ...(thinkingLevel ? { reasoningEffort: thinkingLevel } : {}),
        }))
      },
      skills() {
        active()
        return pi.getCommands().flatMap(command => command.source === 'skill' && command.name.startsWith('skill:') &&
          command.sourceInfo?.path ? [{ name: command.name.slice('skill:'.length), description: command.description,
            path: command.sourceInfo.path }] : [])
      },
      isIdle: () => active().isIdle(),
      hasPending: () => active().hasPendingMessages(),
      send(text, images, mode, requestId) {
        const current = active()
        if (!current.model) throw new Error('当前 Pi 会话没有可用模型')
        const idle = current.isIdle() && !current.hasPendingMessages()
        if (submission?.abandoned && idle) submission = undefined
        if (submission) throw new Error('Pi 仍在确认上一条工作台消息')
        submission = {
          id: requestId, text, images, observed: false, startsRun: false, confirmedRun: false,
          isolated: !current.hasPendingMessages(), abandoned: false,
        }
        const content: string | (TextContent | ImageContent)[] = images.length
          ? [{ type: 'text', text }, ...images] : text
        try {
          pi.sendUserMessage(content, { deliverAs: mode === 'steer' ? 'steer' : 'followUp', expandPromptTemplates: false })
        } catch (error) {
          submission = undefined
          throw error
        }
      },
      releaseUnconfirmed(requestId) {
        const current = active()
        if (submission?.id !== requestId) return
        if (current.isIdle() && !current.hasPendingMessages()) submission = undefined
        else submission.abandoned = true
      },
      abort() { active().abort() },
      async selectModel(selection) {
        const current = active()
        if (!current.isIdle() || current.hasPendingMessages()) throw new Error('请等 Pi 当前会话空闲后再切换模型')
        const model = current.modelRegistry.find(selection.provider, selection.model)
        if (!model || !await pi.setModel(model)) throw new Error('Pi 当前会话无法使用所选模型')
        const effort = selection.reasoningEffort
        if (effort && thinkingLevels.has(effort)) {
          active()
          pi.setThinkingLevel(effort as ThinkingLevel)
        }
      },
      observeTools(hooks) {
        active()
        testHooks = hooks
        return () => { if (testHooks === hooks) testHooks = undefined }
      },
      subscribe(listener) {
        active()
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    connection = binding
    return binding
  }

  pi.on('session_start', (_event, ctx) => useContext(ctx))
  pi.on('session_shutdown', () => {
    detach()
    context = undefined
    nativeId = undefined
    branch = undefined
  })
  pi.on('session_tree', (event, ctx) => {
    useContext(ctx)
    if (event.oldLeafId === event.newLeafId) return
    // Record the navigation through Pi's own writer. The marker is invisible
    // to the model and lets /reload find this exact branch again.
    if (!event.summaryEntry) pi.appendEntry(branchEntryType, { leafId: event.newLeafId })
    rebase(ctx)
  })
  pi.on('session_compact', (_event, ctx) => {
    useContext(ctx)
    rebase(ctx)
  })
  pi.on('session_info_changed', (event, ctx) => {
    useContext(ctx)
    publish({ type: 'title', title: event.name })
  })
  pi.on('input', (event, ctx) => {
    useContext(ctx)
    if (!submission) return
    const same = event.text === submission.text && sameImages(submission.images, event.images ?? [])
    if (same && event.source === 'extension' && !submission.observed) {
      submission.observed = true
      submission.startsRun = event.streamingBehavior === undefined
    } else if (same) {
      // Identical input from another source could be delivered before ours.
      // Do not give its result a workbench request ID.
      submission = undefined
    } else {
      submission.isolated = false
    }
  })
  pi.on('before_agent_start', (event, ctx) => {
    useContext(ctx)
    if (submission?.observed && submission.startsRun) {
      submission.confirmedRun = event.messageType === 'user' && event.prompt === submission.text &&
        sameImages(submission.images, event.images ?? [])
    }
  })
  pi.on('agent_start', (event, ctx) => {
    useContext(ctx)
    if (!buffered) {
      beforeTurn = projectedHistory(ctx)
      buffered = []
      settledOutcome = undefined
      lastOutcome = 'completed'
    }
    publish(event)
  })
  pi.on('message_update', (event, ctx) => {
    useContext(ctx)
    if (buffered || connection) publish(event)
  })
  pi.on('message_end', (event, ctx) => {
    useContext(ctx)
    const message = event.message
    let requestId: string | undefined
    if (message.role === 'user' && submission?.observed) {
      const blocks = typeof message.content === 'string'
        ? [{ type: 'text' as const, text: message.content }] : message.content
      const text = blocks.filter((block): block is TextContent => block.type === 'text').map(block => block.text).join('\n')
      const images = blocks.filter((block): block is ImageContent => block.type === 'image')
      const exact = text === submission.text && sameImages(images, submission.images)
      // The exact prompt/attachments were confirmed before the initial user
      // message. Pi can add a resize note or normalize image bytes afterwards.
      const normalized = (submission.confirmedRun || (!submission.startsRun && submission.isolated)) &&
        submission.images.length > 0 && (text === submission.text || text.startsWith(submission.text + '\n\n'))
      if ((submission.startsRun ? submission.confirmedRun : true) && (exact || normalized)) {
        requestId = submission.id
        submission = undefined
      } else if (submission.startsRun) {
        submission = undefined
      }
    }
    if (message.role === 'assistant') {
      switch (message.stopReason) {
        case 'aborted': lastOutcome = 'aborted'; break
        case 'error': lastOutcome = 'error'; break
        case 'length': lastOutcome = 'max-tokens'; break
        default: lastOutcome = 'completed'
      }
    }
    publish({ ...event, message: persistedMessage(message), requestId })
  })
  pi.on('tool_call', (event, ctx) => {
    useContext(ctx)
    return testHooks?.start(event, ctx.cwd)
  })
  pi.on('tool_result', (event, ctx) => {
    useContext(ctx)
    return testHooks?.finish(event, ctx.cwd)
  })
  pi.on('tool_execution_start', (event, ctx) => {
    useContext(ctx)
    publish(event)
  })
  pi.on('tool_execution_end', (event, ctx) => {
    useContext(ctx)
    publish(event)
  })
  pi.on('agent_before_settle', (event, ctx) => {
    useContext(ctx)
    settledOutcome = event.outcome
  })
  pi.on('agent_settled', (event, ctx) => {
    useContext(ctx)
    submission = undefined
    buffered = undefined
    beforeTurn = []
    const outcome = event.aborted ? 'aborted' : lastOutcome === 'max-tokens' ? lastOutcome : settledOutcome ?? lastOutcome
    publish({ ...event, outcome })
    rebase(ctx)
  })
  pi.on('model_select', (event, ctx) => {
    useContext(ctx)
    publish({ type: 'selection', selection: {
      provider: event.model.provider, model: event.model.id, reasoningEffort: pi.getThinkingLevel(),
    } })
  })
  pi.on('thinking_level_select', (event, ctx) => {
    useContext(ctx)
    publish({ type: 'selection', selection: selectionFor(ctx, event.level) })
  })

  return { bind }
}

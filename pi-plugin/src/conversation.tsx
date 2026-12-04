import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ComparisonModel } from '../../workbench-core/src/comparison-types.js'
import { createBroadcastComposer, prepareBroadcastAttachments } from '../../workbench-ui/src/broadcast-composer.js'
import { core, fileUpload, pollWhileVisible, value } from './api.js'
import { beginDraftSubmission, changeNativeDraft, nativeDraft, subscribeNativeDraft } from './conversation-drafts.js'

const Composer = createBroadcastComposer(React)
type Model = ComparisonModel & { name?: string }
type Session = {
  model?: Model
  events: { seq: number; role: string; text: string }[]
  streaming: string
  status: string
  queue: { id: string }[]
  archived?: boolean
  connection?: 'connected' | 'disconnected'
  teamMember?: boolean
}
type SessionRead = Omit<Session, 'events'> & { historyRevision: string; events?: Session['events'] }

const TranscriptHistory = React.memo(function TranscriptHistory({ events }: { events?: Session['events'] }) {
  return events?.map(({ seq, role, text }) => <div key={seq} className={'message ' + role}>
    {role === 'tool' ? <details><summary>工具结果</summary>{text}</details> : text}
  </div>)
})

function modelKey(model?: Model) {
  return model ? JSON.stringify([model.provider, model.model]) : ''
}

let modelRequest: Promise<Model[]> | undefined
function loadModels() {
  if (!modelRequest) {
    modelRequest = value<Model[]>('api/models')
    void modelRequest.finally(() => { modelRequest = undefined }).catch(() => {})
  }
  return modelRequest
}

type ConversationProps = {
  sessionId: string
  onReady?: () => void
  layoutManaged?: boolean
  taskModelManaged?: boolean
  historyOnly?: boolean
}

export function NativeConversation({ active = true, ...props }: ConversationProps & { active?: boolean }) {
  return active ? <Conversation key={props.sessionId} {...props} /> : null
}

function Conversation({ sessionId, onReady, layoutManaged, taskModelManaged, historyOnly = false }: ConversationProps) {
  const [session, setSession] = useState<Session>()
  const [models, setModels] = useState<Model[]>([])
  const [liveModels, setLiveModels] = useState<Model[]>([])
  const subscribe = useCallback((listener: () => void) => subscribeNativeDraft(sessionId, listener), [sessionId])
  const { text, files } = useSyncExternalStore(subscribe, () => nativeDraft(sessionId))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const readSequence = useRef(0)
  const acceptedSequence = useRef(0)
  const history = useRef<{ revision: string; events: Session['events'] } | undefined>(undefined)
  const loaded = session !== undefined
  const read = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++readSequence.current
    const snapshot = await value<SessionRead>('api/session/get', { sessionId, historyRevision: history.current?.revision }, signal)
    return { sequence, snapshot }
  }, [sessionId])
  const publish = useCallback(({ sequence, snapshot }: Awaited<ReturnType<typeof read>>) => {
    if (sequence < acceptedSequence.current) return
    const { historyRevision, events, ...state } = snapshot
    if (events) history.current = { revision: historyRevision, events }
    const transcript = history.current
    // An overlapping read may have advanced the history since this request started.
    if (!transcript || transcript.revision !== historyRevision) return
    acceptedSequence.current = sequence
    setSession({ ...state, events: transcript.events })
    setReadError('')
  }, [])
  useEffect(() => {
    if (loaded) onReady?.()
  }, [loaded, onReady])
  useEffect(() => {
    return pollWhileVisible(700, read, publish,
      failure => setReadError(failure instanceof Error && failure.name !== 'TimeoutError'
        ? failure.message : '暂时无法刷新会话。'))
  }, [read, publish])
  useEffect(() => {
    if (historyOnly) return
    const controller = new AbortController()
    void loadModels().then((rows) => { if (!controller.signal.aborted) setModels(rows) })
      .catch((error) => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [historyOnly])
  useEffect(() => {
    const scroller = end.current?.parentElement
    if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160) {
      scroller.scrollTop = scroller.scrollHeight
    }
  }, [session?.events.length, session?.streaming])
  async function act(action: () => Promise<unknown>) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      await action()
      publish(await read())
    } catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    finally { setPending(false) }
  }
  const running = session?.status === 'running'
  const current = modelKey(session?.model)
  const editable = session && !session.archived && !session.teamMember && session.connection !== 'disconnected'
  const connected = session?.connection === 'connected'
  useEffect(() => {
    if (historyOnly || !connected) return
    const controller = new AbortController()
    void value<Model[]>('api/models', { sessionId }, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setLiveModels(rows)
    }).catch((error) => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [historyOnly, connected, sessionId])
  const availableModels = connected ? liveModels : models
  return <section className="conversation" aria-label="会话" data-multipane-native-conversation="" data-multipane-history-only={historyOnly || undefined}>
    {!historyOnly && <div className="conversation-actions">
      <select aria-label="会话模型" value={current} disabled={pending || running || !editable}
        onChange={(event) => {
          const selection = availableModels.find((model) => modelKey(model) === event.currentTarget.value)
          if (selection) void act(() => taskModelManaged
            ? core('comparison.task.model.select', { sessionId, selection })
            : layoutManaged
            ? core('comparison.layout.model.select', { sessionId, selection })
            : value('api/session/model', { sessionId, selection }))
        }}>
        <option value="" disabled>选择模型</option>
        {current && !availableModels.some((model) => modelKey(model) === current) &&
          <option value={current}>{session?.model?.provider}/{session?.model?.model}</option>}
        {availableModels.map((model) => <option key={modelKey(model)} value={modelKey(model)}>{model.provider} / {model.name ?? model.model}</option>)}
      </select>
      {session?.connection === 'connected' && <span title="与原 Pi 终端会话实时同步">Pi 当前会话</span>}
      {running && <button aria-label="停止生成" onClick={() => void value('api/session/stop', { sessionId }).catch((error) => setError(error.message))}>停止生成</button>}
    </div>}
    <div className="transcript" aria-label="消息记录">
      <TranscriptHistory events={session?.events} />
      {session?.streaming && <div className="message assistant">{session.streaming}</div>}
      <div ref={end} />
    </div>
    {(error || readError) && <div role="alert" className="conversation-error">{error || readError}</div>}
    {!historyOnly && editable && session.queue.map(({ id }, index) => <div className="queue-item" key={id}>
      <span>待发消息 {index + 1}</span>
      <button onClick={() => void act(async () => {
        if (!await value('api/session/cancel', { sessionId, itemId: id })) throw new Error('消息已交给 Pi，无法单独取消')
      })}>取消待发</button>
    </div>)}
    {!historyOnly && (session?.archived ? <p>会话已归档</p> : session?.connection === 'disconnected'
      ? <p role="status">请在原 Pi 会话运行 /qask 重新连接。</p>
      : session?.teamMember ? <p role="status">请通过所属团队向此子会话发送消息。</p>
      : <Composer nativeInput text={text} files={files} busy={!editable || pending || !current}
      recipients={[]} selectedPaneIds={[sessionId]} onSelectRecipient={() => {}}
      onTextChange={text => { changeNativeDraft(sessionId, { text }) }}
      onFilesChange={files => { changeNativeDraft(sessionId, { files }) }}
      onSend={(mode) => void act(async () => {
        const submission = beginDraftSubmission(sessionId)
        if (!submission) return
        const { text, files } = submission.draft
        let accepted = false
        try {
          const uploaded = await prepareBroadcastAttachments(fileUpload, [{ id: sessionId, sessionId }], files)
          if (uploaded.errors[sessionId]) throw new Error(uploaded.errors[sessionId])
          const reply = await value('api/session/send', { sessionId, text, mode, receipts: uploaded.attachmentReceipts[sessionId] })
          if (!reply?.accepted) throw new Error('会话未接收消息')
          accepted = true
        } finally { submission.finish(accepted) }
      })} />)}
  </section>
}

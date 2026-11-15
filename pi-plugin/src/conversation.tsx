import React, { useEffect, useRef, useState } from 'react'
import type { ComparisonModel } from '../../workbench-core/src/comparison-types.js'
import { createBroadcastComposer, prepareBroadcastAttachments, type BroadcastFile } from '../../workbench-ui/src/broadcast-composer.js'
import { core, fileUpload, value } from './api.js'

const Composer = createBroadcastComposer(React)
const drafts = new Map<string, string>()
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

export function appendNativeDraft(id: string, text: string) {
  drafts.set(id, [drafts.get(id), text].filter(Boolean).join('\n\n'))
  window.dispatchEvent(new CustomEvent('qask-draft', { detail: id }))
  return true
}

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

export function NativeConversation({ sessionId, active = true, onReady, layoutManaged, taskModelManaged }: { sessionId: string; active?: boolean; onReady?: () => void; layoutManaged?: boolean; taskModelManaged?: boolean }) {
  return active ? <Conversation key={sessionId} sessionId={sessionId} onReady={onReady} layoutManaged={layoutManaged} taskModelManaged={taskModelManaged} /> : null
}

function Conversation({ sessionId, onReady, layoutManaged, taskModelManaged }: { sessionId: string; onReady?: () => void; layoutManaged?: boolean; taskModelManaged?: boolean }) {
  const [session, setSession] = useState<Session>()
  const [models, setModels] = useState<Model[]>([])
  const [liveModels, setLiveModels] = useState<Model[]>([])
  const [text, setText] = useState(drafts.get(sessionId) ?? '')
  const [files, setFiles] = useState<BroadcastFile[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const loaded = session !== undefined
  const refresh = () => value<Session>('api/session/get', { sessionId })
  useEffect(() => {
    if (loaded) onReady?.()
  }, [loaded, onReady])
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const next = await value<Session>('api/session/get', { sessionId }, controller.signal)
        if (!controller.signal.aborted) setSession(next)
      } catch (error) {
        if (!controller.signal.aborted) setError(error.message)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 700)
      }
    }
    void poll()
    void loadModels().then((rows) => { if (!controller.signal.aborted) setModels(rows) })
      .catch((error) => { if (!controller.signal.aborted) setError(error.message) })
    const update = (event: Event) => {
      if ((event as CustomEvent).detail === sessionId) setText(drafts.get(sessionId) ?? '')
    }
    window.addEventListener('qask-draft', update)
    return () => {
      controller.abort()
      clearTimeout(timer)
      window.removeEventListener('qask-draft', update)
    }
  }, [sessionId])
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
      setSession(await refresh())
    } catch (error) { setError(error.message) }
    finally { setPending(false) }
  }
  const running = session?.status === 'running'
  const current = modelKey(session?.model)
  const editable = session && !session.archived && !session.teamMember && session.connection !== 'disconnected'
  const connected = session?.connection === 'connected'
  useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void value<Model[]>('api/models', { sessionId }, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setLiveModels(rows)
    }).catch((error) => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [connected, sessionId])
  const availableModels = connected ? liveModels : models
  return <section className="conversation" aria-label="会话" data-multipane-native-conversation="">
    <div className="conversation-actions">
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
    </div>
    <div className="transcript" aria-label="消息记录">
      {session?.events.map(({ seq, role, text }) => <div key={seq} className={'message ' + role}>
        {role === 'tool' ? <details><summary>工具结果</summary>{text}</details> : text}
      </div>)}
      {session?.streaming && <div className="message assistant">{session.streaming}</div>}
      <div ref={end} />
    </div>
    {error && <div role="alert" className="conversation-error">{error}</div>}
    {editable && session.queue.map(({ id }, index) => <div className="queue-item" key={id}>
      <span>待发消息 {index + 1}</span>
      <button onClick={() => void act(async () => {
        if (!await value('api/session/cancel', { sessionId, itemId: id })) throw new Error('消息已交给 Pi，无法单独取消')
      })}>取消待发</button>
    </div>)}
    {session?.archived ? <p>会话已归档</p> : session?.connection === 'disconnected'
      ? <p role="status">请在原 Pi 会话运行 /qask 重新连接。</p>
      : session?.teamMember ? <p role="status">请通过所属团队向此子会话发送消息。</p>
      : <Composer nativeInput text={text} files={files} busy={!editable || pending || !current}
      recipients={[]} selectedPaneIds={[sessionId]} onSelectRecipient={() => {}}
      onTextChange={(value: string) => { setText(value); drafts.set(sessionId, value) }} onFilesChange={setFiles}
      onSend={(mode) => void act(async () => {
        const uploaded = await prepareBroadcastAttachments(fileUpload, [{ id: sessionId, sessionId }], files)
        if (uploaded.errors[sessionId]) throw new Error(uploaded.errors[sessionId])
        const reply = await value('api/session/send', { sessionId, text, mode, receipts: uploaded.attachmentReceipts[sessionId] })
        if (!reply?.accepted) throw new Error('会话未接收消息')
        setText('')
        setFiles([])
        drafts.delete(sessionId)
      })} />}
  </section>
}

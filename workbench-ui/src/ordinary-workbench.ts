/** Shared ordinary multi-pane workbench. The caller supplies the session renderer and transport. */
import { browserLink } from './adapters.js'
import { loadBroadcastAttachments, saveBroadcastAttachments } from './broadcast-attachment-cache.js'
import { createBroadcastComposer, MAX_BROADCAST_FILES, prepareBroadcastAttachments, type BroadcastFile, type FileUploadService } from './broadcast-composer.js'
import type { BroadcastMode, PaneTurnStatus } from './host-contract.js'
import { createBroadcastResultCard, type ResultRetryOptions } from './broadcast-result-card.js'
import type { BroadcastResults, BroadcastResultTarget } from '../../workbench-core/src/broadcast-results.js'
import { browserStorage } from './browser-storage.js'
import { layoutForPaneCount } from './layout-ui.js'
import type { LayoutPresetId, PaneLayout } from '../../workbench-core/src/store.js'
import { createPaneWorktreeControl, worktreeLabel, type WorktreeAction, type WorktreeChoice } from './pane-worktree.js'
import { createWorkbenchControls, WORKBENCH_LABEL } from './workbench-controls.js'
import type { NativeConversationKit } from './host-contract.js'
import type { Reply } from './host-contract.js'

const G: any = globalThis
const HUB_KEY = 'dsh-multipane.hub-session-id'
const POLL_INTERVAL_MS = 2_000

type Setter<T> = (value: T | ((previous: T) => T)) => void

export interface ReactApi {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, Setter<T>]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
}

interface Pane {
  id: string
  kind?: 'web' | 'session'
  sessionId: string
  title: string
  model?: { provider: string; model: string } | null
  worktree?: { path: string; branch?: string } | null
  cwd?: string
  worktreeStatus?: 'unavailable' | 'unconfirmed'
  web?: { url: string }
}

interface Message { seq?: number; role: string; text: string; attachments?: Array<{ kind: 'file' | 'image'; name?: string }> }
interface TurnResult { paneId: string; sessionId?: string; status: PaneTurnStatus | 'sending'; note?: string }
export interface HubChoice { id: string; title: string }
interface BroadcastDraft {
  text: string
  files: BroadcastFile[]
}
interface BroadcastSubmission {
  draft: BroadcastDraft
  mode: BroadcastMode
  broadcastId?: string
  retryStored?: boolean
  retryWithoutAttachments?: boolean
}
interface BroadcastDelivery extends TurnResult {
  broadcastId?: string
  retry?: BroadcastSubmission
  retryInHistory?: boolean
}
interface BroadcastState {
  draft: BroadcastDraft
  selection: string[] | null
  sending: boolean
  turns: Record<string, BroadcastDelivery>
  error?: string
  progress?: { completed: number; total: number }
}

// A null selection follows all conversation panes. An empty array selects none.
const EMPTY_DRAFT: BroadcastDraft = { text: '', files: [] }
const EMPTY_BROADCAST: BroadcastState = { draft: EMPTY_DRAFT, selection: null, sending: false, turns: {} }
const NEW_WORKTREE = 'new-worktree'

export function paneListOf(value: any): Pane[] {
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.panes)) return value.panes
  if (Array.isArray(value?.panes?.panes)) return value.panes.panes
  return []
}

function savedHub(): string {
  try { return browserStorage()?.getItem(HUB_KEY) ?? '' } catch { return '' }
}

function saveHub(hub: string): void {
  try { browserStorage()?.setItem(HUB_KEY, hub) } catch {}
}

function accepted(result: TurnResult): boolean {
  return result.status === 'sent' || result.status === 'queued' || result.status === 'steered'
}

function attachmentName(file: BroadcastFile['file']): string {
  return file.name || (file.type.startsWith('image/') ? '图片' : '文件')
}

const statuses: Record<TurnResult['status'], string> = {
  sending: '发送中',
  sent: '已接收',
  queued: '已排队',
  steered: '已提交引导',
  pending: '暂未发送',
  timeout: '投递未确认',
  error: '发送失败',
  skipped: '已跳过',
  cancelled: '已取消',
}

const iconPaths = {
  close: 'm6 6 12 12M18 6 6 18',
} as const

function classOf(name: string): string { return 'dsh-multipane__' + name }

interface OrdinaryWorkbenchHost {
  request(method: string, payload: object, signal?: AbortSignal): Promise<Reply>
  NativeConversation: (props: NativeConversationKit & { sessionId: string; fallback: any }) => any
  fileUpload?: FileUploadService
  onHubVisible?(hub: string): void
}

interface OrdinaryWorkbenchProps extends NativeConversationKit {
  active?: string
  choices: HubChoice[]
  onBack(): void
  onComparison(hub: string): void
  onExit(hub: string): void
  createHub?(directory: string): Promise<string>
  pickDirectory?(): Promise<string | undefined>
  defaultDirectory?: string
}

export function createOrdinaryWorkbench(React: ReactApi, host: OrdinaryWorkbenchHost) {
  const h = React.createElement
  const { request: callHost, NativeConversation, fileUpload, onHubVisible } = host
  const PaneWorktreeControl = createPaneWorktreeControl(React)
  const WorkbenchControls = createWorkbenchControls(React)
  const BroadcastComposer = createBroadcastComposer(React)
  const BroadcastResultCard = createBroadcastResultCard(React)
  // A workbench can unmount while the host is still processing a broadcast.
  const broadcasts = new Map<string, BroadcastState>()
  const broadcastListeners = new Set<(hub: string, state: BroadcastState) => void>()
  let visibleHub = ''

  function button(content: any, onClick: () => void, disabled = false, options: Record<string, any> = {}): any {
    return h('button', { type: 'button', className: classOf('button'), onClick, disabled, ...options }, content)
  }

  function glyph(icon: keyof typeof iconPaths): any {
    return h('svg', { className: classOf('icon'), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: iconPaths[icon] }))
  }

  function iconButton(label: string, content: any, onClick: () => void, disabled = false, options: Record<string, any> = {}): any {
    return button(content, onClick, disabled, { className: classOf('button') + ' ' + classOf('button--icon'),
      title: label, 'aria-label': label, ...options })
  }

  function input(label: string, value: string, onChange: (value: string) => void, options: Record<string, any> = {}): any {
    return h('input', { 'aria-label': label, placeholder: label, className: classOf('field'), value,
      onChange: (event: any) => onChange(event.currentTarget.value), ...options })
  }

  function NewHub({ create, pickDirectory, defaultDirectory }: {
    create(directory: string): Promise<void>
    pickDirectory?(): Promise<string | undefined>
    defaultDirectory?: string
  }): any {
    const [directory, setDirectory] = React.useState(defaultDirectory ?? '')
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState('')

    async function run(action: () => Promise<void>): Promise<void> {
      if (busy) return
      setBusy(true)
      setError('')
      try { await action() }
      catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
      finally { setBusy(false) }
    }

    return h('form', { className: classOf('panel'), onSubmit: (event: any) => {
      event.preventDefault()
      if (directory.trim()) void run(() => create(directory.trim()))
    } }, input('项目目录', directory, setDirectory, { required: true, disabled: busy }),
    pickDirectory && button('选择目录', () => { void run(async () => {
      const picked = await pickDirectory()
      if (picked) setDirectory(picked)
    }) }, busy),
    h('button', { type: 'submit', className: classOf('button'), disabled: busy || !directory.trim() }, '新建会话'),
    error && h('div', { role: 'alert' }, error))
  }

  function OrdinaryWorkspace({ active, choices, onBack, onComparison, onExit, createHub, pickDirectory, defaultDirectory,
    SessionProvider, renderFactorySlot }: OrdinaryWorkbenchProps): any {
    const [hub, setHub] = React.useState(() => savedHub() || active || choices[0]?.id || '')
    const [manual, setManual] = React.useState('')
    const [manualMode, setManualMode] = React.useState(false)
    const [maximized, setMaximized] = React.useState(false)
    React.useEffect(() => {
      visibleHub = hub
      onHubVisible?.(visibleHub)
      return () => {
        if (visibleHub !== hub) return
        visibleHub = ''
        onHubVisible?.(visibleHub)
      }
    }, [hub])
    React.useEffect(() => {
      if (!hub && !manualMode && (active || choices[0]?.id)) setHub(active || choices[0].id)
    }, [hub, manualMode, active, choices[0]?.id])

    function pick(id: string): void {
      setHub(id)
      saveHub(id)
      setManualMode(false)
    }

    const known = choices.some((entry) => entry.id === hub)
    const picker = h('div', { className: classOf('actions') },
        choices.length > 0 && h('select', {
          'aria-label': '工作台会话', className: classOf('field') + ' ' + classOf('hub-select'),
          value: manualMode ? '' : hub,
          onChange: (event: any) => {
            const value = event.currentTarget.value
            if (value === '') setManualMode(true)
            else pick(value)
          },
        }, h('option', { value: '' }, '输入会话 ID…'),
          hub && !known ? h('option', { value: hub }, hub.slice(0, 8)) : null,
          ...choices.map((entry) => h('option', { key: entry.id, value: entry.id }, entry.title))),
        (choices.length === 0 || manualMode) && h('form', {
          className: classOf('actions'),
          onSubmit: (event: any) => { event.preventDefault(); if (manual.trim()) pick(manual.trim()) },
        }, input('会话 ID', manual, setManual, { required: true, autoComplete: 'off' }),
          h('button', { type: 'submit', className: classOf('button') }, '连接')),
        button('方案对比', () => onComparison(hub), !hub),
        button('返回独立工作台', onBack),
    )
    const newHub = !hub && createHub && h(NewHub, { create: async (directory: string) => pick(await createHub(directory)),
      pickDirectory, defaultDirectory })
    return h(HubPanel, { key: hub, hub, picker, newHub, maximized, toggleMaximized: () => setMaximized((previous) => !previous),
      SessionProvider, renderFactorySlot, onExit: () => onExit(hub) })
  }

  function HubPanel({ hub, picker, newHub, maximized, toggleMaximized, onExit, SessionProvider, renderFactorySlot }: NativeConversationKit & {
    hub: string; picker: any; newHub: any; maximized: boolean; toggleMaximized: () => void; onExit: () => void
  }): any {
    const [panes, setPanes] = React.useState<Pane[]>([])
    const [workspace, setWorkspace] = React.useState('')
    const [layoutChoice, setLayoutChoice] = React.useState<PaneLayout | undefined>(undefined)
    const [worktrees, setWorktrees] = React.useState<WorktreeChoice[]>([])
    const [worktree, setWorktree] = React.useState('')
    const [changingWorktree, setChangingWorktree] = React.useState<string | undefined>(undefined)
    const [broadcast, setBroadcast] = React.useState(() => broadcasts.get(hub) ?? EMPTY_BROADCAST)
    const [resultsOpen, setResultsOpen] = React.useState<{ broadcastId?: string } | null>(null)
    const [singleTurns, setSingleTurns] = React.useState<Record<string, TurnResult | undefined>>({})
    const [messages, setMessages] = React.useState<Record<string, Message[]>>({})
    const [historyErrors, setHistoryErrors] = React.useState<Record<string, string>>({})
    const [error, setError] = React.useState('')
    const [working, setWorking] = React.useState(false)
    const [activePaneId, setActivePaneId] = React.useState<string | undefined>(undefined)
    const [addOpen, setAddOpen] = React.useState(false)
    const [addMode, setAddMode] = React.useState<'session' | 'web'>('session')
    const [provider, setProvider] = React.useState('')
    const [model, setModel] = React.useState('')
    const [url, setUrl] = React.useState('')
    const busyRef = React.useRef(false)
    const fallbackSessions = React.useRef(new Set<string>())
    const requestIds = React.useRef(new Map<string, number>())
    const nextRequestId = React.useRef(0)
    const paneElements = React.useRef(new Map<string, any>())
    const { draft, selection, turns, progress: attachmentProgress } = broadcast
    const busy = working || broadcast.sending
    const panelError = error || broadcast.error
    const sessionPanes = panes.filter((pane) => pane.kind !== 'web')
    const selectedPaneIds = sessionPanes.filter((pane) => selection === null || selection.includes(pane.id)).map((pane) => pane.id)
    const watchedBatches = [...new Set(Object.values(turns).flatMap((turn) =>
      turn.broadcastId && (turn.status === 'queued' || turn.status === 'steered') ? [turn.broadcastId] : []))].sort().join(',')

    function updateBroadcast(update: (state: BroadcastState) => BroadcastState): void {
      const previous = broadcasts.get(hub) ?? EMPTY_BROADCAST
      const next = update(previous)
      if (next === previous) return
      if (!next.sending && !next.draft.text && next.draft.files.length === 0 && next.selection === null &&
        !next.error && Object.keys(next.turns).length === 0) broadcasts.delete(hub)
      else broadcasts.set(hub, next)
      for (const listener of broadcastListeners) listener(hub, next)
    }

    React.useEffect(() => {
      const listen = (id: string, state: BroadcastState) => { if (id === hub) setBroadcast(state) }
      broadcastListeners.add(listen)
      setBroadcast(broadcasts.get(hub) ?? EMPTY_BROADCAST)
      return () => { broadcastListeners.delete(listen) }
    }, [hub])

    async function request(method: string, payload: object = {}): Promise<any> {
      const reply = await callHost(method, { hubSessionId: hub, ...payload })
      if (!reply.ok) throw new Error(reply.error.message)
      return reply.value
    }

    async function loadBroadcastResults(broadcastId: string | undefined, signal: AbortSignal): Promise<BroadcastResults> {
      const reply = await callHost('broadcast.results', { hubSessionId: hub, broadcastId }, signal)
      if (!reply.ok) throw new Error(reply.error.message)
      const result: BroadcastResults = reply.value
      const batch = result.batch
      if (batch && !signal.aborted) updateBroadcast((state) => {
        const turns = { ...state.turns }
        let changed = false
        for (const target of batch.targets) {
          const previous = turns[target.paneId]
          if (!previous || previous.broadcastId !== batch.id || previous.sessionId !== target.sessionId
            || (previous.status !== 'queued' && previous.status !== 'steered')) continue
          const status = target.execution ? 'sent' : target.delivery
          if (status === previous.status && target.note === previous.note) continue
          turns[target.paneId] = { ...previous, status, note: target.note, retryInHistory: Boolean(target.retry) }
          changed = true
        }
        return changed ? { ...state, turns } : state
      })
      return result
    }

    React.useEffect(() => {
      if (!hub || !watchedBatches || resultsOpen) return
      const controller = new G.AbortController()
      let reading = false
      async function poll(): Promise<void> {
        if (reading) return
        reading = true
        try {
          const signal = G.AbortSignal?.any
            ? G.AbortSignal.any([controller.signal, G.AbortSignal.timeout(10_000)]) : controller.signal
          await Promise.allSettled(watchedBatches.split(',').map((id) => loadBroadcastResults(id, signal)))
        } finally { reading = false }
      }
      void poll()
      const timer = G.setInterval(poll, POLL_INTERVAL_MS)
      return () => { controller.abort(); G.clearInterval(timer) }
    }, [hub, watchedBatches, Boolean(resultsOpen)])

    async function run(action: () => Promise<void>, initialLoad = false): Promise<boolean> {
      if (busyRef.current || !hub || (!initialLoad && broadcasts.get(hub)?.sending)) return false
      busyRef.current = true
      setWorking(true)
      setError('')
      if (!initialLoad) updateBroadcast((state) => state.error ? { ...state, error: undefined } : state)
      try {
        await action()
        return true
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
        return false
      } finally {
        busyRef.current = false
        setWorking(false)
      }
    }

    async function loadHistory(sessionId: string, signal?: any): Promise<void> {
      if (!sessionId || signal?.aborted) return
      const requestId = ++nextRequestId.current
      requestIds.current.set(sessionId, requestId)
      const reply = await callHost('pane.messages', { hubSessionId: hub, sessionId }, signal)
      if (requestIds.current.get(sessionId) !== requestId || signal?.aborted) return
      if (!reply.ok || !Array.isArray(reply.value?.messages)) {
        const message = reply.ok ? '无法读取对话记录' : reply.error.message
        setHistoryErrors((previous) => previous[sessionId] === message ? previous : { ...previous, [sessionId]: message })
        return
      }
      const history: Message[] = reply.value.messages
      setMessages((previous) => {
        const old = previous[sessionId]
        if (old?.length === history.length && history.every((entry, index) => {
          const before = old[index]
          return entry.seq === before.seq && entry.role === before.role && entry.text === before.text
        })) return previous
        return { ...previous, [sessionId]: history }
      })
      setHistoryErrors((previous) => previous[sessionId] ? { ...previous, [sessionId]: '' } : previous)
    }

    async function loadWorktrees(root: string): Promise<void> {
      const reply = root ? await callHost('worktree.list', { hubSessionId: hub, repoRoot: root }) : null
      const next: WorktreeChoice[] = reply?.ok && Array.isArray(reply.value) ? reply.value : []
      setWorktrees(next)
      setWorktree((path) => (path === NEW_WORKTREE ? next.length > 0 : next.some((tree) => tree.path === path)) ? path : '')
    }

    async function refresh(): Promise<void> {
      const value = await request('state')
      const nextPanes = paneListOf(value)
      const root = typeof value?.workspace === 'string' ? value.workspace : ''
      setWorkspace(root)
      setPanes(nextPanes)
      updateBroadcast((draft) => draft.selection === null ? draft : { ...draft, selection: draft.selection.filter((id) =>
        nextPanes.some((pane) => pane.id === id && pane.kind !== 'web')) })
      setLayoutChoice(value?.panes?.layout)
      await Promise.all([loadWorktrees(root), ...[...fallbackSessions.current].map((id) => loadHistory(id))])
    }

    React.useEffect(() => {
      if (hub) void run(refresh, true)
    }, [hub])

    function attachFallback(sessionId: string): () => void {
      fallbackSessions.current.add(sessionId)
      const controller = new G.AbortController()
      let reading = false
      const poll = async () => {
        if (reading) return
        reading = true
        try {
          const signal = G.AbortSignal?.any
            ? G.AbortSignal.any([controller.signal, G.AbortSignal.timeout(10_000)])
            : controller.signal
          await loadHistory(sessionId, signal)
        } finally {
          reading = false
        }
      }
      void poll()
      // Intermediate assistant messages do not indicate the end of a tool-using turn.
      const timer = G.setInterval(poll, POLL_INTERVAL_MS)
      return () => {
        controller.abort()
        G.clearInterval(timer)
        fallbackSessions.current.delete(sessionId)
        requestIds.current.delete(sessionId)
      }
    }

    async function add(mode: 'session' | 'web'): Promise<void> {
      await run(async () => {
        const payload: Record<string, unknown> = {}
        if (mode === 'web') {
          const destination = browserLink(url)
          if (!destination) throw new Error('请输入有效的 HTTP 或 HTTPS 网页地址。')
          payload.url = destination
        } else {
          const dp = provider.trim()
          const dm = model.trim()
          if (!!dp !== !!dm) throw new Error('请同时填写供应商和模型，或同时留空。')
          if (dp && dm) payload.model = { provider: dp, model: dm }
          if (worktree === NEW_WORKTREE) payload.worktree = true
          else if (worktree) payload.cwd = worktree
        }
        const result = await request('pane.add', payload)
        setPanes(paneListOf(result))
        setAddOpen(false)
        if (mode === 'web') setUrl((value) => value === url ? '' : value)
        if (mode === 'session') {
          setWorktree('')
          if (payload.worktree) await loadWorktrees(workspace)
        }
      })
    }

    async function remove(pane: Pane): Promise<void> {
      await run(async () => {
        const result = await request('pane.remove', { paneId: pane.id })
        setPanes(paneListOf(result))
        updateBroadcast((state) => {
          const turns = { ...state.turns }
          delete turns[pane.id]
          return { ...state, turns, selection: state.selection?.filter((id) => id !== pane.id) ?? null }
        })
        requestIds.current.delete(pane.sessionId)
      })
    }

    async function switchWorktree(pane: Pane, action: WorktreeAction): Promise<void> {
      await run(async () => {
        setChangingWorktree(pane.id)
        try {
          const result = await request('pane.worktree', { paneId: pane.id, ...action })
          if (result?.applied !== true || !result?.pane) throw new Error('宿主未确认工作目录已切换。')
          setPanes((previous) => previous.map((item) => item.id === pane.id ? result.pane : item))
          if (action.mode === 'create') await loadWorktrees(workspace)
        } catch (failure) {
          const state = await callHost('state', { hubSessionId: hub })
          const current = state.ok ? paneListOf(state.value).find((item) => item.id === pane.id) : undefined
          setPanes((previous) => previous.map((item) => item.id !== pane.id ? item : current?.cwd ? current
            : { ...(current ?? item), worktreeStatus: 'unconfirmed' }))
          throw failure
        } finally {
          setChangingWorktree(undefined)
        }
      })
    }

    async function changeLayout(id: LayoutPresetId): Promise<void> {
      await run(async () => {
        const result = await request('layout.set', { preset: id })
        setLayoutChoice(result?.layout ?? { preset: id, paneCount: panes.length })
      })
    }

    async function deliver({ draft: { text, files: attachments }, mode, broadcastId, retryStored, retryWithoutAttachments }: BroadcastSubmission,
      targets: Pane[], recordBroadcast = false): Promise<{ results: TurnResult[]; broadcastId?: string }> {
      const results: TurnResult[] = []
      let attachmentReceipts: Record<string, string[]> | undefined
      let uploadErrors: Record<string, string> | undefined
      let attachmentCacheKey: string | undefined
      if (attachments.length > 0) {
        const cache = recordBroadcast && !retryStored ? saveBroadcastAttachments(attachments) : undefined
        const prepared = await prepareBroadcastAttachments(fileUpload, targets, attachments, undefined,
          (completed, total) => updateBroadcast((state) => ({ ...state, progress: { completed, total } })))
        updateBroadcast((state) => ({ ...state, progress: undefined }))
        attachmentReceipts = prepared.attachmentReceipts
        uploadErrors = prepared.errors
        attachmentCacheKey = await cache
        for (const pane of targets) {
          if (!attachmentReceipts[pane.id]?.length) results.push({ paneId: pane.id, sessionId: pane.sessionId,
            status: 'error', note: prepared.errors[pane.id] || '附件未上传完成。' })
        }
      }
      const ready = recordBroadcast ? targets : targets.filter((pane) => !attachmentReceipts || attachmentReceipts[pane.id]?.length)
      if (ready.length === 0) return { results }
      const reply = await callHost('turn', { hubSessionId: hub, paneIds: ready.map((pane) => pane.id),
        ...(retryStored ? { retryStored, retryWithoutAttachments } : { text: text.trim(), mode }),
        ...(recordBroadcast ? { recordBroadcast, broadcastId, uploadErrors } : {}),
        ...(recordBroadcast && !retryStored ? { attachmentCacheKey,
          attachments: attachments.map(({ file }) => ({ name: attachmentName(file), type: file.type, size: file.size })) } : {}),
        ...(attachmentReceipts ? { attachmentReceipts } : {}) })
      const rejected = !reply.ok && !['network', 'bad-reply', 'internal'].includes(reply.error.code)
      const reported: TurnResult[] = reply.ok && Array.isArray(reply.value?.results) ? reply.value.results : []
      for (const pane of ready) {
        const result = reported.find((item) => item.paneId === pane.id)
        const uploadFailure = results.findIndex((item) => item.paneId === pane.id)
        if (uploadFailure !== -1) {
          if (result) results[uploadFailure] = result
        } else {
          results.push(result ?? { paneId: pane.id, sessionId: pane.sessionId, status: rejected ? 'error' : 'timeout',
            note: reply.ok ? '宿主未返回此窗格的发送状态。' : reply.error.message })
        }
      }
      return { results, broadcastId: reply.ok ? reply.value?.broadcastId : broadcastId }
    }

    async function send(text: string, ids: string[]): Promise<boolean> {
      const targets = sessionPanes.filter((pane) => ids.includes(pane.id))
      if (!text.trim() || targets.length === 0) return false
      let sent = false
      await run(async () => {
        const { results } = await deliver({ draft: { ...EMPTY_DRAFT, text }, mode: 'queue' }, targets)
        setSingleTurns((previous) => ({ ...previous, ...Object.fromEntries(results.map((result) =>
          [result.paneId, accepted(result) ? undefined : result])) }))
        sent = results.every(accepted)
      })
      return sent
    }

    function select(paneId: string, checked: boolean): void {
      updateBroadcast((draft) => {
        if (draft.sending) return draft
        const ids = draft.selection ?? sessionPanes.map((pane) => pane.id)
        return { ...draft, selection: checked ? [...new Set([...ids, paneId])] : ids.filter((id) => id !== paneId) }
      })
    }

    function focusPane(paneId: string): void {
      const pane = paneElements.current.get(paneId)
      if (!pane) return
      pane.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      const editor = pane.querySelector('[data-composer-input], .dsh-multipane__fallback-form input') ?? pane
      editor.focus({ preventScroll: true })
      setActivePaneId(paneId)
    }

    async function sendBroadcast(submission: BroadcastSubmission, targets: Pane[], retrying = false): Promise<void> {
      if (busyRef.current || broadcasts.get(hub)?.sending || !hub) return
      setError('')
      updateBroadcast((state) => {
        const turns: Record<string, BroadcastDelivery> = retrying ? { ...state.turns } : {}
        for (const pane of targets) turns[pane.id] = { paneId: pane.id, sessionId: pane.sessionId, status: 'sending' }
        return { ...state, turns, sending: true, error: undefined }
      })
      try {
        const { results, broadcastId } = await deliver(submission, targets, true)
        const confirmed = results.filter(accepted).length
        const uncertain = results.filter((result) => result.status === 'timeout').length
        const failed = results.filter((result) => !accepted(result) && result.status !== 'timeout')
        const parts = [confirmed ? `${confirmed} 个会话已接收` : '', failed.length ? `${failed.length} 个未发送` : '',
          uncertain ? `${uncertain} 个投递未确认，请查看对应会话` : ''].filter(Boolean)
        const error = failed.length || uncertain ? parts.join('，') + '。' : undefined
        updateBroadcast((state) => {
          const turns = { ...state.turns }
          for (const result of results) {
            turns[result.paneId] = {
              ...result, broadcastId, retry: result.status === 'error' || result.status === 'pending'
                ? { ...submission, broadcastId: broadcastId ?? submission.broadcastId } : undefined,
            }
          }
          const next = { ...state, error, turns }
          if (state.draft !== submission.draft) return next
          if (!retrying) {
            if (confirmed === results.length) return { ...next, draft: EMPTY_DRAFT }
            if (confirmed || uncertain) return { ...next, selection: failed.map((result) => result.paneId) }
            return next
          }
          const selected = state.selection ?? sessionPanes.map((pane) => pane.id)
          const paneId = targets[0].id
          if (failed.length || !selected.includes(paneId)) return next
          const selection = selected.filter((id) => id !== paneId)
          return { ...next, selection,
            draft: confirmed && selection.length === 0 ? EMPTY_DRAFT : state.draft }
        })
      } catch (failure) {
        const note = failure instanceof Error ? failure.message : String(failure)
        updateBroadcast((state) => {
          const turns = { ...state.turns }
          for (const pane of targets) turns[pane.id] = { paneId: pane.id, sessionId: pane.sessionId, status: 'timeout', note }
          const selection = state.selection ?? sessionPanes.map((pane) => pane.id)
          return { ...state, turns, error: '投递未确认，请查看对应会话。',
            selection: state.draft === submission.draft ? selection.filter((id) => !targets.some((pane) => pane.id === id)) : state.selection }
        })
      } finally {
        updateBroadcast((state) => ({ ...state, sending: false, progress: undefined }))
      }
    }

    function sendComposer(mode: BroadcastMode): void {
      const current = broadcasts.get(hub) ?? EMPTY_BROADCAST
      const targets = sessionPanes.filter((pane) => current.selection === null || current.selection.includes(pane.id))
      if (targets.length && (current.draft.text.trim() || current.draft.files.length)) void sendBroadcast({ draft: current.draft, mode }, targets)
    }

    function retryBroadcast(pane: Pane): void {
      const delivery = broadcasts.get(hub)?.turns[pane.id]
      if (delivery?.sessionId !== pane.sessionId) return
      if (delivery.retry) void sendBroadcast({ ...delivery.retry, retryStored: Boolean(delivery.retry.broadcastId) }, [pane], true)
      else if (delivery.retryInHistory && delivery.broadcastId) setResultsOpen({ broadcastId: delivery.broadcastId })
    }

    async function retryBroadcastResult(batch: NonNullable<BroadcastResults['batch']>, target: BroadcastResultTarget,
      options: ResultRetryOptions): Promise<'submitted' | 'needs-attachments'> {
      if (busyRef.current || broadcasts.get(hub)?.sending || !hub) throw new Error('有广播正在投递，请稍后重试。')
      const pane = sessionPanes.find((item) => item.id === target.paneId && item.sessionId === target.sessionId)
      if (!pane) throw new Error('原窗格已不可用。')
      updateBroadcast((state) => ({ ...state, sending: true }))
      try {
        let attachments: readonly BroadcastFile[] = []
        if (target.retry === 'attachments' && !options.textOnly) {
          if (options.files?.length) {
            attachments = options.files.map((file, index) => ({ file, id: `retry-file-${index}` }))
          } else if (batch.attachmentCacheKey) {
            attachments = await loadBroadcastAttachments(batch.attachmentCacheKey) ?? []
          }
          if (!attachments.length) return 'needs-attachments'
          if (attachments.length > MAX_BROADCAST_FILES) throw new Error(`最多发送 ${MAX_BROADCAST_FILES} 个附件。`)
          const manifest = target.attachments ?? batch.attachments
          if (manifest) {
            const unassigned = [...attachments]
            const ordered = manifest.map((expected) => {
              const index = unassigned.findIndex(({ file }) =>
                attachmentName(file) === expected.name && file.size === expected.size && file.type === expected.type)
              return index < 0 ? undefined : unassigned.splice(index, 1)[0]
            })
            if (unassigned.length || ordered.some((file) => !file)) throw new Error('请选择本次广播的原附件。')
            attachments = ordered.filter((file): file is BroadcastFile => Boolean(file))
          }
        }
        const { results } = await deliver({ draft: { text: batch.text, files: [...attachments] }, mode: batch.mode,
          broadcastId: batch.id, retryStored: true, retryWithoutAttachments: options.textOnly }, [pane], true)
        const result = results[0]
        updateBroadcast((state) => {
          const previous = state.turns[pane.id]
          if (!result || previous?.broadcastId !== batch.id) return state
          return { ...state, turns: { ...state.turns, [pane.id]: {
            ...result, broadcastId: batch.id, retryInHistory: result.status === 'error' || result.status === 'pending',
          } } }
        })
        if (!result || !accepted(result)) throw new Error(result?.note ?? '无法确认此窗格已接收重试消息。')
        return 'submitted'
      } finally {
        updateBroadcast((state) => ({ ...state, sending: false, progress: undefined }))
      }
    }

    const layout = layoutForPaneCount(layoutChoice, panes.length)
    return h('section', { className: 'dsh-multipane', 'aria-label': WORKBENCH_LABEL + '工作台', 'data-maximized': maximized ? 'true' : undefined },
      h(WorkbenchControls, {
        layoutId: layout.id, busy, enabled: Boolean(hub), maximized, panes: sessionPanes, activePaneId, picker,
        broadcastReady: !busy && selectedPaneIds.length > 0 && (draft.text.trim() !== '' || draft.files.length > 0),
        onBroadcast: sendComposer,
        onBroadcastResults: () => setResultsOpen({}),
        onLayout: changeLayout, onMaximize: toggleMaximized,
        onFocusPane: focusPane, onAdd: () => setAddOpen((previous) => !previous),
        onRefresh: () => { void run(refresh) }, onExit,
      }),
      addOpen && h('form', { className: classOf('panel'), onSubmit: (event: any) => { event.preventDefault(); void add(addMode) } },
        h('select', { value: addMode, 'aria-label': '窗格类型', className: classOf('field'), disabled: busy,
          onChange: (event: any) => setAddMode(event.currentTarget.value) },
          h('option', { value: 'session' }, '会话'),
          h('option', { value: 'web' }, '网页链接')),
        addMode === 'session' && h('select', { value: worktree, 'aria-label': '新窗格的工作树', className: classOf('field'),
          onChange: (event: any) => setWorktree(event.currentTarget.value), disabled: busy },
          h('option', { value: '' }, '使用当前目录'),
          h('option', { value: NEW_WORKTREE, disabled: worktrees.length === 0 }, '新建工作树'),
          h('optgroup', { label: '已有工作树' }, ...worktrees.filter((tree) => tree.path !== workspace).map((tree) =>
            h('option', { key: tree.path, value: tree.path }, worktreeLabel(tree))))),
        addMode === 'web' ? input('网页地址', url, setUrl, { type: 'url', required: true }) : [
          input('供应商', provider, setProvider, { key: 'provider', placeholder: '默认供应商' }),
          input('模型', model, setModel, { key: 'model', placeholder: '默认模型' }),
        ],
        h('button', { type: 'submit', className: classOf('button') + ' ' + classOf('button--primary'), disabled: busy }, '添加'),
      ),
      panelError && h('div', { role: 'alert', className: classOf('alert') }, panelError),
      h('div', { className: classOf('grid'), 'data-layout': layout.id,
        style: { '--qask-columns': layout.columns, '--qask-rows': layout.rows } },
        ...panes.map((pane) => h(PaneCard, {
          key: pane.id, pane, busy, worktrees, workspace, changingWorktree: changingWorktree === pane.id,
          messages: messages[pane.sessionId] ?? [],
          historyError: historyErrors[pane.sessionId], turn: turns[pane.id], selected: selectedPaneIds.includes(pane.id),
          singleTurn: singleTurns[pane.id], retryBroadcast,
          onFocus: () => setActivePaneId(pane.id),
          paneRef: (element: any) => {
            if (element) paneElements.current.set(pane.id, element)
            else paneElements.current.delete(pane.id)
          },
          select, remove, switchWorktree, attachFallback, send, SessionProvider, renderFactorySlot,
        })),
        panes.length === 0 && h('div', { className: classOf('empty'), role: newHub ? undefined : 'status' },
          !hub ? (newHub || '选择一个会话作为工作台。') : busy ? '读取中…' : button('添加窗格', () => setAddOpen(true)))),
      sessionPanes.length > 0 && h('footer', { className: classOf('footer') }, h(BroadcastComposer, {
        ...draft, busy, recipients: sessionPanes, selectedPaneIds, attachmentProgress,
        onSelectRecipient: select,
        onTextChange: (text: string) => updateBroadcast((state) => state.sending ? state : { ...state, draft: { ...state.draft, text } }),
        onFilesChange: (files: BroadcastFile[]) => updateBroadcast((state) => state.sending ? state : { ...state, draft: { ...state.draft, files } }),
        onSend: sendComposer,
      })),
      resultsOpen && h(BroadcastResultCard, {
        hub, busy, initialBatchId: resultsOpen.broadcastId,
        load: loadBroadcastResults,
        onRetry: retryBroadcastResult,
        onClose: () => setResultsOpen(null),
        onContinue: (paneId: string) => { setResultsOpen(null); focusPane(paneId) },
      }),
    )
  }

  interface CardProps extends NativeConversationKit {
    pane: Pane
    busy: boolean
    worktrees: WorktreeChoice[]
    workspace: string
    changingWorktree: boolean
    messages: Message[]
    historyError?: string
    turn?: BroadcastDelivery
    singleTurn?: TurnResult
    selected: boolean
    onFocus: () => void
    paneRef: (element: any) => void
    select: (id: string, checked: boolean) => void
    retryBroadcast: (pane: Pane) => void
    remove: (pane: Pane) => Promise<void>
    switchWorktree: (pane: Pane, action: WorktreeAction) => Promise<void>
    attachFallback: (id: string) => () => void
    send: (text: string, ids: string[]) => Promise<boolean>
  }

  function FallbackConversation({ pane, busy, messages, historyError, send, attachFallback }: CardProps): any {
    const [draft, setDraft] = React.useState('')
    const scroll = React.useRef<any>(null)
    React.useEffect(() => attachFallback(pane.sessionId), [pane.sessionId])
    React.useEffect(() => {
      if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
    }, [messages])

    async function submit(event: any): Promise<void> {
      event.preventDefault()
      if (await send(draft, [pane.id])) setDraft((value) => value === draft ? '' : value)
    }

    return h('div', { className: classOf('conversation') },
      h('div', { ref: scroll, 'aria-label': '对话记录', tabIndex: 0, className: classOf('fallback-messages') },
        ...messages.map((entry, index) => h('div', { key: entry.seq ?? index,
          className: classOf('fallback-message'), 'data-role': entry.role }, entry.text,
          entry.attachments?.map((attachment, i) => h('div', { key: i }, attachment.name || (attachment.kind === 'image' ? '图片' : '附件'))))),
      historyError && h('span', { role: 'status' }, historyError)),
      h('form', { onSubmit: submit, className: classOf('fallback-form') },
        input('发给 ' + pane.title, draft, setDraft),
        h('button', { type: 'submit', className: classOf('button'), disabled: busy || !draft.trim() }, '发送')),
    )
  }

  function PaneCard(props: CardProps): any {
    const { pane, busy, worktrees, workspace, turn, singleTurn, selected, SessionProvider, renderFactorySlot } = props
    const remove = iconButton('移除 ' + pane.title, glyph('close'), () => { void props.remove(pane) }, busy)
    const title = h('h2', { className: classOf('pane-title'), title: pane.title }, pane.title)
    if (pane.kind === 'web') {
      const url = browserLink(pane.web?.url)
      return h('article', { className: classOf('pane'), 'aria-label': pane.title },
        h('header', { className: classOf('pane-header') }, title, remove),
        h('div', { className: classOf('empty') },
          url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, '在浏览器打开') : '网页地址无效'),
      )
    }

    return h('article', { className: classOf('pane'), 'aria-label': pane.title, tabIndex: -1, ref: props.paneRef,
      onFocusCapture: props.onFocus },
      h('header', { className: classOf('pane-header') },
        h('input', { type: 'checkbox', className: classOf('checkbox'), checked: selected, disabled: busy,
          title: '广播给 ' + pane.title, 'aria-label': '选中 ' + pane.title + ' 作为广播对象',
          onChange: (event: any) => props.select(pane.id, event.currentTarget.checked) }),
        title,
        h(PaneWorktreeControl, { paneId: pane.id, paneTitle: pane.title, workspace, current: pane.worktree,
          cwd: pane.cwd, status: pane.worktreeStatus,
          worktrees, busy, changing: props.changingWorktree,
          onChoose: (action: WorktreeAction) => { void props.switchWorktree(pane, action) } }),
        remove,
      ),
      turn && h('div', { className: classOf('delivery'), 'data-delivery-status': turn.status },
        h('div', { className: classOf('delivery-message'), role: 'status', 'aria-label': `${pane.title} 的广播投递状态`, title: turn.note },
          h('span', null, statuses[turn.status]),
          turn.note && h('span', { className: classOf('delivery-detail') }, turn.note)),
        (turn.retry || turn.retryInHistory) && button('重试', () => props.retryBroadcast(pane), busy, { 'aria-label': `重试广播给 ${pane.title}` })),
      singleTurn && h('div', { className: classOf('alert'), role: 'status', title: singleTurn.note }, statuses[singleTurn.status]),
      h('div', { className: classOf('conversation') },
        h(NativeConversation, { sessionId: pane.sessionId, SessionProvider, renderFactorySlot,
          fallback: h(FallbackConversation, props) })),
    )
  }

  return OrdinaryWorkspace
}

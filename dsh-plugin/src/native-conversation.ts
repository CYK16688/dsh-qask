/** Mount the Host's conversation factory inside a controller-owned Session scope. */
import type { ComparisonModel } from './comparison-types.js'
import { browserLink } from '../../workbench-ui/src/adapters.js'

export const NATIVE_SLOT_CHILDREN = {
  'multipane.session-anchor': { kind: 'single', scope: 'session' },
} as const

const CONVERSATION_FACTORY = 'conversation.content'
const OPEN_TIMEOUT_MS = 20_000
const MODEL_TIMEOUT_MS = 35_000
const MODEL_UNAVAILABLE = '当前 DSH 无法加载此布局的原生模型选择。'

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(value: T): [T, (value: T | ((previous: T) => T)) => void]
  useEffect(effect: () => void | (() => void), dependencies: readonly unknown[]): void
}

interface SessionReference {
  readonly sessionId: string
  readonly ready: Promise<unknown>
  release(): void
}

interface Sessions {
  retain(id: string, options: { source: string }): SessionReference
}

export interface NativeConversationKit {
  SessionProvider?: (props: any) => any
  renderFactorySlot?: (name: string, props: object, options?: { fallback: any }) => any
}

interface NativeConversationProps extends NativeConversationKit {
  sessionId: string
  active?: boolean
  fallback?: any
  layoutManaged?: boolean
  taskModelManaged?: boolean
  historyOnly?: boolean
  onReady?(): void
  nativeLinkSidebar?: boolean
}

interface NativeSidebar {
  opensWebInSidebar(): boolean
  select(sessionId: string): boolean
  afterSelection(sessionId: string, run: () => void): void
}

type ModelSnapshot = { current?: ComparisonModel | null; routable?: boolean | null; retainedEffort?: string }

interface ModelDirectory {
  store: {
    getSnapshot(): ModelSnapshot
    subscribe(listener: () => void): () => void
    set(snapshot: ModelSnapshot): void
    update(change: (draft: ModelSnapshot) => void): void
  }
  projected: { getSnapshot(): { next?: ComparisonModel | null } | undefined }
  sessions: { selectModel(request: ComparisonModel & { sessionId: string }): Promise<unknown> }
}

interface LayoutModelPicker {
  directoryFor(sessionId: string): ModelDirectory | undefined
  selectModel(sessionId: string, selection: ComparisonModel): Promise<unknown>
  readTaskModel?(sessionId: string, signal: AbortSignal): Promise<TaskModel>
  selectTaskModel?(sessionId: string, selection: ComparisonModel): Promise<unknown>
}

type TaskModel = { managed: boolean; model?: ComparisonModel }

type Retention =
  | { phase: 'opening' }
  | { phase: 'open'; reference: SessionReference; model: 'history' | 'loading' | 'unavailable' | 'ready'; retryModel?: () => void }
  | { phase: 'failed'; message: string }

const conversationFrame = {
  display: 'flex',
  flex: '1 1 0%',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
}

function nativeLink(event: MouseEvent | KeyboardEvent): { element: HTMLElement; web: boolean } | undefined {
  if (event.defaultPrevented) return
  const element = (event.target as HTMLElement | null)?.closest?.<HTMLElement>('a[href], button')
  if (!element?.closest('[data-chat-flow]') || !(event.currentTarget as HTMLElement)?.contains(element)) return
  if (element.matches('a[href][target="_blank"]:not([download])') && browserLink(element.getAttribute('href'))) {
    return { element, web: true }
  }
  if (element.matches('button:not([data-ref-chip])') &&
      Array.from(element.classList).some(name => name.startsWith('_fileLink_') || name.startsWith('_fileMention_'))) {
    return { element, web: false }
  }
}

export function createNativeConversation(React: ReactHost, sessions: Sessions | undefined, layoutModels?: LayoutModelPicker,
  sidebar?: NativeSidebar, preserveDraft?: (sessionId: string) => boolean) {
  const h = React.createElement
  const modelLeases = new WeakMap<ModelDirectory, { sessionId: string; task: boolean; count: number; release(): void }>()
  const replaying = new WeakSet<HTMLElement>()

  function routeLink(event: MouseEvent, sessionId: string): void {
    if (!sidebar || event.button !== 0) return
    const link = nativeLink(event)
    if (!link || replaying.has(link.element)) return
    if (link.web && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !sidebar.opensWebInSidebar())) return
    event.preventDefault()
    event.stopPropagation()
    sidebar.afterSelection(sessionId, () => {
      if (!link.element.isConnected) return
      // Execute DSH's own Markdown handler after its sidebar belongs to this pane.
      // Its closure carries the original file path, line, attachment and viewer type.
      replaying.add(link.element)
      try { link.element.click() } finally { replaying.delete(link.element) }
    })
  }

  function routeLinkMenu(event: MouseEvent | KeyboardEvent, sessionId: string): void {
    if (event.type === 'keydown') {
      const key = event as KeyboardEvent
      if (key.repeat || key.altKey || key.ctrlKey || key.metaKey ||
          !(key.key === 'ContextMenu' || (key.shiftKey && key.key === 'F10'))) return
    }
    if (nativeLink(event)) sidebar?.select(sessionId)
  }

  function retainLayoutModels(sessionId: string, taskSelection?: { model?: ComparisonModel }): () => void {
    const picker = layoutModels
    const directory = picker?.directoryFor(sessionId)
    if (!picker || !directory ||
      typeof (taskSelection ? picker.selectTaskModel : picker.selectModel) !== 'function') {
      throw new Error(MODEL_UNAVAILABLE)
    }
    let lease = modelLeases.get(directory)
    if (lease && (lease.sessionId !== sessionId || lease.task !== Boolean(taskSelection))) throw new Error(MODEL_UNAVAILABLE)
    if (!lease) {
      const { store, sessions, projected } = directory
      const original = {
        store: Reflect.getOwnPropertyDescriptor(directory, 'store'),
        sessions: Reflect.getOwnPropertyDescriptor(directory, 'sessions'),
      }
      if (!original.store?.writable || !original.sessions?.writable ||
          typeof store?.getSnapshot !== 'function' || typeof store.subscribe !== 'function' ||
          typeof store.set !== 'function' || typeof store.update !== 'function' ||
          typeof projected?.getSnapshot !== 'function' || typeof sessions?.selectModel !== 'function') {
        throw new Error(MODEL_UNAVAILABLE)
      }
      const initial = store.getSnapshot()
      if (!initial || typeof initial !== 'object') throw new Error(MODEL_UNAVAILABLE)
      let cached: ModelSnapshot | undefined
      let blank: typeof cached
      let ownModel = taskSelection?.model
      const listeners = new Set<() => void>()
      // Preserve the original directory's catalog, subscriptions and selector.
      // The embedded window uses only a model recorded on this Session.
      const scopedStore: ModelDirectory['store'] = {
        subscribe: (listener) => {
          listeners.add(listener)
          const unsubscribe = store.subscribe(listener)
          return () => { listeners.delete(listener); unsubscribe() }
        },
        set: (value) => store.set(value),
        update: (change) => store.update(change),
        getSnapshot() {
          const snapshot = store.getSnapshot()
          if (!taskSelection && projected.getSnapshot()?.next) return snapshot
          if (cached !== snapshot || !blank) {
            cached = snapshot
            const { retainedEffort: _defaultEffort, ...fields } = snapshot
            blank = { ...fields, current: ownModel ?? null, routable: ownModel ? snapshot.routable : null }
          }
          return blank
        },
      }
      const scopedSessions = { selectModel: async (request: ComparisonModel & { sessionId: string }) => {
        const { sessionId: _boundSession, ...selection } = request
        // ModelDirectory.select consumes the native Reply and clears its pending
        // state itself. A rejection or an unwrapped value strands its spinner.
        try {
          if (!taskSelection) return { ok: true, value: await picker.selectModel(sessionId, selection) }
          if (typeof picker.selectTaskModel !== 'function') throw new Error('当前 DSH 无法保存此窗口的模型。')
          const result = await picker.selectTaskModel(sessionId, selection)
          const confirmed = (result as { selected?: ComparisonModel } | undefined)?.selected
          ownModel = confirmed ?? selection
          blank = undefined
          for (const listener of listeners) listener()
          return { ok: true, value: result }
        } catch (failure) {
          const error = failure as { code?: string; message?: string }
          return { ok: false, error: { code: error?.code ?? 'selection-failed', message: error?.message ?? String(failure) } }
        }
      } }
      const restore = () => {
        for (const [field, scoped] of [['store', scopedStore], ['sessions', scopedSessions]] as const) {
          try {
            if (Reflect.getOwnPropertyDescriptor(directory, field)?.value === scoped) {
              Reflect.defineProperty(directory, field, original[field]!)
            }
          } catch { /* The host may have replaced the field while the pane was open. */ }
        }
      }
      try {
        if (!Reflect.defineProperty(directory, 'store', { ...original.store, value: scopedStore }) ||
            !Reflect.defineProperty(directory, 'sessions', { ...original.sessions, value: scopedSessions })) {
          throw new Error(MODEL_UNAVAILABLE)
        }
      } catch (error) {
        restore()
        throw error
      }
      lease = { sessionId, task: Boolean(taskSelection), count: 0, release() {
        restore()
        modelLeases.delete(directory)
      } }
      modelLeases.set(directory, lease)
    }
    const held = lease
    held.count += 1
    return () => { if (--held.count === 0) held.release() }
  }

  function NativeConversation(props: NativeConversationProps): any {
    if (props.active === false) return null
    if (!props.sessionId || typeof sessions?.retain !== 'function'
      || typeof props.SessionProvider !== 'function' || typeof props.renderFactorySlot !== 'function') {
      return props.fallback ?? h('p', { role: 'status' }, '此 DSH 版本无法嵌入原生对话。')
    }
    // A changed session ID remounts the retention effect before a new scope renders.
    return h(RetainedConversation, {
      ...props, key: props.sessionId, sessions,
    })
  }

  function RetainedConversation({
    sessions, sessionId, SessionProvider, renderFactorySlot, fallback, layoutManaged, taskModelManaged, historyOnly = false, onReady,
    nativeLinkSidebar,
  }: NativeConversationProps & Required<NativeConversationKit> & { sessions: Sessions }): any {
    const [retention, setRetention] = React.useState<Retention>({ phase: 'opening' })
    const [attempt, setAttempt] = React.useState(0)
    React.useEffect(() => {
      let reference: SessionReference | undefined
      let releaseModels: (() => void) | undefined
      let live = true
      let conversationReady = false
      let openTimeout: ReturnType<typeof setTimeout> | undefined
      let modelTimeout: ReturnType<typeof setTimeout> | undefined
      let modelRequest: AbortController | undefined
      let taskModel: TaskModel | 'loading' | undefined
      const release = () => {
        const held = reference
        reference = undefined
        clearTimeout(openTimeout)
        clearTimeout(modelTimeout)
        modelRequest?.abort()
        releaseModels?.()
        releaseModels = undefined
        held?.release()
      }
      const fail = (error: unknown) => {
        if (!live) return
        live = false
        release()
        setRetention({ phase: 'failed', message: error instanceof Error ? error.message : String(error) })
      }
      setRetention({ phase: 'opening' })
      try {
        const retained = sessions.retain(sessionId, { source: 'multipane' })
        reference = retained
        if (retained.sessionId !== sessionId) throw new Error('宿主返回了不匹配的会话。')
        openTimeout = setTimeout(() => fail(new Error('打开会话超时。')), OPEN_TIMEOUT_MS)
        const open = () => {
          if (!live || !conversationReady) return
          if (historyOnly) {
            setRetention({ phase: 'open', reference: retained, model: 'history' })
            return
          }
          const retryModel = taskModelManaged ? loadTaskModel : undefined
          if (taskModel === 'loading') {
            setRetention({ phase: 'open', reference: retained, model: 'loading' })
            return
          }
          let model: 'ready' | 'unavailable' = 'ready'
          try {
            if (taskModelManaged && typeof taskModel?.managed !== 'boolean') throw new Error(MODEL_UNAVAILABLE)
            if (taskModel?.managed) releaseModels = retainLayoutModels(sessionId, taskModel)
            else if (layoutManaged && !taskModelManaged) releaseModels = retainLayoutModels(sessionId)
          } catch {
            model = 'unavailable'
          }
          setRetention({ phase: 'open', reference: retained, model, retryModel })
        }
        function loadTaskModel() {
          if (!live || modelRequest) return
          const request = new AbortController()
          modelRequest = request
          taskModel = 'loading'
          open()
          const complete = (selection?: TaskModel) => {
            if (!live || modelRequest !== request) return
            clearTimeout(modelTimeout)
            modelRequest = undefined
            taskModel = selection
            open()
          }
          modelTimeout = setTimeout(() => {
            complete()
            request.abort()
          }, MODEL_TIMEOUT_MS)
          void Promise.resolve().then(() => {
            request.signal.throwIfAborted()
            return layoutModels?.readTaskModel?.(sessionId, request.signal)
          }).then(complete, () => complete())
        }
        if (taskModelManaged && !historyOnly) loadTaskModel()
        void retained.ready.then(() => {
          clearTimeout(openTimeout)
          conversationReady = true
          open()
        }, fail)
      } catch (error) {
        fail(error)
      }
      return () => {
        live = false
        try {
          if (conversationReady && reference && !historyOnly) preserveDraft?.(sessionId)
        } finally {
          release()
        }
      }
    }, [sessions, sessionId, attempt, layoutManaged, taskModelManaged, historyOnly])
    React.useEffect(() => {
      if (!historyOnly && retention.phase === 'open' && retention.model === 'ready') onReady?.()
    }, [retention, historyOnly, onReady])

    if (retention.phase === 'opening') return h('p', { role: 'status' }, '正在打开会话…')
    if (retention.phase === 'failed') {
      return h('div', { role: 'status' },
        h('p', null, '无法打开会话。' + retention.message),
        h('button', { type: 'button', onClick: () => setAttempt((previous) => previous + 1) }, '重试'),
        fallback,
      )
    }
    const captureMenu = nativeLinkSidebar ? (event: MouseEvent | KeyboardEvent) => routeLinkMenu(event, sessionId) : undefined
    return h('div', { style: conversationFrame, 'data-multipane-native-conversation': sessionId,
      'data-multipane-history-only': historyOnly || retention.model !== 'ready' || undefined,
      onClickCapture: nativeLinkSidebar ? (event: MouseEvent) => routeLink(event, sessionId) : undefined,
      onContextMenuCapture: captureMenu, onKeyDownCapture: captureMenu,
    },
      h(SessionProvider, { session: retention.reference },
        renderFactorySlot(CONVERSATION_FACTORY, { variant: 'embedded', phase: 'active', hero: false }, {
          fallback: fallback ?? h('p', { role: 'status' }, 'DSH 原生对话暂不可用。'),
        })),
      !historyOnly && retention.model === 'unavailable' && h('div', { role: 'status' },
        h('p', null, MODEL_UNAVAILABLE),
        h('button', { type: 'button', onClick: retention.retryModel ?? (() => setAttempt((previous) => previous + 1)) }, '重试'),
      ),
      !historyOnly && retention.model === 'loading' && h('p', { role: 'status' }, '正在读取窗口模型…'),
    )
  }

  return NativeConversation
}

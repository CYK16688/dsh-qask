/** Mount the Host's conversation factory inside a controller-owned Session scope. */
import type { ComparisonModel } from './comparison-types.js'
import { browserLink } from '../../workbench-ui/src/adapters.js'

export const NATIVE_SLOT_CHILDREN = {
  'multipane.session-anchor': { kind: 'single', scope: 'session' },
} as const

const CONVERSATION_FACTORY = 'conversation.content'
const OPEN_TIMEOUT_MS = 20_000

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
  readTaskModel?(sessionId: string): Promise<{ managed: boolean; model?: ComparisonModel }>
  selectTaskModel?(sessionId: string, selection: ComparisonModel): Promise<unknown>
}

type Retention =
  | { phase: 'opening' }
  | { phase: 'open'; reference: SessionReference }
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
  sidebar?: NativeSidebar) {
  const h = React.createElement
  const modelLeases = new WeakMap<ModelDirectory, { count: number; release(): void }>()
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
    if (!picker || !directory?.store?.getSnapshot || !directory?.projected?.getSnapshot || !directory?.sessions?.selectModel) {
      throw new Error('当前 DSH 无法加载此布局的原生模型选择。')
    }
    let lease = modelLeases.get(directory)
    if (!lease) {
      const { store, sessions, projected } = directory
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
          if (!picker.selectTaskModel) throw new Error('当前 DSH 无法保存此窗口的模型。')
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
      directory.store = scopedStore
      directory.sessions = scopedSessions
      lease = { count: 0, release() {
        if (directory.store === scopedStore) directory.store = store
        if (directory.sessions === scopedSessions) directory.sessions = sessions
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
    sessions, sessionId, SessionProvider, renderFactorySlot, fallback, layoutManaged, taskModelManaged, historyOnly, onReady,
    nativeLinkSidebar,
  }: NativeConversationProps & Required<NativeConversationKit> & { sessions: Sessions }): any {
    const [retention, setRetention] = React.useState<Retention>({ phase: 'opening' })
    const [attempt, setAttempt] = React.useState(0)
    React.useEffect(() => {
      let reference: SessionReference | undefined
      let releaseModels: (() => void) | undefined
      let live = true
      let timeout: ReturnType<typeof setTimeout> | undefined
      const release = () => {
        const held = reference
        reference = undefined
        if (timeout !== undefined) clearTimeout(timeout)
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
        timeout = setTimeout(() => fail(new Error('打开会话超时。')), OPEN_TIMEOUT_MS)
        const open = (selection?: { managed: boolean; model?: ComparisonModel }) => {
          if (!live) return
          try {
            if (selection?.managed) releaseModels = retainLayoutModels(sessionId, selection)
            else if (layoutManaged && !taskModelManaged) releaseModels = retainLayoutModels(sessionId)
          } catch (error) { fail(error); return }
          clearTimeout(timeout)
          setRetention({ phase: 'open', reference: retained })
        }
        if (taskModelManaged) {
          const model = Promise.resolve().then(() => {
            if (!layoutModels?.readTaskModel) throw new Error('当前 DSH 无法读取此窗口的模型。')
            return layoutModels.readTaskModel(sessionId)
          })
          void Promise.all([retained.ready, model]).then(([, selection]) => open(selection), fail)
        } else void retained.ready.then(() => open(), fail)
      } catch (error) {
        fail(error)
      }
      return () => {
        live = false
        release()
      }
    }, [sessions, sessionId, attempt, layoutManaged, taskModelManaged])
    React.useEffect(() => {
      if (retention.phase === 'open') onReady?.()
    }, [retention, onReady])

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
      'data-multipane-history-only': historyOnly || undefined,
      onClickCapture: nativeLinkSidebar ? (event: MouseEvent) => routeLink(event, sessionId) : undefined,
      onContextMenuCapture: captureMenu, onKeyDownCapture: captureMenu,
    },
      h(SessionProvider, { session: retention.reference },
        renderFactorySlot(CONVERSATION_FACTORY, { variant: 'embedded', phase: 'active', hero: false }, {
          fallback: fallback ?? h('p', { role: 'status' }, 'DSH 原生对话暂不可用。'),
        })),
    )
  }

  return NativeConversation
}

import { browserLink } from './adapters.js'
import { createBroadcastComposer } from './broadcast-composer.js'
import { browserStorage } from './browser-storage.js'
import { layoutIcon } from './layout-icons.js'
import { PRESETS, MULTI_WINDOW_PRESETS } from './layout-ui.js'
import { createSettingsOverlay } from './settings-overlay.js'
import { buildWebChatDispatchScript, canDispatchWebChat, getWebChatAdapter, type WebChatDispatchResult } from './web-chat-adapters.js'
import { createWebChatSitesEditor, readWebChatSettings, saveWebChatSettings, type WebChatSite, type WebChatSettings } from './web-chat-settings.js'

const storageIdentity = 'dsh-multipane:web-chat'
const broadcastStorageKey = storageIdentity + ':broadcast'
const css = (name: string) => 'dsh-multipane__' + name
type GuestState = 'loading' | 'ready' | 'failed'
type GuestDispatch = (text: string) => Promise<WebChatDispatchResult>
type WebBroadcastOutcome = { url: string; result: WebChatDispatchResult }
type WebBroadcastState = {
  text: string
  excluded: ReadonlySet<string>
  retryRecipients?: ReadonlyMap<string, string>
  results: ReadonlyMap<string, WebBroadcastOutcome>
  inFlight?: { text: string; targets: readonly WebChatSite[] }
  unsaved?: boolean
}

function unconfirmedDelivery(url: string): WebChatDispatchResult {
  return {
    status: getWebChatAdapter(url).autoSend ? 'uncertain' : 'fill-uncertain',
    message: '请在网页内核对消息和草稿。',
  }
}

// The guest can report a click. Only the webpage can confirm remote delivery.
const resultLabels: Record<WebChatDispatchResult['status'], string> = {
  sent: '已触发发送', filled: '已填入，待手动发送', blocked: '未填入', unavailable: '未填入', uncertain: '未确认发送', 'fill-uncertain': '未确认填入',
}

function resultForSite(results: WebBroadcastState['results'], site: WebChatSite): WebChatDispatchResult | undefined {
  const outcome = results.get(site.id)
  return outcome?.url === site.url ? outcome.result : undefined
}

function canRetry(result: WebChatDispatchResult): boolean {
  return result.status === 'blocked' || result.status === 'unavailable'
}

function needsReview(result: WebChatDispatchResult): boolean {
  return result.status === 'uncertain' || result.status === 'fill-uncertain'
}

function isSelected(state: Pick<WebBroadcastState, 'retryRecipients' | 'excluded'>, site: WebChatSite): boolean {
  return state.retryRecipients ? state.retryRecipients.get(site.id) === site.url : !state.excluded.has(site.id)
}

function readWebBroadcast(sites: readonly WebChatSite[]): WebBroadcastState {
  const empty: WebBroadcastState = { text: '', excluded: new Set(), results: new Map() }
  try {
    const saved = JSON.parse(browserStorage()?.getItem(broadcastStorageKey) ?? 'null')
    if (saved?.version !== 1 || typeof saved.text !== 'string') return empty
    const results = new Map<string, WebBroadcastOutcome>()
    const excluded = new Set<string>()
    const retryRecipients = new Map<string, string>()
    for (const {id, url} of sites) {
      if (Array.isArray(saved.excluded) && saved.excluded.includes(id)) excluded.add(id)
      const outcome = Array.isArray(saved.results) && saved.results.find((item: any) => item?.id === id && item.url === url)
      if (!outcome || !Object.hasOwn(resultLabels, outcome.result?.status)) continue
      const {status, message} = outcome.result
      const result = typeof message === 'string' ? {status, message} : {status}
      results.set(id, {url, result})
      if (canRetry(result) && Array.isArray(saved.retryIds) && saved.retryIds.includes(id)) retryRecipients.set(id, url)
    }
    const recovery = Array.isArray(saved.retryIds) || [...results.values()].some(({result}) => needsReview(result) || canRetry(result))
    return {text: saved.text, excluded, results, ...(recovery && {retryRecipients})}
  } catch { return empty }
}

function saveWebBroadcast(state: WebBroadcastState): boolean {
  try {
    const storage = browserStorage()
    if (!storage) return false
    const results = new Map(state.results)
    const retryIds = state.inFlight || state.retryRecipients ? new Set(state.retryRecipients?.keys()) : undefined
    // During a reload there is no way to know whether an outstanding guest clicked Send.
    for (const {id, url} of state.inFlight?.targets ?? []) {
      const outcome = results.get(id)
      if (!outcome) results.set(id, {url, result: unconfirmedDelivery(url)})
      if (outcome && canRetry(outcome.result)) retryIds?.add(id)
    }
    storage.setItem(broadcastStorageKey, JSON.stringify({
      version: 1,
      text: state.inFlight?.text ?? state.text,
      excluded: [...state.excluded],
      results: [...results].map(([id, outcome]) => ({id, ...outcome})),
      retryIds: retryIds && [...retryIds],
    }))
    return true
  } catch { return false }
}

export interface BrowserBridge {
  acquire(workspace: string): Promise<{ lease: string; partition: string }>
  release(lease: string): Promise<void>
  onOpenRequested(lease: string, listener: (url: string) => void): () => void
}

interface GuestElement {
  style: { display: string; width: string; height: string }
  setAttribute(name: string, value: string): void
  addEventListener(name: string, listener: (event: {
    isMainFrame?: boolean; isInPlace?: boolean; errorCode?: number; url?: string; validatedURL?: string
  }) => void): void
  loadURL(url: string): Promise<void>
  getURL?(): string
  executeJavaScript?(script: string): Promise<unknown>
  remove(): void
}

interface GuestViewport {
  ownerDocument: { createElement(name: 'webview'): GuestElement }
  appendChild(element: GuestElement): void
}

type Setter<T> = (value: T | ((previous: T) => T)) => void
interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, Setter<T>]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
}

/** The host owns guest isolation, navigation policy and browser partition lifetime. */
export function mountWebChatGuest(bridge: BrowserBridge, viewport: GuestViewport,
  destination: string, setState: (state: GuestState) => void, bindDispatch?: (dispatch?: GuestDispatch) => void): () => void {
  let closed = false
  let lease: string | undefined
  let guest: GuestElement | undefined
  let unsubscribe: (() => void) | undefined
  let attached = false
  let navigation = 0
  let pendingUrl: string | undefined
  let committedUrl: string | undefined
  let status: GuestState = 'loading'
  let timeout: ReturnType<typeof setTimeout> | undefined

  function clearLoadingTimeout(): void {
    if (timeout === undefined) return
    clearTimeout(timeout)
    timeout = undefined
  }

  function updateStatus(value: GuestState): void {
    status = value
    if (value === 'loading') {
      timeout ??= setTimeout(() => {
        if (!attached) close()
        updateStatus('failed')
      }, 15_000)
    } else clearLoadingTimeout()
    setState(value)
  }

  function release(key: string): void {
    void Promise.resolve().then(() => bridge.release(key)).catch(() => {})
  }

  function close(): void {
    if (closed) return
    closed = true
    clearLoadingTimeout()
    bindDispatch?.()
    unsubscribe?.()
    guest?.remove()
    if (lease !== undefined) release(lease)
    lease = undefined
  }

  function startNavigation(url?: string): number {
    const request = ++navigation
    pendingUrl = url
    committedUrl = undefined
    clearLoadingTimeout()
    updateStatus('loading')
    return request
  }

  function navigate(url: string): void {
    const active = guest
    if (closed || !active) return
    const request = startNavigation(url)
    void Promise.resolve().then(() => closed || request !== navigation ? undefined : active.loadURL(url))
      .catch((error: unknown) => {
        if (closed || request !== navigation) return
        // A newer navigation may have cancelled this request. Main frame
        // events settle the current document, regardless of loadURL's result.
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ERR_ABORTED') return
        updateStatus('failed')
      })
  }

  const url = browserLink(destination)
  if (!url) {
    close()
    updateStatus('failed')
    return close
  }
  updateStatus('loading')
  bindDispatch?.(async text => {
    if (closed || status !== 'ready' || !guest?.getURL || !guest.executeJavaScript) {
      return { status: 'unavailable', message: '请等网页加载完成后重试。' }
    }
    let activeUrl: string
    try { activeUrl = guest.getURL() }
    catch { return { status: 'unavailable', message: '请等网页加载完成后重试。' } }
    if (!canDispatchWebChat(url, activeUrl)) {
      return { status: 'blocked', message: '请回到设置中的聊天网页。' }
    }
    const dispatchTimeout = 8_000
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        guest.executeJavaScript(buildWebChatDispatchScript(url, text, activeUrl, Date.now() + dispatchTimeout)),
        new Promise<undefined>(resolve => { deadline = setTimeout(() => resolve(undefined), dispatchTimeout) }),
      ]) as WebChatDispatchResult | undefined
      if (result && ['sent', 'filled', 'blocked', 'unavailable', 'uncertain', 'fill-uncertain'].includes(result.status)) return result
    } catch { /* The guest may have navigated or closed while the script was running. */ }
    finally { if (deadline) clearTimeout(deadline) }
    return unconfirmedDelivery(url)
  })
  void Promise.resolve().then(() => bridge.acquire(storageIdentity)).then(reservation => {
    if (closed) {
      release(reservation.lease)
      return
    }
    lease = reservation.lease
    const element = viewport.ownerDocument.createElement('webview')
    guest = element
    element.setAttribute('data-sidebar-browser-frame', 'webview')
    element.setAttribute('name', reservation.lease)
    element.setAttribute('partition', reservation.partition)
    element.setAttribute('allowpopups', '')
    element.setAttribute('src', 'about:blank#' + reservation.lease)
    element.style.display = 'flex'
    element.style.width = '100%'
    element.style.height = '100%'
    unsubscribe = bridge.onOpenRequested(reservation.lease, (target) => {
      const next = browserLink(target)
      if (next) navigate(next)
    })
    element.addEventListener('dom-ready', () => {
      if (closed) return
      if (attached) {
        if (committedUrl && committedUrl === pendingUrl) updateStatus('ready')
        return
      }
      attached = true
      // The blank bootstrap page is ready. Give the actual page its own deadline.
      clearLoadingTimeout()
      navigate(url)
    })
    element.addEventListener('did-fail-load', (event) => {
      if (!closed && event.isMainFrame && event.errorCode !== -3 && event.validatedURL === pendingUrl) updateStatus('failed')
    })
    element.addEventListener('did-start-navigation', (event) => {
      if (!closed && event.isMainFrame && !event.isInPlace) startNavigation(event.url)
    })
    element.addEventListener('did-redirect-navigation', (event) => {
      if (!closed && event.isMainFrame && !event.isInPlace) pendingUrl = event.url
    })
    element.addEventListener('did-navigate', (event) => {
      if (!closed && event.url === pendingUrl) committedUrl = event.url
    })
    element.addEventListener('did-navigate-in-page', (event) => {
      if (!closed && event.isMainFrame && committedUrl && committedUrl === pendingUrl) {
        committedUrl = pendingUrl = event.url
      }
    })
    element.addEventListener('render-process-gone', () => {
      if (closed) return
      close()
      updateStatus('failed')
    })
    viewport.appendChild(element)
  }).catch(() => {
    if (closed) return
    close()
    updateStatus('failed')
  })

  return close
}

export function createWebChatWorkbench(React: ReactHost, Modal?: any, sessionLabel: string | (() => string) = () => '会话',
  browserBridge?: () => BrowserBridge | undefined, localizeFeedback = (message: string) => message) {
  const h = React.createElement
  const BroadcastComposer = createBroadcastComposer(React)
  const SettingsOverlay = createSettingsOverlay(React, Modal)
  const WebChatSitesEditor = createWebChatSitesEditor(React)
  const button = (label: string, props: Record<string, unknown>, content: any = label) =>
    h('button', { type: 'button', className: css('button'), ...props }, content)
  const initialSites = readWebChatSettings().sites
  let siteUrls = new Map(initialSites.map(site => [site.id, site.url]))
  let broadcastState = readWebBroadcast(initialSites)
  const broadcastListeners = new Set<(state: WebBroadcastState) => void>()
  function updateBroadcast(change: Partial<WebBroadcastState>): void {
    broadcastState = { ...broadcastState, ...change }
    broadcastState.unsaved = !saveWebBroadcast(broadcastState)
    for (const listener of broadcastListeners) listener(broadcastState)
  }
  function updateSites(sites: readonly WebChatSite[]): void {
    const nextUrls = new Map(sites.map(site => [site.id, site.url]))
    const excluded = new Set([...broadcastState.excluded].filter(id =>
      nextUrls.has(id) && nextUrls.get(id) === siteUrls.get(id)))
    siteUrls = nextUrls
    updateBroadcast({
      excluded,
      results: new Map([...broadcastState.results].filter(([id, {url}]) => siteUrls.get(id) === url)),
      ...(broadcastState.retryRecipients && {retryRecipients: new Map([...broadcastState.retryRecipients]
        .filter(([id, url]) => siteUrls.get(id) === url))}),
    })
  }

  function WebChatPane({ site, index, visible, checked, busy, toggle, dispatches, result, browser }: {
    site: WebChatSite; index: number; visible: boolean; checked: boolean; busy: boolean;
    toggle(checked: boolean): void; dispatches: Map<string, GuestDispatch>;
    result?: WebChatDispatchResult; browser?: BrowserBridge
  }) {
    const { id, name, url } = site
    const viewport = React.useRef<GuestViewport | null>(null)
    const [attempt, setAttempt] = React.useState(0)
    const [status, setStatus] = React.useState<GuestState>('loading')
    const deliveryMessage = result?.message ? localizeFeedback(result.message) : undefined
    React.useEffect(() => {
      if (!browser || !viewport.current) return
      return mountWebChatGuest(browser, viewport.current, url, setStatus, dispatch => {
        if (dispatch) dispatches.set(id, dispatch)
        else dispatches.delete(id)
      })
    }, [browser, id, url, attempt, dispatches])

    return h('article', {
      className: css('pane'), 'aria-label': name, hidden: !visible,
      style: { order: index, display: visible ? undefined : 'none' },
    },
    h('header', { className: css('pane-header') },
      h('input', { type: 'checkbox', className: css('checkbox'), checked, disabled: busy || !browser,
        'aria-label': `选中 ${name} 作为广播对象`, onChange: (event: any) => toggle(event.currentTarget.checked) }),
      h('h2', { className: css('pane-title'), title: url }, name),
      result
        ? h('span', { className: 'dsh-web-chat__pane-status', role: 'status', title: deliveryMessage },
          resultLabels[result.status], deliveryMessage && result.status !== 'filled' && ` · ${deliveryMessage}`)
        : !getWebChatAdapter(url).autoSend && h('span', { className: 'dsh-web-chat__pane-status' }, '仅填入')),
    h('div', { className: css('conversation'), style: { minHeight: 0 } },
      (!browser || status === 'failed') && h('div', { className: css('panel'), role: 'status' },
        browser ? '网页加载失败' : '此宿主未提供内嵌浏览器',
        browser && button('重试', { onClick: () => setAttempt(value => value + 1) })),
      browser && status === 'loading' && h('div', { className: css('panel'), role: 'status' }, '正在打开网页…'),
      browser && h('div', { ref: viewport, 'data-multipane-web-guest': index,
        style: { flex: '1 1 0', minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden' } })),
    )
  }

  function WebChatWorkbench({ onBack, standalone }: { onBack(): void; standalone?: boolean }) {
    const [settings, setSettings] = React.useState(readWebChatSettings)
    const layout = PRESETS.find(preset => preset.id === settings.layout) ?? PRESETS[1]
    const [mounted, setMounted] = React.useState<ReadonlySet<string>>(() => new Set())
    const [settingsDraft, setSettingsDraft] = React.useState<WebChatSite[] | null>(null)
    const [discardSettings, setDiscardSettings] = React.useState(false)
    const [state, setBroadcastState] = React.useState(() => broadcastState)
    const {text, results, inFlight, retryRecipients} = state
    const sending = Boolean(inFlight)
    const [notice, setNotice] = React.useState('')
    const dispatches = React.useRef(new Map<string, GuestDispatch>())
    const browser = browserBridge?.()
    const backLabel = standalone ? '关闭网页对话' : typeof sessionLabel === 'function' ? sessionLabel() : sessionLabel
    const back = () => button(backLabel, { onClick: onBack, title: standalone ? backLabel : `返回 ${backLabel}` })
    const visible = settings.sites.slice(0, layout.count)
    const selected = visible.filter(site => isSelected(state, site))
    const positions = new Map(settings.sites.map((site, index) => [site.id, { site, index }]))
    const outcomes = settings.sites.flatMap(site => resultForSite(results, site) ?? [])
    const emptyTargets = !sending && text.trim() && !selected.length
    const feedback = !sending && retryRecipients && (outcomes.some(needsReview)
      ? '已保留草稿。请在网页中核对。确认没有发送后，再勾选该网页重试。'
      : outcomes.some(canRetry) && selected.length > 0 && '已保留草稿，并仅勾选需要重试的网页。')
    // Moving an attached Electron webview in the DOM detaches its guest.
    const renderOrder = new Set([...mounted, ...visible.map(site => site.id)])

    React.useEffect(() => {
      const current = settings.sites.slice(0, layout.count)
      setMounted(previous => new Set([...previous, ...current.map(site => site.id)]))
    }, [settings.sites, layout.count])
    React.useEffect(() => {
      broadcastListeners.add(setBroadcastState)
      setBroadcastState(broadcastState)
      return () => { broadcastListeners.delete(setBroadcastState) }
    }, [])

    function setRecipient(id: string, checked: boolean): void {
      if (broadcastState.inFlight) return
      if (broadcastState.retryRecipients) {
        const site = positions.get(id)?.site
        if (!site) return
        const next = new Map(broadcastState.retryRecipients)
        if (checked) next.set(id, site.url)
        else next.delete(id)
        updateBroadcast({retryRecipients: next})
        return
      }
      const excluded = new Set(broadcastState.excluded)
      if (checked) excluded.delete(id)
      else excluded.add(id)
      updateBroadcast({ excluded })
    }

    function openSettings(): void {
      setDiscardSettings(false)
      setSettingsDraft(settings.sites)
    }

    function closeSettings(): void {
      if (JSON.stringify(settingsDraft) !== JSON.stringify(settings.sites)) setDiscardSettings(true)
      else setSettingsDraft(null)
    }

    function selectLayout(id: WebChatSettings['layout']): void {
      setSettings({ ...settings, layout: id })
      try { saveWebChatSettings({ layout: id }); setNotice('') }
      catch { setNotice('当前布局已切换，未能保存。') }
    }

    async function broadcast(): Promise<void> {
      const original = broadcastState
      if (!browser || original.inFlight || !original.text.trim()) return
      const targets = visible.filter(site => isSelected(original, site))
      if (!targets.length) return
      const previous = new Map<string, WebBroadcastOutcome>(original.retryRecipients
        ? [...original.results].filter(([id, {url}]) => positions.get(id)?.site.url === url) : [])
      for (const site of targets) previous.delete(site.id)
      updateBroadcast({ text: '', inFlight: { text: original.text, targets }, results: previous })
      setNotice('')
      const completed = await Promise.all(targets.map(async (site): Promise<[string, WebBroadcastOutcome]> => {
        const dispatch = dispatches.current.get(site.id)
        let result: WebChatDispatchResult
        try {
          result = dispatch ? await dispatch(original.text) : { status: 'unavailable', message: '请等网页加载完成后重试。' }
        } catch { result = unconfirmedDelivery(site.url) }
        const outcome: WebBroadcastOutcome = { url: site.url, result }
        const results = new Map(broadcastState.results)
        results.set(site.id, outcome)
        updateBroadcast({ results })
        return [site.id, outcome]
      }))
      const results = new Map([...previous, ...completed])
      const retryable = [...results].filter(([, {result}]) => canRetry(result))
      const keepDraft = retryable.length > 0 || [...results.values()].some(({result}) => needsReview(result))
      const retryRecipients = keepDraft ? new Map(retryable.flatMap(([id, {url}]) =>
        !original.retryRecipients || original.retryRecipients.get(id) === url ? [[id, url] as const] : [])) : undefined
      updateBroadcast({ results, inFlight: undefined, retryRecipients, ...(keepDraft ? { text: original.text } : {}) })
    }

    if (!browser) return h('section', { className: 'dsh-multipane', 'aria-label': '网页对话工作台' },
      h('div', { className: css('panel') }, h('p', { role: 'status' }, '此宿主未提供内嵌浏览器'), back()))

    return h('section', { className: 'dsh-multipane', 'aria-label': '网页对话工作台' },
      h('header', { className: css('header') },
        h('div', { className: css('header-leading') },
          h('h1', { className: css('title') }, '网页对话'),
          h('div', { className: css('layout'), role: 'group', 'aria-label': '窗口布局' },
            ...MULTI_WINDOW_PRESETS.map(preset => button(`${preset.label}布局`, {
              key: preset.id, title: preset.label, 'aria-label': `${preset.label}布局`,
              'aria-pressed': preset.id === layout.id, disabled: sending,
              onClick: () => selectLayout(preset.id),
            }, layoutIcon(h, preset.id)))),
        ),
        h('div', { className: css('toolbar') },
          button('设置', { onClick: openSettings, disabled: sending }),
          back()),
      ),
      settingsDraft && h(SettingsOverlay, { onClose: closeSettings },
        h('section', { className: 'dsh-comparison__settings', 'aria-label': '网页对话设置' },
          h('header', { className: 'dsh-comparison__settings-heading' }, h('h2', null, '网页对话'),
            button('关闭设置', { 'aria-label': '关闭设置', onClick: closeSettings }, '×')),
          h(WebChatSitesEditor, { value: settingsDraft, onChange: setSettingsDraft, onCancel: closeSettings,
            discard: discardSettings ? { onDiscard: () => setSettingsDraft(null), onKeepEditing: () => setDiscardSettings(false) } : undefined,
            onSave: (saved: WebChatSettings) => {
              setSettings(saved)
              setSettingsDraft(null)
              updateSites(saved.sites)
            } }))),
      h('div', {
        className: css('grid') + ' dsh-web-chat__grid', 'data-layout': layout.id,
        style: { '--qask-columns': layout.columns, '--qask-rows': layout.rows },
      }, ...Array.from(renderOrder, id => {
        const position = positions.get(id)
        if (!position) return null
        const { site, index } = position
        return h(WebChatPane, { key: id, site, index, visible: index < layout.count, browser,
          checked: isSelected(state, site), busy: sending, toggle: (checked: boolean) => setRecipient(id, checked),
          result: resultForSite(results, site), dispatches: dispatches.current })
      }),
      ...Array.from({ length: layout.count - visible.length }, (_, index) =>
        h('article', { key: `blank-${index}`, className: css('pane'), style: { order: visible.length + index } },
          h('div', { className: css('empty') }, button('添加网站', { onClick: openSettings, disabled: sending }))))),
      h('footer', { className: css('footer') },
        notice && h('div', { className: css('alert'), role: 'status' }, notice),
        state.unsaved && h('div', { className: css('alert'), role: 'status' }, '网页广播状态未能保存，重载前请核对发送情况。'),
        (feedback || emptyTargets) && h('div', { className: css('alert'), role: 'status' },
          feedback || (visible.length ? '请勾选要发送的网页。' : '请先添加要发送的网站。')),
        !sending && (retryRecipients || results.size > 0) && button('清空草稿和状态', {
          onClick: () => updateBroadcast({text: '', results: new Map(), retryRecipients: undefined}),
        }),
        h(BroadcastComposer, {
          textOnly: true, audienceLabel: '网页', text, files: [], busy: sending, onFilesChange: () => {},
          recipients: visible.map(site => ({ id: site.id, title: site.name })),
          selectedPaneIds: selected.map(site => site.id), onSelectRecipient: setRecipient,
          sendBlocked: emptyTargets ? '没有选中的网页' : undefined,
          onTextChange: (text: string) => {
            if (!broadcastState.inFlight && text !== broadcastState.text) updateBroadcast({ text })
          },
          onSend: () => { void broadcast() },
        })),
    )
  }
  return Object.assign(WebChatWorkbench, { updateSites })
}

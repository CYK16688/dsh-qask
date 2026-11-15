import { browserLink } from './adapters.js'
import { createBroadcastComposer } from './broadcast-composer.js'
import { layoutIcon } from './layout-icons.js'
import { PRESETS, MULTI_WINDOW_PRESETS } from './layout-ui.js'
import { createSettingsOverlay } from './settings-overlay.js'
import { buildWebChatDispatchScript, canDispatchWebChat, getWebChatAdapter, type WebChatDispatchResult } from './web-chat-adapters.js'
import { createWebChatSitesEditor, readWebChatSettings, saveWebChatSettings, type WebChatSite, type WebChatSettings } from './web-chat-settings.js'

const storageIdentity = 'dsh-multipane:web-chat'
const css = (name: string) => 'dsh-multipane__' + name
type GuestState = 'loading' | 'ready' | 'failed'
type GuestDispatch = (text: string) => Promise<WebChatDispatchResult>

export interface BrowserBridge {
  acquire(workspace: string): Promise<{ lease: string; partition: string }>
  release(lease: string): Promise<void>
  onOpenRequested(lease: string, listener: (url: string) => void): () => void
}

interface GuestElement {
  style: { display: string; width: string; height: string }
  setAttribute(name: string, value: string): void
  addEventListener(name: string, listener: (event: {
    isMainFrame?: boolean; isInPlace?: boolean; errorCode?: number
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
  let navigation = 0
  let status: GuestState = 'loading'
  const timeout = setTimeout(() => {
    close()
    updateStatus('failed')
  }, 15_000)

  function updateStatus(value: GuestState): void {
    status = value
    setState(value)
  }

  function release(key: string): void {
    void Promise.resolve().then(() => bridge.release(key)).catch(() => {})
  }

  function close(): void {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    bindDispatch?.()
    unsubscribe?.()
    guest?.remove()
    if (lease !== undefined) release(lease)
    lease = undefined
  }

  function navigate(url: string): void {
    const active = guest
    if (closed || !active) return
    const request = ++navigation
    updateStatus('loading')
    void Promise.resolve().then(() => closed ? undefined : active.loadURL(url)).then(() => {
      if (!closed && request === navigation) updateStatus('ready')
    }).catch((error: unknown) => {
      if (closed || request !== navigation) return
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ERR_ABORTED') {
        updateStatus('ready')
      } else updateStatus('failed')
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
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      if (!canDispatchWebChat(url, guest.getURL())) {
        return { status: 'blocked', message: '请回到设置中的聊天网页。' }
      }
      const result = await Promise.race([
        guest.executeJavaScript(buildWebChatDispatchScript(url, text)),
        new Promise<undefined>(resolve => { deadline = setTimeout(() => resolve(undefined), 8_000) }),
      ]) as WebChatDispatchResult | undefined
      if (result && ['sent', 'filled', 'blocked', 'unavailable'].includes(result.status)) return result
    } catch { /* The guest may have navigated or closed while the script was running. */ }
    finally { if (deadline) clearTimeout(deadline) }
    return { status: 'unavailable', message: '状态未确认，请先查看网页。' }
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
    let attached = false
    element.addEventListener('dom-ready', () => {
      if (closed) return
      if (attached) {
        updateStatus('ready')
        return
      }
      attached = true
      clearTimeout(timeout)
      navigate(url)
    })
    element.addEventListener('did-fail-load', (event) => {
      if (!closed && event.isMainFrame && event.errorCode !== -3) updateStatus('failed')
    })
    element.addEventListener('did-start-navigation', (event) => {
      if (!closed && event.isMainFrame && !event.isInPlace) updateStatus('loading')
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

export function createWebChatWorkbench(React: ReactHost, Modal?: any, sessionLabel = '会话', browserBridge?: () => BrowserBridge | undefined) {
  const h = React.createElement
  const BroadcastComposer = createBroadcastComposer(React)
  const SettingsOverlay = createSettingsOverlay(React, Modal)
  const WebChatSitesEditor = createWebChatSitesEditor(React)
  const button = (label: string, props: Record<string, unknown>, content: any = label) =>
    h('button', { type: 'button', className: css('button'), ...props }, content)
  const resultLabels: Record<WebChatDispatchResult['status'], string> = {
    sent: '已触发发送', filled: '已填入，待手动发送', blocked: '未填入', unavailable: '未确认',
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
      h('input', { type: 'checkbox', className: css('checkbox'), checked, disabled: busy,
        'aria-label': `选中 ${name} 作为广播对象`, onChange: (event: any) => toggle(event.currentTarget.checked) }),
      h('h2', { className: css('pane-title'), title: url }, name),
      result
        ? h('span', { className: 'dsh-web-chat__pane-status', role: 'status', title: result.message },
          resultLabels[result.status], result.message && result.status !== 'filled' && ` · ${result.message}`)
        : !getWebChatAdapter(url).autoSend && h('span', { className: 'dsh-web-chat__pane-status' }, '仅填入')),
    h('div', { className: css('conversation'), style: { minHeight: 0 } },
      (!browser || status === 'failed') && h('div', { className: css('panel'), role: 'status' },
        browser ? '网页加载失败' : '此宿主未提供内嵌浏览器',
        browser && button('重试', { onClick: () => setAttempt(value => value + 1) }),
        h('a', { className: css('button'), href: url, target: '_blank', rel: 'noopener noreferrer' }, '在浏览器打开')),
      browser && status === 'loading' && h('div', { className: css('panel'), role: 'status' }, '正在打开网页…'),
      browser && h('div', { ref: viewport, 'data-multipane-web-guest': index,
        style: { flex: '1 1 0', minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden' } })),
    )
  }

  return function WebChatWorkbench({ onBack }: { onBack(): void }) {
    const [settings, setSettings] = React.useState(readWebChatSettings)
    const layout = PRESETS.find(preset => preset.id === settings.layout) ?? PRESETS[1]
    const [mounted, setMounted] = React.useState<ReadonlySet<string>>(() => new Set())
    const [settingsOpen, setSettingsOpen] = React.useState(false)
    const [excluded, setExcluded] = React.useState<ReadonlySet<string>>(() => new Set())
    const [text, setText] = React.useState('')
    const [results, setResults] = React.useState<Record<string, WebChatDispatchResult>>({})
    const [busy, setBusy] = React.useState(false)
    const [notice, setNotice] = React.useState('')
    const dispatches = React.useRef(new Map<string, GuestDispatch>())
    const sending = React.useRef(false)
    const live = React.useRef(true)
    const browser = browserBridge?.()
    const visible = settings.sites.slice(0, layout.count)
    const selected = visible.filter(site => !excluded.has(site.id))
    const positions = new Map(settings.sites.map((site, index) => [site.id, { site, index }]))
    // Moving an attached Electron webview in the DOM detaches its guest.
    const renderOrder = new Set([...mounted, ...visible.map(site => site.id)])

    React.useEffect(() => {
      const current = settings.sites.slice(0, layout.count)
      setMounted(previous => new Set([...previous, ...current.map(site => site.id)]))
    }, [settings.sites, layout.count])
    React.useEffect(() => { live.current = true; return () => { live.current = false } }, [])

    function setRecipient(id: string, checked: boolean): void {
      setExcluded(previous => {
        const next = new Set(previous)
        if (checked) next.delete(id)
        else next.add(id)
        return next
      })
    }

    function selectLayout(id: WebChatSettings['layout']): void {
      setSettings({ ...settings, layout: id })
      try { saveWebChatSettings({ layout: id }); setNotice('') }
      catch { setNotice('当前布局已切换，未能保存。') }
    }

    async function broadcast(): Promise<void> {
      if (sending.current || !text.trim() || !selected.length) return
      sending.current = true
      setBusy(true)
      setResults({})
      setNotice('')
      try {
        const completed = await Promise.all(selected.map(async site => {
          const dispatch = dispatches.current.get(site.id)
          const result: WebChatDispatchResult = dispatch ? await dispatch(text)
            : { status: 'unavailable', message: '此窗口暂不可用。' }
          return [site.id, result] as const
        }))
        if (!live.current) return
        setResults(Object.fromEntries(completed))
        if (completed.every(([, result]) => result.status === 'sent' || result.status === 'filled')) setText('')
      } finally {
        sending.current = false
        if (live.current) setBusy(false)
      }
    }

    return h('section', { className: 'dsh-multipane', 'aria-label': '网页对话工作台' },
      h('header', { className: css('header') },
        h('div', { className: css('header-leading') },
          h('h1', { className: css('title') }, '请外援'),
          h('div', { className: css('layout'), role: 'group', 'aria-label': '窗口布局' },
            ...MULTI_WINDOW_PRESETS.map(preset => button(preset.label + '布局', {
              key: preset.id, title: preset.label, 'aria-label': preset.label + '布局',
              'aria-pressed': preset.id === layout.id, disabled: busy,
              onClick: () => selectLayout(preset.id),
            }, layoutIcon(h, preset.id)))),
        ),
        h('div', { className: css('toolbar') },
          button('设置', { onClick: () => setSettingsOpen(true), disabled: busy }),
          button(sessionLabel, { onClick: onBack, title: '返回 ' + sessionLabel })),
      ),
      settingsOpen && h(SettingsOverlay, { onClose: () => setSettingsOpen(false) },
        h('section', { className: 'dsh-comparison__settings', 'aria-label': '网页对话设置' },
          h('header', { className: 'dsh-comparison__settings-heading' }, h('h2', null, '网页对话'),
            button('关闭设置', { 'aria-label': '关闭设置', onClick: () => setSettingsOpen(false) }, '×')),
          h(WebChatSitesEditor, { onCancel: () => setSettingsOpen(false), onSave: (saved: WebChatSettings) => {
            setSettings(saved)
            setSettingsOpen(false)
            setResults({})
          } }))),
      h('div', {
        className: css('grid') + ' dsh-web-chat__grid', 'data-layout': layout.id,
        style: { '--qask-columns': layout.columns, '--qask-rows': layout.rows },
      }, ...Array.from(renderOrder, id => {
        const position = positions.get(id)
        if (!position) return null
        const { site, index } = position
        return h(WebChatPane, { key: id, site, index, visible: index < layout.count, browser,
          checked: !excluded.has(id), busy, toggle: (checked: boolean) => setRecipient(id, checked),
          result: results[id], dispatches: dispatches.current })
      }),
      ...Array.from({ length: layout.count - visible.length }, (_, index) =>
        h('article', { key: `blank-${index}`, className: css('pane'), style: { order: visible.length + index } },
          h('div', { className: css('empty') }, button('添加网站', { onClick: () => setSettingsOpen(true), disabled: busy }))))),
      h('footer', { className: css('footer') },
        notice && h('div', { className: css('alert'), role: 'status' }, notice),
        h(BroadcastComposer, {
          textOnly: true, audienceLabel: '网页', text, files: [], busy, onFilesChange: () => {},
          recipients: visible.map(site => ({ id: site.id, title: site.name })),
          selectedPaneIds: selected.map(site => site.id), onSelectRecipient: setRecipient,
          onTextChange: setText, onSend: () => { void broadcast() },
        })),
    )
  }
}

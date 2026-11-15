/** DSH slot contributions. Use the host's React so our hooks share its renderer. */
import { createBroadcastComposer } from './broadcast-composer.js'
import { createComparisonWorkbench, type ComparisonOpenIntent } from './comparison-client.js'
import { hasWorkbenchConversation, type WorkbenchGroup } from './comparison-types.js'
import { BRAND_ICON_URL } from './brand.js'
import { createNativeConversation, NATIVE_SLOT_CHILDREN, type NativeConversationKit } from './native-conversation.js'
import { mountProjectWorkbenchSidebar } from './project-workbench-sidebar.js'
import { createSessionDeleteDialog } from './session-delete-dialog.js'
import { WORKBENCH_LABEL } from './workbench-controls.js'
import { createWebChatWorkbench } from './web-chat.js'
import { lastViewedWorkbench } from './workbench-groups.js'
import { createOrdinaryWorkbench, type HubChoice, type ReactApi } from './ordinary-workbench.js'

export { paneListOf } from './ordinary-workbench.js'

declare const require: (id: string) => ReactApi
declare const __MULTIPANE_CSS__: string
const G: any = globalThis
const API_PREFIX = '/multipane/api'
const POLL_INTERVAL_MS = 2_000
const workbenchMutationMethods = new Set([
  'comparison.start', 'comparison.standalone.open', 'comparison.restore',
  'comparison.followup.reserve', 'comparison.followup', 'comparison.workbench.rename',
  'comparison.workbench.window.add', 'comparison.workbench.window.detach', 'comparison.workbench.window.attach',
  'comparison.workbench.resize',
  'comparison.implementation.start',
])

export interface ApiError { code: string; message: string }
export type Reply = { ok: true; value: any } | { ok: false; error: ApiError }

export function parseReply(text: string, status: number): Reply {
  let payload: any
  try { payload = JSON.parse(text) } catch {}
  if (status >= 200 && status < 300 && payload?.ok === true) return { ok: true, value: payload.value }
  if (typeof payload?.error?.message === 'string') {
    return { ok: false, error: { code: String(payload.error.code ?? 'unknown'), message: payload.error.message } }
  }
  return { ok: false, error: { code: 'bad-reply', message: '接口返回异常（HTTP ' + status + '）' } }
}

async function callHost(method: string, payload: object, signal?: any): Promise<Reply> {
  try {
    const response = await G.fetch(API_PREFIX + '/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: signal ?? G.AbortSignal?.timeout(35_000),
    })
    return parseReply(await response.text(), response.status)
  } catch (error) {
    return { ok: false, error: { code: 'network', message: error instanceof Error ? error.message : String(error) } }
  }
}

interface SessionSummary {
  title?: string
  displayTitle?: string
  running?: boolean
  retainedBy?: { mainView?: number }
}
interface SessionList { ids?: string[]; byId?: Record<string, SessionSummary>; current?: string }
interface WorkbenchProps extends NativeConversationKit {
  sessionId?: string
  useSessions?: (selector: (snapshot: SessionList) => SessionList) => SessionList
}
const selectSessions = (snapshot: SessionList) => snapshot

export function sessionChoices(snapshot?: SessionList): HubChoice[] {
  const byId = snapshot?.byId ?? {}
  const ids = Array.isArray(snapshot?.ids) ? snapshot.ids : Object.keys(byId)
  return ids.filter((id) => typeof id === 'string' && id !== '').map((id) => ({
    id,
    title: byId[id]?.displayTitle || byId[id]?.title || id.slice(0, 8),
  }))
}

function activeSession(snapshot?: SessionList): string | undefined {
  if (typeof snapshot?.current === 'string' && snapshot.current !== '') return snapshot.current
  return Object.entries(snapshot?.byId ?? {}).find(([, entry]) => (entry?.retainedBy?.mainView ?? 0) > 0)?.[0]
}

function installStyles(ctx: any): void {
  if (!G.document || typeof __MULTIPANE_CSS__ !== 'string') return
  ctx.effect(() => {
    const style = G.document.createElement('style')
    style.dataset.plugin = name
    style.textContent = __MULTIPANE_CSS__
    G.document.head.appendChild(style)
    return () => style.remove()
  }, 'multipane styles')
}

export const name = 'dsh-multipane'
const PANEL_ID = 'multipane'
const TASK_PANEL_ID = 'multipane-task'
const ORDINARY_PANEL_ID = 'multipane-ordinary'
const WEB_PANEL_ID = 'multipane-web'
export const SLOT = 'main'
export const SIDEBAR_SLOT = 'sidebar.panellist'
const SESSION_MENU_SLOT = 'sidebar.workspaces.session.menu.item'
export const inject = ['slots', 'layout', 'sessions', 'fileUpload']

/** Each plugin activation has its own open state and registrations. */
export function apply(ctx: any): void {
  const React = require('react')
  const h = React.createElement
  async function pickerRequest(method: string, payload: object): Promise<any> {
    const reply = await callHost(method, payload)
    if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
    return reply.value
  }
  const NativeConversation = createNativeConversation(React, ctx.sessions, {
    directoryFor: (sessionId) => ctx.get?.('modelDirectories')?.directoryFor(sessionId),
    selectModel: (sessionId, selection) => pickerRequest('comparison.layout.model.select', { sessionId, selection }),
    readTaskModel: (sessionId) => pickerRequest('comparison.task.model.get', { sessionId }),
    selectTaskModel: (sessionId, selection) => pickerRequest('comparison.task.model.select', { sessionId, selection }),
  })
  const BroadcastComposer = createBroadcastComposer(React)
  let MarkdownText: any, Modal: any, Button: any, MenuItemButton: any
  try { ({ MarkdownText, Modal, Button, MenuItemButton } = require('@deepseek-ai/dsh-client-ui-primitives') as any) } catch { /* Older hosts keep the local fallbacks. */ }
  const WebChatWorkbench = createWebChatWorkbench(React, Modal, 'DSH 会话', () => G.dshDesktop?.browser)
  let projectWorkbenchSidebar: ReturnType<typeof mountProjectWorkbenchSidebar> | undefined
  const sessionDelete = G.document?.body && createSessionDeleteDialog(G.document, {
    preview: (sessionId) => pickerRequest('session.delete.preview', { sessionId }),
    async remove(sessionId, token) {
      const result = await pickerRequest('session.delete', { sessionId, token })
      projectWorkbenchSidebar?.refresh()
      return result
    },
  })
  if (sessionDelete) ctx.effect?.(() => () => sessionDelete.dispose(), 'multipane: session deletion dialog')
  const publishedWorkbenches = new Set<string>()
  async function requestComparison(method: string, payload: object, signal?: AbortSignal): Promise<Reply> {
    const reply = await callHost(method, payload, signal)
    if (reply.ok && workbenchMutationMethods.has(method)) projectWorkbenchSidebar?.refresh()
    if (reply.ok && method === 'comparison.get' && Array.isArray(reply.value?.routes) &&
      !publishedWorkbenches.has(reply.value.id) && hasWorkbenchConversation(reply.value)) {
      publishedWorkbenches.add(reply.value.id)
      projectWorkbenchSidebar?.refresh()
    }
    return reply
  }
  function directoryPicker(): (() => Promise<string | undefined>) | undefined {
    const desktop = G.__DSH_DIRECTORY_PICKER__
    if (typeof desktop?.pick === 'function') return async () => (await desktop.pick()) ?? undefined
    const workspace = ctx.get?.('uiWorkspace')
    if (typeof workspace?.pickDirectory === 'function') return async () => (await workspace.pickDirectory()) ?? undefined
    const remote = ctx.get?.('remote')?.directoryPicker
    if (typeof remote?.pick !== 'function') return
    return async () => {
      const picked = await remote.pick()
      if (!picked.ok) throw new Error(picked.error?.message || '无法打开目录选择器。')
      return picked.value ?? undefined
    }
  }
  const ComparisonWorkbench = createComparisonWorkbench(React, { request: requestComparison, NativeConversation, BroadcastComposer,
    MarkdownText, Modal, Button, fileUpload: ctx.fileUpload, directoryPicker,
    appendNativeDraft: (sessionId, prompt) => {
      const binding = ctx.sessions?.binding?.(sessionId)
      if (!binding) return false
      const input = ctx.get?.('conversation')?.input
      return input?.requestDraftInitialization?.(binding, { prompt, whenDraftExists: 'append' }) === 'applied'
    },
    openWorkspaceDirectory: path => openWorkspaceDirectory?.(path) ?? Promise.resolve(false),
    canReviewWorkspaceChanges,
    reviewWorkspaceChanges,
    nativeStopLabel: () => ctx.get?.('locale')?.bind('conversation')('input.stop') || '停止生成' })
  let comparison: ComparisonOpenIntent | null = null
  let openWorkspaceDirectory: ((path: string) => Promise<boolean>) | undefined
  let intentId = 0
  type StandaloneIntent = Extract<ComparisonOpenIntent, { entry: 'standalone' }>
  let standaloneIntent: StandaloneIntent | null = null
  let explicitStandaloneSelection = false
  let visibleHub = ''
  let visibleComparisonSession: string | undefined
  let visibleStandaloneSession: string | undefined
  let updateVisibility = () => {}
  const comparisonListeners = new Set<(intent: ComparisonOpenIntent | null) => void>()
  const standaloneListeners = new Set<(intent: StandaloneIntent) => void>()
  const handledNotifications = new Set<string>()
  const OrdinaryWorkspace = createOrdinaryWorkbench(React, {
    request: callHost, NativeConversation, fileUpload: ctx.fileUpload,
    onHubVisible(hub) {
      visibleHub = hub
      updateVisibility()
    },
  })
  installStyles(ctx)

  function setComparison(intent: ComparisonOpenIntent | null): void {
    comparison = intent
    visibleComparisonSession = undefined
    updateVisibility()
    for (const listener of comparisonListeners) listener(intent)
  }

  function setVisibleComparisonSession(key: number, sessionId?: string): void {
    if (standaloneIntent?.key === key) visibleStandaloneSession = sessionId
    else if (comparison?.key === key) visibleComparisonSession = sessionId
    else return
    updateVisibility()
  }

  function setStandalone(intent: StandaloneIntent): void {
    standaloneIntent = intent
    visibleStandaloneSession = undefined
    for (const listener of standaloneListeners) listener(intent)
    updateVisibility()
  }

  function selectStandalonePanel(): void {
    explicitStandaloneSelection = true
    try { ctx.layout.selectPanel(PANEL_ID) }
    finally { explicitStandaloneSelection = false }
  }

  function openStandalone(cwd: string, fresh = false): void {
    setStandalone({ entry: 'standalone', cwd, fresh, nativeWorkbench: true, key: ++intentId })
    selectStandalonePanel()
  }

  function openComparison(sourceSessionId: string, runId?: string, continueRoute = false): void {
    if (!sourceSessionId) return
    if (runId) {
      handledNotifications.add(runId)
      projectWorkbenchSidebar?.refresh()
    }
    setComparison({ entry: 'task', sourceSessionId, runId, continueRoute, nativeWorkbench: true, key: ++intentId })
    ctx.layout.selectPanel(TASK_PANEL_ID)
  }

  function openWorkbenchGroup(group: WorkbenchGroup): void {
    if (group.entry === 'task') {
      openComparison(group.sourceSessionId, group.id)
      return
    }
    setStandalone({ entry: 'standalone', cwd: group.sourceCwd, runId: group.id, nativeWorkbench: true, key: ++intentId })
    selectStandalonePanel()
  }

  function openNativeSession(sessionId: string): boolean {
    const workspace = ctx.get?.('uiWorkspace')
    if (!sessionId || typeof workspace?.openSession !== 'function') return false
    try {
      workspace.openSession(sessionId)
      return true
    } catch {
      return false
    }
  }

  function canReviewWorkspaceChanges(): boolean {
    const sidebar = ctx.get?.('sidebarRight')
    return typeof sidebar?.openResource === 'function' && typeof sidebar?.mounted?.subscribe === 'function' &&
      Boolean(ctx.get?.('sidebarRightTabs')?.get?.('forge-changes'))
  }

  function reviewWorkspaceChanges(sessionId: string): boolean {
    if (!canReviewWorkspaceChanges()) return false
    const sidebar = ctx.get('sidebarRight')
    let release: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => { release?.(); clearTimeout(timer) }
    const open = () => {
      if (sidebar.mounted.getSnapshot() !== sessionId) return
      stop()
      try { sidebar.openResource(`dsh-resource://forge-changes/${encodeURIComponent(sessionId)}/local`) }
      catch { /* The native session remains open if its review tab is unavailable. */ }
    }
    release = sidebar.mounted.subscribe(() => queueMicrotask(open))
    timer = setTimeout(stop, 3_000)
    if (!openNativeSession(sessionId)) { stop(); return false }
    open()
    return true
  }

  function SessionWorkbenchMenu({ sessionId, useMenuOpenState }: {
    sessionId: string
    useMenuOpenState(): [boolean, (open: boolean) => void]
  }): any {
    const [open, setOpen] = useMenuOpenState()
    const [target, setTarget] = React.useState<{ sessionId: string; group: WorkbenchGroup } | undefined>(undefined)
    React.useEffect(() => {
      if (!open || !sessionId) return
      const controller = new G.AbortController()
      void callHost('comparison.workbenches', { sessionId, includePending: true }, controller.signal).then(reply => {
        if (controller.signal.aborted || !reply.ok || !Array.isArray(reply.value)) return
        const groups = (reply.value as WorkbenchGroup[]).filter(group => group.members?.some(
          member => member.sessionId === sessionId && !member.unavailable))
        const group = groups.find(group => group.pendingPreparation)
          ?? groups.find(group => lastViewedWorkbench(group.sourceCwd) === group.id) ?? groups[0]
        setTarget(group ? { sessionId, group } : undefined)
      })
      return () => controller.abort()
    }, [open, sessionId])
    if (!open || target?.sessionId !== sessionId) return null
    const openGroup = () => {
      setOpen(false)
      openWorkbenchGroup(target.group)
    }
    const label = target.group.pendingPreparation ? '继续准备请外援' : '打开所属工作台'
    return MenuItemButton ? h(MenuItemButton, { separatorBefore: true, onSelect: openGroup }, label)
      : h('button', { type: 'button', role: 'menuitem', className: 'dsh-multipane__button', onClick: openGroup }, label)
  }

  function SessionDeleteMenu({ sessionId, useMenuOpenState }: {
    sessionId: string
    useMenuOpenState(): [boolean, (open: boolean) => void]
  }): any {
    const [open, setOpen] = useMenuOpenState()
    if (!open || !sessionId || !sessionDelete) return null
    const remove = () => {
      setOpen(false)
      sessionDelete.open(sessionId)
    }
    return MenuItemButton ? h(MenuItemButton, { separatorBefore: true, onSelect: remove }, '永久删除')
      : h('button', { type: 'button', role: 'menuitem', className: 'dsh-multipane__button', onClick: remove }, '永久删除')
  }

  ctx.inject?.(['commandUi'], (scope: any) => {
    const commandUi = scope.get('commandUi')
    scope.effect(() => commandUi.register({
      name: 'solution-compare', label: () => WORKBENCH_LABEL,
      available: (session: any) => Boolean(session?.sessionId),
      ui: { kind: 'action', run: (session: any) => openComparison(session?.sessionId) },
    }), 'multipane: solution comparison action')
  })
  ctx.inject?.(['remote', 'remote.session'], (scope: any) => {
    scope.effect(() => {
      openWorkspaceDirectory = async path => {
        try {
          const result = await scope.remote.session.openWorkspacePath({ path }, G.AbortSignal.timeout(10_000))
          return result?.ok === true && result.value?.opened === true
        } catch { return false }
      }
      return () => { openWorkspaceDirectory = undefined }
    }, 'multipane: open workspace path')
  })
  ctx.inject?.(['contextMenus'], (scope: any) => {
    const menus = scope.get('contextMenus')
    scope.effect(() => menus.register({
      id: 'multipane.workspace.assist', target: 'workspace', order: 85,
      resolve: ({ path }: { path?: string }) => path ? [{
        id: 'assist', label: WORKBENCH_LABEL, run: () => openStandalone(path),
      }] : [],
    }), 'multipane: workspace assist action')
  })

  const panelInfo = ctx.layout?.panelInfo
  const sessionList = ctx.sessions?.list
  if (G.document?.body && typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const workspaceList = (ctx.get?.('workspaces') ?? ctx.workspaces)?.list
      const sidebar = mountProjectWorkbenchSidebar({
        async loadGroups(signal) {
          const reply = await callHost('comparison.workbenches', {}, signal)
          if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
          if (!Array.isArray(reply.value)) throw new Error('无法读取工作台列表。')
          return reply.value as WorkbenchGroup[]
        },
        openGroup: openWorkbenchGroup,
        openSession: openNativeSession,
        canOpenSession: () => typeof ctx.get?.('uiWorkspace')?.openSession === 'function',
        openSessionMenu(sessionId, displayTitle, point) {
          const menus = ctx.get?.('contextMenus')
          if (typeof menus?.open !== 'function') return false
          menus.open({ kind: 'session', value: { sessionId, displayTitle } }, point)
          return true
        },
        pinnedSessionIds: () => workspaceList?.getSnapshot()?.pinnedSessionIds,
        sessionPresentation(sessionId) {
          const summary = sessionList?.getSnapshot()?.byId?.[sessionId]
          return summary && { title: summary.displayTitle || summary.title, running: summary.running }
        },
        deleteSession: sessionDelete ? (sessionId) => sessionDelete.open(sessionId) : undefined,
        async renameGroup(runId, title) {
          const reply = await requestComparison('comparison.workbench.rename', { runId, title })
          if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
          if (reply.value?.id !== runId) throw new Error('宿主返回了不同的工作台。')
          return reply.value as WorkbenchGroup
        },
        workspacePath: (id) => {
          const items = workspaceList?.getSnapshot()?.items
          return Array.isArray(items) ? items.find(item => item.workspaceId === id)?.path : undefined
        },
      })
      projectWorkbenchSidebar = sidebar
      const refresh = () => sidebar.refresh()
      const unsubscribeSessions = sessionList?.subscribe?.(refresh)
      const unsubscribeWorkspaces = workspaceList?.subscribe?.(refresh)
      return () => {
        unsubscribeSessions?.()
        unsubscribeWorkspaces?.()
        sidebar.dispose()
        if (projectWorkbenchSidebar === sidebar) projectWorkbenchSidebar = undefined
      }
    }, 'multipane: project workbench rows')
  }
  if (panelInfo?.subscribe && typeof ctx.effect === 'function') {
    ctx.effect(() => {
      let previousPanel = panelInfo.getSnapshot().activePanelId
      return panelInfo.subscribe(() => {
        const panel = panelInfo.getSnapshot().activePanelId
        if (panel === PANEL_ID && previousPanel !== PANEL_ID && !explicitStandaloneSelection) {
          setStandalone({ entry: 'standalone', nativeWorkbench: true, key: ++intentId,
            contextSessionId: activeSession(sessionList?.getSnapshot()) })
        }
        previousPanel = panel
        if (comparison && panel !== TASK_PANEL_ID) setComparison(null)
        updateVisibility()
      })
    }, 'multipane: panel selection')
  }

  // Only open an automatic comparison while its source is still visible.
  if (panelInfo?.getSnapshot && sessionList?.getSnapshot && typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const controller = new G.AbortController()
      const cursors = new Map<string, string>()
      let polling = false
      let visible: string | undefined
      let visibleSince = Date.now()
      let visibilityVersion = 0
      function visibleSource(): string | undefined {
        if (G.document?.visibilityState === 'hidden') return undefined
        const panel = panelInfo.getSnapshot().activePanelId
        if (panel === null) return activeSession(sessionList.getSnapshot())
        if (panel === TASK_PANEL_ID) return visibleComparisonSession
        if (panel === PANEL_ID) return visibleStandaloneSession
        if (panel === ORDINARY_PANEL_ID) return visibleHub
      }
      function trackVisibility(): void {
        const source = visibleSource()
        if (source === visible) return
        visible = source
        visibleSince = Date.now()
        visibilityVersion++
      }
      updateVisibility = trackVisibility
      const unsubscribeSessions = sessionList.subscribe?.(trackVisibility)
      G.document?.addEventListener('visibilitychange', trackVisibility)
      trackVisibility()
      async function poll(): Promise<void> {
        if (polling) return
        trackVisibility()
        const sourceSessionId = visible
        if (!sourceSessionId) return
        const since = visibleSince
        const version = visibilityVersion
        const panel = panelInfo.getSnapshot().activePanelId
        const priorIntent = comparison
        polling = true
        try {
          const signal = G.AbortSignal?.any
            ? G.AbortSignal.any([controller.signal, G.AbortSignal.timeout(10_000)]) : controller.signal
          const reply = await callHost('comparison.notifications', { sourceSessionId, since: cursors.get(sourceSessionId) }, signal)
          if (!reply.ok || signal.aborted) return
          const notice = reply.value?.run
          // The source composer can still restore its panel while the tool turn ends.
          // Keep polling the same ID until the host has a closed source boundary or an actionable error.
          if (notice && !notice.gitSetupRequired && (notice.phase === 'waiting_source' ||
            (notice.phase !== 'needs_attention' && notice.phase !== 'cancelled' && !Number.isSafeInteger(notice.sourceAtSeq)))) return
          if (typeof reply.value?.cursor === 'string') cursors.set(sourceSessionId, reply.value.cursor)
          if (visibleSource() !== sourceSessionId || visibilityVersion !== version
            || panelInfo.getSnapshot().activePanelId !== panel || comparison !== priorIntent) return
          if (notice?.sourceSessionId === sourceSessionId && notice.phase !== 'cancelled' && typeof notice.id === 'string'
            && Date.parse(notice.createdAt) >= since
            && !handledNotifications.has(notice.id)) openComparison(sourceSessionId, notice.id)
        } finally { polling = false }
      }
      const timer = G.setInterval(poll, POLL_INTERVAL_MS)
      return () => {
        controller.abort()
        G.clearInterval(timer)
        unsubscribeSessions?.()
        G.document?.removeEventListener('visibilitychange', trackVisibility)
        updateVisibility = () => {}
      }
    }, 'multipane: comparison notifications')
  }

  function SidebarGlyph({ size = 16 }: { size?: number }): any {
    return h('img', { src: BRAND_ICON_URL, alt: '', 'aria-hidden': true, width: size, height: size,
      draggable: false, style: { display: 'block', flexShrink: 0 } })
  }

  function Workbench(props: WorkbenchProps): any {
    const [intent, setIntent] = React.useState(() => standaloneIntent ?? {
      entry: 'standalone' as const, nativeWorkbench: true as const, key: ++intentId,
      contextSessionId: activeSession(sessionList?.getSnapshot()) ?? props.sessionId,
    })
    React.useEffect(() => {
      if (standaloneIntent) setIntent(standaloneIntent)
      else standaloneIntent = intent
      standaloneListeners.add(setIntent)
      return () => { standaloneListeners.delete(setIntent) }
    }, [])
    return h(ComparisonWorkbench, {
      key: intent.key, intent,
      SessionProvider: props.SessionProvider, renderFactorySlot: props.renderFactorySlot,
      onOpen: openComparison, onVisibleSession: setVisibleComparisonSession,
      onOpenGroup: openWorkbenchGroup, onOpenSession: openNativeSession,
      onStandalone: (cwd: string) => openStandalone(cwd, true),
      onStandaloneRun: (runId: string) => {
        if (standaloneIntent?.key === intent.key) standaloneIntent = { ...standaloneIntent, runId: runId || undefined }
      },
      onOrdinary: () => ctx.layout.selectPanel(ORDINARY_PANEL_ID),
      onWeb: () => ctx.layout.selectPanel(WEB_PANEL_ID),
      onExit: () => ctx.layout.selectPanel(null),
    })
  }

  function WebEntry(): any {
    return h(WebChatWorkbench, { onBack: selectStandalonePanel })
  }

  function OrdinaryEntry(props: WorkbenchProps): any {
    const entry = { ...props, onBack: selectStandalonePanel, onComparison: openComparison,
      onExit: () => ctx.layout.selectPanel(null) }
    return typeof props.useSessions === 'function'
      ? h(OrdinaryFromSessions, entry)
      : h(OrdinaryWorkspace, { ...entry, active: props.sessionId, choices: [] })
  }

  function OrdinaryFromSessions(props: WorkbenchProps & { onBack(): void } & Required<Pick<WorkbenchProps, 'useSessions'>>): any {
    const sessions = props.useSessions(selectSessions)
    return h(OrdinaryWorkspace, { ...props, active: props.sessionId || activeSession(sessions), choices: sessionChoices(sessions) })
  }

  function TaskWorkbench(props: WorkbenchProps): any {
    const [intent, setIntent] = React.useState(comparison)
    React.useEffect(() => {
      comparisonListeners.add(setIntent)
      setIntent(comparison)
      return () => { comparisonListeners.delete(setIntent) }
    }, [])
    if (!intent?.sourceSessionId) return null
    return typeof props.useSessions === 'function'
      ? h(TaskWorkbenchFromSessions, { ...props, intent })
      : h(TaskComparison, { ...props, intent })
  }

  function TaskWorkbenchFromSessions(props: WorkbenchProps & { intent: ComparisonOpenIntent } & Required<Pick<WorkbenchProps, 'useSessions'>>): any {
    const sessions = props.useSessions(selectSessions)
    const source = props.intent.sourceSessionId ? sessions?.byId?.[props.intent.sourceSessionId] : undefined
    return h(TaskComparison, { ...props, sourceTitle: source?.displayTitle || source?.title })
  }

  function TaskComparison({ intent, sourceTitle, SessionProvider, renderFactorySlot }: NativeConversationKit & {
    intent: ComparisonOpenIntent; sourceTitle?: string
  }): any {
    return h(ComparisonWorkbench, {
      key: intent.key, intent, SessionProvider, renderFactorySlot,
      onOpen: openComparison,
      onOpenGroup: openWorkbenchGroup, onOpenSession: openNativeSession,
      onWeb: () => ctx.layout.selectPanel(WEB_PANEL_ID),
      onStandalone: (cwd: string) => openStandalone(cwd, true),
      onVisibleSession: setVisibleComparisonSession,
      sourceTitle,
      onExit: () => {
        setComparison(null)
        ctx.layout.selectPanel(null)
        if (intent.sourceSessionId) ctx.get?.('uiWorkspace')?.openSession?.(intent.sourceSessionId)
      },
    })
  }

  for (const [key, component] of [[PANEL_ID, Workbench], [TASK_PANEL_ID, TaskWorkbench], [ORDINARY_PANEL_ID, OrdinaryEntry]] as const) {
    ctx.slots.inject(SLOT, () => ctx.slots.register({
      name: SLOT, key, children: { [key + '.session-anchor']: NATIVE_SLOT_CHILDREN['multipane.session-anchor'] },
    }, component))
  }
  ctx.slots.inject(SLOT, () => ctx.slots.register({ name: SLOT, key: WEB_PANEL_ID }, WebEntry))
  ctx.slots.inject(SIDEBAR_SLOT, () => ctx.slots.register({
    name: SIDEBAR_SLOT, id: PANEL_ID, order: 30, label: () => WORKBENCH_LABEL,
  }, SidebarGlyph))
  ctx.slots.inject(SESSION_MENU_SLOT, () => ctx.slots.register({
    name: SESSION_MENU_SLOT, id: 'multipane.open-workbench', order: 550,
  }, SessionWorkbenchMenu))
  ctx.slots.inject(SESSION_MENU_SLOT, () => ctx.slots.register({
    name: SESSION_MENU_SLOT, id: 'multipane.delete-session', order: 900,
  }, SessionDeleteMenu))
}

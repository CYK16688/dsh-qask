/** DSH slot contributions. Use the host's React so our hooks share its renderer. */
import { BRAND_NAME } from '../../workbench-core/src/brand.js'
import { setPlatformName } from '../../workbench-core/src/platform.js'
import { clearWorkbenchLocalState, type ReactHost } from '../../workbench-ui/src/comparison-client-helpers.js'
import { subscribeToForeground } from '../../workbench-ui/src/foreground.js'
import { createBroadcastComposer } from './broadcast-composer.js'
import { createBroadcastSuggestions } from './broadcast-suggestions.js'
import { createBroadcastVoiceInput } from './broadcast-voice.js'
import { createComparisonWorkbench, type ComparisonOpenIntent, type ComparisonWebReturnView, type PaneMenuAction, type ToolsMenuAction } from './comparison-client.js'
import { hasWorkbenchConversation, type WorkbenchGroup } from './comparison-types.js'
import { BRAND_ICON_URL } from './brand.js'
import { createNativeConversation, NATIVE_SLOT_CHILDREN, type NativeConversationKit } from './native-conversation.js'
import { createNativeConversationDrafts } from './native-conversation-drafts.js'
import { createNativeSidebarLink } from './native-sidebar-link.js'
import { createNativeWorkspaceClient, installNativeWorkbenchInput, nativeSidebarLinkOpening } from './native-workbench-client.js'
import { mountProjectWorkbenchSidebar, type PendingSessionInteraction } from './project-workbench-sidebar.js'
import { createSessionDeleteDialog } from './session-delete-dialog.js'
import { createWebChatWorkbench, type BrowserBridge } from './web-chat.js'
import { parseLocalizedReply, setWorkbenchLanguage, translateDiagnostic, translateMessage } from './locale.js'
import { dshWorkbenchAdoption } from './workbench-adoption.js'
import { lastViewedWorkbench, WORKBENCHES_CHANGED_EVENT, type OpenWorkbenchGroupMenu, type WorkbenchGroupMenuActions } from './workbench-groups.js'

declare const require: (id: string) => ReactHost
declare const __MULTIPANE_CSS__: string
const G: any = globalThis
const API_PREFIX = '/multipane/api'
const ACTIVE_NOTIFICATION_REFRESH_MS = 2_000
const IDLE_NOTIFICATION_REFRESH_MS = 10_000
const UNKNOWN_NOTIFICATION_GRACE_MS = 60_000
const workbenchMutationMethods = new Set([
  'comparison.start', 'comparison.standalone.open', 'comparison.restore',
  'comparison.forget', 'comparison.dismiss', 'comparison.dismiss.cleanup',
  'comparison.followup.reserve', 'comparison.followup', 'comparison.round.prepare', 'comparison.workbench.rename',
  'comparison.workbench.window.detach', 'comparison.workbench.window.attach',
  'comparison.workbench.resize', 'comparison.workbench.close',
  'comparison.cleanup.delete', 'comparison.cleanup.project.delete',
  'comparison.cleanup.purge', 'comparison.cleanup.project.purge',
  'comparison.worktree.set', 'comparison.worktree.branch', 'comparison.worktree.cancel', 'comparison.worktree.resume',
  'comparison.task.adoption.recovery.resolve',
  'comparison.implementation.prepare',
  'comparison.git.merge.continue',
  'comparison.git.integration.continue',
  'comparison.git.integration.cleanup',
  'comparison.git.integration.alternatives.cleanup',
  'comparison.adoption.cleanup.apply',
])
const worktreeRemovalMethods = new Set([
  'comparison.dismiss.preview', 'comparison.dismiss.cleanup',
  'comparison.cleanup.project.delete.preview', 'comparison.cleanup.project.delete',
  'comparison.cleanup.delete.preview', 'comparison.cleanup.delete',
  'comparison.cleanup.project.purge', 'comparison.cleanup.purge',
  'comparison.selection.cleanup.preview', 'comparison.select',
  'comparison.adoption.cleanup.preview', 'comparison.adoption.cleanup.apply',
  'comparison.task.adoption.preview', 'comparison.task.adoption.confirm', 'comparison.task.adoption.recovery.resolve',
  'comparison.workbench.window.detach', 'comparison.workbench.resize.preview', 'comparison.workbench.resize',
  'comparison.git.integration.cleanup',
  'comparison.git.integration.alternatives.preview', 'comparison.git.integration.alternatives.cleanup',
])

export interface ApiError { code: string; message: string }
export type Reply = { ok: true; value: any } | { ok: false; error: ApiError }

export function parseReply(text: string, status: number): Reply {
  let payload: any
  try { payload = parseLocalizedReply(text) } catch {}
  if (status >= 200 && status < 300 && payload?.ok === true) return { ok: true, value: payload.value }
  if (typeof payload?.error?.message === 'string') {
    return { ok: false, error: { code: String(payload.error.code ?? 'unknown'), message: payload.error.message } }
  }
  return { ok: false, error: { code: 'bad-reply', message: translateMessage('接口返回异常（HTTP {0}）', status) } }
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
    return { ok: false, error: { code: 'network', message: translateDiagnostic(error instanceof Error ? error.message : String(error)) } }
  }
}

interface SessionSummary {
  title?: string
  displayTitle?: string
  updatedAt?: string | number
  blank?: boolean
  running?: boolean
  retainedBy?: { mainView?: number }
}
interface SessionList {
  byId?: Record<string, SessionSummary>
  projectionsBySession?: Record<string, { values: { subagentCatalog?: readonly { id: string }[] } }>
}
interface NativeSessionSelectionStore {
  getSnapshot(): { sessionId?: string }
  subscribe(listener: () => void): () => void
}
interface SessionStatusStore {
  getSnapshot(): ReadonlyMap<string, {
    running?: boolean
    completionUnread: boolean
    pendingInteraction?: { kind: PendingSessionInteraction }
  }>
  subscribe(listener: () => void): () => void
}
interface WorkbenchProps extends NativeConversationKit {
  sessionId?: string
  useSessions?: (selector: (snapshot: SessionList) => SessionList) => SessionList
}
const selectSessions = (snapshot: SessionList) => snapshot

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
const WEB_PANEL_ID = 'multipane-web'
export const SLOT = 'main'
export const SIDEBAR_SLOT = 'sidebar.panellist'
const SESSION_MENU_SLOT = 'sidebar.workspaces.session.menu.item'
const WORKBENCH_MENU_TARGET = 'qask.workbench'
const PANE_MENU_TARGET = 'qask.window'
const TOOLS_MENU_TARGET = 'qask.tools'
export const inject = ['slots', 'layout', 'sessions', 'fileUpload', 'workspaces']

/** Each plugin activation has its own open state and registrations. */
export function apply(ctx: any): void {
  setPlatformName('DSH')
  const locale = ctx.get?.('locale')
  const activeLanguage = () => locale?.getSnapshot?.()?.active
  setWorkbenchLanguage(activeLanguage)
  const React = require('react')
  const h = React.createElement
  function useWorkbenchLanguage(): void {
    const [, setLanguage] = React.useState(activeLanguage)
    React.useEffect(() => locale?.subscribe?.(() => setLanguage(activeLanguage())), [locale])
  }
  async function pickerRequest(method: string, payload: object, signal?: AbortSignal): Promise<any> {
    const reply = await callHost(method, payload, signal)
    if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
    return reply.value
  }
  const opensWebInSidebar = () => nativeSidebarLinkOpening(ctx)
  const nativeLinks = createNativeSidebarLink(ctx, selectSessionForSidebar)
  const { submittingSessionIds, ...nativeDraftActions } = createNativeConversationDrafts(ctx)
  const NativeConversation = createNativeConversation(React, ctx.sessions, {
    directoryFor: (sessionId) => ctx.get?.('modelDirectories')?.directoryFor(sessionId),
    selectModel: (sessionId, selection) => pickerRequest('comparison.layout.model.select', { sessionId, selection }),
    readTaskModel: (sessionId, signal) => pickerRequest('comparison.task.model.get', { sessionId }, signal),
    selectTaskModel: (sessionId, selection) => pickerRequest('comparison.task.model.select', { sessionId, selection }),
  }, { opensWebInSidebar, select: selectSessionForSidebar, afterSelection: nativeLinks.afterSelection }, nativeDraftActions.preserveNativeDraft)
  let primitives: any = {}
  try { primitives = require('@deepseek-ai/dsh-client-ui-primitives') } catch { /* Older hosts keep the local fallbacks. */ }
  const { MarkdownText, MarkdownDelegateProvider, Modal, Button, MenuItemButton } = primitives
  // Result cards render Markdown outside the host ChatView, so they need the same
  // delegate provider the native conversation uses for HTTP(S) links.
  function openExternalLink(value: string): void {
    let url: URL
    try { url = new URL(value) } catch { return }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    const sidebar = ctx.get?.('sidebarRight')
    const tabs = ctx.get?.('sidebarRightTabs')
    if (opensWebInSidebar() && tabs?.get?.('browser') !== undefined && typeof sidebar?.openTab === 'function') {
      try { sidebar.openTab('browser', { params: { url: url.href } }); return } catch { /* Fall through to the host browser. */ }
    }
    G.open?.(url.href, '_blank', 'noopener,noreferrer')
  }
  const ResultMarkdownText = MarkdownText
    ? (props: any) => MarkdownDelegateProvider
      ? h(MarkdownDelegateProvider, { openExternalLink }, h(MarkdownText, props))
      : h(MarkdownText, props)
    : undefined
  async function prepareNativeWorktree(sessionId: string, signal: AbortSignal): Promise<boolean> {
    const reply = await callHost('native.worktree.prepare', {sessionId}, signal)
    return reply.ok && reply.value?.restored === true
  }
  const catalogs = installNativeWorkbenchInput(ctx, prepareNativeWorktree, primitives.rankByName)
  const BroadcastVoiceInput = createBroadcastVoiceInput(React, ctx.slots, locale)
  const BroadcastComposer = createBroadcastComposer(React, createBroadcastSuggestions(catalogs, primitives), BroadcastVoiceInput)
  function webBrowser(): BrowserBridge | undefined {
    const browser = G.dshDesktop?.browser
    if (typeof browser?.acquire === 'function' && typeof browser.release === 'function' &&
        typeof browser.onOpenRequested === 'function') return browser
  }
  const WebChatWorkbench = createWebChatWorkbench(React, Modal, () => 'DSH 会话', webBrowser, translateDiagnostic)
  let projectWorkbenchSidebar: ReturnType<typeof mountProjectWorkbenchSidebar> | undefined
  let workbenchCompletionForeground: ReturnType<typeof subscribeToForeground> | undefined
  let sessionStatus: SessionStatusStore | undefined
  const viewedWorkbenchCompletions = new Set<string>()
  let workbenchMenu: { group: WorkbenchGroup; actions?: WorkbenchGroupMenuActions } | undefined
  // Only offer the host trigger once its menu contribution is actually registered;
  // the factory hides unhooked targets, which would silently drop the overflow menu.
  let nativeToolsMenu = false
  const sessionDelete = G.document?.body && createSessionDeleteDialog(G.document, {
    session: {
      preview: (sessionId) => pickerRequest('native.session.delete.preview', { sessionId }),
      async remove(sessionId, token) {
        const result = await pickerRequest('native.session.delete', { sessionId, token })
        projectWorkbenchSidebar?.refresh()
        return result
      },
    },
    group: {
      preview: (runId) => pickerRequest('comparison.workbench.delete.preview', { runId }),
      async remove(runId, token) {
        const result = await pickerRequest('comparison.workbench.delete', { runId, token })
        if (result.status === 'removed') {
          clearWorkbenchLocalState(runId)
          nativeDraftActions.clearRoundDrafts?.(runId)
          closeDeletedWorkbench(runId)
        }
        projectWorkbenchSidebar?.refresh()
        return result
      },
    },
    async dissolve(runId) {
      const result = await pickerRequest('comparison.workbench.dissolve', { runId })
      if (result?.dissolved !== true) throw new Error('宿主未确认解散组合。')
      closeDeletedWorkbench(runId)
      G.dispatchEvent?.(new G.Event(WORKBENCHES_CHANGED_EVENT))
    },
  })
  if (sessionDelete) ctx.effect?.(() => () => sessionDelete.dispose(), 'multipane: session deletion dialog')

  const { canOpenSession, openNativeSession, ...nativeWorkspaceActions } = createNativeWorkspaceClient(ctx)
  const publishedWorkbenches = new Set<string>()
  async function requestComparison(method: string, payload: object, signal?: AbortSignal): Promise<Reply> {
    const admittingSessionIds = worktreeRemovalMethods.has(method) ? submittingSessionIds() : []
    const reply = await callHost(method, admittingSessionIds.length ? {...payload, admittingSessionIds} : payload, signal)
    if (reply.ok && workbenchMutationMethods.has(method)) projectWorkbenchSidebar?.refresh()
    if (reply.ok && method === 'comparison.get' && Array.isArray(reply.value?.routes) &&
      !publishedWorkbenches.has(reply.value.id) && hasWorkbenchConversation(reply.value)) {
      publishedWorkbenches.add(reply.value.id)
      projectWorkbenchSidebar?.refresh()
    }
    return reply
  }
  const ComparisonWorkbench = createComparisonWorkbench(React, { request: requestComparison, NativeConversation, BroadcastComposer,
    localizeLabel: translateMessage,
    requireWorkbenchWorktrees: true, workbenchArchiving: true, directWorktreeCleanupOnly: true, explicitWorkbenchActions: true,
    keepOtherWindowsOnAdoption: true,
    adoption: { ...dshWorkbenchAdoption, reviewBeforeAdoption: true },
    openSessionMenu, canOpenGroupMenu, openGroupMenu, openPaneMenu, dissolveGroup: sessionDelete ? openDissolveGroup : undefined,
    onWorkbenchArchived: notifyWorkbenchArchived,
    MarkdownText: ResultMarkdownText, Modal, Button, fileUpload: ctx.fileUpload, ...nativeDraftActions, ...nativeWorkspaceActions })
  let workbenchIntent: ComparisonOpenIntent | undefined
  let intentId = 0
  let webReturn: ComparisonOpenIntent | undefined
  let webPreviousPanel: string | null = null
  let explicitWorkbenchSelection = false
  let releaseNativeMain: (() => void) | undefined
  let nativeMainOrigin: string | undefined
  let stopNavigationWatch: (() => void) | undefined
  let internalNativeNavigation = false
  let visibleWorkbenchSession: string | undefined
  const visibleRuns = new Map<number, string>()
  let updateVisibility = () => {}
  const workbenchListeners = new Set<(intent: ComparisonOpenIntent | undefined) => void>()
  const handledNotifications = new Set<string>()
  installStyles(ctx)

  function activeSession(fallback?: string, trustPersisted = false): string | undefined {
    try {
      const selection: NativeSessionSelectionStore | undefined = ctx.get?.('uiWorkspace')?.selection
      const sessions = ctx.sessions
      const byId: SessionList['byId'] = sessions?.list?.getSnapshot()?.byId
      if (typeof selection?.getSnapshot === 'function') {
        // DSH retains the new view before publishing selection and releasing the old one.
        const {sessionId} = selection.getSnapshot() ?? {}
        if (!sessionId) return
        const retention = sessions?.retainInfo?.(sessionId)?.getSnapshot()?.retainedBy ?? byId?.[sessionId]?.retainedBy
        if ((retention?.mainView ?? 0) > 0) return sessionId
        // The persisted selection can be published before the view retains it at
        // startup. Only the origin capture may trust it, and only while the
        // conversation truly owns the main panel; visibility keeps requiring a
        // mounted view so polling never targets an unretained session.
        return trustPersisted && !releaseNativeMain && ctx.layout?.panelInfo?.getSnapshot?.()?.activePanelId === null
          ? sessionId : undefined
      }
      const retained = Object.entries(byId ?? {}).filter(([, row]) => (row?.retainedBy?.mainView ?? 0) > 0)
      return retained.length === 1 ? retained[0][0] : fallback
    } catch {
      // A private host field or a mid-teardown service must not break open/close.
      return fallback
    }
  }

  function setWorkbenchIntent(intent?: ComparisonOpenIntent): void {
    if (workbenchIntent === intent) return
    nativeLinks.cancel()
    workbenchIntent = intent
    visibleWorkbenchSession = undefined
    for (const listener of workbenchListeners) listener(intent)
    updateVisibility()
    projectWorkbenchSidebar?.refreshSessionPresentation()
  }

  // The stock sidebar is available only beside the `conversation` main cell.
  // Keep one root-scoped Workbench there so selecting a child never remounts its panes.
  function isWorkbenchVisible(panel = ctx.layout.panelInfo?.getSnapshot()?.activePanelId): boolean {
    return panel === PANEL_ID || (panel === null && Boolean(releaseNativeMain))
  }

  function releaseNativeWorkbench(): string | undefined {
    stopNavigationWatch?.()
    stopNavigationWatch = undefined
    const release = releaseNativeMain
    releaseNativeMain = undefined
    const origin = nativeMainOrigin
    nativeMainOrigin = undefined
    nativeLinks.cancel()
    release?.()
    return origin
  }

  function watchNativeNavigation(): void {
    stopNavigationWatch?.()
    const signal: AbortSignal = ctx.layout.beginNavigation()
    const onNavigation = () => {
      if (internalNativeNavigation) return
      // Native navigation can move to the same Session without changing panelInfo.
      const release = releaseNativeMain
      queueMicrotask(() => {
        if (releaseNativeMain !== release || stopNavigationWatch !== stop) return
        releaseNativeWorkbench()
        setWorkbenchIntent()
      })
    }
    const stop = () => signal.removeEventListener('abort', onNavigation)
    stopNavigationWatch = stop
    signal.addEventListener('abort', onNavigation, { once: true })
  }

  function selectSessionForSidebar(sessionId: string): boolean {
    if (!releaseNativeMain || !isWorkbenchVisible()) return false
    if (ctx.get?.('sidebarRight')?.mounted?.getSnapshot() === sessionId) return true
    internalNativeNavigation = true
    try {
      const opened = openNativeSession(sessionId)
      watchNativeNavigation()
      return opened
    }
    finally {
      internalNativeNavigation = false
    }
  }

  function mountNativeWorkbench(): boolean {
    if (releaseNativeMain) return true
    const sidebar = ctx.get?.('sidebarRight')
    if (typeof ctx.layout?.beginNavigation !== 'function' || !ctx.layout.panelInfo?.getSnapshot ||
        !sidebar?.mounted || !canOpenSession() ||
        typeof ctx.slots?.entriesOfSlot !== 'function') return false
    const priority = -100
    const origin = activeSession(undefined, true)
    let release: (() => void) | undefined
    try {
      release = ctx.slots.inject(SLOT, () => ctx.slots.register({ name: SLOT, key: 'conversation', priority,
        children: { 'multipane.native-session-anchor': { kind: 'single', scope: 'session' } },
      }, Workbench))
      const entry = ctx.slots.entriesOfSlot(SLOT).find((candidate: any) => candidate.options?.key === 'conversation')
      if (typeof release !== 'function' || entry?.options?.priority !== priority) { release?.(); return false }
    } catch { release?.(); return false }
    releaseNativeMain = release
    nativeMainOrigin = origin
    return true
  }

  function setVisibleComparisonSession(key: number, sessionId?: string): void {
    if (workbenchIntent?.key !== key) return
    visibleWorkbenchSession = sessionId
    updateVisibility()
    refreshWorkbenchCompletionStatus()
  }

  function refreshWorkbenchCompletionStatus(): void {
    const statuses = sessionStatus?.getSnapshot()
    for (const id of viewedWorkbenchCompletions) {
      if (!statuses?.get(id)?.completionUnread) viewedWorkbenchCompletions.delete(id)
    }
    // Embedded panes do not have the host's mainView retention. Acknowledge
    // only the current completion when its conversation is being viewed here.
    if (visibleWorkbenchSession && isWorkbenchVisible() &&
        workbenchCompletionForeground?.isActive() && statuses?.get(visibleWorkbenchSession)?.completionUnread) {
      viewedWorkbenchCompletions.add(visibleWorkbenchSession)
    }
    projectWorkbenchSidebar?.refreshSessionPresentation()
  }

  function setVisibleRun(key: number, runId?: string): void {
    if (runId) visibleRuns.set(key, runId)
    else visibleRuns.delete(key)
    if (workbenchIntent?.key === key) projectWorkbenchSidebar?.refreshSessionPresentation()
  }

  function closeNativeWorkbench(restoreOrigin = true): void {
    const origin = releaseNativeWorkbench()
    ctx.layout.selectPanel(null)
    if (workbenchIntent) setWorkbenchIntent()
    if (restoreOrigin && origin && origin !== activeSession(undefined, true)) openNativeSession(origin)
  }

  function exitTaskWorkbench(sourceSessionId: string): void {
    closeNativeWorkbench(false)
    openNativeSession(sourceSessionId)
  }

  function closeDeletedWorkbench(runId: string): void {
    const intent = isWorkbenchVisible() ? workbenchIntent : undefined
    if (!intent || visibleRuns.get(intent.key) !== runId) return
    if (intent.entry === 'task') exitTaskWorkbench(intent.sourceSessionId)
    else closeNativeWorkbench()
  }

  function defaultWorkbenchIntent(contextSessionId?: string): ComparisonOpenIntent {
    return { entry: 'standalone', nativeWorkbench: true, key: ++intentId,
      contextSessionId: activeSession(contextSessionId, true) }
  }

  function openNativeWorkbench(intent: ComparisonOpenIntent): void {
    setWorkbenchIntent(intent)
    explicitWorkbenchSelection = true
    try {
      if (mountNativeWorkbench()) {
        if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null) ctx.layout.selectPanel(null)
        watchNativeNavigation()
      } else ctx.layout.selectPanel(PANEL_ID)
    }
    finally { explicitWorkbenchSelection = false }
    refreshWorkbenchCompletionStatus()
  }

  function openStandalone(cwd: string, fresh = false): void {
    openNativeWorkbench({ entry: 'standalone', cwd, fresh, nativeWorkbench: true, key: ++intentId })
  }

  function openWeb(intent: ComparisonOpenIntent, runId: string, view: ComparisonWebReturnView): void {
    if (!webBrowser()) return
    webReturn = { ...intent, runId: runId || undefined, continueRoute: undefined, webReturnView: view }
    ctx.layout.selectPanel(WEB_PANEL_ID)
  }

  function backFromWeb(): void {
    const origin = webReturn
    const previousPanel = webPreviousPanel
    webReturn = undefined
    if (origin) openNativeWorkbench({ ...origin, key: ++intentId })
    else ctx.layout.selectPanel(previousPanel)
  }

  function openComparison(sourceSessionId: string, runId?: string, continueRoute = false, freshLaunch?: true, focusRouteId?: string): void {
    if (!sourceSessionId) return
    if (runId) {
      handledNotifications.add(runId)
      projectWorkbenchSidebar?.refresh()
    }
    openNativeWorkbench({ entry: 'task', sourceSessionId, runId, continueRoute, freshLaunch, focusRouteId, nativeWorkbench: true, key: ++intentId })
  }

  function openWorkbenchGroup(group: WorkbenchGroup): void {
    if (group.entry === 'task') {
      openComparison(group.sourceSessionId, group.id)
      return
    }
    openNativeWorkbench({ entry: 'standalone', cwd: group.sourceCwd, runId: group.id, nativeWorkbench: true, key: ++intentId })
  }

  function openSessionMenu(sessionId: string, displayTitle: string, point: { x: number; y: number }): boolean {
    const menus = ctx.get?.('contextMenus')
    if (typeof menus?.open !== 'function') return false
    menus.open({ kind: 'session', value: { sessionId, displayTitle } }, point)
    return true
  }

  function canOpenGroupMenu(): boolean {
    const menus = ctx.get?.('contextMenus')
    return typeof menus?.open === 'function' && typeof menus?.register === 'function'
  }

  function openGroupMenu(...[group, point, actions]: Parameters<OpenWorkbenchGroupMenu>): boolean {
    if (!canOpenGroupMenu()) return false
    workbenchMenu = { group, actions }
    ctx.get('contextMenus').open({ kind: WORKBENCH_MENU_TARGET, value: { runId: group.id, displayTitle: group.title } }, point)
    return true
  }

  function openPaneMenu(actions: PaneMenuAction[], point: { x: number; y: number }): boolean {
    if (!actions.length || !canOpenGroupMenu()) return false
    ctx.get('contextMenus').open({ kind: PANE_MENU_TARGET, value: { actions } }, point)
    return true
  }

  function openDissolveGroup(group: WorkbenchGroup): void {
    if (!group.deletionPending) sessionDelete?.open(group.id, 'dissolve', group.title)
  }

  function notifyWorkbenchArchived(group: WorkbenchGroup, archivedAt: string): void {
    ctx.get?.('contextMenus')?.notify?.(`已归档「${group.title}」`, true, {
      label: '撤销',
      failureLabel: '无法撤销归档，请从工作台列表恢复。',
      async run() {
        const result = await pickerRequest('comparison.workbench.unarchive', { runId: group.id, archivedAt })
        if (result?.id !== group.id || result.archivedAt !== undefined) throw new Error('宿主未确认恢复工作台。')
        G.dispatchEvent?.(new G.Event(WORKBENCHES_CHANGED_EVENT))
      },
    })
  }

  function SessionWorkbenchMenu({ sessionId, useMenuOpenState }: {
    sessionId: string
    useMenuOpenState(): [boolean, (open: boolean) => void]
  }): any {
    const [open, setOpen] = useMenuOpenState()
    const [target, setTarget] = React.useState<{ sessionId: string; group: WorkbenchGroup } | undefined>(undefined)
    React.useEffect(() => {
      setTarget(undefined)
      if (!open || !sessionId) return
      const controller = new G.AbortController()
      void callHost('comparison.workbenches', { sessionId, includePending: true }, controller.signal).then(reply => {
        if (controller.signal.aborted || !reply.ok || !Array.isArray(reply.value)) return
        const groups = (reply.value as WorkbenchGroup[]).filter(group => !group.deletionPending && group.members?.some(
          member => member.sessionId === sessionId && !member.archived && !member.unavailable))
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
      name: 'solution-compare', label: () => translateMessage(BRAND_NAME),
      available: (session: any) => Boolean(session?.sessionId),
      ui: { kind: 'action', run: (session: any) => openComparison(session?.sessionId) },
    }), 'multipane: solution comparison action')
  })
  ctx.inject?.(['contextMenus'], (scope: any) => {
    const menus = scope.get('contextMenus')
    scope.effect(() => {
      const dispose = menus.register({
        id: 'multipane.tools', target: TOOLS_MENU_TARGET, order: 100,
        resolve: ({ actions }: { actions: ToolsMenuAction[] }) => actions.map((action, index) => ({ id: String(index), label: action.label,
          run: action.run, disabled: action.disabled })),
      })
      nativeToolsMenu = true
      return () => { nativeToolsMenu = false; dispose?.() }
    }, 'multipane: workbench tools menu')
    scope.effect(() => menus.register({
      id: 'multipane.window.actions', target: PANE_MENU_TARGET, order: 100,
      resolve: ({ actions }: { actions: PaneMenuAction[] }) => actions.map((action, index) => ({ id: String(index), ...action })),
    }), 'multipane: window actions')
    scope.effect(() => menus.register({
      id: 'multipane.workspace.assist', target: 'workspace', order: 85,
      resolve: ({ path }: { path?: string }) => [
        ...(path ? [{id: 'assist', label: translateMessage(BRAND_NAME), run: () => openStandalone(path)}] : []),
        ...(webBrowser() ? [{id: 'web', label: translateMessage('网页对话'), run: () => ctx.layout.selectPanel(WEB_PANEL_ID)}] : []),
        ...(path ? [{id: 'cleanup', label: '清理工作树', run: () => {
          openNativeWorkbench({entry: 'standalone', cwd: path, nativeWorkbench: true, cleanupOnly: true, key: ++intentId})
        }}] : []),
      ],
    }), 'multipane: workspace assist action')
    scope.effect(() => {
      const unregister = menus.register({
        id: 'multipane.workbench.actions', target: WORKBENCH_MENU_TARGET, order: 100,
        resolve: ({ runId }: { runId: string }) => {
          const sidebar = projectWorkbenchSidebar
          const entry = workbenchMenu?.group.id === runId ? workbenchMenu : undefined
          const group = entry?.group ?? sidebar?.group(runId)
          if (!group) return []
          const rename = entry?.actions?.rename ?? (!group.archivedAt && sidebar ? () => sidebar.rename(runId) : undefined)
          const changeArchive = entry?.actions?.setArchived
          const actions = group.deletionPending ? [] : [
            ...(rename ? [{ id: 'rename', label: '重命名', icon: { key: 'workspace.rename' }, run: rename }] : []),
            ...(changeArchive || (!group.archivedAt && sidebar) ? [{
              id: group.archivedAt ? 'unarchive' : 'archive', label: group.archivedAt ? '恢复' : '归档', icon: { key: 'workspace.archive' },
              failureLabel: group.archivedAt ? '无法恢复组合会话，请重试。' : '无法归档组合会话，请重试。', run: async () => {
                try {
                  if (changeArchive) await changeArchive(!group.archivedAt)
                  else await sidebar?.archive(runId)
                }
                catch (error) {
                  if (!(error instanceof Error) || !menus.notify) throw error
                  menus.notify(error.message)
                }
              },
            }] : []),
            ...(sessionDelete ? [{
              id: 'dissolve', label: '解散组合，保留会话', separatorBefore: true, run: () => openDissolveGroup(group),
            }] : []),
          ]
          return sessionDelete ? [...actions, {
            id: 'delete', label: '永久删除组合会话', danger: true, separatorBefore: actions.length > 0,
            run: () => sessionDelete.open(runId, 'group'),
          }] : actions
        },
      })
      projectWorkbenchSidebar?.refresh()
      return () => {
        unregister()
        projectWorkbenchSidebar?.refresh()
      }
    }, 'multipane: workbench actions')
  })

  const panelInfo = ctx.layout?.panelInfo
  const sessionList = ctx.sessions?.list
  if (typeof ctx.effect === 'function') {
    ctx.inject?.(['uiWorkspace'], (scope: any) => {
      scope.effect(() => {
        const selection: NativeSessionSelectionStore | undefined = scope.get('uiWorkspace')?.selection
        function onSelection(): void {
          updateVisibility()
          projectWorkbenchSidebar?.refreshSessionPresentation()
        }
        const unsubscribe = selection?.subscribe?.(onSelection)
        onSelection()
        return unsubscribe
      }, 'multipane: native session selection')
    })
    ctx.inject?.(['uiSession'], (scope: any) => {
      scope.effect(() => {
        function onSessionStatus(): void {
          updateVisibility()
          refreshWorkbenchCompletionStatus()
        }
        sessionStatus = scope.get('uiSession')?.sessionStatus
        const unsubscribe = sessionStatus?.subscribe(onSessionStatus)
        onSessionStatus()
        return () => {
          unsubscribe?.()
          sessionStatus = undefined
          onSessionStatus()
        }
      }, 'multipane: sidebar session status')
    })
  }
  if (G.document?.body && typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const workspaceList = ctx.get?.('workspaces')?.list
      const sidebar = mountProjectWorkbenchSidebar({
        async loadGroups(signal) {
          const reply = await callHost('comparison.workbenches', { archiveFilter: 'all' }, signal)
          if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
          if (!Array.isArray(reply.value)) throw new Error('无法读取工作台列表。')
          return reply.value as WorkbenchGroup[]
        },
        openGroup: openWorkbenchGroup,
        openSession: openNativeSession,
        canOpenSession,
        openSessionMenu,
        canOpenSessionMenu: () => typeof ctx.get?.('contextMenus')?.open === 'function',
        canOpenGroupMenu,
        openGroupMenu,
        dissolveGroup: sessionDelete ? openDissolveGroup : undefined,
        pinnedSessionIds: () => workspaceList?.getSnapshot()?.pinnedSessionIds,
        relativeTime: typeof primitives.relativeTime === 'function' ? primitives.relativeTime : undefined,
        translateTime: locale?.bind?.('workspace'),
        language: activeLanguage,
        activeRunId() {
          if (isWorkbenchVisible() && workbenchIntent) {
            return visibleRuns.get(workbenchIntent.key)
          }
        },
        activeSessionId: () => !isWorkbenchVisible() && panelInfo?.getSnapshot()?.activePanelId === null
          ? activeSession() : undefined,
        sessionPresentation(sessionId) {
          const list: SessionList | undefined = sessionList?.getSnapshot()
          const statuses = sessionStatus?.getSnapshot()
          const summary = list?.byId?.[sessionId]
          const status = statuses?.get(sessionId)
          const subagents = list?.projectionsBySession?.[sessionId]?.values?.subagentCatalog ?? []
          return {
            title: summary?.displayTitle || summary?.title,
            updatedAt: summary?.blank ? undefined : summary?.updatedAt,
            running: status?.running ?? summary?.running,
            completionUnread: status?.completionUnread && !viewedWorkbenchCompletions.has(sessionId),
            pendingInteraction: status?.pendingInteraction?.kind,
            runningSubagentIds: subagents.filter(child => statuses?.get(child.id)?.running ?? list?.byId?.[child.id]?.running)
              .map(child => child.id),
          }
        },
        deleteSession: sessionDelete ? (sessionId) => sessionDelete.open(sessionId) : undefined,
        deleteGroup: sessionDelete ? (runId) => sessionDelete.open(runId, 'group') : undefined,
        async archiveGroup(runId) {
          const result = await pickerRequest('comparison.workbench.archive', { runId })
          if (result?.id !== runId || typeof result.archivedAt !== 'string' || !result.archivedAt) {
            throw new Error('宿主未确认组合会话归档。')
          }
          G.dispatchEvent?.(new G.Event(WORKBENCHES_CHANGED_EVENT))
          const group = sidebar.group(runId)
          if (group) notifyWorkbenchArchived(group, result.archivedAt)
          return { archivedAt: result.archivedAt }
        },
        reportArchiveFailure: message => ctx.get?.('contextMenus')?.notify?.(message),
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
      G.addEventListener?.(WORKBENCHES_CHANGED_EVENT, refresh)
      const foreground = subscribeToForeground(refreshWorkbenchCompletionStatus)
      workbenchCompletionForeground = foreground
      const sessionStructure = () => new Map(Object.entries((sessionList?.getSnapshot() as SessionList | undefined)?.byId ?? {})
        .map(([id, session]) => [id, { blank: session.blank, title: session.displayTitle || session.title }]))
      let sessions = sessionStructure()
      const unsubscribeSessions = sessionList?.subscribe?.(() => {
        sidebar.refreshSessionPresentation()
        const next = sessionStructure()
        const changed = next.size !== sessions.size || [...next].some(([id, session]) => {
          const before = sessions.get(id)
          return !before || before.blank !== session.blank || before.title !== session.title
        })
        sessions = next
        if (changed) refresh()
      })
      const unsubscribeLanguage = locale?.subscribe?.(sidebar.refreshSessionPresentation)
      const workspaceStructure = () => {
        const snapshot = workspaceList?.getSnapshot()
        return {
          archived: new Set<string>(snapshot?.archivedSessionIds),
          paths: new Map<string, string>(Array.isArray(snapshot?.items)
            ? snapshot.items.map(({workspaceId, path}: {workspaceId: string; path: string}) => [workspaceId, path]) : []),
        }
      }
      let workspaces = workspaceStructure()
      const unsubscribeWorkspaces = workspaceList?.subscribe?.(() => {
        sidebar.refreshSessionPresentation()
        const next = workspaceStructure()
        const changed = next.archived.size !== workspaces.archived.size || [...next.archived].some(id => !workspaces.archived.has(id)) ||
          next.paths.size !== workspaces.paths.size || [...next.paths].some(([id, path]) => workspaces.paths.get(id) !== path)
        workspaces = next
        if (changed) G.dispatchEvent?.(new G.Event(WORKBENCHES_CHANGED_EVENT))
      })
      return () => {
        G.removeEventListener?.(WORKBENCHES_CHANGED_EVENT, refresh)
        foreground.dispose()
        if (workbenchCompletionForeground === foreground) workbenchCompletionForeground = undefined
        unsubscribeSessions?.()
        unsubscribeLanguage?.()
        unsubscribeWorkspaces?.()
        sidebar.dispose()
        if (projectWorkbenchSidebar === sidebar) projectWorkbenchSidebar = undefined
      }
    }, 'multipane: project workbench rows')
  }
  if (panelInfo?.subscribe && typeof ctx.effect === 'function') {
    ctx.effect(() => {
      let previousPanel = panelInfo.getSnapshot().activePanelId
      const unsubscribe = panelInfo.subscribe(() => {
        const panel = panelInfo.getSnapshot().activePanelId
        const previous = previousPanel
        previousPanel = panel
        if (panel === WEB_PANEL_ID && previous !== WEB_PANEL_ID) {
          if (!webReturn && (previous === PANEL_ID || (previous === null && releaseNativeMain))) webReturn = workbenchIntent
          webPreviousPanel = previous
        } else if (previous === WEB_PANEL_ID && panel !== WEB_PANEL_ID) {
          webReturn = undefined
          webPreviousPanel = null
        }
        if (panel === PANEL_ID && previous !== PANEL_ID && !explicitWorkbenchSelection) {
          openNativeWorkbench(releaseNativeMain && workbenchIntent ? workbenchIntent : defaultWorkbenchIntent())
        } else if (panel !== null && panel !== PANEL_ID && releaseNativeMain) {
          releaseNativeWorkbench()
          setWorkbenchIntent()
        } else if (previous === PANEL_ID && panel !== PANEL_ID && !releaseNativeMain) setWorkbenchIntent()
        updateVisibility()
        refreshWorkbenchCompletionStatus()
      })
      return () => { unsubscribe(); releaseNativeWorkbench() }
    }, 'multipane: panel selection')
  }

  // Only open an automatic comparison while its source is still visible.
  if (panelInfo?.getSnapshot && sessionList?.getSnapshot && typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const controller = new G.AbortController()
      const cursors = new Map<string, string>()
      let activeRead: AbortController | undefined
      let activeReadSource: string | undefined
      let openingNotice: { source: string; runId: string } | undefined
      let requested = false
      let requestedSource: string | undefined
      let wakeScheduled = false
      let visible: string | undefined
      let visibleSince = Date.now()
      let visibilityVersion = 0
      let waitingForSource = false
      let observation = new Map<string, { running?: boolean; completionUnread?: boolean }>()
      let unknownSince: number | undefined
      let unknownTimer: ReturnType<typeof setTimeout> | undefined
      let interval: ReturnType<typeof setInterval> | undefined
      let intervalDelay: number | undefined

      function visibleSource(): string | undefined {
        if (G.document?.visibilityState === 'hidden') return undefined
        const panel = panelInfo.getSnapshot().activePanelId
        if (isWorkbenchVisible(panel)) return visibleWorkbenchSession
        if (panel === null) return activeSession()
      }

      function schedulePoll(): void {
        const inForeground = Boolean(visible) && foreground.isActive()
        const statuses = [...observation.values()]
        const active = waitingForSource || statuses.some(status => status.running === true)
        const now = Date.now()
        const unknown = !active && statuses.some(status => status.running === undefined)
        unknownSince = unknown ? unknownSince ?? now : undefined
        const remainingGrace = unknownSince === undefined ? 0 : UNKNOWN_NOTIFICATION_GRACE_MS - (now - unknownSince)
        if (inForeground && remainingGrace > 0) {
          unknownTimer ??= G.setTimeout(() => {
            unknownTimer = undefined
            schedulePoll()
          }, remainingGrace)
        } else if (unknownTimer !== undefined) {
          G.clearTimeout(unknownTimer)
          unknownTimer = undefined
        }
        const fast = active || remainingGrace > 0
        const delay = inForeground ? fast ? ACTIVE_NOTIFICATION_REFRESH_MS : IDLE_NOTIFICATION_REFRESH_MS : undefined
        if (delay === intervalDelay) return
        G.clearInterval(interval)
        interval = delay === undefined ? undefined : G.setInterval(pollNotifications, delay)
        intervalDelay = delay
      }

      function trackVisibility(): boolean {
        const source = visibleSource()
        const sameSource = source === visible
        const followsNotice = !sameSource && openingNotice && openingNotice.source === source &&
          isWorkbenchVisible() && workbenchIntent?.runId === openingNotice.runId
        if (!sameSource && source) openingNotice = undefined
        if (!sameSource) {
          visible = source
          visibleSince = Date.now()
          visibilityVersion++
          waitingForSource = false
          unknownSince = undefined
          G.clearTimeout(unknownTimer)
          unknownTimer = undefined
          requested = false
          requestedSource = undefined
          activeRead?.abort()
          activeReadSource = undefined
        }
        const previous = observation
        observation = new Map()
        if (source) {
          const list: SessionList = sessionList.getSnapshot()
          const statuses = sessionStatus?.getSnapshot()
          const children = list.projectionsBySession?.[source]?.values?.subagentCatalog ?? []
          for (const id of [source, ...children.map(child => child.id)]) {
            const status = statuses?.get(id)
            const running = status?.running ?? list.byId?.[id]?.running
            observation.set(id, {
              running: running === false && id === source && nativeDraftActions.readNativeDraft(id) === 'busy' ? true : running,
              completionUnread: status?.completionUnread,
            })
          }
        }
        schedulePoll()
        return (!sameSource && !followsNotice) || [...observation].some(([id, status]) => {
          const before = previous.get(id)
          return Boolean(before && ((before.running === true && status.running === false) ||
            (!before.completionUnread && status.completionUnread)))
        })
      }

      function requestPoll(queueAfterRead = false): void {
        if (!visible || !foreground.isActive() || controller.signal.aborted) return
        if (!queueAfterRead && activeRead && activeReadSource === visible) return
        requested = true
        requestedSource = visible
        if (wakeScheduled || activeRead) return
        wakeScheduled = true
        void Promise.resolve().then(() => {
          wakeScheduled = false
          if (!requested) return
          if (requestedSource !== visible) {
            requested = false
            requestedSource = undefined
            return
          }
          return pollNotifications()
        })
      }

      async function pollNotifications(): Promise<void> {
        if (activeRead || !foreground.isActive() || controller.signal.aborted) return
        trackVisibility()
        const sourceSessionId = visible
        if (!sourceSessionId) return
        requested = false
        requestedSource = undefined
        const since = visibleSince
        const version = visibilityVersion
        const panel = panelInfo.getSnapshot().activePanelId
        const priorIntentKey = workbenchIntent?.key
        const read = new G.AbortController()
        activeRead = read
        activeReadSource = sourceSessionId
        try {
          const signal = G.AbortSignal?.any
            ? G.AbortSignal.any([read.signal, G.AbortSignal.timeout(10_000)]) : read.signal
          const reply = await callHost('comparison.notifications', { sourceSessionId, since: cursors.get(sourceSessionId), summaryOnly: true }, signal)
          const stillVisible = foreground.isActive() && visibleSource() === sourceSessionId && visibilityVersion === version &&
            panelInfo.getSnapshot().activePanelId === panel && workbenchIntent?.key === priorIntentKey
          if (!reply.ok || signal.aborted || !stillVisible) return
          const notice = reply.value?.run
          const canOpen = notice?.sourceSessionId === sourceSessionId && notice.phase !== 'cancelled' &&
            typeof notice.id === 'string' && Date.parse(notice.createdAt) >= since && !handledNotifications.has(notice.id)
          // The source composer can still restore its panel while the tool turn ends.
          // Wait for the source boundary unless there is already a choice or error the user can act on.
          const waitsForBoundary = notice && !notice.gitSetupRequired && (notice.phase === 'waiting_source' ||
            (notice.phase !== 'waiting_layout' && notice.phase !== 'needs_attention' && notice.phase !== 'cancelled'
              && !Number.isSafeInteger(notice.sourceAtSeq)))
          waitingForSource = Boolean(canOpen && waitsForBoundary)
          schedulePoll()
          if (waitsForBoundary) return
          if (typeof reply.value?.cursor === 'string') cursors.set(sourceSessionId, reply.value.cursor)
          if (canOpen) {
            // The source can briefly disappear as this same conversation mounts in the workbench.
            openingNotice = { source: sourceSessionId, runId: notice.id }
            openComparison(sourceSessionId, notice.id, false, true)
          }
        } finally {
          activeRead = undefined
          activeReadSource = undefined
          if (requested) requestPoll()
        }
      }

      const foreground = subscribeToForeground(() => {
        requestPoll(trackVisibility())
      }, () => {
        visibilityVersion++
        openingNotice = undefined
        requested = false
        requestedSource = undefined
        activeRead?.abort()
        activeReadSource = undefined
        trackVisibility()
      })
      updateVisibility = () => { if (trackVisibility()) requestPoll(true) }
      const unsubscribeSessions = sessionList.subscribe?.(updateVisibility)
      trackVisibility()
      void pollNotifications()
      return () => {
        controller.abort()
        activeRead?.abort()
        G.clearTimeout(unknownTimer)
        G.clearInterval(interval)
        unsubscribeSessions?.()
        foreground.dispose()
        updateVisibility = () => {}
      }
    }, 'multipane: comparison notifications')
  }

  function SidebarGlyph({ size = 16 }: { size?: number }): any {
    return h('img', { src: BRAND_ICON_URL, alt: '', 'aria-hidden': true, width: size, height: size,
      draggable: false, style: { display: 'block', flexShrink: 0 } })
  }

  function Workbench(props: WorkbenchProps): any {
    useWorkbenchLanguage()
    const [intent, setIntent] = React.useState<ComparisonOpenIntent | undefined>(() => workbenchIntent ?? defaultWorkbenchIntent(props.sessionId))
    React.useEffect(() => {
      if (workbenchIntent) setIntent(workbenchIntent)
      else workbenchIntent = intent
      workbenchListeners.add(setIntent)
      return () => { workbenchListeners.delete(setIntent) }
    }, [])
    if (!intent) return null
    if (intent.entry === 'task' && typeof props.useSessions === 'function') {
      return h(TaskWorkbenchFromSessions, { ...props, intent })
    }
    return renderWorkbench(props, intent)
  }

  function TaskWorkbenchFromSessions(props: WorkbenchProps & { intent: Extract<ComparisonOpenIntent, { entry: 'task' }> }
    & Required<Pick<WorkbenchProps, 'useSessions'>>): any {
    const source = props.useSessions(selectSessions)?.byId?.[props.intent.sourceSessionId]
    return renderWorkbench(props, props.intent, source?.displayTitle || source?.title)
  }

  function renderWorkbench(props: NativeConversationKit, intent: ComparisonOpenIntent, sourceTitle?: string): any {
    return h(ComparisonWorkbench, {
      key: intent.key, intent,
      nativeLinkSidebar: Boolean(releaseNativeMain),
      SessionProvider: props.SessionProvider, renderFactorySlot: props.renderFactorySlot,
      renderToolsTrigger: (actions: ToolsMenuAction[], label: string, fallback: any) => {
        if (!nativeToolsMenu) return undefined
        return props.renderFactorySlot?.('contextMenu.button', {
          target: { kind: TOOLS_MENU_TARGET, value: { actions } }, label, size: 'sm' }, { fallback })
      },
      onOpen: openComparison, onVisibleSession: setVisibleComparisonSession, onVisibleRun: setVisibleRun,
      onOpenGroup: openWorkbenchGroup, onOpenSession: openNativeSession,
      onStandalone: (cwd: string) => openStandalone(cwd, true),
      sourceTitle,
      onStandaloneRun: (runId: string) => {
        if (workbenchIntent?.entry === 'standalone' && workbenchIntent.key === intent.key) {
          workbenchIntent = { ...workbenchIntent, runId: runId || undefined }
        }
      },
      onWeb: webBrowser() ? (runId: string, view: ComparisonWebReturnView) => openWeb(intent, runId, view) : undefined,
      onWebSitesSaved: WebChatWorkbench.updateSites,
      onExit: () => intent.entry === 'task' ? exitTaskWorkbench(intent.sourceSessionId) : closeNativeWorkbench(),
    })
  }

  function WebEntry(): any {
    useWorkbenchLanguage()
    return h(WebChatWorkbench, { onBack: backFromWeb, standalone: !webReturn })
  }

  ctx.slots.inject(SLOT, () => ctx.slots.register({
    name: SLOT, key: PANEL_ID, children: NATIVE_SLOT_CHILDREN,
  }, Workbench))
  ctx.slots.inject(SLOT, () => ctx.slots.register({ name: SLOT, key: WEB_PANEL_ID }, WebEntry))
  ctx.slots.inject(SIDEBAR_SLOT, () => ctx.slots.register({
    name: SIDEBAR_SLOT, id: PANEL_ID, order: 30, label: () => translateMessage(BRAND_NAME),
  }, SidebarGlyph))
  ctx.slots.inject(SESSION_MENU_SLOT, () => ctx.slots.register({
    name: SESSION_MENU_SLOT, id: 'multipane.open-workbench', order: 550,
  }, SessionWorkbenchMenu))
  ctx.slots.inject(SESSION_MENU_SLOT, () => ctx.slots.register({
    name: SESSION_MENU_SLOT, id: 'multipane.delete-session', order: 900,
  }, SessionDeleteMenu))
}

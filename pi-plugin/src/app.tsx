import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBroadcastComposer } from '../../workbench-ui/src/broadcast-composer.js'
import { createComparisonWorkbench, type ComparisonOpenIntent } from '../../workbench-ui/src/comparison-client.js'
import { createSessionDeleteDialog } from '../../workbench-ui/src/session-delete-dialog.js'
import { WORKBENCHES_CHANGED_EVENT } from '../../workbench-ui/src/workbench-groups.js'
import type { ComparisonProject, WorkbenchGroup } from '../../workbench-core/src/comparison-types.js'
import { setPlatformName } from '../../workbench-core/src/platform.js'
import { subscribeToForeground } from '../../workbench-ui/src/foreground.js'
import { core, fileUpload, request, value, READ_TIMEOUT_MS, readSignal, pollWhileVisible } from './api.js'
import { nativeConflictResolution } from './conflict-resolution.js'
import { NativeConversation } from './conversation.js'
import { appendNativeDraft, captureRoundDrafts, discardNativeDraft, preserveNativeDraft, readNativeDraft, restoreRoundDrafts } from './conversation-drafts.js'
import { piWorkbenchAdoption } from './workbench-adoption.js'
import { Approvals } from './approvals.js'
import { installPiBrowserStorage } from './browser-storage-client.js'
import { PiProjectSidebar, refreshWorkbenchLists, sessionTitle, type PiSessionRow } from './project-sidebar.js'
import { createPiBroadcastSuggestions } from './broadcast-catalogs.js'
import { PiWorkspaceChanges } from './workspace-changes.js'
import { applyPiTheme, readPiTheme, type PiAppearance } from './theme.js'

const projectWindow = (globalThis as typeof globalThis & {
  webkit?: { messageHandlers?: { qaskProject?: { postMessage(action: 'pickDirectory'): Promise<string | null> } } }
}).webkit?.messageHandlers?.qaskProject
setPlatformName('Pi')
const BroadcastComposer = createBroadcastComposer(React, createPiBroadcastSuggestions(value))
const query = new URLSearchParams(location.search)
document.documentElement.lang = query.get('lang') || 'zh-CN'
const fallbackTheme = readPiTheme(query)
function updateAppearance(appearance: PiAppearance | null) {
  const root = document.documentElement
  const theme = appearance ?? fallbackTheme
  applyPiTheme(root.style, theme)
  if (theme.scheme) root.dataset.piScheme = theme.scheme
  else delete root.dataset.piScheme
}
const initialTheme = document.querySelector<HTMLMetaElement>('meta[name="qask-appearance"]')?.content
updateAppearance(initialTheme ? JSON.parse(decodeURIComponent(initialTheme)) : null)

const canOpenWeb = document.querySelector<HTMLMetaElement>('meta[name="qask-native-web"]')?.content === 'true'
type View = 'workbench' | 'session' | 'home'
let intentKey = 0
const task = (id: string, runId?: string, nativeWorkbench = true): ComparisonOpenIntent =>
  ({ entry: 'task', sourceSessionId: id, nativeWorkbench: nativeWorkbench ? true : undefined, key: ++intentKey, runId })
const standalone = (cwd?: string, runId?: string, nativeWorkbench = true, fresh = false): ComparisonOpenIntent =>
  ({ entry: 'standalone', cwd, runId, nativeWorkbench: nativeWorkbench ? true : undefined, key: ++intentKey, fresh })
const startSession = query.get('session') || ''

async function workbenchCall<T>(method: string, payload: object = {}, signal?: AbortSignal): Promise<T> {
  const reply = await request(method, payload, signal)
  if (!reply.ok) throw Object.assign(new Error(reply.error?.message ?? '工作台请求失败'), { code: reply.error?.code })
  return reply.value
}

function App() {
  useEffect(() => pollWhileVisible(3500, signal => value<PiAppearance | null>('api/appearance', {}, signal),
    updateAppearance), [])
  const [view, setView] = useState<View>('workbench')
  const [intent, setIntent] = useState(() => startSession ? task(startSession, query.get('run') || undefined) :
    standalone(query.get('cwd') || undefined, query.get('run') || undefined, true, query.get('fresh') === '1'))
  const [sessionId, setSessionId] = useState(startSession)
  const [visibleRun, setVisibleRun] = useState<{ key: number; id: string }>()
  const [groups, setGroups] = useState<WorkbenchGroup[]>([])
  const [sessions, setSessions] = useState<PiSessionRow[]>([])
  const [projects, setProjects] = useState<ComparisonProject[]>([])
  const [sidebar, setSidebar] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [archiveStatus, setArchiveStatus] = useState('')
  const [archiving, setArchiving] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [openingWeb, setOpeningWeb] = useState(false)
  const [webError, setWebError] = useState('')
  const [reviewedSessionId, setReviewedSessionId] = useState<string>()
  const runId = visibleRun?.key === intent.key ? visibleRun.id : intent.runId
  const visible = useRef({ view, intent, sessionId, runId })
  visible.current = { view, intent, sessionId, runId }
  const closingRunRemoved = useRef<number | undefined>(undefined)
  const deleteDialog = useRef<ReturnType<typeof createSessionDeleteDialog> | undefined>(undefined)
  const [Comparison] = useState(() => createComparisonWorkbench(React, {
    request, NativeConversation, BroadcastComposer, fileUpload,
    appendNativeDraft, readNativeDraft, preserveNativeDraft, discardNativeDraft,
    captureRoundDrafts, restoreRoundDrafts,
    directoryPicker: () => projectWindow && (async () =>
      await projectWindow.postMessage('pickDirectory') ?? undefined),
    async registerProjectDirectory(path) {
      const project = await workbenchCall<{ path: string }>('comparison.project.register', { path })
      refreshWorkbenchLists()
      return project.path
    },
    workbenchArchiving: true,
    workbenchCleanupActions: true,
    keepOtherWindowsOnAdoption: true,
    prepareConflictsWithGit: nativeConflictResolution,
    webSettingsInWorkbench: false,
    adoption: {...piWorkbenchAdoption, reviewBeforeAdoption: true},
    canReviewWorkspaceChanges: () => true,
    reviewWorkspaceChanges: id => { setReviewedSessionId(id); return true },
    dissolveGroup: group => deleteDialog.current?.open(group.id, 'dissolve', group.title),
  }))
  const currentSession = sessions.find(session => session.id === sessionId)
  const noteVisibleSession = useCallback((_key: number, id?: string) => {
    if (id) setSessionId(id)
  }, [])
  const noteVisibleRun = useCallback((key: number, id?: string) => {
    setVisibleRun(old => id ? { key, id } : old?.key === key ? undefined : old)
  }, [])
  useEffect(() => {
    const handle = (event: Event) => setSettingsError((event as CustomEvent).detail)
    window.addEventListener('qask-settings-error', handle)
    return () => window.removeEventListener('qask-settings-error', handle)
  }, [])
  function go(next: ComparisonOpenIntent) {
    setIntent(next)
    setView('workbench')
  }
  function openSession(id: string) {
    setSessionId(id)
    setView('session')
    return true
  }
  async function openWeb() {
    if (openingWeb) return
    setOpeningWeb(true)
    setWebError('')
    try { await value<boolean>('api/web/open', {}) }
    catch (error) { setWebError(error instanceof Error ? error.message : String(error)) }
    finally { setOpeningWeb(false) }
  }
  function leaveWorkbench() {
    if (closingRunRemoved.current === intent.key) {
      closingRunRemoved.current = undefined
      setIntent(standalone())
      if (intent.sourceSessionId) openSession(intent.sourceSessionId)
      else {
        setSessionId('')
        setView('home')
      }
      refreshWorkbenchLists()
    } else if (sessionId) openSession(sessionId)
    else setView('home')
  }
  useEffect(() => {
    function afterGroupRemoval(id: string, deleted = false) {
      const { view, runId, sessionId } = visible.current
      if (runId === id) {
        setIntent(standalone())
        if (view === 'workbench') {
          setSessionId('')
          setView('home')
        }
      }
      if (deleted && view === 'session') {
        void value<PiSessionRow[]>('api/sessions').then(rows => {
          if (visible.current.view !== 'session' || visible.current.sessionId !== sessionId ||
            rows.some(row => row.id === sessionId)) return
          discardNativeDraft(sessionId)
          setSessionId('')
          setView('home')
        }).catch(() => {})
      }
      refreshWorkbenchLists()
    }
    const dialog = createSessionDeleteDialog(document, {
      session: {
        preview: sessionId => workbenchCall('native.session.delete.preview', { sessionId }, AbortSignal.timeout(READ_TIMEOUT_MS)),
        async remove(sessionId, token) {
          const result = await workbenchCall<{ status: 'pending' | 'removed' }>('native.session.delete', { sessionId, token })
          if (result.status === 'removed') {
            discardNativeDraft(sessionId)
            if (visible.current.sessionId === sessionId) {
              setSessionId('')
              if (visible.current.view === 'session') setView('home')
            }
            if (visible.current.intent.sourceSessionId === sessionId) {
              setIntent(standalone())
              if (visible.current.view === 'workbench') setView('home')
            }
          }
          refreshWorkbenchLists()
          return result
        },
      },
      group: {
        preview: runId => workbenchCall('comparison.workbench.delete.preview', { runId }, AbortSignal.timeout(READ_TIMEOUT_MS)),
        async remove(runId, token) {
          const result = await workbenchCall<{ status: 'pending' | 'removed' }>('comparison.workbench.delete', { runId, token })
          if (result.status === 'removed') afterGroupRemoval(runId, true)
          else refreshWorkbenchLists()
          return result
        },
      },
      async dissolve(runId) {
        const result = await workbenchCall<{ dissolved: true }>('comparison.workbench.dissolve', { runId })
        if (result.dissolved !== true) throw new Error('Pi 未确认解散组合。')
        afterGroupRemoval(runId)
      },
    })
    deleteDialog.current = dialog
    return () => { deleteDialog.current = undefined; dialog.dispose() }
  }, [])
  useEffect(() => {
    let pending: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let initial = true
    function stopRefresh() {
      clearTimeout(timer)
      pending?.abort()
    }
    async function refresh() {
      if (!initial && !foreground.isActive()) return
      initial = false
      stopRefresh()
      const controller = pending = new AbortController()
      const deadline = AbortSignal.timeout(READ_TIMEOUT_MS)
      const signal = readSignal(controller.signal, deadline)
      function publish<T>(update: (items: T) => void) {
        return (items: T) => { if (!signal.aborted) update(items) }
      }
      const reads = await Promise.allSettled([
        workbenchCall<WorkbenchGroup[]>('comparison.workbenches', { archiveFilter: 'all' }, signal).then(publish(setGroups)),
        value<PiSessionRow[]>('api/sessions', {}, signal).then(publish(setSessions)),
        workbenchCall<ComparisonProject[]>('comparison.projects', {}, signal).then(publish(setProjects)),
      ])
      if (controller.signal.aborted) return
      pending = undefined
      const failure = reads.find(result => result.status === 'rejected')
      setLoadError(failure ? deadline.aborted ? '读取工作台和会话超时。' : failure.reason?.message || '无法读取工作台和会话。' : '')
      if (foreground.isActive()) timer = setTimeout(refresh, 3500)
    }
    const foreground = subscribeToForeground(refresh, stopRefresh)
    window.addEventListener(WORKBENCHES_CHANGED_EVENT, refresh)
    void refresh()
    return () => {
      window.removeEventListener(WORKBENCHES_CHANGED_EVENT, refresh)
      foreground.dispose()
      stopRefresh()
    }
  }, [])
  function openGroup(group: WorkbenchGroup) {
    go(group.entry === 'task' ? task(group.sourceSessionId, group.id, !!group.nativeWorkbench) :
      standalone(group.sourceCwd, group.id, !!group.nativeWorkbench))
  }
  async function changeArchive(title: string, archived: boolean, action: () => Promise<void>) {
    setArchiving(true)
    setActionError('')
    setArchiveStatus('')
    try {
      await action()
      refreshWorkbenchLists()
      setArchiveStatus(archived ? `已归档「${title}」` : `已恢复「${title}」`)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '归档操作失败。')
    } finally {
      setArchiving(false)
    }
  }
  function toggleGroupArchived(group: WorkbenchGroup) {
    const archived = !group.archivedAt
    return changeArchive(group.title, archived, async () => {
      const result = await workbenchCall<{ id: string; archivedAt?: string }>(
        archived ? 'comparison.workbench.archive' : 'comparison.workbench.unarchive',
        { runId: group.id, archivedAt: group.archivedAt },
      )
      if (result.id !== group.id || Boolean(result.archivedAt) !== archived) {
        throw new Error(archived ? 'Pi 未确认归档工作台。' : 'Pi 未确认恢复工作台。')
      }
    })
  }
  function toggleSessionArchived(session: PiSessionRow) {
    const archived = !session.archived
    return changeArchive(sessionTitle(session), archived, async () => {
      const result = await value<{ archived: boolean }>('api/session/archive', { sessionId: session.id, archived })
      if (result.archived !== archived) throw new Error(archived ? 'Pi 未确认归档会话。' : 'Pi 未确认恢复会话。')
    })
  }
  return <div className="app">
    <header className="app-header">
      <button aria-label={sidebar ? '收起侧栏' : '展开侧栏'} aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}>☰</button>
      <img src="icon.svg" alt="" width="21" height="21" />
      <strong>请外援</strong>
      <nav aria-label="工作台入口">
        <button aria-pressed={view === 'workbench'} onClick={() => setView('workbench')}>工作台</button>
        {canOpenWeb && <button disabled={openingWeb} onClick={() => void openWeb()}>网页对话</button>}
      </nav>
    </header>
    {webError && <p role="alert">{webError}</p>}
    <Approvals />
    {settingsError && <p role="alert">工作台设置写入失败：{settingsError}</p>}
    <div className="app-body">
      {sidebar && <PiProjectSidebar
        groups={groups} projects={projects} sessions={sessions}
        currentGroup={view === 'workbench' ? runId : undefined}
        currentSession={view === 'session' ? sessionId : undefined}
        error={actionError || loadError} status={archiveStatus} archiving={archiving}
        onRetry={loadError && !actionError ? refreshWorkbenchLists : undefined}
        onNew={cwd => go(standalone(cwd, undefined, true, true))}
        onOpenGroup={openGroup} onOpenSession={openSession} onToggleArchive={group => void toggleGroupArchived(group)}
        onDissolve={group => deleteDialog.current?.open(group.id, 'dissolve', group.title)}
        onDelete={group => deleteDialog.current?.open(group.id, 'group', group.title)} />}
      <main>
        {view === 'home' && <div className="app-header">
          <button onClick={() => go(standalone(undefined, undefined, true, true))}>新建工作台</button>
        </div>}
        {view === 'workbench' && <Comparison key={intent.key} intent={intent}
          onVisibleSession={noteVisibleSession} onVisibleRun={noteVisibleRun}
          onOpen={(id, runId, continueRoute) => go({ ...task(id, runId, !!intent.nativeWorkbench), continueRoute })}
          onOpenGroup={openGroup} onOpenSession={openSession}
          onStandaloneRun={id => {
            closingRunRemoved.current = id ? undefined : intent.key
            setIntent(old => ({ ...old, runId: id || undefined }))
          }}
          onStandalone={(cwd) => go(standalone(cwd, undefined, !!intent.nativeWorkbench))}
          onOrdinary={() => go(standalone())} onWeb={canOpenWeb ? () => void openWeb() : undefined}
          onExit={leaveWorkbench} />}
        {view === 'session' && <section className="single-session">
          <header className="app-header">
            <button disabled={currentSession?.archived} onClick={() => go(task(sessionId))}>从此会话请外援</button>
            <button onClick={() => void core<WorkbenchGroup[]>('comparison.workbenches', { sessionId, archiveFilter: 'all' }).then((rows) => {
              if (rows.length) openGroup(rows[0])
              else if (!currentSession?.archived) go(task(sessionId))
            }).catch((error) => setActionError(error.message))}>打开所属工作台</button>
            {currentSession && <button disabled={archiving} onClick={() => void toggleSessionArchived(currentSession)}>
              {currentSession.archived ? '恢复会话' : '归档会话'}
            </button>}
            <button onClick={() => setReviewedSessionId(sessionId)}>工作树改动</button>
            <button onClick={() => deleteDialog.current?.open(sessionId)}>删除会话</button>
          </header>
          {!sidebar && actionError && <p role="alert">{actionError}</p>}
          {!sidebar && archiveStatus && <p role="status">{archiveStatus}</p>}
          <NativeConversation sessionId={sessionId} />
        </section>}
      </main>
    </div>
    {reviewedSessionId && <PiWorkspaceChanges sessionId={reviewedSessionId} onClose={() => setReviewedSessionId(undefined)} />}
  </div>
}

const root = createRoot(document.getElementById('root')!)
void installPiBrowserStorage((error) =>
  window.dispatchEvent(new CustomEvent('qask-settings-error', { detail: error.message })))
  .catch(() => {})
  .finally(() => root.render(<App />))

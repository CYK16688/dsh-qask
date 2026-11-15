import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBroadcastComposer } from '../../workbench-ui/src/broadcast-composer.js'
import { createComparisonWorkbench, type ComparisonOpenIntent } from '../../workbench-ui/src/comparison-client.js'
import type { WorkbenchGroup } from '../../workbench-core/src/comparison-types.js'
import { createWebChatWorkbench } from '../../workbench-ui/src/web-chat.js'
import { core, fileUpload, request, value } from './api.js'
import { appendNativeDraft, NativeConversation } from './conversation.js'
import { Approvals } from './approvals.js'
import { installPiBrowserStorage } from './browser-storage-client.js'

const desktop = (globalThis as any).dshDesktop
const Comparison = createComparisonWorkbench(React, {
  request, NativeConversation, BroadcastComposer: createBroadcastComposer(React), fileUpload, appendNativeDraft,
  directoryPicker: () => desktop?.pickDirectory,
})
const WebChat = createWebChatWorkbench(React, undefined, 'Pi 会话')
const query = new URLSearchParams(location.search)
document.documentElement.lang = query.get('lang') || 'zh-CN'
const theme = query.get('theme')
if (theme === 'dark' || theme === 'light') document.documentElement.style.colorScheme = theme

type View = 'workbench' | 'session' | 'web'
let intentKey = 0
const task = (id: string, runId?: string, nativeWorkbench = true): ComparisonOpenIntent =>
  ({ entry: 'task', sourceSessionId: id, nativeWorkbench: nativeWorkbench ? true : undefined, key: ++intentKey, runId })
const standalone = (cwd?: string, runId?: string, nativeWorkbench = true, fresh = false): ComparisonOpenIntent =>
  ({ entry: 'standalone', cwd, runId, nativeWorkbench: nativeWorkbench ? true : undefined, key: ++intentKey, fresh })
const startSession = query.get('session') || ''
type SessionRow = { id: string; cwd: string; title?: string; archived?: boolean }

function App() {
  const [view, setView] = useState<View>(() => query.get('view') === 'web' ? 'web' : 'workbench')
  const [intent, setIntent] = useState(() => startSession ? task(startSession, query.get('run') || undefined) :
    standalone(query.get('cwd') || undefined, undefined, true, query.get('fresh') === '1'))
  const [sessionId, setSessionId] = useState(startSession)
  const [groups, setGroups] = useState<WorkbenchGroup[]>([])
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [sidebar, setSidebar] = useState(true)
  const [error, setError] = useState('')
  const [settingsError, setSettingsError] = useState('')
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
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const [history, rows] = await Promise.allSettled([
        core<WorkbenchGroup[]>('comparison.workbenches'),
        value<SessionRow[]>('api/sessions'),
      ])
      if (!active) return
      if (history.status === 'fulfilled') setGroups(history.value)
      if (rows.status === 'fulfilled') setSessions(rows.value.filter((session) => !session.archived))
      setError(history.status === 'rejected' ? history.reason.message : rows.status === 'rejected' ? rows.reason.message : '')
      timer = setTimeout(refresh, 3500)
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [])
  function openGroup(group: WorkbenchGroup) {
    go(group.entry === 'task' ? task(group.sourceSessionId, group.id, !!group.nativeWorkbench) :
      standalone(group.sourceCwd, group.id, !!group.nativeWorkbench))
  }
  return <div className="app">
    <header className="app-header">
      <button aria-label={sidebar ? '收起侧栏' : '展开侧栏'} aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}>☰</button>
      <img src="icon.svg" alt="" width="21" height="21" />
      <strong>请外援</strong>
      <nav aria-label="工作台入口">
        <button aria-pressed={view === 'workbench'} onClick={() => setView('workbench')}>工作台</button>
        <button aria-pressed={view === 'web'} onClick={() => setView('web')}>网页对话</button>
      </nav>
    </header>
    <Approvals />
    {settingsError && <p role="alert">工作台设置写入失败：{settingsError}</p>}
    <div className="app-body">
      {sidebar && <aside aria-label="工作台和会话">
        <button onClick={() => go(standalone(undefined, undefined, true, true))}>新建工作台</button>
        {error && <p role="alert">{error}</p>}
        {groups.map((group) => <details key={group.id} open={group.id === intent.runId || undefined}>
          <summary title={group.sourceCwd}>{group.title}</summary>
          <button onClick={() => openGroup(group)}>打开工作台</button>
          {group.members.map((member) => <button key={member.sessionId} disabled={!!member.unavailable}
            onClick={() => openSession(member.sessionId)}>{member.title}</button>)}
        </details>)}
        {sessions.length > 0 && <details>
          <summary>会话</summary>
          {sessions.map((session) => <button key={session.id} title={session.cwd} onClick={() => openSession(session.id)}>
            {session.title || session.cwd.split('/').at(-1) || session.cwd}
          </button>)}
        </details>}
      </aside>}
      <main>
        {view === 'workbench' && <Comparison key={intent.key} intent={intent}
          onVisibleSession={(_key, id) => { if (id) setSessionId(id) }}
          onOpen={(id, runId, continueRoute) => go({ ...task(id, runId, !!intent.nativeWorkbench), continueRoute })}
          onOpenGroup={openGroup} onOpenSession={openSession}
          onStandaloneRun={(id) => setIntent((old) => ({ ...old, runId: id }))}
          onStandalone={(cwd) => go(standalone(cwd, undefined, !!intent.nativeWorkbench))}
          onOrdinary={() => go(standalone())} onWeb={() => setView('web')}
          onExit={() => sessionId ? openSession(sessionId) : go(standalone())} />}
        {view === 'session' && <section className="single-session">
          <header className="app-header">
            <button onClick={() => go(task(sessionId))}>从此会话请外援</button>
            <button onClick={() => void core<WorkbenchGroup[]>('comparison.workbenches', { sessionId }).then((rows) => {
              if (rows.length) openGroup(rows[0])
              else go(task(sessionId))
            }).catch((error) => setError(error.message))}>打开所属工作台</button>
          </header>
          <NativeConversation sessionId={sessionId} />
        </section>}
        {view === 'web' && <div className="web-view">
          {!desktop?.browser && <p role="status" className="desktop-hint">请在 Electron 工作台中登录网站和广播。</p>}
          <WebChat onBack={() => setView('workbench')} />
        </div>}
      </main>
    </div>
  </div>
}

const root = createRoot(document.getElementById('root')!)
void installPiBrowserStorage((error) =>
  window.dispatchEvent(new CustomEvent('qask-settings-error', { detail: error.message })))
  .catch(() => {})
  .finally(() => root.render(<App />))

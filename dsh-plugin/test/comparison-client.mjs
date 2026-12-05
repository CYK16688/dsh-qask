import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { test } from 'node:test'
import { createComparisonWorkbench, comparisonRecipients, comparisonSections, comparisonWindowTitle, frozenVersions, matchComparisonAttachments, comparisonAttachmentManifest, canForgetEntry, roundChangeCell, nextStepHint } from '../lib/comparison-client.js'
import { LAYOUT_PRESET_LIST } from '../lib/layout.js'
import { loadClient } from './client-smoke.mjs'

const date = '2026-11-10T12:00:00Z'
const first = { id: 'first', status: 'completed', createdAt: date, replies: ['Original reply'], tests: [], snapshotId: 'snapshot-first', endSeq: 5 }
const latest = { id: 'latest', status: 'completed', createdAt: date, replies: ['Latest reply'],
  tests: [{ command: 'npm test', output: 'PASS', status: 'passed', provenance: { standalone: true, exitCode: 0, turn: 2 } }], files: ['module.ts'],
  roundDiff: { source: 'dsh-turn', files: ['module.ts'], patch: '+ round addition' },
  patch: '+ addition', snapshotId: 'snapshot-latest', endSeq: 15 }
const implemented = { ...latest, id: 'implemented', snapshotId: 'snapshot-implemented', endSeq: 25 }
const legacyImplementation = { purpose: 'implementation', phase: 'completed', question: '内部实施指令 /routes/a',
  result: { ...implemented, id: 'team-result', replies: ['官方实施回复'] } }
const routeA = { id: 'a', title: '路线 A', phase: 'completed', sessionId: 'candidate-a', cwd: '/routes/a', attempt: 1,
  model: { provider: 'provider', model: 'alpha' }, instruction: '检查最小改动',
  dispatches: [{ question: 'Compare this', result: first }, { question: 'Follow up', result: latest }], result: latest }
const routeB = { id: 'b', title: '路线 B', phase: 'failed', sessionId: 'candidate-b', cwd: '/routes/b', attempt: 1,
  model: { provider: 'provider', model: 'beta' }, instruction: '', dispatches: [], error: '候选执行中断' }
const nativeChild = { sessionId: 'native-child', title: '检查现有实现', status: 'running', active: true }
const nativeResult = { ...latest, id: 'mainline-result', replies: ['Original mainline reply'] }
const mainline = { sessionId: 'B', title: 'Source B', cwd: '/source/b', phase: 'running',
  model: routeA.model, children: [nativeChild], childrenKnown: true, result: nativeResult }
const makeRun = (overrides = {}) => ({
  id: 'run-b', taskId: 'B', sourceSessionId: 'B', sourceCwd: '/source/b', phase: 'ready', mode: 'plan',
  createdAt: date, updatedAt: date, question: 'Compare this', attachments: [], includeUntracked: ['file.txt'], routes: [routeA, routeB],
  trigger: 'manual', ...overrides,
})

test('frozen results preserve original dispatches and recipient resolution respects adoption', async () => {
  assert.deepEqual(frozenVersions(routeA).map(({ result }) => result.id), ['latest', 'first'])
  const [historicalImplementation] = frozenVersions({ ...routeA, dispatches: [...routeA.dispatches, legacyImplementation] })
  assert.equal(historicalImplementation.question, '实施与验证')
  assert.deepEqual(historicalImplementation.result.replies, ['官方实施回复'])
  assert.equal(comparisonWindowTitle('', 0), '窗口 1')
  assert.equal(comparisonWindowTitle('方案 A', 0), '窗口 1')
  assert.equal(comparisonWindowTitle('路线 B', 1), '窗口 2')
  assert.equal(comparisonWindowTitle('性能优化', 1), '性能优化')
  const restored = { ...first, id: 'restored' }
  const retried = { ...routeA, sessionId: 'retried-a', result: implemented, dispatches: [{ question: 'Next', mode: 'queue', result: implemented }],
    priorAttempts: [{ sessionId: routeA.sessionId, cwd: routeA.cwd, result: latest, restoredResult: restored,
      dispatches: [{ question: 'Original', mode: 'queue', result: first }, { question: 'Follow up', mode: 'steer', result: latest }] }] }
  assert.deepEqual(frozenVersions(retried).map(({ result, sessionId, question, mode }) => [result.id, sessionId, question, mode]), [
    ['implemented', 'retried-a', 'Next', 'queue'],
    ['latest', 'candidate-a', 'Follow up', 'steer'],
    ['first', 'candidate-a', 'Original', 'queue'],
    ['restored', 'candidate-a', undefined, undefined],
  ])
  assert.deepEqual(comparisonRecipients(makeRun(), null).map(({ id }) => id), ['a', 'b'])
  assert.deepEqual(comparisonRecipients(makeRun({ dismissedAt: date }), null), [])
  const run = makeRun({ selection: { routeId: 'a' }, routes: [routeA, routeB, { ...routeB, id: 'c', cwd: undefined }] })
  assert.deepEqual(comparisonRecipients(run, null).map(({ id }) => id), ['a'])
  assert.deepEqual(comparisonRecipients(run, ['b']), [])
  assert.deepEqual(comparisonRecipients(run, ['a', 'b']).map(({ id }) => id), ['a'])
  assert.deepEqual(comparisonRecipients({ ...run, nativeWorkbench: true }, ['a', 'b'], true).map(({ id }) => id), ['a', 'b'])
  assert.deepEqual(comparisonRecipients(makeRun({ routes: [retried, routeB],
    selection: { routeId: 'a', sessionId: routeA.sessionId } }), null), [])
  assert.deepEqual(comparisonRecipients(makeRun({ mainline }), null).map(({ id }) => id), ['a', 'b'])
  assert.deepEqual(comparisonRecipients(makeRun({ mainline, selection: { routeId: 'mainline' } }), null), [])
  const file = (name, type, size) => ({ id: name, file: { name, type, size } })
  const text = file('a.txt', 'text/plain', 8)
  const image = file('b.png', 'image/png', 5)
  assert.deepEqual(await matchComparisonAttachments([text.file, image.file], [image, text]), [text, image])
  assert.equal(await matchComparisonAttachments([text.file, image.file], [image, file('a.txt', 'text/plain', 7)]), undefined)
  assert.deepEqual(comparisonSections(['## 核心做法\n先复用现有入口\n\n**改动范围**：客户端\n## 风险\n需要等待原生会话就绪\n## 验证方法\n运行现有测试']), [
    { label: '核心做法', text: '先复用现有入口' }, { label: '改动范围', text: '客户端' },
    { label: '风险', text: '需要等待原生会话就绪' }, { label: '验证', text: '运行现有测试' },
  ])
  assert.deepEqual(comparisonSections([
    '**核心做法**：裁掉首尾连字符\n**改动范围：** 仅修改 `slugify.js`\n**风险**：极低\n**验证结果**（`npm test`，退出码 0）\n3/3 通过',
  ]), [
    { label: '核心做法', text: '裁掉首尾连字符' }, { label: '改动范围', text: '仅修改 `slugify.js`' },
    { label: '风险', text: '极低' }, { label: '验证', text: '（`npm test`，退出码 0）\n3/3 通过' },
  ])
  assert.equal(comparisonSections(['## 风险\n需要等待原生会话就绪']), undefined)
})

test('broadcast attachment retry checks bytes even when file metadata matches', async () => {
  const file = content => ({ id: content, file: Object.assign(new Blob([content], { type: 'text/plain' }), { name: 'spec.txt' }) })
  const original = file('before')
  const changed = file('after!')
  const manifest = await comparisonAttachmentManifest([original])
  assert.equal(manifest[0].sha256.length, 64)
  assert.deepEqual(await matchComparisonAttachments(manifest, [original]), [original])
  assert.equal(await matchComparisonAttachments(manifest, [changed]), undefined)
})

async function exerciseComparisonClient({ mergeOnly = false, mergeEmptyOnly = false, orderOnly = false, endOnly = false, decisionOnly = false, piMergeOnly = false,
  mergeCleanupOnly = false, paneActionsOnly = false, roundProgressOnly = false, alternativesCleanupOnly = false, mainlineContinuationOnly = false,
  adoptionCleanupOnly = false, adoptionConflictOnly = false, adoptionRecoveryOnly = false, legacyTaskOnly = false, nativeSidebarOnly = false } = {}) {
  const advancedMergeHead = '1234567890abcdef1234567890abcdef12345678'
  const hooks = new Map()
  const workbenchEvents = new EventTarget()
  let component, cursor, dirty, visited, effects, screen, panelComponents
  let sessionMenu, menuSessionId, sessionMenuItem
  let focusedPane, selectedPanel = null, activeSession = 'A'
  let focusedComposer
  let hiddenComposerPane
  let composerObserver
  let cleanupHeadingFocuses = 0
  let toolsMenu, toolsMenuTarget, toolsFactoryAvailable = false
  let clipboardBlocked = false
  const clipboardWrites = []
  let command, projectMenu, paneMenu, openedPaneMenu, projectRun, responseGate, notice, run = makeRun({ mainline, contextPartial: true, snapshotCapturedAt: date, snapshotId: 'baseline', routes: [
    routeA, { ...routeB, dispatches: [{ question: 'Compare this', phase: 'failed' }] },
  ] })
  let workbenchReadGate
  let expansionReadGate
  let failNextMergeSnapshot = false
  let nextMergeGitRead
  let failNextMergePreview = false
  let mergePreviewGate
  let mergeApplyGate
  let adoptionCleanupRefreshGate
  let startResponseLost = true
  let initialPreviewFailure = false
  let initialPreviewGate
  let releaseInitialPreview
  let previewBlocked = true
  let nextApplicationPreview
  let sourceBoundary = 32
  let sourceActive = true
  const standaloneRoutes = [routeA, routeB].map(({ error, ...route }) => ({ ...route, phase: 'idle', result: undefined,
    sessionId: 'standalone-' + route.id, cwd: '/standalone/' + route.id, dispatches: [] }))
  const releaseWorktree = (route, fingerprint) => ({...route, releasedWorktree: {
    path: route.repoRoot ?? route.cwd, branch: route.branch, commit: 'abcdef012345', repositoryIdentity: 'fixture-git',
    fingerprint, sessionIds: [route.sessionId],
  }})
  let standaloneRun = makeRun({ entry: 'standalone', id: 'standalone-run', taskId: 'standalone-run', sourceSessionId: 'standalone-run',
    sourceCwd: '/standalone', sourceAtSeq: -1, baseCommit: 'abcdef012345', question: '', routes: standaloneRoutes, gitWarning: 'dirty' })
  const projectRuns = new Map()
  const reservedSubmissions = new Map()
  let loseBroadcastReservation = false
  const reserveFailures = []
  let rejectNextRound = false
  let forkNextRound = false
  let attachWhilePreparing
  let roundPrepareGate, readRoundProgress
  const nextRoundLabel = '在此分支上继续多窗口对话'
  const saveProjectRun = (run) => { projectRuns.set(run.id, run); return run }
  const groupFor = (pair, hasConversation) => ({ id: pair.id, entry: pair.entry, layout: pair.layout,
    sourceSessionId: pair.sourceSessionId, sourceCwd: pair.sourceCwd, title: pair.question || '空白工作台',
    createdAt: pair.createdAt, updatedAt: pair.updatedAt, phase: pair.phase, archivedAt: pair.archivedAt, hasConversation,
    members: pair.routes.map((route, index) => ({ sessionId: route.sessionId, title: '窗口 ' + (index + 1) })) })
  const modelDirectories = new Map()
  function directoryFor(sessionId) {
    if (!modelDirectories.has(sessionId)) {
      const model = () => [...projectRuns.values()].flatMap(({ routes }) => routes).find(route => route.sessionId === sessionId)?.model
      let storeState = {}
      modelDirectories.set(sessionId, {
        projected: { getSnapshot: () => ({ next: model() ?? null }) },
        store: {
          getSnapshot: () => ({ ...storeState, current: model() ?? routeA.model }),
          subscribe: () => () => {},
          set(snapshot) { storeState = snapshot },
          update(change) {
            const snapshot = this.getSnapshot()
            change(snapshot)
            this.set(snapshot)
          },
        },
        sessions: { selectModel() { throw new Error('Layout windows must use their scoped selection') } },
      })
    }
    return modelDirectories.get(sessionId)
  }
  let openStandaloneResponse
  let firstStandaloneOpen = true
  let unifiedHost = false
  let savedGroups
  let forgetBlockedOnce = true
  let archiveBlockedOnce = false
  const gitStates = new Map()
  const locationErrors = new Map()
  const expansionGit = new Map()
  let expansionHeadBeforeApply
  const initialPreviewFiles = new Map()
  const emptyGitRoot = '/empty-git-workbench'
  let mergePreview
  let conflictPreview = false
  let integrationFailure = false
  let alternativesPreview = []
  let alternativesGate
  let failAdoptionAlternativesPreview = adoptionCleanupOnly
  let adoptionRecoveryItems = []
  let endCleanupPreview = []
  let endCleanupAttempts = 0
  let endCleanupGate
  let endCleanupStatus
  const openedSessions = []
  const paneBounds = new Map()
  const reviewedResources = []
  let mountedSession
  let sidebarSeat
  let candidateDraft = '候选已有草稿'
  let loseSettingsResponse = true
  let worktreeOccupied = true
  let worktreeOptions
  let worktreeOptionsGate
  let worktreeListSignal
  let worktreeGitStatus = {}
  let switchBranchConflict = true
  let blockPaneWorktreeDelete = false
  let paneWorktreePreviewGate
  let blockTargetedWorktreeDelete = false
  let targetedWorktreeBranchEligible = false
  let rejectTargetedBranchDelete = false
  let targetedWorktreePreviewGate
  let failWorktreeCreation = true
  let failWorktreeResume = false
  const oldModel = { provider: 'provider', model: 'retired' }
  const obsoletePreset = { id: 'obsolete', name: '旧预设', mode: 'plan',
    slots: [{ title: '旧版检查', model: oldModel, instruction: '' }] }
  let standaloneSettings = { automatic: 'explicit', defaultPresetId: 'preset', presets: [{ id: 'preset', name: '双路线', mode: 'plan',
    testCommand: 'npm test', slots: standaloneRoutes.map(({ title, model, instruction }) => ({ title, model, instruction })) }, obsoletePreset],
    stopOthersOnSelect: false, startupBehavior: 'resume', agentAutoLayout: 'triple' }
  let standaloneHistoryAvailable = false
  let purgePending = false
  let taskHandoffUnconfirmed = false
  let taskAdoptionPreviewGate
  let taskHandoffPreviewGate
  let taskAdoptionPreviewSignal
  let workbenchCleanupPreviewGate
  let failProjectCleanupPreview = false
  const storage = new Map([['dsh-multipane.hub-session-id', 'A']])
  const requests = []
  const webDeliveries = new Map()
  const webCalls = []
  let linkOpening = 'sidebar'
  const retained = []
  const uploads = []
  let delayedUpload
  let mainlineDraft = '已有草稿'
  let windowOneDraft = '窗口已有草稿'
  const intervals = new Map()
  const gitStatusIntervals = new Map()
  const intervalPeriods = new Map()
  const notificationTimer = () => [...intervals].find(([, callback]) => callback.name === 'pollNotifications')
  const notificationPollPeriod = () => intervalPeriods.get(notificationTimer()?.[0])
  const pollNotifications = () => notificationTimer()?.[1]()
  const workbenchTimer = () => [...intervals].findLast(([, callback]) => callback.name !== 'pollNotifications')
  const workbenchPollPeriod = () => intervalPeriods.get(workbenchTimer()?.[0])
  const pollWorkbench = () => workbenchTimer()[1]()
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible', head: { appendChild() {} }, createElement: () => ({ dataset: {}, remove() {} }),
  })
  const timeouts = new Map()
  const disposers = []
  const contextMenus = {
    open(target, point) { openedPaneMenu = { target, point } },
    register(spec) {
      if (spec.target === 'workspace') projectMenu = spec
      else if (spec.target === 'qask.window') paneMenu = spec
      else if (spec.target === 'qask.tools') toolsMenu = spec
      return () => {}
    },
  }
  const panelListeners = new Set()
  const sessionListeners = new Set()
  let time = Date.now()
  function advanceTime(ms) {
    time += ms
    for (const [id, { callback, due }] of timeouts) {
      if (due > time) continue
      timeouts.delete(id)
      callback()
    }
  }
  let navigation
  document.querySelectorAll = selector => selector === '[data-sidebar-right-session]' && sidebarSeat
    ? [{ getAttribute: () => sidebarSeat, closest: () => null }] : []
  const layout = {
    ...(nativeSidebarOnly ? { beginNavigation() {
      navigation?.abort()
      navigation = new AbortController()
      return navigation.signal
    } } : {}),
    panelInfo: {
      getSnapshot: () => ({ activePanelId: selectedPanel }),
      subscribe: (listener) => { panelListeners.add(listener); return () => panelListeners.delete(listener) },
    },
    selectPanel(id) { navigation?.abort(); selectedPanel = id; panelListeners.forEach((listener) => listener()) },
  }
  const sessionActivity = new Map()
  const nativeInputQueue = new Map()
  const nativeDraftAttachments = new Map()
  const nativeSessionStatus = new Map()
  const nativeStatusListeners = new Set()
  const notificationChildren = new Map()
  const list = {
    getSnapshot: () => ({ ids: ['A', 'B', 'C'],
      byId: Object.fromEntries([...new Set(['A', 'B', 'C', activeSession])].map(id => [id, {
        title: 'Source ' + id, running: sessionActivity.get(id), retainedBy: { mainView: Number(id === activeSession) },
      }])),
      projectionsBySession: Object.fromEntries([...notificationChildren].map(([id, children]) =>
        [id, { values: { subagentCatalog: children.map(child => ({ id: child })) } }])),
    }),
    subscribe: (listener) => { sessionListeners.add(listener); return () => sessionListeners.delete(listener) },
  }
  const React = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
    useState(initial) {
      const scope = component
      const index = cursor++
      if (!Object.hasOwn(scope, index)) scope[index] = typeof initial === 'function' ? initial() : initial
      return [scope[index], (value) => {
        const next = typeof value === 'function' ? value(scope[index]) : value
        if (!Object.is(scope[index], next)) { scope[index] = next; dirty = true }
      }]
    },
    useRef(current) { return React.useState(() => ({ current }))[0] },
    useEffect(effect, dependencies) {
      const scope = component
      const index = cursor++
      const previous = scope[index]
      if (previous && dependencies.length === previous.dependencies.length
        && dependencies.every((value, i) => Object.is(value, previous.dependencies[i]))) return
      effects.push(() => {
        previous?.cleanup?.()
        scope[index] = { dependencies, cleanup: effect() }
      })
    },
  }
  function evaluate(node, path) {
    if (node == null || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((item, index) => evaluate(item, path + '.' + index))
    if (typeof node.type === 'function') {
      const key = path + ':' + node.type.name + ':' + (node.props.key ?? '')
      visited.add(key)
      component = hooks.get(key) ?? []
      hooks.set(key, component)
      cursor = 0
      return evaluate(node.type({ ...node.props, children: node.children }), key)
    }
    if (node.type === 'article' && typeof node.props.ref === 'function') {
      node.props.ref({
        scrollIntoView() {},
        focus() { focusedPane = node.props['aria-label'] },
        getBoundingClientRect: () => paneBounds.get(node.props['data-pane-order-id']),
        querySelector: (selector) => selector.includes('[data-composer-input]') &&
          !(hiddenComposerPane === node.props['aria-label'] && selector.includes(':not([data-multipane-history-only])'))
          ? { focus() { focusedPane = focusedComposer = node.props['aria-label'] } } : null,
      })
    }
    if (node.type === 'h2' && node.props.ref && node.children[0] === '清理工作树') {
      node.props.ref.current = { focus() { cleanupHeadingFocuses++ } }
    }
    if (node.props['data-multipane-web-guest'] !== undefined && !node.props.ref.current) {
      node.props.ref.current = {
        ownerDocument: { createElement() {
          let url
          const listeners = new Map()
          return {
            style: {}, setAttribute() {}, remove() {},
            addEventListener: (name, callback) => listeners.set(name, callback),
            ready: () => listeners.get('dom-ready')(),
            async loadURL(value) {
              listeners.get('did-start-navigation')?.({url: value, isMainFrame: true, isInPlace: false})
              url = value
              listeners.get('did-navigate')?.({url: value})
              listeners.get('dom-ready')()
            },
            getURL: () => url,
            async executeJavaScript() {
              webCalls.push(url)
              const result = webDeliveries.get(url)
              if (result instanceof Error) throw result
              return result
            },
          }
        } },
        appendChild(element) { element.ready() },
      }
    }
    return { ...node, children: node.children.map((child, index) => evaluate(child, path + '.' + (child?.props?.key ?? index))) }
  }
  function find(node, predicate) {
    if (!node || typeof node !== 'object' || node.props?.hidden) return undefined
    if (Array.isArray(node)) return node.map((item) => find(item, predicate)).find(Boolean)
    if (predicate(node)) return node
    return find(node.children, predicate)
  }
  const byName = (name) => find(screen, (node) => node.props['aria-label'] === name)
  const byText = (label, tag = 'button') => find(screen, (node) => node.type === tag && node.children.includes(label))
  const buttonIn = (scope, label) => find(scope, node => node.type === 'button' && node.children.includes(label))
  const roundProgress = () => find(screen, node => node.props.role === 'status' && node.props['data-round-progress'] !== undefined)
  const progressIncludes = text => find(roundProgress(), node => node.children.some(child => typeof child === 'string' && child.includes(text)))
  const settingsTab = (label) => buttonIn(byName('设置分类'), label)
  function selectSettingsTab(label) {
    settingsTab(label).props.onClick()
    render()
    assert.equal(settingsTab(label).props['aria-current'], 'page')
  }
  const adoptionDialog = () => byName('采纳窗口')
  const adoptedIndicator = (title) => find(byName(title), node =>
    (node.type === 'span' || node.type === 'button') && node.children.includes('已采纳'))
  async function confirmPaneAdoption() {
    const confirm = buttonIn(adoptionDialog(), '确认采纳')
    assert.ok(confirm)
    assert.equal(confirm.props.disabled, false)
    confirm.props.onClick()
    await settle()
  }
  const readsAfterAdoptionCleanup = runId => requests.slice(requests.findLastIndex(request =>
    request.method === 'comparison.adoption.cleanup.apply' && request.payload.runId === runId) + 1)
    .filter(request => request.payload.runId === runId && request.method === 'comparison.get').map(request => request.payload.view)
  async function verifyAdoptionCleanupRefresh(runId) {
    assert.ok(byName('工作树清理结果'), 'show the confirmed cleanup results while the workbench refresh is pending')
    assert.deepEqual(readsAfterAdoptionCleanup(runId), ['workbench'])
    adoptionCleanupRefreshGate.resolve()
    adoptionCleanupRefreshGate = workbenchReadGate = undefined
    await settle()
    assert.deepEqual(readsAfterAdoptionCleanup(runId), ['workbench'], 'the combined action refreshes once after cleanup')
  }
  async function expandMergeOptions() {
    const details = find(byName('合入主线'), node => node.type === 'details' && node.props.className?.includes('merge-options'))
    assert.ok(details)
    details.props.onToggle({ currentTarget: {open: true} })
    await settle()
  }
  async function openPaneMenuAction(title, label) {
    const pane = byName(title)
    const trigger = find(pane, node => typeof node.props.onContextMenu === 'function')
    if (trigger) {
      trigger.props.onContextMenu({ clientX: 16, clientY: 32, preventDefault() {}, stopPropagation() {} })
      const action = paneMenu.resolve(openedPaneMenu.target.value).find(item => item.label === label)
      assert.ok(action, `${label} is available inside ${title}'s native window menu`)
      await action.run()
    } else {
      const menu = find(pane, node => node.type === 'details' && node.children[0]?.props['aria-label'] === '窗口操作 · ' + title)
      const action = buttonIn(menu, label)
      assert.ok(action, `${label} is available inside ${title}'s fallback window menu`)
      action.props.onClick()
    }
    await settle()
  }
  const broadcastHistory = () => find(screen, node => (node.type === 'dialog' || node.props.role === 'dialog')
    && node.props['aria-label'] === '广播记录')
  const broadcastPicker = () => find(screen, node => node.type === 'select' && node.props['aria-label'] === '广播记录')
  const rawReply = (card) => find(card, node => node.type === 'details'
    && node.children[0]?.type === 'summary' && node.children[0].children.includes('原始回复'))
  function openInitialCommitFiles() {
    const toggle = byText('查看或调整文件')
    assert.equal(toggle.props['aria-expanded'], false)
    assert.equal(byName('首个提交的文件'), undefined)
    toggle.props.onClick()
    render()
    assert.equal(byText('查看或调整文件').props['aria-expanded'], true)
    assert.ok(byName('首个提交的文件'))
  }
  function openLatestWindowResults() {
    const menu = find(screen, node => node.type === 'details' && node.children.some(child =>
      child?.props?.['aria-label'] === '更多操作'))
    const action = buttonIn(menu, '各窗口最新结果')
    assert.ok(action, 'per-window results are available under 更多操作')
    action.props.onClick()
  }
  const launchWarning = '原目录有未提交改动，新窗口不会包含这些改动。'
  function assertLaunchWarning(visible) {
    const header = find(screen, (node) => node.type === 'header' &&
      node.children.some((child) => child?.props?.className === 'dsh-comparison__launch-notice'))
    const notice = header?.children.find((node) => node?.props?.className === 'dsh-comparison__launch-notice')
    const status = find(notice, (node) => node.props.role === 'status')
    assert.equal(status?.props.role, 'status')
    assert.deepEqual(status.children.filter(Boolean), visible ? [launchWarning] : [])
    assert.equal(status.props.tabIndex, undefined)
    assert.equal(status.props.onClick, undefined)
    const close = find(notice, node => node.props['aria-label'] === '关闭未提交改动提示')
    assert.equal(close?.props.type, visible ? 'button' : undefined)
    assert.equal(byText('新窗口从共同提交开始，不包含原目录的未提交改动。原目录及其改动会保留。', 'span'), undefined)
    assert.equal(byText('查看原目录改动'), undefined)
    assert.equal(byText('打开原项目目录'), undefined)
  }
  function change(node, value) { node.props.onChange({ currentTarget: { value } }) }
  function render() {
    do {
      dirty = false
      effects = []
      visited = new Set()
      const panel = selectedPanel ?? 'conversation'
      screen = panelComponents.has(panel) ? evaluate(React.createElement(panelComponents.get(panel), {
        useSessions: (select) => select(list.getSnapshot()),
        SessionProvider: ({ children }) => children[0],
        renderFactorySlot: (name, props, options) => {
          if (name !== 'contextMenu.button') return React.createElement('textarea', { 'data-composer-input': true })
          toolsMenuTarget = props.target
          // DSH returns a FactoryOutlet element even when the requested factory is missing.
          return React.createElement(() => toolsFactoryAvailable
            ? React.createElement('button', { 'aria-label': props.label, 'data-host-menu': true })
            : options?.fallback ?? null)
        },
      }), 'main') : null
      sessionMenuItem = menuSessionId ? evaluate(React.createElement(sessionMenu, {
        sessionId: menuSessionId, useMenuOpenState: () => [true, () => { menuSessionId = undefined }],
      }), 'session-menu') : null
      for (const [key, scope] of hooks) {
        if (visited.has(key)) continue
        for (const entry of scope) {
          if (typeof entry?.cleanup === 'function') entry.cleanup()
        }
        hooks.delete(key)
      }
      effects.forEach((effect) => effect())
    } while (dirty)
  }
  async function settle() {
    for (let tick = 0; tick < 4; tick++) {
      render()
      await new Promise(setImmediate)
    }
    render()
  }
  const globals = {
    AbortController, crypto: webcrypto, AbortSignal, Event, document, Uint8Array, TextDecoder, queueMicrotask,
    MutationObserver: class {
      constructor(callback) { this.callback = callback }
      observe(_node, options) { composerObserver = { callback: this.callback, options } }
      disconnect() { if (composerObserver?.callback === this.callback) composerObserver = undefined }
    },
    ...(mergeCleanupOnly ? { navigator: { clipboard: { async writeText(text) {
      if (clipboardBlocked) throw new Error('clipboard blocked')
      clipboardWrites.push(text)
    } } } } : {}),
    addEventListener: workbenchEvents.addEventListener.bind(workbenchEvents),
    removeEventListener: workbenchEvents.removeEventListener.bind(workbenchEvents),
    dispatchEvent: workbenchEvents.dispatchEvent.bind(workbenchEvents),
    setTimeout(callback, ms) {
      const id = Symbol()
      timeouts.set(id, { callback, due: time + ms })
      return id
    },
    clearTimeout: (id) => timeouts.delete(id),
    dshDesktop: { browser: {
      acquire: async (workspace) => ({ lease: workspace, partition: 'persist:test' }),
      release: async () => {},
      onOpenRequested: () => () => {},
    } },
    Date: class extends Date { static now() { return time } },
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
    setInterval: (fn, ms) => {
      const id = Symbol()
      if (ms === 300 || ms === 2000 || ms === 10000) intervals.set(id, fn)
      if (ms === 12000) gitStatusIntervals.set(id, fn)
      intervalPeriods.set(id, ms)
      return id
    },
    clearInterval: (id) => { intervals.delete(id); gitStatusIntervals.delete(id); intervalPeriods.delete(id) },
    async fetch(path, init) {
      const method = path.split('/').at(-1)
      const payload = JSON.parse(init.body)
      requests.push({ method, payload })
      let value
      switch (method) {
        case 'comparison.standalone.prepare': {
          const suggested = !payload.cwd && payload.contextSessionId === 'unregistered'
          const cwd = payload.cwd ?? (suggested ? '/suggested-directory' : '/standalone')
          value = {
            source: { sessionId: '', cwd, active: false },
            models: [routeA.model, routeB.model], capabilities: { plan: true, trial: true },
            settings: standaloneSettings, workspaceRequired: suggested,
            ...(unifiedHost || gitStates.has(cwd) ? { nativeWorkbench: true } : {}),
            git: gitStates.get(cwd),
            worktreeError: locationErrors.get(cwd),
          }
          break
        }
        case 'comparison.settings.get': value = standaloneSettings; break
        case 'comparison.worktree.directory.check': value = payload.path; break
        case 'comparison.settings.save':
          if (loseSettingsResponse) {
            loseSettingsResponse = false
            return { status: 400, text: async () => JSON.stringify({ ok: false, error: { code: 'bad-request', message: '设置暂未保存' } }) }
          }
          for (const { layout, index, model } of payload.layoutModelChanges ?? []) {
            const changed = (payload.settings.layoutModels ??= {})[layout] ??= []
            changed[index] = model
          }
          value = standaloneSettings = payload.settings
          break
        case 'comparison.projects': value = [{ path: '/another-project', name: '另一个项目' }]; break
        case 'comparison.standalone.open': {
          assert.ok(payload.clientRequestId)
          assert.equal(payload.chatOnly, undefined)
          const preset = LAYOUT_PRESET_LIST.find(({ id }) => id === payload.layout)
          assert.ok(preset)
          if (firstStandaloneOpen) {
            firstStandaloneOpen = false
            await openStandaloneResponse
            // This fixture leaves layout unset to exercise visual-only switches.
            value = standaloneRun
          } else {
            const id = payload.cwd === '/standalone' ? 'fresh-workbench' : `project-run-${projectRuns.size}`
            value = projectRun = saveProjectRun({ ...standaloneRun, id, layout: payload.layout, question: '', sourceCwd: payload.cwd, sourceAtSeq: -1,
              ...(unifiedHost ? { nativeWorkbench: true, snapshotId: 'baseline' } : {}),
              gitWarning: undefined,
              dismissedAt: undefined, routes: Array.from({ length: preset.count }, (_, index) => ({
                id: String.fromCharCode(97 + index), title: `窗口 ${index + 1}`, phase: 'idle', attempt: 1, dispatches: [],
                model: standaloneSettings.layoutModels?.[payload.layout]?.[index] ?? undefined,
                sessionId: id + '-' + index, cwd: payload.cwd + '/tree-' + index,
              })) })
          }
          break
        }
        case 'comparison.prepare': value = {
          source: { sessionId: payload.sourceSessionId, model: routeA.model, active: sourceActive && payload.sourceSessionId === 'B', cwd: '/source/b',
            latestCompletedSeq: sourceBoundary, childrenKnown: true, children: sourceActive && payload.sourceSessionId === 'B' ? [nativeChild] : [] },
          models: [routeA.model, routeB.model], capabilities: { plan: true, trial: true },
          settings: { automatic: 'explicit', defaultPresetId: '', presets: [], stopOthersOnSelect: false },
          ...(unifiedHost ? { nativeWorkbench: true } : {}),
          code: { head: 'abcdef012345', dirty: true, untracked: ['file.txt'], fingerprint: 'baseline' },
        }; break
        case 'comparison.list': value = { runs: payload.entry === 'standalone' && standaloneHistoryAvailable ? [standaloneRun] : [] }; break
        case 'comparison.workbenches':
          if (!savedGroups) return { status: 404, text: async () => JSON.stringify({
            ok: false, error: { code: 'not-found', message: 'unknown method' },
          }) }
          value = savedGroups.filter(group => (!payload.cwd || group.sourceCwd === payload.cwd) &&
            (payload.archiveFilter === 'all' || Boolean(group.archivedAt) === (payload.archiveFilter === 'archived')))
          break
        case 'comparison.workbench.archive':
        case 'comparison.workbench.unarchive': {
          if (archiveBlockedOnce) {
            archiveBlockedOnce = false
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'busy', message: '工作台正在删除，请稍后重试。' },
            }) }
          }
          const archivedAt = method === 'comparison.workbench.archive' ? date : undefined
          savedGroups = savedGroups.map(group => group.id === payload.runId ? { ...group, archivedAt } : group)
          const updated = projectRuns.get(payload.runId)
          if (updated) saveProjectRun({ ...updated, archivedAt })
          value = { id: payload.runId, archivedAt }
          break
        }
        case 'comparison.workbench.archive.recover': {
          const current = projectRuns.get(payload.runId)
          assert.ok(current.workbenchArchiveRollback?.length)
          saveProjectRun({ ...current, workbenchArchiveRollback: undefined })
          value = { id: current.id, archivedAt: current.archivedAt }
          break
        }
        case 'comparison.workbench.rename':
          savedGroups = savedGroups.map(group => group.id === payload.runId ? { ...group, title: payload.title } : group)
          value = savedGroups.find(group => group.id === payload.runId)
          break
        case 'comparison.forget':
          assert.equal(payload.runId, 'forget-historical')
          if (forgetBlockedOnce) {
            forgetBlockedOnce = false
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'busy', message: '会话仍在执行，请稍后重试。' },
            }) }
          }
          savedGroups = savedGroups.filter(group => group.id !== payload.runId)
          value = { forgotten: true }
          break
        case 'comparison.workbench.window.order': {
          const current = projectRuns.get(payload.runId)
          assert.deepEqual(payload.expectedWindowIds, current.windowOrder ?? current.routes.map(route => route.id))
          value = saveProjectRun({ ...current, windowOrder: payload.windowIds })
          break
        }
        case 'comparison.workbench.resize.preview': {
          const current = projectRuns.get(payload.runId) ?? run
          const windows = current.routes.filter(route => !route.cleanedAt && !route.detachedAt)
          assert.deepEqual(payload.windowIds, windows.map(route => route.id))
          value = {git: expansionGit.get(payload.runId)}
          break
        }
        case 'comparison.workbench.resize': {
          const current = projectRuns.get(payload.runId) ?? run
          const windows = current.routes.filter(route => !route.cleanedAt && !route.detachedAt)
          assert.deepEqual(payload.windowIds, windows.map(route => route.id))
          const count = {single: 1, dual: 2, triple: 3, quad: 4, hexa: 6}[payload.layout]
          assert.equal(payload.removeIds.length, Math.max(0, windows.length - count))
          if (expansionHeadBeforeApply) {
            expansionGit.set(payload.runId, {...expansionGit.get(payload.runId), latestCommit: expansionHeadBeforeApply})
            expansionHeadBeforeApply = undefined
          }
          const git = expansionGit.get(payload.runId)
          if (payload.base?.choice === 'latest' && payload.base.commit !== git?.latestCommit) {
            return {status: 409, text: async () => JSON.stringify({ok: false,
              error: {code: 'stale', message: '主线提交已更新。'}})}
          }
          const added = Array.from({length: Math.max(0, count - windows.length)}, (_, offset) => {
            const index = current.routes.length + offset + 1
            const preparing = payload.runId === 'expand-original'
            return { id: `added-${index}`, title: `窗口 ${index}`, phase: preparing ? 'pending' : 'idle', attempt: 1, dispatches: [],
              sessionId: `added-session-${index}`, cwd: preparing ? undefined : current.sourceCwd + '/added-' + index }
          })
          value = { ...current, layout: payload.layout, ...(added.some(route => route.phase === 'pending') && { phase: 'preparing' }), routes: [...current.routes.map(route =>
            payload.removeIds.includes(route.id) ? { ...route, detachedAt: date } : route), ...added] }
          if (projectRuns.has(payload.runId)) projectRun = saveProjectRun(value)
          else run = value
          break
        }
        case 'comparison.workbench.window.detach':
        case 'comparison.workbench.window.attach': {
          const current = projectRuns.get(payload.runId)
          const detachedAt = method.endsWith('.detach') ? date : undefined
          value = projectRun = saveProjectRun({ ...current, routes: current.routes.map(route =>
            route.id === payload.routeId ? { ...route, detachedAt } : route) })
          break
        }
        case 'comparison.start':
          if (startResponseLost) {
            startResponseLost = false
            throw new Error('连接中断')
          }
          value = run
          break
        case 'comparison.get':
          if (failNextMergeSnapshot) {
            failNextMergeSnapshot = false
            throw new Error('无法读取工作台')
          }
          if (expansionReadGate?.runId === payload.runId) await expansionReadGate.promise
          value = projectRuns.get(payload.runId) ?? (payload.runId === standaloneRun.id ? standaloneRun : run)
          if (workbenchReadGate) await workbenchReadGate
          break
        case 'comparison.mode':
          run = { ...run, routes: run.routes.map(route => route.id === payload.routeId ? { ...route, taskMode: payload.mode } : route) }
          value = run
          break
        case 'comparison.cancel':
          assert.equal(payload.preparationOnly, true)
          value = saveProjectRun({...projectRuns.get(payload.runId), preparationCancelRequested: true})
          break
        case 'comparison.workbench.close':
          value = {status: 'retained'}
          break
        case 'comparison.cancelLayout':
          run = {...run, phase: 'cancelled', pendingLayout: undefined}
          value = run
          break
        case 'comparison.confirmLayout':
          assert.equal(payload.runId, run.id)
          run = { ...run, phase: 'ready', layout: payload.layout, waitingLayout: undefined, pendingLayout: undefined }
          value = run.id === 'agent-dirty-start' ? { ...run, phase: 'preparing' } : run
          break
        case 'comparison.git.status': {
          const next = nextMergeGitRead
          if (next) {
            nextMergeGitRead = undefined
            next.signal = init.signal
            await next.pending
            if (next.fail) throw new Error('无法读取 Git 状态')
          }
          const statuses = next?.statuses ?? worktreeGitStatus
          if (payload.routeId) {
            const snapshot = projectRuns.get(payload.runId) ?? (payload.runId === standaloneRun.id ? standaloneRun : run)
            const source = snapshot.routes.find(route => route.id === payload.routeId)
            assert.ok(source)
            const sessionIds = new Set([source.sessionId, ...snapshot.routes.filter(route =>
              (route.repoRoot ?? route.cwd) === snapshot.mergeTarget?.cwd).map(route => route.sessionId)])
            value = {source: next?.sourceBranch ? {...source, branch: next.sourceBranch} : source,
              target: snapshot.mergeTarget, sessionIds: [...sessionIds],
              sessions: Object.fromEntries(Object.entries(statuses).filter(([id]) => sessionIds.has(id)))}
          } else value = statuses
          break
        }
        case 'comparison.git.commit.preview':
          value = {branch: 'candidate-a', head: 'abc012345', fingerprint: 'reviewed-window-files',
            files: [{path: 'module.ts', staged: false, deleted: false}, {path: 'draft.txt', staged: false, deleted: false}]}
          break
        case 'comparison.git.commit.apply': value = {branch: 'candidate-a', head: 'def012345'}; break
        case 'comparison.git.inspect': value = gitStates.get(payload.cwd); break
        case 'comparison.git.initial.preview': {
          if (initialPreviewGate) await initialPreviewGate
          if (initialPreviewFailure) return { status: 400, text: async () => JSON.stringify({
            ok: false, error: { code: 'bad-request', message: '项目文件太多，请先在 Git 中确认首个提交。' } }) }
          const git = gitStates.get(payload.cwd)
          assert.ok(git && git.status !== 'ready')
          value = { ...git, ...(git.root !== git.cwd ? {requiredDirectory: git.cwd.slice(git.root.length + 1)} : {}),
            fingerprint: 'initial-files', files: initialPreviewFiles.get(payload.cwd) ?? [
            { path: 'app.js', selected: true }, { path: 'optional.txt', selected: true, staged: true },
          ] }
          break
        }
        case 'comparison.git.initial.commit': {
          const paths = new Map([
            [emptyGitRoot, []], ['/no-git-workbench', ['app.js']], ['/source/b', ['app.js', 'optional.txt']],
          ])
          assert.ok(paths.has(payload.cwd), 'only the confirmed project can receive a first commit')
          assert.deepEqual(payload, { cwd: payload.cwd, fingerprint: 'initial-files', paths: paths.get(payload.cwd) })
          value = { head: 'abcdef012345', branch: 'main' }
          gitStates.set(payload.cwd, { ...gitStates.get(payload.cwd), ...value, status: 'ready' })
          break
        }
        case 'comparison.implementation.prepare': {
          const current = projectRuns.get(payload.runId)
          if (!payload.initialCommit) return { status: 409, text: async () => JSON.stringify({ ok: false,
            error: { code: 'git-setup-required', message: '请确认首个 Git 提交。' } }) }
          assert.deepEqual(payload.initialCommit.paths, ['app.js'])
          const updated = { ...current, selection: { ...current.selection, sessionId: 'prepared-session' },
            routes: current.routes.map(route => route.id !== payload.routeId ? route : { ...route,
              sessionId: 'prepared-session', cwd: '/worktrees/prepared', implementationEnabled: true }) }
          value = { run: saveProjectRun(updated) }
          break
        }
        case 'comparison.task.adoption.preview': {
          assert.equal(payload.includeCleanup, false)
          taskAdoptionPreviewSignal = init.signal
          if (taskAdoptionPreviewGate) await taskAdoptionPreviewGate
          const current = projectRuns.get(payload.runId) ?? run
          const route = current.routes.find(route => route.id === payload.routeId)
          value = { kind: current.chatOnly ? 'text' : 'code', canApply: true, fingerprint: 'task-handoff',
            reply: route.result.replies.join('\n'), targetSessionId: current.sourceSessionId, targetCwd: current.sourceCwd,
            ...(current.chatOnly ? {} : { application: { files: ['file.txt'], patch: '+chosen change', canApply: true } }) }
          break
        }
        case 'comparison.task.adoption.confirm': {
          const current = projectRuns.get(payload.runId) ?? run
          assert.equal(payload.fingerprint, 'task-handoff')
          if (taskHandoffUnconfirmed) {
            taskHandoffUnconfirmed = false
            const interrupted = { ...current, taskAdoption: {kind: 'code', routeId: payload.routeId, resultId: payload.resultId} }
            if (projectRuns.has(current.id)) saveProjectRun(interrupted)
            else run = interrupted
            value = { run: interrupted, confirmed: false, sessionId: current.sourceSessionId, warning: '主线接收状态待确认' }
            break
          }
          const legacyCleanup = current.taskAdoption?.confirmedAt ? current.taskAdoption.cleanup : undefined
          assert.equal(payload.cleanupFingerprint, legacyCleanup?.fingerprint)
          const cleanup = legacyCleanup ? { removed: legacyCleanup.items.map(item => item.routeId), kept: [] } : undefined
          const updated = { ...current, selection: { routeId: 'mainline', sessionId: current.sourceSessionId },
            taskAdoption: { routeId: payload.routeId, resultId: payload.resultId, confirmedAt: date, fingerprint: 'task-handoff',
              kind: current.chatOnly ? 'text' : 'code', text: 'Selected reply', ...(cleanup ? { cleanup: {
                ...legacyCleanup, removed: cleanup.removed, completedAt: date,
              } } : {}) },
            routes: cleanup ? current.routes.filter(route => !cleanup.removed.includes(route.id)) : current.routes } 
          if (projectRuns.has(current.id)) saveProjectRun(updated)
          else run = updated
          value = { run: updated, confirmed: true, sessionId: current.sourceSessionId, cleanup }
          break
        }
        case 'comparison.task.adoption.recovery.preview':
          assert.deepEqual(payload, { runId: run.id })
          if (taskHandoffPreviewGate) await taskHandoffPreviewGate
          value = { fingerprint: 'handoff-recovery', code: 'applied', context: 'saved', targetCwd: run.sourceCwd,
            canContinue: true, canEnd: true }
          break
        case 'comparison.task.adoption.recovery.resolve':
          assert.deepEqual(payload, { runId: run.id, fingerprint: 'handoff-recovery', action: 'continue' })
          run = { ...run, taskAdoption: { ...run.taskAdoption, confirmedAt: date }, selection: { routeId: 'mainline', sessionId: run.sourceSessionId } }
          value = { run, confirmed: true, sessionId: run.sourceSessionId }
          break
        case 'comparison.git.launch': {
          assert.deepEqual(payload, { runId: run.id })
          assert.equal(gitStates.get(run.sourceCwd)?.status, 'ready')
          value = run = { ...run, gitSetupRequired: undefined, phase: 'ready',
            routes: run.routes.map(route => route.cwd ? route : { ...route, cwd: run.sourceCwd + '/tree-' + route.id, phase: 'idle' }) }
          break
        }
        case 'comparison.git.integration.preview':
          if (mergePreviewGate) await mergePreviewGate.promise
          if (failNextMergePreview) {
            failNextMergePreview = false
            throw new Error('无法预演合并')
          }
          if ((payload.runId.startsWith('merge-shortcut') || ['git-merge-run', 'git-merge-task'].includes(payload.runId)) &&
              !(piMergeOnly && payload.routeIds.length > 1)) {
            assert.deepEqual(payload.routeIds, ['a'])
            const target = payload.merge ? mergePreview.targets.find(item => item.branch === payload.merge.targetBranch) : mergePreview.target
            if (payload.merge) assert.deepEqual(payload.merge, { targetBranch: target.branch, targetCwd: target.cwd })
            const dirty = target.cwd === mergePreview.target.cwd && mergePreview.uncommitted
            const canApply = !dirty && !conflictPreview && (!mergePreview.included || payload.continueInTarget === true)
            const branch = projectRuns.get(payload.runId)?.routes.find(route => route.id === 'a')?.branch ?? 'candidate-a'
            value = { targets: mergePreview.targets, target, canApply,
              gitFingerprint: canApply ? 'git-preview-' + target.branch : undefined,
              fingerprint: canApply ? 'preview-' + target.branch : '', uncommitted: dirty || undefined,
              reason: dirty ? mergePreview.reason : undefined, steps: [{ ref: 'a', label: '窗口 1', branch,
                commit: 'source-head', status: dirty ? 'unavailable' : conflictPreview ? 'conflict' : mergePreview.included ? 'included' : 'clean',
                commits: mergePreview.commits, files: conflictPreview ? ['shared file.ts'] : mergePreview.files ?? [] }] }
            break
          }
          if (conflictPreview) {
            value = { target: { cwd: '/source/b', branch: 'main', head: 'initial-target' }, canApply: false, fingerprint: '',
              steps: payload.routeIds.map((ref, index) => ({ ref, label: ref, branch: 'work/' + ref, commit: 'source-' + ref,
                status: index === payload.routeIds.length - 1 ? 'conflict' : 'clean', files: ['shared file.ts'] })) }
            break
          }
          value = { target: { cwd: projectRuns.get(payload.runId)?.sourceCwd ?? '/source/b', branch: 'main', head: 'target' }, canApply: true,
            ...(mergeCleanupOnly ? { pushHint: 'git push origin main' } : {}),
            fingerprint: 'preview-' + payload.routeIds.join('-'),
            steps: payload.routeIds.map(ref => ({ ref, status: 'clean', files: [] })) }
          break
        case 'comparison.git.integration.apply':
          if (mergeApplyGate) await mergeApplyGate
          if (payload.runId.startsWith('merge-shortcut') || ['git-merge-run', 'git-merge-task'].includes(payload.runId)) {
            const current = projectRuns.get(payload.runId) ?? run
            const selectedTarget = payload.merge ? mergePreview.targets.find(item => item.branch === payload.merge.targetBranch) : mergePreview.target
            assert.equal(payload.fingerprint, 'preview-' + selectedTarget.branch)
            if (payload.merge) assert.deepEqual(payload.merge, {targetBranch: selectedTarget.branch, targetCwd: selectedTarget.cwd})
            assert.deepEqual(payload.routeIds, ['a'])
            if (alternativesCleanupOnly && integrationFailure) {
              value = { applied: false, steps: [], error: '预览后目标分支已变化。' }
              break
            }
            const target = alternativesCleanupOnly || (mainlineContinuationOnly && !mergePreview.included)
              ? { ...selectedTarget, head: advancedMergeHead } : selectedTarget
            const route = current.routes.find(route => route.id === 'a')
            const receipt = { id: 'integration-' + current.id, at: date, fingerprint: payload.fingerprint, target,
              before: selectedTarget.head, after: target.head,
              ...(payload.continueInTarget ? { continueInTarget: true,
                decisionId: current.selection?.decisionId ?? current.selection?.selectedAt } : {}),
              ...(current.id.endsWith('-advanced') ? { targetChanged: true } : {}),
              targetSessionId: mergePreview.targetSessionId,
              verification: mergePreview.testCommand ? {status: 'pending', command: mergePreview.testCommand, version: {head: target.head}} : undefined,
              sources: [{ routeId: 'a', commit: 'source-head', label: '窗口 1', included: mergePreview.included }],
              ...(current.entry === 'standalone' ? {continuationSource: { routeId: 'a', sessionId: route.sessionId,
                attempt: route.attempt, cwd: route.cwd, branch: route.branch, head: 'source-head',
                resultId: payload.continuationResultId }} : {}) }
            if (current.entry === 'task') run = { ...current, integrations: [receipt] }
            else saveProjectRun({ ...current, integrations: [receipt] })
            if (current.id.endsWith('-recovered') || alternativesCleanupOnly) throw new Error('合入响应中断')
            value = { applied: true, target, receipt, steps: [{ ref: 'a', status: mergePreview.included ? 'included' : 'merged' }] }
            break
          }
          if (payload.runId.startsWith('merge-cleanup-')) {
            const current = projectRuns.get(payload.runId)
            assert.equal(payload.fingerprint, 'preview-' + payload.routeIds.join('-'))
            assert.equal(payload.continuationResultId, undefined)
            if (integrationFailure) {
              value = { applied: false, steps: [], error: '预览后目标分支已变化。' }
              break
            }
            const target = { ...current.mergeTarget, head: 'merged' }
            const receipt = { id: 'integration-' + current.id, fingerprint: payload.fingerprint, at: date, target,
              sources: payload.routeIds.map(routeId => ({ routeId, label: current.routes.find(route => route.id === routeId).title,
                commit: 'source-' + routeId })) }
            saveProjectRun({ ...current, integrations: [receipt] })
            value = { applied: true, target, receipt, steps: payload.routeIds.map(ref => ({ ref, status: 'merged' })) }
            break
          }
          assert.equal(payload.fingerprint, 'preview-' + payload.routeIds.join('-'))
          value = { applied: true, steps: payload.routeIds.map(ref => ({ ref, status: 'merged' })),
            target: { cwd: '/source/b', branch: 'main', head: 'merged' } }
          run = { ...run, integrations: [...run.integrations ?? [], { id: payload.fingerprint,
            target: value.target, sources: payload.routeIds.map(routeId => ({ routeId, label: routeId, commit: 'abc12345' })) }] }
          break
        case 'comparison.git.integration.cleanup': {
          const current = projectRuns.get(payload.runId)
          const receipt = current?.integrations?.[0]
          assert.deepEqual(payload, { runId: current.id, integrationId: receipt.id })
          if (payload.runId === 'merge-shortcut-decision') {
            assert.deepEqual(receipt.sources.map(source => source.routeId), ['a'])
            assert.ok(receipt.continuation?.completedAt, 'continuation takes the original worktree context before cleanup')
            value = { removed: ['a'], kept: [] }
            break
          }
          assert.equal(payload.runId, 'merge-cleanup-remove')
          assert.deepEqual(receipt.sources.map(source => source.routeId), ['a', 'b'])
          if (requests.filter(request => request.method === method && request.payload.runId === current.id).length === 1) {
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'busy', message: '宿主暂时无法删除工作树。' } }) }
          }
          saveProjectRun({ ...current, routes: current.routes.map(route => route.id === 'a'
            ? releaseWorktree(route, 'merged-worktree') : route) })
          value = { removed: ['a'], kept: [{ routeId: 'b', reason: '工作树有未提交文件。' }] }
          break
        }
        case 'comparison.adoption.cleanup.preview': {
          const current = projectRuns.get(payload.runId) ?? (payload.runId === standaloneRun.id ? standaloneRun : run)
          assert.equal(current.id, payload.runId)
          assert.ok(current.routes.some(route => route.id === payload.routeId))
          if (failAdoptionAlternativesPreview && !payload.decisionId) {
            failAdoptionAlternativesPreview = false
            return { status: 503, text: async () => JSON.stringify({ ok: false,
              error: { code: 'network', message: '暂时无法核对其他窗口。' } }) }
          }
          value = { items: payload.decisionId ? adoptionRecoveryItems.filter(item => payload.routeIds?.includes(item.routeId))
            : alternativesPreview.filter(item => item.routeId !== payload.routeId) }
          break
        }
        case 'comparison.adoption.cleanup.apply': {
          const current = projectRuns.get(payload.runId)
          assert.equal(payload.runId, current.id)
          assert.equal(payload.routeId, current.selection.routeId)
          assert.equal(payload.decisionId, current.selection.decisionId)
          const items = payload.items.map(choice => {
            const item = (payload.recheck ? adoptionRecoveryItems : alternativesPreview).find(item => item.routeId === choice.routeId)
            assert.ok(item && item.routeId !== current.selection.routeId)
            assert.equal(choice.fingerprint, item.fingerprint)
            if (choice.branchFingerprint) assert.equal(choice.branchFingerprint, item.branchFingerprint)
            return { item, choice }
          })
          if (mainlineContinuationOnly) {
            const receipt = current.integrations?.[0]
            assert.ok(receipt?.continuation?.completedAt, 'requested merge and continuation finish before cleanup')
            assert.equal(receipt.continuation.sessionId, current.selection.sessionId)
          } else assert.equal(current.integrations, undefined, 'cleanup is independent of merge')
          const results = items.map(({ item, choice }) => ({ routeId: item.routeId, path: item.path, branch: item.branch,
            directoryRemoved: true, ...(choice.branchFingerprint && (adoptionRecoveryOnly && !payload.recheck
              ? { branchDeleted: false, reason: '本地分支已变化，已保留。' } : { branchDeleted: true })) }))
          saveProjectRun({ ...current, routes: current.routes.map(route => {
            const outcome = results.find(result => result.routeId === route.id)
            return !outcome ? route : outcome.branchDeleted ? { ...route, cleanedAt: date, purgedAt: date, purgedBranchRemoved: true }
              : releaseWorktree(route, 'released-' + route.id)
          }) })
          if (adoptionCleanupRefreshGate) workbenchReadGate = adoptionCleanupRefreshGate.promise
          value = { results }
          break
        }
        case 'comparison.git.integration.alternatives.preview':
          if (alternativesGate) await alternativesGate
          if (alternativesCleanupOnly) {
            assert.deepEqual(payload, { runId: 'merge-shortcut-alternatives', routeId: 'a', targetHead: mergePreview.target.head })
          }
          value = { items: alternativesPreview }
          break
        case 'comparison.git.integration.alternatives.cleanup': {
          const current = projectRuns.get(payload.runId)
          const receipt = current?.integrations?.[0]
          assert.equal(receipt?.target.head, advancedMergeHead, 'cleanup follows the completed merge')
          if (receipt.continueInTarget) {
            assert.equal(receipt.continuation?.sessionId, current.selection.sessionId, 'cleanup follows successful continuation')
            assert.equal(receipt.decisionId, current.selection.decisionId)
          }
          const [item] = alternativesPreview
          const {operationId, ...approved} = payload
          assert.ok(operationId)
          assert.deepEqual(approved, { runId: current.id, integrationId: receipt.id,
            items: [{ routeId: item.routeId, fingerprint: item.fingerprint, branchFingerprint: item.branchFingerprint }] })
          if (requests.filter(request => request.method === method && request.payload.runId === current.id).length === 1) {
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'busy', message: '正在处理同一工作区。' } }) }
          }
          saveProjectRun({ ...current, routes: current.routes.map(route => route.id === item.routeId
            ? { ...route, cleanedAt: date, purgedAt: date, purgedBranchRemoved: true } : route) })
          value = { results: [{ routeId: item.routeId, path: item.path, branch: item.branch, directoryRemoved: true, branchDeleted: true }] }
          break
        }
        case 'comparison.git.integration.continue': {
          const current = projectRuns.get(payload.runId)
          const receipt = current.integrations[0]
          const advanced = current.id.endsWith('-advanced')
          assert.deepEqual(payload, { runId: current.id, integrationId: receipt.id,
            ...(advanced ? { confirmedHead: advancedMergeHead } : {}) })
          const attempts = requests.filter(item => item.method === method && item.payload.runId === current.id).length
          if ((current.id.endsWith('-retry') || alternativesCleanupOnly) && attempts === 1) {
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'busy', message: '原窗口任务仍在运行。' } }) }
          }
          const sessionId = 'continued-' + current.id
          const decisionId = receipt.decisionId ?? 'continue-decision'
          value = { routeId: 'a', sessionId, run: saveProjectRun({ ...current,
            integrations: [{ ...receipt, ...(advanced ? {} : { targetSessionId: sessionId }),
              continuation: { sourceSessionId: receipt.continuationSource.sessionId, attempt: 2, atSeq: 15, completedAt: date,
                decisionId, sessionId } }],
            selection: { ...current.selection, decisionId, routeId: 'a', sessionId }, routes: current.routes.map(route => route.id === 'a'
              ? { ...route, sessionId, phase: 'idle', cwd: receipt.target.cwd, repoRoot: receipt.target.cwd, branch: receipt.target.branch,
                priorAttempts: [...route.priorAttempts ?? [], {sessionId: route.sessionId, dispatches: route.dispatches, result: route.result}],
                dispatches: [], result: undefined } : route) }) }
          if (mainlineContinuationOnly && receipt.sources[0].included && attempts === 1) throw new Error('接续响应中断')
          break
        }
        case 'comparison.git.continuation.preview': {
          const current = projectRuns.get(payload.runId)
          const receipt = current.merges?.[0] ?? current.integrations[0]
          assert.deepEqual(payload, { runId: current.id, receiptId: receipt.id })
          value = { ...receipt.target, head: advancedMergeHead }
          break
        }
        case 'comparison.git.merge.continue': {
          const current = projectRuns.get(payload.runId)
          const merge = current.merges[0]
          const advanced = current.id.endsWith('-advanced')
          assert.deepEqual(payload, { runId: current.id, mergeId: merge.id, ...(advanced ? { confirmedHead: advancedMergeHead } : {}) })
          if (current.id.endsWith('retry') && requests.filter(item => item.method === method && item.payload.runId === current.id).length === 1) {
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'busy', message: '目标工作树暂时忙。' } }) }
          }
          const sessionId = 'continued-' + current.id
          value = { routeId: merge.routeId, sessionId, run: saveProjectRun({ ...current,
            merges: [{ ...merge, ...(advanced ? {} : { targetSessionId: sessionId }),
              continuation: { sourceSessionId: routeA.sessionId, attempt: 2, atSeq: 15, completedAt: date, sessionId } }],
            selection: { ...current.selection, sessionId }, routes: current.routes.map(route => route.id === merge.routeId
              ? { ...route, sessionId, phase: 'idle', cwd: merge.target.cwd, repoRoot: merge.target.cwd, branch: merge.target.branch } : route) }) }
          break
        }
        case 'comparison.task.model.get':
          value = { managed: true, model: (run.routes.find(route => route.sessionId === payload.sessionId) ?? routeA).model }
          break
        case 'comparison.layout.model.select': {
          const selectedRun = [...projectRuns.values()].find(({ routes }) => routes.some(route => route.sessionId === payload.sessionId))
          assert.ok(selectedRun)
          const index = selectedRun.routes.findIndex(route => route.sessionId === payload.sessionId)
          const selected = payload.selection
          const slots = (standaloneSettings.layoutModels ??= {})[selectedRun.layout] ??= []
          slots[index] = selected
          saveProjectRun({ ...selectedRun, routes: selectedRun.routes.map((route, slot) => slot === index ? { ...route, model: selected } : route) })
          value = { selected }
          break
        }
        case 'comparison.worktree.list':
          worktreeListSignal = init.signal
          value = worktreeOptions ?? { git: true, projectWorktree: '/standalone', worktrees: [
            { path: '/standalone', branch: 'main' },
            { path: '/existing-feature', branch: 'feature/review', inUse: '窗口 1' },
            { path: '/standalone/b', branch: 'assist/window-b' },
          ] }
          if (worktreeOptionsGate) await worktreeOptionsGate
          break
        case 'comparison.worktree.resume': {
          assert.deepEqual(payload, {runId: 'detach-cleanup-ui', routeId: 'b'})
          const current = projectRuns.get(payload.runId)
          const route = current.routes.find(candidate => candidate.id === payload.routeId)
          assert.ok(route?.releasedWorktree)
          if (failWorktreeResume) {
            return {status: 409, text: async () => JSON.stringify({ok: false, error: {message: '原工作树路径已被占用。'}})}
          }
          value = saveProjectRun({...current, routes: current.routes.map(candidate => candidate === route
            ? {...candidate, releasedWorktree: undefined} : candidate)})
          break
        }
        case 'comparison.worktree.create':
          assert.deepEqual(payload, {runId: 'saved-pair', workspace: {mode: 'create'}})
          if (failWorktreeCreation) {
            failWorktreeCreation = false
            return {status: 409, text: async () => JSON.stringify({ok: false, error: {message: '分支名已存在。'}})}
          }
          value = {path: '/trees/new-tree', branch: 'feature/new-tree'}
          break
        case 'comparison.worktree.set': {
          if (payload.runId === 'saved-pair') {
            const create = payload.workspace.mode === 'create'
            const named = create && payload.workspace.branch
            assert.deepEqual(payload, {runId: 'saved-pair', routeId: 'c',
              workspace: {mode: create ? 'create' : 'current', ...(named && {branch: 'feature/named-third'})}})
            const pair = projectRuns.get(payload.runId)
            const path = named ? '/trees/named-third' : '/trees/new-third'
            const destination = create ? {cwd: path, repoRoot: path, branch: named || 'assist/new-third'}
              : {cwd: pair.sourceCwd, repoRoot: '/standalone'}
            value = saveProjectRun({...pair, routes: pair.routes.map(route => route.id === 'c'
              ? {...route, ...destination, workspace: payload.workspace} : route)})
            break
          }
          assert.deepEqual(payload, { runId: standaloneRun.id, routeId: 'b',
            workspace: { mode: 'existing', path: '/existing-feature' } })
          if (worktreeOccupied) {
            worktreeOccupied = false
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'in-use', message: '该工作树仍被其他会话使用。' } }) }
          }
          value = standaloneRun = { ...standaloneRun, routes: standaloneRun.routes.map((route) =>
            route.id === 'b' ? { ...route, sessionId: 'standalone-b-worktree-2', cwd: '/existing-feature',
              repoRoot: '/existing-feature', branch: 'feature/review', workspace: payload.workspace } : route) }
          break
        }
        case 'comparison.worktree.branch': {
          assert.deepEqual(payload, { runId: standaloneRun.id, routeId: 'b', branch: 'release' })
          if (switchBranchConflict) {
            switchBranchConflict = false
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'worktree-dirty', message: '当前工作树有未提交改动。' } }) }
          }
          value = standaloneRun = { ...standaloneRun, routes: standaloneRun.routes.map((route) =>
            route.id === 'b' ? { ...route, branch: payload.branch } : route) }
          const session = standaloneRun.routes.find(route => route.id === payload.routeId).sessionId
          worktreeGitStatus = { ...worktreeGitStatus, [session]: { branch: payload.branch, changed: 0, conflicts: 0, files: [] } }
          break
        }
        case 'comparison.dismiss':
          assert.equal(payload.runId, projectRun.id)
          value = projectRun = saveProjectRun({ ...projectRun, dismissedAt: date })
          break
        case 'comparison.dismiss.preview':
          assert.equal(payload.runId, projectRun.id)
          value = { items: endCleanupPreview }
          break
        case 'comparison.cleanup.progress':
          assert.equal(payload.operationId, endCleanupStatus?.operationId)
          value = endCleanupStatus.progress
          break
        case 'comparison.dismiss.cleanup': {
          assert.equal(payload.runId, projectRun.id)
          if (payload.endComparison) projectRun = saveProjectRun({ ...projectRun, dismissedAt: date })
          assert.ok(projectRun.dismissedAt, 'the host ends the comparison before applying cleanup')
          endCleanupAttempts++
          const results = payload.items.map(choice => {
            const item = endCleanupPreview.find(item => item.routeId === choice.routeId && item.worktreeId === choice.worktreeId)
            assert.equal(choice.fingerprint, item.fingerprint)
            if (choice.branchFingerprint) assert.equal(choice.branchFingerprint, item.branchFingerprint)
            const outcome = { routeId: item.routeId, ...(item.worktreeId && {worktreeId: item.worktreeId}), path: item.path, branch: item.branch }
            if (!item.worktreeId && item.routeId === 'c' && endCleanupAttempts === 1) {
              return { ...outcome, directoryRemoved: false, reason: '分支已变化，工作树已保留。' }
            }
            if (!item.worktreeId && item.routeId === 'c' && endCleanupAttempts === 2) {
              return { ...outcome, directoryRemoved: true, branchDeleted: false, reason: '本地分支暂时被占用。' }
            }
            return { ...outcome, directoryRemoved: true, ...(choice.branchFingerprint ? { branchDeleted: true } : {}) }
          })
          assert.ok(payload.operationId)
          if (endCleanupGate) {
            endCleanupStatus = {operationId: payload.operationId, progress: {
              dismissedAt: projectRun.dismissedAt, total: results.length, results: results.slice(0, 1), currentRouteId: 'd', complete: false,
            }}
            await endCleanupGate.promise
          }
          const removed = new Map(results.filter(result => result.directoryRemoved).map(result => [result.worktreeId ?? result.routeId, result]))
          projectRun = saveProjectRun({ ...projectRun, routes: projectRun.routes.map(route => {
            const outcome = removed.get(route.id)
            if (!outcome) return route
            if (outcome.branchDeleted) return { ...route, releasedWorktree: undefined, cleanedAt: date, purgedAt: date, purgedBranchRemoved: true }
            const released = releaseWorktree(route, 'released-' + route.id)
            released.releasedWorktree.dismissal = { runId: projectRun.id, routeId: route.id }
            if (outcome.branchDeleted === false) {
              released.releasedWorktree.branchDeletion = { fingerprint: 'original-branch-c', status: 'retained' }
            }
            return released
          }) })
          endCleanupPreview = endCleanupPreview.filter(item => !removed.has(item.worktreeId ?? item.routeId)).map(item => item.routeId === 'c'
            ? { ...item, fingerprint: 'fresh-worktree-c', branchFingerprint: 'fresh-branch-c' } : item)
          if (removed.get('c')?.branchDeleted === false) {
            endCleanupPreview.push({...removed.get('c'), title: '窗口 3', canRemove: false, canDeleteBranch: true,
              fingerprint: 'released-c', branchFingerprint: 'rechecked-branch-c'})
          }
          endCleanupStatus = {operationId: payload.operationId, progress: {total: results.length, results, complete: true}}
          if (endCleanupAttempts === 2) throw new Error('lost cleanup response after completion')
          value = { results, dismissedAt: projectRun.dismissedAt }
          break
        }
        case 'comparison.cleanup.project.delete.preview':
        case 'comparison.cleanup.project.delete': {
          let current = projectRuns.get('detach-cleanup-ui')
          assert.equal(payload.cwd, current.sourceCwd)
          if (method.endsWith('.preview') && !payload.id && failProjectCleanupPreview) {
            failProjectCleanupPreview = false
            return { status: 503, text: async () => JSON.stringify({ ok: false,
              error: { code: 'network', message: '暂时无法核对项目的工作树。' } }) }
          }
          const route = current.routes.find(route => route.id === 'b')
          if (payload.id) {
            assert.equal(payload.id, 'project-b')
            if (targetedWorktreePreviewGate) await targetedWorktreePreviewGate
          }
          if (method.endsWith('.delete')) {
            assert.deepEqual(payload.items, [{id: 'project-b', fingerprint: 'project-fingerprint-b',
              ...(payload.items[0]?.deleteBranch === true ? {deleteBranch: true, branchFingerprint: 'branch-fingerprint-b'} : {})}])
            if (payload.items[0].deleteBranch) {
              assert.equal(targetedWorktreeBranchEligible, true)
              if (rejectTargetedBranchDelete) {
                rejectTargetedBranchDelete = false
                return {status: 409, text: async () => JSON.stringify({ok: false,
                  error: {code: 'stale-preview', message: '本地分支状态已变化。'}})}
              }
            }
            assert.ok(route.detachedAt)
            current = saveProjectRun({...current, routes: current.routes.map(candidate => candidate.id === 'b'
              ? releaseWorktree(candidate, 'project-fingerprint-b') : candidate)})
            if (worktreeOptions) worktreeOptions = { ...worktreeOptions, worktrees: worktreeOptions.worktrees.filter(tree => tree.path !== route.cwd),
              branches: payload.items[0].deleteBranch ? worktreeOptions.branches?.filter(branch => branch !== route.branch) : worktreeOptions.branches }
          }
          value = {items: current.routes.filter(candidate => candidate.id === 'b' && candidate.detachedAt && !candidate.releasedWorktree).map(candidate => ({
            id: 'project-b', routeId: candidate.id, title: candidate.title, sessionId: candidate.sessionId, path: candidate.cwd,
            branch: candidate.branch, bytes: 128, files: 1, dirty: blockTargetedWorktreeDelete, canRemove: !blockTargetedWorktreeDelete,
            fingerprint: blockTargetedWorktreeDelete ? undefined : 'project-fingerprint-b', state: payload.id ? 'git' : 'detached',
            ...(payload.id && targetedWorktreeBranchEligible && !blockTargetedWorktreeDelete
              ? {canDeleteBranch: true, branchFingerprint: 'branch-fingerprint-b'} : {}),
            reason: blockTargetedWorktreeDelete ? '工作树有未提交改动，会保留。' : undefined,
          })), notice: method.endsWith('.delete') ? `已永久删除 1 棵工作树。${payload.items[0].deleteBranch
            ? `已删除本地分支 ${route.branch}。` : `已保留分支 ${route.branch}。`}` : undefined,
            deletedBranch: method.endsWith('.delete') && payload.items[0].deleteBranch ? route.branch : undefined}
          break
        }
        case 'comparison.cleanup.delete.preview': {
          if (payload.routeIds) {
            const current = projectRuns.get(payload.runId) ?? run
            if (current.id === 'detach-cleanup-ui' && paneWorktreePreviewGate) await paneWorktreePreviewGate
            value = {fingerprint: 'detached-worktrees', items: current.routes.filter(route => payload.routeIds.includes(route.id)).map(route => {
              const eligible = current.id === 'detach-cleanup-ui' && route.id === 'b'
              const dirty = eligible && blockPaneWorktreeDelete
              return {routeId: route.id, title: route.title, sessionId: route.sessionId, path: route.cwd, bytes: 128, files: 1,
                dirty, canRemove: eligible && !dirty && !route.cleanedAt && !route.releasedWorktree, purgedAt: route.purgedAt, branch: route.branch,
                fingerprint: eligible && !dirty ? 'fixture-worktree-b' : undefined,
                reason: dirty ? '工作树有未提交改动或本地文件，会保留。' : eligible ? undefined : '工作树保留。'}
            })}
            break
          }
          if (workbenchCleanupPreviewGate) await workbenchCleanupPreviewGate
          if (payload.runId === 'unified-task' && run.retainedWorktrees?.length) {
            const old = run.retainedWorktrees[0]
            value = {fingerprint: 'all-old-preview',
              items: [{worktreeId: old.id, routeId: old.routeId, title: old.title, sessionId: old.sessionId, path: old.path,
                bytes: 256, files: 1, dirty: false, canRemove: !old.quarantinePath, canRestore: Boolean(old.quarantinePath),
                canPurge: Boolean(old.quarantinePath), purgePending: old.purgePending,
                branch: 'legacy/keep-me', canDeleteBranch: true, branchFingerprint: 'legacy-branch',
                quarantinePath: old.quarantinePath, fingerprint: 'old-files'}]}
            break
          }
          if (payload.runId === 'saved-pair') {
            const pair = projectRuns.get(payload.runId)
            assert.equal(pair.appliedResult?.routeId, 'b')
            value = { fingerprint: 'pair-cleanup-fingerprint', items: pair.routes.map(route => ({
              routeId: route.id, sessionId: route.sessionId, path: route.cwd,
              bytes: route.id === 'c' ? 1024 : 0, files: route.id === 'c' ? 1 : 0, dirty: false, canRemove: route.id === 'c',
              fingerprint: route.id === 'c' ? 'pair-preview-c' : undefined,
            })) }
            break
          }
          if (payload.runId === 'unified-task') {
            const other = run.routes[2]
            assert.equal(run.taskAdoption?.routeId, 'a')
            value = { fingerprint: 'native-cleanup-fingerprint', items: [
              { routeId: other.id, sessionId: other.sessionId, path: other.cwd, bytes: 1024, files: 1,
                dirty: false, canRemove: !other.cleanedAt && !other.releasedWorktree, fingerprint: 'native-cleanup-b', purgedAt: other.purgedAt },
            ] }
            break
          }
          assert.deepEqual(payload, { runId: standaloneRun.id })
          const [a, b] = standaloneRun.routes
          value = { fingerprint: 'cleanup-fingerprint', items: [
            { routeId: a.id, sessionId: a.sessionId, path: a.cwd, bytes: 4096, files: 2, dirty: true,
              canRemove: false, reason: purgePending ? '永久删除尚未完成，可以继续删除。'
                : a.cleanedAt ? '已回收' : undefined,
              quarantinePath: a.quarantinePath, purgedAt: a.purgedAt, purgePending,
              fingerprint: a.cleanedAt ? purgePending ? 'remaining-fingerprint' : 'recycled-fingerprint' : undefined,
              canRestore: Boolean(a.quarantinePath && !a.purgedAt && !purgePending), canPurge: Boolean(a.quarantinePath && !a.purgedAt) },
            { routeId: b.id, sessionId: b.sessionId, path: b.cwd, bytes: 1024, files: 1, dirty: false,
              canRemove: false, reason: '路线仍在执行' },
          ] }
          break
        }
        case 'comparison.cleanup.delete':
          if (payload.runId === 'detach-cleanup-ui') {
            assert.deepEqual(payload, {runId: 'detach-cleanup-ui', routeIds: ['b'], items: [{routeId: 'b', fingerprint: 'fixture-worktree-b'}]})
            const current = projectRuns.get(payload.runId)
            assert.ok(current.routes.find(route => route.id === 'b').detachedAt)
            value = saveProjectRun({...current, routes: current.routes.map(route => route.id === 'b'
              ? releaseWorktree(route, 'fixture-worktree-b') : route)})
            break
          }
          assert.deepEqual(payload, {runId: 'unified-task', items: [{routeId: 'b', fingerprint: 'native-cleanup-b'}]})
          value = run = { ...run, routes: run.routes.map((route) => route.id === 'b'
            ? releaseWorktree(route, 'native-cleanup-b') : route) }
          break
        case 'comparison.cleanup.restore':
        case 'comparison.cleanup.purge': {
          if (payload.runId === 'unified-task' && run.retainedWorktrees?.length) {
            assert.equal(method, 'comparison.cleanup.purge')
            assert.equal(run.retainedWorktrees[0].purgePending, true)
            assert.deepEqual(payload, {runId: run.id, routeId: 'removed-window', worktreeId: 'old-only', fingerprint: 'old-files'})
            value = run = {...run, retainedWorktrees: [{...run.retainedWorktrees[0], quarantinePath: undefined, purgedAt: date}]}
            break
          }
          assert.deepEqual(payload, { runId: standaloneRun.id, routeId: 'a',
            fingerprint: purgePending ? 'remaining-fingerprint' : 'recycled-fingerprint' })
          if (method.endsWith('purge') && !purgePending) {
            purgePending = true
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'interrupted', message: '永久删除尚未完成。' } }) }
          }
          purgePending = false
          const [a, b] = standaloneRun.routes
          value = standaloneRun = { ...standaloneRun, routes: [method.endsWith('purge')
            ? { ...a, purgedAt: date, quarantinePath: undefined }
            : { ...a, cleanedAt: undefined, quarantinePath: undefined }, b] }
          break
        }
        case 'comparison.retry':
          if (payload.runId === 'cancel-preparing-ui') {
            const current = projectRuns.get(payload.runId)
            const route = current.routes.find(candidate => candidate.id === payload.routeId)
            assert.equal(route.phase, 'cancelled')
            assert.equal(route.cwd, undefined)
            value = saveProjectRun({ ...current, routes: current.routes.map(candidate => candidate === route
              ? { ...candidate, phase: 'idle', cwd: current.sourceCwd } : candidate) })
            break
          }
          assert.equal(payload.routeId, 'b')
          if (run.routes[1].dispatches.at(-1)?.hasAttachments) return { status: 400,
            text: async () => JSON.stringify({ ok: false, error: { code: 'bad-state', message: '此追问有附件，请重新上传后发送。' } }) }
          value = run = { ...run, routes: [routeA, { ...routeB, phase: 'running' }] }
          break
        case 'comparison.select':
          if (payload.runId.startsWith('merge-shortcut')) {
            const current = projectRuns.get(payload.runId)
            const selected = current.routes.find(route => route.id === payload.routeId)
            assert.ok(selected)
            const resultId = selected.result?.id ?? selected.restoredResult?.id
            assert.deepEqual(payload, { runId: current.id, routeId: selected.id, ...(resultId && { resultId }),
              ...(payload.continueCurrent && { continueCurrent: true }),
              ...(Object.hasOwn(payload, 'expectedDecisionId') && {
                expectedDecisionId: current.selection?.decisionId ?? current.selection?.selectedAt ?? null,
              }) })
            if (payload.runId.includes('-stale-') && !payload.continueCurrent) {
              return { status: 409, text: async () => JSON.stringify({ ok: false,
                error: { code: 'comparison-stale-result', message: '此窗口已有新进度。' } }) }
            }
            const selection = { routeId: selected.id, sessionId: selected.sessionId, resultId,
              selectedAt: new Date(Math.max(Date.parse('2026-11-10T12:03:00Z'), Date.parse(selected.result?.createdAt ?? date) + 1000)).toISOString(),
              decisionId: current.selection ? `decision-${current.id}-${selected.id}-${resultId}` : 'decision-' + current.id,
              replyBoundaries: current.routes.map(route => ({ sessionId: route.sessionId, seq: route.result?.endSeq ?? -1 })) }
            value = { run: saveProjectRun({ ...current, selection,
              ...(current.selection && { selectionHistory: [...current.selectionHistory ?? [], current.selection] }) }), sessionId: selection.sessionId }
            break
          }
          if (['adoption-chat', 'adoption-read-only', 'adoption-protected', 'adoption-with-worktree'].includes(payload.runId)) {
            assert.deepEqual(payload, { runId: payload.runId, routeId: 'a',
              resultId: 'latest', ...(payload.continueCurrent && { continueCurrent: true }),
              ...(Object.hasOwn(payload, 'expectedDecisionId') && { expectedDecisionId: null }) })
            const current = projectRuns.get(payload.runId)
            const selection = { routeId: 'a', sessionId: current.routes.find(route => route.id === 'a').sessionId, resultId: 'latest',
              selectedAt: date, decisionId: 'decision-' + current.id }
            value = { run: saveProjectRun({ ...current, selection }), sessionId: selection.sessionId }
            break
          }
          if (payload.runId === standaloneRun.id && payload.routeId !== 'mainline') {
            const route = standaloneRun.routes.find(item => item.id === payload.routeId)
            assert.ok(route)
            assert.equal(payload.resultId, route.result?.id ?? route.restoredResult?.id)
            const selection = { routeId: route.id, resultId: payload.resultId, sessionId: route.sessionId,
              selectedAt: date, decisionId: 'decision-' + standaloneRun.id }
            standaloneRun = { ...standaloneRun, selection }
            value = { run: standaloneRun, sessionId: route.sessionId }
            break
          }
          if (payload.routeId === 'mainline') {
            assert.deepEqual(payload, { runId: 'run-b', routeId: 'mainline' })
            run = { ...run, selection: { routeId: 'mainline', sessionId: 'B' } }
            value = { run, sessionId: 'B' }
            break
          }
          assert.equal(payload.routeId, 'a')
          assert.ok(['latest', 'implemented'].includes(payload.resultId))
          run = { ...run, selection: { routeId: 'a', resultId: payload.resultId, sessionId: 'candidate-a' } }
          value = { run, sessionId: routeA.sessionId }
          break
        case 'comparison.round.progress':
          value = await readRoundProgress(payload, init.signal)
          break
        case 'comparison.round.prepare': {
          const current = projectRuns.get(payload.runId) ?? (payload.runId === standaloneRun.id ? standaloneRun : run)
          assert.equal(payload.decisionId, current.selection.decisionId ?? current.selection.selectedAt)
          if (roundPrepareGate) await roundPrepareGate.promise
          if (rejectNextRound) {
            rejectNextRound = false
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'worktree-dirty', message: '请先提交已采纳的改动。' } }) }
          }
          const routeIds = current.routes.filter(route => route.id !== 'mainline' && !route.cleanedAt && !route.detachedAt && !route.releasedWorktree)
            .map(route => route.id)
          const previous = current.adoptionRound?.decisionId === payload.decisionId ? current.adoptionRound : undefined
          const requested = payload.routeIds ?? routeIds
          const routes = forkNextRound ? current.routes.map(route => !requested.includes(route.id) ||
            previous?.bindings[route.id]?.sessionId === route.sessionId ? route : {
            ...route, sessionId: 'fork-' + route.sessionId, branch: 'round/' + route.id, cwd: '/next/' + route.id,
            phase: 'idle', result: undefined, dispatches: [], attempt: route.attempt + 1,
            priorAttempts: [...route.priorAttempts ?? [], { ...route }],
          }) : current.routes
          forkNextRound = false
          if (attachWhilePreparing) {
            nativeDraftAttachments.set(attachWhilePreparing, ['pending-upload'])
            attachWhilePreparing = undefined
          }
          const bindings = Object.fromEntries(routes.filter(route => routeIds.includes(route.id)).map(route => [route.id,
            previous?.bindings[route.id]?.sessionId === route.sessionId ? previous.bindings[route.id]
              : {sourceSessionId: current.routes.find(source => source.id === route.id).sessionId,
                  ...(requested.includes(route.id) && {sessionId: route.sessionId})}]))
          value = { ...current, routes, adoptionRound: { ready: routeIds.every(id => Boolean(bindings[id].sessionId)),
            decisionId: payload.decisionId, routeIds, bindings } }
          if (projectRuns.has(current.id)) saveProjectRun(value)
          else if (current.id === standaloneRun.id) standaloneRun = value
          else run = value
          break
        }
        case 'comparison.followup.reserve': {
          const rejection = reserveFailures.shift()
          if (rejection === 'network') throw new Error('广播登记回执断线')
          if (rejection) return { status: 400, text: async () => JSON.stringify({ ok: false,
            error: { code: rejection, message: '套件模拟的登记拒绝' } }) }
          const current = projectRuns.get(payload.runId) ?? (payload.runId === standaloneRun.id ? standaloneRun : run)
          const existing = reservedSubmissions.get(payload.clientRequestId)
          const missing = !existing && projectRuns.get(payload.runId)?.routes
            .find(route => payload.routeIds.includes(route.id) && !route.model)
          if (missing) return { status: 400, text: async () => JSON.stringify({ ok: false,
            error: { code: 'model-required', message: `请先在${missing.title} 选择模型。` } }) }
          if (existing) assert.deepEqual(existing, payload)
          else reservedSubmissions.set(payload.clientRequestId, payload)
          value = { ...current, broadcasts: [{ id: payload.clientRequestId, createdAt: date }],
            routes: current.routes.map(route => payload.routeIds.includes(route.id) ? { ...route,
              dispatches: [...route.dispatches, { id: payload.clientRequestId + '-' + route.id,
                broadcastId: payload.clientRequestId, phase: 'not-sent' }] } : route) }
          if (loseBroadcastReservation) {
            loseBroadcastReservation = false
            throw new Error('广播登记回执断线')
          }
          break
        }
        case 'comparison.followup.deliver': {
            const { routeId, sessionId, dispatchId } = payload.delivery
            const current = projectRuns.get(payload.runId)
            assert.equal(current.routes.find(route => route.id === routeId).sessionId, sessionId)
            assert.equal(dispatchId, payload.clientRequestId + '-' + routeId)
            const error = payload.uploadErrors?.[routeId]
            const active = { ...current, question: payload.text,
              broadcasts: [{ id: payload.clientRequestId, routeIds: payload.routeIds, createdAt: date }],
              routes: current.routes.map(route => route.id === routeId ? { ...route,
                dispatches: [...route.dispatches, { id: dispatchId, broadcastId: payload.clientRequestId,
                  phase: error ? 'not-sent' : 'queued', error }] } : route) }
            projectRun = saveProjectRun(active)
            value = { accepted: true }
            break
        }
        case 'comparison.followup':
          if (payload.runId === 'independent-or-all') {
            value = run = { ...run, routes: run.routes.map(route => payload.routeIds.includes(route.id)
              ? { ...route, dispatches: [...route.dispatches, {broadcastId: payload.clientRequestId, phase: 'sent'}] } : route) }
            break
          }
          if (projectRuns.has(payload.runId)) {
            value = projectRun = saveProjectRun({ ...projectRuns.get(payload.runId), question: payload.text })
            break
          }
          if (payload.runId === standaloneRun.id) {
            value = standaloneRun = { ...standaloneRun, question: payload.text, routes: [
              { ...standaloneRoutes[0], phase: 'completed', result: { ...first, replies: ['独立路线结果'] } },
              { ...standaloneRoutes[1], phase: 'running' },
            ] }
            break
          }
          value = run = { ...run, routes: [
            { ...routeA, result: implemented, dispatches: [...routeA.dispatches,
              legacyImplementation, { question: 'Continue', result: implemented }] },
            run.routes[1],
          ] }
          break
        case 'comparison.application.preview':
          if (payload.runId === 'saved-pair') {
            const pending = nextApplicationPreview
            nextApplicationPreview = undefined
            if (pending) {
              pending.signal = init.signal
              await pending.gate
              if (pending.fail) return { status: 503, text: async () => JSON.stringify({
                ok: false, error: { code: 'unavailable', message: '暂时无法核对带回的改动。' },
              }) }
            }
            const pair = projectRuns.get(payload.runId)
            assert.deepEqual(payload, { runId: pair.id, routeId: 'b', resultId: 'latest', toMainline: true })
            value = { canApply: true, fingerprint: 'pair-target', targetCwd: pair.sourceCwd, targetBranch: 'main',
              targetSessionId: pair.routes[0].sessionId, files: ['module.ts'], patch: '+ standalone change' }
            break
          }
          assert.deepEqual(payload, { runId: run.id, routeId: 'a', resultId: run.nativeWorkbench ? 'latest' : 'implemented', toMainline: true })
          value = { canApply: !previewBlocked, fingerprint: 'current-target', targetCwd: '/source/b', targetBranch: 'main',
            files: ['module.ts'], patch: '+ validated change', reason: previewBlocked ? '目标文件有重叠改动' : undefined }
          break
        case 'comparison.application.apply':
          if (payload.runId === 'saved-pair') {
            const pair = projectRuns.get(payload.runId)
            assert.deepEqual(payload, { runId: pair.id, routeId: 'b', resultId: 'latest', fingerprint: 'pair-target', toMainline: true })
            const sessionId = pair.routes[0].sessionId
            value = { applied: true, sessionId, run: saveProjectRun({ ...pair,
              selection: { routeId: 'a', sessionId },
              appliedResult: { routeId: 'b', resultId: 'latest', appliedAt: date, targetSessionId: sessionId,
                verification: { command: 'npm test', status: 'pending' } } }) }
            break
          }
          assert.deepEqual(payload, { runId: run.id, routeId: 'a', resultId: run.nativeWorkbench ? 'latest' : 'implemented',
            fingerprint: 'current-target', toMainline: true })
          run = { ...run, selection: { routeId: 'mainline', sessionId: 'B' },
            appliedResult: { routeId: 'a', resultId: payload.resultId, appliedAt: date, ...(run.nativeWorkbench
              ? { verification: { command: 'npm test', status: 'pending' } } : {}) } }
          value = { applied: true, run, sessionId: 'B' }
          break
        case 'comparison.unselect': {
          assert.deepEqual(payload, { runId: run.id })
          run = { ...run, selection: undefined }
          value = { run, sessionId: 'newer-continuation' }
          break
        }
        case 'comparison.notifications': {
          const notification = notice
          await responseGate
          value = { run: notification?.id === payload.since ? undefined : notification, cursor: notification?.id }
          break
        }
        default: throw new Error('Unexpected API ' + method)
      }
      return { status: 200, text: async () => JSON.stringify({ ok: true, value }) }
    },
  }
  if (paneActionsOnly || roundProgressOnly) {
    globals.AbortSignal = class extends AbortSignal {
      static timeout(ms) {
        const controller = new AbortController()
        globals.setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), ms)
        return controller.signal
      }
    }
    const handleRequest = globals.fetch
    globals.fetch = (path, init) => {
      const reply = handleRequest(path, init)
      if (!roundPrepareGate || !path.endsWith('/comparison.round.prepare')) return reply
      const { signal } = init
      const gate = roundPrepareGate
      gate.signal = signal
      // The client may give up waiting while the host continues preparing worktrees.
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason)
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
        const delivered = gate.reply ? reply.then(async result => { await gate.reply.promise; return result }) : reply
        delivered.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
      })
    }
  }
  const { panels, sessionMenu: openWorkbenchMenu } = await loadClient(React, globals, layout, {
    get(name) {
      if (name === 'configForms' && nativeSidebarOnly) return { get(namespace) {
        assert.equal(namespace, 'ui-chat')
        return { getSnapshot: () => ({ value: { linkOpening } }) }
      } }
      if (name === 'contextMenus') return paneActionsOnly ? contextMenus : undefined
      if (name === 'workspaces') return { async create({path}) { return {path} } }
      if (name === 'modelDirectories') return { directoryFor }
      if (name === 'sidebarRightTabs') return { get: id => id === 'forge-changes' }
      if (name === 'sidebarRight') return { openResource(resource) {
        if (sidebarSeat !== mountedSession) throw new Error('sidebarRight: no session surface is mounted')
        reviewedResources.push(resource)
      },
        mounted: { getSnapshot: () => mountedSession, subscribe: () => () => {} } }
      if (name === 'uiWorkspace') return { openSession(sessionId) {
        mountedSession = sessionId
        if (nativeSidebarOnly) sidebarSeat = sessionId
        openedSessions.push(sessionId)
        layout.selectPanel(null)
      } }
      if (name !== 'conversation') return
      return { input: {
        for(binding) {
          if (!nativeInputQueue.has(binding.sessionId) && !nativeDraftAttachments.has(binding.sessionId)) return undefined
          return { state: { getSnapshot: () => ({
            draft: '', attachmentIds: nativeDraftAttachments.get(binding.sessionId) ?? [],
            phase: 'plain', queue: nativeInputQueue.get(binding.sessionId) ?? [],
          }) } }
        },
        requestDraftInitialization(binding, { prompt, whenDraftExists }) {
        assert.equal(whenDraftExists, 'append')
        if (binding.sessionId === 'candidate-a') candidateDraft += '\n\n' + prompt
        else if (binding.sessionId === 'paired-first') windowOneDraft += '\n\n' + prompt
        else {
          assert.equal(binding.sessionId, 'B')
          mainlineDraft += '\n\n' + prompt
        }
        return 'applied'
      } } }
    },
    fileUpload: { async upload(sessionId, file) {
      uploads.push({ sessionId, name: file.name })
      if (delayedUpload?.sessionId === sessionId) await delayedUpload.promise
      return { ok: true, value: { receiptId: 'uploaded-file' } }
    } },
    sessions: { list, binding(sessionId) { return { sessionId, ctx: { sessionId },
    } }, retain(sessionId) {
      retained.push(sessionId)
      return { sessionId, ready: Promise.resolve(), release() {} }
    } },
    effect(effect) { const dispose = effect(); if (dispose) disposers.push(dispose) },
    inject(names, register) {
      if (names[0] === 'uiWorkspace') return
      if (names[0] === 'uiSession') {
        register({ get: () => ({ sessionStatus: {
          getSnapshot: () => nativeSessionStatus,
          subscribe(listener) {
            nativeStatusListeners.add(listener)
            return () => nativeStatusListeners.delete(listener)
          },
        } }), effect(fn) { disposers.push(fn()) } })
        return
      }
      if (names[0] === 'inputTriggers') {
        assert.equal(names.length, 1)
        return
      }
      if (names[0] === 'remote') {
        assert.ok(names.slice(1).every(name => ['remote.session', 'remote.skills', 'remote.fileReferences', 'remote.workspaceFiles'].includes(name)))
        return
      }
      assert.ok(['commandUi', 'contextMenus'].includes(names[0]))
      register({ get: () => names[0] === 'contextMenus' ? contextMenus : { register: (spec) => {
        command = spec
        return () => {}
      } }, effect: (fn) => fn() })
    },
  })
  panelComponents = panels
  sessionMenu = openWorkbenchMenu
  try {
    if (nativeSidebarOnly) {
      unifiedHost = true
      const id = 'native-sidebar-links'
      const group = saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceAtSeq: -1,
        sourceSessionId: id, sourceCwd: '/standalone', layout: 'dual',
        routes: standaloneRoutes.map((route, index) => ({ ...route, title: '窗口 ' + (index + 1) })) }))
      savedGroups = [groupFor(group, true)]
      menuSessionId = group.routes[0].sessionId
      await settle()
      sessionMenuItem.props.onClick()
      await settle()
      assert.equal(selectedPanel, null, 'DSH mounts its native sidebar in the conversation layout')
      assert.ok(panelComponents.has('conversation'))
      const originalRetentions = [...retained]
      const nativePane = index => find(byName('窗口 ' + index), node => node.props['data-multipane-native-conversation'])
      const nativeActions = []
      function clickLink(index, tag) {
        const capture = nativePane(index).props.onClickCapture
        const link = { isConnected: true, classList: tag === 'button' ? ['_fileLink_13jw0_59'] : [],
          getAttribute: name => name === 'href' ? 'https://example.org/reference' : null,
          matches: selector => tag === 'a' ? selector.startsWith('a[href]') : selector.startsWith('button'),
          closest: () => link,
          click() {
            assert.equal(click(), false, 'replay reaches DSH without recapture')
            nativeActions.push({ tag, session: mountedSession })
          },
        }
        function click() {
          let consumed = false
          capture({ target: link, currentTarget: { contains: () => true }, button: 0,
            preventDefault() { consumed = true }, stopPropagation() {} })
          return consumed
        }
        return click()
      }
      assert.equal(clickLink(1, 'button'), true)
      advanceTime(0)
      assert.equal(clickLink(2, 'a'), true)
      advanceTime(0)
      linkOpening = 'new-tab'
      assert.equal(clickLink(1, 'a'), false, 'DSH owns external browser links')
      await settle()
      assert.deepEqual(nativeActions, [
        { tag: 'button', session: 'standalone-a' }, { tag: 'a', session: 'standalone-b' },
      ])
      assert.deepEqual(openedSessions, ['standalone-a', 'standalone-b'])
      assert.deepEqual(retained, originalRetentions)
      assert.equal(byName('请外援工作台').props['data-comparison-run'], id)
      layout.selectPanel(null)
      await settle()
      assert.equal(panelComponents.has('conversation'), false, 'ordinary DSH navigation releases the native seat')
      return
    }
    if (legacyTaskOnly) {
      unifiedHost = true
      previewBlocked = false
      run = makeRun({ entry: 'task', mainline: { ...mainline, children: [], phase: 'completed' }, routes: [
        { ...routeA, title: '窗口 1', result: implemented, dispatches: [
          { requestId: 'text', question: 'Text result', phase: 'completed', result: first },
          { requestId: 'code', question: 'Code result', phase: 'completed', result: implemented },
        ] },
      ] })
      savedGroups = [groupFor(run, true)]
      menuSessionId = run.routes[0].sessionId
      await settle()
      sessionMenuItem.props.onClick()
      await settle()
      assert.ok(byName('主线'))
      assert.ok(byName('窗口 1'))
      assert.ok(byName('广播输入框'), 'a candidate and its separate mainline are a two-pane layout')
      assert.ok(find(screen, node => node.props['data-layout'] === 'dual'))

      openLatestWindowResults()
      render()
      change(byName('窗口 1 的结果版本'), first.id)
      render()
      byText('把建议带回主线').props.onClick()
      await settle()
      assert.match(mainlineDraft, /Original reply$/)
      assert.ok(byName('主线'))

      openLatestWindowResults()
      render()
      change(byName('窗口 1 的结果版本'), implemented.id)
      render()
      byText('预览并带回主线').props.onClick()
      await settle()
      assert.ok(byName('应用预览'))
      byText('确认带回主线').props.onClick()
      await settle()
      assert.equal(run.appliedResult.resultId, implemented.id)
      assert.equal(run.selection.routeId, 'mainline')

      openLatestWindowResults()
      render()
      byName('采纳 · 窗口 1').props.onClick()
      await settle()
      const selection = requests.filter(({ method }) => method === 'comparison.select').at(-1)
      assert.deepEqual(selection.payload, { runId: run.id, routeId: 'a', resultId: implemented.id })
      assert.equal(run.selection.resultId, implemented.id)
      assert.ok(!requests.some(({ method }) => method === 'comparison.task.adoption.preview'))
      return
    }

    if (roundProgressOnly) {
      unifiedHost = true
      const fixtures = ['slow-round', 'other-workbench'].map(id => {
        const routes = standaloneRoutes.map(route => ({ ...route, sessionId: id + '-' + route.id }))
        const decisionId = id + '-decision'
        return saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceAtSeq: -1,
          sourceSessionId: id, sourceCwd: '/standalone', layout: 'dual', routes,
          ...(id === 'slow-round' && {
            selection: { decisionId, routeId: 'a', sessionId: routes[0].sessionId, selectedAt: date },
            adoptionRound: { decisionId, ready: false, routeIds: ['a', 'b'],
              bindings: { a: { sourceSessionId: 'old-a', sessionId: routes[0].sessionId }, b: { sourceSessionId: routes[1].sessionId } } },
          }) }))
      })
      savedGroups = fixtures.map(fixture => groupFor(fixture, true))
      async function openFixture(fixture) {
        menuSessionId = fixture.routes[0].sessionId
        await settle()
        sessionMenuItem.props.onClick()
        await settle()
        assert.equal(byName('请外援工作台').props['data-comparison-run'], fixture.id)
      }
      await openFixture(fixtures[0])
      if (roundProgressOnly === 'subset') {
        const current = projectRuns.get(fixtures[0].id)
        const routes = current.routes.map(route => route.id === 'b' ? {...route, phase: 'running'} : route)
        saveProjectRun({...current, routes, adoptionRound: undefined})
        await pollWorkbench()
        await settle()
        assert.ok(byText('在此分支上继续多窗口对话'), 'multi-window view offers explicit preparation')
        nativeDraftAttachments.set(routes[1].sessionId, ['old-window-attachment'])
        forkNextRound = true
        change(byName('广播消息'), '只发给窗口 1')
        render()
        byName('广播输入框').props.onSubmit({preventDefault() {}})
        await settle()
        assert.deepEqual(requests.find(request => request.method === 'comparison.round.prepare').payload.routeIds, ['a'])
        assert.deepEqual(requests.find(request => request.method === 'comparison.followup.reserve').payload.routeIds, ['a'])
        assert.ok(byText('继续准备本轮窗口'))
        assert.ok(progressIncludes('1/2'))
        assert.ok(progressIncludes('窗口 2'))
        assert.equal(projectRuns.get(current.id).routes[1].sessionId, routes[1].sessionId)
        return
      }
      roundPrepareGate = Promise.withResolvers()
      if (roundProgressOnly === 'disconnect') {
        readRoundProgress = () => { throw new Error('宿主连接中断') }
        byText('继续准备本轮窗口').props.onClick()
        await settle()
        for (let second = 0; second < 25 && !roundPrepareGate.signal.aborted; second++) {
          advanceTime(1000)
          await settle()
        }
        assert.equal(roundPrepareGate.signal.aborted, true, 'a sustained loss of contact releases the waiting client')
        assert.ok(find(screen, node => node.props.role === 'alert' &&
          node.children.some(child => typeof child === 'string' && child.includes('重试'))))
        assert.ok(progressIncludes('1/2'), 'the interrupted round retains its confirmed progress')
        assert.equal(byText('继续准备本轮窗口').props.disabled, false)
        rejectNextRound = true
        roundPrepareGate.resolve()
        roundPrepareGate = undefined
        await settle()
        const prepares = () => requests.filter(request => request.method === 'comparison.round.prepare')
        assert.equal(prepares().length, 1, 'losing the connection never starts another preparation by itself')
        byText('继续准备本轮窗口').props.onClick()
        await settle()
        assert.equal(prepares().length, 2)
        assert.equal(projectRuns.get(fixtures[0].id).adoptionRound.ready, true)
        assert.equal(roundProgress(), undefined)
        assert.ok(!requests.some(request => request.method.startsWith('comparison.followup')))
        return
      }
      const progressGate = Promise.withResolvers()
      let progressSignal
      readRoundProgress = (payload, signal) => {
        assert.deepEqual(payload, { runId: fixtures[0].id, decisionId: fixtures[0].selection.decisionId })
        progressSignal = signal
        return progressGate.promise
      }
      byText('继续准备本轮窗口').props.onClick()
      await settle()
      advanceTime(1000)
      await settle()
      assert.ok(progressSignal && !progressSignal.aborted, 'the pending read belongs to the first workbench')
      advanceTime(2000)
      await settle()
      const reads = () => requests.filter(request => request.method === 'comparison.round.progress')
      assert.equal(reads().length, 1, 'a slow read does not start overlapping polls')
      await openFixture(fixtures[1])
      assert.equal(progressSignal.aborted, true, 'navigating to a different workbench cancels the pending progress read')
      assert.equal(roundPrepareGate.signal.aborted, true, 'navigation also releases the client waiting for a slow preparation')
      progressGate.resolve({ runId: fixtures[0].id, decisionId: fixtures[0].selection.decisionId,
        ready: false, total: 2, readyCount: 1, activeRoute: { id: 'b', title: '上个工作台的窗口' } })
      roundPrepareGate.resolve()
      await settle()
      advanceTime(2000)
      await settle()
      assert.equal(reads().length, 1)
      assert.equal(roundProgress(), undefined)
      assert.equal(byName('请外援工作台').props['data-comparison-run'], fixtures[1].id)
      assert.ok(!requests.some(request => request.method.startsWith('comparison.followup')))
      return
    }

    if (paneActionsOnly) {
      unifiedHost = true
      const id = 'merge-shortcut-pane-actions'
      const target = { cwd: '/standalone', branch: 'main', head: 'a'.repeat(40) }
      const broadcastRound = { id: 'header-round', createdAt: '2026-11-10T12:01:00Z', question: '本轮请求',
        mode: 'queue', routeIds: ['a', 'b'] }
      const bOld = { ...latest, id: 'b-first-reply', adoptionRequest: { seq: 3 } }
      const forRound = (routeId, phase, result) => ({
        id: 'request-' + routeId, requestId: 'request-' + routeId, broadcastId: broadcastRound.id,
        createdAt: broadcastRound.createdAt, question: broadcastRound.question, phase, result,
      })
      const fixture = saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceAtSeq: -1,
        sourceSessionId: id, sourceCwd: target.cwd, layout: 'quad', question: '验证窗格快捷操作',
        broadcasts: [broadcastRound],
        mergeTarget: { ...target, repositoryIdentity: 'repository-id' },
        routes: [
          { ...routeA, title: '窗口 1', branch: 'candidate-a', dispatches: [forRound('a', 'completed', latest)] },
          { ...routeB, title: '窗口 2', branch: 'candidate-b', phase: 'running', dispatches: [forRound('b', 'running')] },
          { ...routeA, id: 'c', sessionId: 'older-window-c', title: '窗口 3', cwd: '/routes/c',
            dispatches: [{ id: 'older-request', origin: 'native', createdAt: date, phase: 'completed', result: latest }] },
          { ...routeB, id: 'd', sessionId: 'idle-window-d', title: '窗口 4', cwd: '/routes/d', phase: 'idle', error: undefined },
        ] }))
      savedGroups = [groupFor(fixture, true)]
      menuSessionId = fixture.routes[0].sessionId
      await settle()
      sessionMenuItem.props.onClick()
      await settle()
      assert.equal(toolsMenuTarget?.kind, 'qask.tools', 'the registered menu is requested from the host factory')
      assert.equal(byName('更多操作')?.type, 'summary', 'a missing host factory renders the local menu')
      assert.ok(byName('结束本次对比'))
      toolsFactoryAvailable = true
      render()
      assert.equal(byName('更多操作')?.props['data-host-menu'], true)
      assert.ok(toolsMenu.resolve(toolsMenuTarget.value).some(action => action.label === '结束本次对比'))
      toolsFactoryAvailable = false
      render()
      const adoption = window => byName(`采纳 · 窗口 ${window}`)
      assert.equal(adoption(1), undefined, 'a completed window waits for the other broadcast replies')
      const status = (window) => find(byName(`窗口 ${window}`),
        node => node.props.role === 'status' && node.props.className?.includes('__pane-status'))
      assert.deepEqual(status(1)?.children, ['已完成'])
      assert.deepEqual(status(2)?.children, ['回答中'])
      assert.equal(byName('转到原生停止控件 · 窗口 2'), undefined)
      assert.equal(status(3), undefined, 'an older reply does not appear in the latest round')
      assert.equal(status(4), undefined, 'a new idle pane has no status label')
      const singleRequest = { id: 'followup', origin: 'native', createdAt: '2026-11-10T12:02:00Z', phase: 'queued' }
      saveProjectRun({ ...fixture, routes: fixture.routes.map(route => route.id === 'c'
        ? { ...route, phase: 'queued', dispatches: [...route.dispatches, singleRequest] } : route) })
      await pollWorkbench()
      await settle()
      assert.deepEqual(status(3)?.children, ['已排队'])
      assert.deepEqual(status(2)?.children, ['回答中'], 'a newer send in another pane must not hide an active reply')

      const checkingDispatch = { ...forRound('b', 'running'), pendingReply: bOld }
      const checkingRun = saveProjectRun({ ...fixture, routes: fixture.routes.map(route => route.id === 'b'
        ? { ...route, dispatches: [checkingDispatch] } : route) })
      await pollWorkbench()
      await settle()
      assert.deepEqual(status(2)?.children, ['正在核对文件改动…'])
      assert.equal(adoption(2), undefined, 'the provisional reply does not make adoption available')
      saveProjectRun({ ...checkingRun, routes: checkingRun.routes.map(route => route.id === 'b'
        ? { ...route, dispatches: [checkingDispatch, { ...singleRequest, phase: 'running' }] } : route) })
      await pollWorkbench()
      await settle()
      assert.deepEqual(status(2)?.children, ['回答中'], 'an older provisional reply does not hide the next turn')

      const settledRun = saveProjectRun({ ...fixture, routes: fixture.routes.map(route =>
        route.id === 'b' ? { ...route, phase: 'completed', result: bOld, dispatches: [forRound('b', 'completed', bOld)] } : route) })
      await pollWorkbench()
      await settle()
      assert.equal(adoption(1).props['aria-haspopup'], 'dialog')
      assert.equal(adoption(2).props['aria-haspopup'], 'dialog')
      assert.equal(status(1), undefined, 'the action replaces the completed label')
      assert.equal(status(2), undefined, 'the running label goes away once that pane finishes')
      saveProjectRun({ ...settledRun, routes: settledRun.routes.map(route => route.id === 'c'
        ? { ...route, phase: 'queued', dispatches: [...route.dispatches, singleRequest] } : route) })
      await pollWorkbench()
      await settle()
      assert.equal(status(1), undefined)
      assert.ok(adoption(1), 'a newer native send does not hide a completed reply in another pane')
      assert.deepEqual(status(3)?.children, ['已排队'])
      saveProjectRun(settledRun)
      await pollWorkbench()
      await settle()
      assert.equal(byName('窗口操作 · 窗口 1'), undefined)
      assert.ok(byName('移出此窗口 · 窗口 1'))

      const mergeCalls = () => requests.filter(({ method, payload }) => method === 'comparison.git.integration.preview' && payload.runId === id)
      mergePreview = { target, targets: [target], files: ['src/a.ts'], commits: [{ id: 'abc12345', subject: 'Change A' }] }
      const contextTrigger = find(byName('窗口 1'), node => typeof node.props.onContextMenu === 'function')
      let prevented = false
      contextTrigger.props.onContextMenu({ clientX: 16, clientY: 32, preventDefault() { prevented = true }, stopPropagation() {} })
      assert.ok(prevented)
      assert.equal(openedPaneMenu.target.kind, 'qask.window')
      assert.deepEqual({ ...openedPaneMenu.point }, { x: 16, y: 32 })
      const actions = paneMenu.resolve(openedPaneMenu.target.value)
      const mergeAction = actions.find(action => action.label === '合入此窗口')
      assert.ok(mergeAction, 'the native window menu keeps single-window merge')
      await mergeAction.run()
      await settle()
      assert.equal(mergeCalls().length, 1)
      assert.deepEqual(mergeCalls()[0].payload.routeIds, ['a'])
      byText('取消').props.onClick()
      await settle()
      const grid = () => find(screen, node => Boolean(node.props['data-layout']))
      const assertFocusedWindow = (window, nextRound = false) => {
        assert.equal(grid().props['data-layout'], 'single')
        for (const number of [1, 2, 3, 4]) assert.equal(Boolean(byName(`窗口 ${number}`)), number === window)
        assert.equal(byName('窗口导航'), undefined)
        assert.ok(byText(nextRound ? nextRoundLabel : '显示其他 3 个窗口'))
      }
      const sessionIds = () => projectRuns.get(id).routes.map(route => route.sessionId)
      const originalSessions = sessionIds()
      const checkoutIdentity = () => projectRuns.get(id).routes.map(({ id, sessionId, cwd, branch }) => ({ id, sessionId, cwd, branch }))
      const originalCheckouts = checkoutIdentity()
      const originalGroupCount = projectRuns.size
      assert.equal(grid().props['data-layout'], 'quad')
      const selectCalls = () => requests.filter(({ method, payload }) => method === 'comparison.select' && payload.runId === id)
      const confirmButton = () => buttonIn(adoptionDialog(), '确认采纳')
      assert.equal(selectCalls().length, 0)
      byName('最大化窗口 · 窗口 1').props.onClick()
      await settle()
      assertFocusedWindow(1)
      assert.equal(selectCalls().length, 0)
      assert.equal(adoptionDialog(), undefined, 'maximizing never opens the adoption dialog')
      assert.equal(adoptedIndicator('窗口 1'), undefined)
      adoption(1).props.onClick()
      await settle()
      assert.ok(adoptionDialog(), 'the maximized window still opens the same adoption dialog')
      assert.equal(byName('合入 main').props.checked, false)
      assert.ok(byName('其他窗口'))
      assert.ok(confirmButton())
      assert.equal(selectCalls().length, 0)
      buttonIn(adoptionDialog(), '取消').props.onClick()
      await settle()
      assertFocusedWindow(1)
      byName('还原窗口 · 窗口 1').props.onClick()
      await settle()
      assert.equal(grid().props['data-layout'], 'quad')
      assert.equal(projectRuns.get(id).selection, undefined)

      focusedComposer = undefined
      adoption(1).props.onClick()
      await settle()
      assert.equal(grid().props['data-layout'], 'quad', 'opening the dialog in the grid does not maximize')
      assert.equal(selectCalls().length, 0, 'selection is untouched before confirmation')
      assert.equal(byName('合入 main').props.checked, false)
      await confirmPaneAdoption()
      assert.equal(selectCalls().length, 1)
      assert.deepEqual(selectCalls()[0].payload, { runId: id, routeId: 'a', resultId: latest.id,
        continueCurrent: true, expectedDecisionId: null })
      assert.equal(focusedComposer, '窗口 1')
      assert.equal(adoption(1), undefined)
      assert.ok(adoptedIndicator('窗口 1'))
      assert.equal(byName('窗口 1').props['data-adopted'], true)
      assert.ok(find(byName('窗口 1'), node => node.type === 'h2' && node.props['aria-description'] === '已采纳'))
      assertFocusedWindow(1, true)

      const applies = () => requests.filter(({ method, payload }) => method === 'comparison.git.integration.apply' && payload.runId === id)
      const cleanPreview = { ...mergePreview, targets: [target, { ...target, cwd: '/release', branch: 'release' }] }
      alternativesPreview = [{ routeId: 'b', title: '窗口 2', path: routeB.cwd, branch: 'candidate-b', canRemove: true,
        canDeleteBranch: true, fingerprint: 'd'.repeat(64), branchFingerprint: 'e'.repeat(64) }]
      worktreeGitStatus = { [routeA.sessionId]: { branch: 'candidate-a', changed: 1, conflicts: 0, includedInTarget: true,
        files: [{ path: 'src/a.ts', staged: false, unstaged: true, untracked: false, conflict: false }] } }
      await [...gitStatusIntervals.values()].at(-1)()
      await settle()
      mergePreview = { ...cleanPreview, reason: '所选窗口有未提交改动。',
        uncommitted: { cwd: routeA.cwd, sessionId: routeA.sessionId, files: ['src/a.ts'], truncated: false } }
      assert.equal(byName('合入主线 · 窗口 1'), undefined)
      await openPaneMenuAction('窗口 1', '合入主线')
      assert.deepEqual(mergeCalls().at(-1).payload.routeIds, ['a'])
      assert.equal(byName('合入到分支'), undefined)
      const gitSummary = byName('Git 合入预览')
      assert.ok(find(gitSummary, node => node.type === 'span' && node.children.includes('窗口 1')))
      assert.ok(find(gitSummary, node => node.type === 'code' && node.children.includes('main')))
      assert.ok(byName('未提交文件'))
      assert.ok(byText('请先提交「窗口 1」的改动。', 'p'))
      assert.equal(byText('确认合入并继续'), undefined)
      assert.equal(byText('合入后选项', 'summary'), undefined)
      assert.equal(byName('其他窗口'), undefined)
      assert.ok(!requests.some(({ method }) => method === 'comparison.git.integration.alternatives.preview'))
      assert.equal(applies().length, 0)
      worktreeGitStatus = {}
      mergePreview = cleanPreview
      byText('重新检查').props.onClick()
      await settle()
      assert.deepEqual(mergeCalls().at(-1).payload.routeIds, ['a'])
      assert.equal(byName('合入到分支'), undefined)
      assert.equal(applies().length, 0)
      assert.ok(byName('将合入的提交'))
      assert.ok(byName('改动文件'))
      assert.ok(!requests.some(({ method }) => method === 'comparison.git.integration.alternatives.preview'))
      await expandMergeOptions()
      assert.equal(byName('删除工作树目录 · 窗口 2').props.checked, false)
      assert.equal(byName('删除本地分支 · 窗口 2').props.checked, false)
      assert.equal(byText('确认合入并继续').props.disabled, false)
      byText('取消').props.onClick()
      await settle()
      assert.equal(applies().length, 0)
      assert.ok(!requests.some(({ method }) => method === 'comparison.git.integration.alternatives.cleanup'))
      assertFocusedWindow(1, true)

      const roundRequests = () => requests.filter(({ method, payload }) => method === 'comparison.round.prepare' && payload.runId === id)
      const broadcastRequests = () => requests.filter(({ method, payload }) => method.startsWith('comparison.followup') && payload.runId === id)
      const previousBroadcasts = broadcastRequests().length
      const progressRequests = () => requests.filter(({ method }) => method === 'comparison.round.progress')
      rejectNextRound = true
      byText(nextRoundLabel).props.onClick()
      await settle()
      assertFocusedWindow(1, true)
      assert.ok(find(screen, node => node.props.role === 'alert' && node.children.includes('请先提交已采纳的改动。')))
      advanceTime(1000)
      await settle()
      assert.equal(progressRequests().length, 0, 'a fast rejection never starts progress polling')
      assert.equal(roundProgress(), undefined)

      roundPrepareGate = Promise.withResolvers()
      let failProgressRead = true
      let currentProgress = { total: 4, readyCount: 0, ready: false }
      readRoundProgress = payload => {
        assert.deepEqual(payload, { runId: id, decisionId: projectRuns.get(id).selection.decisionId })
        if (failProgressRead) {
          failProgressRead = false
          throw new Error('进度查询暂时断线')
        }
        return { ...payload, ...currentProgress }
      }
      byText(nextRoundLabel).props.onClick()
      await settle()
      assert.equal(roundProgress(), undefined, 'fast preparations get time to finish before showing a progress indicator')
      assert.equal(byText(nextRoundLabel).props.disabled, true)
      advanceTime(1000)
      await settle()
      assert.ok(progressIncludes('正在准备新一轮'), 'a failed progress read leaves preparation running')
      assert.equal(find(roundProgress(), node => node.type === 'progress'), undefined, 'no measured progress is claimed yet')
      advanceTime(1000)
      await settle()
      assert.ok(progressIncludes('0/4'))
      assert.equal(progressIncludes('窗口 1'), undefined, 'a route is only named once the host identifies it')
      currentProgress = { ...currentProgress, readyCount: 1, activeRoute: { id: 'd', title: '窗口 4' } }
      advanceTime(1000)
      await settle()
      assert.ok(progressIncludes('1/4'))
      assert.ok(progressIncludes('窗口 4'), 'show the route the host is preparing, even if it is out of display order')
      const readsDuringPreparation = progressRequests().length
      roundPrepareGate.resolve()
      roundPrepareGate = undefined
      await settle()
      assert.equal(roundProgress(), undefined)
      advanceTime(2000)
      await settle()
      assert.equal(progressRequests().length, readsDuringPreparation, 'a finished preparation stops polling')
      assert.deepEqual(roundRequests().map(call => call.payload.decisionId), Array(2).fill(projectRuns.get(id).selection.decisionId))
      assert.equal(broadcastRequests().length, previousBroadcasts, 'returning to multiple windows never sends a message')
      for (const number of [1, 2, 3, 4]) assert.equal(byName(`选中 窗口 ${number} 作为广播对象`).props.checked, true)
      assert.equal(adoption(1), undefined)
      assert.ok(adoptedIndicator('窗口 1'))
      assert.equal(adoption(2), undefined)
      assert.deepEqual(status(2)?.children, ['本轮未采纳'])
      assert.ok(find(byName('窗口 2'), node => node.props['data-multipane-native-conversation'] === routeB.sessionId),
        'the unselected window retains its live composer and conversation')
      assert.equal(grid().props['data-layout'], 'quad')
      openLatestWindowResults()
      await settle()
      const oldBCard = byName('窗口 2 的结果')
      assert.ok(find(oldBCard, node => node.children.includes('本轮未采纳')))
      assert.equal(buttonIn(oldBCard, '采纳'), undefined)
      byText('返回对话').props.onClick()
      await settle()
      const adoptionCalls = requests.filter(({ method }) => method === 'comparison.select').length
      byName('最大化窗口 · 窗口 1').props.onClick()
      await settle()
      assertFocusedWindow(1)
      assert.ok(adoptedIndicator('窗口 1'))
      assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptionCalls)
      byText('显示其他 3 个窗口').props.onClick()
      await settle()
      assert.deepEqual(sessionIds(), originalSessions)
      assert.equal(projectRuns.size, originalGroupCount)
      assert.ok(!byName('移出此窗口 · 窗口 1') || byName('移出此窗口 · 窗口 1').props.disabled)
      const chosenRun = projectRuns.get(id)
      const updateReply = async (routeId, phase, dispatch, result) => {
        const current = projectRuns.get(id)
        saveProjectRun({ ...current, routes: current.routes.map(route => route.id === routeId
          ? { ...route, phase, result: result ?? route.result,
            dispatches: [...route.dispatches.filter(item => item.id !== dispatch.id), { ...dispatch, phase, result }] } : route) })
        await pollWorkbench()
        await settle()
      }
      const newRequest = { id: 'new-request-b', origin: 'native', createdAt: '2026-11-10T12:04:00Z', question: '继续细化 B' }
      for (const phase of ['queued', 'running', 'failed']) {
        await updateReply('b', phase, newRequest)
        assert.equal(adoption(2), undefined, `${phase} cannot re-enable adoption of the previous result`)
        assert.equal(selectCalls().length, 1)
      }
      const lateOldReply = { ...bOld, id: 'b-old-reply-recorded-late', endSeq: 19, createdAt: '2026-11-10T12:04:30Z' }
      await updateReply('b', 'completed', { ...newRequest, id: 'older-request-b', createdAt: broadcastRound.createdAt }, lateOldReply)
      assert.equal(adoption(2), undefined, 'a newly captured result cannot reuse a request from before the adoption')
      assert.deepEqual(status(2)?.children, ['本轮未采纳'])
      const completedRequest = { ...newRequest, id: 'completed-request-b', createdAt: '2026-11-10T12:05:00Z' }
      const bNew = { ...bOld, id: 'b-second-reply', endSeq: 30, adoptionRequest: { seq: 22 },
        createdAt: '2026-11-10T12:05:30Z', replies: ['第二轮 B'] }
      await updateReply('b', 'completed', completedRequest, bNew)
      assert.equal(adoption(2)?.props['aria-haspopup'], 'dialog', 'a completed native follow-up re-enables the same pane')
      openLatestWindowResults()
      await settle()
      change(byName('窗口 2 的结果版本'), bOld.id)
      await settle()
      assert.equal(buttonIn(byName('窗口 2 的结果'), '采纳'), undefined, 'the old version stays blocked when a new one is available')
      change(byName('窗口 2 的结果版本'), bNew.id)
      await settle()
      assert.ok(buttonIn(byName('窗口 2 的结果'), '采纳'))
      byText('返回对话').props.onClick()
      await settle()
      storage.set('qask:adoption-cleanup:' + id, JSON.stringify({ routeId: 'a', decisionId: chosenRun.selection.decisionId,
        operations: [{ routeId: 'c', deleteBranch: true }] }))
      focusedComposer = undefined
      adoption(2).props.onClick()
      await settle()
      assert.equal(byName('合入 main').props.checked, false)
      assert.equal(byName('删除工作树目录 · 窗口 2'), undefined, 'the adopted candidate is outside its own cleanup scope')
      assert.ok(buttonIn(adoptionDialog(), '核对上次清理'), 'a prior cleanup plan is visible before changing adoption')
      await confirmPaneAdoption()
      assert.deepEqual(selectCalls().at(-1).payload, { runId: id, routeId: 'b', resultId: bNew.id,
        continueCurrent: true, expectedDecisionId: chosenRun.selection.decisionId })
      assert.equal(focusedComposer, '窗口 2')
      assert.equal(adoption(2), undefined)
      assert.equal(byName('窗口 2').props['data-adopted'], true)
      assertFocusedWindow(2, true)
      byName('还原窗口 · 窗口 2').props.onClick()
      await settle()
      assert.equal(byName('窗口 1').props['data-adopted'], undefined)
      assert.equal(adoption(1), undefined)
      assert.deepEqual(status(1)?.children, ['本轮未采纳'])
      assert.equal(grid().props['data-layout'], 'quad')
      assert.deepEqual(sessionIds(), originalSessions)
      assert.deepEqual(checkoutIdentity(), originalCheckouts, 'multiple adoptions preserve each window’s checkout')
      assert.ok(!requests.some(({ method }) => method === 'comparison.adoption.cleanup.apply'),
        'a new adoption cannot execute cleanup approved for the previous result')
      assert.equal(projectRuns.get(id).selection.routeId, 'b')
      assert.equal(projectRuns.get(id).selectionHistory.at(-1).resultId, latest.id)
      assert.equal(byName('选中 窗口 1 作为广播对象').props.checked, false)
      assert.equal(byName('选中 窗口 2 作为广播对象').props.checked, true)

      const remountWorkbench = async () => {
        const panel = selectedPanel
        selectedPanel = 'closed-workbench'
        render()
        selectedPanel = panel
        await settle()
      }
      byName('最大化窗口 · 窗口 2').props.onClick()
      await settle()
      assertFocusedWindow(2)
      const beforeReopen = roundRequests().length
      await remountWorkbench()
      assertFocusedWindow(2)
      byText('显示其他 3 个窗口').props.onClick()
      await settle()
      assert.equal(roundRequests().length, beforeReopen, 'reopening a manually maximized window only restores its layout')

      const previousDecision = projectRuns.get(id).selection.decisionId
      byName('选中 窗口 1 作为广播对象').props.onChange({ currentTarget: { checked: true } })
      await settle()
      change(byName('广播消息'), '从本轮采纳的提交再比较')
      render()
      rejectNextRound = true
      byName('广播输入框').props.onSubmit({ preventDefault() {} })
      await settle()
      assert.equal(broadcastRequests().length, previousBroadcasts)
      assert.equal(byName('广播消息').props.value, '从本轮采纳的提交再比较', 'a failed automatic preparation preserves the draft')
      roundPrepareGate = Promise.withResolvers()
      const delayedReply = roundPrepareGate.reply = Promise.withResolvers()
      currentProgress = { total: 4, readyCount: 2, ready: false, activeRoute: { id: 'c', title: '窗口 3' } }
      const submit = byName('广播输入框').props.onSubmit
      const preparesBeforeRetry = roundRequests().length
      submit({ preventDefault() {} })
      submit({ preventDefault() {} })
      await settle()
      advanceTime(1000)
      await settle()
      assert.ok(progressIncludes('2/4'))
      assert.ok(progressIncludes('窗口 3'))
      for (let second = 0; second < 38; second++) {
        advanceTime(1000)
        await settle()
      }
      currentProgress = { ...currentProgress, readyCount: 3, activeRoute: { id: 'd', title: '窗口 4' } }
      advanceTime(1000)
      await settle()
      assert.equal(roundPrepareGate.signal.aborted, false, 'healthy round preparation outlives the default 35-second host request limit')
      assert.ok(progressIncludes('3/4'))
      assert.ok(progressIncludes('窗口 4'))
      assert.equal(roundRequests().length, preparesBeforeRetry + 1, 'a repeated submit shares the pending preparation')
      assert.equal(broadcastRequests().length, previousBroadcasts, 'no message is sent while worktrees are still being prepared')
      roundPrepareGate.resolve()
      await settle()
      assert.equal(broadcastRequests().length, previousBroadcasts, 'the client has not received confirmation yet')
      currentProgress = { total: 4, readyCount: 4, ready: true }
      advanceTime(1000)
      await settle()
      assert.equal(roundPrepareGate.signal.aborted, true, 'reading the committed round releases the wait for its delayed response')
      delayedReply.resolve()
      roundPrepareGate = undefined
      await settle()
      assert.equal(roundRequests().at(-1).payload.decisionId, previousDecision)
      const sent = broadcastRequests().slice(previousBroadcasts)
      assert.deepEqual(sent.map(call => call.method), ['comparison.followup.reserve', 'comparison.followup'])
      const [submission, delivery] = sent
      assert.equal(delivery.payload.clientRequestId, submission.payload.clientRequestId)
      assert.equal(submission.payload.roundDecisionId, previousDecision)
      assert.deepEqual([...submission.payload.routeIds].sort(), ['a', 'b'])
      assert.ok(requests.indexOf(submission) > requests.indexOf(roundRequests().at(-1)))
      const preparedCount = roundRequests().length
      change(byName('广播消息'), '再补充一个细节')
      render()
      byName('广播输入框').props.onSubmit({ preventDefault() {} })
      await settle()
      assert.equal(roundRequests().length, preparedCount, 'another broadcast in the prepared round reuses the worktrees')
      const bThird = { ...bNew, id: 'b-third-reply', endSeq: 45, adoptionRequest: { seq: 33 },
        createdAt: '2026-11-10T12:06:30Z', replies: ['第三轮 B'] }
      await updateReply('b', 'completed', { ...completedRequest, id: 'next-request-b', createdAt: '2026-11-10T12:06:00Z' }, bThird)
      assert.ok(adoption(2), 'a fresh result can also be adopted in the previously selected window')
      adoption(2).props.onClick()
      await settle()
      await confirmPaneAdoption()
      assert.deepEqual(selectCalls().at(-1).payload, { runId: id, routeId: 'b', resultId: bThird.id,
        continueCurrent: true, expectedDecisionId: previousDecision })
      assert.equal(projectRuns.get(id).selectionHistory.at(-1).resultId, bNew.id)
      assert.deepEqual(checkoutIdentity(), originalCheckouts)
      assert.equal(projectRuns.size, originalGroupCount)
      forkNextRound = true
      byText(nextRoundLabel).props.onClick()
      await settle()
      for (const [index, route] of projectRuns.get(id).routes.entries()) {
        const title = `窗口 ${index + 1}`
        assert.equal(route.priorAttempts.at(-1).sessionId, originalSessions[index])
        assert.ok(find(byName(title), node => node.props['data-multipane-native-conversation'] === route.sessionId))
        assert.ok(byName(title + ' 的工作树').props.title.includes(route.branch))
        assert.equal(byName('选中 ' + title + ' 作为广播对象').props.checked, true)
      }

      const switchedWindow = { ...settledRun.routes[3], sessionId: 'switched-window-d', cwd: '/routes/d-next',
        attempt: 2, workspaceAttempt: 2, inheritedThroughSeq: latest.endSeq, dispatches: [],
        priorAttempts: [{ sessionId: 'idle-window-d', cwd: '/routes/d', result: latest }] }
      const latestRun = projectRuns.get(id)
      const afterSwitch = saveProjectRun({ ...latestRun, routes: latestRun.routes.map(route => route.id === 'd'
        ? { ...switchedWindow, inheritedThroughSeq: latest.endSeq - 1 } : route) })
      await pollWorkbench()
      await settle()
      assert.equal(adoption(4), undefined, 'an old reply outside the inherited history cannot be adopted')

      saveProjectRun({ ...afterSwitch, routes: afterSwitch.routes.map(route => route.id === 'd' ? switchedWindow : route) })
      await pollWorkbench()
      await settle()
      assert.equal(adoption(4), undefined)
      assert.equal(selectCalls().length, 3, 'switching worktrees cannot re-enable adoption of an inherited old reply')
      assert.ok(find(byName('窗口 4'), node => node.props['data-multipane-native-conversation'] === switchedWindow.sessionId))
      assert.equal(grid().props['data-layout'], 'quad')
      assert.equal(projectRuns.size, originalGroupCount)

      const beforeExpansion = projectRuns.get(id)
      const added = { ...routeA, id: 'e', title: '窗口 5', sessionId: 'added-e', cwd: '/added/e' }
      saveProjectRun({ ...beforeExpansion, routes: [...beforeExpansion.routes, added] })
      await pollWorkbench()
      await settle()
      const recipient = number => byName(`选中 窗口 ${number} 作为广播对象`)
      const send = async text => {
        change(byName('广播消息'), text)
        render()
        byName('广播输入框').props.onSubmit({ preventDefault() {} })
        await settle()
      }
      assert.equal(recipient(5).props.disabled, false, 'a window added after the round began can join the broadcast')
      assert.equal(recipient(5).props.checked, false)
      recipient(4).props.onChange({ currentTarget: { checked: false } })
      await settle()
      const beforeExtension = roundRequests().length
      await send('只发给仍在原分支的窗口')
      assert.equal(roundRequests().length, beforeExtension)
      for (const number of [4, 5]) {
        recipient(number).props.onChange({ currentTarget: { checked: true } })
        await settle()
      }
      forkNextRound = true
      await send('让新窗口也参与')
      assert.equal(roundRequests().length, beforeExtension + 1)
      const extendedRun = projectRuns.get(id)
      assert.deepEqual(extendedRun.routes.slice(0, 3).map(route => route.sessionId),
        beforeExpansion.routes.slice(0, 3).map(route => route.sessionId))
      assert.equal(extendedRun.adoptionRound.bindings.d.sessionId, 'fork-' + switchedWindow.sessionId)
      assert.equal(extendedRun.adoptionRound.bindings.e.sessionId, 'fork-' + added.sessionId)
      const extendedBroadcast = broadcastRequests().filter(request => request.method === 'comparison.followup.reserve').at(-1)
      assert.deepEqual([...extendedBroadcast.payload.routeIds].sort(), ['a', 'b', 'c', 'd', 'e'])
      assert.ok(requests.indexOf(roundRequests().at(-1)) < requests.indexOf(extendedBroadcast))

      const partial = { ...extendedRun.adoptionRound, ready: false, bindings: {
        ...extendedRun.adoptionRound.bindings, e: { sourceSessionId: extendedRun.routes.at(-1).sessionId },
      } }
      saveProjectRun({ ...extendedRun, adoptionRound: partial })
      await remountWorkbench()
      assert.ok(byText('继续准备本轮窗口'))
      assert.ok(progressIncludes('4/5'), 'a partially prepared round restores its durable progress after reopening')
      assert.equal(progressIncludes('窗口 5'), undefined, 'the remaining window is pending until preparation resumes')
      assert.ok(find(byName('窗口 5'), node => node.props['data-multipane-history-only'] === true))
      assert.equal(find(byName('窗口 1'), node => node.props['data-multipane-history-only'] === true), undefined)
      assert.ok(find(byName('窗口 5'), node => node.children.includes('本轮工作树准备好后即可继续输入。')))
      const broadcastsBeforeResume = broadcastRequests().length
      byText('继续准备本轮窗口').props.onClick()
      await settle()
      assert.equal(byText('继续准备本轮窗口'), undefined)
      assert.equal(find(byName('窗口 5'), node => node.props['data-multipane-history-only'] === true), undefined)
      assert.equal(broadcastRequests().length, broadcastsBeforeResume, 'recovering a partial round does not send a draft')

      const previousRound = projectRuns.get(id)
      const oldSession = previousRound.routes.at(-1).sessionId
      saveProjectRun({ ...previousRound, selection: { ...previousRound.selection, decisionId: 'next-draft-round' } })
      await pollWorkbench()
      await settle()
      nativeDraftAttachments.set(oldSession, ['pending-upload'])
      const beforeDraft = roundRequests().length
      await send('附件处理好后再比较')
      assert.equal(roundRequests().length, beforeDraft, 'an attachment in another window blocks the fork before writing')
      assert.ok(byText('打开原会话'), 'the original composer is reachable when it has an attachment')
      nativeDraftAttachments.delete(oldSession)
      attachWhilePreparing = oldSession
      forkNextRound = true
      await send('附件处理好后再比较')
      assert.equal(roundRequests().length, beforeDraft + 1)
      assert.notEqual(projectRuns.get(id).routes.at(-1).sessionId, oldSession)
      assert.equal(broadcastRequests().length, broadcastsBeforeResume)
      assert.equal(byName('广播消息').props.value, '附件处理好后再比较')
      byText('打开原会话').props.onClick()
      await settle()
      assert.equal(openedSessions.at(-1), oldSession, 'an attachment added during the fork opens its original session')
      return
    }
    if (mainlineContinuationOnly) {
      unifiedHost = true
      const target = { cwd: '/standalone', branch: 'main', head: 'a'.repeat(40), repositoryIdentity: 'repository-id' }
      const fixtures = [true, false].map(included => {
        const id = `merge-shortcut-adopted-${included ? 'included' : 'incoming'}`
        const branch = `codex/assist/window-${included ? 'included' : 'incoming'}`
        const source = { ...routeA, title: '窗口 1', branch, repoRoot: routeA.cwd,
          allocatedWorktree: { path: routeA.cwd, branch, createdBranch: branch, linked: { ready: true, repoRoot: target.cwd } },
          ...(included ? { phase: 'idle', result: undefined, dispatches: [] } : {}) }
        const alternative = { ...routeB, title: '窗口 2', branch: 'codex/assist/other' }
        const run = saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceAtSeq: -1,
          sourceSessionId: id, sourceCwd: target.cwd, layout: 'dual', question: id, mergeTarget: target,
          routes: [source, alternative], ...(included ? { selection: { decisionId: 'adopted-' + id,
            routeId: source.id, sessionId: source.sessionId } } : {}) }))
        return { run, source, alternative, included }
      })
      savedGroups = fixtures.map(({ run }) => groupFor(run, true))
      layout.selectPanel('multipane')
      await settle()
      for (const { run, source, alternative, included } of fixtures) {
        worktreeGitStatus = { [source.sessionId]: { branch: source.branch, changed: 0, conflicts: 0, files: [], includedInTarget: included } }
        mergePreview = { target, targets: [target], included,
          ...(included ? {} : { files: ['src/a.ts'], commits: [{ id: 'abc12345', subject: 'Change A' }] }) }
        alternativesPreview = [{ routeId: alternative.id, title: alternative.title, path: alternative.cwd, branch: alternative.branch,
          canRemove: true, canDeleteBranch: true, fingerprint: 'd'.repeat(64), branchFingerprint: 'e'.repeat(64) }]
        byName('工作台列表').props.onClick()
        await settle()
        find(screen, node => node.type === 'button' && node.props.title === run.question).props.onClick()
        await settle()
        byName('最大化窗口 · 窗口 1').props.onClick()
        await settle()
        await [...gitStatusIntervals.values()].at(-1)()
        await settle()

        const calls = action => requests.filter(({ method, payload }) => method === `comparison.git.integration.${action}` && payload.runId === run.id)
        const continuation = { runId: run.id, routeIds: [source.id], continueInTarget: true }
        assert.equal(calls('apply').length, 0)
        assert.equal(calls('continue').length, 0)
        if (included) {
          assert.ok(adoptedIndicator('窗口 1'))
          assert.equal(byName('合入主线 · 窗口 1'), undefined, 'the adoption indicator stays in the header')
          await openPaneMenuAction('窗口 1', '合入主线')
          assert.deepEqual(calls('preview').at(-1).payload, continuation)
        } else {
          byName('采纳 · 窗口 1').props.onClick()
          await settle()
          assert.ok(adoptionDialog())
          assert.equal(byName('合入 main').props.checked, false)
          assert.equal(calls('preview').length, 0, 'the confirmation does not request a merge until selected')
          byName('合入 main').props.onChange({ currentTarget: { checked: true } })
          await settle()
          assert.deepEqual(calls('preview').at(-1).payload, { ...continuation, beforeAdoption: true })
          assert.equal(projectRuns.get(run.id).selection, undefined)
        }
        let finishAlternatives
        if (included) {
          assert.equal(calls('alternatives.preview').length, 0)
          alternativesGate = new Promise(resolve => { finishAlternatives = resolve })
          await expandMergeOptions()
          assert.equal(calls('alternatives.preview').length, 1)
          assert.equal(byText('回到主线继续').props.disabled, false, 'optional cleanup reads never block a keep-all merge')
        } else {
          const cleanupChoice = byName('删除工作树目录 · 窗口 2')
          assert.equal(cleanupChoice.props.checked, false)
          assert.equal(byName('删除本地分支 · 窗口 2').props.checked, false)
          assert.ok(find(byName('其他窗口'), node => node === cleanupChoice))
          cleanupChoice.props.onChange({ currentTarget: { checked: true } })
          await settle()
          const branchChoice = byName('删除本地分支 · 窗口 2')
          assert.equal(branchChoice.props.checked, false)
          branchChoice.props.onChange({ currentTarget: { checked: true } })
          await settle()
        }
        const confirm = buttonIn(included ? byName('合入主线') : adoptionDialog(), included ? '回到主线继续' : '确认采纳并合入')
        assert.ok(confirm)
        assert.equal(confirm.props.disabled, false)
        if (!included) {
          mergePreviewGate = Promise.withResolvers()
          adoptionCleanupRefreshGate = Promise.withResolvers()
        }
        confirm.props.onClick()
        if (!included) {
          render()
          assert.equal(buttonIn(adoptionDialog(), '正在核对合入…').props.disabled, true)
          await settle()
          assert.equal(buttonIn(adoptionDialog(), '正在核对合入…').props.disabled, true)
          assert.equal(calls('apply').length, 0)
          const writing = Promise.withResolvers()
          mergeApplyGate = writing.promise
          mergePreviewGate.resolve()
          mergePreviewGate = undefined
          await settle()
          assert.equal(buttonIn(adoptionDialog(), '正在合入到 main…').props.disabled, true)
          writing.resolve()
          mergeApplyGate = undefined
        }
        await settle()
        if (!included) {
          assert.equal(adoptionDialog(), undefined, 'the receipt replaces the confirmation dialog')
          await verifyAdoptionCleanupRefresh(run.id)
        } else {
          finishAlternatives()
          alternativesGate = undefined
          await settle()
          assert.equal(byName('合入主线'), undefined, 'a late optional preview cannot reopen the completed dialog')
        }
        const confirmedContinuation = { ...continuation, ...(!included && { continuationResultId: source.result.id }) }
        assert.deepEqual(calls('preview').at(-1).payload, confirmedContinuation)
        assert.deepEqual(calls('apply').map(({ payload }) => payload), [{ ...confirmedContinuation, fingerprint: 'preview-main' }])
        assert.equal(calls('continue').length, 1)
        assert.equal(calls('cleanup').length + calls('alternatives.cleanup').length, 0)
        const adoptionCleanup = requests.filter(({ method, payload }) => method === 'comparison.adoption.cleanup.apply' && payload.runId === run.id)
        assert.equal(adoptionCleanup.length, included ? 0 : 1)
        const resumedRun = projectRuns.get(run.id)
        assert.equal(resumedRun.routes[0].cwd, target.cwd)
        assert.equal(resumedRun.selection.sessionId, 'continued-' + run.id)
        assert.ok(find(byName('窗口 1'), node => node.props['data-multipane-native-conversation'] === resumedRun.selection.sessionId))
        assert.ok(adoptedIndicator('窗口 1'))
        assert.equal(byName('合入主线 · 窗口 1'), undefined)
        assert.equal(resumedRun.integrations[0].after, included ? target.head : advancedMergeHead)
        assert.equal(resumedRun.routes[1].sessionId, alternative.sessionId)
        assert.equal(Boolean(resumedRun.routes[1].purgedBranchRemoved), !included)
        assert.equal(requests.some(({ method, payload }) => method === 'comparison.followup' && payload.runId === run.id), false)
      }
      return
    }
    if (alternativesCleanupOnly || adoptionCleanupOnly || adoptionConflictOnly || adoptionRecoveryOnly) {
      unifiedHost = true
      const id = adoptionCleanupOnly ? 'merge-shortcut-adoption-cleanup' : adoptionConflictOnly ? 'merge-shortcut-adoption-conflict'
        : adoptionRecoveryOnly ? 'merge-shortcut-adoption-recovery' : 'merge-shortcut-alternatives'
      const target = { cwd: '/standalone', branch: 'main', head: 'a'.repeat(40), repositoryIdentity: 'repository-id' }
      const routes = (adoptionCleanupOnly || adoptionRecoveryOnly ? ['a', 'b', 'c', 'd'] : ['a', 'b', 'c']).map((routeId, index) => {
        const cwd = `/standalone/${routeId}`
        const branch = `candidate-${routeId}`
        return { ...routeA, id: routeId, title: `窗口 ${index + 1}`, sessionId: `alternatives-${routeId}`, cwd, repoRoot: cwd,
          branch, allocatedWorktree: { path: cwd, branch, createdBranch: branch, linked: { ready: true, repoRoot: target.cwd } } }
      })
      const fixture = saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceAtSeq: -1,
        sourceSessionId: id, sourceCwd: target.cwd, mergeTarget: target, layout: routes.length === 4 ? 'quad' : 'triple', question: id, routes }))
      mergePreview = { target, targets: [target], files: ['src/a.ts'] }
      const [source, clean, dirty, extra] = routes
      const dirtyReason = '工作树有未提交改动，已保留。'
      const cleanupEvidence = (route, fingerprint, branchFingerprint) => ({ routeId: route.id, title: route.title, path: route.cwd,
        branch: route.branch, canRemove: true, fingerprint, canDeleteBranch: true, branchFingerprint })
      alternativesPreview = [
        { ...cleanupEvidence(clean, 'b'.repeat(64), 'c'.repeat(64)), unmergedCommits: 1 },
        adoptionRecoveryOnly ? cleanupEvidence(dirty, 'd'.repeat(64), 'e'.repeat(64))
          : { routeId: dirty.id, title: dirty.title, path: dirty.cwd, branch: dirty.branch, canRemove: false, reason: dirtyReason },
        ...(extra ? [cleanupEvidence(extra, 'f'.repeat(64), 'a'.repeat(64))] : []),
      ]
      savedGroups = [groupFor(fixture, true)]
      async function reopenGroup() {
        menuSessionId = source.sessionId
        await settle()
        sessionMenuItem.props.onClick()
        await settle()
      }
      await reopenGroup()
      byName('采纳 · 窗口 1').props.onClick()
      await settle()
      const callsFor = (method) => requests.filter(request => request.payload.runId === id && request.method === method)
      const check = (input, checked = true) => input.props.onChange({ currentTarget: { checked } })
      const directory2 = () => byName('删除工作树目录 · 窗口 2')
      const branch2 = () => byName('删除本地分支 · 窗口 2')
      if (adoptionCleanupOnly) {
        const methods = () => requests.filter(({ payload }) => payload.runId === id).map(({ method }) => method)
        const choices = byName('其他窗口')
        assert.ok(choices)
        const retryAlternatives = buttonIn(choices, '重新检查其他窗口')
        assert.equal(retryAlternatives.props.disabled, false)
        retryAlternatives.props.onClick()
        await settle()
        assert.equal(callsFor('comparison.adoption.cleanup.preview').length, 2)
        assert.equal(buttonIn(byName('其他窗口'), '重新检查其他窗口'), undefined)
        assert.equal(byName('合入 main').props.checked, false)
        assert.equal(directory2().props.checked, false)
        assert.equal(branch2().props.checked, false)
        assert.equal(branch2().props.disabled, true)
        assert.equal(byName('删除工作树目录 · 窗口 3'), undefined)
        assert.ok(find(byName('其他窗口'), node => node.children.includes(dirtyReason)))
        check(byName('全选可删除的工作树目录'))
        await settle()
        assert.equal(directory2().props.checked, true)
        assert.equal(branch2().props.checked, false)
        assert.equal(branch2().props.disabled, false)
        assert.equal(byName('删除工作树目录 · 窗口 4').props.checked, true)
        assert.equal(byName('删除本地分支 · 窗口 4').props.checked, false)
        assert.ok(!methods().includes('comparison.select') && !methods().includes('comparison.adoption.cleanup.apply'))
        adoptionCleanupRefreshGate = Promise.withResolvers()
        await confirmPaneAdoption()
        await verifyAdoptionCleanupRefresh(id)
        const selected = projectRuns.get(id)
        assert.ok(adoptedIndicator('窗口 1'))
        assert.deepEqual(methods().filter(method => ['comparison.select', 'comparison.adoption.cleanup.apply'].includes(method)),
          ['comparison.select', 'comparison.adoption.cleanup.apply'])
        assert.ok(!methods().some(method => method.startsWith('comparison.git.integration.')))
        assert.deepEqual(callsFor('comparison.adoption.cleanup.apply')[0].payload.items, [
          { routeId: 'b', fingerprint: 'b'.repeat(64) }, { routeId: 'd', fingerprint: 'f'.repeat(64) },
        ])
        assert.equal(selected.selection.routeId, source.id)
        assert.equal(selected.routes[0].cleanedAt, undefined)
        assert.equal(Boolean(selected.routes[1].releasedWorktree), true)
        assert.equal(selected.routes[1].purgedBranchRemoved, undefined)
        assert.equal(selected.routes[2].cleanedAt, undefined)
        assert.equal(Boolean(selected.routes[3].releasedWorktree), true)
        assert.equal(selected.routes[3].purgedBranchRemoved, undefined)
        assert.deepEqual(selected.routes.map(route => route.sessionId), routes.map(route => route.sessionId))
        return
      }
      if (adoptionConflictOnly) {
        const previews = () => callsFor('comparison.git.integration.preview')
        const pending = () => buttonIn(adoptionDialog(), '确认采纳并合入')
        const refresh = async () => {
          buttonIn(adoptionDialog(), '重新检查').props.onClick()
          await settle()
        }
        const seesFile = (path) => assert.ok(find(adoptionDialog(), node => node.children.includes(path)))
        check(directory2())
        await settle()
        check(branch2())
        await settle()
        const cleanPreview = mergePreview
        mergePreview = { ...cleanPreview, reason: '目标工作树有未提交改动。',
          uncommitted: { cwd: target.cwd, files: ['src/local draft.ts'] } }
        check(byName('合入 main'))
        await settle()
        seesFile('src/local draft.ts')
        assert.equal(pending().props.disabled, true)
        assert.equal(previews().length, 1)

        mergePreview = cleanPreview
        conflictPreview = true
        await refresh()
        seesFile('shared file.ts')
        assert.equal(pending().props.disabled, true)
        assert.equal(directory2().props.checked, true)
        assert.equal(branch2().props.checked, true)
        assert.equal(previews().length, 2)

        conflictPreview = false
        await refresh()
        assert.equal(pending().props.disabled, false)
        assert.equal(directory2().props.checked, true)
        assert.equal(branch2().props.checked, true)
        assert.equal(previews().length, 3)
        assert.ok(previews().every(({ payload }) => payload.beforeAdoption === true))
        assert.equal(callsFor('comparison.select').length, 0)
        assert.equal(callsFor('comparison.git.integration.apply').length, 0)
        assert.equal(callsFor('comparison.adoption.cleanup.apply').length, 0)
        failNextMergePreview = true
        pending().props.onClick()
        await settle()
        assert.equal(byText('正在核对合入…'), undefined)
        assert.match(find(screen, node => node.props.role === 'alert').children.join(''), /无法预演合并/)
        assert.equal(byText('确认合入').props.disabled, false, 'a failed post-adoption check leaves the selected window ready to retry')
        assert.equal(callsFor('comparison.select').length, 1)
        assert.equal(callsFor('comparison.git.integration.apply').length, 0)
        assert.equal(callsFor('comparison.adoption.cleanup.apply').length, 0)
        return
      }
      if (adoptionRecoveryOnly) {
        const cleanup = () => callsFor('comparison.adoption.cleanup.apply')
        check(directory2())
        await settle()
        check(branch2())
        check(byName('删除工作树目录 · 窗口 3'))
        await settle()
        await confirmPaneAdoption()
        assert.equal(cleanup().length, 1)
        assert.deepEqual(cleanup()[0].payload.items, [
          { routeId: 'b', fingerprint: 'b'.repeat(64), branchFingerprint: 'c'.repeat(64) },
          { routeId: 'c', fingerprint: 'd'.repeat(64) },
        ])
        const partial = byName('工作树清理结果')
        assert.ok(find(partial, node => node.children.includes('本地分支已变化，已保留。')))
        assert.ok(byText('重新核对未完成项'))
        assert.ok(storage.get('qask:adoption-cleanup:' + id))
        byText('关闭').props.onClick()
        await settle()
        layout.selectPanel(null)
        await settle()
        assert.equal(byName('工作树清理结果'), undefined)
        await reopenGroup()
        const beforeRechecking = callsFor('comparison.adoption.cleanup.preview').length
        const freshFingerprint = 'fresh-directory-proof'
        const freshBranchFingerprint = 'fresh-branch-proof'
        adoptionRecoveryItems = [{ ...alternativesPreview[0], canRemove: false, directoryRemoved: true, branchDeleted: false,
          fingerprint: freshFingerprint, branchFingerprint: freshBranchFingerprint }]
        const recovery = byName('核对剩余清理') ?? byText('核对剩余清理')
        assert.ok(recovery)
        recovery.props.onClick()
        await settle()
        const previews = callsFor('comparison.adoption.cleanup.preview')
        assert.equal(previews.length, beforeRechecking + 1)
        const decisionId = projectRuns.get(id).selection.decisionId
        assert.deepEqual(previews.at(-1).payload, { runId: id, routeId: source.id, decisionId, routeIds: ['b'] })
        assert.equal(cleanup().length, 1, 'reopening and checking never deletes automatically')
        assert.equal(directory2(), undefined)
        assert.equal(byName('删除工作树目录 · 窗口 3'), undefined)
        assert.equal(byName('删除本地分支 · 窗口 4'), undefined)
        assert.equal(branch2().props.checked, false)
        assert.equal(branch2().props.disabled, false)
        assert.equal(byText('确认重试清理').props.disabled, true)
        check(branch2())
        await settle()
        byText('确认重试清理').props.onClick()
        await settle()
        assert.equal(cleanup().length, 2)
        const {operationId, ...retried} = cleanup()[1].payload
        assert.ok(operationId && operationId !== cleanup()[0].payload.operationId)
        assert.deepEqual(retried, { runId: id, routeId: source.id, decisionId, recheck: true,
          items: [{ routeId: 'b', fingerprint: freshFingerprint, branchFingerprint: freshBranchFingerprint, branchOnly: true }] })
        assert.equal(callsFor('comparison.select').length, 1, 'retry does not re-adopt or apply Git again')
        assert.equal(callsFor('comparison.git.integration.apply').length, 0)
        assert.equal(projectRuns.get(id).routes[1].purgedBranchRemoved, true)
        assert.ok(projectRuns.get(id).routes[2].releasedWorktree)
        assert.equal(projectRuns.get(id).routes[3].releasedWorktree, undefined)
        assert.equal(Boolean(storage.get('qask:adoption-cleanup:' + id)), false)
        return
      }
      await confirmPaneAdoption()

      const cleanChoice = () => byName('删除工作树目录 · 窗口 2')
      const branchChoice = () => byName('删除本地分支 · 窗口 2')
      const openMerge = async () => {
        await openPaneMenuAction('窗口 1', '合入主线')
        assert.equal(cleanChoice(), undefined)
        await expandMergeOptions()
        const dialog = byName('合入主线')
        assert.ok(dialog)
        assert.equal(cleanChoice()?.props.checked, false, 'cleanup is initially unchecked')
        assert.equal(branchChoice()?.props.checked, false, 'branch deletion is initially unchecked')
        assert.ok(find(dialog, node => node.children.includes(clean.branch)))
        assert.ok(find(dialog, node => node.children.includes(dirty.cwd)))
        assert.ok(find(dialog, node => node.children.includes(dirtyReason)))
        assert.equal(byName('删除工作树目录 · 窗口 3'), undefined)
      }
      const mergeCalls = () => requests.filter(({ method, payload }) => payload.runId === id &&
        ['comparison.git.integration.apply', 'comparison.git.integration.continue', 'comparison.git.integration.alternatives.cleanup'].includes(method))
      const checkClean = async () => {
        cleanChoice().props.onChange({ currentTarget: { checked: true } })
        await settle()
        assert.equal(cleanChoice().props.checked, true)
        assert.equal(branchChoice().props.checked, false)
        branchChoice().props.onChange({ currentTarget: { checked: true } })
        await settle()
      }

      await openMerge()
      await checkClean()
      assert.equal(mergeCalls().length, 0, 'the preview and selecting cleanup do not mutate Git')
      integrationFailure = true
      byText('合入、接续和清理').props.onClick()
      await settle()
      assert.deepEqual(mergeCalls().map(({ method }) => method), ['comparison.git.integration.apply'])
      assert.equal(projectRuns.get(id).integrations, undefined)
      byText('取消').props.onClick()
      await settle()

      integrationFailure = false
      await openMerge()
      await checkClean()
      byText('合入、接续和清理').props.onClick()
      await settle()
      assert.deepEqual(mergeCalls().map(({ method }) => method), ['comparison.git.integration.apply',
        'comparison.git.integration.apply', 'comparison.git.integration.continue'])
      assert.ok(byName('已合入目标分支'))
      assert.equal(projectRuns.get(id).routes[1].cleanedAt, undefined)
      byText('重试接续对话').props.onClick()
      await settle()
      assert.deepEqual(mergeCalls().map(({ method }) => method), ['comparison.git.integration.apply',
        'comparison.git.integration.apply', 'comparison.git.integration.continue', 'comparison.git.integration.continue',
        'comparison.git.integration.alternatives.cleanup'])
      byText('重试清理其他窗口').props.onClick()
      await settle()
      assert.deepEqual(mergeCalls().map(({ method }) => method), ['comparison.git.integration.apply',
        'comparison.git.integration.apply', 'comparison.git.integration.continue', 'comparison.git.integration.continue',
        'comparison.git.integration.alternatives.cleanup', 'comparison.git.integration.alternatives.cleanup'])
      const cleanupResult = byName('工作树清理结果')
      assert.ok(find(cleanupResult, node => node.children.includes('本地分支 candidate-b 已删除。')))
      const completed = projectRuns.get(id)
      assert.equal(completed.routes[0].cleanedAt, undefined)
      assert.equal(completed.routes[1].purgedBranchRemoved, true)
      assert.equal(completed.routes[2].cleanedAt, undefined)
      assert.deepEqual(completed.routes.map(route => route.sessionId), ['continued-' + id, clean.sessionId, dirty.sessionId])
      assert.equal(completed.dismissedAt, undefined)
      return
    }
    if (endOnly) {
      unifiedHost = true
      const id = 'end-comparison'
      const routes = ['a', 'b', 'c', 'd'].map((routeId, index) => {
        const phase = ['queued', 'running', 'completed', 'completed'][index]
        const cwd = '/standalone/' + routeId
        const branch = 'end-candidate-' + routeId
        return { ...standaloneRoutes[0], id: routeId, title: `窗口 ${index + 1}`, sessionId: `end-session-${routeId}`,
          cwd, repoRoot: cwd, branch, phase,
          allocatedWorktree: index >= 2 ? { path: cwd, branch, createdBranch: branch, linked: { ready: true, repoRoot: '/standalone' } } : undefined,
          dispatches: [{ id: routeId, question: '继续', phase }] }
      })
      projectRun = saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceAtSeq: -1,
        sourceSessionId: id, sourceCwd: '/standalone', layout: 'quad', routes }))
      endCleanupPreview = routes.map(route => ({ routeId: route.id, title: route.title, path: route.cwd, branch: route.branch,
        ...(route.id === 'c' ? { canRemove: true, fingerprint: 'worktree-c',
          canDeleteBranch: true, branchFingerprint: 'branch-c', unmergedCommits: 1 }
          : route.id === 'd' ? { canRemove: true, fingerprint: 'worktree-d', branchReason: '无法核对此分支的归属。' }
          : { canRemove: false, reason: '会话正在使用此工作树。' }) }))
      endCleanupPreview.push({ routeId: 'c', worktreeId: 'older-c', title: '窗口 3 · 旧工作树', path: '/standalone/older-c',
        canRemove: true, fingerprint: 'older-worktree-c', canDeleteBranch: true, branchFingerprint: 'older-branch-c' })
      savedGroups = [groupFor(projectRun, true)]
      menuSessionId = projectRun.routes[0].sessionId
      await settle()
      sessionMenuItem.props.onClick()
      await settle()
      const ended = () => requests.filter(({ method }) => method === 'comparison.dismiss')
      const cleanup = () => requests.filter(({ method }) => method === 'comparison.dismiss.cleanup')
      const finishUnderMoreActions = () => buttonIn(find(screen, node => node.type === 'details' && node.children.some(child =>
        child?.props?.['aria-label'] === '更多操作')), '结束本次对比')
      const reviewDialog = () => find(screen, node => (node.type === 'dialog' || node.props.role === 'dialog') &&
        node.props['aria-label'] === '结束本次对比')
      const directory = (number) => byName(`删除工作树目录 · 窗口 ${number}`)
      const branch = () => byName('删除本地分支 · 窗口 3')
      const bulk = () => byName('全选可删除的工作树目录')
      const check = (input, checked = true) => input.props.onChange({ currentTarget: { checked } })
      change(byName('广播消息'), '待发送的草稿')
      await settle()
      finishUnderMoreActions().props.onClick()
      await settle()
      assert.ok(reviewDialog())
      const effects = '将尝试取消「窗口 1」中尚未开始的请求。已在运行的回复会继续。未发送的广播草稿将被清除。'
      assert.ok(byText(effects, 'p'))
      const summary = byText('结束后，此工作台无法再合入提交。', 'p')
      assert.ok(summary?.children.includes('已有对话和结果记录会保留。'))
      assert.equal(bulk().props.checked, false)
      assert.equal(directory(3).props.checked, false)
      assert.equal(branch().props.checked, false)
      assert.equal(branch().props.disabled, true, 'branch deletion requires directory selection')
      assert.equal(directory(4).props.checked, false)
      assert.equal(directory(2), undefined, 'the running window cannot be selected for cleanup')
      assert.ok(byText('本地分支会保留。', 'p'))
      assert.ok(byText('无法核对此分支的归属。', 'p'))
      assert.ok(byText('窗口 3 · 旧工作树', 'strong'))
      assert.equal(byName('删除工作树目录 · 窗口 3 · 旧工作树').props.checked, false)
      buttonIn(reviewDialog(), '取消').props.onClick()
      await settle()
      assert.equal(ended().length, 0)
      assert.equal(cleanup().length, 0)

      finishUnderMoreActions().props.onClick()
      await settle()
      assert.ok(buttonIn(reviewDialog(), '确认结束'))
      check(bulk())
      await settle()
      assert.equal(directory(3).props.checked, true)
      assert.equal(branch().props.checked, false, 'bulk directory selection leaves branch deletion unchecked')
      assert.equal(directory(4).props.checked, true)
      assert.equal(bulk().props.checked, true)
      assert.ok(byText('将删除 3 棵工作树、0 个本地分支。', 'p'))
      check(branch())
      await settle()
      assert.ok(byText('将删除 3 棵工作树、1 个本地分支。', 'p'))
      assert.ok(byText('删除分支后，未合入的提交可能无法找回。', 'p'))
      assert.ok(byText('请确认编辑器里的修改已保存，并提交需要保留的改动。', 'p'))
      check(bulk(), false)
      await settle()
      assert.ok(buttonIn(reviewDialog(), '确认结束'))
      assert.equal(directory(3).props.checked, false)
      assert.equal(branch().props.checked, false, 'deselecting the directory clears the branch selection')
      assert.equal(directory(4).props.checked, false)
      check(bulk())
      await settle()
      assert.equal(ended().length, 0)
      assert.equal(cleanup().length, 0)
      endCleanupGate = Promise.withResolvers()
      buttonIn(reviewDialog(), '结束并清理').props.onClick()
      if (endOnly === 'navigate-away') {
        layout.selectPanel(null)
        render()
        await settle()
        assert.equal(ended().length, 0, 'the host receives the whole decision in one request')
        assert.equal(cleanup().length, 1)
        assert.equal(cleanup()[0].payload.endComparison, true)
        endCleanupGate.resolve()
        await settle()
        assert.ok(projectRuns.get(id).dismissedAt)
        assert.ok(projectRuns.get(id).routes.find(route => route.id === 'd').releasedWorktree)
        assert.equal(selectedPanel, null)
        assert.equal(cleanup().length, 1)
        return
      }
      render()
      assert.ok(byText('已处理 0/3', 'p'))
      await settle()
      assert.ok(byText('已处理 0/3', 'p'))
      assert.equal(directory(3), undefined, 'the destructive confirmation becomes a progress view')
      advanceTime(600)
      await settle()
      assert.ok(byText('正在清理「窗口 4」…', 'p'))
      assert.ok(byText('已处理 1/3', 'p'), 'a processed but retained worktree counts as handled')
      assert.ok(byText('分支已变化，工作树已保留。', 'p'))
      endCleanupGate.resolve()
      endCleanupGate = undefined
      await settle()
      assert.equal(ended().length, 0)
      assert.deepEqual(cleanup().map(({payload: {operationId, ...fields}}) => fields), [{ runId: id, endComparison: true, items: [
        { routeId: 'c', fingerprint: 'worktree-c' },
        { routeId: 'd', fingerprint: 'worktree-d' },
        { routeId: 'c', worktreeId: 'older-c', fingerprint: 'older-worktree-c' },
      ] }])
      assert.ok(byText('对比已结束', 'span'))
      assert.ok(byText('清理结果', 'h2'))
      assert.ok(byText('已处理 3/3', 'p'))
      assert.ok(byName('工作树清理结果'))
      byText('重新核对').props.onClick()
      await settle()
      assert.equal(directory(3).props.checked, false)
      assert.equal(branch().props.checked, false)
      assert.equal(directory(4), undefined, 'the successful directory is not offered for retry')
      check(directory(3))
      await settle()
      check(branch())
      await settle()
      byText('确认清理').props.onClick()
      await settle()
      advanceTime(600)
      await settle()
      assert.equal(ended().length, 0, 'retry does not end the comparison again')
      assert.equal(cleanup().length, 2, 'the lost second response is recovered without repeating deletion')
      assert.notEqual(cleanup()[0].payload.operationId, cleanup()[1].payload.operationId)
      assert.deepEqual(cleanup().at(-1).payload.items, [
        { routeId: 'c', fingerprint: 'fresh-worktree-c', branchFingerprint: 'fresh-branch-c' },
      ])
      const resultDialog = () => find(screen, node => (node.type === 'dialog' || node.props.role === 'dialog') &&
        node.props['aria-label'] === '清理结果')
      assert.ok(buttonIn(resultDialog(), '重新核对未完成项'), 'the partial branch result offers recovery')
      assert.ok(byText('本地分支暂时被占用。', 'p'))
      byText('完成').props.onClick()
      await settle()
      byText('重新核对未完成项').props.onClick()
      await settle()
      assert.equal(directory(3), undefined, 'the released directory cannot be selected again')
      assert.equal(byName('删除本地分支 · 窗口 4'), undefined, 'the branch deliberately kept is excluded')
      assert.equal(branch().props.checked, false, 'a fresh confirmation is required for the remaining branch')
      assert.equal(byText('确认清理'), undefined)
      check(branch())
      await settle()
      assert.ok(byText('将删除 0 棵工作树、1 个本地分支。', 'p'))
      byText('确认清理').props.onClick()
      await settle()
      assert.deepEqual(cleanup().at(-1).payload.items, [
        { routeId: 'c', fingerprint: 'released-c', branchFingerprint: 'rechecked-branch-c', branchOnly: true },
      ])
      assert.equal(ended().length, 0)
      assert.equal(buttonIn(resultDialog(), '重新核对未完成项'), undefined)
      byText('完成').props.onClick()
      await settle()
      assert.equal(byText('重新核对未完成项'), undefined)
      assert.equal(byText('清理剩余工作树'), undefined, 'a voluntarily retained branch does not need recovery')
      const savedChat = find(byName('窗口 3 的结果'), node => node.props['aria-label'] === '打开 窗口 3')
      assert.equal(savedChat.props.disabled, false)
      savedChat.props.onClick()
      await settle()
      assert.equal(openedSessions.at(-1), 'end-session-c')
      return
    }
    if (mergeEmptyOnly) {
      unifiedHost = true
      const main = {cwd: '/standalone', branch: 'main', head: 'base'}
      const idle = (route, branch) => ({...route, branch, phase: 'idle', result: undefined, dispatches: [], error: undefined,
        repoRoot: route.cwd, allocatedWorktree: {path: route.cwd, branch, createdBranch: branch, linked: {ready: true}}})
      const emptyRun = saveProjectRun(makeRun({id: 'empty-merge-sources', entry: 'standalone', nativeWorkbench: true,
        sourceSessionId: 'empty-merge-sources', sourceCwd: main.cwd, layout: 'dual', question: '空分支',
        mergeTarget: {...main, repositoryIdentity: 'repository-id'},
        routes: [idle(routeA, 'work/a'), idle(routeB, 'work/b')]}))
      const clean = {branch: 'work/b', commit: 'base', includedInTarget: true, changed: 0, conflicts: 0, files: []}
      worktreeGitStatus = {[routeA.sessionId]: {...clean, branch: 'work/a', changed: 1}, [routeB.sessionId]: clean}
      savedGroups = [groupFor(emptyRun, true)]
      layout.selectPanel('multipane')
      await settle()
      byName('工作台列表').props.onClick()
      await settle()
      find(screen, node => node.type === 'button' && node.props.title === '空分支').props.onClick()
      await settle()
      byName('合入提交到目标分支').props.onClick()
      await settle()
      assert.ok(byName('窗口提交状态'))
      assert.ok(byText('有未提交的改动。请先提交要合入的文件。', 'p'))
      assert.ok(byText('当前提交已在目标分支，没有新的提交可合入。', 'p'))
      assert.ok(byText('确认合入').props.disabled)
      const switched = emptyRun.routes[0]
      saveProjectRun({...emptyRun, routes: [{...switched, branch: 'feature', allocatedWorktree: {
        ...switched.allocatedWorktree, branch: 'feature',
      }}, emptyRun.routes[1]]})
      worktreeGitStatus[routeA.sessionId] = {...worktreeGitStatus[routeA.sessionId], branch: 'feature'}
      byText('重新预检').props.onClick()
      await settle()
      assert.ok(byText('此工作树已切换分支。请在该工作树的终端提交，再重新预检。', 'p'))
      assert.equal(byText('选择文件并提交'), undefined)
      assert.ok(byText('返回所选窗口'))
      saveProjectRun(emptyRun)
      worktreeGitStatus[routeA.sessionId] = {...worktreeGitStatus[routeA.sessionId], branch: 'work/a'}
      worktreeGitStatus[routeB.sessionId] = {unavailable: true}
      byText('重新预检').props.onClick()
      await settle()
      assert.ok(byText('无法读取工作树的 Git 状态，请检查目录后重新预检。', 'p'))
      assert.equal(byText('当前提交已在目标分支，没有新的提交可合入。', 'p'), undefined)
      byText('选择文件并提交').props.onClick()
      await settle()
      assert.equal(requests.filter(r => r.method === 'comparison.git.commit.preview').at(-1).payload.routeId, routeA.id)
      assert.equal(byText('提交所选文件').props.disabled, true)
      const module = find(screen, node => node.type === 'label' && find(node.children, child => child.children.includes('module.ts')))
      find(module, node => node.type === 'input').props.onChange({currentTarget: {checked: true}})
      render()
      find(byText('提交说明', 'label'), node => node.type === 'input').props.onChange({currentTarget: {value: 'Module'}})
      render()
      worktreeGitStatus[routeA.sessionId] = {...clean, branch: 'work/a', commit: 'new', includedInTarget: false}
      mergePreview = {target: main, targets: [main], files: ['module.ts'], canApply: true, fingerprint: 'new-commit'}
      byText('提交所选文件').props.onClick()
      await settle()
      const preview = requests.filter(r => r.method === 'comparison.git.integration.preview').at(-1)
      assert.deepEqual(preview.payload.routeIds, [routeA.id])
      assert.equal(byText('确认合入').props.disabled, false)
      assert.ok(!requests.some(r => r.method === 'comparison.git.integration.apply'))
      return
    }
    if (decisionOnly || piMergeOnly) {
      unifiedHost = true
      const project = '/standalone'
      const main = { cwd: project, branch: 'main', head: 'main-head' }
      const id = 'merge-shortcut-decision'
      mergePreview = { target: main, targets: [main], targetSessionId: id, files: ['src/a.ts'],
        commits: [{ id: 'abc12345', subject: 'Change A' }], canApply: true, fingerprint: 'decision-fingerprint' }
      const batch = { id: 'decision-round', createdAt: date, question: '方案对比', mode: 'queue', routeIds: ['a', 'b'] }
      const completedDispatch = (routeId, result) => ({
        id: batch.id + '-' + routeId, broadcastId: batch.id, createdAt: date, question: batch.question, phase: 'completed', result,
      })
      const otherResult = { ...latest, id: 'latest-b' }
      const decisionRun = saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true,
        sourceSessionId: id, sourceCwd: project, layout: 'dual', question: '决策条验证',
        broadcasts: [batch],
        mergeTarget: { ...main, repositoryIdentity: 'repository-id' },
        routes: [
          { ...routeA, title: '窗口 1', branch: 'candidate-a', phase: 'completed', result: latest,
            dispatches: [routeA.dispatches[0], completedDispatch('a', latest)] },
          { ...routeB, title: '窗口 2', branch: 'candidate-b', phase: 'idle', result: undefined,
            dispatches: [completedDispatch('b', otherResult)] },
        ] }))
      const calls = method => requests.filter(request => request.method === method && request.payload.runId === id)
      const mergeWindow = () => byName('合入此窗口 · 窗口 1')
      const continueInTarget = () => byName('合入后在目标目录继续')
      const deleteWorktree = () => byName('合入成功后删除已合入的工作树')
      if (piMergeOnly) {
        // Pi and DSH share the renderer, but Pi uses its own worktree recycling policy.
        const PiWorkbench = createComparisonWorkbench(React, {
          async request(method, payload) {
            const reply = await globals.fetch('/' + method, { body: JSON.stringify(payload) })
            return JSON.parse(await reply.text())
          },
          NativeConversation: () => null, BroadcastComposer: () => null,
        })
        const intent = { entry: 'standalone', key: 1, runId: id, cwd: project, nativeWorkbench: true }
        panelComponents = new Map([['multipane', () => React.createElement(PiWorkbench, {
          intent, onVisibleSession() {}, onOpen() {}, onExit() {},
        })]])
        layout.selectPanel('multipane')
        await settle()
        byName('合入提交到目标分支').props.onClick()
        await settle()
        assert.equal(continueInTarget(), undefined, 'multi-window merges cannot continue a conversation')
        byName('合入 窗口 2').props.onChange()
        await settle()
        assert.equal(continueInTarget().props.checked, false)
        assert.equal(deleteWorktree(), undefined)
        continueInTarget().props.onChange({ currentTarget: { checked: true } })
        await settle()
        assert.equal(calls('comparison.git.integration.preview').at(-1).payload.continuationResultId, latest.id)
        assert.equal(calls('comparison.git.integration.apply').length, 0)
        byText('确认合入并继续').props.onClick()
        await settle()
        assert.equal(calls('comparison.git.integration.apply').length, 1)
        assert.equal(calls('comparison.git.integration.continue').length, 1)
        assert.equal(calls('comparison.git.integration.cleanup').length, 0)
        assert.equal(calls('comparison.followup').length, 0)
        return
      }
      worktreeGitStatus = { [routeB.sessionId]: { branch: 'candidate-b', changed: 0, conflicts: 0, files: [], includedInTarget: false } }
      savedGroups = [groupFor(decisionRun, true)]
      layout.selectPanel('multipane')
      await settle()
      byName('工作台列表').props.onClick()
      await settle()
      find(screen, node => node.type === 'button' && node.props.title === '决策条验证').props.onClick()
      await settle()
      openLatestWindowResults()
      render()
      assert.equal(byText('采纳「窗口 1」'), undefined)
      assert.equal(byText('采纳并合入主线'), undefined)
      assert.ok(byName('合入提交到目标分支'))
      change(byName('窗口 1 的结果版本'), first.id)
      render()
      assert.equal(mergeWindow(), undefined, 'a historical reply cannot merge the newest branch by accident')
      assert.equal(byName('采纳 · 窗口 1'), undefined, 'a historical reply remains available to read or continue')
      byText('返回对话').props.onClick()
      await settle()
      buttonIn(byName('广播输入框'), '对比本轮').props.onClick()
      await settle()
      assert.ok(byText(batch.question, 'h2'))
      const decisionCard = byName('窗口 1 的结果')
      const decisionRow = find(decisionCard, node => String(node.props?.className ?? '').includes('dsh-comparison__result-decision'))
      assert.ok(buttonIn(decisionRow, '采纳'))
      assert.equal(byName('合入主线并继续 · 窗口 1'), undefined)
      assert.ok(mergeWindow())
      const beforeSinglePreview = requests.length
      let finishMergeSnapshot
      workbenchReadGate = new Promise(resolve => { finishMergeSnapshot = resolve })
      nextMergeGitRead = { pending: Promise.resolve(), sourceBranch: 'before-branch-reconciliation' }
      mergeWindow().props.onClick()
      await settle()
      assert.deepEqual(requests.slice(beforeSinglePreview).map(({ method }) => method),
        ['comparison.get', 'comparison.git.status'], 'the scoped Git check starts before the workbench snapshot returns')
      assert.equal(requests[beforeSinglePreview].payload.view, 'workbench', 'opening a preview requests the lightweight workbench view')
      workbenchReadGate = undefined
      finishMergeSnapshot()
      await settle()
      assert.deepEqual(requests.slice(beforeSinglePreview, requests.findIndex(({ method }, index) =>
        index >= beforeSinglePreview && method === 'comparison.git.integration.preview') + 1).map(({ method }) => method),
      ['comparison.get', 'comparison.git.status', 'comparison.git.status', 'comparison.git.integration.preview'],
      'a mismatched checkout is rechecked before requesting the merge preview')
      assert.deepEqual(calls('comparison.git.status').at(-1).payload, {runId: id, routeId: 'a'})
      const preview = calls('comparison.git.integration.preview').at(-1).payload
      assert.deepEqual(preview.routeIds, ['a'])
      assert.equal(preview.continuationResultId, undefined)
      assert.ok(byName('合入提交'))
      assert.ok(byName('将合入的提交'))
      assert.equal(byName('合入 窗口 1').props.checked, true)
      assert.equal(byName('合入 窗口 2').props.checked, false, 'a focused Git read retains the unchanged second window status')
      assert.equal(continueInTarget().props.checked, false)
      assert.equal(deleteWorktree().props.checked, false)
      assert.ok(byText('确认合入'))
      continueInTarget().props.onChange({ currentTarget: { checked: true } })
      await settle()
      assert.equal(calls('comparison.git.integration.preview').at(-1).payload.continuationResultId, latest.id)
      assert.equal(calls('comparison.select').length, 0)
      assert.equal(calls('comparison.git.integration.apply').length, 0)
      byText('取消').props.onClick()
      await settle()
      assert.equal(projectRuns.get(id).selection, undefined)
      assert.equal(calls('comparison.git.integration.continue').length, 0)
      mergeWindow().props.onClick()
      await settle()
      assert.equal(continueInTarget().props.checked, false, 'reopening a cancelled merge resets continuation')
      assert.equal(deleteWorktree().props.checked, false)
      continueInTarget().props.onChange({ currentTarget: { checked: true } })
      await settle()
      deleteWorktree().props.onChange({ currentTarget: { checked: true } })
      await settle()
      byText('确认合入并继续').props.onClick()
      await settle()
      assert.deepEqual(requests.filter(({ method, payload }) => payload.runId === id &&
        ['comparison.git.integration.apply', 'comparison.git.integration.continue', 'comparison.git.integration.cleanup'].includes(method))
        .map(request => request.method),
      ['comparison.git.integration.apply', 'comparison.git.integration.continue', 'comparison.git.integration.cleanup'])
      assert.equal(calls('comparison.git.integration.apply')[0].payload.continuationResultId, latest.id)
      assert.equal(calls('comparison.select').length, 0)
      assert.equal(calls('comparison.followup').length, 0)
      assert.ok(find(byName('窗口 1'), node => node.props['data-multipane-native-conversation'] === 'continued-' + id))
      assert.equal(byName('采纳 · 窗口 1'), undefined)
      assert.equal(byName('窗口 1').props['data-adopted'], true)
      return
    }
    if (mergeCleanupOnly) {
      unifiedHost = true
      const main = { cwd: '/standalone', branch: 'main', head: 'main-head', repositoryIdentity: 'repository-id' }
      const fixtures = ['keep', 'remove'].map(mode => {
        const id = 'merge-cleanup-' + mode
        return saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceSessionId: id,
          sourceCwd: main.cwd, mergeTarget: main, layout: 'triple', question: id,
          routes: [routeA, routeB, { ...routeB, id: 'c', sessionId: 'candidate-c', cwd: '/routes/c' }].map((route, index) => {
            const branch = 'work/' + route.id
            return { ...route, title: `窗口 ${index + 1}`, branch, phase: 'completed', result: latest,
              repoRoot: route.cwd, allocatedWorktree: { path: route.cwd, branch, linked: { ready: true } } }
          }) }))
      })
      savedGroups = fixtures.map(fixture => groupFor(fixture, true))
      layout.selectPanel('multipane')
      await settle()
      const checkbox = () => byName('合入成功后删除已合入的工作树')
      const openMerge = async () => {
        byName('合入提交到目标分支').props.onClick()
        await settle()
        assert.ok(checkbox(), 'the batch confirmation offers a worktree cleanup choice')
        assert.equal(checkbox().props.checked, false)
        assert.equal(byName('合入后在目标目录继续'), undefined, 'batch merge only offers cleanup for multiple windows')
      }
      const cleanupCalls = () => requests.filter(({ method }) => method === 'comparison.git.integration.cleanup')
      for (const { id } of fixtures) {
        byName('工作台列表').props.onClick()
        await settle()
        find(screen, node => node.type === 'button' && node.props.title === id).props.onClick()
        await settle()
        await openMerge()
        if (id.endsWith('-keep')) {
          byText('确认合入').props.onClick()
          await settle()
          assert.ok(byName('已合入目标分支'))
          assert.equal(cleanupCalls().length, 0, 'unchecked cleanup preserves the worktrees')
          byText('完成').props.onClick()
          await settle()
          continue
        }
        checkbox().props.onChange({ currentTarget: { checked: true } })
        await settle()
        assert.equal(checkbox().props.checked, true)
        byText('取消').props.onClick()
        await settle()
        assert.equal(requests.some(({ method, payload }) => method === 'comparison.git.integration.apply' && payload.runId === id), false)
        assert.equal(cleanupCalls().length, 0)
        await openMerge()
        checkbox().props.onChange({ currentTarget: { checked: true } })
        await settle()
        integrationFailure = true
        byText('确认合入').props.onClick()
        await settle()
        assert.equal(cleanupCalls().length, 0, 'a failed merge cannot remove any worktree')
        byText('取消').props.onClick()
        await settle()
        integrationFailure = false
        await openMerge()
        byName('合入 窗口 3').props.onChange()
        await settle()
        checkbox().props.onChange({ currentTarget: { checked: true } })
        await settle()
        byText('确认合入').props.onClick()
        await settle()
        assert.ok(byName('已合入目标分支'))
        assert.equal(cleanupCalls().length, 1)
        const cleanupError = 'Git 已合入，工作树清理结果待核对。宿主暂时无法删除工作树。'
        clipboardBlocked = true
        byText('复制推送命令').props.onClick()
        await settle()
        assert.ok(byText('无法复制推送命令，请手动选择并复制。', 'p'))
        assert.ok(byText(cleanupError, 'p'))
        clipboardBlocked = false
        byText('复制推送命令').props.onClick()
        await settle()
        assert.deepEqual(clipboardWrites, ['git push origin main'])
        assert.ok(byText('已复制推送命令。', 'p'))
        assert.ok(byText(cleanupError, 'p'))
        byText('重试清理工作树').props.onClick()
        await settle()
        assert.equal(cleanupCalls().length, 2)
        assert.ok(find(byName('保留的工作树'), node => node.type === 'li' &&
          node.children.includes('窗口 2 · 工作树有未提交文件。')))
        assert.ok(projectRuns.get(id).routes[0].releasedWorktree)
        assert.equal(projectRuns.get(id).routes[0].purgedAt, undefined)
        assert.equal(projectRuns.get(id).routes[1].releasedWorktree, undefined)
        assert.equal(projectRuns.get(id).routes[2].releasedWorktree, undefined)
      }
      return
    }
    if (orderOnly) {
      unifiedHost = true
      const id = 'reorder-panes'
      const reorderRun = saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceAtSeq: -1,
        sourceSessionId: id, sourceCwd: '/standalone', layout: 'triple',
        routes: [...standaloneRoutes, {...standaloneRoutes[1], id: 'c'}].map((route, index) =>
          ({...route, title: `窗口 ${index + 1}`, sessionId: `${id}-${index}`})) }))
      savedGroups = [groupFor(reorderRun, true)]
      const open = async () => {
        menuSessionId = reorderRun.routes[0].sessionId
        await settle()
        assert.ok(sessionMenuItem.children.includes('打开所属工作台'))
        sessionMenuItem.props.onClick()
        await settle()
        assert.equal(byName('请外援工作台').props['data-comparison-run'], reorderRun.id)
      }
      await open()
      const grid = () => find(screen, node => node.props.className === 'dsh-multipane__grid' && node.props['data-layout'] === 'triple')
      const panes = () => grid().children.filter(child => child?.type === 'article')
      const orderingRequests = () => requests.filter(({ method }) => method === 'comparison.workbench.window.order')
      const retentions = [...retained]
      const displayed = () => panes().map(pane => pane.props['data-pane-order-id'])
      const handle = () => byName('调整 窗口 3 的位置')
      const pointer = (clientX, clientY) => ({ clientX, clientY, isPrimary: true, pointerId: 1, button: 0, preventDefault() {},
        currentTarget: { focus() {}, setPointerCapture() {} } })
      assert.deepEqual(displayed(), ['a', 'b', 'c'])
      grid().props.ref.current = { getBoundingClientRect: () => ({left: 0, top: 0, right: 900, bottom: 400}) }
      for (const [index, id] of displayed().entries()) paneBounds.set(id,
        {left: index * 300, right: (index + 1) * 300, top: 0, bottom: 400, width: 300, height: 400})
      const header = find(panes()[2], child => child.type === 'header')
      assert.equal(header.props.onPointerDown, undefined)
      assert.ok(handle())
      handle().props.onPointerDown(pointer(750, 20))
      handle().props.onPointerMove(pointer(50, 200))
      await settle()
      assert.equal(panes()[0].props['data-pane-order-edge'], 'before-inline')
      assert.equal(orderingRequests().length, 0)
      handle().props.onPointerUp(pointer(50, 200))
      await settle()
      assert.deepEqual(displayed(), ['c', 'a', 'b'])
      assert.deepEqual(orderingRequests().at(-1).payload,
        {runId: reorderRun.id, expectedWindowIds: ['a', 'b', 'c'], windowIds: ['c', 'a', 'b']})
      assert.deepEqual(retained, retentions, 'moving panes keeps the native session components mounted')
      assert.deepEqual(projectRuns.get(reorderRun.id).routes, reorderRun.routes)
      handle().props.onKeyDown({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} })
      await settle()
      assert.deepEqual(displayed(), ['a', 'c', 'b'])
      layout.selectPanel(null)
      await settle()
      await open()
      assert.deepEqual(displayed(), ['a', 'c', 'b'])
      return
    }
    if (mergeOnly) {
      unifiedHost = true
      const project = '/standalone'
      const release = { cwd: '/release-worktree', branch: 'release', head: 'abcdef012345' }
      const main = { cwd: project, branch: 'main', head: 'main-head' }
      const scenarios = ['cancel', 'continue', 'open-target', 'conflict', 'retry', 'recovered', 'advanced', 'legacy', 'stale-adoption']
      const fixtures = scenarios.map(scenario => {
        const id = 'merge-shortcut-' + scenario
        const selection = { routeId: 'a', sessionId: routeA.sessionId, decisionId: 'old-decision' }
        const oldReceipt = { id: 'legacy-receipt', routeId: 'a', decisionId: selection.decisionId, status: 'applied',
          continueInTarget: true, appliedAt: date, source: { cwd: routeA.cwd, branch: 'candidate-a', head: 'source-head' }, target: release }
        return saveProjectRun(makeRun({ id, entry: 'standalone', nativeWorkbench: true, sourceSessionId: id,
          sourceCwd: project, layout: 'dual', question: id, mergeTarget: {...main, repositoryIdentity: 'repository-id'},
          ...(scenario === 'legacy' ? {selection, merges: [oldReceipt]} : {}),
          routes: [{ ...routeA, title: '窗口 1', branch: 'candidate-a' },
            { ...routeB, title: '窗口 2', cwd: release.cwd, sessionId: 'merge-target-session' }] }))
      })
      savedGroups = fixtures.map(fixture => groupFor(fixture, true))
      layout.selectPanel('multipane')
      await settle()
      for (const current of fixtures) {
        const id = current.id
        const calls = op => requests.filter(item => item.method === op && item.payload.runId === id)
        const open = async () => {
          byName('工作台列表').props.onClick()
          await settle()
          find(screen, node => node.type === 'button' && node.props.title === id).props.onClick()
          await settle()
        }
        await open()
        if (id.endsWith('-legacy')) {
          byText('查看对话接续').props.onClick()
          await settle()
          byText('接续到目标目录').props.onClick()
          await settle()
          assert.equal(calls('comparison.git.merge.continue').length, 1)
          assert.equal(calls('comparison.git.integration.apply').length, 0)
          continue
        }
        if (id.endsWith('-stale-adoption')) {
          byName('采纳 · 窗口 1').props.onClick()
          await settle()
          await confirmPaneAdoption()
          assert.equal(byText('按当前进度继续'), undefined)
          assert.equal(calls('comparison.select').at(-1).payload.continueCurrent, true)
          assert.equal(projectRuns.get(id).selection.sessionId, routeA.sessionId)
          assert.equal(calls('comparison.git.integration.preview').length, 0)
          continue
        }
        mergePreview = { target: main, targets: [main, release], targetSessionId: 'merge-target-session',
          files: ['src/a.ts'], commits: [{id: 'abc12345', subject: 'Change A'}] }
        conflictPreview = false
        const focusedBefore = focusedPane
        const recipientsBefore = ['窗口 1','窗口 2'].map(title => byName('选中 ' + title + ' 作为广播对象')?.props.checked)
        assert.equal(byName('合入并继续对话 · 窗口 1'), undefined)
        // Merge is decided on the result page: the card keeps it under 更多.
        openLatestWindowResults()
        await settle()
        const card = byName('窗口 1 的结果')
        const mergeButton = byName('合入此窗口 · 窗口 1')
        assert.ok(find(card, node => node === mergeButton), 'the merge action lives on the result card')
        mergeButton.props.onClick()
        await settle()
        assert.ok(byName('将合入的提交'))
        assert.ok(byName('改动文件'))
        assert.ok(byText('目标分支须已在独立工作树中检出。要合入其他分支，请先为该分支创建或切换一个独立工作树。', 'p'))
        conflictPreview = id.endsWith('-conflict')
        change(byName('合入到分支'), 'release')
        await settle()
        assert.equal(byName('目标分支目录').children[0], release.cwd)
        assert.equal(calls('comparison.select').length, 0)
        assert.equal(calls('comparison.git.integration.apply').length, 0)
        assert.equal(calls('comparison.git.integration.preview').at(-1).payload.continuationResultId, undefined)
        if (id.endsWith('-cancel')) {
          byText('取消').props.onClick()
          await settle()
          assert.equal(projectRuns.get(id).selection, undefined)
          assert.equal(focusedPane, focusedBefore)
          byText('返回对话').props.onClick()
          render()
          assert.deepEqual(['窗口 1','窗口 2'].map(title => byName('选中 ' + title + ' 作为广播对象')?.props.checked), recipientsBefore)
          continue
        }
        if (conflictPreview) {
          assert.ok(byName('冲突文件'))
          assert.ok(byText('确认合入').props.disabled)
          change(byName('处理窗口与模型'), 'pick-model')
          render()
          byText('在窗口准备处理').props.onClick()
          await settle()
          assert.equal(calls('comparison.git.integration.apply').length, 0)
          layout.selectPanel(null)
          await settle()
          layout.selectPanel('multipane')
          await settle()
          await open()
          conflictPreview = false
          byText('重新预检合并').props.onClick()
          await settle()
          assert.deepEqual(calls('comparison.git.integration.preview').at(-1).payload.merge, {targetBranch: 'release', targetCwd: release.cwd})
        }
        byText('确认合入').props.onClick()
        await settle()
        assert.ok(byName('已合入目标分支'))
        assert.equal(projectRuns.get(id).selection, undefined)
        assert.equal(calls('comparison.git.integration.apply').length, 1)
        assert.equal(calls('comparison.git.integration.continue').length, 0)
        if (id.endsWith('-open-target')) {
          byText('打开目标会话').props.onClick()
          await settle()
          assert.equal(projectRuns.get(id).selection, undefined)
          assert.equal(calls('comparison.git.integration.continue').length, 0)
          continue
        }
        if (id.endsWith('-advanced')) {
          byText('核对当前目标提交').props.onClick()
          await settle()
          assert.equal(byName('当前目标提交').children[0], advancedMergeHead)
          byText('确认在此提交接续').props.onClick()
        } else byText('接续到目标目录').props.onClick()
        await settle()
        if (id.endsWith('-retry')) {
          assert.ok(byText('Git 已合入，对话接续未完成。原窗口任务仍在运行。', 'p'))
          byText('完成').props.onClick()
          await settle()
          layout.selectPanel(null)
          await settle()
          layout.selectPanel('multipane')
          await settle()
          await open()
          byText('查看对话接续').props.onClick()
          await settle()
          byText('接续到目标目录').props.onClick()
          await settle()
        }
        assert.equal(calls('comparison.git.integration.apply').length, 1)
        assert.equal(calls('comparison.git.integration.continue').length, id.endsWith('-retry') ? 2 : 1)
        assert.equal(calls('comparison.followup').length, 0)
        assert.ok(find(byName('窗口 1'), node => node.props['data-multipane-native-conversation'] === 'continued-' + id))
      }
      return
    }
    let finishStandaloneOpen
    openStandaloneResponse = new Promise((resolve) => { finishStandaloneOpen = resolve })
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-entry'], 'standalone')
    assert.equal(byName('主线'), undefined)
    assert.equal(byName('对比问题'), undefined)
    assert.deepEqual(requests.find(({ method }) => method === 'comparison.standalone.prepare').payload,
      { contextSessionId: 'A', layoutManaged: true, nativeWorkbench: true })
    assert.equal(requests.some(({ method }) => method === 'comparison.list'), false,
      'opening the DSH workbench does not need the legacy comparison history')
    assert.equal(requests.some(({ method }) => method === 'state' || method === 'comparison.prepare' || method === 'comparison.followup'), false)
    layout.selectPanel(null)
    render()
    layout.selectPanel('multipane')
    await settle()
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, 1)
    assertLaunchWarning(false)
    finishStandaloneOpen()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], standaloneRun.id)
    assert.equal(requests.find(({ method }) => method === 'comparison.standalone.open').payload.layout, 'dual')
    assert.equal(requests.find(({ method }) => method === 'comparison.standalone.open').payload.slots, undefined)
    const pollRequests = () => requests.filter(({ method, payload }) => payload.runId === standaloneRun.id &&
      (method === 'comparison.get' || method === 'comparison.git.status'))
    assert.equal(workbenchPollPeriod(), 10000, 'an idle workbench polls every ten seconds')
    assert.equal(intervalPeriods.get([...gitStatusIntervals.keys()].at(-1)), 12000, 'Git uses its own slower polling interval')
    const beforeHide = pollRequests().length
    const scheduledWorkbenchPoll = workbenchTimer()[1]
    const scheduledGitPoll = [...gitStatusIntervals.values()].at(-1)
    document.visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    workbenchEvents.dispatchEvent(new Event('focus'))
    assert.equal(workbenchPollPeriod(), undefined, 'a hidden page clears the snapshot timer')
    assert.equal(gitStatusIntervals.size, 0, 'a hidden page clears the Git timer')
    await scheduledWorkbenchPoll()
    await scheduledGitPoll()
    await settle()
    assert.equal(pollRequests().length, beforeHide, 'a hidden page skips both workbench polls')
    document.visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    workbenchEvents.dispatchEvent(new Event('focus'))
    await settle()
    assert.deepEqual(pollRequests().slice(beforeHide).map(request => request.method).sort(), ['comparison.get', 'comparison.git.status'],
      'visibility and focus for the same return only trigger one read each')
    advanceTime(200)
    const beforeFocus = pollRequests().length
    workbenchEvents.dispatchEvent(new Event('blur'))
    await settle()
    assert.equal(workbenchPollPeriod(), undefined, 'losing focus clears the snapshot timer even when visible')
    assert.equal(gitStatusIntervals.size, 0, 'losing focus clears the Git timer even when visible')
    assert.equal(pollRequests().length, beforeFocus, 'a visible but unfocused window pauses workbench and Git reads')
    workbenchEvents.dispatchEvent(new Event('focus'))
    await settle()
    assert.deepEqual(pollRequests().slice(beforeFocus).map(request => request.method).sort(), ['comparison.get', 'comparison.git.status'],
      'switching back to an already visible window refreshes without a visibility change')
    assertLaunchWarning(true)
    advanceTime(5800)
    standaloneRun = { ...standaloneRun, routes: [
      { ...standaloneRun.routes[0], phase: 'running' }, standaloneRun.routes[1],
    ] }
    const readsBeforeWarningPoll = requests.length
    await pollWorkbench()
    await settle()
    assert.ok(requests.slice(readsBeforeWarningPoll).some(({ method, payload }) =>
      method === 'comparison.get' && payload.runId === standaloneRun.id))
    assert.equal(workbenchPollPeriod(), 2000, 'a running window keeps the fast interval even when the run phase is ready')
    assert.equal(requests.slice(readsBeforeWarningPoll).filter(({ method, payload }) =>
      method === 'comparison.get' && payload.runId === standaloneRun.id).length, 1, 'changing cadence does not read the same workbench twice')
    assertLaunchWarning(true)
    advanceTime(999)
    render()
    assertLaunchWarning(true)
    advanceTime(1)
    render()
    assertLaunchWarning(false)
    standaloneRun = { ...standaloneRun, routes: [
      { ...standaloneRun.routes[0], phase: 'idle' }, standaloneRun.routes[1],
    ] }
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 10000, 'settling the last active window restores the slower interval')
    const idleStandalone = standaloneRun
    const unconfirmed = { ...idleStandalone, phase: 'running', routes: [
      idleStandalone.routes[0],
      { ...idleStandalone.routes[1], phase: 'uncertain', dispatches: [{ id: 'unconfirmed-send', requestId: 'unconfirmed-send',
        createdAt: date, uncertainSince: new Date(time).toISOString(),
        question: 'Confirm delivery', text: 'Confirm delivery', mode: 'queue', phase: 'uncertain' }] },
    ] }
    standaloneRun = { ...idleStandalone, routes: [idleStandalone.routes[0], {
      ...idleStandalone.routes[1], priorAttempts: [{ sessionId: 'previous-attempt', dispatches: unconfirmed.routes[1].dispatches }],
    }] }
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 10000, 'historical delivery records do not drive current workbench polling')
    standaloneRun = unconfirmed
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 2000, 'an unsettled delivery keeps the fast interval')
    advanceTime(89_999)
    assert.equal(workbenchPollPeriod(), 2000)
    advanceTime(1)
    assert.equal(workbenchPollPeriod(), 10000, 'an unconfirmed-only workbench slows down even if the run is still marked running')
    standaloneRun = { ...unconfirmed, routes: [{ ...unconfirmed.routes[0], phase: 'running' }, unconfirmed.routes[1]] }
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 2000, 'another active window keeps the fast interval')
    standaloneRun = { ...idleStandalone, phase: 'running', routes: [
      { ...idleStandalone.routes[0], phase: 'needs-attachments', dispatches: [] },
      { ...idleStandalone.routes[1], phase: 'not-sent', dispatches: [] },
    ] }
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 10000, 'waiting for user attachments or send does not keep the fast interval')
    standaloneRun = { ...standaloneRun, routes: [
      standaloneRun.routes[0], { ...standaloneRun.routes[1], phase: 'uncertain' },
    ] }
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 2000, 'an unconfirmed route without its dispatch gets a recovery window')
    advanceTime(45_000)
    standaloneRun = { ...standaloneRun, updatedAt: new Date(time).toISOString() }
    await pollWorkbench()
    await settle()
    workbenchEvents.dispatchEvent(new Event('blur'))
    assert.equal(workbenchPollPeriod(), undefined)
    assert.ok(![...timeouts.values()].some(timeout => timeout.due === time + 45_000), 'backgrounding clears the fast-window downgrade timer')
    advanceTime(45_000)
    assert.equal(workbenchPollPeriod(), undefined, 'the elapsed fast window does not create a timer in the background')
    workbenchEvents.dispatchEvent(new Event('focus'))
    await settle()
    assert.equal(workbenchPollPeriod(), 10000, 'refreshing and backgrounding do not extend the recovery window')
    standaloneRun = idleStandalone
    await pollWorkbench()
    await settle()
    assertLaunchWarning(false)
    assert.deepEqual(retained, ['standalone-a', 'standalone-b'])
    assert.match(byName('窗口 1 的工作树').props.title, /独立工作树.*\/standalone\/a/)
    assert.match(byName('窗口 2 的工作树').props.title, /独立工作树.*\/standalone\/b/)
    const requestsBeforeWorktree = requests.length
    byName('窗口 1 的工作树').props.onClick()
    render()
    assert.ok(byName('窗口 1 的工作树详情'))
    assert.deepEqual(byName('工作目录路径').children, ['/standalone/a'])
    // A missing clipboard API must leave a selectable path and an actionable error.
    await byName('复制目录').props.onClick()
    render()
    assert.ok(byText('复制失败，请选中上方路径手动复制。', 'p'))
    byName('工作树设置').props.onClick()
    await settle()
    assert.equal(byName('窗口 1 的工作树详情'), undefined)
    assert.ok(byName('工作树位置'))
    assert.equal(byName('新建时使用'), undefined)
    byName('关闭设置').props.onClick()
    render()
    assert.deepEqual(requests.slice(requestsBeforeWorktree).map(({ method }) => method),
      ['comparison.worktree.list', 'comparison.git.status', 'comparison.settings.get'],
      'directory inspection must not change session or workspace')
    byName('窗口 2 的工作树').props.onClick()
    await settle()
    assert.equal(byName('使用项目目录').props.disabled, false)
    assert.equal(byText('新建工作树').props.disabled, false)
    const selectableTrees = byName('切换工作目录')
    assert.deepEqual(selectableTrees.children.map(row => row.props.key), ['/standalone/b', '/standalone', '/existing-feature'])
    assert.equal(selectableTrees.children[0].props['aria-current'], 'true')
    assert.ok(find(selectableTrees.children[0], node => node.props.title === '当前工作树'))
    assert.ok(find(selectableTrees.children[0], node => node.type === 'small' && node.children.includes('当前窗口')))
    // A tree another window already works in is labelled before choosing it.
    assert.match(byName('feature/review · 正在被「窗口 1」使用').props.title, /共用时，文件改动会互相影响。/)
    byName('feature/review · 正在被「窗口 1」使用').props.onClick()
    await settle()
    assert.ok(byText('该工作树仍被其他会话使用。', 'p'))
    assert.match(byName('窗口 2 的工作树').props.title, /\/standalone\/b/)
    byName('feature/review · 正在被「窗口 1」使用').props.onClick()
    await settle()
    assert.ok(find(byName('窗口 2 的工作树'), (node) => node.type === 'span' && node.children.includes('feature/review')))
    assert.equal(byName('窗口 2 的工作树详情'), undefined)
    worktreeOptions = {git: true, projectWorktree: '/standalone',
      worktrees: [{path: '/standalone', branch: 'main'}, {path: '/existing-feature', branch: 'feature/review'}],
      branches: ['main', 'feature/review', 'release', 'reserved-continuation'], resumableBranches: ['reserved-continuation']}
    const cleanTree = { 'standalone-b-worktree-2': { branch: 'feature/review', changed: 0, conflicts: 0, files: [] } }
    let finishOlderGitRead, finishScopedGitRead
    nextMergeGitRead = { pending: new Promise(resolve => { finishOlderGitRead = resolve }), statuses: cleanTree }
    const olderGitRead = [...gitStatusIntervals.values()].at(-1)()
    worktreeGitStatus = { 'standalone-b-worktree-2': { branch: 'feature/review', changed: 80, conflicts: 0,
      files: Array.from({length: 60}, (_, index) => ({path: `edited-${index}.md`, unstaged: true})) } }
    nextMergeGitRead = { pending: new Promise(resolve => { finishScopedGitRead = resolve }) }
    const beforeBranch = requests.length
    byName('窗口 2 的工作树').props.onClick()
    await settle()
    const treeChooserBody = find(byName('窗口 2 的工作树详情'), node => node.props.className === 'dsh-comparison__worktree-body')
    assert.ok(find(treeChooserBody, node => node.props['aria-label'] === '切换工作目录'))
    assert.ok(find(treeChooserBody, node => node.props['aria-label'] === '在当前目录切换 Git 分支'))
    assert.ok(byText('切换工作目录', 'div'))
    assert.ok(byText('在当前目录切换 Git 分支', 'div'))
    assert.equal(byName('选择本地分支'), undefined)
    assert.equal(byName('切换当前工作树的分支'), undefined)
    assert.equal(byName('返回工作树列表'), undefined)
    const localBranchRows = () => byName('在当前目录切换 Git 分支').children.filter(node => node.type === 'li')
    const releaseBranch = () => find(localBranchRows().find(row => row.props.key === 'release'), node => node.type === 'button')
    assert.equal(releaseBranch().props.disabled, true, 'branch switching waits for the selected window’s Git check')
    assert.ok(byText('正在检查 Git 改动…', 'p'))
    assert.equal(byName('使用项目目录').props.disabled, false, 'directory selection remains usable during the Git check')
    finishScopedGitRead()
    await settle()
    finishOlderGitRead()
    await olderGitRead
    await settle()
    assert.equal(byText('正在检查 Git 改动…', 'p'), undefined)
    assert.deepEqual(localBranchRows().map(row => row.props.key), ['release', 'reserved-continuation'],
      'branches checked out in worktrees stay in the worktree list')
    assert.equal(find(byName('在当前目录切换 Git 分支'), node => String(node.props['aria-label']).startsWith('删除工作树目录 ')), undefined)
    assert.equal(releaseBranch().props.disabled, true, 'an older all-window poll cannot overwrite newer dirty status')
    const dirtyChooser = byName('窗口 2 的工作树详情')
    assert.ok(find(dirtyChooser, node => node.children.includes('80 个改动')))
    assert.equal(find(dirtyChooser, node => node.props['aria-label'] === '未提交文件' || node.children.includes('edited-0.md')), undefined)
    assert.deepEqual(requests.slice(beforeBranch).map(({method}) => method), ['comparison.worktree.list', 'comparison.git.status'],
      'opening the combined chooser reads the list and the current Git status')
    assert.deepEqual(requests.at(-1).payload, {runId: standaloneRun.id, routeId: 'b', includeTarget: false},
      'opening one chooser refreshes Git for its window only')
    worktreeGitStatus = { 'standalone-b-worktree-2': { unavailable: true } }
    await [...gitStatusIntervals.values()].at(-1)()
    await settle()
    assert.deepEqual(requests.at(-1).payload, {runId: standaloneRun.id, activeOnly: true},
      'routine Git refreshes still cover the active windows and skip detached history')
    assert.ok(byText('Git 状态暂不可用', 'p'))
    assert.match(byName('窗口 2 的工作树').props['aria-description'], /Git 状态暂不可用/)
    worktreeGitStatus = cleanTree
    await [...gitStatusIntervals.values()].at(-1)()
    await settle()
    assert.equal(releaseBranch().props.disabled, false)
    assert.equal(byName('reserved-continuation').props.disabled, true)
    assert.ok(byText('续聊保留', 'small'))
    releaseBranch().props.onClick()
    await settle()
    assert.ok(byText('当前工作树有未提交改动。', 'p'))
    assert.ok(byName('切换工作目录'))
    assert.ok(byName('在当前目录切换 Git 分支'))
    assert.match(byName('窗口 2 的工作树').props.title, /feature\/review.*\/existing-feature/)
    releaseBranch().props.onClick()
    await settle()
    assert.equal(requests.filter(({ method }) => method !== 'comparison.git.status').at(-1).method, 'comparison.worktree.branch')
    assert.equal(byName('窗口 2 的工作树详情'), undefined)
    assert.match(byName('窗口 2 的工作树').props.title, /release.*\/existing-feature/)
    assert.equal(standaloneRun.routes[1].sessionId, 'standalone-b-worktree-2')
    worktreeOptions = undefined
    assert.equal(byName('双格布局').props['aria-pressed'], true)
    assert.deepEqual(byName('窗口布局').children.map((node) => node.props['data-layout-preset']),
      ['single', 'dual', 'triple', 'quad', 'hexa'])
    // Layout buttons only change the pane count once the workbench can manage
    // windows (a live native run). This stored run has no merge/adoption state, so
    // the layout stays at the persisted two-window arrangement.
    assert.equal(byName('双格布局').props['aria-pressed'], true)
    assert.ok(byName('广播消息'))
    assert.equal(byName('广播记录'), undefined)
    assert.equal(byText('对比本轮'), undefined)
    change(byName('广播消息'), 'First standalone question')
    render()
    const collapse = find(byName('广播输入框'), (node) => node.props['aria-label'] === '收起广播栏')
    assert.equal(collapse.props.type, 'button')
    assert.equal(collapse.props['aria-expanded'], true)
    collapse.props.onClick()
    render()
    assert.equal(byName('广播输入框'), undefined)
    assert.equal(requests.some(({ method }) => method === 'comparison.followup'), false)
    const expand = find(screen, (node) => node.type === 'button' && node.props.title === '展开底部广播栏，给多个窗口发同一条消息')
    assert.equal(expand.props['aria-expanded'], false)
    expand.props.onClick()
    render()
    assert.equal(byName('广播消息').props.value, 'First standalone question')
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    const { clientRequestId: standaloneSubmission, attachments: standaloneAttachments, ...standalonePayload } =
      requests.find(({ method }) => method === 'comparison.followup').payload
    assert.equal(standaloneSubmission, requests.find(({ method }) => method === 'comparison.followup.reserve').payload.clientRequestId)
    assert.deepEqual(standaloneAttachments, [])
    assert.deepEqual(standalonePayload,
      { runId: standaloneRun.id, routeIds: ['a', 'b'], text: 'First standalone question', mode: 'queue' })
    const readsBeforeResults = pollRequests().filter(({ method }) => method === 'comparison.get').length
    let releaseResultsRead
    workbenchReadGate = new Promise(resolve => { releaseResultsRead = resolve })
    openLatestWindowResults()
    render()
    assert.equal(pollRequests().filter(({ method }) => method === 'comparison.get').length, readsBeforeResults + 1,
      'opening the results reads the latest workbench without waiting for its timer')
    for (const visibilityState of ['hidden', 'visible', 'hidden', 'visible']) {
      document.visibilityState = visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
    }
    assert.equal(pollRequests().filter(({ method }) => method === 'comparison.get').length, readsBeforeResults + 1,
      'visibility changes do not add concurrent reads')
    workbenchReadGate = undefined
    releaseResultsRead()
    await settle()
    assert.equal(pollRequests().filter(({ method }) => method === 'comparison.get').length, readsBeforeResults + 2,
      'visibility changes during a read trigger one follow-up')
    assert.ok(byText('独立工作台', 'span'))
    assert.ok(byText('abcdef0123', 'code'))
    // Cleanup needs an adopted or dismissed run; this run has neither, so the
    // standalone workbench no longer offers worktree cleanup here.
    assert.equal(byName('清理工作树'), undefined)
    assert.ok(byText('独立路线结果', 'div'))

    byName('设置').props.onClick()
    await settle()
    assert.equal(byName('默认工作目录'), undefined)
    assert.equal(byName('固定工作目录'), undefined)
    assert.equal(byName('当前工作空间'), undefined)
    assert.deepEqual(byName('设置分类').children.flat().map((tab) => tab.children[0]),
      ['窗口与模型', 'Agent 发起', '工作树与分支', '网页对话'])
    assert.equal(settingsTab('窗口与模型').props['aria-current'], 'page')
    assert.equal(byName('打开工作台时'), undefined)
    assert.ok(byName('默认外援预设'))
    assert.equal(byName('外援 1 默认模型'), undefined, 'only the preset editor changes each preset model')
    assert.equal(byName('首次使用的布局').props.value, 'dual')
    change(byName('首次使用的布局'), 'single')
    render()
    assert.equal(byName('首次使用的布局').props.value, 'single')
    byName('单格模型').props.onClick()
    render()
    assert.ok(byName('窗口 1 默认模型'))
    assert.equal(byName('窗口 2 默认模型'), undefined)
    change(byName('窗口 1 默认模型'), JSON.stringify([routeB.model.provider, routeB.model.model]))
    change(byName('首次使用的布局'), 'quad')
    byName('四格模型').props.onClick()
    render()
    assert.equal(byName('窗口 4 默认模型').props.value, '')
    change(byName('窗口 3 默认模型'), JSON.stringify(['provider', 'alpha']))
    selectSettingsTab('Agent 发起')
    assert.equal(byName('默认外援预设'), undefined)
    assert.equal(byName('Agent 发起时').props.value, 'direct')
    assert.deepEqual(byName('Agent 发起时').children.map(option => option.props.value), ['ask', 'direct'])
    change(byName('Agent 发起'), 'manual')
    render()
    assert.equal(byName('Agent 发起时'), undefined)
    change(byName('Agent 发起'), 'explicit')
    render()
    assert.equal(byName('Agent 发起时').props.value, 'direct')
    change(byName('Agent 发起时'), 'ask')
    render()
    assert.equal(byName('Agent 发起时').props.value, 'ask')
    byText('配置外援预设').props.onClick()
    render()
    assert.equal(settingsTab('窗口与模型').props['aria-current'], 'page')
    assert.ok(byName('默认外援预设'))
    assert.ok(byName('编辑预设'))
    assert.equal(byName('外援 1 默认模型'), undefined)
    byText('新增预设').props.onClick()
    render()
    assert.equal(byName('窗口 1 名称').props.value, '窗口 1')
    byText('保存设置').props.onClick()
    await settle()
    assert.ok(byText('请填写预设和窗口名称，并为每个窗口选择模型。', 'span'))
    assert.equal(requests.some(({ method }) => method === 'comparison.settings.save'), false)
    byText('删除预设').props.onClick()
    render()
    byText('复制预设').props.onClick()
    render()
    const copiedPresetId = byName('编辑预设').props.value
    assert.notEqual(copiedPresetId, 'preset')
    change(byName('预设名称'), '团队配置')
    change(byName('窗口 1 名称'), '性能复核')
    change(byName('预设验收命令'), '')
    change(byName('默认外援预设'), copiedPresetId)
    render()
    change(byName('编辑预设'), 'preset')
    render()
    byText('删除预设').props.onClick()
    render()
    assert.equal(byName('独立默认预设'), undefined)
    assert.equal(byName('编辑预设').props.value, obsoletePreset.id)
    assert.ok(byText('provider / retired · 不可用', 'option'))
    change(byName('窗口 1 名称'), '旧版复核')
    selectSettingsTab('工作树与分支')
    assert.equal(byText('采纳后取消其他窗口的待发广播', 'label'), undefined)
    assert.equal(byText('完成后提醒清理未采纳的工作树', 'label'), undefined)
    assert.equal(byName('工作树目录'), undefined)
    change(byName('工作树位置'), 'custom')
    render()
    change(byName('工作树目录'), '/worktree-root')
    const namingDetails = find(byName('命名规则'), node => node.type === 'details')
    assert.equal(namingDetails.props.open, false)
    namingDetails.props.onToggle({ currentTarget: { open: true } })
    render()
    change(byName('目录名称模板'), '{window}-{date}')
    change(byName('Git 分支前缀'), 'assist/team')
    byText('保存设置').props.onClick()
    await settle()
    assert.ok(byText('设置暂未保存', 'span'))
    selectSettingsTab('窗口与模型')
    change(byName('编辑预设'), copiedPresetId)
    render()
    assert.equal(byName('预设名称').props.value, '团队配置')
    assert.equal(byName('窗口 1 名称').props.value, '性能复核')
    byText('保存设置').props.onClick()
    await settle()
    assert.equal(byName('对比设置'), undefined)
    assert.equal(byName('请外援工作台').props['data-maximized'], undefined)
    assert.equal(standaloneSettings.worktree.directory, '/worktree-root')
    assert.equal(standaloneSettings.worktree.nameTemplate, '{window}-{date}')
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.settings.save').at(-1).payload.layoutModelChanges,
      [{ layout: 'single', index: 0, model: routeB.model }, { layout: 'quad', index: 2, model: routeA.model }])
    assert.deepEqual(standaloneSettings.presets.find(({ id }) => id === obsoletePreset.id).slots[0],
      { title: '旧版复核', model: oldModel, instruction: '' })
    byName('设置').props.onClick()
    await settle()
    byName('单格模型').props.onClick()
    render()
    assert.equal(byName('窗口 1 默认模型').props.value, JSON.stringify([routeB.model.provider, routeB.model.model]))
    byText('管理预设').props.onClick()
    render()
    change(byName('编辑预设'), obsoletePreset.id)
    render()
    byText('删除预设').props.onClick()
    render()
    byText('保存设置').props.onClick()
    await settle()
    assert.equal(standaloneSettings.presets.length, 1)

    byName('历史').props.onClick()
    render()
    byText('新建工作台').props.onClick()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'fresh-workbench')
    assertLaunchWarning(false)
    assert.equal(byName('请外援工作台').props['data-maximized'], undefined)
    assert.equal(byName('窗口 1 名称'), undefined)
    assert.equal(byName('共同验收命令'), undefined)
    assert.equal(byName('配置窗口'), undefined)
    assert.ok(byName('窗口 1'))
    assert.ok(byName('窗口 2'))
    assert.ok(byName('窗口 3'))
    assert.ok(byName('窗口 4'))
    assert.ok(find(byName('窗口 1'), (node) => node.props['data-multipane-native-conversation'] === 'fresh-workbench-0'))
    assert.deepEqual(projectRun.routes.map(({ model }) => model), [undefined, undefined, routeA.model, undefined])
    assert.equal(byName('窗口 2 模型'), undefined)
    assert.equal(byName('窗口 2 分工'), undefined)
    const standaloneOpenCount = () => requests.filter(({ method }) => method === 'comparison.standalone.open').length
    assert.equal(standaloneOpenCount(), 2)
    standaloneHistoryAvailable = true
    storage.set('dsh-multipane.presentation.' + standaloneRun.id,
      JSON.stringify({ layout: 'multiple', defaultLayout: 'auto', maximized: true }))
    async function explicitlyOpenPreviousStandalone() {
      const beforeOpening = standaloneOpenCount()
      layout.selectPanel(null)
      render()
      layout.selectPanel('multipane')
      await settle()
      assert.equal(standaloneOpenCount(), beforeOpening + 1, 'DSH starts a new workbench with the old resume preference')
      assert.equal(byName('请外援工作台').props['data-comparison-run'], 'fresh-workbench')
      byName('历史').props.onClick()
      await settle()
      assert.deepEqual(requests.findLast(({ method }) => method === 'comparison.list').payload, { entry: 'standalone' })
      buttonIn(byName('对比历史'), standaloneRun.question).props.onClick()
      await settle()
      assert.equal(byName('请外援工作台').props['data-comparison-run'], standaloneRun.id)
      assert.equal(standaloneOpenCount(), beforeOpening + 1, 'the history action opens the original workbench')
    }
    await explicitlyOpenPreviousStandalone()
    assert.equal(byName('请外援工作台').props['data-maximized'], undefined)
    assertLaunchWarning(false)

    const previousTaskRun = run
    layout.selectPanel(null)
    render()
    advanceTime(1)
    run = notice = makeRun({ id: 'agent-dirty-start', entry: 'task', trigger: 'tool', nativeWorkbench: true,
      sourceSessionId: activeSession, phase: 'waiting_layout', pendingLayout: 'dual', routes: [],
      gitWarning: 'dirty', createdAt: new Date(time).toISOString() })
    await pollNotifications()
    await settle()
    assert.equal(selectedPanel, 'multipane')
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'agent-dirty-start')
    assert.ok(byName('确认窗口布局'))
    assertLaunchWarning(false)
    const beforeLayoutConfirmation = requests.length
    byText('确认并开始').props.onClick()
    await settle()
    assert.equal(run.phase, 'ready')
    assert.deepEqual(requests.slice(beforeLayoutConfirmation)
      .filter(({ method }) => method === 'comparison.confirmLayout' || method === 'comparison.get').map(({ method }) => method),
    ['comparison.confirmLayout', 'comparison.get'], 'confirming the layout checks readiness before any scheduled poll')
    assertLaunchWarning(true)
    advanceTime(7000)
    render()
    assertLaunchWarning(false)
    layout.selectPanel(null)
    render()
    advanceTime(1)
    nativeSessionStatus.set(activeSession, { running: true, completionUnread: false })
    nativeStatusListeners.forEach(listener => listener())
    assert.equal(notificationPollPeriod(), 2000)
    await settle()
    notice = undefined
    let finishBeforeCompletion
    responseGate = new Promise(resolve => { finishBeforeCompletion = resolve })
    const staleNotificationRead = pollNotifications()
    run = notice = makeRun({ id: 'agent-dirty-ready', entry: 'task', trigger: 'tool', nativeWorkbench: true,
      sourceSessionId: activeSession, phase: 'ready', sourceAtSeq: 1, gitWarning: 'dirty', createdAt: new Date(time).toISOString() })
    nativeSessionStatus.set(activeSession, { running: false, completionUnread: true })
    nativeStatusListeners.forEach(listener => listener())
    finishBeforeCompletion()
    await staleNotificationRead
    responseGate = undefined
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'agent-dirty-ready',
      'source completion queues a second read when the first captured an older notification result')
    assertLaunchWarning(true)
    byName('关闭未提交改动提示').props.onClick()
    render()
    assertLaunchWarning(false)
    await pollWorkbench()
    await settle()
    assertLaunchWarning(false)
    notice = undefined
    run = previousTaskRun
    layout.selectPanel(null)
    render()
    assert.equal(notificationPollPeriod(), 10000, 'an explicitly idle source uses the slow notification interval')
    const notificationCount = () => requests.filter(({ method }) => method === 'comparison.notifications').length
    const beforeNotificationHide = notificationCount()
    document.visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    workbenchEvents.dispatchEvent(new Event('focus'))
    await pollNotifications()
    assert.equal(notificationCount(), beforeNotificationHide)
    assert.equal(notificationPollPeriod(), undefined, 'a hidden page stops the notification timer')
    document.visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    workbenchEvents.dispatchEvent(new Event('focus'))
    await settle()
    assert.equal(notificationCount(), beforeNotificationHide + 1, 'foreground events coalesce while refreshing notifications')
    advanceTime(200)
    workbenchEvents.dispatchEvent(new Event('focus'))
    await settle()
    assert.equal(notificationCount(), beforeNotificationHide + 2, 'window focus wakes idle notification polling')
    const beforeNotificationBlur = notificationCount()
    workbenchEvents.dispatchEvent(new Event('blur'))
    await pollNotifications()
    await settle()
    assert.equal(document.visibilityState, 'visible')
    assert.equal(notificationPollPeriod(), undefined, 'losing window focus stops notifications even when visible')
    assert.equal(notificationCount(), beforeNotificationBlur)
    workbenchEvents.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    assert.equal(notificationCount(), beforeNotificationBlur + 1, 'returning to the window makes one notification check')
    nativeInputQueue.set(activeSession, ['queued-prompt'])
    sessionListeners.forEach(listener => listener())
    assert.equal(notificationPollPeriod(), 2000, 'an admitted native queue stays on the fast interval')
    nativeInputQueue.clear()
    sessionListeners.forEach(listener => listener())
    await settle()
    assert.equal(notificationCount(), beforeNotificationBlur + 2)
    const childId = activeSession === 'A' ? 'C' : 'A'
    notificationChildren.set(activeSession, [childId])
    sessionActivity.set(childId, true)
    sessionListeners.forEach(listener => listener())
    assert.equal(notificationPollPeriod(), 2000, 'a running child keeps polling fast')
    sessionActivity.set(childId, false)
    sessionListeners.forEach(listener => listener())
    await settle()
    assert.equal(notificationCount(), beforeNotificationBlur + 3, 'a settling child triggers a notification read')
    assert.equal(notificationPollPeriod(), 10000)
    notificationChildren.clear()
    sessionActivity.clear()
    nativeSessionStatus.clear()
    sessionListeners.forEach(listener => listener())
    assert.equal(notificationPollPeriod(), 2000, 'unknown native activity starts on the fast fallback')
    advanceTime(59_999)
    assert.equal(notificationPollPeriod(), 2000)
    advanceTime(1)
    assert.equal(notificationPollPeriod(), 10000, 'persistent unknown activity falls back to the slow interval')
    sessionActivity.set(activeSession, true)
    sessionListeners.forEach(listener => listener())
    advanceTime(60_000)
    assert.equal(notificationPollPeriod(), 2000, 'confirmed activity has no grace period limit')
    sessionActivity.clear()
    sessionListeners.forEach(listener => listener())

    assert.equal(command.label(), '请外援')
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.equal(selectedPanel, 'multipane')
    assert.equal(byName('请外援工作台').props['data-source-session-id'], 'B')
    await explicitlyOpenPreviousStandalone()

    const unbornSubdir = '/unborn-git-workbench/subdir'
    gitStates.set(unbornSubdir, { status: 'unborn', cwd: unbornSubdir, root: '/unborn-git-workbench' })
    initialPreviewFiles.set(unbornSubdir, [])
    initialPreviewGate = new Promise((resolve) => { releaseInitialPreview = resolve })
    projectMenu.resolve({ path: unbornSubdir })[0].run()
    await settle()
    assert.ok(byName('创建首个 Git 提交'))
    releaseInitialPreview()
    initialPreviewGate = undefined
    await settle()
    assert.ok(byName('创建首个 Git 提交'))
    assert.equal(byText('创建首个提交并打开'), undefined, 'a subdirectory with no candidates hands the next step over')
    assert.equal(byText('从仓库根目录打开').props.disabled, false, 'the recoverable next step is the primary action')
    assert.equal(byText('重新检查 Git').props.disabled, false)
    assert.equal(byText('仅打开对话'), undefined)

    const sourceBeforeCancel = activeSession
    const beforeGitSetupCancel = requests.length
    byText('取消').props.onClick()
    await settle()
    assert.equal(selectedPanel, null, 'cancelling a new workbench returns to the host conversation')
    assert.equal(activeSession, sourceBeforeCancel)
    assert.equal(byText('打开多窗口'), undefined)
    assert.ok(!requests.slice(beforeGitSetupCancel).some(({ method }) =>
      method === 'comparison.standalone.open' || method === 'comparison.git.initial.commit'))
    initialPreviewFiles.set(unbornSubdir, [
      { path: 'root.txt', selected: true }, { path: 'subdir-other/file', selected: true },
      { path: 'subdir/readme', selected: true },
    ])
    projectMenu.resolve({ path: unbornSubdir })[0].run()
    await settle()
    assert.equal(byText('创建首个提交并打开').props.disabled, false)
    assert.ok(byText('将把 3 个文件纳入首个本地提交，再创建工作树。', 'p'))
    openInitialCommitFiles()
    const subdirFile = find(byName('首个提交的文件'), node => node.type === 'label' &&
      node.children.some(child => child?.type === 'code' && child.children.includes('subdir/readme')))
    find(subdirFile, node => node.type === 'input').props.onChange({ currentTarget: { checked: false } })
    render()
    assert.equal(byText('创建首个提交并打开').props.disabled, true, 'root and sibling files cannot populate this worktree subdirectory')
    byText('取消').props.onClick()
    await settle()

    gitStates.set(emptyGitRoot, { status: 'missing', cwd: emptyGitRoot, root: emptyGitRoot })
    projectMenu.resolve({ path: emptyGitRoot })[0].run()
    await settle()
    openInitialCommitFiles()
    byText('清空').props.onClick()
    render()
    assert.equal(byText('初始化 Git 并打开').props.disabled, true, 'clearing a nonempty preview does not allow an empty commit')
    byText('取消').props.onClick()
    await settle()
    initialPreviewFiles.set(emptyGitRoot, [])
    projectMenu.resolve({ path: emptyGitRoot })[0].run()
    await settle()
    assert.ok(byName('初始化 Git'))
    assert.ok(byText('将创建一个空的本地提交，再创建工作树。', 'p'))
    assert.equal(byText('查看或调整文件'), undefined)
    assert.equal(byName('首个提交的文件'), undefined)
    assert.equal(byText('仅打开对话'), undefined)
    const initialCommit = byText('初始化 Git 并打开')
    assert.equal(initialCommit.props.disabled, false)
    const beforeEmptyCommit = requests.length
    initialCommit.props.onClick()
    await settle()
    const writes = requests.slice(beforeEmptyCommit).filter(({ method }) =>
      method === 'comparison.git.initial.commit' || method === 'comparison.standalone.open')
    assert.deepEqual(writes.map(({ method }) => method), ['comparison.git.initial.commit', 'comparison.standalone.open'])
    assert.deepEqual(writes[0].payload, { cwd: emptyGitRoot, fingerprint: 'initial-files', paths: [] })
    assert.equal(writes[1].payload.cwd, emptyGitRoot)
    assert.equal(writes[1].payload.chatOnly, undefined)
    assert.equal(byName('初始化 Git'), undefined)
    assert.equal(byName('请外援工作台').props['data-comparison-run'], projectRun.id)

    const adoptedPane = projectRun.routes[1]
    saveProjectRun({ ...projectRun, selection: { routeId: adoptedPane.id, sessionId: adoptedPane.sessionId } })
    await pollWorkbench()
    await settle()
    const workbenchHeader = () => find(byName('请外援工作台'), node =>
      node.type === 'header' && node.props.className === 'dsh-multipane__header')
    const showOtherWindows = '显示其他 ' + (projectRun.routes.length - 1) + ' 个窗口'
    assert.ok(byName('窗口 1'))
    assert.equal(buttonIn(workbenchHeader(), '只显示当前窗口'), undefined)
    assert.equal(buttonIn(workbenchHeader(), showOtherWindows), undefined)
    const focusHeader = find(byName(adoptedPane.title), node => node.type === 'header')
    const maximizeAdopted = find(focusHeader, node => node.props['aria-label'] === `最大化窗口 · ${adoptedPane.title}`)
    assert.equal(maximizeAdopted.props.title, '最大化窗口')
    maximizeAdopted.props.onClick()
    render()
    assert.equal(byName('窗口 1'), undefined)
    assert.ok(byName(adoptedPane.title))
    assert.ok(buttonIn(workbenchHeader(), showOtherWindows))
    saveProjectRun(projectRun)

    retained.length = 0
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.equal(byName('请外援工作台').props['data-source-session-id'], 'B')
    assert.equal(requests.filter(({ method }) => method === 'comparison.prepare').at(-1).payload.sourceSessionId, 'B')
    assert.ok(find(byName('主线'), (node) => node.props['data-multipane-native-conversation'] === 'B'))
    assert.match(byName('主线 的工作树').props.title, /主线工作目录.*\/source\/b/)
    // The inline "新增窗口配置" launch form belonged to the removed non-native
    // workbench; a native task workbench starts straight from the confirmed plan.
    assert.equal(byName('新增窗口配置'), undefined)
    assert.deepEqual(retained, ['B'])
    assert.equal(byName('主线').props['data-focused'], undefined)
    const currentGrid = find(screen, (node) => node?.type === 'div' && node.props['data-layout'])
    assert.ok(currentGrid)
    assert.equal(currentGrid.children.find((node) => node?.type === 'article').props['aria-label'], '主线')
    const previousResult = { ...latest, id: 'previous-a', tests: [{ command: 'npm test', output: 'PASS', status: 'passed' }] }
    const discussion = (id, reply) => ({ id, status: 'completed', createdAt: date, replies: [reply], tests: [] })
    const previousBatch = { id: 'previous-batch', createdAt: date, question: 'Previous batch', mode: 'queue', routeIds: ['a', 'b'] }
    const newestBatch = { id: 'newest-batch', createdAt: '2026-11-10T12:01:00Z', question: 'Newest batch', mode: 'queue', routeIds: ['a', 'b', 'c'] }
    const newestA = discussion('newest-a', 'Newest discussion A')
    newestA.replies.unshift('I will start by checking this.')
    const previousB = discussion('previous-b', 'Previous discussion B')
    const newestB = discussion('newest-b', 'Newest discussion B')
    const independentB = discussion('independent-b', 'Independent reply B')
    const dispatch = (batch, routeId, phase, result) => ({
      id: batch.id + '-' + routeId, broadcastId: batch.id, createdAt: batch.createdAt, question: batch.question, phase, result,
    })
    const updateStandaloneRoute = (id, update) => {
      standaloneRun = { ...standaloneRun, routes: standaloneRun.routes.map(route => route.id === id ? update(route) : route) }
    }
    async function refreshStandalone() {
      await pollWorkbench()
      await settle()
    }
    // Attach the broadcast history to the run the panel actually displays.
    standaloneRun = { ...standaloneRun, broadcasts: [previousBatch, newestBatch], routes: [
      { ...routeA, result: newestA, dispatches: [...routeA.dispatches,
        dispatch(previousBatch, 'a', 'completed', previousResult),
        dispatch(newestBatch, 'a', 'completed', newestA)] },
      { ...standaloneRun.routes[1], result: independentB, dispatches: [
        dispatch(previousBatch, 'b', 'completed', previousB),
        { ...dispatch(newestBatch, 'b', 'not-sent'), error: '本轮投递失败' },
        { id: 'independent-b', origin: 'native', createdAt: '2026-11-10T12:02:00Z', question: '单独追问', phase: 'completed', result: independentB },
      ] },
      { ...standaloneRun.routes[1], id: 'c', title: '窗口 3', sessionId: 'standalone-c', phase: 'running',
        result: discussion('earlier-c', 'Earlier standalone reply C'), dispatches: [dispatch(newestBatch, 'c', 'running')] },
    ] }
    run = standaloneRun
    await explicitlyOpenPreviousStandalone()
    const composer = () => byName('广播输入框')
    const compareRecent = () => buttonIn(composer(), '对比本轮')
    const historyEntry = () => find(composer(), node => node.type === 'button' && node.props['aria-label'] === '广播记录')
    assert.equal(byName('对比视图'), undefined)
    assert.equal(byText('对话'), undefined)
    assert.equal(byText('结果'), undefined)
    assert.ok(composer())
    assert.equal(byText('对比本轮'), undefined, 'the older comparable batch cannot enable the shortcut')
    buttonIn(composer(), '对比最新结果').props.onClick()
    render()
    assert.equal(broadcastPicker().props.value, '')
    assert.ok(byText('各窗口最新结果', 'h2'))
    assert.ok(byText('Newest discussion A', 'div'))
    assert.ok(byText('Independent reply B', 'div'))
    byText('返回对话').props.onClick()
    render()
    historyEntry().props.onClick()
    render()
    assert.ok(buttonIn(broadcastHistory(), '对比本轮'))
    buttonIn(broadcastHistory(), '查看本轮').props.onClick()
    render()
    assert.equal(broadcastHistory(), undefined)
    assert.equal(broadcastPicker().props.value, newestBatch.id)
    assert.ok(byText('Newest batch', 'h2'))
    assert.ok(find(screen, node => node.type === 'header' && buttonIn(node, '返回对话')))
    assert.ok(byText('等待本轮回复', 'p'))
    assert.ok(byName('窗口 2 的结果'))
    assert.ok(find(byName('窗口 2 的结果'), node => node.type === 'p' && node.children.includes('本轮投递失败')))
    assert.ok(byName('补发本次广播 · 窗口 2'))
    assert.equal(byText('Latest reply', 'div'), undefined)
    assert.equal(byText('1 个文件', 'span'), undefined, 'summary does not borrow the previous round’s changes')
    assert.equal(byText('通过 1', 'span'), undefined, 'summary does not borrow the previous round’s tests')
    assert.equal(byText('预览并带回主线'), undefined)
    assert.equal(byName('各窗口对比'), undefined, 'results are shown once, on the cards')
    byText('返回对话').props.onClick()
    render()
    historyEntry().props.onClick()
    render()
    buttonIn(broadcastHistory(), '对比本轮').props.onClick()
    render()
    assert.equal(broadcastHistory(), undefined)
    assert.equal(broadcastPicker().props.value, previousBatch.id)
    assert.ok(byText('Previous batch', 'h2'))
    assert.ok(byText('Latest reply', 'div'))
    assert.ok(byText('未参与本轮广播', 'p'))
    const previousCard = byName('窗口 1 的结果')
    const previousReply = rawReply(previousCard)
    assert.ok(previousReply, 'the original reply is available inside a disclosure')
    assert.equal(Boolean(previousReply.props.open), false)
    assert.ok(find(previousCard, node => node.type === 'span' && node.children.includes('未核实 1')))
    assert.equal(byText('通过 0', 'span'), undefined)
    change(broadcastPicker(), newestBatch.id)
    render()
    assert.ok(byText('Newest batch', 'h2'))
    byText('返回对话').props.onClick()
    render()

    updateStandaloneRoute('b', route => ({ ...route, phase: 'running', dispatches: [
      route.dispatches[0], { ...dispatch(newestBatch, 'b', 'running'), pendingReply: newestB },
    ] }))
    await refreshStandalone()
    compareRecent().props.onClick()
    render()
    const checkingCard = byName('窗口 2 的结果')
    assert.ok(find(checkingCard, node => node.type === 'div' && node.children.includes('Newest discussion B')))
    assert.ok(find(checkingCard, node => node.props.role === 'status' && node.children.includes('正在核对文件改动…')))
    assert.equal(buttonIn(checkingCard, '采纳'), undefined)
    assert.equal(byName('补发本次广播 · 窗口 2'), undefined)
    byText('返回对话').props.onClick()
    render()

    updateStandaloneRoute('b', route => ({ ...route, phase: 'completed', result: newestB, dispatches: [
      route.dispatches[0], dispatch(newestBatch, 'b', 'completed', newestB),
    ] }))
    await refreshStandalone()
    assert.ok(compareRecent(), 'two saved discussion replies make a batch comparable')
    assert.equal(buttonIn(composer(), '对比最新结果'), undefined, 'recent and latest share one action slot')
    assert.equal(byName('对比视图'), undefined)
    assert.equal(find(screen, node => node.type === 'header' && buttonIn(node, '对比本轮')), undefined)
    change(byName('广播消息'), '还没发出的下一轮')
    render()
    assert.ok(compareRecent())
    for (const title of ['窗口 2', '窗口 3']) {
      const recipient = byName('广播给 ' + title)
      assert.equal(recipient.props.checked, true)
      recipient.props.onChange({ currentTarget: { checked: false } })
      render()
    }
    assert.ok(compareRecent(), 'the shortcut still compares the batch with only one recipient selected')

    const directReply = discussion('direct-a', 'Later direct reply A')
    updateStandaloneRoute('a', route => ({ ...route, result: directReply,
      dispatches: [...route.dispatches, { id: directReply.id, question: 'Single-window follow-up', phase: 'completed', result: directReply }],
    }))
    await refreshStandalone()
    compareRecent().props.onClick()
    await settle()
    assert.equal(broadcastPicker().props.value, newestBatch.id)
    assert.ok(byText('Newest batch', 'h2'))
    assert.ok(byText('Newest discussion A', 'div'))
    assert.ok(byText('Newest discussion B', 'div'))
    assert.ok(byText('Newest discussion A', 'p'), 'the excerpt shows the final reply')
    assert.ok(byText('2 个窗口有结果，1 个窗口等待回复。', 'div'))
    const pendingCard = byName('窗口 3 的结果')
    assert.ok(find(pendingCard, node => node.type === 'p' && node.children.includes('等待本轮回复')))
    assert.equal(rawReply(pendingCard), undefined)
    assert.equal(byText('Later direct reply A', 'div'), undefined)
    assert.equal(byText('Earlier standalone reply C', 'div'), undefined)

    const laterBatch = { id: 'later-batch', createdAt: '2026-11-10T12:02:00Z', question: 'Later batch', mode: 'queue', routeIds: ['a', 'c'] }
    standaloneRun = { ...standaloneRun, broadcasts: [...standaloneRun.broadcasts, laterBatch] }
    for (const id of laterBatch.routeIds) {
      updateStandaloneRoute(id, route => ({ ...route, dispatches: [...route.dispatches, dispatch(laterBatch, id, 'queued')] }))
    }
    await refreshStandalone()
    assert.ok(find(broadcastPicker(), node => node.type === 'option' && node.props.value === laterBatch.id))
    assert.equal(broadcastPicker().props.value, newestBatch.id, 'an open comparison stays bound to its batch')
    assert.ok(byText('Newest batch', 'h2'))
    byText('返回对话').props.onClick()
    render()
    assert.equal(byName('广播消息').props.value, '还没发出的下一轮')
    assert.equal(byName('广播给 窗口 2').props.checked, false)
    assert.equal(byName('广播给 窗口 3').props.checked, false)
    assert.equal(compareRecent(), undefined)

    openLatestWindowResults()
    render()
    assert.equal(broadcastPicker().props.value, '')
    assert.ok(byText('各窗口最新结果', 'h2'))
    assert.ok(byName('窗口 1 的结果版本'), 'per-window view preserves direct conversation results')
    // The panel keeps showing the same run; its direct conversation results remain.
    await pollWorkbench()
    await settle()
    assert.equal(byName('窗口 1 的结果版本').props.value, directReply.id)
    const latestReply = rawReply(byName('窗口 1 的结果'))
    assert.ok(latestReply)
    assert.ok(find(latestReply, node => node.type === 'div' && node.children.includes('Later direct reply A')))
    const directory = find(byName('窗口 1 的结果'), (node) => node.type === 'details'
      && node.children[0]?.type === 'summary' && node.children[0].children.includes('窗口目录'))
    assert.equal(directory?.props.open, undefined)
    assert.ok(find(directory, (node) => node.type === 'code' && node.children.includes(routeA.cwd)))
    change(byName('窗口 1 的结果版本'), 'first')
    render()
    assert.ok(byText('Original reply', 'div'))
    assert.equal(byText('Latest reply', 'div'), undefined)
    change(byName('窗口 1 的结果版本'), directReply.id)
    render()
    const cleanupBeforeSelection = requests.filter(({ method }) => method === 'comparison.cleanup.delete').length
    const standaloneFollowups = () => requests.filter(({ method, payload }) =>
      method === 'comparison.followup' && payload.runId === standaloneRun.id).length
    const followupsBeforeSelection = standaloneFollowups()
    const continueButton = buttonIn(byName('窗口 1 的结果'), '采纳')
    assert.match(continueButton.props['aria-description'], /原工作目录/)
    continueButton.props.onClick()
    await settle()
    if (adoptionDialog()) await confirmPaneAdoption()
    assert.equal(focusedPane, '窗口 1')
    assert.deepEqual([...new Set(retained.filter(id => id !== 'standalone-c'))],
      ['B', ...projectRun.routes.map(({ sessionId }) => sessionId), 'candidate-a', 'standalone-b'])
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(byName('窗口 3'), undefined)
    assert.equal(byName('广播输入框'), undefined)
    byText('显示其他 2 个窗口').props.onClick()
    await settle()
    assert.ok(byName('窗口 2'))
    assert.ok(byName('窗口 3'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.delete').length, cleanupBeforeSelection)
    assert.ok(byName('广播输入框'), 'restoring the layout brings back the broadcast composer')
    assert.equal(standaloneFollowups(), followupsBeforeSelection)
    updateStandaloneRoute('a', route => ({ ...route, result: latest, dispatches: [] }))
    await refreshStandalone()
    openLatestWindowResults()
    await settle()
    // A single saved version offers no picker. This earlier completed reply is still readable.
    assert.equal(byName('窗口 1 的结果版本'), undefined, 'one stored version needs no picker')
    const firstWindowCard = byName('窗口 1 的结果')
    assert.equal(buttonIn(firstWindowCard, '采纳'), undefined, 'an earlier reply cannot replace a later adoption')
    assert.ok(buttonIn(firstWindowCard, '在此窗口继续'))
    assert.ok(find(firstWindowCard, node => node.type === 'button' && node.children.includes('查看对话')), 'its conversation stays reachable')
    // The first window is the adoption target itself, so it never offers to fold into itself.
    assert.equal(find(firstWindowCard, node => node.type === 'button' && node.children.some(text => String(text).startsWith('预览并带回'))), undefined)

    // A window that retried elsewhere keeps its own latest attempt visible; the earlier
    // attempt stays reachable as history under the same window. Here 窗口 1 (standalone-a)
    // keeps a prior attempt so the version picker appears with more than one entry.
    const originalAttempt = standaloneRun.routes[0]
    standaloneRun = { ...standaloneRun, selection: { routeId: 'a', sessionId: originalAttempt.sessionId, resultId: 'first' }, routes: [
      { ...originalAttempt, phase: 'completed', result: first, dispatches: [{ question: 'Compare this', result: first }],
        priorAttempts: [{ sessionId: 'standalone-a-prior', cwd: originalAttempt.cwd, result: latest }] },
      standaloneRun.routes[1],
    ] }
    await pollWorkbench()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], standaloneRun.id)
    const versionPicker = byName('窗口 1 的结果版本')
    assert.ok(versionPicker, 'two attempts make the version picker available')
    versionPicker.props.onChange({currentTarget: {value: 'first'}})
    await settle()
    assert.ok(byText('Original reply', 'div'))
    assert.equal(byName('请外援工作台').props['data-comparison-run'], standaloneRun.id)
    assert.equal(byText('从此结果另开'), undefined)
    assert.equal(byText('新建独立工作树并继续'), undefined)
    assert.ok(!requests.some(({method}) => method === 'comparison.restore'))
    change(versionPicker, 'latest')
    await settle()
    assert.equal(byName('采纳 · 窗口 1'), undefined, 'a different historical session is read-only')
    find(byName('窗口 1 的结果'), node => node.type === 'button' && node.children.includes('查看对话')).props.onClick()
    await settle()
    const priorConversation = find(byName('窗口 1'), node => node.props['data-multipane-native-conversation'] === 'standalone-a-prior')
    assert.equal(priorConversation.props['data-multipane-history-only'], true)
    assert.ok(byText('正在查看旧会话。', 'span'))
    assert.equal(byName('选中 窗口 1 作为广播对象'), undefined)
    byText('返回当前窗口').props.onClick()
    await settle()
    assert.equal(byText('返回当前窗口'), undefined)
    const currentConversation = find(byName('窗口 1'), node => node.props['data-multipane-native-conversation'] === originalAttempt.sessionId)
    assert.equal(currentConversation.props['data-multipane-history-only'], undefined)
    byText('显示其他 1 个窗口').props.onClick()
    await settle()
    assert.ok(find(byName('窗口 1'), node => node.props['data-multipane-native-conversation'] === originalAttempt.sessionId))
    assert.ok(byName('选中 窗口 2 作为广播对象'))
    assert.ok(byName('广播输入框'))
    // Clear the temporary selection so later fresh workbenches start unselected.
    standaloneRun = { ...standaloneRun, selection: undefined }

    // Leaving a source while its notification is in flight must not replace the active session.
    layout.selectPanel(null)
    activeSession = 'B'
    time += 10
    sessionListeners.forEach((listener) => listener())
    await settle()
    time += 10
    notice = makeRun({ trigger: 'tool', id: 'tool-run', sourceAtSeq: 38, createdAt: new Date(time).toISOString() })
    let resolveNotice
    responseGate = new Promise((resolve) => { resolveNotice = resolve })
    const poll = pollNotifications
    const inflight = poll()
    const cNotifications = () => requests.filter(({method, payload}) =>
      method === 'comparison.notifications' && payload.sourceSessionId === 'C')
    const beforeSourceChange = cNotifications().length
    const unseenC = makeRun({ trigger: 'tool', id: 'older-tool-run-c', sourceSessionId: 'C', sourceAtSeq: 38,
      createdAt: new Date(time).toISOString() })
    activeSession = 'C'
    sessionActivity.set('C', false)
    time += 10
    notice = unseenC
    sessionListeners.forEach((listener) => listener())
    assert.equal(cNotifications().length, beforeSourceChange, 'source change waits for the previous read to settle')
    resolveNotice()
    await inflight
    await settle()
    assert.equal(cNotifications().length, beforeSourceChange + 1, 'switching to a known idle source checks it immediately')
    assert.equal(selectedPanel, null, 'neither a previous source reply nor an older current source notification may open')

    // Wait for the source turn, then open the Git choice without requiring a frozen context yet.
    assert.equal(notificationPollPeriod(), 10000)
    time += 10
    notice = makeRun({ id: 'tool-run-c', trigger: 'tool', sourceSessionId: 'C', phase: 'waiting_source',
      createdAt: new Date(time).toISOString() })
    await poll()
    assert.equal(selectedPanel, null)
    assert.equal(notificationPollPeriod(), 2000, 'a known notification waiting on the source keeps the fast interval')
    advanceTime(60_000)
    assert.equal(notificationPollPeriod(), 2000, 'waiting for the source boundary does not fall back')
    layout.selectPanel(null)
    notice = { ...notice, phase: 'preparing' }
    await poll()
    assert.equal(selectedPanel, null)
    notice = { ...notice, phase: 'preparing', gitSetupRequired: true }
    run = notice
    let finishBlurredRead
    responseGate = new Promise(resolve => { finishBlurredRead = resolve })
    const blurredRead = poll()
    workbenchEvents.dispatchEvent(new Event('blur'))
    assert.equal(notificationPollPeriod(), undefined)
    finishBlurredRead()
    await blurredRead
    assert.equal(selectedPanel, null, 'a completed request may not open a workbench while the window is unfocused')
    const beforeSourceFocus = cNotifications().length
    workbenchEvents.dispatchEvent(new Event('focus'))
    await settle()
    assert.equal(cNotifications().length, beforeSourceFocus + 1,
      'focus checks once and mounting the same source does not repeat the read')
    assert.deepEqual(cNotifications().slice(beforeSourceChange + 1).map(({payload}) => payload),
      Array.from({length: 4}, () => ({sourceSessionId: 'C', since: unseenC.id, summaryOnly: true})),
      'a stale reply never consumes an unseen notification cursor')
    assert.equal(selectedPanel, 'multipane')
    assert.equal(byName('请外援工作台').props['data-source-session-id'], 'C')
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'tool-run-c')
    sessionActivity.delete('C')
    // If Git was prepared while the source was running, resume the same task with worktrees.
    gitStates.set(run.sourceCwd, { status: 'ready', cwd: run.sourceCwd, root: run.sourceCwd, head: 'abcdef012345', branch: 'main' })
    byText('准备工作树').props.onClick()
    await settle()
    assert.equal(byText('打开独立工作树'), undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.git.launch').length, 1)
    assert.equal(byText('外援窗口只读 · 共用项目目录', 'span'), undefined)
    gitStates.delete(run.sourceCwd)
    assert.ok(byName('双格布局'))

    // A directory suggested by an unregistered session needs explicit confirmation.
    layout.selectPanel(null)
    activeSession = 'unregistered'
    // The host now offers native workbenches, so opened windows carry native cleanup semantics.
    unifiedHost = true
    const opensBeforeSuggestion = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    layout.selectPanel('multipane')
    await settle()
    byName('项目').props.onClick()
    await settle()
    assert.equal(byName('工作目录').props.value, '/suggested-directory')
    assert.equal(byText('开始对话'), undefined)
    assert.equal(byName('广播消息'), undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, opensBeforeSuggestion)
    const locationError = '来源项目位于系统临时目录。请从临时目录之外的项目发起工作台。'
    locationErrors.set('/suggested-directory', locationError)
    byText('使用此目录').props.onClick()
    await settle()
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.standalone.prepare').at(-1).payload,
      { cwd: '/suggested-directory', layoutManaged: true, nativeWorkbench: true })
    assert.ok(byText(locationError, 'div'))
    assert.equal(requests.filter(({method}) => method === 'comparison.standalone.open').length, opensBeforeSuggestion)
    byName('项目').props.onClick()
    await settle()
    assert.ok(find(byName('选择项目'), node => node.type === 'button' && node.props.title === '/another-project'))
    byName('项目').props.onClick()
    await settle()
    locationErrors.clear()
    byText('重试打开窗口').props.onClick()
    await settle()
    assert.ok(byName('广播消息') || byName('广播给 窗口 1'), 'the opened workbench can broadcast to its windows')
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, opensBeforeSuggestion + 1)

    // The explicit project entry cannot resume a run in the other workspace.
    assert.equal(projectMenu.target, 'workspace')
    const [projectAction] = projectMenu.resolve({ path: '/selected-project' })
    assert.equal(projectAction.label, '请外援')
    projectAction.run()
    await settle()
    assert.equal(selectedPanel, 'multipane')
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.standalone.prepare').at(-1).payload,
      { cwd: '/selected-project', layoutManaged: true, nativeWorkbench: true })
    const selectedProjectOpen = requests.filter(({ method }) => method === 'comparison.standalone.open').at(-1).payload
    assert.equal(selectedProjectOpen.layout, 'quad')
    assert.equal(selectedProjectOpen.slots, undefined)
    assert.equal(selectedProjectOpen.testCommand, undefined)
    assert.equal(byName('请外援工作台').props['data-comparison-run'], projectRun.id)
    assert.equal(byName('四格布局').props['aria-pressed'], true)
    assert.equal(byName('请外援工作台').props['data-maximized'], undefined)
    assert.equal(byName('主线'), undefined)
    byText('结束本次对比').props.onClick()
    await settle()
    const cleanupCallsBeforeEnding = requests.filter(({ method }) => method === 'comparison.dismiss.cleanup').length
    byText('确认结束').props.onClick()
    await settle()
    assert.equal(requests.filter(({ method }) => method === 'comparison.dismiss.cleanup').length, cleanupCallsBeforeEnding,
      'ending without any checked worktree does not automatically run cleanup')
    assert.equal(selectedPanel, 'multipane')
    assert.equal(byName('请外援工作台').props['data-view'], 'results')
    assert.ok(byText('对比已结束', 'span'))
    assert.ok(byName('清理工作树'))
    assert.equal(byName('广播消息'), undefined)
    byName('设置').props.onClick()
    await settle()
    // Presets in the window settings configure the additional windows for a task.
    assert.equal(byName('独立默认预设'), undefined)
    assert.ok(byName('默认外援预设'))
    byText('管理预设').props.onClick()
    render()
    buttonIn(byName('预设编辑'), '删除预设').props.onClick()
    render()
    find(byName('对比设置'), (node) => node.type === 'button' && node.children.includes('取消')).props.onClick()
    render()
    assert.ok(byText('有未保存的修改。', 'span'))
    byText('放弃修改').props.onClick()
    render()
    assert.equal(standaloneSettings.presets.length, 1)
    byName('设置').props.onClick()
    await settle()
    change(byName('首次使用的布局'), 'dual')
    byText('管理预设').props.onClick()
    render()
    buttonIn(byName('预设编辑'), '删除预设').props.onClick()
    render()
    byText('保存设置').props.onClick()
    await settle()
    assert.deepEqual(standaloneSettings.presets, [])
    assert.equal(standaloneSettings.standalonePresetId, '')
    assert.equal(standaloneSettings.taskPresetId, '')
    assert.ok(byText('对比已结束', 'span'))
    assert.equal(byName('项目').props.title, '/selected-project')
    const beforeSwitch = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    byName('项目').props.onClick()
    await settle()
    find(byName('选择项目'), (node) => node.type === 'button' && node.props.title === '/another-project').props.onClick()
    await settle()
    assert.equal(byName('项目').props.title, '/another-project')
    const pairRunId = projectRun.id
    const pairSession = (index) => `${pairRunId}-${index}`
    assert.equal(byName('请外援工作台').props['data-comparison-run'], pairRunId)
    const opened = requests.filter(({ method }) => method === 'comparison.standalone.open')
    assert.equal(opened.length, beforeSwitch + 1)
    assert.equal(opened.at(-1).payload.layout, 'dual')
    assert.equal(opened.at(-1).payload.presetId, undefined)
    assert.equal(opened.at(-1).payload.slots, undefined)
    assert.ok(find(byName('窗口 1'), (node) => node.props['data-multipane-native-conversation'] === pairSession(0)))
    assert.ok(find(byName('窗口 2'), (node) => node.props['data-multipane-native-conversation'] === pairSession(1)))
    assert(projectRun.routes.every(({ model }) => model === undefined))
    assert.equal(directoryFor(pairSession(0)).store.getSnapshot().current, null)
    assert.equal(directoryFor(pairSession(1)).store.getSnapshot().current, null)
    assert.equal(byName('窗口 1 模型'), undefined)

    byName('广播给 窗口 1').props.onChange({ currentTarget: { checked: false } })
    change(byName('广播消息'), '保留这条草稿')
    byName('广播输入框').props.onDrop({ preventDefault() {}, dataTransfer: {
      files: [Object.assign(new Blob(['context text'], { type: 'text/plain' }), { name: 'context.txt' })],
    } })
    render()
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    const rejected = requests.filter(({ method }) => method === 'comparison.followup.reserve').at(-1).payload
    assert.equal(rejected.runId, pairRunId)
    assert.deepEqual(rejected.routeIds, ['b'])
    assert.ok(byText('本次广播未登记，草稿已保留。请先在窗口 2 选择模型。', 'div'))
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.ok(byName('广播附件'))
    assert.deepEqual(uploads, [])
    assert.equal(requests.some(({ method, payload }) => method === 'comparison.followup' && payload.runId === pairRunId), false)

    assert.ok(byName('单窗口布局'))
    const pairBeforeSingle = structuredClone(projectRun)
    const pairRequestsBeforeSingle = requests.length
    assert.ok(byName('最大化窗口 · 窗口 1'))
    assert.equal(byText('显示其他 1 个窗口'), undefined)
    byName('最大化窗口 · 窗口 2').props.onClick()
    await settle()
    assert.ok(byName('窗口 2'))
    assert.equal(byName('窗口 1'), undefined)
    assert.equal(byName('广播消息'), undefined)
    assert.equal(byName('还原窗口 · 窗口 2').props.title, '还原窗口')
    byText('显示其他 1 个窗口').props.onClick()
    await settle()
    assert.ok(byName('窗口 1'))
    assert.ok(byName('窗口 2'))
    assert.equal(byText('显示其他 1 个窗口'), undefined)
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    byName('最大化窗口 · 窗口 1').props.onClick()
    await settle()
    assert.equal(byName('窗口 2'), undefined)
    byName('还原窗口 · 窗口 1').props.onClick()
    await settle()
    assert.ok(byName('窗口 1'))
    assert.ok(byName('窗口 2'))
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.deepEqual(projectRun, pairBeforeSingle)
    assert.equal(requests.slice(pairRequestsBeforeSingle).some(({ method }) =>
      /comparison\.(select|cleanup|selection\.cleanup|workbench\.resize|standalone\.open)/.test(method)), false)
    expansionGit.set(pairRunId, {originalCommit: 'a'.repeat(40), latestCommit: 'a'.repeat(40), branch: 'main', dirty: false})
    byName('四格布局').props.onClick()
    await settle()
    assert.equal(byName('四格布局').props['aria-pressed'], true)
    assert.equal(byName('选择新窗口的 Git 起点'), undefined)
    assert.deepEqual(requests.filter(({method}) => method === 'comparison.workbench.resize').at(-1).payload.base,
      {choice: 'latest', commit: 'a'.repeat(40)})
    // A live native workbench really grows: the resize adds windows and records the new layout.
    assert.equal(projectRun.layout, 'quad')
    assert.equal(projectRun.routes.length, 4)
    assert.equal(projectRun.routes[0].model, undefined)
    assert.ok(byName('窗口 3'))
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, opened.length)
    assert.equal(byName('广播给 窗口 1').props.checked, false)
    for (const index of [2, 3, 4]) {
      assert.equal(byName(`选中 窗口 ${index} 作为广播对象`).props.checked, true)
      assert.equal(byName(`广播给 窗口 ${index}`).props.checked, true)
    }
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.deepEqual(requests.filter(({method}) => method === 'comparison.followup.reserve').at(-1).payload.routeIds,
      ['b', 'added-3', 'added-4'])
    byName('双格布局').props.onClick()
    await settle()
    for (const index of [3, 4]) {
      byName(`移出 窗口 ${index}`).props.onChange({ currentTarget: { checked: true } })
      await settle()
    }
    byText('移出 2 个并切换').props.onClick()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], pairRunId)
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.ok(byName('广播附件'))
    assert.equal(byName('广播给 窗口 1').props.checked, false)


    await directoryFor(pairSession(1)).sessions.selectModel({ sessionId: pairSession(1), ...routeB.model })
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.layout.model.select').at(-1).payload,
      { sessionId: pairSession(1), selection: routeB.model })
    assert.deepEqual(directoryFor(pairSession(1)).store.getSnapshot().current, routeB.model)
    render()
    loseBroadcastReservation = true
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.equal(byName('广播消息').props.readOnly, true)
    assert.deepEqual(uploads, [])
    assert.equal(workbenchPollPeriod(), 2000, 'unconfirmed registration starts on the fast interval')
    advanceTime(90_000)
    assert.equal(workbenchPollPeriod(), 10000, 'unconfirmed registration also slows down')
    reserveFailures.push('network')
    byText('核对并继续本次广播').props.onClick()
    await settle()
    assert.equal(workbenchPollPeriod(), 2000, 'retrying the same unconfirmed registration reopens the fast window')
    byText('核对并继续本次广播').props.onClick()
    await settle()
    assert.deepEqual(uploads, [{ sessionId: pairSession(1), name: 'context.txt' }])
    const deliveryPayload = requests.filter(({method}) => method === 'comparison.followup.deliver').at(-1).payload
    const reservations = requests.filter(({ method, payload }) => method === 'comparison.followup.reserve' &&
      payload.runId === pairRunId && payload.clientRequestId === deliveryPayload.clientRequestId)
    assert.equal(reservations.length, 3)
    assert.deepEqual(reservations[1].payload, reservations[0].payload)
    assert.deepEqual(reservations[2].payload, reservations[0].payload)
    assert.deepEqual(deliveryPayload,
      { ...reservations[0].payload, attachmentReceipts: { b: ['uploaded-file'] },
        delivery: { routeId: 'b', sessionId: pairSession(1), dispatchId: reservations[0].payload.clientRequestId + '-b' } })
    assert.equal(byName('广播消息').props.value, '')

    // A ready window starts its turn before another window finishes uploading.
    await directoryFor(pairSession(0)).sessions.selectModel({ sessionId: pairSession(0), ...routeB.model })
    render()
    byName('广播给 窗口 1').props.onChange({ currentTarget: { checked: true } })
    change(byName('广播消息'), '同一轮并行投递')
    byName('广播输入框').props.onDrop({ preventDefault() {}, dataTransfer: {
      files: [Object.assign(new Blob(['example'], { type: 'text/plain' }), { name: 'parallel.txt' })],
    } })
    let finishSlowUpload
    delayedUpload = { sessionId: pairSession(1), promise: new Promise(resolve => { finishSlowUpload = resolve }) }
    render()
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    const partialDeliveries = () => requests.filter(({ method, payload }) =>
      method === 'comparison.followup.deliver' && payload.text === '同一轮并行投递').map(({payload}) => payload)
    try {
      for (let i = 0; i < 15 && !partialDeliveries().length; i++) await settle()
      assert.deepEqual(partialDeliveries().map(({delivery}) => delivery.routeId), ['a'])
      assert.equal(byName('项目').props.disabled, false, 'a slow attachment does not block unrelated workbench controls')
      assert.equal(byName('广播消息').props.readOnly, false, 'a slow attachment does not lock the next draft')
      assert.equal(byName('广播消息').props.value, '', 'the active broadcast owns its original draft')
      change(byName('广播消息'), '下一条广播草稿')
      byName('广播输入框').props.onDrop({ preventDefault() {}, dataTransfer: {
        files: [Object.assign(new Blob(['next'], { type: 'text/plain' }), { name: 'next-draft.txt' })],
      } })
      byName('广播给 窗口 1').props.onChange({ currentTarget: { checked: false } })
      await settle()
      assert.equal(byName('发送给选中会话').props.disabled, true)
      byName('广播输入框').props.onSubmit({ preventDefault() {} })
      await settle()
      assert.equal(requests.some(({ method, payload }) => method === 'comparison.followup.reserve' &&
        payload.text === '下一条广播草稿'), false, 'the next draft cannot overtake the active broadcast')
    } finally {
      finishSlowUpload()
      delayedUpload = undefined
    }
    await settle()
    const perWindow = partialDeliveries()
    assert.deepEqual(perWindow.map(({delivery}) => delivery.routeId), ['a', 'b'])
    assert.equal(perWindow[0].clientRequestId, perWindow[1].clientRequestId)
    assert.deepEqual(perWindow.map(({routeIds}) => routeIds), [['a', 'b'], ['a', 'b']])
    assert.equal(byName('广播消息').props.value, '下一条广播草稿')
    assert.ok(byName('移除附件 next-draft.txt'))
    assert.equal(byName('广播给 窗口 1').props.checked, false)
    assert.equal(byName('发送给选中会话').props.disabled, false)

    const previousBatchId = perWindow[0].clientRequestId
    let rejectUpload
    delayedUpload = { sessionId: pairSession(1), promise: new Promise((_, reject) => { rejectUpload = reject }) }
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    try {
      for (let i = 0; i < 15 && !uploads.some(upload => upload.name === 'next-draft.txt'); i++) await settle()
      assert.ok(uploads.some(upload => upload.name === 'next-draft.txt'))
      openLatestWindowResults()
      await settle()
      change(broadcastPicker(), previousBatchId)
      await settle()
      assert.equal(broadcastPicker().props.value, previousBatchId)
    } finally {
      rejectUpload(new Error('上传中断'))
      delayedUpload = undefined
    }
    await settle()
    assert.equal(broadcastPicker().props.value, previousBatchId, 'late failure preserves the historical round the user chose')
    const deliveryNotice = find(screen, node => node.children.some(child => child?.props?.role === 'status' &&
      child.children.includes('有一轮广播待核对。')))
    assert.ok(deliveryNotice)
    buttonIn(deliveryNotice, '查看本次广播').props.onClick()
    await settle()
    assert.notEqual(broadcastPicker().props.value, previousBatchId)

    standaloneSettings = { ...standaloneSettings, presets: [obsoletePreset], standalonePresetId: obsoletePreset.id }
    projectMenu.resolve({ path: '/unavailable-preset-project' })[0].run()
    await settle()
    const fallback = requests.filter(({ method }) => method === 'comparison.standalone.open').at(-1).payload
    assert.equal(fallback.cwd, '/unavailable-preset-project')
    assert.equal(fallback.layout, 'dual')
    assert.equal(fallback.presetId, undefined)
    assert.equal(fallback.slots, undefined)
    assert.ok(byName('窗口 1'))
    assert.ok(byName('窗口 2'))
    assert.equal(projectRun.routes.length, 2)
    assert.equal(projectRun.layout, 'dual')

    unifiedHost = true
    activeSession = 'A'
    const project = '/standalone'
    standaloneSettings = { ...standaloneSettings, startupBehavior: 'resume' }
    storage.set('dsh-multipane:last-layout:' + project, 'triple')
    layout.selectPanel(null)
    await settle()
    layout.selectPanel('multipane')
    await settle()
    assert.ok(byName('请外援工作台'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').at(-1).payload.layout, 'triple')
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').at(-1).payload.requireGitChoice, true)
    assert.ok(byText('网页对话'))
    assert.equal(byText('普通对话窗口'), undefined, 'native workbench has no separate ordinary-chat mode')

    byName('设置').props.onClick()
    await settle()
    assert.ok(byName('各布局的默认模型'))
    assert.equal(byName('Agent 发起'), undefined)
    selectSettingsTab('工作树与分支')
    assert.ok(byName('工作树位置'))
    selectSettingsTab('Agent 发起')
    assert.ok(byName('Agent 发起'))
    assert.equal(byName('默认外援预设'), undefined)
    const countSettingsSaves = () => requests.filter(({ method }) => method === 'comparison.settings.save').length
    const beforeSplitSave = countSettingsSaves()
    change(byName('Agent 发起'), 'proactive')
    render()
    byText('保存设置').props.onClick()
    await settle()
    assert.ok(byText('允许 Agent 主动发起前，请先选择默认外援预设。', 'span'))
    assert.equal(settingsTab('Agent 发起').props['aria-current'], 'page')
    assert.equal(countSettingsSaves(), beforeSplitSave)
    change(byName('Agent 发起'), 'explicit')
    render()
    selectSettingsTab('网页对话')
    assert.equal(byName('网站 1 名称').props.value, 'ChatGPT')
    assert.equal(byName('网站 7 名称').props.value, 'Kimi')
    byText('添加网站').props.onClick()
    render()
    change(byName('网站 8 名称'), '草稿网站')
    render()
    change(byName('网站 8 网址'), '无效网址')
    render()
    byText('保存网站').props.onClick()
    await settle()
    assert.ok(byText('第 8 个网站需要有效的 HTTP 或 HTTPS 网址。', 'span'))
    assert.equal(countSettingsSaves(), beforeSplitSave)
    selectSettingsTab('Agent 发起')
    change(byName('Agent 发起时'), 'direct')
    render()
    byText('保存设置').props.onClick()
    await settle()
    assert.equal(countSettingsSaves(), beforeSplitSave + 1, 'an invalid website draft cannot block workbench settings')
    assert.equal(standaloneSettings.agentAutoLayout, 'direct')
    assert.equal(storage.has('dsh-multipane.web-chat'), false)
    assert.equal(standaloneSettings.standaloneWorktree, undefined, 'saving other settings leaves the new default implicit')
    change(byName('Agent 发起时'), 'ask')
    render()
    selectSettingsTab('网页对话')
    assert.equal(byName('网站 8 名称').props.value, '草稿网站')
    assert.equal(byName('网站 8 网址').props.value, '无效网址')
    change(byName('网站 8 网址'), 'https://example.com')
    render()
    byText('保存网站').props.onClick()
    await settle()
    assert.equal(countSettingsSaves(), beforeSplitSave + 1, 'saving websites never submits workbench settings')
    assert.equal(JSON.parse(storage.get('dsh-multipane.web-chat')).sites[7].name, '草稿网站')
    assert.ok(storage.has('dsh-multipane:web-chat:broadcast'), 'project settings notify the active web broadcast state')
    selectSettingsTab('Agent 发起')
    assert.equal(byName('Agent 发起时').props.value, 'ask', 'the unsaved workbench draft survives saving websites')
    assert.equal(standaloneSettings.agentAutoLayout, 'direct')
    byText('取消').props.onClick()
    render()
    assert.ok(byText('有未保存的修改。', 'span'))
    byText('放弃修改').props.onClick()
    render()
    byName('设置').props.onClick()
    await settle()
    byText('取消').props.onClick()
    render()
    assert.equal(byText('有未保存的修改。', 'span'), undefined)

    sourceBoundary = null
    sourceActive = false
    run = makeRun({ id: 'unified-task', entry: 'task', nativeWorkbench: true, phase: 'waiting_source', startFrom: 'after-team',
      question: '', mainline, waitReason: '等待官方子任务完成后汇总', routes: [
        { ...routeB, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b', phase: 'idle', error: undefined },
        ...[routeA, routeB].map(route => ({ ...route, cwd: undefined, phase: 'pending', dispatches: [], result: undefined, error: undefined })),
      ] })
    startResponseLost = false
    command.ui.run({ sessionId: 'B' })
    for (let i = 0; i < 4; i++) await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'unified-task')
    assert.equal(byName('新增窗口配置'), undefined)
    assert.ok(find(byName('主线'), (node) => node.props['data-multipane-native-conversation'] === 'B'))
    assert.ok(byText('等待官方子任务完成后汇总', 'span'))
    assert.ok(!byName('采纳 · 主线') || byName('采纳 · 主线').props.disabled, 'an active official child prevents adopting an unfinished mainline')
    assert.ok(byText('检查现有实现', 'span'))
    assert.equal(byName('广播消息'), undefined)
    assert.deepEqual(find(screen, node => node.props['data-layout'] === 'triple').children.filter(node => node?.type === 'article')
      .map(node => node.props['aria-label']), ['主线', '窗口 2', '窗口 3'])
    const autoBatch = { id: 'native-auto', question: '修复同一个问题', createdAt: '2026-11-10T12:30:00Z',
      routeIds: ['a', 'b'], mainlineResultId: nativeResult.id }
    const newerSourceResult = { ...nativeResult, id: 'newer-mainline', replies: ['Later mainline reply'], createdAt: '2026-11-10T12:35:00Z' }
    const otherResult = { ...latest, id: 'native-b',
      replies: ['Alternate reply\n\n## 实现方法：端点扫描\n\n扫描起止端点。'] }
    run = { ...run, sourceAtSeq: 32, phase: 'ready', waitReason: undefined, snapshotId: 'native-baseline',
      baseCommit: 'abcdef0123456789abcdef0123456789abcdef01',
      mainline: { ...mainline, phase: 'completed', children: [{ ...nativeChild, active: false, status: 'completed' }],
        result: newerSourceResult, results: [nativeResult, newerSourceResult] },
      broadcasts: [autoBatch], routes: [run.routes[0], ...[[routeA, latest], [routeB, otherResult]].map(([route, result]) => ({
        ...route, error: undefined, phase: 'completed',
        dispatches: [{ id: route.id, broadcastId: autoBatch.id, phase: 'completed', createdAt: autoBatch.createdAt, result }],
        result,
      }))] }
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 10000)
    const settledTask = run
    run = { ...settledTask, mainline: { ...settledTask.mainline, phase: 'running', children: [nativeChild] } }
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 2000, 'the native mainline can keep polling fast when all route results are settled')
    run = settledTask
    await pollWorkbench()
    await settle()
    assert.equal(workbenchPollPeriod(), 10000)
    assert.equal(byName('选中 主线 作为广播对象').props.checked, false)
    assert.equal(byName('选中 窗口 2 作为广播对象').props.checked, true)
    assert.equal(byName('选中 窗口 3 作为广播对象').props.checked, true)
    assert.equal(byName('采纳 · 主线').props.disabled, false, 'the completed mainline is selectable alongside assistants')
    const taskPaneHeader = find(byName('窗口 2'), node => node.type === 'header')
    assert.ok(find(taskPaneHeader, node => node.props['aria-label'] === '采纳 · 窗口 2'))
    const removeMainline = byName('移出此窗口 · 主线')
    assert.ok(!removeMainline || removeMainline.props.disabled)
    const priorSinglePresentation = structuredClone(run)
    const requestsBeforeSingle = requests.length
    byName('最大化窗口 · 主线').props.onClick()
    await settle()
    assert.ok(byName('主线'))
    assert.equal(byName('窗口 2'), undefined)
    assert.ok(byText('显示其他 2 个窗口'))
    byName('还原窗口 · 主线').props.onClick()
    await settle()
    byName('最大化窗口 · 窗口 3').props.onClick()
    await settle()
    assert.ok(byName('窗口 3'))
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(byName('主线'), undefined)
    assert.equal(byName('广播消息'), undefined)
    assert.equal(byName('单窗口布局').props['aria-pressed'], false)
    byName('三格布局').props.onClick()
    await settle()
    assert.ok(byName('主线'))
    assert.ok(byName('窗口 2'))
    assert.ok(byName('广播消息'))
    assert.deepEqual(run, priorSinglePresentation, 'single presentation preserves all sessions, result history and adoption state')
    assert.equal(requests.slice(requestsBeforeSingle).some(({ method }) =>
      /comparison\.(select|cleanup|selection\.cleanup|workbench\.resize|standalone\.open)/.test(method)), false,
      'single layout does not resize, create, adopt, or clean sessions')
    const beforeMissingModel = run
    const modelError = '请在此窗口选择模型，然后继续本次请求。'
    const missingDispatch = { id: 'missing-model', broadcastId: `initial-${run.id}`, phase: 'not-sent', error: modelError }
    run = { ...run, routes: run.routes.map(route => route.id === 'a'
      ? { ...route, phase: 'idle', error: modelError, result: undefined, dispatches: [missingDispatch] } : route) }
    await pollWorkbench()
    await settle()
    assert.equal(byText('请选择模型', 'span').props.title, modelError)
    assert.ok(byName('继续本次请求 · 窗口 2'))
    assert.equal(find(byName('窗口 2'), node => node.type === 'button' && node.children.includes('查看本次广播')), undefined)
    run = { ...run, routes: run.routes.map(route => route.id === 'a'
      ? { ...route, error: undefined, dispatches: [{ ...missingDispatch, error: undefined }] } : route) }
    await pollWorkbench()
    await settle()
    assert.equal(byText('请选择模型', 'span'), undefined)
    assert.ok(byName('继续本次请求 · 窗口 2'))
    assert.equal(find(byName('窗口 2'), node => node.type === 'button' && node.children.includes('查看本次广播')), undefined)
    run = { ...run, routes: run.routes.map(route => route.id === 'a'
      ? { ...route, error: '连接中断', dispatches: [{ ...missingDispatch, error: '连接中断' }] } : route) }
    await pollWorkbench()
    await settle()
    assert.ok(find(byName('窗口 2'), node => node.type === 'button' && node.children.includes('查看本次广播')))
    assert.ok(byText('连接中断', 'span'))
    run = beforeMissingModel
    await pollWorkbench()
    await settle()
    byName('窗口 2 的工作树').props.onClick()
    await settle()
    // Permission is a fact shown on the pane, not a switch the user has to set.
    assert.equal(byName('窗口 2 的任务权限'), undefined)
    assert.ok(byName('窗口 2 的权限'))
    byName('工作树设置').props.onClick()
    await settle()
    assert.equal(settingsTab('工作树与分支').props['aria-current'], 'page', 'the shortcut opens its own category')
    assert.ok(byName('工作树位置'))
    assert.ok(byName('Git 分支前缀'))
    assert.ok(byText('自定义命名', 'summary'))
    byName('关闭设置').props.onClick()
    await settle()
    const nativeStart = requests.filter(({ method }) => method === 'comparison.start').at(-1).payload
    assert.equal(nativeStart.nativeWorkbench, true)
    assert.equal(nativeStart.requireGitChoice, true)
    assert.equal(nativeStart.question, '')
    compareRecent().props.onClick()
    await settle()
    assert.ok(byName('主线的结果'))
    assert.equal(broadcastPicker().props.value, 'native-auto')
    assert.ok(byText('主线参考', 'h3'))
    assert.ok(byText('Original mainline reply', 'div'))
    assert.equal(byText('Later mainline reply', 'div'), undefined)
    assert.ok(byText(otherResult.replies[0], 'div'))
    const originalReply = rawReply(byName('窗口 2 的结果'))
    assert.ok(originalReply)
    assert.equal(Boolean(originalReply.props.open), false)
    const routeCard = byName('窗口 2 的结果')
    assert.equal(routeCard.children.some(node => node?.type === 'p' && node.children.includes(routeA.instruction)), false)
    const instructions = find(routeCard, node => node.type === 'details' &&
      node.children.some(child => child?.type === 'summary' && child.children.includes('分工要求')))
    assert.ok(find(instructions, node => node.type === 'p' && node.children.includes(routeA.instruction)))
    assert.ok(byText('通过 1', 'span'), 'test summary collapses to a short fact')
    assert.ok(byText('1 个文件', 'span'), 'changed-file fact stays visible')
    assert.equal(find(byName('主线的结果'), node => node.type === 'button' && node.children.includes('预览并带回主线')), undefined)
    assert.equal(byName('清理工作树'), undefined)
    const adoptsBefore = requests.filter(({ method }) => method === 'comparison.select').length
    const promptsBeforeAdoption = requests.filter(({ method }) => method === 'comparison.followup' || method === 'comparison.implementation.prepare').length
    const cleanupBeforeAdoption = requests.filter(({ method }) => method === 'comparison.cleanup.delete').length
    const applyBeforeAdoption = requests.filter(({ method }) => method === 'comparison.application.apply').length
    const bringBack = byName('带回原对话 · 窗口 2')
    assert.ok(byName('采纳 · 窗口 2'), 'the task result can stay in its own conversation')
    assert.match(bringBack.props['aria-description'], /原会话.*未提交/)
    let finishTaskPreview
    taskAdoptionPreviewGate = new Promise(resolve => { finishTaskPreview = resolve })
    bringBack.props.onClick()
    await settle()
    const pendingBringBack = byName('带回原对话')
    const cancelTaskPreview = buttonIn(pendingBringBack, '取消')
    assert.equal(buttonIn(pendingBringBack, '确认带回').props.disabled, true)
    assert.equal(cancelTaskPreview.props.disabled, false)
    cancelTaskPreview.props.onClick()
    await settle()
    assert.equal(taskAdoptionPreviewSignal.aborted, true)
    assert.equal(byName('带回原对话'), undefined)
    assert.equal(byName('带回原对话 · 窗口 2').props.disabled, false, 'cancelling releases the workbench before the abandoned read returns')
    finishTaskPreview()
    taskAdoptionPreviewGate = undefined
    await settle()
    assert.equal(byName('带回原对话'), undefined, 'a cancelled read cannot reopen the preview')
    bringBack.props.onClick()
    await settle()
    assert.ok(byName('带回原对话'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptsBefore,
      'task adoption does not select a candidate or collapse windows before the handoff')
    assert.ok(byName('主线的结果'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.delete').length, cleanupBeforeAdoption)
    assert.equal(requests.filter(({ method }) => method === 'comparison.application.apply').length, applyBeforeAdoption)
    assert.ok(byText('确认带回').props.className.includes('primary'))
    assert.equal(byText('删除其他窗口并带回'), undefined)
    assert.equal(byName('未选窗口删除范围'), undefined)
    assert.ok(byText('1 个改动文件', 'summary'))
    assert.ok(byText('+chosen change', 'pre'))
    assert.ok(byText('将回复和改动带回原主线，保存为上下文。你下次发言时再继续。', 'p'))
    taskHandoffUnconfirmed = true
    byText('确认带回').props.onClick()
    await settle()
    assert.ok(byName('核对交接'))
    assert.equal(run.selection, undefined, 'an unconfirmed context record never changes the continuation')
    assert.equal(requests.some(({ method }) => method === 'comparison.task.adoption.cleanup.preview'), false,
      'cleanup cannot start before the mainline confirms receipt')
    const handoffDialog = byName('核对交接')
    find(handoffDialog, node => node.type === 'button' && node.children.includes('关闭')).props.onClick()
    await settle()
    let finishHandoffPreview
    taskHandoffPreviewGate = new Promise(resolve => { finishHandoffPreview = resolve })
    byText('核对交接').props.onClick()
    await settle()
    const pendingHandoff = byName('核对交接')
    const closeHandoffPreview = buttonIn(pendingHandoff, '关闭')
    assert.equal(buttonIn(pendingHandoff, '继续交接').props.disabled, true)
    assert.equal(closeHandoffPreview.props.disabled, false)
    closeHandoffPreview.props.onClick()
    finishHandoffPreview()
    taskHandoffPreviewGate = undefined
    await settle()
    assert.equal(buttonIn(byName('核对交接'), '继续交接'), undefined, 'a closed recovery preview stays closed')
    byText('核对交接').props.onClick()
    await settle()
    assert.ok(byText('已写入主线', 'dd'))
    assert.ok(byText('已保存', 'dd'))
    assert.ok(byText('结束交接'))
    byText('继续交接').props.onClick()
    await settle()
    assert.equal(focusedPane, '主线')
    assert.equal(requests.some(({ method }) => method === 'comparison.task.adoption.cleanup.preview'), false, 'successful adoption does not add a second cleanup dialog')
    assert.equal(requests.filter(({ method }) => method === 'comparison.task.adoption.confirm').at(-1).payload.cleanupFingerprint, undefined)
    assert.equal(run.selection.sessionId, 'B')
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(byName('广播消息'), undefined)
    assert.ok(run.routes.every(route => !route.cleanedAt))
    assert.equal(byText('开始实施'), undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.followup' || method === 'comparison.implementation.prepare').length,
      promptsBeforeAdoption, 'bringing a result back only records context; the user decides when to send the next native message')
    openLatestWindowResults()
    await settle()
    assert.ok(byName('采纳 · 主线'))
    assert.equal(find(byName('窗口 2 的结果'), node => node.type === 'button' && node.children.includes('预览并带回主线')), undefined,
      'task adoption has one handoff entry rather than a separate apply action')
    byText('返回对话').props.onClick()
    render()
    byName('三格布局').props.onClick()
    render()
    assert.ok(byName('窗口 2'))
    assert.ok(byName('窗口 3'))
    assert.ok(byName('广播消息'), 'cleanup stays reachable from conversations')
    assert.equal(byName('窗口 3 的结果'), undefined)
    const cleanupBefore = requests.filter(({ method }) => method === 'comparison.cleanup.delete').length
    const toolbar = find(screen, node => node.props.className === 'dsh-multipane__toolbar' &&
      node.children.some(child => child?.type === 'details' && child.children[0]?.props['aria-label'] === '更多操作'))
    assert.ok(toolbar)
    assert.equal(toolbar.children.some(child => child?.props?.['aria-label'] === '清理工作树'), false)
    const cleanupMenu = toolbar.children.find(child => child?.type === 'details' && child.children[0]?.props['aria-label'] === '更多操作')
    let finishCleanupPreview
    workbenchCleanupPreviewGate = new Promise(resolve => { finishCleanupPreview = resolve })
    buttonIn(cleanupMenu, '清理工作树').props.onClick()
    await settle()
    assert.ok(byText('正在核对工作树…', 'p'))
    const closeLoadingCleanup = buttonIn(byName('清理预览'), '关闭清理预览')
    assert.equal(closeLoadingCleanup.props.disabled, false)
    closeLoadingCleanup.props.onClick()
    finishCleanupPreview()
    workbenchCleanupPreviewGate = undefined
    await settle()
    assert.equal(byName('清理预览'), undefined, 'a late preview must not reopen a cancelled cleanup')
    const focusCountBeforeCleanup = cleanupHeadingFocuses
    buttonIn(cleanupMenu, '清理工作树').props.onClick()
    await settle()
    const cleanup = byName('清理预览')
    assert.ok(cleanup)
    assert.equal(run.routes[2].cleanedAt, undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.delete').length, cleanupBefore)
    assert.equal(byText('永久删除所选工作树').props.disabled, true)
    assert.equal(cleanupHeadingFocuses, focusCountBeforeCleanup + 1)
    byName('选择删除 窗口 3').props.onChange({currentTarget: {checked: true}})
    await settle()
    assert.equal(cleanupHeadingFocuses, focusCountBeforeCleanup + 1, 'selecting an item keeps keyboard focus on it')
    byText('永久删除 1 棵工作树 · 1.0 KiB').props.onClick()
    render()
    assert.ok(byText('正在删除…').props.disabled)
    await settle()
    assert.ok(run.routes[2].releasedWorktree)
    assert.equal(run.routes[2].cleanedAt, undefined)
    assert.equal(run.routes[2].purgedAt, undefined)
    assert.equal(run.routes[1].cleanedAt, undefined)

    byText('关闭清理预览').props.onClick()
    const beforeRetainedOnly = run
    run = {...run, mainline: undefined, routes: [], selection: undefined, appliedResult: undefined, taskAdoption: undefined,
      retainedWorktrees: [{id: 'old-only', routeId: 'removed-window', title: '已移走的窗口', sessionId: 'old-archive',
        path: '/old-worktree', cwd: '/old-worktree', quarantinePath: '/recycle/old-only'}]}
    await pollWorkbench()
    await settle()
    byName('清理工作树').props.onClick()
    await settle()
    assert.equal(cleanupHeadingFocuses, focusCountBeforeCleanup + 2, 'reopening cleanup focuses its heading again')
    assert.ok(byText('旧版目录已保留', 'span'))
    assert.equal(byName('恢复 已移走的窗口 · 旧工作树 · /old-worktree 的目录'), undefined)
    assert.equal(byName('永久删除 已移走的窗口 · 旧工作树 · /old-worktree 的目录'), undefined)
    assert.equal(run.retainedWorktrees[0].quarantinePath, '/recycle/old-only')
    byText('关闭清理预览').props.onClick()
    run = {...run, retainedWorktrees: [{...run.retainedWorktrees[0], purgePending: true}]}
    await pollWorkbench()
    await settle()
    byName('清理工作树').props.onClick()
    await settle()
    byText('继续永久删除').props.onClick()
    await settle()
    assert.equal(byText('同时删除本地分支 legacy/keep-me'), undefined)
    byText('确认永久删除').props.onClick()
    await settle()
    assert.equal(run.retainedWorktrees[0].purgedAt, date)
    byText('关闭清理预览').props.onClick()
    run = beforeRetainedOnly
    await pollWorkbench()
    await settle()

    const paired = saveProjectRun(makeRun({ entry: 'standalone', nativeWorkbench: true, id: 'saved-pair',
      sourceSessionId: 'saved-pair', sourceCwd: project, layout: 'triple', question: '讨论索引',
      routes: [{ ...standaloneRoutes[0], sessionId: 'paired-first', cwd: project, result: latest },
        { ...standaloneRoutes[1], phase: 'completed', result: latest,
          dispatches: [{ question: '讨论索引', phase: 'completed', result: first }] },
        { ...standaloneRoutes[1], id: 'c', title: '窗口 3', sessionId: 'paired-third', cwd: '/trees/third',
          workspace: { mode: 'create' }, allocatedWorktree: { path: '/trees/third', branch: 'assist/third', linked: { ready: true } } }] }))
    const oldPair = saveProjectRun(makeRun({ entry: 'standalone', id: 'old-pair', sourceSessionId: 'old-pair',
      sourceCwd: project, layout: 'dual', question: '历史双窗口', routes: standaloneRoutes }))
    const archivedPair = saveProjectRun({ ...oldPair, id: 'archived-pair', question: '已归档的记录', archivedAt: date,
      nativeWorkbench: true, sourceAtSeq: -1, baseCommit: 'abcdef012345' })
    savedGroups = [groupFor(archivedPair, true), groupFor(projectRun), groupFor(paired, true), groupFor(oldPair, true)]
    storage.set('dsh-multipane:last-workbench:' + project, archivedPair.id)
    const groupedOpens = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    const beforeGroupedHistory = requests.length
    layout.selectPanel(null)
    await settle()
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'fresh-workbench')
    assert.equal(standaloneOpenCount(), groupedOpens + 1, 'the saved workbench preference does not reopen a native group')
    byName('工作台列表').props.onClick()
    await settle()
    find(screen, node => node.type === 'button' && node.props.title === paired.question).props.onClick()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], paired.id)
    assert.equal(standaloneOpenCount(), groupedOpens + 1)
    assert.ok(byName('三格布局').props['aria-pressed'])

    const archiveEvents = []
    workbenchEvents.addEventListener('qask-workbenches-changed', event => archiveEvents.push(event.type))
    byName('工作台列表').props.onClick()
    await settle()
    assert.ok(requests.slice(beforeGroupedHistory).some(({method}) => method === 'comparison.workbenches'))
    assert.equal(requests.slice(beforeGroupedHistory).some(({method}) => method === 'comparison.list'), false,
      'reopening a saved workbench and viewing grouped history do not load the legacy list')
    const archiveFilter = () => byName('工作台归档状态')
    assert.equal(archiveFilter().props.value, 'active')
    assert.equal(byName('恢复 已归档的记录'), undefined)
    archiveBlockedOnce = true
    byName('归档 历史双窗口').props.onClick()
    await settle()
    assert.ok(byText('工作台正在删除，请稍后重试。', 'p'))
    assert.ok(byName('归档 历史双窗口'))
    assert.equal(archiveEvents.length, 0)

    byName('归档 历史双窗口').props.onClick()
    await settle()
    assert.equal(byName('归档 历史双窗口'), undefined)
    assert.equal(projectRuns.get(oldPair.id).archivedAt, date)
    assert.equal(archiveEvents.length, 1)
    change(archiveFilter(), 'archived')
    await settle()
    assert.ok(byName('恢复 已归档的记录'))
    assert.ok(byName('恢复 历史双窗口').children.includes('恢复'))
    assert.equal(byName('归档 讨论索引'), undefined)

    change(archiveFilter(), 'all')
    await settle()
    assert.ok(byName('恢复 已归档的记录'))
    assert.ok(byName('归档 讨论索引'))
    assert.ok(byText('已归档', 'span'))
    byName('恢复 历史双窗口').props.onClick()
    await settle()
    assert.ok(byName('归档 历史双窗口'))
    assert.equal(projectRuns.get(oldPair.id).archivedAt, undefined)
    assert.equal(archiveEvents.length, 2)

    savedGroups = savedGroups.map(group => group.id === archivedPair.id ? { ...group, archivedAt: undefined } : group)
    workbenchEvents.dispatchEvent(new Event('qask-workbenches-changed'))
    await settle()
    assert.ok(byName('归档 已归档的记录'), 'the open list refreshes after a change elsewhere in the client')
    savedGroups = savedGroups.filter(group => group.id !== archivedPair.id)
    change(archiveFilter(), 'archived')
    await settle()
    assert.ok(byText('暂无已归档的工作台', 'p'))
    change(archiveFilter(), 'active')
    await settle()

    const activeProjectGroups = savedGroups
    savedGroups = [groupFor(archivedPair, true)]
    workbenchEvents.dispatchEvent(new Event('qask-workbenches-changed'))
    await settle()
    assert.ok(byText('暂无未归档的工作台', 'p'))
    change(archiveFilter(), 'archived')
    await settle()
    assert.ok(byName('恢复 已归档的记录'))

    const previousGroup = byName('请外援工作台').props['data-comparison-run']
    find(screen, node => node.type === 'button' && node.props.title === archivedPair.question).props.onClick()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], archivedPair.id)
    assert.ok(byText('已归档', 'span'))
    assert.equal(byName('广播输入框'), undefined)
    assert.equal(byName('选中 窗口 2 作为广播对象'), undefined)
    assert.ok(find(byName('窗口 2'), node => node.props['data-multipane-history-only'] === true))
    worktreeOptions = {git: true, projectWorktree: project, branches: ['main', 'available-branch'], worktrees: [
      {path: project, branch: 'main'},
      {path: '/extra-worktree', branch: 'available-tree', cleanupId: 'extra-worktree'},
    ]}
    byName('窗口 2 的工作树').props.onClick()
    await settle()
    assert.ok(byName('窗口 2 的工作树详情'))
    assert.equal(byText('新建工作树'), undefined)
    assert.equal(byName('在当前目录切换 Git 分支'), undefined)
    assert.equal(byName('使用项目目录'), undefined)
    assert.equal(byName('删除工作树目录 available-tree'), undefined)
    byName('窗口 2 的工作树').props.onClick()
    worktreeOptions = undefined
    savedGroups = activeProjectGroups
    byName('工作台列表').props.onClick()
    await settle()
    change(archiveFilter(), 'active')
    await settle()
    const previousGroupTitle = activeProjectGroups.find(group => group.id === previousGroup).title
    find(screen, node => node.type === 'button' && node.props.title === previousGroupTitle).props.onClick()
    await settle()

    for (const [options, message] of [
      [{ git: false, worktrees: [] }, '此项目尚未使用 Git，各窗口共享项目目录。'],
      [{ git: true, canCreate: false, worktrees: [] }, '项目尚无提交，完成首次提交后可新建工作树。'],
    ]) {
      worktreeOptions = options
      byName('窗口 1 的工作树').props.onClick()
      await settle()
      assert.ok(byText(message, 'p'))
      assert.equal(byText('新建工作树').props.disabled, true)
      assert.equal(byText('使用项目目录').props.disabled, false)
      byName('窗口 1 的工作树').props.onClick()
      await settle()
    }
    worktreeOptions = undefined

    worktreeOptions = {git: true, projectWorktree: '/standalone', worktrees: [{path: '/stale-worktree', branch: 'stale-tree'}]}
    byName('窗口 1 的工作树').props.onClick()
    await settle()
    assert.ok(find(byName('窗口 1 的工作树详情'), node => node.props['data-worktree-path'] === '/stale-worktree'))
    byName('窗口 1 的工作树').props.onClick()
    await settle()
    let finishOldWorktrees
    worktreeOptionsGate = new Promise(resolve => { finishOldWorktrees = resolve })
    byName('窗口 1 的工作树').props.onClick()
    await settle()
    const oldWorktreeSignal = worktreeListSignal
    assert.ok(byText('读取工作树…', 'p'))
    assert.equal(find(byName('窗口 1 的工作树详情'), node => node.props['data-worktree-path'] === '/stale-worktree'), undefined,
      'reopening never shows the previous read while a current request is pending')

    worktreeOptions = {git: true, projectWorktree: '/standalone', worktrees: [
      {path: '/standalone', branch: 'main'},
      {path: '/existing-feature', branch: 'feature/review', inUse: '窗口 2'},
      {path: '/previous-worktree', branch: 'feature/previous', inUse: '其他工作台'},
      {path: '/standalone/src', branch: 'nested'},
      {path: '/standalone/src/p', branch: 'sibling'},
    ], branches: ['main', 'feature/review', 'feature/previous', 'nested', 'sibling', 'release']}
    let finishNestedWorktrees
    worktreeOptionsGate = new Promise(resolve => { finishNestedWorktrees = resolve })
    saveProjectRun({...paired, sourceCwd: '/standalone/src', routes: paired.routes.map((route, index) => index === 0
      ? {...route, phase: 'running', cwd: '/standalone/src/pkg'}
      : route)})
    await pollWorkbench()
    await settle()
    assert.equal(oldWorktreeSignal.aborted, true)
    assert.notEqual(worktreeListSignal, oldWorktreeSignal)
    const beforeBoundWorktree = requests.findLastIndex(({method}) => method === 'comparison.worktree.list')
    finishOldWorktrees()
    await settle()
    assert.ok(byText('读取工作树…', 'p'))
    assert.equal(byName('工作目录'), undefined, 'a delayed result for the previous project cannot fill the current chooser')
    finishNestedWorktrees()
    worktreeOptionsGate = undefined
    await settle()
    const boundTrees = byName('工作目录')
    assert.equal(boundTrees.children[0].props.key, '/standalone/src')
    assert.equal(boundTrees.children[0].props['aria-current'], 'true', 'the longest worktree ancestor with a path boundary is current')
    assert.equal(boundTrees.children[1].props.key, '/standalone', 'the project root stays in the list')
    assert.ok(find(boundTrees.children[1], node => node.type === 'small' && node.children.includes('项目目录')))
    assert.ok(find(boundTrees, node => node.type === 'small' && node.children.includes('窗口 2') &&
      node.props.title === '正在被「窗口 2」使用'))
    assert.ok(find(boundTrees, node => node.type === 'small' && node.children.includes('其他工作台') &&
      node.props.title === '仍被其他工作台引用'))
    assert.equal(find(boundTrees, node => node.type === 'button'), undefined, 'a bound pane cannot switch worktrees')
    assert.equal(byName('在当前目录切换 Git 分支'), undefined, 'a running pane does not offer a branch switch')
    const createBoundWorktree = byText('新建工作树').props.onClick
    createBoundWorktree()
    createBoundWorktree()
    await settle()
    assert.ok(byText('分支名已存在。', 'p'))
    assert.ok(byName('窗口 1 的工作树详情'), 'a failed create keeps the selector open')
    assert.equal(find(byName('窗口 1 的工作树详情'), node => node.type === 'input'), undefined)
    assert.deepEqual(requests.slice(beforeBoundWorktree).map(({method}) => method).filter(method => method !== 'comparison.git.status'),
      ['comparison.worktree.list', 'comparison.worktree.create'], 'a rapid double click sends only one create request')
    byText('新建工作树').props.onClick()
    await settle()
    assert.ok(byText('已新建工作树「feature/new-tree」，当前窗口继续使用原工作树。', 'p'))
    const updatedTrees = byName('工作目录')
    assert.deepEqual(updatedTrees.children.slice(0, 3).map(row => row.props.key),
      ['/standalone/src', '/standalone', '/trees/new-tree'])
    assert.ok(find(updatedTrees.children[2], node => node.type === 'small' && node.children.includes('刚创建')))
    assert.deepEqual(byName('工作目录路径').children, ['…/src/pkg'])
    assert.equal(byName('工作目录路径').props.title, '/standalone/src/pkg')
    assert.deepEqual(requests.slice(beforeBoundWorktree).map(({method}) => method).filter(method => method !== 'comparison.git.status'),
      ['comparison.worktree.list', 'comparison.worktree.create', 'comparison.worktree.create'])
    byName('窗口 1 的工作树').props.onClick()

    byName('窗口 3 的工作树').props.onClick()
    await settle()
    byName('使用项目目录').props.onClick()
    await settle()
    assert.equal(byName('窗口 3 的工作树详情'), undefined)
    assert.match(byName('窗口 3 的工作树').props.title, /\/standalone\/src/)

    byName('窗口 3 的工作树').props.onClick()
    await settle()
    const beforeCreateAndSwitch = requests.length
    byText('新建工作树').props.onClick()
    await settle()
    const switched = requests.slice(beforeCreateAndSwitch).filter(({method}) => method === 'comparison.worktree.set')
    assert.deepEqual(switched.map(({payload}) => payload), [{runId: 'saved-pair', routeId: 'c', workspace: {mode: 'create'}}])
    assert.equal(byName('窗口 3 的工作树详情'), undefined)
    assert.match(byName('窗口 3 的工作树').props.title, /assist\/new-third.*\/trees\/new-third/)

    byName('窗口 3 的工作树').props.onClick()
    await settle()
    byText('指定分支名…').props.onClick()
    render()
    const createForm = byName('新建工作树')
    assert.deepEqual(createForm.children.filter(node => node.type === 'label').map(label => label.children[0]), ['Git 分支名'])
    const branchInput = find(createForm, node => node.type === 'input')
    assert.equal(branchInput.props.placeholder, '留空自动生成')
    change(branchInput, ' feature/named-third ')
    render()
    const beforeNamedWorktree = requests.length
    byText('新建并使用').props.onClick()
    await settle()
    assert.deepEqual(requests.slice(beforeNamedWorktree), [
      { method: 'comparison.worktree.set', payload: {runId: 'saved-pair', routeId: 'c',
        workspace: {mode: 'create', branch: 'feature/named-third'}} },
      { method: 'comparison.git.status', payload: {runId: 'saved-pair', activeOnly: true} },
    ])
    assert.equal(byName('窗口 3 的工作树详情'), undefined)
    assert.match(byName('窗口 3 的工作树').props.title, /feature\/named-third.*\/trees\/named-third/)

    worktreeOptions = undefined
    saveProjectRun(paired)
    await pollWorkbench()
    await settle()

    openLatestWindowResults()
    render()
    assert.equal(byName('清理工作树'), undefined)
    assert.equal(find(byName('窗口 1 的结果'), node => node.type === 'button' && node.children.includes('预览并带回窗口 1')), undefined)
    change(byName('窗口 2 的结果版本'), 'first')
    render()
    byText('把建议带回窗口 1').props.onClick()
    await settle()
    assert.equal(focusedPane, '窗口 1')
    assert.match(windowOneDraft, /^窗口已有草稿\n\n.*\n\nOriginal reply$/s)
    assert.ok(byText('建议已加入「窗口 1」的草稿，确认后发送。', 'p'))
    assert.equal(requests.filter(({ method, payload }) => method === 'comparison.followup' && payload.runId === paired.id).length, 0)
    openLatestWindowResults()
    render()
    change(byName('窗口 2 的结果版本'), 'latest')
    render()
    let finishAbandonedApplicationRead
    const abandoned = { gate: new Promise(resolve => { finishAbandonedApplicationRead = resolve }) }
    nextApplicationPreview = abandoned
    byText('预览并带回窗口 1').props.onClick()
    await settle()
    const pendingApplication = byName('应用预览')
    assert.ok(find(pendingApplication, node => node.props.role === 'status' && node.children.includes('正在检查 Git 改动…')))
    assert.equal(buttonIn(pendingApplication, '确认带回窗口 1'), undefined)
    assert.equal(buttonIn(pendingApplication, '取消').props.disabled, false)
    buttonIn(pendingApplication, '取消').props.onClick()
    assert.equal(abandoned.signal.aborted, true)
    await settle()
    assert.equal(byName('应用预览'), undefined)
    nextApplicationPreview = { fail: true }
    byText('预览并带回窗口 1').props.onClick()
    await settle()
    finishAbandonedApplicationRead()
    await settle()
    assert.ok(byText('暂时无法核对带回的改动。', 'p'))
    assert.equal(byText('确认带回窗口 1'), undefined)
    buttonIn(byName('应用预览'), '重试').props.onClick()
    await settle()
    assert.ok(byText('带回窗口 1的预览', 'h3'))
    assert.ok(byText(' → 窗口 1', 'span'))
    assert.equal(byText(project, 'code').props.title, '窗口 1的目录')
    assert.equal(byText('确认带回窗口 1').props.disabled, false)
    saveProjectRun({ ...paired, routes: [{ ...paired.routes[0], sessionId: 'new-first', cwd: '/moved' }, ...paired.routes.slice(1)] })
    await pollWorkbench()
    await settle()
    assert.equal(byText('确认带回窗口 1').props.disabled, true)
    assert.ok(byText('目标会话或目录已变化，请重新预览。', 'p'))
    saveProjectRun(paired)
    await pollWorkbench()
    await settle()
    byText('重新预览').props.onClick()
    await settle()
    assert.ok(byText('+ standalone change', 'pre'))
    byText('确认带回窗口 1').props.onClick()
    await settle()
    assert.equal(focusedPane, '窗口 1')
    assert.equal(byName('窗口 2'), undefined)
    assert.ok(byText('改动已带回窗口 1。请在这里重新测试。', 'p'))
    assert.ok(byText('待复测', 'strong'))
    assert.equal(projectRuns.get(paired.id).routes[1].cleanedAt, undefined)
    byText('填入验收请求').props.onClick()
    await settle()
    assert.match(windowOneDraft, /已将「窗口 2」的结果带回窗口 1。/)
    assert.equal(windowOneDraft.split('\n').at(-1), 'npm test')
    projectRuns.get(paired.id).appliedResult.verification.status = 'passed'
    await pollWorkbench()
    await settle()
    assert.ok(byText('验证通过', 'strong'))
    openLatestWindowResults()
    render()
    assert.ok(byText('已带回窗口 1', 'span'))
    const cleanupWrites = requests.filter(({ method }) => method === 'comparison.cleanup.delete').length
    byName('清理工作树').props.onClick()
    await settle()
    assert.equal(byText('永久删除所选工作树').props.disabled, true)
    assert.equal(byName('选择删除 窗口 3').props.checked, false)
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.delete').length, cleanupWrites)

    byName('工作台列表').props.onClick()
    await settle()
    byName('展开 历史双窗口').props.onClick()
    await settle()
    assert.ok(byName('收起 历史双窗口').props['aria-expanded'])
    find(screen, (node) => node.type === 'button' && node.props.title === '历史双窗口').props.onClick()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], oldPair.id)
    assert.ok(byName('双格布局').props['aria-pressed'])
    assert.ok(find(byName('窗口 1'), (node) => node.props['data-multipane-native-conversation'] === 'standalone-a'))

    byName('工作台列表').props.onClick()
    await settle()
    byName('重命名 历史双窗口').props.onClick()
    await settle()
    change(byName('工作台名称'), '保留原有对话')
    await settle()
    find(screen, (node) => node.type === 'form' && find(node, (child) => child.props['aria-label'] === '工作台名称'))
      .props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(savedGroups.find(group => group.id === oldPair.id).title, '保留原有对话')
    byName('打开会话 窗口 2').props.onClick()
    await settle()
    assert.deepEqual(openedSessions, ['standalone-b'])
    assert.equal(selectedPanel, null)
    const opensBeforeConversationReturn = standaloneOpenCount()
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'fresh-workbench')
    byName('工作台列表').props.onClick()
    await settle()
    find(screen, node => node.type === 'button' && node.props.title === '保留原有对话').props.onClick()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], oldPair.id)
    assert.equal(standaloneOpenCount(), opensBeforeConversationReturn + 1)

    const continuationRun = saveProjectRun(makeRun({ entry: 'standalone', nativeWorkbench: true, id: 'adoption-with-worktree',
      sourceSessionId: 'adoption-with-worktree', sourceCwd: project, layout: 'dual', question: '保留其他工作树直接继续', snapshotId: 'baseline',
      routes: [{ ...routeA, sessionId: 'continue-first', cwd: project }, { ...routeB, sessionId: 'retained-second', result: latest, repoRoot: routeB.cwd, allocatedWorktree: { path: routeB.cwd, linked: { ready: true } } }] }))
    savedGroups = [groupFor(continuationRun, true), ...savedGroups]
    byName('工作台列表').props.onClick()
    await settle()
    find(screen, node => node.type === 'button' && node.props.title === continuationRun.question).props.onClick()
    await settle()
    assert.ok(byName('窗口 1'), 'the saved workbench opens its native conversations')
    assert.equal(byName('窗口 1 的结果'), undefined, 'adoption does not require visiting results')
    const adoptionCallsBefore = requests.filter(({ method }) => method === 'comparison.select').length
    for (const unavailable of [
      { phase: 'running' },
      { phase: 'queued' },
      { phase: 'failed' },
      { phase: 'cancelled' },
      { result: { ...latest, status: 'running' } },
      { result: { ...latest, replies: [] } },
    ]) {
      saveProjectRun({ ...continuationRun, routes: [{ ...continuationRun.routes[0], ...unavailable }, continuationRun.routes[1]] })
      await pollWorkbench()
      await settle()
      const unavailableAdoption = byName('采纳 · 窗口 1')
      assert.ok(!unavailableAdoption || unavailableAdoption.props.disabled, 'only a complete idle reply can be adopted')
      if (unavailable.phase) {
        assert.equal(unavailableAdoption, undefined, 'a previous completed reply must not hide the current running or failure status')
        const header = find(byName('窗口 1'), node => node.type === 'header')
        assert.ok(find(header, node => node.props.role === 'status' && node.props['data-phase'] === unavailable.phase))
      }
    }
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptionCallsBefore)
    saveProjectRun(continuationRun)
    await pollWorkbench()
    await settle()
    const retainedBefore = structuredClone(projectRuns.get(continuationRun.id).routes[1])
    const cleanupRequestsBefore = requests.filter(({ method }) => /comparison\.(selection\.cleanup|cleanup\.)/.test(method)).length
    const completedHeader = find(byName('窗口 1'), node => node.type === 'header')
    const adoptHere = find(completedHeader, node => node.props['aria-label'] === '采纳 · 窗口 1')
    assert.ok(adoptHere, 'the completed pane can be adopted directly from its header')
    adoptHere.props.onClick()
    await settle()
    await confirmPaneAdoption()
    assert.equal(byText('保留并继续'), undefined)
    assert.equal(projectRuns.get(continuationRun.id).selection.sessionId, 'continue-first')
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptionCallsBefore + 1)
    assert.equal(focusedPane, '窗口 1')
    assert.deepEqual(projectRuns.get(continuationRun.id).routes[1], retainedBefore)
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(byName('广播消息'), undefined)
    byText(nextRoundLabel).props.onClick()
    await settle()
    assert.ok(byName('窗口 2'))
    assert.ok(byName('广播消息'))
    const adoptedHeader = find(byName('窗口 1'), node => node.type === 'header')
    assert.equal(find(adoptedHeader, node => node.props.role === 'status' && node.children.includes('已采用')), undefined)
    const selectedRun = projectRuns.get(continuationRun.id)
    saveProjectRun({ ...selectedRun, routes: selectedRun.routes.map((route, index) => index ? route : {
      ...route, result: { ...route.result, id: 'continued-after-adoption' },
    }) })
    await pollWorkbench()
    await settle()
    assert.ok(adoptedIndicator('窗口 1'))
    assert.equal(byName('合入主线 · 窗口 1'), undefined)
    byName('最大化窗口 · 窗口 1').props.onClick()
    await settle()
    assert.ok(byName('窗口 1'))
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(byName('采纳 · 窗口 1'), undefined)
    assert.ok(adoptedIndicator('窗口 1'), 'the focused pane shows its state when it has no merge action')
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptionCallsBefore + 1,
      'continuing an adopted single window never asks the user to adopt it again')
    assert.equal(requests.filter(({ method }) => /comparison\.(selection\.cleanup|cleanup\.)/.test(method)).length, cleanupRequestsBefore,
      'continuing never previews or performs cleanup')
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').at(-1).payload.cleanupFingerprint, undefined)

    for (const [id, title, overrides] of [
      ['adoption-chat', '仅对话直接采用', { chatOnly: true, routes: [routeA, routeB].map(route => ({ ...route, cwd: project })) }],
      ['adoption-read-only', '只读方案直接采用', { entry: 'task', chatOnly: true, sourceSessionId: 'B',
        mainline: { ...mainline, phase: 'completed', children: [] },
        routes: [{ ...routeB, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b' }, routeA, routeB] }],
      ['adoption-protected', '保留受保护工作树', { mode: 'trial', snapshotId: 'baseline', routes: [routeA, { ...routeB, repoRoot: routeB.cwd, allocatedWorktree: { path: routeB.cwd, linked: { ready: true } } }] }],
    ]) {
      const fixture = saveProjectRun(makeRun({ entry: 'standalone', nativeWorkbench: true, id,
        sourceSessionId: id, sourceCwd: project, layout: 'dual', question: title, ...overrides }))
      savedGroups = [groupFor(fixture, true), ...savedGroups]
      layout.selectPanel('multipane')
      await settle()
      byName('工作台列表').props.onClick()
      await settle()
      find(screen, node => node.type === 'button' && node.props.title === title).props.onClick()
      await settle()
      openLatestWindowResults()
      await settle()
      const candidateTitle = fixture.entry === 'task' ? '窗口 2' : '窗口 1'
      byName((fixture.entry === 'task' ? '带回原对话' : '采纳') + ' · ' + candidateTitle).props.onClick()
      await settle()
      if (fixture.entry === 'task') {
        assert.ok(byName('带回原对话'))
        assert.equal(projectRuns.get(id).selection, undefined)
        byText('取消').props.onClick()
        await settle()
        byText('返回对话').props.onClick()
        await settle()
        const handoffsBefore = requests.filter(({ method }) => method === 'comparison.task.adoption.confirm').length
        focusedComposer = undefined
        byName('采纳 · 窗口 2').props.onClick()
        await settle()
        await confirmPaneAdoption()
        assert.equal(projectRuns.get(id).selection.sessionId, routeA.sessionId)
        assert.equal(focusedComposer, '窗口 2')
        assert.equal(byName('主线'), undefined)
        assert.equal(byName('窗口 3'), undefined)
        assert.equal(byName('采纳 · 窗口 2'), undefined)
        assert.equal(byName('合入主线 · 窗口 2'), undefined)
        assert.equal(requests.filter(({ method }) => method === 'comparison.task.adoption.confirm').length, handoffsBefore)
        byName('带回原对话 · 窗口 2').props.onClick()
        await settle()
        assert.ok(byName('带回原对话'))
        byText('确认带回').props.onClick()
        await settle()
        assert.equal(projectRuns.get(id).selection.sessionId, 'B')
        assert.equal(focusedPane, '主线')
        assert.equal(byName('广播消息'), undefined)
        byText('显示其他 2 个窗口').props.onClick()
        await settle()
        assert.ok(byName('主线') && byName('窗口 3'), 'restoring shows the same task windows')
      } else {
        await confirmPaneAdoption()
        assert.equal(projectRuns.get(id).selection.sessionId, routeA.sessionId)
        assert.equal(byName('采纳 · 窗口 1'), undefined)
        assert.equal(byName('窗口 1').props['data-adopted'], true)
        assert.equal(byName('广播消息'), undefined)
        if (fixture.chatOnly) assert.equal(byText(nextRoundLabel), undefined, 'text-only workbenches do not promise to fork a Git branch')
        byText(fixture.chatOnly ? '继续多窗口对话' : nextRoundLabel).props.onClick()
        await settle()
        assert.ok(byName('广播消息'))
      }
      assert.ok(projectRuns.get(id).routes.every(route => !route.cleanedAt))
      assert.equal(requests.some(({ method, payload }) => method === 'comparison.selection.cleanup.preview' && payload.runId === id), false)
      assert.equal(byText('开始实施'), undefined)
      if (id === 'adoption-chat') {
        gitStates.set(fixture.sourceCwd, { status: 'missing', cwd: fixture.sourceCwd, root: fixture.sourceCwd })
        const originalDispatches = structuredClone(projectRuns.get(id).routes[0].dispatches)
        byText('准备工作树').props.onClick()
        await settle()
        // Previewing requires no extra step, and the file controls start collapsed.
        assert.equal(byText('预览首个提交'), undefined)
        assert.ok(byName('初始化 Git'))
        assert.ok(byText('将把 2 个文件纳入首个本地提交，再创建工作树。', 'p'))
        // This is the "prepare a window" flow, where skipping is not offered.
        assert.equal(byText('仅打开对话'), undefined)
        openInitialCommitFiles()
        const optional = find(byName('首个提交的文件'), node => node.type === 'label' &&
          node.children.some(child => child?.type === 'code' && child.children.includes('optional.txt')))
        find(optional, node => node.type === 'input').props.onChange({ currentTarget: { checked: false } })
        render()
        byText('初始化 Git 并准备工作树').props.onClick()
        await settle()
        assert.equal(projectRuns.get(id).selection.sessionId, 'prepared-session')
        assert.deepEqual(projectRuns.get(id).routes[0].dispatches, originalDispatches,
          'preparing Git and a worktree does not send an implementation instruction')
        assert.equal(byText('准备工作树'), undefined)
        gitStates.delete(fixture.sourceCwd)
      }
      assert.equal(byText('重新开始实施'), undefined)
      assert.equal(requests.some(({ method }) => method === 'comparison.implementation.start'), false,
        'adoption never dispatches an implementation instruction')
    }

    const legacyCleanupRun = saveProjectRun(makeRun({
      entry: 'task', nativeWorkbench: true, id: 'legacy-adoption-cleanup', sourceSessionId: 'B',
      sourceCwd: project, layout: 'triple', question: '此前已确认的未选窗口清理', snapshotId: 'baseline',
      mainline: { ...mainline, phase: 'completed', children: [] },
      selection: { routeId: 'mainline', sessionId: 'B' },
      taskAdoption: { kind: 'code', routeId: routeA.id, resultId: latest.id, confirmedAt: date, fingerprint: 'task-handoff',
        cleanup: { fingerprint: 'task-cleanup', items: [{ routeId: routeB.id, title: routeB.title, canRemove: true }], removed: [] } },
      routes: [
        { ...routeB, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b', phase: 'completed', result: nativeResult },
        routeA, routeB,
      ],
    }))
    savedGroups = [groupFor(legacyCleanupRun, true), ...savedGroups]
    layout.selectPanel('multipane')
    await settle()
    byName('工作台列表').props.onClick()
    await settle()
    const legacyCleanupRequests = () => requests.filter(({ method, payload }) =>
      method === 'comparison.task.adoption.confirm' && payload.runId === legacyCleanupRun.id)
    find(screen, node => node.type === 'button' && node.props.title === legacyCleanupRun.question).props.onClick()
    await settle()
    assert.equal(legacyCleanupRequests().length, 0, 'reopening does not retry an earlier cleanup automatically')
    assert.deepEqual(projectRuns.get(legacyCleanupRun.id).routes.map(route => route.id), ['mainline', 'a', 'b'])
    byText('重试删除').props.onClick()
    await settle()
    assert.equal(legacyCleanupRequests().length, 1)
    assert.equal(legacyCleanupRequests()[0].payload.cleanupFingerprint, 'task-cleanup')
    assert.equal(byText('重试删除'), undefined)
    assert.deepEqual(projectRuns.get(legacyCleanupRun.id).routes.map(route => route.id), ['mainline', 'a'])
    assert.ok(projectRuns.get(legacyCleanupRun.id).taskAdoption.cleanup.completedAt)

    const noGit = '/no-git-workbench'
    gitStates.set(noGit, { status: 'missing', cwd: noGit, root: noGit })
    const openCount = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    projectMenu.resolve({ path: noGit })[0].run()
    await settle()
    // The first-commit preview loads on open, so the dialog is already actionable.
    assert.ok(byName('初始化 Git'))
    assert.equal(byText('预览首个提交'), undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, openCount)
    assert.equal(byText('仅打开对话'), undefined)
    assert.equal(requests.some(({ method, payload }) => method === 'comparison.git.initial.commit' && payload.cwd === noGit), false)
    assert.ok(byText('将把 2 个文件纳入首个本地提交，再创建工作树。', 'p'))
    assert.equal(byText('已选 2 / 2 个文件', 'span'), undefined)
    openInitialCommitFiles()
    assert.ok(byText('已选 2 / 2 个文件', 'span'))
    byText('清空').props.onClick()
    render()
    assert.ok(byText('已选 0 / 2 个文件', 'span'))
    assert.ok(byText('初始化 Git 并打开').props.disabled, 'nothing selected means nothing to commit')
    byText('全选').props.onClick()
    render()
    assert.ok(byText('已选 2 / 2 个文件', 'span'))
    const optionalFile = find(byName('首个提交的文件'), node => node.type === 'label' &&
      node.children.some(child => child?.type === 'code' && child.children.includes('optional.txt')))
    find(optionalFile, node => node.type === 'input').props.onChange({ currentTarget: { checked: false } })
    render()
    assert.ok(byText('将把 1 个文件纳入首个本地提交，再创建工作树。', 'p'))
    byText('查看或调整文件').props.onClick()
    render()
    assert.equal(byText('查看或调整文件').props['aria-expanded'], false)
    assert.equal(byName('首个提交的文件'), undefined)
    assert.equal(requests.some(({ method, payload }) => method === 'comparison.git.initial.commit' && payload.cwd === noGit), false)
    byText('初始化 Git 并打开').props.onClick()
    await settle()
    assert.equal(projectRun.chatOnly, undefined)
    assert.ok(projectRun.routes.every(route => route.cwd !== noGit))
    assert.equal(byText('窗口只读 · 共用项目目录', 'span'), undefined)

    const resizedRunId = projectRun.id
    const startingSessions = projectRun.routes.map(route => route.sessionId)
    byName('三格布局').props.onClick()
    await settle()
    assert.equal(projectRun.id, resizedRunId)
    assert.equal(byName('选择新窗口的 Git 起点'), undefined)
    assert.equal(requests.filter(({method}) => method === 'comparison.workbench.resize').at(-1).payload.base, undefined)
    assert.deepEqual(projectRun.routes.slice(0, 2).map(route => route.sessionId), startingSessions)
    assert.ok(byName('窗口 3'))
    byName('双格布局').props.onClick()
    await settle()
    assert.ok(byName('切换到双格布局'))
    assert.ok(byText('移出 1 个并切换').props.disabled)
    assert.ok(byName('窗口 3'))
    byText('取消').props.onClick()
    await settle()
    assert.equal(byName('切换到双格布局'), undefined)
    assert.equal(projectRun.routes[2].detachedAt, undefined)
    byName('双格布局').props.onClick()
    await settle()
    byName('移出 窗口 3').props.onChange({ currentTarget: { checked: true } })
    await settle()
    byText('移出 1 个并切换').props.onClick()
    await settle()
    assert.equal(byName('窗口 3'), undefined)
    assert.equal(byName('广播给 窗口 3'), undefined)
    assert.equal(byName('双格布局').props['aria-pressed'], true)
    assert.ok(byName('已移出的会话'))
    byName('加回 窗口 3').props.onClick()
    await settle()
    assert.ok(find(byName('窗口 3'), node => node.props['data-multipane-native-conversation'] === 'added-session-3'))

    // A failed preview explains the blocker and lets the user retry or cancel.
    initialPreviewFailure = true
    gitStates.set('/too-many-files', { status: 'missing', cwd: '/too-many-files', root: '/too-many-files' })
    projectMenu.resolve({ path: '/too-many-files' })[0].run()
    await settle()
    assert.ok(byText('项目文件太多，请先在 Git 中确认首个提交。', 'p'))
    assert.equal(byText('预览首个提交'), undefined)
    assert.ok(byText('重试读取'))
    assert.equal(byText('仅打开对话'), undefined)
    const beforeRetry = requests.length
    initialPreviewFailure = false
    byText('重试读取').props.onClick()
    await settle()
    assert.ok(byName('初始化 Git'))
    assert.equal(byText('查看或调整文件').props['aria-expanded'], false)
    byText('取消').props.onClick()
    await settle()
    assert.ok(!requests.slice(beforeRetry).some(({ method }) =>
      method === 'comparison.standalone.open' || method === 'comparison.git.initial.commit'))

    // Closing the dialog while the preview is still loading must not let the late
    // reply reopen it.
    initialPreviewGate = new Promise((resolve) => { releaseInitialPreview = resolve })
    gitStates.set('/slow-preview', { status: 'missing', cwd: '/slow-preview', root: '/slow-preview' })
    projectMenu.resolve({ path: '/slow-preview' })[0].run()
    await settle()
    assert.ok(byName('初始化 Git'))
    assert.ok(byText('正在读取…'))
    byText('取消').props.onClick()
    await settle()
    assert.equal(selectedPanel, null, 'a pending preview can also close a new workbench')
    assert.equal(byName('初始化 Git'), undefined)
    releaseInitialPreview()
    initialPreviewGate = undefined
    await settle()
    assert.equal(byName('初始化 Git'), undefined, 'a late preview must not reopen the dialog')
    assert.equal(byText('查看或调整文件'), undefined)

    run = makeRun({ id: 'task-needs-git', entry: 'task', nativeWorkbench: true, gitSetupRequired: true,
      phase: 'preparing', mainline, routes: [{ ...routeA, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b' },
        { ...routeB, cwd: undefined, phase: 'pending', error: undefined }] })
    gitStates.set(run.sourceCwd, { status: 'unborn', cwd: run.sourceCwd, root: run.sourceCwd })
    const beforeTaskSetup = requests.length
    const taskSetupWrites = () => requests.slice(beforeTaskSetup)
      .filter(({ method }) => method === 'comparison.git.initial.commit' || method === 'comparison.git.launch')
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.ok(byName('创建首个 Git 提交'))
    byText('取消').props.onClick()
    render()
    assert.ok(byName('主线'))
    byText('准备工作树').props.onClick()
    await settle()
    assert.ok(byName('创建首个 Git 提交'))
    assert.equal(byText('仅打开对话'), undefined)
    assert.equal(run.gitSetupRequired, true)
    assert.deepEqual(taskSetupWrites(), [])
    byText('创建首个提交并打开').props.onClick()
    await settle()
    assert.deepEqual(taskSetupWrites().map(({ method }) => method), ['comparison.git.initial.commit', 'comparison.git.launch'])
    assert.equal(run.gitSetupRequired, undefined)
    assert.equal(run.routes[0].cwd, run.sourceCwd)
    assert.equal(run.routes[1].cwd, run.sourceCwd + '/tree-b')
    gitStates.delete(run.sourceCwd)

    const mergeRun = saveProjectRun(makeRun({ entry: 'standalone', nativeWorkbench: true, id: 'git-merge-run',
      sourceSessionId: 'git-merge-run', sourceCwd: project, layout: 'dual', question: '采用窗口合入验证', gitWarning: 'dirty',
      mergeTarget: { cwd: project, branch: 'main', repositoryIdentity: 'repository-id' },
      selection: { routeId: 'a', sessionId: routeA.sessionId, resultId: 'latest' }, routes: [{ ...routeA, branch: 'candidate-a' }, routeB] }))
    const main = { cwd: project, branch: 'main', head: 'abcdef012345' }
    const release = { cwd: '/release-worktree', branch: 'release', head: 'abcdef012345' }
    mergePreview = { source: { cwd: routeA.cwd, branch: 'candidate-a' }, target: main, targets: [main, release],
      commits: [{ id: 'abc12345', subject: 'Fix regression' }], files: ['module.ts'], truncated: false,
      canApply: false, uncommitted: {cwd: project, files: ['original.ts'], truncated: false}, reason: '目标分支有未提交改动。' }
    savedGroups = [groupFor(mergeRun, true), ...savedGroups]
    layout.selectPanel(null)
    await settle()
    layout.selectPanel('multipane')
    await settle()
    byName('工作台列表').props.onClick()
    await settle()
    find(screen, node => node.type === 'button' && node.props.title === '采用窗口合入验证').props.onClick()
    await settle()
    assertLaunchWarning(false)
    assert.ok(byName('广播消息'))
    openLatestWindowResults()
    render()
    byName('合入提交到目标分支').props.onClick()
    await settle()
    assert.ok(byName('合入提交'))
    assert.ok(byText('目标分支有未提交改动。', 'p'))
    assert.ok(byText('打开工作树'))
    assert.ok(byText('确认合入').props.disabled)
    change(byName('合入到分支'), 'release')
    await settle()
    assert.equal(requests.some(({ method, payload }) => method === 'comparison.git.integration.apply' && payload.runId === mergeRun.id), false)
    byText('确认合入').props.onClick()
    await settle()
    assert.ok(byName('已合入目标分支'))
    byText('完成').props.onClick()
    await settle()
    assert.equal(projectRuns.get(mergeRun.id).integrations.at(-1).target.branch, 'release')
    assert.equal(byName('广播消息'), undefined, 'the results tab remains visible after merge confirmation')
    const mergeReceipt = { id: 'merge-receipt', routeId: 'a', decisionId: 'choice', fingerprint: 'reviewed',
      source: { cwd: routeA.cwd, branch: 'candidate-a', head: 'abc12345' }, target: { ...release, head: 'abc12345' },
      startedAt: date, appliedAt: date, status: 'applied', verification: { status: 'pending', sourceAtSeq: 10 } }
    saveProjectRun({ ...projectRuns.get(mergeRun.id), merges: [mergeReceipt] })
    await pollWorkbench()
    await settle()
    render()
    assert.ok(byText('目标分支待复测', 'span'))
    saveProjectRun({ ...projectRuns.get(mergeRun.id), merges: [{ ...mergeReceipt, verification: { status: 'passed', sourceAtSeq: 10 } }] })
    await pollWorkbench()
    await settle()
    assert.ok(byText('目标分支复测通过', 'span'))
    saveProjectRun({ ...projectRuns.get(mergeRun.id), merges: [{ ...mergeReceipt, targetChanged: true,
      verification: { status: 'passed', sourceAtSeq: 10 } }] })
    await pollWorkbench()
    await settle()
    assert.ok(byText('目标代码已变化，需重新复测', 'span'))
    assert.equal(byText('目标分支复测通过', 'span'), undefined)

    const historical = groupFor({ ...oldPair, id: 'forget-historical', question: '另一个历史工作台' }, true)
    savedGroups = [historical, ...savedGroups]
    storage.set('dsh-multipane.presentation.forget-historical', '{"layout":"dual"}')
    storage.set('qask:adoption-cleanup:forget-historical', '{"routeId":"a","decisionId":"d","operations":[{"routeId":"a","deleteBranch":false}]}')
    storage.set('dsh-multipane:merge-conflict:forget-historical', '{"runId":"forget-historical"}')
    storage.set('dsh-qask.round-drafts.forget-historical', '{"decisionId":"d","routes":{},"delivered":{}}')

    byName('工作台列表').props.onClick()
    await settle()
    byName('删除 另一个历史工作台').props.onClick()
    render()
    byText('永久删除').props.onClick()
    await settle()
    assert.ok(byText('会话仍在执行，请稍后重试。', 'p'))
    assert.ok(byName('删除 另一个历史工作台'))
    byText('永久删除').props.onClick()
    await settle()
    assert.equal(byName('删除 另一个历史工作台'), undefined)
    for (const key of ['dsh-multipane.presentation.forget-historical', 'qask:adoption-cleanup:forget-historical',
      'dsh-multipane:merge-conflict:forget-historical', 'dsh-qask.round-drafts.forget-historical']) {
      assert.equal(storage.has(key), false, 'forgetting a workbench clears local-only records for it')
    }
    assert.equal(byName('请外援工作台').props['data-comparison-run'], mergeRun.id)

    run = makeRun({ id: 'independent-or-all', entry: 'task', nativeWorkbench: true, mode: 'trial', mainline,
      mergeTarget: { cwd: '/source/b', branch: 'main', repositoryIdentity: 'repository-id' },
      routes: [{ ...routeA, id: 'mainline', sessionId: 'B', cwd: '/source/b' },
        { ...routeA, branch: 'work/a' }, { ...routeB, branch: 'work/b', phase: 'completed', result: latest },
        { ...routeB, id: 'c', sessionId: 'candidate-c', cwd: '/routes/c', branch: 'work/c', phase: 'completed', result: latest }] })
    command.ui.run({ sessionId: 'B' })
    await settle()
    openLatestWindowResults()
    render()
    const integrationCalls = suffix => requests.filter(({ method, payload }) =>
      method === 'comparison.git.integration.' + suffix && payload.runId === run.id)
    conflictPreview = true
    const selectBeforeMerge = requests.filter(({ method, payload }) =>
      method === 'comparison.select' && payload.runId === run.id).length
    const mergeThisWindow = byName('合入此窗口 · 窗口 2')
    assert.equal(mergeThisWindow.props['aria-description'], '预览此窗口的已提交改动')
    assert.equal(mergeThisWindow.props.title, mergeThisWindow.props['aria-description'])
    assert.deepEqual(mergeThisWindow.children, ['合入此窗口'])
    failNextMergeSnapshot = true
    mergeThisWindow.props.onClick()
    await settle()
    assert.equal(byText('重新预检').props.disabled, false)
    const reviewedRun = run
    run = { ...run, routes: run.routes.map(route => route.id === 'a'
      ? { ...route, result: { ...latest, id: 'new-result-after-preview-failure' } } : route) }
    const beforeWindowRetry = integrationCalls('preview').length
    byText('重新预检').props.onClick()
    await settle()
    assert.ok(byText('所选窗口已变化，请重新核对。', 'p'))
    assert.equal(integrationCalls('preview').length, beforeWindowRetry, 'retry must recheck the originally chosen result')
    run = reviewedRun
    byText('重新预检').props.onClick()
    await settle()
    change(byName('处理窗口与模型'), 'pick-model')
    render()
    const priorConflictDraft = candidateDraft
    byText('在窗口准备处理').props.onClick()
    await settle()
    assert.ok(candidateDraft.startsWith(priorConflictDraft + '\n\n'))
    assert.match(candidateDraft.slice(priorConflictDraft.length), /shared file\.ts/)
    assert.equal(requests.filter(({method, payload}) => method === 'comparison.followup' && payload.runId === run.id).length, 0)
    conflictPreview = false
    byText('重新预检合并').props.onClick()
    await settle()
    assert.deepEqual(integrationCalls('preview').at(-1).payload.routeIds, ['a'])
    assert.equal(byName('合入 窗口 2').props.checked, true)
    assert.equal(byName('合入 窗口 3').props.checked, false)
    assert.equal(integrationCalls('apply').length, 0)
    let finishMergeApply
    mergeApplyGate = new Promise(resolve => { finishMergeApply = resolve })
    byText('确认合入').props.onClick()
    await settle()
    assert.equal(byText('取消').props.disabled, true, 'an already confirmed merge cannot be aborted as a preview')
    assert.equal(byText('正在合入到 main…').props.disabled, true)
    finishMergeApply()
    mergeApplyGate = undefined
    worktreeGitStatus = { [routeA.sessionId]: { branch: 'work/a', commit: 'abc12345', includedInTarget: true,
      changed: 0, conflicts: 0, files: [] } }
    await settle()
    assert.deepEqual(integrationCalls('apply').at(-1).payload.routeIds, ['a'])
    byText('完成').props.onClick()
    render()
    conflictPreview = true
    byName('合入提交到目标分支').props.onClick()
    await settle()
    assert.equal(requests.filter(({ method, payload }) =>
      method === 'comparison.select' && payload.runId === run.id).length, selectBeforeMerge)
    assert.ok(byText('确认合入').props.disabled)
    assert.equal(byName('处理窗口与模型').props.value, 'c')
    change(byName('处理窗口与模型'), 'pick-model')
    render()
    assert.ok(byText('在窗口准备处理'))
    change(byName('处理窗口与模型'), 'b')
    render()
    byText('交给模型处理').props.onClick()
    await settle()
    const sentConflict = requests.filter(({method, payload}) => method === 'comparison.followup' && payload.runId === run.id)
    assert.equal(sentConflict.length, 1)
    assert.deepEqual(sentConflict[0].payload.routeIds, ['b'])
    for (const text of ['initial-target', 'source-b', 'source-c', 'shared file.ts', '/routes/b']) {
      assert.ok(sentConflict[0].payload.text.includes(text))
    }
    assert.equal(integrationCalls('apply').length, 1, 'sending to a resolver does not merge')
    conflictPreview = false
    byText('重新预检合并').props.onClick()
    await settle()
    assert.deepEqual(integrationCalls('preview').at(-1).payload.routeIds, ['b', 'c'])
    assert.equal(byName('合入 窗口 2'), undefined)
    assert.ok(byName('合入 窗口 3').props.checked && byName('合入 窗口 4').props.checked)
    byText('确认合入').props.onClick()
    await settle()
    assert.deepEqual(integrationCalls('apply').at(-1).payload.routeIds, ['b', 'c'])
    byText('完成').props.onClick()
    render()
    worktreeGitStatus = {
      [routeA.sessionId]: { branch: 'work/a', commit: 'abc12345', includedInTarget: true, changed: 0, conflicts: 0, files: [] },
      [routeB.sessionId]: { branch: 'work/b', commit: 'abc12345', includedInTarget: true, changed: 0, conflicts: 0, files: [] },
      'candidate-c': { branch: 'work/c', commit: 'abc12345', includedInTarget: true, changed: 0, conflicts: 0, files: [] },
    }
    await [...gitStatusIntervals.values()].at(-1)()
    await settle()
    const openFreshMerge = byName('合入提交到目标分支')
    assert.ok(openFreshMerge, 'a cached all-merged state must still allow a fresh check')
    worktreeGitStatus[routeA.sessionId] = { ...worktreeGitStatus[routeA.sessionId], commit: 'next-commit-a', includedInTarget: false }
    let finishCancelledRead
    const cancelledRead = { pending: new Promise(resolve => { finishCancelledRead = resolve }) }
    nextMergeGitRead = cancelledRead
    openFreshMerge.props.onClick()
    await settle()
    assert.equal(byText('取消').props.disabled, false, 'a pending preview allows cancellation')
    byText('取消').props.onClick()
    await settle()
    assert.equal(cancelledRead.signal.aborted, true)
    assert.equal(byText('取消'), undefined)

    let finishFailedRead
    nextMergeGitRead = { pending: new Promise(resolve => { finishFailedRead = resolve }), fail: true }
    byName('合入提交到目标分支').props.onClick()
    await settle()
    const beforeLateResponse = integrationCalls('preview').length
    finishCancelledRead()
    await settle()
    assert.equal(integrationCalls('preview').length, beforeLateResponse, 'a cancelled response cannot advance to preview')
    assert.equal(byName('合入提交到目标分支').props.disabled, true, 'a late read cannot release the newer preview')
    finishFailedRead()
    await settle()
    assert.equal(byText('重新预检').props.disabled, false, 'failed first Git read can be retried without closing the dialog')

    const beforeFreshMerge = requests.length
    byText('重新预检').props.onClick()
    await settle()
    assert.deepEqual(requests.slice(beforeFreshMerge, beforeFreshMerge + 3).map(({ method }) => method),
      ['comparison.get', 'comparison.git.status', 'comparison.git.integration.preview'])
    const freshReads = requests.slice(beforeFreshMerge)
      .filter(({ method }) => method === 'comparison.git.status' || method === 'comparison.git.integration.preview')
    assert.deepEqual(freshReads.slice(0, 2).map(({ method }) => method), ['comparison.git.status', 'comparison.git.integration.preview'])
    assert.deepEqual(freshReads[0].payload, {runId: run.id, activeOnly: true}, 'batch merge does not scan historical worktrees')
    assert.deepEqual(freshReads[1].payload.routeIds, ['a'],
      'the first preview includes new commits before the next periodic refresh')
    assert.ok(byName('合入 窗口 2').props.checked)
    assert.equal(byName('合入 窗口 3'), undefined)
    worktreeGitStatus[routeB.sessionId] = { ...worktreeGitStatus[routeB.sessionId], commit: 'next-commit-b', includedInTarget: false }
    await [...gitStatusIntervals.values()].at(-1)()
    await settle()
    assert.ok(byName('合入 窗口 2').props.checked)
    assert.equal(byName('合入 窗口 3').props.checked, false, 'refreshed candidates do not change the open selection')
    failNextMergePreview = true
    byName('合入 窗口 3').props.onChange()
    await settle()
    assert.equal(byName('合入 窗口 3').props.checked, true, 'a preview failure preserves the chosen windows')
    byText('重新预检').props.onClick()
    await settle()
    assert.deepEqual(integrationCalls('preview').at(-1).payload.routeIds, ['a', 'b'])
    byText('取消').props.onClick()
    await settle()
    layout.selectPanel(null)
    await settle()

    worktreeGitStatus = {}
    run = makeRun({ id: 'git-merge-task', entry: 'task', nativeWorkbench: true, mainline, gitWarning: 'dirty',
      mergeTarget: { cwd: '/source/b', branch: 'main', repositoryIdentity: 'repository-id' },
      selection: { routeId: 'a', sessionId: routeA.sessionId, resultId: 'latest' }, routes: [
        { ...routeA, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b' },
        {...routeA, branch: 'candidate-a', repoRoot: routeA.cwd, allocatedWorktree: {path: routeA.cwd, branch: 'candidate-a',
          createdBranch: 'candidate-a', linked: {ready: true}}},
      ] })
    const source = { ...main, cwd: '/source/b' }
    const dirtySourcePreview = { ...mergePreview, target: source, targets: [source], targetSessionId: 'B', status: 'source-dirty', canApply: false,
      fingerprint: 'merge-task-main', reason: '所选窗口有未提交改动。', testCommand: 'npm test',
      uncommitted: { cwd: routeA.cwd, sessionId: routeA.sessionId, files: ['module.ts', 'new spec.ts'], truncated: false } }
    const previewTaskMerge = async () => {
      const maximize = byName('最大化窗口 · 窗口 2')
      if (maximize) {
        maximize.props.onClick()
        await settle()
      }
      assert.equal(byName('合入主线 · 窗口 2'), undefined)
      await openPaneMenuAction('窗口 2', '合入主线')
    }
    mergePreview = { ...dirtySourcePreview, uncommitted: {...dirtySourcePreview.uncommitted, cwd: source.cwd, sessionId: 'B'}, reason: '目标分支有未提交改动。' }
    command.ui.run({ sessionId: 'B' })
    await settle()
    assertLaunchWarning(false)
    await previewTaskMerge()
    byText('审阅目标分支改动').props.onClick()
    await settle()
    advanceTime(0)
    assert.deepEqual(reviewedResources, [], 'the selected session has been published before its sidebar is usable')
    sidebarSeat = 'B'
    advanceTime(16)
    assert.deepEqual(reviewedResources, ['dsh-resource://forge-changes/B/local'])

    mergePreview = dirtySourcePreview
    command.ui.run({ sessionId: 'B' })
    await settle()
    await previewTaskMerge()
    byText('审阅窗口改动').props.onClick()
    await settle()
    advanceTime(0)
    assert.equal(reviewedResources.length, 1, 'the previous session still owns the visible sidebar')
    sidebarSeat = 'candidate-a'
    advanceTime(16)
    assert.deepEqual(reviewedResources, ['dsh-resource://forge-changes/B/local', 'dsh-resource://forge-changes/candidate-a/local'])
    command.ui.run({ sessionId: 'B' })
    await settle()
    await previewTaskMerge()
    assert.equal(byText('确认合入'), undefined)
    assert.ok(byName('未提交文件'))
    assert.equal(byText('填入提交请求'), undefined)
    byText('选择文件并提交').props.onClick()
    await settle()
    assert.equal(byText('提交所选文件').props.disabled, true)
    const moduleLabel = find(screen, node => node.type === 'label' && find(node.children, child => child.type === 'code' && child.children.includes('module.ts')))
    find(moduleLabel, node => node.type === 'input').props.onChange({currentTarget: {checked: true}})
    render()
    find(byText('提交说明', 'label'), node => node.type === 'input').props.onChange({currentTarget: {value: 'Deliver module'}})
    render()
    assert.equal(byText('提交所选文件').props.disabled, false)
    byText('提交所选文件').props.onClick()
    await settle()
    assert.deepEqual(requests.filter(item => item.method === 'comparison.git.commit.apply').at(-1).payload,
      {runId: run.id, routeId: routeA.id, fingerprint: 'reviewed-window-files', paths: ['module.ts'], message: 'Deliver module'})
    assert.ok(byName('未提交文件'), 'return to a freshly checked integration preview')
    const draftBeforeReview = candidateDraft
    mergePreview = { ...mergePreview, reason: undefined, uncommitted: undefined }
    byText('重新检查').props.onClick()
    await settle()
    assert.equal(candidateDraft, draftBeforeReview)
    byText('确认合入').props.onClick()
    await settle()
    const draftBeforeVerification = mainlineDraft
    const sendsBeforeVerification = requests.filter(({ method }) => method === 'comparison.followup').length
    byText('填入复测请求').props.onClick()
    await settle()
    assert.ok(find(byName('主线'), node => node.props['data-multipane-native-conversation'] === 'B'))
    assert.equal(run.selection.sessionId, 'candidate-a')
    assert.equal(byName('广播消息'), undefined)
    assert.equal(mainlineDraft.slice(draftBeforeVerification.length).split('npm test').length, 2)
    assert.equal(requests.filter(({ method }) => method === 'comparison.followup').length, sendsBeforeVerification)

    const integratedHead = 'abc12345def67890'
    run = { ...run, selection: undefined, merges: undefined, integrations: [{ id: 'saved-integration', at: date,
      target: { cwd: '/source/b', branch: 'main', head: integratedHead }, before: 'original', after: integratedHead,
      sources: [{ routeId: 'a', label: '路线 A', commit: 'source-a' }, { routeId: 'b', label: '路线 B', commit: 'source-b' }],
      targetSessionId: 'B', targetChanged: false, warning: '合入期间有未跟踪文件。',
      verification: { status: 'pending', command: 'npm test', sourceAtSeq: 4, version: { head: integratedHead, contentFingerprint: 'verified-tree' } } }] }
    layout.selectPanel(null)
    await settle()
    command.ui.run({ sessionId: 'B' })
    await settle()
    openLatestWindowResults()
    await settle()
    assert.ok(find(screen, node => node.type === 'code' && node.props.title === integratedHead))
    assert.ok(byText('目标分支待复测', 'span'))
    assert.ok(byText('路线 A、路线 B', 'span'))
    assert.ok(byText('合入时提示：合入期间有未跟踪文件。', 'span'))
    const draftBeforeIntegrationRetest = mainlineDraft
    const writesBeforeIntegrationRetest = requests.filter(({ method }) => method === 'comparison.followup' || method === 'comparison.git.integration.apply').length
    byText('填入复测请求').props.onClick()
    await settle()
    assert.ok(find(byName('主线'), node => node.props['data-multipane-native-conversation'] === 'B'))
    assert.match(mainlineDraft.slice(draftBeforeIntegrationRetest.length), /abc12345def6[\s\S]*\nnpm test$/)
    assert.equal(requests.filter(({ method }) => method === 'comparison.followup' || method === 'comparison.git.integration.apply').length, writesBeforeIntegrationRetest)

    standaloneSettings = { ...standaloneSettings, startupBehavior: 'preset', defaultLayout: 'dual' }
    storage.set('dsh-multipane:last-layout:' + project, 'triple')
    const beforePreset = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    layout.selectPanel(null)
    await settle()
    layout.selectPanel('multipane')
    await settle()
    const afterPreset = requests.filter(({ method }) => method === 'comparison.standalone.open')
    assert.equal(afterPreset.length, beforePreset + 1)
    // Layout memory wins over the first-use default once a project has one.
    assert.equal(afterPreset.at(-1).payload.layout, 'triple')
    byName('工作台列表').props.onClick()
    await settle()
    find(screen, node => node.type === 'button' && node.props.title === '保留原有对话').props.onClick()
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], oldPair.id)

    // The confirmation starts at the proposed count. Confirming a different
    // count sends that choice without changing the Agent's confirmation preference.
    run = makeRun({ id: 'layout-ask', phase: 'waiting_layout', waitingLayout: true, pendingLayout: 'triple',
      nativeWorkbench: true, gitLaunch: true })
    layout.selectPanel(null)
    await settle()
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.ok(byName('确认窗口布局'))
    assert.equal(byName('三格，3 个窗口').props['aria-checked'], true)
    // The layout bar no longer carries a mode selector.
    assert.equal(byName('首轮方式'), undefined)
    assert.equal(byName('以后都用这个布局'), undefined)
    const savesBeforeConfirm = requests.filter(({ method }) => method === 'comparison.settings.save').length
    byName('五窗，5 个窗口').props.onClick()
    render()
    assert.equal(byName('五窗，5 个窗口').props['aria-checked'], true)
    byText('确认并开始').props.onClick()
    await settle()
    assert.equal(requests.filter(({ method }) => method === 'comparison.settings.save').length, savesBeforeConfirm)
    const confirmedLayout = requests.filter(({ method }) => method === 'comparison.confirmLayout').at(-1)
    assert.deepEqual(confirmedLayout.payload, { runId: 'layout-ask', layout: 'five' })
    assert.equal(byName('确认窗口布局'), undefined)

    run = makeRun({id: 'cancel-five', phase: 'waiting_layout', waitingLayout: true, pendingLayout: 'five', nativeWorkbench: true})
    layout.selectPanel(null)
    await settle()
    command.ui.run({sessionId: 'B'})
    await settle()
    assert.equal(byName('五窗，5 个窗口').props['aria-checked'], true)
    const confirmationCount = requests.filter(({method}) => method === 'comparison.confirmLayout').length
    byText('取消本次请求').props.onClick()
    await settle()
    assert.equal(requests.filter(({method}) => method === 'comparison.confirmLayout').length, confirmationCount)
    assert.deepEqual(requests.filter(({method}) => method === 'comparison.cancelLayout').at(-1).payload, {runId: 'cancel-five'})

    const draftPair = saveProjectRun(makeRun({ id: 'draft-pair', entry: 'standalone', nativeWorkbench: true,
      sourceSessionId: 'draft-pair', sourceCwd: project, layout: 'dual', sourceAtSeq: -1, question: '独立草稿验证',
      routes: standaloneRoutes.map((route, index) => ({ ...route, title: '窗口 ' + (index + 1), sessionId: 'draft-pair-' + index })),
    }))
    const draftTask = saveProjectRun(makeRun({ id: 'draft-task', entry: 'task', nativeWorkbench: true,
      sourceCwd: project, layout: 'triple', sourceAtSeq: 1, startFrom: 'after-team', question: '任务草稿验证',
      routes: [
        { ...standaloneRoutes[0], id: 'mainline', title: '主线', sessionId: 'B', cwd: project },
        ...standaloneRoutes.map((route, index) => ({ ...route, title: '窗口 ' + (index + 2), sessionId: 'draft-task-' + index })),
      ],
    }))
    savedGroups = [groupFor(draftPair, true), groupFor(draftTask, true)]
    async function openFromSessionMenu(run, index = 0) {
      menuSessionId = run.routes[index].sessionId
      await settle()
      assert.ok(sessionMenuItem.children.includes('打开所属工作台'))
      sessionMenuItem.props.onClick()
      await settle()
      assert.equal(byName('请外援工作台').props['data-comparison-run'], run.id)
    }
    function editDraft(text, deselect, filename) {
      change(byName('广播消息'), text)
      byName(deselect).props.onChange({ currentTarget: { checked: false } })
      byName('广播输入框').props.onDrop({ preventDefault() {}, dataTransfer: {
        files: [Object.assign(new Blob([text], { type: 'text/plain' }), { name: filename })],
      } })
    }

    await openFromSessionMenu(draftPair)
    editDraft('独立草稿', '广播给 窗口 1', 'pair.txt')
    await openFromSessionMenu(draftTask, 1)
    assert.equal(byName('广播消息').props.value, '')
    assert.equal(byName('广播附件'), undefined)
    editDraft('任务草稿', '广播给 窗口 2', 'task.txt')
    await openFromSessionMenu(draftPair)
    assert.equal(byName('广播消息').props.value, '独立草稿')
    assert.ok(byName('移除附件 pair.txt'))
    assert.equal(byName('广播给 窗口 1').props.checked, false)
    assert.equal(byName('广播给 窗口 2').props.checked, true)

    loseBroadcastReservation = true
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(byName('广播消息').props.readOnly, true)
    await openFromSessionMenu(draftTask, 1)
    assert.equal(byName('广播消息').props.value, '任务草稿')
    assert.ok(byName('移除附件 task.txt'))
    assert.equal(byName('广播给 窗口 2').props.checked, false)
    assert.equal(byName('广播给 窗口 3').props.checked, true)
    await openFromSessionMenu(draftPair)
    assert.equal(byName('广播消息').props.readOnly, true)
    byText('核对并继续本次广播').props.onClick()
    await settle()
    const pairReservations = requests.filter(({ method, payload }) => method === 'comparison.followup.reserve' && payload.runId === draftPair.id)
    assert.equal(pairReservations.length, 2)
    assert.deepEqual(pairReservations[0].payload.routeIds, ['b'])
    assert.deepEqual(pairReservations[1].payload, pairReservations[0].payload)
    assert.deepEqual(uploads.at(-1), { sessionId: draftPair.routes[1].sessionId, name: 'pair.txt' })
    await openFromSessionMenu(draftTask, 1)
    await openFromSessionMenu(draftPair)
    assert.equal(byName('广播消息').props.value, '')
    assert.equal(byName('广播附件'), undefined)
    assert.equal(byName('广播给 窗口 1').props.checked, false)

    byName('最大化窗口 · 窗口 1').props.onClick()
    await settle()
    assert.equal(byName('窗口 2'), undefined)
    byName('移出此窗口 · 窗口 1').props.onClick()
    await settle()
    byText('移出窗口').props.onClick()
    await settle()
    assert.equal(byName('窗口 1'), undefined)
    assert.ok(find(byName('窗口 2'), node => node.props['data-multipane-native-conversation'] === draftPair.routes[1].sessionId))
    assert.equal(focusedPane, '窗口 2')
    notice = undefined
    await poll()
    assert.equal(requests.at(-1).method, 'comparison.notifications')
    assert.equal(requests.at(-1).payload.sourceSessionId, draftPair.routes[1].sessionId)

    byName('双格布局').props.onClick()
    await settle()
    assert.equal(byName('广播给 窗口 1'), undefined)
    assert.equal(byName('广播给 窗口 2').props.checked, true)
    assert.equal(byName('广播给 窗口 3').props.checked, true)
    byName('广播给 窗口 3').props.onChange({ currentTarget: { checked: false } })

    change(byName('广播消息'), '登记断开时保留草稿')
    render()
    reserveFailures.push('network', 'model-required')
    const followsBeforeFailure = requests.filter(({ method }) => method === 'comparison.followup').length
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(byName('广播消息').props.readOnly, true)
    byText('核对并继续本次广播').props.onClick()
    await settle()
    assert.equal(byText('核对并继续本次广播'), undefined)
    assert.equal(byName('广播消息').props.value, '登记断开时保留草稿')
    assert.equal(byName('广播消息').props.readOnly, false)
    assert.equal(requests.filter(({ method }) => method === 'comparison.followup').length, followsBeforeFailure)
    const failedReservations = requests.filter(({ method }) => method === 'comparison.followup.reserve').slice(-2)
    assert.deepEqual(failedReservations[0].payload, failedReservations[1].payload)

    storage.delete('dsh-multipane.web-chat')
    byText('网页对话').props.onClick()
    await settle()
    assert.ok(byName('ChatGPT'))
    assert.ok(byName('Gemini'))
    assert.equal(byName('Kimi'), undefined, 'offscreen defaults do not mount browser guests')
    byText('设置').props.onClick()
    render()
    for (let index = 7; index > 2; index--) {
      byName('上移 Kimi').props.onClick()
      render()
    }
    byName('常用网站').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(byName('Kimi').props.hidden, false, 'the seventh preset can be brought into a two-pane layout')
    assert.equal(byName('Gemini'), undefined, 'the previous second pane is no longer visible')
    byText('DSH 会话').props.onClick()
    await settle()

    const sites = ['https://chatgpt.com/', 'https://chat.deepseek.com/', 'https://www.doubao.com/chat/']
    storage.set('dsh-multipane.web-chat', JSON.stringify({ layout: 'triple',
      sites: sites.map((url, index) => ({ id: 'site-' + index, name: '网站 ' + (index + 1), url })),
    }))
    webDeliveries.set(sites[0], { status: 'sent' })
    webDeliveries.set(sites[1], { status: 'blocked', message: '测试：当前页面阻止填写。' })
    webDeliveries.set(sites[2], new Error('网页关闭了，投递状态不明'))

    byName('最大化窗口 · 窗口 2').props.onClick()
    await settle()
    byText('网页对话').props.onClick()
    await settle()
    assert.equal(selectedPanel, 'multipane-web')
    change(byName('网页广播消息'), '每个网页最多处理一次')
    render()
    byName('网页广播输入框').props.onSubmit({ preventDefault() {} })
    byName('网页广播输入框').props.onSubmit({ preventDefault() {} })
    render()
    assert.equal(byName('网页广播消息').props.value, '')
    await settle()
    assert.deepEqual(webCalls, sites)
    assert.equal(byName('网页广播消息').props.readOnly, false)
    assert.equal(byName('网页广播消息').props.value, '每个网页最多处理一次')
    assert.ok(find(byName('网站 1'), node => node.type === 'span' && node.children.includes('已触发发送')))
    assert.ok(find(byName('网站 2'), node => node.type === 'span' && node.children.includes('未填入') &&
      node.props.title === '测试：当前页面阻止填写。'))
    assert.ok(find(byName('网站 3'), node => node.type === 'span' && node.children.includes('未确认发送') &&
      node.props.title === '请在网页内核对消息和草稿。'))
    assert.equal(byName('选中 网站 1 作为广播对象').props.checked, false)
    assert.equal(byName('选中 网站 2 作为广播对象').props.checked, true)
    assert.equal(byName('选中 网站 3 作为广播对象').props.checked, false)
    webDeliveries.set(sites[1], { status: 'filled' })
    byName('网页广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.deepEqual(webCalls, [...sites, sites[1]])
    assert.equal(byName('网页广播消息').props.value, '每个网页最多处理一次')
    assert.equal(byName('选中 网站 2 作为广播对象').props.checked, false)
    byText('DSH 会话').props.onClick()
    await settle()
    assert.equal(selectedPanel, 'multipane')
    assert.equal(byName('请外援工作台').props['data-comparison-run'], draftPair.id)
    assert.ok(byText('显示其他 1 个窗口'))
    assert.equal(byName('双格布局').props['aria-pressed'], true)
    assert.ok(byName('窗口 2'))

    await openFromSessionMenu(draftTask, 1)
    openLatestWindowResults()
    await settle()
    assert.ok(byText('返回对话'))
    byText('网页对话').props.onClick()
    await settle()
    assert.equal(byName('网页广播消息').props.value, '每个网页最多处理一次')
    assert.equal(byName('网页广播消息').props.readOnly, false)
    assert.ok(byText('已触发发送', 'span'))
    async function changeWebAddress(url) {
      byText('设置').props.onClick()
      render()
      change(byName('网站 2 网址'), url)
      render()
      byName('常用网站').props.onSubmit({ preventDefault() {} })
      await settle()
    }
    await changeWebAddress('https://example.com/chat')
    assert.equal(find(byName('网站 2'), node => node.children.includes('已填入，待手动发送')), undefined)
    assert.equal(byName('选中 网站 2 作为广播对象').props.checked, false)
    await changeWebAddress(sites[1])
    webDeliveries.set(sites[1], { status: 'filled' })
    change(byName('网页广播消息'), '编辑保留的草稿')
    render()
    assert.equal(byName('选中 网站 2 作为广播对象').props.checked, false)
    byText('清空草稿和状态').props.onClick()
    render()
    change(byName('网页广播消息'), '下一条发送给选中的网页')
    render()
    for (const site of [1, 3]) {
      byName(`选中 网站 ${site} 作为广播对象`).props.onChange({ currentTarget: { checked: false } })
    }
    render()
    byName('网页广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.deepEqual(webCalls, [...sites, sites[1], sites[1]])
    assert.ok(byText('已填入，待手动发送', 'span'))
    assert.equal(byName('网页广播消息').props.value, '')

    webDeliveries.set(sites[1], { status: 'unavailable', message: '未找到可用的聊天输入框' })
    change(byName('网页广播消息'), '网页没有接收时保留草稿')
    render()
    byName('网页广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(byName('网页广播消息').props.value, '网页没有接收时保留草稿')
    assert.equal(byName('网页广播消息').props.readOnly, false)

    const custom = 'https://example.com/chat'
    await changeWebAddress(custom)
    byText('清空草稿和状态').props.onClick()
    render()
    webDeliveries.set(custom, new Error('网页在填入时关闭'))
    change(byName('网页广播消息'), '保留这次发送的自定义网页草稿')
    render()
    for (const site of [1, 2]) {
      byName(`选中 网站 ${site} 作为广播对象`).props.onChange({ currentTarget: { checked: true } })
    }
    render()
    byName('网页广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.deepEqual(webCalls.slice(-2), [sites[0], custom])
    assert.ok(find(byName('网站 2'), node => node.children.includes('未确认填入')))
    assert.equal(byName('网页广播消息').props.value, '保留这次发送的自定义网页草稿')
    assert.equal(byName('选中 网站 1 作为广播对象').props.checked, false)
    assert.equal(byName('选中 网站 2 作为广播对象').props.checked, false)
    webDeliveries.set(custom, { status: 'filled' })
    const callsBeforeRetry = webCalls.length
    byName('选中 网站 2 作为广播对象').props.onChange({ currentTarget: { checked: true } })
    render()
    byName('网页广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.deepEqual(webCalls.slice(callsBeforeRetry), [custom])
    assert.equal(byName('网页广播消息').props.value, '')
    assert.ok(find(byName('网站 2'), node => node.children.includes('已填入，待手动发送')))
    assert.equal(byName('选中 网站 1 作为广播对象').props.checked, true)

    byText('设置').props.onClick()
    render()
    const baseline = storage.get('dsh-multipane.web-chat')
    change(byName('网站 1 名称'), '改名但未保存')
    render()
    byName('关闭设置').props.onClick()
    render()
    assert.equal(byName('网站 1 名称').props.value, '改名但未保存')
    byText('继续编辑').props.onClick()
    render()
    find(screen, node => node.type === 'dialog').props.onCancel({ preventDefault() {} })
    render()
    byText('放弃修改').props.onClick()
    render()
    assert.equal(byName('网页对话设置'), undefined)
    assert.equal(storage.get('dsh-multipane.web-chat'), baseline)

    byText('DSH 会话').props.onClick()
    await settle()
    assert.equal(selectedPanel, 'multipane')
    assert.equal(byName('请外援工作台').props['data-comparison-run'], draftTask.id)
    assert.ok(byText('返回对话'))

    const originalCommit = 'a'.repeat(40)
    const latestCommit = 'b'.repeat(40)
    const newLatestCommit = 'c'.repeat(40)
    const expansionDialog = () => byName('选择新窗口的 Git 起点')
    for (const choice of ['latest', 'original']) {
      const id = 'expand-' + choice
      const routes = draftPair.routes.map((route, index) => ({...route, sessionId: id + '-' + index}))
      const pair = saveProjectRun({...draftPair, id, sourceSessionId: id, baseCommit: originalCommit,
        routes, ...(choice === 'original' ? {selection: {routeId: routes[1].id, sessionId: routes[1].sessionId}} : {})})
      savedGroups.push(groupFor(pair, true))
      expansionGit.set(id, {originalCommit, latestCommit, branch: 'main', dirty: true})
      const writes = () => requests.filter(({method, payload}) => method === 'comparison.workbench.resize' && payload.runId === id)
      const previews = () => requests.filter(({method, payload}) =>
        method === 'comparison.workbench.resize.preview' && payload.runId === id)
      await openFromSessionMenu(pair)
      byName('六格布局').props.onClick()
      await settle()
      assert.deepEqual(previews().at(-1).payload, {runId: id, layout: 'hexa', windowIds: ['a', 'b']})
      assert.ok(expansionDialog())
      assert.equal(byName('从主线最新提交开始').props.checked, true)
      assert.equal(byName('从组合原起点开始').props.checked, false)
      assert.equal(writes().length, 0)
      if (choice === 'latest') {
        buttonIn(expansionDialog(), '取消').props.onClick()
        await settle()
        assert.equal(expansionDialog(), undefined)
        assert.equal(writes().length, 0)
        assert.equal(byName('双格布局').props['aria-pressed'], true)
        assert.equal(projectRuns.get(id), pair)

        expansionGit.set(id, {...expansionGit.get(id), latestCommit: originalCommit})
        expansionHeadBeforeApply = latestCommit
        byName('六格布局').props.onClick()
        await settle()
        assert.deepEqual(writes().at(-1).payload.base, {choice, commit: originalCommit})
        assert.equal(writes().length, 1)
        assert.equal(projectRuns.get(id), pair)
        assert.ok(expansionDialog())
        assert.equal(byName('从主线最新提交开始').props.checked, true)

        expansionGit.set(id, {...expansionGit.get(id), latestCommit: newLatestCommit})
        buttonIn(expansionDialog(), '确认扩容').props.onClick()
        await settle()
        assert.deepEqual(writes().at(-1).payload.base, {choice, commit: latestCommit})
        assert.equal(projectRuns.get(id), pair)
        buttonIn(expansionDialog(), '重新核对起点').props.onClick()
        await settle()
        assert.equal(writes().length, 2)
        assert.equal(byName('从主线最新提交开始').props.checked, true)
      } else {
        byName('从组合原起点开始').props.onChange({currentTarget: {checked: true}})
        await settle()
        assert.equal(byName('从组合原起点开始').props.checked, true)
      }
      let finishExpansion
      const beforeExpansion = requests.length
      if (choice === 'original') expansionReadGate = { runId: id, promise: new Promise(resolve => { finishExpansion = resolve }) }
      buttonIn(expansionDialog(), '确认扩容').props.onClick()
      await settle()
      assert.deepEqual(writes().at(-1).payload,
        {runId: id, layout: 'hexa', windowIds: ['a', 'b'], removeIds: [],
          base: {choice, commit: choice === 'latest' ? newLatestCommit : originalCommit}})
      assert.equal(expansionDialog(), undefined)
      assert.equal(byName('六格布局').props['aria-pressed'], true)
      assert.deepEqual(projectRuns.get(id).routes.slice(0, 2), pair.routes)
      assert.equal(projectRuns.get(id).routes.length, 6)
      if (choice === 'original') {
        assert.equal(byName('选中 窗口 3 作为广播对象').props.disabled, true)
        assert.ok(find(byName('窗口 3'), node => node.props?.role === 'status' && node.children.includes('准备窗口…')))
        const readiness = requests.slice(beforeExpansion).filter(({ method, payload }) => method === 'comparison.get' && payload.runId === id)
        assert.equal(readiness.length, 1, 'expansion queues exactly one immediate readiness check in addition to normal polling')
        assert.equal(readiness[0].payload.includePreparationProgress, true)
        const expanded = projectRuns.get(id)
        const readyWindow = route => ({...route, phase: 'idle', cwd: expanded.sourceCwd + '/' + route.id})
        const updatedAt = new Date(time).toISOString()
        saveProjectRun({...expanded, updatedAt, routes: expanded.routes.map(route => route.id === 'added-3' ? readyWindow(route) : route)})
        finishExpansion()
        expansionReadGate = undefined
        await settle()
        assert.ok(find(byName('窗口 3'), node => node.props?.['data-multipane-native-conversation'] === 'added-session-3'))
        assert.ok(find(byName('窗口 4'), node => node.props?.role === 'status' && node.children.includes('准备窗口…')))
        assert.equal(workbenchPollPeriod(), 300)
        change(byName('广播消息'), '等窗口准备好再发送')
        await settle()
        const blockedSend = find(byName('广播输入框'), node => node.props?.title === '窗口准备完成后可以广播')
        assert.equal(blockedSend.props.disabled, true)
        const beforeSend = requests.filter(request => request.method === 'comparison.followup.reserve').length
        byName('广播输入框').props.onSubmit({preventDefault() {}})
        await settle()
        assert.equal(requests.filter(request => request.method === 'comparison.followup.reserve').length, beforeSend)
        const partial = projectRuns.get(id)
        saveProjectRun({...partial, phase: 'ready', routes: partial.routes.map(route => route.phase === 'pending' ? readyWindow(route) : route)})
        await pollWorkbench()
        await settle()
        assert.equal(byName('广播消息').props.value, '等窗口准备好再发送')
        assert.equal(workbenchPollPeriod(), 10000)
        assert.equal(byName('广播给 窗口 1').props.checked, false)
        for (const index of [2, 3, 4, 5, 6]) assert.equal(byName(`广播给 窗口 ${index}`).props.checked, true)
      }
    }

    const preparing = saveProjectRun({...draftPair, id: 'cancel-preparing-ui', sourceSessionId: 'cancel-preparing-ui',
      phase: 'preparing', question: '', routes: draftPair.routes.map((route, index) => ({...route, sessionId: `cancel-preparing-${index}`,
        dispatches: [], result: undefined, phase: index ? 'pending' : 'idle', cwd: index ? undefined : route.cwd}))})
    savedGroups.push(groupFor(preparing, false))
    await openFromSessionMenu(preparing)
    change(byName('广播消息'), '保留准备中的草稿')
    await settle()
    byText('取消准备').props.onClick()
    await settle()
    assert.deepEqual(requests.findLast(request => request.method === 'comparison.cancel').payload,
      {runId: preparing.id, preparationOnly: true})
    assert.ok(byText('正在取消准备…', 'span'))
    assert.equal(byText('取消准备'), undefined)
    assert.equal(byName('广播消息').props.value, '保留准备中的草稿')
    byName('关闭工作台').props.onClick()
    await settle()
    byText('保留草稿并关闭').props.onClick()
    await settle()
    assert.deepEqual(requests.findLast(request => request.method === 'comparison.workbench.close').payload,
      {runId: preparing.id, sessionIds: preparing.routes.map(route => route.sessionId), keep: true})
    assert.equal(selectedPanel, null)
    await openFromSessionMenu(preparing)
    assert.equal(byName('广播消息').props.value, '保留准备中的草稿')
    const stillPreparing = projectRuns.get(preparing.id)
    saveProjectRun({ ...stillPreparing, phase: 'ready', preparationCancelRequested: undefined,
      routes: stillPreparing.routes.map(route => route.cwd ? route : { ...route, phase: 'cancelled' }) })
    await pollWorkbench()
    await settle()
    assert.ok(find(byName('窗口 2'), node => node.props.role === 'status' && node.children.includes('此窗口的准备已取消。')))
    const retryPreparation = byName('重试 窗口 2')
    assert.equal(retryPreparation.props.disabled, false)
    retryPreparation.props.onClick()
    await settle()
    assert.ok(find(byName('窗口 2'), node => node.props['data-multipane-native-conversation'] === 'cancel-preparing-1'))
    const prepared = projectRuns.get(preparing.id)
    saveProjectRun({ ...prepared, routes: prepared.routes.map((route, index) => index
      ? { ...route, phase: 'failed', error: '原生会话发送失败。' } : route) })
    await pollWorkbench()
    await settle()
    assert.equal(byName('重试 窗口 2'), undefined, 'native windows with a working directory use their own composer to retry')
    const interruptedArchive = projectRuns.get(preparing.id)
    saveProjectRun({ ...interruptedArchive, workbenchArchiveRollback: [interruptedArchive.routes[1].sessionId] })
    await pollWorkbench()
    await settle()
    assert.ok(byText('部分窗口的归档状态尚未恢复，暂时只能查看对话。', 'span'))
    assert.ok(find(byName('窗口 2'), node => node.props['data-multipane-history-only'] === true))
    byText('重试恢复归档状态').props.onClick()
    await settle()
    assert.equal(byText('重试恢复归档状态'), undefined)
    assert.equal(find(byName('窗口 2'), node => node.props['data-multipane-history-only'] === true), undefined)

    const detachable = saveProjectRun({...draftPair, id: 'detach-cleanup-ui', sourceSessionId: 'detach-cleanup-ui',
      baseCommit: 'abcdef012345', routes: draftPair.routes.map(route => ({ ...route,
        repoRoot: route.cwd, sessionId: `detach-cleanup-${route.id}`, branch: `codex/${route.id}` }))})
    savedGroups.push(groupFor(detachable, true))
    await openFromSessionMenu(detachable)
    const requestSecondRemoval = () => {
      const pane = byName('窗口 2')
      find(pane, node => node.props['aria-label'] === '移出此窗口 · 窗口 2').props.onClick()
    }
    const removalDialog = () => byName('移出「窗口 2」')
    const removeSecond = async () => {
      requestSecondRemoval()
      await settle()
      assert.ok(removalDialog())
      assert.ok(byText('没有发现未提交的改动。', 'p'))
      assert.equal(byName('永久删除 窗口 2 的工作树').props.checked, false)
    }
    const runDeleteCount = () => requests.filter(({method}) => method === 'comparison.cleanup.delete').length
    const priorDeletes = runDeleteCount()
    const singleResizes = () => requests.filter(({method, payload}) =>
      method === 'comparison.workbench.resize' && payload.runId === detachable.id && payload.layout === 'single')
    const singleDialog = () => byName('切换到单格布局')
    byName('单窗口布局').props.onClick()
    await settle()
    assert.ok(singleDialog())
    assert.ok(byName('窗口 1') && byName('窗口 2'))
    assert.equal(buttonIn(singleDialog(), '移出 1 个并切换').props.disabled, true)
    byName('移出 窗口 2').props.onChange({ currentTarget: { checked: true } })
    await settle()
    assert.equal(byName('永久删除 窗口 2 的工作树').props.checked, false)
    buttonIn(singleDialog(), '取消').props.onClick()
    await settle()
    assert.equal(singleDialog(), undefined)
    assert.equal(singleResizes().length, 0)
    assert.ok(byName('窗口 1') && byName('窗口 2'))

    byName('窗口 1').props.onPointerDownCapture()
    render()
    byName('单窗口布局').props.onClick()
    await settle()
    byName('移出 窗口 1').props.onChange({ currentTarget: { checked: true } })
    await settle()
    buttonIn(singleDialog(), '移出 1 个并切换').props.onClick()
    await settle()
    assert.deepEqual(singleResizes().map(({payload}) => payload), [{
      runId: detachable.id, layout: 'single', windowIds: ['a', 'b'], removeIds: ['a'],
    }])
    assert.equal(byName('单窗口布局').props['aria-pressed'], true)
    assert.equal(byText('显示其他 1 个窗口'), undefined)
    assert.equal(storage.get('dsh-multipane:last-layout:' + detachable.sourceCwd), 'single')
    assert.equal(byName('最大化窗口 · 窗口 2'), undefined)
    assert.equal(byName('还原窗口 · 窗口 2'), undefined)
    assert.equal(byName('窗口 1'), undefined)
    assert.ok(byName('窗口 2'))
    assert.equal(focusedPane, '窗口 2')
    assert.equal(runDeleteCount(), priorDeletes)
    byName('加回 窗口 1').props.onClick()
    await settle()
    assert.equal(byName('双格布局').props['aria-pressed'], true)
    assert.ok(byName('窗口 1') && byName('窗口 2'))
    assert.equal(projectRuns.get(detachable.id).routes[0].sessionId, detachable.routes[0].sessionId)
    let releasePaneWorktreePreview
    paneWorktreePreviewGate = new Promise(resolve => { releasePaneWorktreePreview = resolve })
    blockPaneWorktreeDelete = true
    requestSecondRemoval()
    await settle()
    assert.deepEqual(requests.findLast(({method}) => method === 'comparison.cleanup.delete.preview').payload,
      { runId: detachable.id, routeIds: ['b'] })
    assert.ok(removalDialog())
    assert.ok(byText('正在核对工作树…', 'p'))
    assert.ok(buttonIn(removalDialog(), '移出窗口').props.disabled)
    releasePaneWorktreePreview()
    paneWorktreePreviewGate = undefined
    await settle()
    assert.ok(byText('工作树有未提交改动或本地文件，会保留。', 'p'))
    assert.equal(byName('永久删除 窗口 2 的工作树'), undefined)
    assert.equal(buttonIn(removalDialog(), '移出窗口').props.disabled, false)
    buttonIn(removalDialog(), '取消').props.onClick()
    await settle()
    assert.equal(removalDialog(), undefined)
    assert.equal(projectRuns.get(detachable.id).routes[1].detachedAt, undefined)
    assert.equal(runDeleteCount(), priorDeletes)
    blockPaneWorktreeDelete = false

    await removeSecond()
    byText('移出窗口').props.onClick()
    await settle()
    assert.equal(runDeleteCount(), priorDeletes)
    const headerLeading = find(byName('请外援工作台'), node => node.props.className === 'dsh-multipane__header-leading')
    const projectIndex = headerLeading.children.findIndex(node => find(node, child => child.props['aria-label'] === '项目'))
    const detachedIndex = headerLeading.children.findIndex(node => find(node, child => child.props['aria-label'] === '已移出的会话'))
    assert.ok(projectIndex >= 0)
    assert.equal(detachedIndex, projectIndex + 1)
    const [, detachedPopover] = headerLeading.children[detachedIndex].children
    assert.ok(detachedPopover.props.className.split(' ').includes('dsh-multipane__popover'))
    assert.ok(find(detachedPopover, node => node.type === 'p' && node.children.includes('移出的窗口退出广播，运行中的会话会继续。')))
    assert.ok(find(detachedPopover, node => node.props['aria-label'] === '加回 窗口 2'))
    byName('加回 窗口 2').props.onClick()
    await settle()
    assert.equal(projectRuns.get(detachable.id).routes[1].sessionId, detachable.routes[1].sessionId)
    await removeSecond()
    byText('移出窗口').props.onClick()
    await settle()
    byText('管理工作树…').props.onClick()
    await settle()
    assert.equal(byName('选择删除 窗口 2').props.checked, false)
    byName('选择删除 窗口 2').props.onChange({currentTarget: {checked: true}})
    await settle()
    byText('永久删除 1 棵工作树 · 128 B').props.onClick()
    await settle()
    assert.ok(byName('加回 窗口 2'))
    assert.equal(byName('恢复 窗口 2 的目录'), undefined)
    assert.ok(projectRuns.get(detachable.id).routes[1].releasedWorktree)
    assert.equal(projectRuns.get(detachable.id).routes[1].purgedAt, undefined)
    assert.equal(projectRuns.get(detachable.id).routes[1].quarantinePath, undefined)
    byText('关闭清理预览').props.onClick()
    await settle()
    assert.ok(byName('已移出的会话'))
    saveProjectRun(detachable)
    await openFromSessionMenu(detachable)
    await removeSecond()
    byText('移出窗口').props.onClick()
    await settle()
    const [currentTree, detachedTree] = detachable.routes
    const targetedWorktreeOptions = {git: true, projectWorktree: detachable.sourceCwd,
      branches: [currentTree.branch, detachedTree.branch, 'independent-branch'], worktrees: [
      {path: detachable.sourceCwd, branch: 'main', cleanupId: 'never-project'},
      {path: currentTree.cwd, branch: currentTree.branch, cleanupId: 'never-current'},
      {path: detachedTree.cwd, branch: detachedTree.branch, cleanupId: 'project-b'},
      {path: '/borrowed', branch: 'feature/borrowed'},
      {path: '/busy', branch: 'feature/busy', cleanupId: 'never-busy', inUse: '其他窗口'},
    ]}
    worktreeOptions = targetedWorktreeOptions
    const chooser = async () => {
      if (!byName('窗口 1 的工作树详情')) {
        byName('窗口 1 的工作树').props.onClick()
        await settle()
      }
      assert.equal(byName('删除工作树目录 main'), undefined)
      assert.equal(byName('删除工作树目录 ' + currentTree.branch), undefined)
      assert.equal(byName('删除工作树目录 feature/borrowed'), undefined)
      assert.equal(byName('删除工作树目录 feature/busy'), undefined)
      let releasePreview
      targetedWorktreePreviewGate = new Promise(resolve => { releasePreview = resolve })
      const deleteTree = byName('删除工作树目录 ' + detachedTree.branch)
      assert.equal(deleteTree.props.title, '删除工作树目录 ' + detachedTree.branch)
      deleteTree.props.onClick()
      await settle()
      assert.ok(byName('窗口 1 的工作树详情'))
      assert.ok(byText('正在检查工作树…', 'p'))
      assert.equal(byName('删除工作树目录'), undefined)
      assert.equal(byName('删除工作树目录 ' + detachedTree.branch).props.disabled, true)
      releasePreview()
      targetedWorktreePreviewGate = undefined
      await settle()
      assert.deepEqual(requests.filter(({method}) => method === 'comparison.cleanup.project.delete.preview').at(-1).payload,
        {cwd: detachable.sourceCwd, id: 'project-b'})
      assert.equal(byName('窗口 1 的工作树详情'), undefined)
      assert.ok(byName('删除工作树目录'))
    }
    const projectDeletes = () => requests.filter(({method}) => method === 'comparison.cleanup.project.delete').length
    const deleteCount = projectDeletes()
    const selections = requests.filter(({method}) => method === 'comparison.worktree.set').length
    blockTargetedWorktreeDelete = true
    await chooser()
    assert.ok(byText('工作树有未提交改动，会保留。', 'span'))
    assert.equal(byText('永久删除工作树目录'), undefined)
    assert.equal(byName('同时删除本地分支'), undefined)
    buttonIn(byName('清理预览'), '取消').props.onClick()
    await settle()
    assert.ok(byName('窗口 1 的工作树详情'))
    assert.ok(byName('删除工作树目录 ' + detachedTree.branch))
    blockTargetedWorktreeDelete = false
    await chooser()
    assert.ok(byText('永久删除工作树目录'))
    assert.equal(byName('同时删除本地分支'), undefined)
    buttonIn(byName('清理预览'), '取消').props.onClick()
    await settle()
    targetedWorktreeBranchEligible = true
    await chooser()
    assert.ok(byText('永久删除工作树目录'))
    assert.ok(byText(detachedTree.branch, 'code'))
    assert.equal(projectDeletes(), deleteCount)
    assert.equal(byName('同时删除本地分支').props.checked, false)
    byName('同时删除本地分支').props.onChange({currentTarget: {checked: true}})
    await settle()
    assert.ok(byText('永久删除目录及分支'))
    assert.ok(byText('将先永久删除工作树目录，成功后再删除本地分支。聊天记录和原项目会保留。', 'p'))
    buttonIn(byName('清理预览'), '取消').props.onClick()
    await settle()
    assert.equal(projectDeletes(), deleteCount)
    assert.ok(byName('窗口 1 的工作树详情'))
    await chooser()
    assert.equal(byName('同时删除本地分支').props.checked, false, 'branch opt-in resets when reopening')
    byText('永久删除工作树目录').props.onClick()
    await settle()
    assert.equal(projectDeletes(), deleteCount + 1)
    assert.equal(requests.filter(({method}) => method === 'comparison.cleanup.project.delete').at(-1).payload.skipProjectPreview, true)
    assert.deepEqual(requests.filter(({method}) => method === 'comparison.cleanup.project.delete').at(-1).payload.items,
      [{id: 'project-b', fingerprint: 'project-fingerprint-b'}])
    assert.equal(requests.filter(({method}) => method === 'comparison.worktree.set').length, selections)
    assert.equal(byName('清理预览'), undefined)
    assert.ok(byName('窗口 1 的工作树详情'))
    assert.equal(byName('删除工作树目录 ' + detachedTree.branch), undefined)
    const deletionNotice = `已永久删除 1 棵工作树。已保留分支 ${detachedTree.branch}。`
    assert.ok(byText(deletionNotice, 'p'))
    assert.ok(projectRuns.get(detachable.id).routes[1].releasedWorktree)
    assert.equal(projectRuns.get(detachable.id).routes[1].purgedAt, undefined)
    advanceTime(3999)
    await settle()
    assert.ok(byText(deletionNotice, 'p'))
    advanceTime(1)
    await settle()
    assert.equal(byText(deletionNotice, 'p'), undefined)
    assert.ok(byName('窗口 1 的工作树详情'))
    worktreeOptions = undefined

    saveProjectRun(detachable)
    await openFromSessionMenu(detachable)
    await removeSecond()
    byText('移出窗口').props.onClick()
    await settle()
    worktreeOptions = targetedWorktreeOptions
    await chooser()
    assert.equal(byName('同时删除本地分支').props.checked, false)
    byName('同时删除本地分支').props.onChange({currentTarget: {checked: true}})
    await settle()
    rejectTargetedBranchDelete = true
    byText('永久删除目录及分支').props.onClick()
    await settle()
    assert.ok(byText('本地分支状态已变化。', 'span'))
    assert.equal(byName('同时删除本地分支').props.checked, false, 'branch opt-in resets after re-preview')
    byName('同时删除本地分支').props.onChange({currentTarget: {checked: true}})
    await settle()
    let reloadWorktreeOptions
    worktreeOptionsGate = new Promise(resolve => { reloadWorktreeOptions = resolve })
    byText('永久删除目录及分支').props.onClick()
    await settle()
    assert.equal(projectDeletes(), deleteCount + 3)
    assert.deepEqual(requests.filter(({method}) => method === 'comparison.cleanup.project.delete').at(-1).payload.items,
      [{id: 'project-b', fingerprint: 'project-fingerprint-b', deleteBranch: true, branchFingerprint: 'branch-fingerprint-b'}])
    assert.equal(byName('清理预览'), undefined)
    assert.ok(byName('窗口 1 的工作树详情'))
    assert.ok(byText('读取工作树…', 'p'))
    assert.equal(byName('在当前目录切换 Git 分支'), undefined, 'the reopened menu waits for fresh Git options')
    assert.ok(byText(`已永久删除 1 棵工作树。已删除本地分支 ${detachedTree.branch}。`, 'p'))
    reloadWorktreeOptions()
    worktreeOptionsGate = undefined
    await settle()
    const branchGroup = byName('在当前目录切换 Git 分支')
    assert.ok(find(branchGroup, node => node.props.key === 'independent-branch'))
    assert.equal(find(branchGroup, node => node.props.key === detachedTree.branch), undefined, 'the fresh list excludes the deleted branch')
    worktreeOptions = undefined
    targetedWorktreeBranchEligible = false

    saveProjectRun(detachable)
    await openFromSessionMenu(detachable)
    await removeSecond()
    byName('永久删除 窗口 2 的工作树').props.onChange({ currentTarget: {checked: true} })
    await settle()
    byText('移出并永久删除工作树').props.onClick()
    await settle()
    assert.ok(projectRuns.get(detachable.id).routes[1].releasedWorktree)
    assert.equal(projectRuns.get(detachable.id).routes[1].purgedAt, undefined)
    assert.equal(projectRuns.get(detachable.id).routes[1].quarantinePath, undefined)
    assert.ok(byName('打开 窗口 2'))
    byName('加回 窗口 2').props.onClick()
    await settle()
    assert.equal(projectRuns.get(detachable.id).routes[1].sessionId, detachedTree.sessionId)
    assert.ok(find(byName('窗口 2'), node => node.props['data-multipane-history-only'] === true))
    assert.ok(byText('工作树已清理。重建后可继续原对话。', 'span'))
    assert.ok(byName('重建工作树 · 窗口 2'))
    const releasedPair = projectRuns.get(detachable.id)
    saveProjectRun({ ...releasedPair, routes: releasedPair.routes.map((route, index) => index
      ? { ...route, phase: 'completed', result: latest } : route) })
    await pollWorkbench()
    await settle()
    assert.ok(byName('采纳 · 窗口 2'), 'a released window with a result can still offer adoption in its header')
    assert.equal(byName('重建工作树 · 窗口 2'), undefined)
    assert.ok(byName('重建并继续 · 窗口 2'), 'the composer recovery stays visible independently of the header decision')
    assert.equal(requests.filter(({method}) => method === 'comparison.worktree.resume').length, 0)
    failWorktreeResume = true
    byName('重建并继续 · 窗口 2').props.onClick()
    await settle()
    assert.ok(projectRuns.get(detachable.id).routes[1].releasedWorktree)
    assert.ok(find(byName('窗口 2'), node => node.props.role === 'alert' && node.children.includes('原工作树路径已被占用。')))
    assert.equal(byName('重建并继续 · 窗口 2').props.disabled, false)
    failWorktreeResume = false
    focusedComposer = undefined
    hiddenComposerPane = '窗口 2'
    byName('重建并继续 · 窗口 2').props.onClick()
    await settle()
    assert.equal(projectRuns.get(detachable.id).routes[1].releasedWorktree, undefined)
    assert.equal(projectRuns.get(detachable.id).routes[1].sessionId, detachedTree.sessionId)
    assert.equal(byName('重建并继续 · 窗口 2'), undefined)
    const resumedConversation = find(byName('窗口 2'), node => node.props['data-multipane-native-conversation'] === detachedTree.sessionId)
    assert.equal(resumedConversation.props['data-multipane-history-only'], undefined)
    assert.ok(find(resumedConversation, node => node.props['data-composer-input']))
    assert.equal(requests.filter(({method}) => method === 'comparison.worktree.resume').length, 2)
    assert.equal(focusedComposer, undefined, 'focus waits for a composer that is no longer hidden')
    assert.deepEqual([...composerObserver.options.attributeFilter], ['data-multipane-history-only'])
    hiddenComposerPane = undefined
    composerObserver.callback()
    await settle()
    assert.equal(focusedComposer, '窗口 2')
    const totalOpens = requests.filter(({method}) => method === 'comparison.standalone.open').length
    await removeSecond()
    byText('移出窗口').props.onClick()
    await settle()
    failProjectCleanupPreview = true
    projectMenu.resolve({path: detachable.sourceCwd}).find(action => action.id === 'cleanup').run()
    await settle()
    assert.ok(byName('清理工作树'))
    const retryProjectPreview = buttonIn(byName('清理预览'), '重新核对')
    assert.equal(retryProjectPreview.props.disabled, false)
    retryProjectPreview.props.onClick()
    await settle()
    assert.equal(buttonIn(byName('清理预览'), '重新核对'), undefined)
    assert.equal(requests.filter(({method}) => method === 'comparison.standalone.open').length, totalOpens,
      'opening a project cleanup preview never creates a workbench')
    byName('选择删除 窗口 2').props.onChange({currentTarget: {checked: true}})
    await settle()
    byText('永久删除 1 棵工作树 · 128 B').props.onClick()
    render()
    assert.ok(byText('正在删除…').props.disabled, 'project cleanup acknowledges deletion before the host responds')
    await settle()
    assert.ok(projectRuns.get(detachable.id).routes[1].releasedWorktree)
    byText('关闭清理预览').props.onClick()
    await settle()

  } finally {
    layout.selectPanel(null)
    render()
    disposers.reverse().forEach((dispose) => dispose())
  }
}

test('ending a comparison reviews queued windows and requires opt-in and fresh confirmation for worktree cleanup', () =>
  exerciseComparisonClient({ endOnly: true }))

test('confirmed end and cleanup finish after leaving the workbench', () =>
  exerciseComparisonClient({ endOnly: 'navigate-away' }))

test('dragging the blank pane header saves window order without remounting the conversations', () =>
  exerciseComparisonClient({ orderOnly: true }))

test('a legacy task with one candidate keeps its mainline and can still bring back text or code and adopt', () =>
  exerciseComparisonClient({ legacyTaskOnly: true }))

test('workbench links use the native sidebar from either window without remounting conversations', () =>
  exerciseComparisonClient({ nativeSidebarOnly: true }))

test('single-window merge preserves selection until receipt continuation is explicitly requested', () =>
  exerciseComparisonClient({ mergeOnly: true }))

test('the empty batch merge explains each idle worktree and rechecks after committing selected files', () =>
  exerciseComparisonClient({ mergeEmptyOnly: true }))

test('a current result card can merge and continue without adopting during preview or acting on a historical result', () =>
  exerciseComparisonClient({ decisionOnly: true }))

test('Pi can opt in to continuation after merging one window with its own worktree policy', () =>
  exerciseComparisonClient({ piMergeOnly: true }))

test('bulk integration requests receipt-scoped worktree cleanup only after an opted-in successful merge', () =>
  exerciseComparisonClient({ mergeCleanupOnly: true }))

test('maximizing is view-only; multi-round adoption requires a newer reply and preserves each window checkout', () =>
  exerciseComparisonClient({ paneActionsOnly: true }))

test('navigating away from round preparation cancels its slow progress read and ignores stale replies', () =>
  exerciseComparisonClient({ roundProgressOnly: 'navigation' }))

test('loss of contact during round preparation releases the client and lets the user resume from confirmed progress', () =>
  exerciseComparisonClient({ roundProgressOnly: 'disconnect' }))

test('the multi-window view sends only to a ready recipient and shows prior work still running', () =>
  exerciseComparisonClient({ roundProgressOnly: 'subset' }))

test('adoption can opt in to merging and continuing on mainline, while an already included window can still continue from its menu', () =>
  exerciseComparisonClient({ mainlineContinuationOnly: true }))

test('adoption can clean worktrees independently of merging and bulk selection preserves local branches', () =>
  exerciseComparisonClient({ adoptionCleanupOnly: true }))

test('adoption shows dirty and conflicting files and rechecks Git without changing cleanup choices', () =>
  exerciseComparisonClient({ adoptionConflictOnly: true }))

test('reopening adoption cleanup rechecks and retries only the unfinished local branch', () =>
  exerciseComparisonClient({ adoptionRecoveryOnly: true }))

test('mainline merge previews other worktrees and cleans only confirmed alternatives after applying', () =>
  exerciseComparisonClient({ alternativesCleanupOnly: true }))

test('sidebar presets reopen independently while task actions and notifications retain the real source', () =>
  exerciseComparisonClient())

test('history entries are deletable only when settled and not adopted', () => {
  const base = { phase: 'ready', dismissedAt: undefined, selectedRouteId: undefined }
  assert.equal(canForgetEntry(base), true)
  assert.equal(canForgetEntry({ ...base, phase: 'cancelled' }), true)
  assert.equal(canForgetEntry({ ...base, dismissedAt: '2025-01-01T00:00:00Z' }), true)
  assert.equal(canForgetEntry({ ...base, selectedRouteId: 'a' }), false)
  assert.equal(canForgetEntry({ ...base, canForget: false }), false)
  assert.equal(canForgetEntry({ ...base, phase: 'running' }), false)
  assert.equal(canForgetEntry({ ...base, phase: 'preparing' }), false)
})

test('change matrix distinguishes known changes, missing evidence and untouched files', () => {
  const diff = { files: ['notes.md', 'photo.png', 'large.txt'], stats: [
    { path: 'notes.md', added: 1, removed: 1 }, { path: 'photo.png', binary: true },
  ] }
  assert.equal(roundChangeCell(diff, 'notes.md'), '+1 −1')
  assert.equal(roundChangeCell(diff, 'photo.png'), '二进制')
  assert.equal(roundChangeCell(diff, 'large.txt'), '已改动')
  assert.equal(roundChangeCell(diff, 'absent'), '—')
  assert.equal(roundChangeCell({ ...diff, truncated: true }, 'absent'), '待核实')
  assert.equal(roundChangeCell(undefined, 'absent'), '待核实')
  assert.equal(roundChangeCell({ files: ['legacy.ts'], patch: '+old' }, 'legacy.ts'), '已改动')
})

test('nextStepHint names the single next action for each run state', () => {
  const route = (id, phase) => ({ id, sessionId: 's-' + id, title: '窗口 ' + id, phase, cwd: '/w/' + id, attempt: 1, dispatches: [] })
  const run = (overrides) => ({ phase: 'ready', routes: [], ...overrides })

  assert.equal(nextStepHint(run({ phase: 'waiting_layout' })).kind, 'confirm-layout')
  assert.equal(nextStepHint(run({ phase: 'waiting_source' })).kind, 'waiting')
  assert.equal(nextStepHint(run({ phase: 'preparing' })).kind, 'waiting')
  assert.equal(nextStepHint(run({ phase: 'needs_attention' })).kind, 'attention')
  assert.equal(nextStepHint(run({ dismissedAt: '2025-01-01T00:00:00Z' })).kind, 'dismissed')

  const running = nextStepHint(run({ routes: [route('a', 'running'), route('b', 'completed')] }))
  assert.equal(running.kind, 'running')
  assert.equal(running.count, 1)

  const choose = nextStepHint(run({ routes: [route('a', 'completed'), route('b', 'failed')] }))
  assert.equal(choose.kind, 'choose')
  assert.equal(choose.count, 1)
  assert.doesNotMatch(choose.text, /合并|合入/)
  const selected = run({ routes: [route('a', 'completed')], selection: { routeId: 'a', decisionId: 'd1' } })
  const receipt = { id: 'm1', routeId: 'a', decisionId: 'd1', status: 'applied' }
  assert.equal(nextStepHint(selected), undefined)
  assert.equal(nextStepHint(selected, { merge: true }).kind, 'merge')
  assert.equal(nextStepHint({ ...selected, merges: [receipt] }), undefined)
  assert.equal(nextStepHint({ ...selected, merges: [receipt] }, { cleanup: true }).kind, 'cleanup')
  // A merge that is still running or whose outcome is unknown must NOT be reported
  // as merged: that would invite the user to reclaim worktrees whose commits never landed.
  for (const merge of [{ ...receipt, status: 'applying' }, { ...receipt, status: 'uncertain' }, { ...receipt, decisionId: 'old' }]) {
    assert.equal(nextStepHint({ ...selected, merges: [merge] }, { merge: true, cleanup: true }).kind, 'merge')
  }
  const windows = run({ routes: [route('a', 'completed'), route('b', 'completed')] })
  assert.doesNotMatch(nextStepHint(windows).text, /合并|合入/)
  assert.match(nextStepHint(windows, { integration: true }).text, /预览合入/)
  const integrated = { ...windows, integrations: [{ sources: [{ routeId: 'a' }, { routeId: 'b' }] }] }
  assert.equal(nextStepHint(integrated, { integration: true }), undefined, 'a reopened integration shows its receipt rather than suggesting another merge')
})
test('nextStepHint ignores cleaned or detached windows and returns nothing when idle', () => {
  const route = (id, phase, extra) => ({ id, sessionId: 's-' + id, title: id, phase, cwd: '/w/' + id, attempt: 1, dispatches: [], ...extra })
  const done = nextStepHint({ phase: 'ready', routes: [
    route('a', 'completed', { cleanedAt: '2025-01-01T00:00:00Z' }),
    route('b', 'running', { detachedAt: '2025-01-01T00:00:00Z' }),
  ] })
  assert.equal(done, undefined)
})

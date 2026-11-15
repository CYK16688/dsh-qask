import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { test } from 'node:test'
import { comparisonRecipients, comparisonSections, comparisonWindowTitle, frozenVersions, matchComparisonAttachments, comparisonAttachmentManifest } from '../lib/comparison-client.js'
import { LAYOUT_PRESET_LIST } from '../lib/layout.js'
import { loadClient } from './client-smoke.mjs'

const date = '2026-11-10T12:00:00Z'
const first = { id: 'first', status: 'completed', createdAt: date, replies: ['Original reply'], tests: [], snapshotId: 'snapshot-first', endSeq: 5 }
const latest = { id: 'latest', status: 'completed', createdAt: date, replies: ['Latest reply'],
  tests: [{ command: 'npm test', output: 'PASS', status: 'passed', provenance: { standalone: true, exitCode: 0, turn: 2 } }], files: ['module.ts'],
  roundDiff: { source: 'dsh-turn', files: ['module.ts'], patch: '+ round addition' },
  patch: '+ addition', snapshotId: 'snapshot-latest', endSeq: 15 }
const implemented = { ...latest, id: 'implemented', snapshotId: 'snapshot-implemented', endSeq: 25 }
const teamResult = { ...implemented, id: 'team-result', replies: ['官方实施回复'] }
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

test('sidebar presets reopen independently while task actions and notifications retain the real source', async () => {
  const hooks = new Map()
  let component, cursor, dirty, visited, effects, screen, panelComponents
  let focusedPane, selectedPanel = null, activeSession = 'A'
  let command, projectMenu, projectRun, responseGate, notice, run = makeRun({ mainline, contextPartial: true, snapshotCapturedAt: date, snapshotId: 'baseline', routes: [
    routeA, { ...routeB, dispatches: [{ question: 'Compare this', phase: 'failed' }] },
  ] })
  let startResponseLost = true
  let previewBlocked = true
  let sourceBoundary = 32
  let sourceActive = true
  const standaloneRoutes = [routeA, routeB].map(({ error, ...route }) => ({ ...route, phase: 'idle', result: undefined,
    sessionId: 'standalone-' + route.id, cwd: '/standalone/' + route.id, dispatches: [] }))
  let standaloneRun = makeRun({ entry: 'standalone', id: 'standalone-run', taskId: 'standalone-run', sourceSessionId: 'standalone-run',
    sourceCwd: '/standalone', sourceAtSeq: -1, baseCommit: 'abcdef012345', question: '', routes: standaloneRoutes })
  const projectRuns = new Map()
  const reservedSubmissions = new Map()
  let loseBroadcastReservation = false
  const saveProjectRun = (run) => { projectRuns.set(run.id, run); return run }
  const modelDirectories = new Map()
  function directoryFor(sessionId) {
    if (!modelDirectories.has(sessionId)) {
      const model = () => [...projectRuns.values()].flatMap(({ routes }) => routes).find(route => route.sessionId === sessionId)?.model
      modelDirectories.set(sessionId, {
        projected: { getSnapshot: () => ({ next: model() ?? null }) },
        store: { getSnapshot: () => ({ current: model() ?? routeA.model }), subscribe: () => () => {} },
        sessions: { selectModel() { throw new Error('Layout windows must use their scoped selection') } },
      })
    }
    return modelDirectories.get(sessionId)
  }
  let openStandaloneResponse
  let firstStandaloneOpen = true
  let unifiedHost = false
  let savedGroups
  const gitStates = new Map()
  let mergePreview
  const openedSessions = []
  const reviewedResources = []
  let mountedSession
  let candidateDraft = '候选已有草稿'
  let loseSettingsResponse = true
  let worktreeOccupied = true
  let worktreeOptions
  const oldModel = { provider: 'provider', model: 'retired' }
  const obsoletePreset = { id: 'obsolete', name: '旧预设', mode: 'plan',
    slots: [{ title: '旧版检查', model: oldModel, instruction: '' }] }
  let standaloneSettings = { automatic: 'explicit', defaultPresetId: 'preset', presets: [{ id: 'preset', name: '双路线', mode: 'plan',
    testCommand: 'npm test', slots: standaloneRoutes.map(({ title, model, instruction }) => ({ title, model, instruction })) }, obsoletePreset],
    stopOthersOnSelect: false, startupBehavior: 'resume' }
  let standaloneHistoryAvailable = false
  let purgePending = false
  let taskHandoffUnconfirmed = false
  let taskCleanupBlocked = false
  let taskCleanupPartial = false
  let adoptionPreviewFailure = false
  let adoptionDeleteStale = false
  const storage = new Map([['dsh-multipane.hub-session-id', 'A']])
  const requests = []
  const retained = []
  const uploads = []
  let mainlineDraft = '已有草稿'
  let windowOneDraft = '窗口已有草稿'
  const intervals = new Map()
  const disposers = []
  const panelListeners = new Set()
  const sessionListeners = new Set()
  let time = Date.now()
  const layout = {
    panelInfo: {
      getSnapshot: () => ({ activePanelId: selectedPanel }),
      subscribe: (listener) => { panelListeners.add(listener); return () => panelListeners.delete(listener) },
    },
    selectPanel(id) { selectedPanel = id; panelListeners.forEach((listener) => listener()) },
  }
  const list = {
    getSnapshot: () => ({ current: activeSession, ids: ['A', 'B', 'C'],
      byId: { A: { title: 'Source A' }, B: { title: 'Source B' }, C: { title: 'Source C' } } }),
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
        querySelectorAll: () => [{ getAttribute: () => '停止生成', focus() { focusedPane = '停止 ' + node.props['aria-label'] } }],
        querySelector: (selector) => selector.includes('data-multipane-native-conversation')
          ? { focus() { focusedPane = node.props['aria-label'] } } : null,
      })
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
  function change(node, value) { node.props.onChange({ currentTarget: { value } }) }
  function render() {
    do {
      dirty = false
      effects = []
      visited = new Set()
      screen = panelComponents.has(selectedPanel) ? evaluate(React.createElement(panelComponents.get(selectedPanel), {
        useSessions: (select) => select(list.getSnapshot()),
        SessionProvider: ({ children }) => children[0],
        renderFactorySlot: () => React.createElement('textarea', { 'data-composer-input': true }),
      }), 'main') : null
      for (const [key, scope] of hooks) {
        if (visited.has(key)) continue
        for (const entry of scope) entry?.cleanup?.()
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
  const { panels } = await loadClient(React, {
    AbortController, crypto: webcrypto, AbortSignal, setTimeout, clearTimeout,
    Date: class extends Date { static now() { return time } },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
    setInterval: (fn, ms) => { const id = Symbol(); if (ms === 2000) intervals.set(id, fn); return id },
    clearInterval: (id) => intervals.delete(id),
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
            ...(unifiedHost ? { nativeWorkbench: true } : {}),
            git: gitStates.get(cwd),
          }
          break
        }
        case 'comparison.settings.get': value = standaloneSettings; break
        case 'comparison.settings.save':
          if (loseSettingsResponse) {
            loseSettingsResponse = false
            return { status: 400, text: async () => JSON.stringify({ ok: false, error: { code: 'bad-request', message: '设置暂未保存' } }) }
          }
          for (const { layout, index, model } of payload.layoutModelChanges) {
            const changed = (payload.settings.layoutModels ??= {})[layout] ??= []
            changed[index] = model
          }
          value = standaloneSettings = payload.settings
          break
        case 'comparison.projects': value = [{ path: '/another-project', name: '另一个项目' }]; break
        case 'comparison.standalone.open': {
          assert.ok(payload.clientRequestId)
          const preset = LAYOUT_PRESET_LIST.find(({ id }) => id === payload.layout)
          assert.ok(preset)
          if (firstStandaloneOpen) {
            firstStandaloneOpen = false
            await openStandaloneResponse
            // An existing run from before layout memory keeps its visual-only switches.
            value = standaloneRun
          } else {
            const id = payload.cwd === '/standalone' ? 'fresh-workbench' : `project-run-${projectRuns.size}`
            value = projectRun = saveProjectRun({ ...standaloneRun, id, layout: payload.layout, question: '', sourceCwd: payload.cwd, sourceAtSeq: -1,
              ...(unifiedHost ? { nativeWorkbench: true } : {}),
              chatOnly: payload.chatOnly,
              dismissedAt: undefined, routes: Array.from({ length: preset.count }, (_, index) => ({
                id: String.fromCharCode(97 + index), title: `窗口 ${index + 1}`, phase: 'idle', attempt: 1, dispatches: [],
                model: standaloneSettings.layoutModels?.[payload.layout]?.[index] ?? undefined,
                sessionId: id + '-' + index, cwd: payload.chatOnly ? payload.cwd : payload.cwd + '/tree-' + index,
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
          value = savedGroups.filter(group => !payload.cwd || group.sourceCwd === payload.cwd)
          break
        case 'comparison.workbench.rename':
          savedGroups = savedGroups.map(group => group.id === payload.runId ? { ...group, title: payload.title } : group)
          value = savedGroups.find(group => group.id === payload.runId)
          break
        case 'comparison.workbench.resize': {
          const current = projectRuns.get(payload.runId) ?? run
          const windows = current.routes.filter(route => !route.cleanedAt && !route.detachedAt)
          assert.deepEqual(payload.windowIds, windows.map(route => route.id))
          const count = {dual: 2, triple: 3, quad: 4, hexa: 6}[payload.layout]
          assert.equal(payload.removeIds.length, Math.max(0, windows.length - count))
          const added = Array.from({length: Math.max(0, count - windows.length)}, (_, offset) => {
            const index = current.routes.length + offset + 1
            return { id: `added-${index}`, title: `窗口 ${index}`, phase: 'idle', attempt: 1, dispatches: [],
              sessionId: `added-session-${index}`, cwd: current.sourceCwd + '/added-' + index }
          })
          value = { ...current, layout: payload.layout, routes: [...current.routes.map(route =>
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
          value = projectRuns.get(payload.runId) ?? (payload.runId === standaloneRun.id ? standaloneRun : run)
          break
        case 'comparison.mode':
          run = { ...run, routes: run.routes.map(route => route.id === payload.routeId ? { ...route, taskMode: payload.mode } : route) }
          value = run
          break
        case 'comparison.git.status': value = {}; break
        case 'comparison.git.inspect': value = gitStates.get(payload.cwd); break
        case 'comparison.git.initial.preview': {
          const git = gitStates.get(payload.cwd)
          assert.ok(git && git.status !== 'ready')
          value = { ...git, fingerprint: 'initial-files', files: [
            { path: 'app.js', selected: true }, { path: 'optional.txt', selected: true, staged: true },
          ] }
          break
        }
        case 'comparison.git.initial.commit': {
          assert.deepEqual(payload, { cwd: '/no-git-workbench', fingerprint: 'initial-files', paths: ['app.js'] })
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
          const current = projectRuns.get(payload.runId) ?? run
          const route = current.routes.find(route => route.id === payload.routeId)
          value = { kind: current.chatOnly ? 'text' : 'code', canApply: true, fingerprint: 'task-handoff',
            reply: route.result.replies.join('\n'), targetSessionId: current.sourceSessionId, targetCwd: current.sourceCwd,
            cleanup: { fingerprint: 'task-cleanup', items: current.routes.filter(candidate => candidate.id !== payload.routeId && candidate.id !== 'mainline').map(candidate => ({
              routeId: candidate.id, title: candidate.title, sessionId: candidate.sessionId, path: candidate.cwd,
              canRemove: !taskCleanupBlocked, ...(taskCleanupBlocked ? { reason: '窗口仍在执行，暂不能删除' } : {}),
              files: 3, bytes: 512, dirty: true, deleteWorktree: !current.chatOnly && !candidate.workspace,
              sessionRevisions: [{ sessionId: candidate.sessionId, title: candidate.title, revision: 'session-before' }],
            })) },
            ...(current.chatOnly ? {} : { application: { files: ['file.txt'], patch: '+chosen change', canApply: true } }) }
          break
        }
        case 'comparison.task.adoption.confirm': {
          const current = projectRuns.get(payload.runId) ?? run
          assert.equal(payload.fingerprint, 'task-handoff')
          if (taskHandoffUnconfirmed) {
            taskHandoffUnconfirmed = false
            value = { run: current, confirmed: false, sessionId: current.sourceSessionId, warning: '主线接收状态待确认' }
            break
          }
          const others = current.routes.filter(route => route.id !== payload.routeId && route.id !== 'mainline')
          const cleanup = payload.cleanupFingerprint ? { removed: taskCleanupPartial ? [] : others.map(route => route.id),
            kept: taskCleanupPartial ? others.map(route => ({ routeId: route.id, reason: '会话文件暂被占用' })) : [] } : undefined
          if (payload.cleanupFingerprint) assert.equal(payload.cleanupFingerprint, 'task-cleanup')
          taskCleanupPartial = false
          const updated = { ...current, selection: { routeId: 'mainline', sessionId: current.sourceSessionId },
            taskAdoption: { routeId: payload.routeId, resultId: payload.resultId, confirmedAt: date, fingerprint: 'task-handoff',
              kind: current.chatOnly ? 'text' : 'code', text: 'Selected reply', ...(cleanup ? { cleanup: {
                fingerprint: 'task-cleanup', items: current.taskAdoption?.cleanup?.items ?? others.map(candidate => ({
                  routeId: candidate.id, title: candidate.title, sessionId: candidate.sessionId, path: candidate.cwd, canRemove: true,
                  files: 3, bytes: 512, dirty: true, deleteWorktree: !current.chatOnly && !candidate.workspace,
                  sessionRevisions: [{ sessionId: candidate.sessionId, title: candidate.title, revision: 'session-before' }],
                })), removed: cleanup.removed, ...(cleanup.kept.length ? {} : { completedAt: date }),
              } } : {}) },
            routes: cleanup ? current.routes.filter(route => !cleanup.removed.includes(route.id)) : current.routes } 
          if (projectRuns.has(current.id)) saveProjectRun(updated)
          else run = updated
          value = { run: updated, confirmed: true, sessionId: current.sourceSessionId, cleanup }
          break
        }
        case 'comparison.task.adoption.cleanup.preview':
          value = { fingerprint: 'post-handoff-cleanup', items: [] }
          break
        case 'comparison.git.launch': {
          assert.deepEqual(payload, { runId: run.id, chatOnly: true })
          value = run = { ...run, gitSetupRequired: undefined, chatOnly: true, phase: 'ready' }
          break
        }
        case 'comparison.git.merge.preview':
          if (payload.runId === 'git-merge-task') {
            assert.deepEqual(payload, { runId: 'git-merge-task', ...(payload.targetBranch ? { targetBranch: 'main' } : {}) })
            value = mergePreview
            break
          }
          assert.deepEqual(payload, { runId: 'git-merge-run', ...(payload.targetBranch ? { targetBranch: 'release' } : {}) })
          value = { ...mergePreview, ...(payload.targetBranch ? { target: mergePreview.targets[1], canApply: true,
            reason: undefined, status: 'ready', fingerprint: 'merge-release' } : {}) }
          break
        case 'comparison.git.merge.apply':
          if (payload.runId === 'git-merge-task') {
            assert.deepEqual(payload, { runId: 'git-merge-task', targetBranch: 'main', fingerprint: 'merge-task-main' })
            value = { ...mergePreview, applied: true, canApply: false, status: 'already-merged' }
            break
          }
          assert.deepEqual(payload, { runId: 'git-merge-run', targetBranch: 'release', fingerprint: 'merge-release' })
          value = { ...mergePreview, target: mergePreview.targets[1], canApply: false, status: 'already-merged', reason: undefined }
          break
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
          value = worktreeOptions ?? { git: true, worktrees: [
            { path: '/standalone', branch: 'main' },
            { path: '/existing-feature', branch: 'feature/review' },
          ] }
          break
        case 'comparison.worktree.set': {
          assert.deepEqual(payload, { runId: standaloneRun.id, routeId: 'b',
            workspace: { mode: 'existing', path: '/existing-feature' } })
          if (worktreeOccupied) {
            worktreeOccupied = false
            return { status: 409, text: async () => JSON.stringify({ ok: false,
              error: { code: 'in-use', message: '该工作树仍被其他会话使用。' } }) }
          }
          value = standaloneRun = { ...standaloneRun, routes: standaloneRun.routes.map((route) =>
            route.id === 'b' ? { ...route, sessionId: 'standalone-b-worktree-2', cwd: '/existing-feature',
              branch: 'feature/review', workspace: payload.workspace } : route) }
          break
        }
        case 'comparison.dismiss':
          assert.equal(payload.runId, projectRun.id)
          value = projectRun = saveProjectRun({ ...projectRun, dismissedAt: date })
          break
        case 'comparison.cleanup.preview': {
          if (payload.runId === 'saved-pair') {
            const pair = projectRuns.get(payload.runId)
            assert.equal(pair.appliedResult?.routeId, 'b')
            value = { fingerprint: 'pair-cleanup-fingerprint', items: pair.routes.map(route => ({
              routeId: route.id, sessionId: route.sessionId, path: route.cwd,
              bytes: route.id === 'c' ? 1024 : 0, files: route.id === 'c' ? 1 : 0, dirty: false, canRemove: route.id === 'c',
            })) }
            break
          }
          if (payload.runId === 'unified-task') {
            const other = run.routes[2]
            assert.equal(run.taskAdoption?.routeId, 'a')
            value = { fingerprint: 'native-cleanup-fingerprint', items: [
              { routeId: other.id, sessionId: other.sessionId, path: other.cwd, bytes: 1024, files: 1,
                dirty: false, canRemove: !other.cleanedAt, reason: other.cleanedAt ? '已回收' : undefined },
            ] }
            break
          }
          assert.deepEqual(payload, { runId: standaloneRun.id })
          const [a, b] = standaloneRun.routes
          value = { fingerprint: 'cleanup-fingerprint', items: [
            { routeId: a.id, sessionId: a.sessionId, path: a.cwd, bytes: 4096, files: 2, dirty: true,
              canRemove: !a.cleanedAt, reason: purgePending ? '永久删除尚未完成，只能继续删除；可从保存的结果另开。'
                : a.cleanedAt ? '已回收' : undefined,
              quarantinePath: a.quarantinePath, purgedAt: a.purgedAt, purgePending,
              fingerprint: a.cleanedAt ? purgePending ? 'remaining-fingerprint' : 'recycled-fingerprint' : undefined,
              canRestore: Boolean(a.quarantinePath && !a.purgedAt && !purgePending), canPurge: Boolean(a.quarantinePath && !a.purgedAt) },
            { routeId: b.id, sessionId: b.sessionId, path: b.cwd, bytes: 1024, files: 1, dirty: false,
              canRemove: false, reason: '路线仍在执行' },
          ] }
          break
        }
        case 'comparison.cleanup.apply':
          if (payload.runId === 'unified-task') {
            assert.equal(payload.fingerprint, 'native-cleanup-fingerprint')
            value = run = { ...run, routes: run.routes.map((route) => route.id === 'b'
              ? { ...route, cleanedAt: date, quarantinePath: '/recycle/native-b' } : route) }
            break
          }
          assert.deepEqual(payload, { runId: standaloneRun.id, fingerprint: 'cleanup-fingerprint' })
          value = standaloneRun = { ...standaloneRun, routes: [
            { ...standaloneRun.routes[0], cleanedAt: date, quarantinePath: '/recycle/a' }, standaloneRun.routes[1],
          ] }
          break
        case 'comparison.cleanup.restore':
        case 'comparison.cleanup.purge': {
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
          assert.equal(payload.routeId, 'b')
          if (run.routes[1].dispatches.at(-1)?.hasAttachments) return { status: 400,
            text: async () => JSON.stringify({ ok: false, error: { code: 'bad-state', message: '此追问有附件，请重新上传后发送。' } }) }
          value = run = { ...run, routes: [routeA, { ...routeB, phase: 'running' }] }
          break
        case 'comparison.selection.cleanup.preview': {
          const current = projectRuns.get(payload.runId) ?? run
          if (adoptionPreviewFailure) {
            adoptionPreviewFailure = false
            return { status: 503, text: async () => JSON.stringify({ ok: false, error: { code: 'unavailable', message: '暂时无法检查其他工作树' } }) }
          }
          assert.equal(current.nativeWorkbench, true)
          assert.equal(payload.routeId, 'a')
          const items = current.routes.filter(route => route.id !== payload.routeId).map(route => ({
            routeId: route.id, sessionId: route.sessionId, path: route.cwd, files: 1, bytes: 1024, dirty: false,
            canRemove: route.id !== 'mainline' && route.id !== 'c' && !route.cleanedAt && payload.runId !== 'adoption-protected',
            reason: route.id === 'mainline' ? '主线目录由用户保留。' : undefined,
          }))
          value = { fingerprint: `selection-cleanup-${payload.runId}`, items }
          break
        }
        case 'comparison.select':
          if (['adoption-chat', 'adoption-read-only', 'adoption-protected'].includes(payload.runId)) {
            assert.deepEqual(payload, { runId: payload.runId, routeId: 'a', resultId: 'latest' })
            const current = projectRuns.get(payload.runId)
            const selection = { routeId: 'a', sessionId: current.routes.find(route => route.id === 'a').sessionId, resultId: 'latest',
              selectedAt: date, decisionId: 'decision-' + current.id }
            value = { run: saveProjectRun({ ...current, selection }), sessionId: selection.sessionId }
            break
          }
          if (payload.runId.startsWith('adoption-delete')) {
            assert.deepEqual(payload, { runId: payload.runId, routeId: 'a', resultId: 'latest',
              ...(payload.cleanupFingerprint ? { cleanupFingerprint: `selection-cleanup-${payload.runId}` } : {}) })
            if (adoptionDeleteStale && payload.cleanupFingerprint) {
              adoptionDeleteStale = false
              return { status: 409, text: async () => JSON.stringify({ ok: false,
                error: { code: 'stale-preview', message: '其他工作树已变化，请重新核对删除范围。' } }) }
            }
            const current = projectRuns.get(payload.runId)
            const selected = current.routes[0]
            const deleting = Boolean(payload.cleanupFingerprint)
            const partial = payload.runId.endsWith('partial')
            value = { run: saveProjectRun({ ...current, selection: { routeId: selected.id, sessionId: selected.sessionId, resultId: payload.resultId },
              routes: current.routes.map(route => deleting && route.id === 'b' ? { ...route, cleanedAt: date, purgedAt: date } : route) }),
              sessionId: selected.sessionId, ...(deleting ? { cleanup: { removed: ['b'], kept: partial ? [{ routeId: 'c', reason: '该窗口仍在执行' }] : [] } } : {}) }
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
        case 'comparison.implement':
          run = { ...run, routes: [{ ...run.routes[0],
            dispatches: [...run.routes[0].dispatches,
              { purpose: 'implementation', phase: 'completed', question: '内部实施指令 /routes/a', result: teamResult }] }, run.routes[1]] }
          value = { run, text: 'Implement within the adopted route' }
          break
        case 'comparison.followup.check': {
          const routes = projectRuns.get(payload.runId)?.routes ?? []
          const missing = routes.find((route) => payload.routeIds.includes(route.id) && !route.model)
          if (missing) return { status: 400, text: async () => JSON.stringify({ ok: false,
            error: { code: 'model-required', message: `请先在${missing.title} 选择模型。` } }) }
          value = {}
          break
        }
        case 'comparison.followup.reserve': {
          const current = projectRuns.get(payload.runId) ?? (payload.runId === standaloneRun.id ? standaloneRun : run)
          const existing = reservedSubmissions.get(payload.clientRequestId)
          if (existing) assert.deepEqual(existing, payload)
          else reservedSubmissions.set(payload.clientRequestId, payload)
          value = { ...current, broadcasts: [{ id: payload.clientRequestId, createdAt: date }],
            routes: current.routes.map(route => payload.routeIds.includes(route.id) ? { ...route,
              dispatches: [...route.dispatches, { broadcastId: payload.clientRequestId, phase: 'not-sent' }] } : route) }
          if (loseBroadcastReservation) {
            loseBroadcastReservation = false
            throw new Error('广播登记回执断线')
          }
          break
        }
        case 'comparison.followup':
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
            { ...routeA, result: implemented, dispatches: [...routeA.dispatches, { question: 'Continue', result: implemented }] },
            run.routes[1],
          ] }
          break
        case 'comparison.application.preview':
          if (payload.runId === 'saved-pair') {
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
        case 'comparison.unselect':
          assert.deepEqual(payload, { runId: 'run-b' })
          run = { ...run, selection: undefined }
          value = { run, sessionId: 'newer-continuation' }
          break
        case 'comparison.restore':
          assert.deepEqual(payload, { runId: 'run-b', routeId: 'a', resultId: 'first' })
          value = run = makeRun({ id: 'restored-run', sourceSessionId: 'candidate-a',
            routes: [{ ...routeA, sessionId: 'restored-a', title: '历史路线 A', dispatches: [], result: first }] })
          break
        case 'comparison.notifications':
          await responseGate
          value = { run: notice?.id === payload.since ? undefined : notice, cursor: notice?.id }
          break
        default: throw new Error('Unexpected API ' + method)
      }
      return { status: 200, text: async () => JSON.stringify({ ok: true, value }) }
    },
  }, layout, {
    get(name) {
      if (name === 'modelDirectories') return { directoryFor }
      if (name === 'sidebarRightTabs') return { get: id => id === 'forge-changes' }
      if (name === 'sidebarRight') return { openResource: resource => reviewedResources.push(resource),
        mounted: { getSnapshot: () => mountedSession, subscribe: () => () => {} } }
      if (name === 'uiWorkspace') return { openSession(sessionId) { mountedSession = sessionId; openedSessions.push(sessionId); layout.selectPanel(null) } }
      if (name !== 'conversation') return
      return { input: { requestDraftInitialization(binding, { prompt, whenDraftExists }) {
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
      return { ok: true, value: { receiptId: 'uploaded-file' } }
    } },
    sessions: { list, binding(sessionId) { return { sessionId } }, retain(sessionId) {
      retained.push(sessionId)
      return { sessionId, ready: Promise.resolve(), release() {} }
    } },
    effect(effect) { const dispose = effect(); if (dispose) disposers.push(dispose) },
    inject(names, register) {
      if (names[0] === 'remote') {
        assert.deepEqual(Array.from(names), ['remote', 'remote.session'])
        return
      }
      assert.ok(['commandUi', 'contextMenus'].includes(names[0]))
      register({ get: () => ({ register: (spec) => { if (names[0] === 'commandUi') command = spec; else projectMenu = spec } }),
        effect: (fn) => fn() })
    },
  })
  panelComponents = panels
  try {
    let finishStandaloneOpen
    openStandaloneResponse = new Promise((resolve) => { finishStandaloneOpen = resolve })
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('方案对比工作台').props['data-comparison-entry'], 'standalone')
    assert.equal(byName('主线'), undefined)
    assert.equal(byName('对比问题'), undefined)
    assert.deepEqual(requests.find(({ method }) => method === 'comparison.standalone.prepare').payload,
      { contextSessionId: 'A', layoutManaged: true, nativeWorkbench: true })
    assert.deepEqual(requests.find(({ method }) => method === 'comparison.list').payload, { entry: 'standalone' })
    assert.equal(requests.some(({ method }) => method === 'state' || method === 'comparison.prepare' || method === 'comparison.followup'), false)
    layout.selectPanel(null)
    render()
    layout.selectPanel('multipane')
    await settle()
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, 1)
    finishStandaloneOpen()
    await settle()
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], standaloneRun.id)
    assert.equal(requests.find(({ method }) => method === 'comparison.standalone.open').payload.layout, 'dual')
    assert.equal(requests.find(({ method }) => method === 'comparison.standalone.open').payload.slots, undefined)
    assert.deepEqual(retained, ['standalone-a', 'standalone-b'])
    assert.match(byName('窗口 1 的工作树').props.title, /独立工作树.*\/standalone\/a/)
    assert.match(byName('窗口 2 的工作树').props.title, /独立工作树.*\/standalone\/b/)
    const requestsBeforeWorktree = requests.length
    byName('窗口 1 的工作树').props.onClick()
    render()
    assert.ok(byName('窗口 1 的工作树详情'))
    assert.deepEqual(byName('工作目录路径').children, ['/standalone/a'])
    // A missing clipboard API must leave a selectable path and an actionable error.
    await byText('复制目录').props.onClick()
    render()
    assert.ok(byText('复制失败，请选中上方路径手动复制。', 'p'))
    byText('工作树设置').props.onClick()
    await settle()
    assert.equal(byName('窗口 1 的工作树详情'), undefined)
    assert.ok(byName('工作树位置'))
    assert.equal(byName('新建时使用'), undefined)
    byName('关闭设置').props.onClick()
    render()
    assert.deepEqual(requests.slice(requestsBeforeWorktree).map(({ method }) => method), ['comparison.worktree.list', 'comparison.settings.get'],
      'directory inspection must not change session or workspace')
    byName('窗口 2 的工作树').props.onClick()
    await settle()
    assert.equal(byText('使用项目目录').props.disabled, false)
    assert.equal(byText('新建工作树').props.disabled, false)
    byText('选择已有工作树').props.onClick()
    render()
    byText('feature/review').props.onClick()
    await settle()
    assert.ok(byText('该工作树仍被其他会话使用。', 'p'))
    assert.match(byName('窗口 2 的工作树').props.title, /\/standalone\/b/)
    byText('feature/review').props.onClick()
    await settle()
    assert.ok(find(byName('窗口 2 的工作树'), (node) => node.type === 'span' && node.children.includes('feature/review')))
    assert.equal(byName('窗口 2 的工作树详情'), undefined)
    assert.equal(byName('双格布局').props['aria-pressed'], true)
    assert.deepEqual(byName('窗口布局').children.map((node) => node.props['data-layout-preset']),
      ['single', 'dual', 'triple', 'quad', 'hexa'])
    const requestsBeforeLayout = requests.length
    for (const [label, preset] of [['三格', 'triple'], ['四格', 'quad'], ['六格', 'hexa'], ['双格', 'dual']]) {
      byName(label + '布局').props.onClick()
      render()
      assert.equal(byName(label + '布局').props['aria-pressed'], true)
      const layoutGrid = find(screen, (node) => node.props['data-layout'] === preset)
      assert.ok(layoutGrid)
      assert.equal(layoutGrid.children.filter((node) => node?.type === 'article' && !node.props.hidden).length,
        2)
      assert.deepEqual(retained, ['standalone-a', 'standalone-b', 'standalone-b-worktree-2'])
    }
    assert.equal(requests.length, requestsBeforeLayout, 'legacy layouts remain available without changing the original sessions')
    assert.ok(byName('广播消息'))
    change(byName('广播消息'), 'First standalone question')
    render()
    byName('广播输入框').props.onSubmit({ preventDefault() {} })
    await settle()
    const { clientRequestId: standaloneSubmission, attachments: standaloneAttachments, ...standalonePayload } =
      requests.find(({ method }) => method === 'comparison.followup').payload
    assert.equal(standaloneSubmission, requests.find(({ method }) => method === 'comparison.followup.reserve').payload.clientRequestId)
    assert.deepEqual(standaloneAttachments, [])
    assert.deepEqual(standalonePayload,
      { runId: standaloneRun.id, routeIds: ['a', 'b'], text: 'First standalone question', mode: 'queue' })
    byName('转到原生停止控件 · 窗口 2').props.onClick()
    await settle()
    assert.equal(focusedPane, '停止 窗口 2')
    assert.equal(requests.some(({ method }) => method === 'comparison.cancel'), false)
    byText('结果').props.onClick()
    render()
    const standaloneOrigin = byText('独立工作台 · ', 'span')
    assert.ok(byText('abcdef0123', 'code'))
    assert.equal(standaloneOrigin.children.includes(' · 来源位置 -1'), false)
    byName('清理工作树').props.onClick()
    await settle()
    assert.ok(byText('路线仍在执行', 'span'))
    assert.ok(byText('2 个文件 · 4.0 KiB', 'span'))
    assert.ok(byText('/standalone/a', 'code'))
    assert.equal(requests.some(({ method }) => method === 'comparison.cleanup.apply'), false)
    byText('确认回收 1 个目录 · 4.0 KiB').props.onClick()
    await settle()
    assert.ok(byText('独立路线结果', 'div'))
    assert.equal(byName('打开 窗口 1').props.disabled, true)
    assert.equal(byText('从此结果另开').props.disabled, false)
    byName('恢复 窗口 1 的目录').props.onClick()
    await settle()
    assert.equal(byName('打开 窗口 1').props.disabled, false)
    byText('确认回收 1 个目录 · 4.0 KiB').props.onClick()
    await settle()
    byName('永久删除 窗口 1 的目录').props.onClick()
    render()
    assert.ok(byText('永久删除这棵工作树及未合入的文件，无法恢复。聊天记录和已合入主线的成果保留。', 'p'))
    assert.equal(requests.some(({ method }) => method === 'comparison.cleanup.purge'), false)
    byText('确认永久删除').props.onClick()
    await settle()
    assert.ok(byText('请重新预览，核对目录状态。', 'p'))
    byName('清理工作树').props.onClick()
    await settle()
    assert.equal(byName('恢复 窗口 1 的目录'), undefined)
    assert.equal(byName('永久删除 窗口 1 的目录'), byText('继续永久删除'))
    byText('继续永久删除').props.onClick()
    render()
    assert.ok(byText('将继续永久删除剩余文件。目录已不完整，无法恢复。', 'p'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.purge').length, 1)
    byText('确认永久删除').props.onClick()
    await settle()
    assert.ok(byText('独立路线结果', 'div'))
    assert.equal(byName('打开 窗口 1').props.disabled, true)
    assert.equal(byName('恢复 窗口 1 的目录'), undefined)

    byName('设置').props.onClick()
    await settle()
    assert.equal(byName('默认工作目录'), undefined)
    assert.equal(byName('固定工作目录'), undefined)
    assert.equal(byName('当前工作空间'), undefined)
    assert.equal(byName('启动布局').props.value, 'dual')
    change(byName('启动布局'), 'quad')
    byName('四格模型').props.onClick()
    render()
    assert.equal(byName('窗口 4 默认模型').props.value, '')
    change(byName('窗口 3 默认模型'), JSON.stringify(['provider', 'alpha']))
    byText('高级').props.onClick()
    render()
    const collaboration = (label) => find(byName('对比设置'), (node) => node.type === 'label' && node.children.includes(label)).children[0]
    assert.equal(collaboration('采用后收起其他窗口').props.checked, true)
    assert.equal(collaboration('采用后取消其他窗口的待发广播').props.checked, false)
    assert.equal(collaboration('完成后提醒回收未采用的工作树').props.checked, false)
    collaboration('采用后取消其他窗口的待发广播').props.onChange({ currentTarget: { checked: true } })
    collaboration('完成后提醒回收未采用的工作树').props.onChange({ currentTarget: { checked: true } })
    assert.equal(byName('Agent 发起'), undefined)
    byText('任务内唤起').props.onClick()
    render()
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
    change(byName('任务内默认预设'), copiedPresetId)
    change(byName('编辑预设'), 'preset')
    render()
    byText('删除预设').props.onClick()
    render()
    assert.equal(byName('独立默认预设'), undefined)
    assert.equal(byName('任务内默认预设').props.value, copiedPresetId)
    assert.equal(byName('编辑预设').props.value, obsoletePreset.id)
    assert.ok(byText('provider / retired · 不可用', 'option'))
    change(byName('窗口 1 名称'), '旧版复核')
    byText('高级').props.onClick()
    render()
    change(byName('工作树位置'), 'custom')
    render()
    change(byName('工作树目录'), '/worktree-root')
    change(byName('目录名称模板'), '{window}-{date}')
    change(byName('分支前缀'), 'assist/team')
    byText('高级').props.onClick()
    render()
    assert.ok(byText('已开始的轮次会继续运行。', 'small'))
    assert.ok(byText('未采用的工作树默认保留，回收前需确认。', 'small'))
    byText('保存设置').props.onClick()
    await settle()
    assert.ok(byText('设置暂未保存', 'span'))
    byText('任务内唤起').props.onClick()
    render()
    change(byName('编辑预设'), copiedPresetId)
    render()
    assert.equal(byName('预设名称').props.value, '团队配置')
    assert.equal(byName('窗口 1 名称').props.value, '性能复核')
    byText('保存设置').props.onClick()
    await settle()
    assert.equal(byName('对比设置'), undefined)
    assert.equal(byName('方案对比工作台').props['data-maximized'], undefined)
    assert.equal(standaloneSettings.worktree.directory, '/worktree-root')
    assert.equal(standaloneSettings.worktree.nameTemplate, '{window}-{date}')
    assert.equal(standaloneSettings.stopOthersOnSelect, true)
    assert.equal(standaloneSettings.remindWorktreeCleanup, true)
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.settings.save').at(-1).payload.layoutModelChanges,
      [{ layout: 'quad', index: 2, model: routeA.model }])
    assert.deepEqual(standaloneSettings.presets.find(({ id }) => id === obsoletePreset.id).slots[0],
      { title: '旧版复核', model: oldModel, instruction: '' })
    byName('设置').props.onClick()
    await settle()
    byText('任务内唤起').props.onClick()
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
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], 'fresh-workbench')
    assert.equal(byName('方案对比工作台').props['data-maximized'], undefined)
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
    const opensBeforeResume = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    assert.equal(opensBeforeResume, 2)
    standaloneHistoryAvailable = true
    storage.set('dsh-multipane.presentation.' + standaloneRun.id,
      JSON.stringify({ layout: 'multiple', defaultLayout: 'auto', maximized: true }))
    layout.selectPanel(null)
    render()
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], standaloneRun.id)
    assert.equal(byName('方案对比工作台').props['data-maximized'], undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, opensBeforeResume)

    assert.equal(command.label(), '请外援')
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.equal(selectedPanel, 'multipane-task')
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], standaloneRun.id)
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, opensBeforeResume)
    retained.length = 0
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.equal(byName('方案对比工作台').props['data-source-session-id'], 'B')
    assert.equal(requests.find(({ method }) => method === 'comparison.prepare').payload.sourceSessionId, 'B')
    assert.ok(find(byName('主线'), (node) => node.props['data-multipane-native-conversation'] === 'B'))
    assert.match(byName('主线 的工作树').props.title, /主线工作目录.*\/source\/b/)
    assert.ok(byName('新增窗口配置'))
    assert.equal(byName('新增窗口').props.value, '2')
    assert.equal(byName('窗口 1 名称').props.value, '窗口 1')
    assert.equal(byName('窗口 2 名称').props.value, '窗口 2')
    assert.equal(byName('对话起点').props.value, 'after-team')
    assert.ok(byText('当前子任务结束且主线汇总后，新增窗口才会开始。', 'p'))
    assert.ok(byText('子任务 1', 'summary'))
    change(byName('对话起点'), 'latest-completed')
    change(byName('新增窗口'), '3')
    render()
    assert.ok(byText('此刻从上个完整回合分出窗口。进行中的结果尚未进入该回合。', 'p'))
    assert.equal(byName('窗口 3 名称').props.value, '窗口 3')
    change(byName('新增窗口'), '2')
    render()
    change(byName('对比问题'), 'Compare this')
    change(byName('窗口 2 模型'), JSON.stringify(['provider', 'beta']))
    byName('窗口 2 的工作树').props.onClick()
    render()
    byText('新建工作树').props.onClick()
    render()
    const worktreeForm = byName('新建工作树')
    change(find(worktreeForm, (node) => node.type === 'input' && node.props.placeholder === '默认当前提交'), 'main')
    change(find(worktreeForm, (node) => node.type === 'label' && node.children.includes('分支名')).children[1], 'codex/check')
    change(find(worktreeForm, (node) => node.type === 'label' && node.children.includes('目录名')).children[1], 'check')
    render()
    byText('确认').props.onClick()
    await settle()
    const checkbox = find(screen, (node) => node.type === 'input' && node.props.type === 'checkbox')
    checkbox.props.onChange({ currentTarget: { checked: true } })
    render()
    const form = find(screen, (node) => node.type === 'form')
    form.props.onSubmit({ preventDefault() {} })
    form.props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(requests.filter(({ method }) => method === 'comparison.start').length, 1)
    assert.equal(byName('对比问题').props.value, 'Compare this')
    find(screen, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} })
    await settle()
    const starts = requests.filter(({ method }) => method === 'comparison.start')
    assert.equal(starts.length, 2)
    assert.ok(starts[0].payload.clientRequestId)
    assert.equal(starts[0].payload.clientRequestId, starts[1].payload.clientRequestId)
    assert.equal(starts[0].payload.sourceSessionId, 'B')
    assert.equal(starts[0].payload.startFrom, 'latest-completed')
    assert.equal(starts[0].payload.testCommand, '')
    assert.equal(starts[0].payload.expectedFingerprint, undefined)
    assert.equal(starts[0].payload.slots[1].model.model, 'beta')
    assert.equal(starts[0].payload.slots[0].workspace, undefined)
    assert.deepEqual(starts[0].payload.slots[1].workspace, { mode: 'create', baseRef: 'main', branch: 'codex/check', directoryName: 'check' })
    assert.deepEqual(starts[0].payload.includeUntracked, ['file.txt'])
    assert.deepEqual(retained, ['B', 'candidate-a', 'candidate-b'])
    assert.equal(byName('主线').props['data-focused'], undefined)
    assert.equal(byName('三格布局').props['aria-pressed'], true)
    byName('双格布局').props.onClick()
    render()
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byName('双格布局').props['aria-pressed'], true, 'polling preserves the selected layout')
    assert.equal(byName('广播给 主线'), undefined)
    assert.ok(byName('发送给全部新增窗口'))
    assert.ok(byText('新增窗口从上个完整回合开始，未继承当时进行中的结果。', 'span'))
    const twoRouteRun = run
    run = { ...run, routes: [...run.routes, { ...routeB, id: 'c', title: '路线 C', cwd: undefined, phase: 'pending' }] }
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byName('四格布局').props['aria-pressed'], true)
    const grid = find(screen, (node) => node.props['data-layout'] === 'quad')
    assert.equal(grid.children.find((node) => node?.type === 'article').props['aria-label'], '主线')
    byText('结果').props.onClick()
    render()
    const mainlineCard = byName('主线的结果')
    const resultGrid = find(screen, (node) => node.props.className === 'dsh-comparison__result-grid')
    assert.equal(resultGrid.props.style['--comparison-columns'], grid.props.style['--qask-columns'])
    assert.equal(resultGrid.children[0].props['aria-label'], '主线的结果')
    assert.ok(find(mainlineCard, (node) => node.type === 'div' && node.children.includes('Original mainline reply')))
    assert.ok(find(mainlineCard, (node) => node.type === 'code' && node.children.includes('npm test')))
    assert.ok(find(mainlineCard, (node) => node.type === 'pre' && node.children.includes('+ addition')))
    assert.equal(find(mainlineCard, (node) => node.type === 'button' && node.children.includes('从此结果另开')), undefined)
    byText('继续主线').props.onClick()
    await settle()
    assert.equal(focusedPane, '主线')
    assert.equal(byName('广播消息'), undefined)
    assert.equal(byText('按此方案实施'), undefined)
    assert.deepEqual(retained, ['B', 'candidate-a', 'candidate-b'])
    byText('结果').props.onClick()
    render()
    byText('撤销保留').props.onClick()
    await settle()
    assert.ok(byText('已撤销本次保留。', 'p'))
    run = twoRouteRun
    await [...intervals.values()].at(-1)()
    await settle()
    byText('对话').props.onClick()
    render()
    byName('三格布局').props.onClick()
    render()
    byName('重试 窗口 2').props.onClick()
    await settle()
    for (const phase of ['cancelled', 'failed', 'interrupted']) {
      run = { ...run, routes: [routeA, { ...routeB, phase, dispatches: [
        { question: 'Compare this', phase: 'completed' }, { question: 'A follow-up', phase },
      ] }] }
      await [...intervals.values()].at(-1)()
      await settle()
      const label = phase === 'cancelled' ? '重试 窗口 2' : '从起点重做 窗口 2'
      byName(label).props.onClick()
      await settle()
    }
    run = { ...run, routes: [routeA, { ...routeB, phase: 'cancelled', dispatches: [
      { question: 'Compare this', phase: 'completed' }, { question: 'Follow up with file', phase: 'cancelled', hasAttachments: true },
    ] }] }
    await [...intervals.values()].at(-1)()
    await settle()
    byName('重试 窗口 2').props.onClick()
    await settle()
    assert.ok(byText('此追问有附件，请重新上传后发送。', 'div'))
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.retry').map(({ payload }) => payload), [
      { runId: 'run-b', routeId: 'b' },
      { runId: 'run-b', routeId: 'b' },
      { runId: 'run-b', routeId: 'b', fromBaseline: true },
      { runId: 'run-b', routeId: 'b', fromBaseline: true },
      { runId: 'run-b', routeId: 'b' },
    ])
    const legacyResults = run
    run = { ...run, routes: [
      { ...routeA, dispatches: [...routeA.dispatches,
        { broadcastId: 'previous-batch', createdAt: date, question: 'Previous batch', phase: 'completed', result: latest },
        { broadcastId: 'newest-batch', createdAt: '2026-11-10T12:01:00Z', question: 'Newest batch', phase: 'running' }] },
      run.routes[1],
    ] }
    await [...intervals.values()].at(-1)()
    await settle()
    byText('结果').props.onClick()
    render()
    assert.equal(byName('广播记录').props.value, '')
    assert.ok(byText('Latest reply', 'div'))
    change(byName('广播记录'), 'newest-batch')
    render()
    assert.ok(byText('Newest batch', 'h2'))
    assert.equal(byText('未参与这次广播', 'p'), undefined)
    assert.equal(byName('窗口 2 的结果'), undefined)
    assert.equal(byText('Latest reply', 'div'), undefined)
    assert.equal(byText('预览并带回主线'), undefined)
    change(byName('广播记录'), 'previous-batch')
    render()
    assert.ok(byText('Previous batch', 'h2'))
    assert.ok(byText('Latest reply', 'div'))
    change(byName('广播记录'), '')
    run = legacyResults
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byName('窗口 1 的结果版本').props.value, 'latest')
    const directory = find(byName('窗口 1 的结果'), (node) => node.type === 'details'
      && node.children[0]?.type === 'summary' && node.children[0].children.includes('窗口目录'))
    assert.equal(directory?.props.open, undefined)
    assert.ok(find(directory, (node) => node.type === 'code' && node.children.includes(routeA.cwd)))
    change(byName('窗口 1 的结果版本'), 'first')
    render()
    assert.ok(byText('Original reply', 'div'))
    assert.equal(byText('Latest reply', 'div'), undefined)
    change(byName('窗口 1 的结果版本'), 'latest')
    render()
    const cleanupBeforeSelection = requests.filter(({ method }) => method === 'comparison.cleanup.apply').length
    byName('在此窗口继续 · 窗口 1').props.onClick()
    await settle()
    assert.equal(focusedPane, '窗口 1')
    assert.deepEqual([...new Set(retained)], ['B', 'candidate-a', 'candidate-b'])
    assert.equal(byName('窗口 2'), undefined)
    byText('显示其他窗口（2）').props.onClick()
    await settle()
    assert.ok(find(byName('窗口 2'), (node) => node.props['data-multipane-native-conversation'] === 'candidate-b'))
    byText('收起其他窗口').props.onClick()
    await settle()
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.apply').length, cleanupBeforeSelection)
    assert.equal(byName('广播给 窗口 2'), undefined)
    assert.equal(byName('广播给 窗口 1').props.checked, true)
    change(byName('广播消息'), 'Continue')
    render()
    byName('广播消息').props.onKeyDown({ key: 'Enter', metaKey: true, preventDefault() {} })
    await settle()
    const { clientRequestId: taskSubmission, attachments: taskAttachments, ...taskPayload } =
      requests.find(({ method, payload }) => method === 'comparison.followup' && payload.runId === 'run-b').payload
    assert.equal(taskSubmission, requests.find(({ method, payload }) => method === 'comparison.followup.reserve' && payload.runId === 'run-b').payload.clientRequestId)
    assert.deepEqual(taskAttachments, [])
    assert.deepEqual(taskPayload,
      { runId: 'run-b', routeIds: ['a'], text: 'Continue', mode: 'steer' })
    byText('按此方案实施').props.onClick()
    render()
    assert.ok(byText('授权并启动实施团队'))
    assert.equal(requests.some(({ method }) => method === 'comparison.implement'), false)
    byText('授权并启动实施团队').props.onClick()
    await settle()
    assert.ok(find(screen, (node) => node.type === 'span' && node.props.title === '已请求启动实施团队。'))
    assert.deepEqual(requests.find(({ method }) => method === 'comparison.implement').payload, { runId: 'run-b', routeId: 'a' })
    assert.equal(requests.filter(({ method, payload }) => method === 'comparison.followup' && payload.runId === 'run-b').length, 1)

    // Review is bound to the displayed version and never adopts it before confirmation.
    byText('结果').props.onClick()
    render()
    assert.equal(byName('窗口 1 的结果版本').props.value, 'latest')
    const teamVersion = find(byName('窗口 1 的结果版本'), (node) => node.type === 'option' && node.props.value === 'team-result')
    assert.match(teamVersion.children[0], /实施与验证/)
    assert.doesNotMatch(teamVersion.children[0], /内部实施指令/)
    change(byName('窗口 1 的结果版本'), 'team-result')
    render()
    assert.ok(byText('实施与验证', 'p'))
    assert.ok(byText('官方实施回复', 'div'))
    assert.equal(byText('内部实施指令 /routes/a', 'p'), undefined)
    change(byName('窗口 1 的结果版本'), 'implemented')
    render()
    assert.ok(byText('通过 1', 'span'), 'test summary collapses to a short fact')
    assert.ok(byText('1 个文件', 'span'), 'changed-file fact stays visible')
    const selectCountBeforePreview = requests.filter(({ method }) => method === 'comparison.select').length
    byText('预览并带回主线').props.onClick()
    await settle()
    assert.equal(byText('确认带回主线').props.disabled, true)
    assert.ok(byText('目标文件有重叠改动', 'p'))
    byText('确认带回主线').props.onClick()
    assert.equal(requests.some(({ method }) => method === 'comparison.application.apply'), false)
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, selectCountBeforePreview)
    previewBlocked = false
    byText('重新预览').props.onClick()
    await settle()
    assert.ok(byText('/source/b', 'code'))
    assert.ok(byText('main', 'code'))
    assert.ok(byText('module.ts', 'code'))
    assert.ok(byText('+ validated change', 'pre'))
    assert.equal(byText('确认带回主线').props.disabled, false)
    change(byName('窗口 1 的结果版本'), 'first')
    render()
    assert.equal(byName('应用预览'), undefined)
    assert.equal(find(byName('窗口 1 的结果'), (node) => node.type === 'button' && node.children.includes('预览并带回主线')), undefined)
    const dispatchesBeforeDraft = requests.filter(({ method }) => method === 'comparison.followup').length
    byText('把建议带回主线').props.onClick()
    await settle()
    assert.match(mainlineDraft, /^已有草稿\n\n.*\n\nOriginal reply$/s)
    assert.ok(byText('建议已加入主线草稿，确认后发送。', 'p'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.followup').length, dispatchesBeforeDraft)
    byText('结果').props.onClick()
    render()
    change(byName('窗口 1 的结果版本'), 'implemented')
    render()
    byText('预览并带回主线').props.onClick()
    await settle()
    byText('确认带回主线').props.onClick()
    await settle()
    assert.ok(byText('改动已带回主线。请在这里重新测试。', 'p'))
    assert.equal(focusedPane, '主线')
    assert.equal(requests.filter(({ method }) => method === 'comparison.application.apply').length, 1)
    byText('结果').props.onClick()
    render()
    assert.ok(byText('已带回主线', 'span'))

    const originalAttempt = run.routes[0]
    run = { ...run, routes: [
      { ...originalAttempt, sessionId: 'retry-a', cwd: '/routes/retry-a', branch: 'retry-branch', phase: 'running', result: undefined, dispatches: [],
        priorAttempts: [originalAttempt] },
      run.routes[1],
    ] }
    await [...intervals.values()].at(-1)()
    await settle()
    byName('打开 窗口 1').props.onClick()
    await settle()
    assert.ok(find(screen, (node) => node.props['data-multipane-native-conversation'] === 'candidate-a'))
    assert.equal(find(screen, (node) => node.props['data-multipane-native-conversation'] === 'retry-a'), undefined)
    assert.match(byName('窗口 1 的工作树').props.title, /\/routes\/a/)
    assert.doesNotMatch(byName('窗口 1 的工作树').props.title, /retry-a|retry-branch/)
    byName('窗口 1 的工作树').props.onClick()
    render()
    assert.deepEqual(byName('工作目录路径').children, ['/routes/a'])
    assert.ok(byText('独立工作树', 'strong'))
    byName('窗口 1 的工作树').props.onClick()
    render()
    assert.equal(byName('广播消息'), undefined)
    assert.equal(byText('按此方案实施'), undefined)
    byText('结果').props.onClick()
    render()

    const listCalls = requests.filter(({ method }) => method === 'comparison.list').length
    byText('撤销保留').props.onClick()
    await settle()
    assert.ok(byText('已恢复上次继续位置。主线中的文件改动仍保留。', 'p'))
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], 'run-b')
    assert.equal(requests.filter(({ method }) => method === 'comparison.list').length, listCalls + 1)
    change(byName('窗口 1 的结果版本'), 'first')
    render()
    byText('从此结果另开').props.onClick()
    await settle()
    assert.equal(byName('方案对比工作台').props['data-source-session-id'], 'candidate-a')
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], 'restored-run')
    assert.equal(focusedPane, '历史路线 A')
    assert.equal(find(screen, (node) => node.props['data-layout'] === 'single').props['data-layout'], 'single')
    assert.ok(retained.includes('restored-a'))

    // Leaving a source while its notification is in flight must not replace the active session.
    layout.selectPanel(null)
    activeSession = 'B'
    time += 10
    sessionListeners.forEach((listener) => listener())
    render()
    time += 10
    notice = makeRun({ trigger: 'tool', id: 'tool-run', sourceAtSeq: 38, createdAt: new Date(time).toISOString() })
    let resolveNotice
    responseGate = new Promise((resolve) => { resolveNotice = resolve })
    const [poll] = intervals.values()
    const inflight = poll()
    activeSession = 'C'
    time += 10
    sessionListeners.forEach((listener) => listener())
    resolveNotice()
    await inflight
    assert.equal(selectedPanel, null)

    // Wait for the source turn, then open the Git choice without requiring a frozen context yet.
    time += 10
    notice = makeRun({ id: 'tool-run-c', trigger: 'tool', sourceSessionId: 'C', phase: 'waiting_source',
      createdAt: new Date(time).toISOString() })
    await poll()
    assert.equal(selectedPanel, null)
    layout.selectPanel(null)
    notice = { ...notice, phase: 'preparing' }
    await poll()
    assert.equal(selectedPanel, null)
    notice = { ...notice, phase: 'preparing', gitSetupRequired: true }
    run = notice
    await poll()
    await settle()
    assert.deepEqual(requests.filter(({ method, payload }) => method === 'comparison.notifications' && payload.sourceSessionId === 'C')
      .map(({ payload }) => payload), [{ sourceSessionId: 'C' }, { sourceSessionId: 'C' }, { sourceSessionId: 'C' }])
    assert.equal(selectedPanel, 'multipane-task')
    assert.equal(byName('方案对比工作台').props['data-source-session-id'], 'C')
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], 'tool-run-c')
    assert.equal(requests.filter(({ method }) => method === 'comparison.start').length, 2)

    sourceBoundary = null
    sourceActive = false
    run = makeRun({ phase: 'waiting_source', startFrom: 'after-team', waitReason: '等待主线汇总团队结果。', mainline: { ...mainline, result: undefined },
      routes: [{ ...routeA, phase: 'pending', title: '路线 B', cwd: undefined }] })
    command.ui.run({ sessionId: 'B' })
    await settle()
    change(byName('新增窗口'), '1')
    change(byName('对比问题'), 'Compare this')
    render()
    assert.ok(byText('请先在主线完成一轮对话。', 'p'))
    assert.equal(byText('开始对比').props.disabled, true)
    sourceActive = true
    byText('重新读取主线').props.onClick()
    await settle()
    assert.ok(byText('主线汇总后，新增窗口才会开始。', 'p'))
    assert.equal(byName('对话起点'), undefined)
    assert.equal(byText('开始对比').props.disabled, false)
    find(screen, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} })
    await settle()
    assert.equal(requests.filter(({ method }) => method === 'comparison.start').at(-1).payload.slots.length, 1)
    assert.equal(requests.filter(({ method }) => method === 'comparison.start').at(-1).payload.startFrom, 'after-team')
    assert.ok(byName('双格布局'))
    assert.ok(byText('等待主线汇总团队结果。', 'span'))
    assert.ok(find(byName('主线'), (node) => node.props['data-multipane-native-conversation'] === 'B'))

    // A directory suggested by an unregistered session needs explicit confirmation.
    layout.selectPanel(null)
    activeSession = 'unregistered'
    const opensBeforeSuggestion = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    layout.selectPanel('multipane')
    await settle()
    byName('项目').props.onClick()
    await settle()
    assert.equal(byName('工作目录').props.value, '/suggested-directory')
    assert.equal(byText('开始对话'), undefined)
    assert.equal(byName('广播消息'), undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, opensBeforeSuggestion)
    byText('使用此目录').props.onClick()
    await settle()
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.standalone.prepare').at(-1).payload,
      { cwd: '/suggested-directory', layoutManaged: true, nativeWorkbench: true })
    assert.ok(byName('广播消息'))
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
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], projectRun.id)
    assert.equal(byName('四格布局').props['aria-pressed'], true)
    assert.equal(byName('方案对比工作台').props['data-maximized'], undefined)
    assert.equal(byName('主线'), undefined)
    byText('都不采用').props.onClick()
    await settle()
    assert.equal(selectedPanel, 'multipane')
    assert.equal(byName('方案对比工作台').props['data-view'], 'results')
    assert.ok(byText('已弃用', 'span'))
    assert.ok(byName('清理工作树'))
    assert.equal(byName('广播消息'), undefined)
    byName('设置').props.onClick()
    await settle()
    byText('任务内唤起').props.onClick()
    render()
    byText('删除预设').props.onClick()
    render()
    assert.equal(byName('独立默认预设'), undefined)
    assert.equal(byName('任务内默认预设').props.value, '')
    find(byName('对比设置'), (node) => node.type === 'button' && node.children.includes('取消')).props.onClick()
    render()
    assert.ok(byText('有未保存的修改。', 'span'))
    byText('放弃修改').props.onClick()
    render()
    assert.equal(standaloneSettings.presets.length, 1)
    byName('设置').props.onClick()
    await settle()
    change(byName('启动布局'), 'dual')
    byText('任务内唤起').props.onClick()
    render()
    byText('删除预设').props.onClick()
    render()
    byText('保存设置').props.onClick()
    await settle()
    assert.deepEqual(standaloneSettings.presets, [])
    assert.equal(standaloneSettings.standalonePresetId, '')
    assert.equal(standaloneSettings.taskPresetId, '')
    assert.ok(byText('已弃用', 'span'))
    assert.equal(byName('项目').props.title, '/selected-project')
    const beforeSwitch = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    byName('项目').props.onClick()
    await settle()
    find(byName('选择项目'), (node) => node.type === 'button' && node.props.title === '/another-project').props.onClick()
    await settle()
    assert.equal(byName('项目').props.title, '/another-project')
    const pairRunId = projectRun.id
    const pairSession = (index) => `${pairRunId}-${index}`
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], pairRunId)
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
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.followup.check').at(-1).payload,
      { runId: pairRunId, routeIds: ['b'] })
    assert.ok(byText('请先在窗口 2 选择模型。', 'div'))
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.ok(byName('广播附件'))
    assert.deepEqual(uploads, [])
    assert.equal(requests.some(({ method, payload }) => method === 'comparison.followup' && payload.runId === pairRunId), false)

    assert.ok(byName('单窗口布局'))
    const pairBeforeSingle = structuredClone(projectRun)
    const pairRequestsBeforeSingle = requests.length
    byName('窗口 2').props.onPointerDownCapture()
    render()
    byName('单窗口布局').props.onClick()
    await settle()
    assert.ok(byName('窗口 2'))
    assert.equal(byName('窗口 1'), undefined)
    assert.equal(byName('广播消息'), undefined)
    byName('双格布局').props.onClick()
    await settle()
    assert.ok(byName('窗口 1'))
    assert.ok(byName('窗口 2'))
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.deepEqual(projectRun, pairBeforeSingle)
    assert.equal(requests.slice(pairRequestsBeforeSingle).some(({ method }) =>
      /comparison\.(select|cleanup|selection\.cleanup|workbench\.resize|standalone\.open)/.test(method)), false)
    byName('四格布局').props.onClick()
    await settle()
    assert.equal(byName('四格布局').props['aria-pressed'], true)
    assert.equal(projectRun.layout, 'dual')
    assert.equal(projectRun.routes.length, 2)
    assert.equal(projectRun.routes[0].model, undefined)
    assert.equal(byName('窗口 3'), undefined)
    assert.equal(byName('广播消息').props.value, '保留这条草稿')
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, opened.length)
    byName('双格布局').props.onClick()
    await settle()
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], pairRunId)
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
    byText('核对并继续本次广播').props.onClick()
    await settle()
    assert.deepEqual(uploads, [{ sessionId: pairSession(1), name: 'context.txt' }])
    const reservations = requests.filter(({ method, payload }) => method === 'comparison.followup.reserve' && payload.runId === pairRunId)
    assert.equal(reservations.length, 2)
    assert.deepEqual(reservations[1].payload, reservations[0].payload)
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.followup').at(-1).payload,
      { ...reservations[0].payload, attachmentReceipts: { b: ['uploaded-file'] }, uploadErrors: {} })
    assert.equal(byName('广播消息').props.value, '')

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
    assert.deepEqual(projectRun.routes.map(({ model }) => model), [undefined, routeB.model])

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
    assert.equal(byText('普通对话窗口'), undefined)

    byName('设置').props.onClick()
    await settle()
    assert.ok(byName('各布局的默认模型'))
    assert.equal(byName('Agent 发起'), undefined)
    byText('高级').props.onClick()
    render()
    assert.equal(byName('独立打开时'), undefined)
    assert.ok(byName('工作树位置'))
    byText('任务内请外援').props.onClick()
    render()
    assert.ok(byName('Agent 发起'))
    assert.ok(byName('默认窗口组合'))
    assert.equal(byName('独立打开时'), undefined)
    find(byName('设置分类'), node => node.type === 'button' && node.children.includes('网页对话')).props.onClick()
    render()
    byText('添加网站').props.onClick()
    render()
    change(byName('网站 1 名称'), '草稿网站')
    render()
    change(byName('网站 1 网址'), 'https://example.com')
    render()
    find(byName('设置分类'), node => node.type === 'button' && node.children.includes('常用')).props.onClick()
    render()
    find(byName('设置分类'), node => node.type === 'button' && node.children.includes('网页对话')).props.onClick()
    render()
    assert.equal(byName('网站 1 名称').props.value, '草稿网站')
    assert.equal(byName('网站 1 网址').props.value, 'https://example.com')
    assert.equal(storage.has('dsh-multipane.web-chat'), false)
    byText('保存设置').props.onClick()
    await settle()
    assert.equal(JSON.parse(storage.get('dsh-multipane.web-chat')).sites[0].name, '草稿网站')
    assert.equal(standaloneSettings.standaloneWorktree, undefined, 'saving other settings leaves the new default implicit')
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
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], 'unified-task')
    assert.equal(byName('新增窗口配置'), undefined)
    assert.ok(find(byName('主线'), (node) => node.props['data-multipane-native-conversation'] === 'B'))
    assert.ok(byText('等待官方子任务完成后汇总', 'span'))
    assert.ok(!byName('采用并继续 · 主线') || byName('采用并继续 · 主线').props.disabled, 'an active official child prevents adopting an unfinished mainline')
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
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byName('选中 主线 作为广播对象').props.checked, false)
    assert.equal(byName('选中 窗口 2 作为广播对象').props.checked, true)
    assert.equal(byName('选中 窗口 3 作为广播对象').props.checked, true)
    assert.equal(byName('采用并继续 · 主线').props.disabled, false, 'the completed mainline is selectable alongside assistants')
    const priorSinglePresentation = structuredClone(run)
    const requestsBeforeSingle = requests.length
    byName('窗口 3').props.onPointerDownCapture()
    render()
    byName('单窗口布局').props.onClick()
    await settle()
    assert.ok(byName('窗口 3'))
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(byName('主线'), undefined)
    assert.equal(byName('广播消息'), undefined)
    assert.equal(byName('单窗口布局').props['aria-pressed'], true)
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
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byText('请选择模型', 'span').props.title, modelError)
    assert.ok(byName('继续本次请求 · 窗口 2'))
    assert.equal(find(byName('窗口 2'), node => node.type === 'button' && node.children.includes('查看本次广播')), undefined)
    run = { ...run, routes: run.routes.map(route => route.id === 'a'
      ? { ...route, error: undefined, dispatches: [{ ...missingDispatch, error: undefined }] } : route) }
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byText('请选择模型', 'span'), undefined)
    assert.ok(byName('继续本次请求 · 窗口 2'))
    assert.equal(find(byName('窗口 2'), node => node.type === 'button' && node.children.includes('查看本次广播')), undefined)
    run = { ...run, routes: run.routes.map(route => route.id === 'a'
      ? { ...route, error: '连接中断', dispatches: [{ ...missingDispatch, error: '连接中断' }] } : route) }
    await [...intervals.values()].at(-1)()
    await settle()
    assert.ok(find(byName('窗口 2'), node => node.type === 'button' && node.children.includes('查看本次广播')))
    assert.ok(byText('连接中断', 'span'))
    run = beforeMissingModel
    await [...intervals.values()].at(-1)()
    await settle()
    byName('窗口 2 的工作树').props.onClick()
    await settle()
    const defaultsBeforeMode = JSON.stringify(standaloneSettings)
    change(byName('窗口 2 的本轮方式'), 'trial')
    await settle()
    assert.deepEqual(requests.filter(({ method }) => method === 'comparison.mode').at(-1).payload,
      { runId: run.id, routeId: 'a', mode: 'trial' })
    assert.equal(JSON.stringify(standaloneSettings), defaultsBeforeMode)
    assert.equal(byName('窗口 2 的本轮方式').props.value, 'trial')
    assert.equal(byName('主线 的本轮方式'), undefined)
    byName('窗口 2 的工作树').props.onClick()
    await settle()
    const nativeStart = requests.filter(({ method }) => method === 'comparison.start').at(-1).payload
    assert.equal(nativeStart.nativeWorkbench, true)
    assert.equal(nativeStart.requireGitChoice, true)
    assert.equal(nativeStart.question, '')
    byText('结果').props.onClick()
    await settle()
    assert.ok(byName('主线的结果'))
    assert.equal(byName('广播记录').props.value, '')
    assert.ok(byText('Later mainline reply', 'div'))
    change(byName('广播记录'), 'native-auto')
    render()
    assert.ok(byText('主线参考', 'h3'))
    assert.ok(byText('Original mainline reply', 'div'))
    assert.equal(byText('Later mainline reply', 'div'), undefined)
    assert.ok(byText(otherResult.replies[0], 'div'))
    assert.equal(find(byName('窗口 2 的结果'), node => node.type === 'details' && node.props.className?.includes('result-response')).props.open, true)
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
    const cleanupBeforeAdoption = requests.filter(({ method }) => method === 'comparison.cleanup.apply').length
    const applyBeforeAdoption = requests.filter(({ method }) => method === 'comparison.application.apply').length
    byName('采用并继续 · 窗口 2').props.onClick()
    await settle()
    assert.ok(byName('带回主线'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptsBefore,
      'task adoption does not select a candidate or collapse windows before the handoff')
    assert.ok(byName('主线的结果'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.apply').length, cleanupBeforeAdoption)
    assert.equal(requests.filter(({ method }) => method === 'comparison.application.apply').length, applyBeforeAdoption)
    assert.ok(byText('保留并采用'))
    assert.ok(byText('保留并采用').props.className.includes('primary'), 'keep is the default adoption action')
    assert.ok(byText('删除并采用'))
    assert.ok(byName('未选窗口删除范围'))
    assert.ok(byText('将回复和改动带回原主线，保存为上下文。你下次发言时再继续。', 'p'))
    taskHandoffUnconfirmed = true
    byText('保留并采用').props.onClick()
    await settle()
    assert.ok(byName('带回主线'))
    assert.equal(run.selection, undefined, 'an unconfirmed context record never changes the continuation')
    assert.equal(requests.some(({ method }) => method === 'comparison.task.adoption.cleanup.preview'), false,
      'cleanup cannot start before the mainline confirms receipt')
    byText('重新检查').props.onClick()
    await settle()
    byText('保留并采用').props.onClick()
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
    byText('结果').props.onClick()
    await settle()
    assert.ok(byName('回到主线继续 · 窗口 2'))
    assert.equal(find(byName('窗口 2 的结果'), node => node.type === 'button' && node.children.includes('预览并带回主线')), undefined,
      'task adoption has one handoff entry rather than a separate apply action')
    byText('对话').props.onClick()
    render()
    byName('三格布局').props.onClick()
    render()
    assert.ok(byName('窗口 2'))
    assert.ok(byName('窗口 3'))
    assert.ok(byName('广播消息'), 'cleanup stays reachable from conversations')
    assert.equal(byName('窗口 3 的结果'), undefined)
    const cleanupBefore = requests.filter(({ method }) => method === 'comparison.cleanup.apply').length
    byName('清理工作树').props.onClick()
    await settle()
    const cleanup = byName('清理预览')
    assert.ok(cleanup)
    assert.equal(run.routes[2].cleanedAt, undefined)
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.apply').length, cleanupBefore)
    find(cleanup, node => node.type === 'button' && node.children.some(child => typeof child === 'string' && child.startsWith('确认回收'))).props.onClick()
    await settle()
    assert.equal(run.routes[2].cleanedAt, date)
    assert.equal(run.routes[1].cleanedAt, undefined)

    const paired = saveProjectRun(makeRun({ entry: 'standalone', nativeWorkbench: true, id: 'saved-pair',
      sourceSessionId: 'saved-pair', sourceCwd: project, layout: 'triple', question: '讨论索引',
      routes: [{ ...standaloneRoutes[0], sessionId: 'paired-first', cwd: project, result: latest },
        { ...standaloneRoutes[1], phase: 'completed', result: latest,
          dispatches: [{ question: '讨论索引', phase: 'completed', result: first }] },
        { ...standaloneRoutes[1], id: 'c', title: '窗口 3', sessionId: 'paired-third', cwd: '/trees/third',
          workspace: { mode: 'create' }, allocatedWorktree: { path: '/trees/third', branch: 'assist/third', linked: { ready: true } } }] }))
    const oldPair = saveProjectRun(makeRun({ entry: 'standalone', id: 'old-pair', sourceSessionId: 'old-pair',
      sourceCwd: project, layout: 'dual', question: '历史双窗口', routes: standaloneRoutes }))
    const groupFor = (pair, hasConversation) => ({ id: pair.id, entry: pair.entry, layout: pair.layout,
      sourceSessionId: pair.sourceSessionId, sourceCwd: pair.sourceCwd, title: pair.question || '空白工作台',
      createdAt: pair.createdAt, updatedAt: pair.updatedAt, phase: pair.phase, hasConversation,
      members: pair.routes.map((route, index) => ({ sessionId: route.sessionId, title: '窗口 ' + (index + 1) })) })
    savedGroups = [groupFor(projectRun), groupFor(paired, true), groupFor(oldPair, true)]
    storage.delete('dsh-multipane:last-workbench:' + project)
    const groupedOpens = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    layout.selectPanel(null)
    await settle()
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('请外援工作台').props['data-comparison-run'], paired.id)
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, groupedOpens)
    assert.ok(byName('三格布局').props['aria-pressed'])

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

    byText('结果').props.onClick()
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
    byText('结果').props.onClick()
    render()
    change(byName('窗口 2 的结果版本'), 'latest')
    render()
    byText('预览并带回窗口 1').props.onClick()
    await settle()
    assert.ok(byText('带回窗口 1的预览', 'h3'))
    assert.ok(byText(' → 窗口 1', 'span'))
    assert.equal(byText(project, 'code').props.title, '窗口 1的目录')
    assert.equal(byText('确认带回窗口 1').props.disabled, false)
    saveProjectRun({ ...paired, routes: [{ ...paired.routes[0], sessionId: 'new-first', cwd: '/moved' }, ...paired.routes.slice(1)] })
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byText('确认带回窗口 1').props.disabled, true)
    assert.ok(byText('目标会话或目录已变化，请重新预览。', 'p'))
    saveProjectRun(paired)
    await [...intervals.values()].at(-1)()
    await settle()
    byText('重新预览').props.onClick()
    await settle()
    assert.ok(byText('+ standalone change', 'pre'))
    byText('确认带回窗口 1').props.onClick()
    await settle()
    assert.equal(focusedPane, '窗口 1')
    assert.equal(byName('窗口 2'), undefined)
    assert.ok(byText('改动已带回窗口 1。请在这里重新测试。', 'p'))
    assert.ok(byText('待验证', 'strong'))
    assert.equal(projectRuns.get(paired.id).routes[1].cleanedAt, undefined)
    byText('填入验收请求').props.onClick()
    await settle()
    assert.match(windowOneDraft, /已将「窗口 2」的结果带回窗口 1。/)
    assert.equal(windowOneDraft.split('\n').at(-1), 'npm test')
    projectRuns.get(paired.id).appliedResult.verification.status = 'passed'
    await [...intervals.values()].at(-1)()
    await settle()
    assert.ok(byText('验证通过', 'strong'))
    byText('结果').props.onClick()
    render()
    assert.ok(byText('已带回窗口 1', 'span'))
    const cleanupWrites = requests.filter(({ method }) => method === 'comparison.cleanup.apply').length
    byName('清理工作树').props.onClick()
    await settle()
    assert.ok(byText('确认回收 1 个目录 · 1.0 KiB'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.cleanup.apply').length, cleanupWrites)

    byName('工作台列表').props.onClick()
    await settle()
    byName('展开 历史双窗口').props.onClick()
    await settle()
    assert.ok(byName('收起 历史双窗口').props['aria-expanded'])
    find(screen, (node) => node.type === 'button' && node.props.title === '历史双窗口').props.onClick()
    await settle()
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], oldPair.id)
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
    layout.selectPanel('multipane')
    await settle()
    assert.equal(byName('方案对比工作台').props['data-comparison-run'], oldPair.id)
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, groupedOpens)

    const deletionRun = saveProjectRun(makeRun({ entry: 'standalone', nativeWorkbench: true, id: 'adoption-delete',
      sourceSessionId: 'adoption-delete', sourceCwd: project, layout: 'dual', question: '工作树删除确认', snapshotId: 'baseline',
      routes: [{ ...routeA, sessionId: 'delete-first', cwd: project }, { ...routeB, sessionId: 'delete-second', result: latest, repoRoot: routeB.cwd, allocatedWorktree: { path: routeB.cwd, linked: { ready: true } } }] }))
    savedGroups = [groupFor(deletionRun, true), ...savedGroups]
    byName('工作台列表').props.onClick()
    await settle()
    find(screen, node => node.type === 'button' && node.props.title === '工作树删除确认').props.onClick()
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
      saveProjectRun({ ...deletionRun, routes: [{ ...deletionRun.routes[0], ...unavailable }, deletionRun.routes[1]] })
      await [...intervals.values()].at(-1)()
      await settle()
      const unavailableAdoption = byName('采用并继续 · 窗口 1')
      assert.ok(!unavailableAdoption || unavailableAdoption.props.disabled, 'only a complete idle reply can be adopted')
      if (unavailable.phase) {
        assert.equal(unavailableAdoption, undefined, 'a previous completed reply must not hide the current running or failure status')
        const header = find(byName('窗口 1'), node => node.type === 'header')
        assert.ok(find(header, node => node.props.role === 'status' && node.props['data-phase'] === unavailable.phase))
      }
    }
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptionCallsBefore)
    saveProjectRun(deletionRun)
    await [...intervals.values()].at(-1)()
    await settle()
    const retainedBefore = structuredClone(projectRuns.get(deletionRun.id).routes[1])
    const cleanupRequestsBefore = requests.filter(({ method }) => /comparison\.(selection\.cleanup|cleanup\.)/.test(method)).length
    const completedHeader = find(byName('窗口 1'), node => node.type === 'header')
    assert.equal(find(completedHeader, node => node.props.role === 'status' && node.props['data-phase'] === 'completed'), undefined,
      'the adoption button replaces the completed status instead of adding a second header control')
    byName('采用并继续 · 窗口 1').props.onClick()
    await settle()
    assert.ok(byName('采用窗口'))
    assert.equal(projectRuns.get(deletionRun.id).selection, undefined, 'preview does not adopt or delete')
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, adoptionCallsBefore)
    assert.ok(byText('保留并继续').props.className.includes('primary'), 'keep is the primary choice')
    byText('保留并继续').props.onClick()
    await settle()
    assert.equal(byName('采用窗口'), undefined)
    assert.equal(focusedPane, '窗口 1')
    assert.deepEqual(projectRuns.get(deletionRun.id).routes[1], retainedBefore)
    assert.equal(byName('窗口 2'), undefined)
    assert.equal(byName('广播消息'), undefined)
    const adoptedHeader = find(byName('窗口 1'), node => node.type === 'header')
    assert.ok(find(adoptedHeader, node => node.props.role === 'status' && node.children.includes('已采用')))
    const selectedRun = projectRuns.get(deletionRun.id)
    saveProjectRun({ ...selectedRun, routes: selectedRun.routes.map((route, index) => index ? route : {
      ...route, result: { ...route.result, id: 'continued-after-adoption' },
    }) })
    await [...intervals.values()].at(-1)()
    await settle()
    assert.equal(byName('采用并继续 · 窗口 1'), undefined, 'continuing an adopted single window never asks the user to adopt it again')
    assert.equal(requests.filter(({ method }) => /comparison\.(selection\.cleanup|cleanup\.)/.test(method)).length, cleanupRequestsBefore + 1,
      'keep previews the choice without cleanup writes')
    assert.equal(requests.filter(({ method }) => method === 'comparison.select').at(-1).payload.cleanupFingerprint, undefined)

    for (const [id, previewFailure, stale, partial] of [
      ['adoption-delete-retry', true, true, false],
      ['adoption-delete-partial', false, false, true],
    ]) {
      const fixture = saveProjectRun({ ...deletionRun, id, sourceSessionId: id, question: id,
        routes: [...deletionRun.routes, ...(partial ? [{ ...routeB, id: 'c', title: '窗口 3', sessionId: 'protected-third', phase: 'running' }] : [])] })
      savedGroups = [groupFor(fixture, true), ...savedGroups]
      byName('工作台列表').props.onClick()
      await settle()
      find(screen, node => node.type === 'button' && node.props.title === id).props.onClick()
      await settle()
      adoptionPreviewFailure = previewFailure
      adoptionDeleteStale = stale
      const selectionsBefore = requests.filter(({ method }) => method === 'comparison.select').length
      byName('采用并继续 · 窗口 1').props.onClick()
      await settle()
      assert.ok(byName('采用窗口'))
      if (previewFailure) {
        assert.ok(byText('删除并继续').props.disabled)
        assert.equal(byText('保留并继续').props.disabled, false)
        assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, selectionsBefore)
        byText('重新预览').props.onClick()
        await settle()
      }
      assert.equal(byText('删除并继续').props.disabled, false)
      byText('删除并继续').props.onClick()
      await settle()
      if (stale) {
        assert.ok(byName('采用窗口'))
        assert.equal(projectRuns.get(id).selection, undefined)
        assert.ok(byText('删除并继续').props.disabled)
        const sentBeforeRepreview = requests.filter(({ method }) => method === 'comparison.select').length
        byText('重新预览').props.onClick()
        await settle()
        assert.equal(requests.filter(({ method }) => method === 'comparison.select').length, sentBeforeRepreview,
          'a refreshed preview never repeats deletion automatically')
        byText('删除并继续').props.onClick()
        await settle()
      }
      assert.equal(byName('采用窗口'), undefined)
      assert.equal(byName('广播消息'), undefined)
      assert.equal(projectRuns.get(id).selection.sessionId, 'delete-first')
      assert.equal(projectRuns.get(id).routes[1].purgedAt, date)
      if (partial) {
        assert.equal(projectRuns.get(id).routes[2].cleanedAt, undefined)
        assert.ok(find(screen, node => node.type === 'p' && node.children.some(child => typeof child === 'string' && child.includes('该窗口仍在执行'))))
      }
      assert.equal(requests.filter(({ method }) => method === 'comparison.select').at(-1).payload.cleanupFingerprint, `selection-cleanup-${id}`)
    }

    for (const [id, title, overrides] of [
      ['adoption-chat', '仅对话直接采用', { chatOnly: true, routes: [routeA, routeB].map(route => ({ ...route, cwd: project })) }],
      ['adoption-read-only', '只读方案直接采用', { entry: 'task', chatOnly: true, sourceSessionId: 'B', mainline,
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
      byText('结果').props.onClick()
      await settle()
      const candidateTitle = fixture.entry === 'task' ? '窗口 2' : '窗口 1'
      byName('采用并继续 · ' + candidateTitle).props.onClick()
      await settle()
      if (id === 'adoption-protected') {
        assert.ok(byName('采用窗口'))
        assert.ok(byText('删除并继续').props.disabled)
        byText('保留并继续').props.onClick()
        await settle()
      }
      if (fixture.entry === 'task') {
        assert.ok(byName('带回主线'))
        assert.equal(projectRuns.get(id).selection, undefined)
        byText('保留并采用').props.onClick()
        await settle()
        assert.equal(projectRuns.get(id).selection.sessionId, 'B')
        assert.equal(focusedPane, '主线')
      } else {
        assert.equal(projectRuns.get(id).selection.sessionId, routeA.sessionId)
        assert.ok(byText('已采用', 'span'))
      }
      assert.equal(byName('采用窗口'), undefined)
      assert.equal(byName('广播消息'), undefined)
      assert.ok(projectRuns.get(id).routes.every(route => !route.cleanedAt))
      assert.equal(requests.some(({ method, payload }) => method === 'comparison.selection.cleanup.preview' && payload.runId === id), id === 'adoption-protected')
      assert.equal(byText('开始实施'), undefined)
      if (id === 'adoption-chat') {
        gitStates.set(fixture.sourceCwd, { status: 'missing', cwd: fixture.sourceCwd, root: fixture.sourceCwd })
        const originalDispatches = structuredClone(projectRuns.get(id).routes[0].dispatches)
        byText('准备工作树').props.onClick()
        await settle()
        byText('预览首个提交').props.onClick()
        await settle()
        assert.equal(byText('仅打开对话'), undefined)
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

    for (const scenario of ['blocked', 'delete', 'retry']) {
      const id = `task-adopt-${scenario}`
      const title = `任务采纳清理 ${scenario}`
      const fixture = saveProjectRun(makeRun({ entry: 'task', nativeWorkbench: true, id, sourceSessionId: 'B',
        sourceCwd: project, layout: 'triple', question: title, snapshotId: 'baseline',
        mainline: { ...mainline, phase: 'completed', children: [] }, routes: [
          { ...routeB, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b', phase: 'completed', result: nativeResult },
          routeA, { ...routeB, title: '未选窗口', phase: 'completed', result: latest, workspace: { kind: 'project' } },
        ] }))
      savedGroups = [groupFor(fixture, true), ...savedGroups]
      layout.selectPanel('multipane')
      await settle()
      byName('工作台列表').props.onClick()
      await settle()
      find(screen, node => node.type === 'button' && node.props.title === title).props.onClick()
      await settle()
      taskCleanupBlocked = scenario === 'blocked'
      byName('采用并继续 · 窗口 2').props.onClick()
      await settle()
      assert.ok(byText('保留并采用').props.className.includes('primary'))
      assert.equal(byText('删除并采用').props.disabled, taskCleanupBlocked)
      assert.ok(byText('仅删除会话记录，目录及文件保留', 'span'))
      const scope = byName('未选窗口删除范围')
      assert.ok(find(scope, node => node.type === 'strong' && node.children.includes('未选窗口')))
      assert.equal(find(scope, node => node.type === 'strong' && node.children.includes('主线')), undefined)
      if (scenario === 'blocked') {
        assert.ok(byText('窗口仍在执行，暂不能删除', 'span'))
        byText('保留并采用').props.onClick()
        await settle()
        assert.equal(projectRuns.get(id).routes.length, 3)
        assert.equal(requests.filter(({ method }) => method === 'comparison.task.adoption.confirm').at(-1).payload.cleanupFingerprint, undefined)
      } else {
        const original = structuredClone(projectRuns.get(id))
        taskHandoffUnconfirmed = true
        byText('删除并采用').props.onClick()
        await settle()
        assert.deepEqual(projectRuns.get(id), original, 'handoff failure does not collapse or delete any window')
        assert.ok(byName('带回主线'))
        byText('重新检查').props.onClick()
        await settle()
        taskCleanupPartial = scenario === 'retry'
        byText('删除并采用').props.onClick()
        await settle()
        assert.equal(projectRuns.get(id).selection.sessionId, 'B')
        assert.equal(byName('带回主线'), undefined)
        assert.equal(byName('广播消息'), undefined)
        assert.equal(requests.filter(({ method }) => method === 'comparison.task.adoption.confirm').at(-1).payload.cleanupFingerprint, 'task-cleanup')
        if (scenario === 'retry') {
          assert.equal(projectRuns.get(id).routes.length, 3, 'failed deletion remains visible in the journal')
          assert.ok(byText('重试删除'))
          byName('工作台列表').props.onClick()
          await settle()
          find(screen, node => node.type === 'button' && node.props.title === title).props.onClick()
          await settle()
          assert.ok(byText('重试删除'), 'reopening derives the retry action from the persisted adoption journal')
          byText('重试删除').props.onClick()
          await settle()
          assert.equal(byText('重试删除'), undefined)
        }
        assert.deepEqual(projectRuns.get(id).routes.map(route => route.id), ['mainline', 'a'])
        assert.ok(projectRuns.get(id).taskAdoption.cleanup.completedAt)
      }
      taskCleanupBlocked = false
      assert.equal(requests.some(({ method, payload }) => method === 'comparison.task.adoption.cleanup.preview' && payload.runId === id), false)
    }

    const noGit = '/no-git-workbench'
    gitStates.set(noGit, { status: 'missing', cwd: noGit, root: noGit })
    const openCount = requests.filter(({ method }) => method === 'comparison.standalone.open').length
    projectMenu.resolve({ path: noGit })[0].run()
    await settle()
    assert.ok(byName('此项目还没有 Git 仓库'))
    assert.equal(requests.filter(({ method }) => method === 'comparison.standalone.open').length, openCount)
    byText('仅打开对话').props.onClick()
    await settle()
    assert.equal(projectRun.chatOnly, true)
    assert.ok(projectRun.routes.every(route => route.cwd === noGit))
    assert.ok(byText('仅对话 · 新增窗口共用项目目录', 'span'))
    const chatRunId = projectRun.id
    const chatSessions = projectRun.routes.map(route => route.sessionId)
    byName('三格布局').props.onClick()
    await settle()
    assert.equal(projectRun.id, chatRunId)
    assert.deepEqual(projectRun.routes.slice(0, 2).map(route => route.sessionId), chatSessions)
    assert.ok(byName('窗口 3'))
    byName('双格布局').props.onClick()
    await settle()
    assert.ok(byName('切换到双格布局'))
    assert.ok(byText('移出并切换').props.disabled)
    assert.ok(byName('窗口 3'))
    byText('取消').props.onClick()
    await settle()
    assert.equal(byName('切换到双格布局'), undefined)
    assert.equal(projectRun.routes[2].detachedAt, undefined)
    byName('双格布局').props.onClick()
    await settle()
    byName('移出 窗口 3').props.onChange({ currentTarget: { checked: true } })
    await settle()
    byText('移出并切换').props.onClick()
    await settle()
    assert.equal(byName('窗口 3'), undefined)
    assert.equal(byName('广播给 窗口 3'), undefined)
    assert.equal(byName('双格布局').props['aria-pressed'], true)
    assert.ok(byName('已移出的会话'))
    byName('加回 窗口 3').props.onClick()
    await settle()
    assert.ok(find(byName('窗口 3'), node => node.props['data-multipane-native-conversation'] === 'added-session-3'))
    byText('新建并行修改工作台').props.onClick()
    await settle()
    byText('预览首个提交').props.onClick()
    await settle()
    assert.ok(byName('确认首个 Git 提交'))
    assert.equal(requests.some(({ method }) => method === 'comparison.git.initial.commit'), false)
    const optionalFile = find(byName('首个提交的文件'), node => node.type === 'label' &&
      node.children.some(child => child?.type === 'code' && child.children.includes('optional.txt')))
    find(optionalFile, node => node.type === 'input').props.onChange({ currentTarget: { checked: false } })
    render()
    byText('初始化 Git 并打开').props.onClick()
    await settle()
    assert.equal(projectRun.chatOnly, undefined)
    assert.ok(projectRun.routes.every(route => route.cwd !== noGit))
    assert.equal(byText('仅对话 · 新增窗口共用项目目录', 'span'), undefined)

    run = makeRun({ id: 'task-needs-git', entry: 'task', nativeWorkbench: true, gitSetupRequired: true,
      phase: 'preparing', mainline, routes: [{ ...routeA, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b' },
        { ...routeB, cwd: undefined, phase: 'pending', error: undefined }] })
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.ok(byName('项目需要 Git 设置'))
    byText('取消').props.onClick()
    render()
    assert.ok(byName('主线'))
    byText('选择如何打开').props.onClick()
    render()
    byText('仅打开对话').props.onClick()
    await settle()
    assert.equal(run.chatOnly, true)
    assert.ok(byText('仅对话 · 新增窗口共用项目目录', 'span'))

    const mergeRun = saveProjectRun(makeRun({ entry: 'standalone', nativeWorkbench: true, id: 'git-merge-run',
      sourceSessionId: 'git-merge-run', sourceCwd: project, layout: 'dual', question: '采用窗口合入验证', gitWarning: 'dirty',
      mergeTarget: { cwd: project, branch: 'main', repositoryIdentity: 'repository-id' },
      selection: { routeId: 'a', sessionId: routeA.sessionId, resultId: 'latest' }, routes: [routeA, routeB] }))
    const main = { cwd: project, branch: 'main', head: 'abcdef012345' }
    const release = { cwd: '/release-worktree', branch: 'release', head: 'abcdef012345' }
    mergePreview = { source: { cwd: routeA.cwd, branch: 'candidate-a' }, target: main, targets: [main, release],
      commits: [{ id: 'abc12345', subject: 'Fix regression' }], files: ['module.ts'], truncated: false,
      canApply: false, status: 'target-dirty', reason: '目标分支有未提交改动。', fingerprint: 'merge-main', testStatus: 'passed' }
    savedGroups = [groupFor(mergeRun, true), ...savedGroups]
    layout.selectPanel(null)
    await settle()
    layout.selectPanel('multipane')
    await settle()
    byName('工作台列表').props.onClick()
    await settle()
    find(screen, node => node.type === 'button' && node.props.title === '采用窗口合入验证').props.onClick()
    await settle()
    assert.ok(byText('打开原项目目录'))
    assert.equal(byText('查看原目录改动'), undefined, 'a standalone workbench ID must not be opened as a native session')
    assert.equal(byName('广播消息'), undefined)
    byText('预览合入').props.onClick()
    await settle()
    assert.ok(byName('预览合入项目分支'))
    assert.ok(byText('目标分支有未提交改动。', 'p'))
    assert.equal(byText('确认合入'), undefined)
    change(byName('合入到分支'), 'release')
    await settle()
    assert.equal(requests.some(({ method }) => method === 'comparison.git.merge.apply'), false)
    byText('确认合入').props.onClick()
    await settle()
    assert.ok(byName('已合入项目分支'))
    byText('完成').props.onClick()
    await settle()
    assert.ok(byText('已合入 release', 'p'))
    assert.equal(byName('广播消息'), undefined)
    const mergeReceipt = { id: 'merge-receipt', routeId: 'a', decisionId: 'choice', fingerprint: 'reviewed',
      source: { cwd: routeA.cwd, branch: 'candidate-a', head: 'abc12345' }, target: { ...release, head: 'abc12345' },
      startedAt: date, appliedAt: date, status: 'applied', verification: { status: 'pending', sourceAtSeq: 10 } }
    saveProjectRun({ ...projectRuns.get(mergeRun.id), merges: [mergeReceipt] })
    await [...intervals.values()].at(-1)()
    await settle()
    byText('结果').props.onClick()
    await settle()
    assert.ok(byText('目标分支待复测', 'span'))
    saveProjectRun({ ...projectRuns.get(mergeRun.id), merges: [{ ...mergeReceipt, verification: { status: 'passed', sourceAtSeq: 10 } }] })
    await [...intervals.values()].at(-1)()
    await settle()
    assert.ok(byText('目标分支复测通过', 'span'))
    saveProjectRun({ ...projectRuns.get(mergeRun.id), merges: [{ ...mergeReceipt, targetChanged: true,
      verification: { status: 'passed', sourceAtSeq: 10 } }] })
    await [...intervals.values()].at(-1)()
    await settle()
    assert.ok(byText('目标代码已变化，需重新复测', 'span'))
    assert.equal(byText('目标分支复测通过', 'span'), undefined)

    run = makeRun({ id: 'git-merge-task', entry: 'task', nativeWorkbench: true, mainline, gitWarning: 'dirty',
      mergeTarget: { cwd: '/source/b', branch: 'main', repositoryIdentity: 'repository-id' },
      selection: { routeId: 'a', sessionId: routeA.sessionId, resultId: 'latest' }, routes: [
        { ...routeA, id: 'mainline', title: '主线', sessionId: 'B', cwd: '/source/b' }, routeA,
      ] })
    const source = { ...main, cwd: '/source/b' }
    mergePreview = { ...mergePreview, target: source, targets: [source], status: 'source-dirty', canApply: false,
      fingerprint: 'merge-task-main', reason: '所选窗口有未提交改动。', testCommand: 'npm test',
      uncommitted: { files: ['module.ts', 'new spec.ts'], truncated: false } }
    command.ui.run({ sessionId: 'B' })
    await settle()
    assert.ok(byText('新窗口从共同提交开始，不包含原目录的未提交改动。原目录及其改动会保留。', 'span'))
    byText('查看原目录改动').props.onClick()
    await settle()
    assert.equal(reviewedResources.at(-1), 'dsh-resource://forge-changes/B/local', 'dirty baseline review opens the original mainline')
    command.ui.run({ sessionId: 'B' })
    await settle()
    byText('预览合入').props.onClick()
    await settle()
    assert.equal(byText('确认合入'), undefined)
    assert.ok(byText('审阅所选窗口改动'))
    const writesBeforeCommitDraft = requests.filter(({ method }) => method === 'comparison.git.merge.apply' || method === 'comparison.followup').length
    const candidateDraftBefore = candidateDraft
    byText('填入提交请求').props.onClick()
    await settle()
    assert.ok(byName('窗口 2'))
    assert.equal(byName('广播消息'), undefined)
    assert.equal(byName('预览合入项目分支'), undefined)
    assert.ok(candidateDraft.startsWith(candidateDraftBefore + '\n\n'), 'commit request preserves the existing native draft')
    const commitDraft = candidateDraft.slice(candidateDraftBefore.length)
    assert.match(commitDraft, /module\.ts/)
    assert.match(commitDraft, /new spec\.ts/)
    assert.match(commitDraft, /不要.*推送|不.*推送/)
    assert.match(commitDraft, /不要.*合入|不.*合入/)
    assert.equal(requests.filter(({ method }) => method === 'comparison.git.merge.apply' || method === 'comparison.followup').length, writesBeforeCommitDraft,
      'preparing a native commit draft does not send a message or merge files')
    mergePreview = { ...mergePreview, status: 'ready', canApply: true, reason: undefined, uncommitted: undefined }
    byText('重新检查合入').props.onClick()
    await settle()
    byText('确认合入').props.onClick()
    await settle()
    const draftBeforeVerification = mainlineDraft
    const sendsBeforeVerification = requests.filter(({ method }) => method === 'comparison.followup').length
    byText('填入验收请求').props.onClick()
    await settle()
    assert.ok(find(byName('主线'), node => node.props['data-multipane-native-conversation'] === 'B'))
    assert.equal(run.selection.sessionId, 'candidate-a')
    assert.equal(byName('广播消息'), undefined)
    assert.equal(mainlineDraft.slice(draftBeforeVerification.length).split('npm test').length, 2)
    assert.equal(requests.filter(({ method }) => method === 'comparison.followup').length, sendsBeforeVerification)
  } finally {
    layout.selectPanel(null)
    render()
    disposers.reverse().forEach((dispose) => dispose())
  }
})

import type { ProjectWindowLocation } from './native-web-window.js'
import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import { nativeConflictResolution } from './conflict-resolution.js'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  adoptionRoundCandidates, comparisonAdoptionEligibility, hasPreparedRoundBinding, isNativeMainline,
  type ComparisonDismissCleanupItem, type ComparisonDismissCleanupResult, type ComparisonMergeIntegration, type ComparisonModel,
  type ComparisonProject, type ComparisonPrepare, type ComparisonResult, type ComparisonRoute, type ComparisonRun,
  type ComparisonWorkspaceChoice, type WorkbenchGroup,
} from '../../workbench-core/src/comparison-types.js'
import type { InitialGitPreview, WorkbenchGitState } from '../../workbench-core/src/comparison-git-setup.js'
import type { ScopedComparisonGitStatus } from '../../workbench-core/src/comparison-git-status.js'
import type { WindowCommitPreview } from '../../workbench-core/src/comparison-window-commit.js'
import type { IntegrationApplyResult, IntegrationPreview } from '../../workbench-core/src/comparison-git-merge.js'
import type { ComparisonWorktreeOptions } from '../../workbench-ui/src/comparison-worktree.js'
import { LAYOUT_PRESET_LIST, TASK_LAYOUT_CHOICES } from '../../workbench-core/src/layout.js'
import { verifiedTestStatus } from '../../workbench-core/src/test-evidence.js'
import type { WorkspaceApprovalRequest } from './pi-sandbox.js'
import type { PiSessionChanges } from './session-changes.js'
import { nativeDelivery } from './native-delivery.js'
import { nativeDialogs, oneLine } from './native-dialogs.js'
import { nativeLifecycle, nativeSessionTitle, type NativeSessionRow } from './native-lifecycle.js'
import { nativeSettings } from './native-settings.js'
import { comparisonPreferences } from '../../workbench-core/src/comparison-settings.js'
import { prepareBroadcastAttachments, type BroadcastFile } from '../../workbench-ui/src/broadcast-composer.js'
import { broadcastCacheId, busyRoutes, matchComparisonAttachments, resendableBroadcast } from '../../workbench-ui/src/comparison-client-helpers.js'
import { readNativeBroadcastFiles, sendNativeAttachmentBroadcast, type NativeBroadcastFiles } from './native-broadcast.js'

type NativeRequest = <T>(method: string, payload?: object, signal?: AbortSignal) => Promise<T>
interface NativeEntry {cwd: string; sessionId?: string; runId?: string; fresh?: boolean; openWeb?: () => Promise<void>; openProject?: (view: ProjectWindowLocation) => Promise<void>; broadcastFiles?: NativeBroadcastFiles; signal: AbortSignal}
type Approval = WorkspaceApprovalRequest & {id: string; sessionId: string}
const phases: Record<string, string> = {idle: '待发送', pending: '等待中', preparing: '正在准备', ready: '就绪',
  running: '运行中', completed: '已完成', failed: '失败', queued: '已排队', cancelled: '已取消', sent: '已发送',
  interrupted: '已中断', waiting_source: '正在等待来源会话', waiting_layout: '待确认布局', needs_attention: '需要处理',
  'not-sent': '未发送', 'needs-attachments': '需要附件', uncertain: '待核实', steered: '已插入当前轮次'}
const phaseLabel = (phase: string) => phases[phase] ?? phase
const label = (route: ComparisonRoute) => route.title + ' · ' + phaseLabel(route.phase) + (route.branch ? ' · ' + route.branch : '')
const activeRoutes = (run: ComparisonRun) => run.routes.filter(route => !route.detachedAt && !route.cleanedAt && !route.purgedAt && !route.releasedWorktree)
const revision = (run: ComparisonRun) => run.selection?.decisionId ?? run.selection?.selectedAt
const checkoutLabel = (checkout: ComparisonWorktreeOptions['worktrees'][number]) =>
  [checkout.branch, checkout.path, checkout.inUse && '关联窗口 ' + checkout.inUse].filter(Boolean).join(' · ')
function canCommitWindow(run: ComparisonRun, route: ComparisonRoute) {
  const allocation = route.allocatedWorktree
  return run.nativeWorkbench && allocation?.linked?.ready && route.branch &&
    allocation.branch === route.branch && allocation.createdBranch === route.branch &&
    route.repoRoot === allocation.path && !isNativeMainline(run, route) &&
    !run.restoration && !route.observedWorkspace && !route.workspaceTransition &&
    !route.implementationPreparation && !busyRoutes.has(route.phase)
}
function resultBody(result?: ComparisonResult) {
  if (!result) return '尚无本轮回复'
  return [...result.replies, ...(result.files?.length ? ['改动文件\n' + result.files.join('\n')] : []),
    ...result.tests.map(t => '测试 ' + verifiedTestStatus(t) + ' · ' + t.command + '\n' + t.output), result.note].filter(Boolean).join('\n\n')
}

export async function runPiWorkbench(ui: ExtensionUIContext, request: NativeRequest, entry: NativeEntry) {
  const {signal} = entry
  const {choose, many, read} = nativeDialogs(ui, signal)
  const call = <T>(method: string, payload: object = {}) => { signal.throwIfAborted(); return request<T>(method, payload, signal) }
  const notify = (message: string) => ui.notify(oneLine(message), 'info')
  const confirm = (title: string, message: string) => ui.confirm(title, message.split('\n').map(oneLine).join('\n'), {signal})
  const {handoff, reviewReceipt} = nativeDelivery({ui, signal, call, choose, many, read, notify, confirm})
  const lifecycle = nativeLifecycle({ui, call, choose, many, read, notify, confirm})
  const settings = () => nativeSettings({ui, signal, call, choose, notify})
  const action = (title: string, options: string[]) => choose(title, options, item => item)
  const lastLayoutKey = (cwd: string) => 'dsh-multipane:last-layout:' + cwd
  async function ensureGit(cwd: string) {
    const state = await call<WorkbenchGitState>('comparison.git.inspect', {cwd})
    if (state.status === 'ready') return true
    const preview = await call<InitialGitPreview>('comparison.git.initial.preview', {cwd})
    const files = await many('为 ' + preview.root + ' 选择首个 Git 提交的文件', preview.files,
      f => f.path + (f.staged ? ' · 已暂存' : ''), preview.files.filter(f => f.selected))
    if (!files || (preview.files.length > 0 && !files.length)) return false
    if (preview.requiredDirectory && !files.some(f => f.path.startsWith(preview.requiredDirectory + '/'))) {
      notify('请至少选中一个 ' + preview.requiredDirectory + ' 中的文件。'); return false
    }
    if (!await confirm('创建首个 Git 提交', [preview.root, ...files.map(f => f.path), '将从这个提交创建独立工作树。'].join('\n'))) return false
    await call('comparison.git.initial.commit', {cwd, fingerprint: preview.fingerprint, paths: files.map(f => f.path)})
    return true
  }

  async function project(extraPaths: readonly string[] = []) {
    const registered = await call<ComparisonProject[]>('comparison.projects')
    const projects = [...new Map([
      ...extraPaths.map(path => [path, {path, name:nativeSessionTitle({id:path, cwd:path})}] as const),
      ...registered.map(item => [item.path, item] as const),
    ]).values()]
    const choices = [{path:entry.cwd, name:'当前项目'}, ...projects.filter(p => p.path !== entry.cwd), {path:'', name:'输入项目绝对路径'}]
    const answer = await choose('选择项目', choices, p => p.name + (p.path ? ' · ' + p.path : ''))
    if (!answer) return
    if (answer.path) return answer.path
    const path = (await ui.input('项目绝对路径', entry.cwd, {signal}))?.trim()
    if (path && !isAbsolute(path)) throw new Error('请输入项目的绝对路径。')
    return path ? (await call<{path:string}>('comparison.project.register', {path})).path : undefined
  }

  async function open(task: boolean) {
    const cwd = task ? entry.cwd : await project()
    if (!cwd) return
    const prepared = task ? await call<ComparisonPrepare>('comparison.prepare', {sourceSessionId:entry.sessionId, nativeWorkbench:true}) :
      await call<ComparisonPrepare>('comparison.standalone.prepare', {cwd, nativeWorkbench:true})
    const preferences = comparisonPreferences(prepared.settings, true)
    const taskCount = preferences.taskWindowCount
    const storedLayouts = task ? undefined : await call<Record<string,string>>('api/browser/preferences').catch(() => undefined)
    const remembered = storedLayouts?.[lastLayoutKey(prepared.source.cwd)]
    const defaultLayout = preferences.defaultLayout === 'auto' ? 'dual' : preferences.defaultLayout
    const layoutId = LAYOUT_PRESET_LIST.find(layout => layout.id === remembered)?.id ?? defaultLayout
    const taskLayouts = [...TASK_LAYOUT_CHOICES].sort((a,b) => Number(b.count === taskCount) - Number(a.count === taskCount))
    const standaloneLayouts = [...LAYOUT_PRESET_LIST].sort((a,b) => Number(b.id === layoutId) - Number(a.id === layoutId))
    const layout = task ? await choose('窗口数量（含主线）', taskLayouts, l => l.count + ' 个窗口' + (l.count === taskCount ? ' · 默认' : '')) :
      await choose('窗口数量', standaloneLayouts, l => l.count + ' 个窗口' + (l.id === layoutId ? ' · 默认' : ''))
    if (!layout) return
    let readOnly = !prepared.capabilities.trial
    if ((!task && readOnly) || prepared.git?.status !== 'ready') {
      const choice = await action(prepared.capabilities.reason || '选择工作方式', [...(!readOnly ? ['创建 Git 起点并使用独立工作树'] : []), '仅讨论（只读）'])
      if (!choice) return
      readOnly = choice === '仅讨论（只读）'
    }
    if (task && readOnly && prepared.git?.status === 'ready' && !await confirm('使用只读候选窗口', prepared.capabilities.reason || '此平台当前仅支持只读讨论。')) return
    if (!readOnly && prepared.git?.status !== 'ready' && !await ensureGit(cwd)) return
    const payload = {nativeWorkbench: true, requireGitChoice: true, clientRequestId: randomUUID()}
    const run = task ? await call<ComparisonRun>('comparison.start', {...payload, sourceSessionId: entry.sessionId,
      windowCount: layout.count, startFrom:'latest-completed', ...(readOnly && {requireGitChoice:false}), mode:readOnly ? 'plan' : 'trial', question:''}) :
      await call<ComparisonRun>('comparison.standalone.open', {...payload, cwd, layout:layout.id, ...(readOnly && {chatOnly:true})})
    if (!task) await call('api/browser/preferences', {key:lastLayoutKey(run.sourceCwd), value:layout.id}).catch(() => {})
    return run.id
  }

  async function reviewCommits(run: ComparisonRun, route: ComparisonRoute) {
    const scope = {runId: run.id, routeId: route.id}
    const preview = await call<WindowCommitPreview>('comparison.git.commit.preview', scope)
    if (!preview.files.length) { notify('工作树没有可提交的文件。'); return }
    const files = await many('选择要提交的文件 · ' + preview.branch + ' @ ' + preview.head.slice(0, 12),
      preview.files, f => f.path + (f.deleted ? ' · 删除' : '') + (f.staged ? ' · 已暂存' : ''))
    if (!files?.length) return
    const message = (await ui.editor('Git 提交信息'))?.trim()
    if (!message || !await confirm('确认提交所选文件', [preview.branch + ' @ ' + preview.head, ...files.map(f => f.path), '', message].join('\n'))) return
    const result = await call<{branch: string; head: string}>('comparison.git.commit.apply',
      {...scope, fingerprint: preview.fingerprint, paths: files.map(f => f.path), message})
    notify('已提交到 ' + result.branch + ' · ' + result.head)
    return true
  }

  const readWorktrees = (run: ComparisonRun) => call<ComparisonWorktreeOptions>('comparison.worktree.list', {runId:run.id})

  async function changeWindowWorktree(run: ComparisonRun, route: ComparisonRoute) {
    const scope = {runId:run.id, routeId:route.id}
    async function setWorktree(workspace: ComparisonWorkspaceChoice) {
      const updated = await call<ComparisonRun>('comparison.worktree.set', {...scope, workspace})
      const bound = updated.routes.find(item => item.id === route.id)
      if (updated.id !== run.id || !bound?.cwd) throw new Error('宿主返回的工作树不属于当前窗口。')
      notify('窗口工作目录 · ' + checkoutLabel({branch:bound.branch, path:bound.cwd}))
    }
    if (route.workspaceTransition) {
      const answer = await action('此窗口有待完成的工作树切换', ['继续切换工作树', '取消这次切换'])
      if (answer === '继续切换工作树') await setWorktree(route.workspaceTransition.choice)
      if (answer === '取消这次切换' && await confirm('取消待完成的工作树切换', route.title)) {
        await call('comparison.worktree.cancel', scope)
      }
      return
    }
    const options = await readWorktrees(run)
    if (!options.git) { notify('此项目没有 Git 工作树。'); return }
    const root = route.repoRoot ?? route.cwd
    const available = options.worktrees.filter(tree => tree.path !== root)
    const checkedOut = new Set(options.worktrees.map(tree => tree.branch))
    const reserved = new Set(options.resumableBranches)
    const branches = route.repoRoot && route.repoRoot !== options.projectWorktree && route.repoRoot !== run.mergeTarget?.cwd &&
      !route.observedWorkspace ? (options.branches ?? []).filter(branch =>
        branch !== route.branch && !checkedOut.has(branch) && !reserved.has(branch)) : []
    const actions = [
      ...(available.length ? ['切换工作目录'] : []),
      ...(options.canCreate ? ['新建并切换工作树'] : []),
      ...(branches.length ? ['在当前目录切换分支'] : []),
    ]
    if (!actions.length) { notify('当前没有其他可选的工作树或本地分支。'); return }
    const choice = await action('窗口工作树 · ' + route.title, actions)
    if (choice === '切换工作目录') {
      const tree = await choose('选择工作目录', available, checkoutLabel)
      if (!tree) return
      const project = tree.path === options.projectWorktree
      const details = [route.title, tree.path, tree.branch, project ? '项目目录只读。' :
        tree.inUse && '此目录关联其他会话，共用时文件改动会相互影响。'].filter(Boolean).join('\n')
      if (await confirm('切换窗口工作目录', details)) {
        await setWorktree(project ? {mode:'current'} : {mode:'existing', path:tree.path})
      }
    }
    if (choice === '新建并切换工作树' && await confirm('新建并切换工作树', route.title + '\n使用工作台的工作树位置与命名设置。')) {
      await setWorktree({mode:'create'})
    }
    if (choice === '在当前目录切换分支') {
      const status = await call<ScopedComparisonGitStatus>('comparison.git.status', {...scope, includeTarget:false})
      const git = status.sessions[route.sessionId]
      if (!git || git.unavailable || status.source.sessionId !== route.sessionId || status.source.cwd !== route.cwd ||
          status.source.repoRoot !== route.repoRoot || status.source.branch !== route.branch) {
        notify('暂无法核对当前工作树，请刷新窗口后重试。')
        return
      }
      if (git.changed || git.shared) {
        notify(git.shared ? '其他会话正在使用此工作树。' : '当前工作树有未提交改动，请处理后再切换分支。')
        return
      }
      const branch = await choose('选择要切换的本地分支', branches, item => item)
      if (branch && await confirm('在当前目录切换分支', [route.repoRoot, git.branch ?? route.branch, '切换到 ' + branch].join('\n'))) {
        const updated = await call<ComparisonRun>('comparison.worktree.branch', {...scope, branch})
        if (updated.id !== run.id || updated.routes.find(item => item.id === route.id)?.branch !== branch) {
          throw new Error('宿主未确认窗口的新分支。')
        }
        notify('已切换到 ' + branch)
      }
    }
  }

  async function approve(run: ComparisonRun) {
    const all = await call<Approval[]>('api/approval/list')
    const routes = new Map(run.routes.map(route => [route.sessionId, route.title]))
    for (const record of run.integrations ?? []) if (record.targetSessionId) routes.set(record.targetSessionId, '目标验收会话')
    const pending = all.filter(a => routes.has(a.sessionId))
    if (!pending.length) { notify('该工作台没有待处理的审批。'); return }
    const item = await choose('选择待审批的工具操作', pending, a => routes.get(a.sessionId) + ' · ' + a.tool + ' · ' + a.target)
    if (!item) return
    if (!await read('工具调用详情', [{title: item.tool + ' · ' + item.cwd, text: item.target + '\n' + JSON.stringify(item.input, null, 2)}], true)) return
    const answer = await action('确认 ' + item.tool + ' · ' + item.target, ['允许这一次', '拒绝这一次'])
    if (answer) await call('api/approval/decide', {id:item.id, approved:answer === '允许这一次'})
  }

  async function selectModel(run: ComparisonRun, route: ComparisonRoute) {
    const {sessionId} = route
    const models = await call<Array<ComparisonModel & {name?: string}>>('api/models', {sessionId})
    if (!models.length) { notify('Pi 没有可用模型，请在 Pi 中配置提供方后重试。'); return false }
    const selection = await choose('为 ' + route.title + ' 选择模型', models, m => (m.name ?? m.model) + ' · ' + m.provider + '/' + m.model)
    if (!selection) return false
    await call(isNativeMainline(run, route) ? 'api/session/model' : run.entry === 'standalone'
      ? 'comparison.layout.model.select' : 'comparison.task.model.select', {sessionId, selection})
    return true
  }

  async function readConversation(sessionId: string, title: string, location: string) {
    const {events, streaming} = await call<{events: Array<{role: string; text: string}>; streaming?: string}>('api/session/get', {sessionId})
    const text = events.map(e => (e.role === 'user' ? '用户' : e.role === 'assistant' ? '助手' : e.role) + '\n' + e.text)
    if (streaming) text.push('正在回复\n' + streaming)
    await read(title, [{title:location, text:text.join('\n\n') || '还没有消息'}])
  }

  async function pane(run: ComparisonRun, route: ComparisonRoute) {
    if (!route.cwd && !route.releasedWorktree) {
      ui.setStatus('qask-window', '正在读取窗口准备状态…')
      try {
        const latest = await call<ComparisonRun>('comparison.get', {runId:run.id, view:'workbench'})
        const bound = latest.routes.find(r => r.id === route.id)
        if (!bound?.cwd) { notify(bound?.error ?? latest.waitReason ?? '窗口正在准备，请稍后刷新。'); return }
        route = bound
      } finally { ui.setStatus('qask-window', undefined) }
    }
    const sessionId = route.sessionId
    const released = Boolean(route.releasedWorktree || route.cleanedAt || route.purgedAt)
    const canChangeWorktree = run.nativeWorkbench && !isNativeMainline(run, route) && !route.detachedAt &&
      !run.dismissedAt && !run.restoration && !route.implementationPreparation &&
      !busyRoutes.has(route.phase)
    const choice = await action(label(route), ['阅读对话', ...(run.archivedAt || run.workbenchArchiveRollback ? [] : released ? (route.releasedWorktree ? ['重建此窗口的工作树'] : []) :
      ['发送消息', '选择模型', '查看工作树差异', ...(canCommitWindow(run,route) ? ['提交所选文件'] : []),
        ...(canChangeWorktree ? ['切换或新建工作树'] : []), '停止回复'])])
    switch (choice) {
      case '阅读对话': await readConversation(sessionId, route.title, route.branch ?? route.cwd ?? ''); break
      case '发送消息': {
        const text = (await ui.editor('发送到 ' + oneLine(route.title)))?.trim()
        if (text) { await call('api/session/send', {sessionId, text, mode:'queue'}); notify('已发送到 ' + route.title) }
        break
      }
      case '选择模型': await selectModel(run,route); break
      case '查看工作树差异': {
        const changes = await call<PiSessionChanges>('api/session/changes', {sessionId})
        const text = [changes.files.map(f => f.path).join('\n'), ...changes.patches.map(p => p.text),
          changes.truncated ? '差异预览已截断。' : ''].filter(Boolean).join('\n\n')
        await read('工作树差异 · ' + route.title, [{title:changes.branch ?? changes.cwd, text:text || '工作树干净。'}])
        break
      }
      case '提交所选文件': await reviewCommits(run, route); break
      case '切换或新建工作树': await changeWindowWorktree(run, route); break
      case '重建此窗口的工作树':
        if (await confirm('重建工作树并继续此窗口', route.title + '\n' + route.releasedWorktree!.path)) {
          await call('comparison.worktree.resume', {runId:run.id, routeId:route.id}); notify('工作树已重建。')
        }
        break
      case '停止回复':
        if (await confirm('停止当前回复', route.title)) await call('api/session/stop', {sessionId})
    }
  }

  async function compare(run: ComparisonRun) {
    const batches = [...run.broadcasts ?? []].reverse()
    const recent = {id: '', question:'每个窗口最近的回复'}
    const batch = batches.length ? await choose('选择要比较的回复', [...batches, recent], b => b.question) : recent
    if (!batch) return
    const participating = run.routes.filter(r => !r.detachedAt && (!batch.id || ('routeIds' in batch && (batch.routeIds as string[]).includes(r.id))))
    await read(batch.question, participating.map(route => {
      const dispatch = batch.id ? route.dispatches.find(d => d.broadcastId === batch.id) : undefined
      const result = batch.id ? dispatch?.result : route.result ?? route.restoredResult
      return {title: route.title + ' · ' + phaseLabel(dispatch?.phase ?? route.phase),
        text: result ? resultBody(result) : dispatch?.error ?? route.error ?? '尚无本轮回复'}
    }))
  }

  async function adopt(run: ComparisonRun) {
    const candidates = activeRoutes(run).filter(r => !isNativeMainline(run,r) && comparisonAdoptionEligibility(run, r) === 'eligible')
    if (!candidates.length) { notify('当前没有可采纳的新回复。'); return }
    const route = await choose('选择本轮要采纳的回复', candidates, label)
    if (!route) return
    const result = route.result ?? route.restoredResult
    if (!await read('采纳前核对回复', [{title: label(route), text: resultBody(result)}], true)) return
    if (!await confirm('采纳这个窗口，继续对话', label(route))) return
    await call('comparison.select', {runId: run.id, routeId: route.id, resultId: result?.id,
      continueCurrent:true, expectedDecisionId: revision(run) ?? null})
    notify('已采纳 ' + route.title + '。可在此分支上继续多窗口对话，或预览合入主线。')
  }

  async function nextRound(run: ComparisonRun, routeIds?: string[]) {
    const decisionId = revision(run)
    if (!decisionId) return run
    const round = run.adoptionRound
    const candidates = adoptionRoundCandidates(run).filter(route => !routeIds || routeIds.includes(route.id))
    if (round?.decisionId === decisionId && candidates.length > 0 &&
        candidates.every(route => hasPreparedRoundBinding(round, route))) return run
    const scope = {runId:run.id, decisionId}
    ui.setStatus('qask-round', run.chatOnly ? '正在准备下一轮对话…' : '正在从已采纳的版本准备独立工作树…')
    let pending = false, finished = false
    const poll = setInterval(async () => {
      if (pending || finished || signal.aborted) return
      pending = true
      try {
        const progress = await call<{readyCount:number; total:number; activeRoute?:{title:string}}>('comparison.round.progress', scope)
        if (!finished && !signal.aborted && progress) ui.setStatus('qask-round', oneLine('正在准备工作树 ' +
          progress.readyCount + '/' + progress.total + (progress.activeRoute ? ' · ' + progress.activeRoute.title : '')))
      } catch { /* The preparation response reports its own error. */ }
      finally { pending = false }
    }, 650)
    try {
      const prepared = await call<ComparisonRun>('comparison.round.prepare', {...scope, ...(routeIds && {routeIds})})
      if (!routeIds) {
        const waiting = prepared.routes.filter(route => prepared.adoptionRound?.bindings[route.id]?.waiting).map(route => route.title)
        if (waiting.length) notify('等待「' + waiting.join('、') + '」完成当前任务或工作树操作，再继续准备本轮窗口。')
      }
      return prepared
    }
    finally { finished = true; clearInterval(poll); ui.setStatus('qask-round', undefined) }
  }

  const attachmentProgress = (done: number, total: number) => ui.setStatus('qask-broadcast', `正在上传附件 ${done}/${total}…`)
  async function chooseBroadcastFiles(cwd: string, title: string) {
    const paths = await ui.editor(oneLine(title + ' · 每行一个路径，相对目录 ' + cwd))
    if (paths !== undefined) return readNativeBroadcastFiles(paths, cwd, signal)
  }

  async function broadcast(run: ComparisonRun, advanced = false) {
    const decisionId = revision(run)
    const candidates = decisionId ? adoptionRoundCandidates(run) : activeRoutes(run)
    if (!candidates.length) { notify('没有可接收广播的窗口。'); return }
    const recipients = await many('选择广播窗口', candidates, label, candidates)
    if (!recipients?.length) return
    const modes = [{title: '按顺序排队', mode: 'queue'}, {title: '引导当前轮次', mode: 'steer'}] as const
    const mode = advanced ? (await choose('选择投递方式', modes, option => option.title))?.mode : 'queue'
    if (!mode) return
    const text = (await ui.editor('广播给 ' + recipients.map(r => oneLine(r.title)).join('、')))?.trim()
    if (text === undefined) return
    const files = advanced ? await chooseBroadcastFiles(run.sourceCwd, '添加附件（可留空）') : []
    if (!files || (!text && !files.length)) return
    if (decisionId) {
      const prepared = await nextRound(run, recipients.map(route => route.id))
      const round = prepared.adoptionRound
      const pending = recipients.filter(route => !round || round.decisionId !== decisionId ||
        !prepared.routes.some(current => current.id === route.id && hasPreparedRoundBinding(round, current)))
      if (pending.length) {
        throw new Error('「' + pending.map(route => route.title).join('、') + '」尚未就绪。请等当前任务和工作树操作结束后重试。')
      }
    }
    const submission = {runId:run.id, routeIds:recipients.map(r => r.id), text, mode,
      clientRequestId: randomUUID(), ...(decisionId && {roundDecisionId:decisionId})}
    let sent: ComparisonRun
    try {
      sent = files.length && entry.broadcastFiles
        ? await sendNativeAttachmentBroadcast(call, submission, files, entry.broadcastFiles, signal, attachmentProgress)
        : await call<ComparisonRun>('comparison.followup', submission)
    } finally { ui.setStatus('qask-broadcast', undefined) }
    const statuses = sent.routes.filter(r => submission.routeIds.includes(r.id)).map(r => {
      const dispatch = r.dispatches.find(d => d.broadcastId === submission.clientRequestId)
      return r.title + ' · ' + phaseLabel(dispatch?.phase ?? r.phase) + (dispatch?.error ? ' · ' + dispatch.error : '')
    })
    notify(statuses.join('；'))
  }

  const failedBroadcasts = (run: ComparisonRun) => activeRoutes(run).flatMap(route => {
    const latest = new Map(route.dispatches.flatMap(dispatch => dispatch.broadcastId
      ? [[dispatch.broadcastId, dispatch] as const] : []))
    return Array.from(latest, ([broadcastId, dispatch]) => ({broadcastId, route, dispatch}))
      .filter(({dispatch}) => !dispatch.result && !dispatch.pendingReply && resendableBroadcast.has(dispatch.phase) &&
        (!dispatch.hasAttachments || Boolean(entry.broadcastFiles)))
  })

  async function retryBroadcast(run: ComparisonRun) {
    const target = await choose('选择要核对或补发的消息', failedBroadcasts(run), ({route,dispatch}) =>
      route.title + ' · ' + phaseLabel(dispatch.phase) + ' · ' + dispatch.question + (dispatch.error ? ' · ' + dispatch.error : ''))
    if (!target) return
    const refreshed = await call<ComparisonRun>('comparison.get', {runId:run.id, view:'workbench'})
    const current = failedBroadcasts(refreshed).find(({route, dispatch}) => route.id === target.route.id &&
      route.sessionId === target.route.sessionId && dispatch.id === target.dispatch.id)
    if (!current) { notify('原消息已有投递进度或窗口已切换，请核对后再操作。'); return }
    const {broadcastId, route, dispatch} = current
    let files: readonly BroadcastFile[] = []
    if (dispatch.hasAttachments) {
      const transport = entry.broadcastFiles!
      const manifest = refreshed.broadcasts?.find(batch => batch.id === broadcastId)?.attachments
      if (!manifest?.length) throw new Error('此历史广播缺少原附件清单，请在对应窗口重新发送。')
      const key = broadcastCacheId(run.id, broadcastId)
      const cached = await transport.cache.load(key).catch(() => undefined)
      let matched = cached && await matchComparisonAttachments(manifest, cached)
      if (!matched) {
        const selected = await chooseBroadcastFiles(run.sourceCwd, '重新选择本次广播的原附件')
        if (!selected) return
        matched = await matchComparisonAttachments(manifest, selected)
        if (!matched) throw new Error('所选文件与本次广播的原附件不一致。')
        await transport.cache.save(key, matched).catch(() => {})
      }
      files = matched
    }
    if (dispatch.phase === 'uncertain' && !await confirm('核对后继续此广播',
      '宿主尚未确认这条消息的状态。核对「' + route.title + '」的原生对话后再继续。')) return
    try {
      const uploaded = await prepareBroadcastAttachments(entry.broadcastFiles?.upload, [route], files, signal, attachmentProgress)
      const next = await call<ComparisonRun>('comparison.followup.retry', {runId:run.id, routeId:route.id,
        broadcastId, dispatchId:dispatch.id, attachmentReceipts:uploaded.attachmentReceipts[route.id],
        uploadError:uploaded.errors[route.id]})
      const updated = next.routes.find(item => item.id === route.id)?.dispatches.filter(item => item.broadcastId === broadcastId).at(-1)
      if (updated) notify(route.title + ' · ' + phaseLabel(updated.phase) + (updated.error ? ' · ' + updated.error : ''))
    } finally { ui.setStatus('qask-broadcast', undefined) }
  }

  async function integrate(run: ComparisonRun) {
    const routes = activeRoutes(run).filter(r => !isNativeMainline(run,r) && r.cwd && r.cwd !== run.mergeTarget?.cwd)
    if (!routes.length) { notify('没有可合入的窗口工作树。'); return }
    const sources = await many('按合入顺序选择来源窗口', routes, label)
    if (!sources?.length) return
    const scope = {runId:run.id, routeIds:sources.map(r => r.id)}
    let merge: ComparisonMergeIntegration | undefined
    const mergeScope = () => merge ? {...scope, merge} : scope
    const readPreview = () => call<IntegrationPreview>('comparison.git.integration.preview', mergeScope())
    let preview = await readPreview()
    const defaultTarget = preview.target
    const targets = preview.targets ?? []
    const isDefault = (target: (typeof targets)[number]) => target.cwd === defaultTarget.cwd && target.branch === defaultTarget.branch
    if (targets.length > 1 || (targets.length === 1 && !isDefault(targets[0]))) {
      const target = await choose('选择合入目标分支（须已在工作树检出）', targets, item =>
        item.branch + ' · ' + item.cwd + (isDefault(item) ? ' · 默认目标' : ''))
      if (!target) return
      if (!isDefault(target)) {
        merge = {targetBranch:target.branch, targetCwd:target.cwd}
        preview = await readPreview()
      }
    }
    for (;;) {
      const statuses = {clean:'可合入', included:'目标已包含', conflict:'存在冲突', unavailable:'不可用'}
      const steps = preview.steps.map(s => [s.label + ' · ' + (s.branch ?? '') + ' @ ' + s.commit, statuses[s.status], s.reason,
        ...s.commits?.map(c => c.id + ' ' + c.subject) ?? [], ...s.files, ...(s.truncated ? ['文件列表已截断'] : [])].filter(Boolean).join('\n'))
      const dirty = preview.uncommitted
      const dirtyFiles = dirty && ['未提交改动 · ' + dirty.cwd, ...dirty.files, dirty.truncated && '文件列表已截断'].filter(Boolean).join('\n')
      if (!await read('合入预览', [{title: '目标 ' + (preview.target.branch ?? '') + ' @ ' + preview.target.head,
        text:[preview.target.cwd, ...steps, preview.reason, dirtyFiles].filter(Boolean).join('\n\n')}], true)) return
      if (preview.canApply || !dirty || dirty.cwd === preview.target.cwd) break
      const route = sources.find(item => (item.cwd === dirty.cwd || item.repoRoot === dirty.cwd) &&
        (!dirty.sessionId || dirty.sessionId === item.sessionId))
      if (!route || !canCommitWindow(run,route)) break
      const answer = await action('「' + route.title + '」有未提交改动', ['选择文件并提交', '返回'])
      if (answer !== '选择文件并提交' || !await reviewCommits(run,route)) return
      preview = await readPreview()
    }
    if (!preview.canApply) {
      const conflicts = preview.steps.filter(step => step.status === 'conflict')
      const targets = sources.filter(route => conflicts.some(step => step.ref === route.id))
      if (!targets.length) return
      const route = await choose('选择处理冲突的窗口（Esc 返回）', targets, label)
      if (!route) return
      const step = conflicts.find(candidate => candidate.ref === route.id)!
      const plan = nativeConflictResolution(preview, step, route.repoRoot ?? route.cwd)
      if (!plan?.prompt) { notify(plan?.waiting ?? '无法核对冲突对应的工作树和提交。'); return }
      if (!await read('在 Git 准备冲突文件', [{title:label(route),text:plan.instructions.join('\n\n')}], true)) return
      const state = await call<{ready:boolean}>('comparison.git.conflict.ready', {
        runId:run.id, routeId:route.id, sourceHead:step.commit, targetHead:preview.target.head,
      })
      if (!state.ready) { notify('未在所选窗口找到这次预览对应的 Git 冲突。请核对工作树和提交。'); return }
      if (!await selectModel(run,route)) return
      const text = await ui.editor('发送给 ' + oneLine(route.title) + ' 的冲突处理请求', plan.prompt)
      if (text?.trim()) {
        await call('api/session/send', {sessionId:route.sessionId, text:text.trim(), mode:'queue'})
        notify('已交给 ' + route.title + ' 处理，完成后请重新预览合入。')
      }
      return
    }
    if (!await confirm('按预览合入所选窗口', sources.map(r => r.title).join(' → ') + '\n目标 ' +
      preview.target.branch + ' @ ' + preview.target.head + '\n' + preview.target.cwd)) return
    const result = await call<IntegrationApplyResult>('comparison.git.integration.apply', {...mergeScope(), fingerprint:preview.fingerprint})
    notify([result.applied ? '已合入目标分支 ' + (result.target?.branch ?? preview.target.branch) : '合入未完成。',
      result.target?.head, result.error, result.warning].filter(Boolean).join(' · '))
  }

  async function cleanupMergedWorktrees(run: ComparisonRun) {
    const receipts = (run.integrations ?? []).filter(receipt => receipt.sources.some(source => source.worktree)).reverse()
    const receipt = await choose('选择要清理所属工作树的合入回执', receipts, item =>
      item.sources.map(source => source.label).join(' + ') + ' → ' + item.target.branch + ' @ ' + item.after.slice(0,12))
    if (!receipt) return
    const worktrees = receipt.sources.flatMap(source => source.worktree ? [source.worktree.path] : [])
    if (!await read('核对已合入的工作树', [{title:receipt.target.cwd, text:worktrees.join('\n') +
      '\n\n只清理仍符合本次合入回执的工作树，保留分支和对话。'}], true)) return
    if (!await confirm('清理已合入的工作树', worktrees.join('\n'))) return
    const result = await call<{removed:string[]; kept:Array<{routeId:string; reason:string}>}>('comparison.git.integration.cleanup',
      {runId:run.id, integrationId:receipt.id})
    notify(['已删除 ' + result.removed.length + ' 棵工作树。', ...result.kept.map(item =>
      (receipt.sources.find(source => source.routeId === item.routeId)?.label ?? item.routeId) + ' · ' + item.reason)].join('；'))
  }

  async function cleanup(run: ComparisonRun) {
    const scope = {runId: run.id, routeId: run.selection!.routeId, decisionId: revision(run)}
    const preview = await call<{items: ComparisonDismissCleanupItem[]}>('comparison.adoption.cleanup.preview', scope)
    const available = preview.items.filter(item => item.canRemove && item.fingerprint && !item.directoryRemoved)
    if (!available.length) { notify(preview.items.map(i => i.title + ' · ' + (i.reason ?? '已处理')).join('；') || '没有可清理的其他工作树。'); return }
    const selected = await many('选择要永久删除的工作树', available, i => i.title + ' · ' + i.path)
    if (!selected?.length) return
    const removable = selected.filter(i => i.canDeleteBranch && i.branch && i.branchFingerprint)
    const branches = removable.length ? await many('同时删除哪些本地分支？', removable, i => i.branch!) : []
    if (!branches) return
    const receipt = selected.map(i => i.path + (branches.includes(i) ? ' · 删除分支 ' + i.branch : ' · 保留分支 ' + (i.branch ?? '')))
    if (!await confirm('确认永久清理', receipt.join('\n'))) return
    const items = selected.map(i => ({routeId:i.routeId, fingerprint:i.fingerprint,
      ...(branches.includes(i) && {branchFingerprint:i.branchFingerprint})}))
    const result = await call<{results:ComparisonDismissCleanupResult[]}>('comparison.adoption.cleanup.apply',
      {...scope, items, recheck:true, operationId:randomUUID()})
    notify(result.results.map(r => r.path + ' · ' + (r.directoryRemoved ? '目录已删除' : r.reason ?? '目录保留') +
      (r.branchDeleted ? ' · 分支已删除' : '')).join('；'))
  }

  async function manageWorktrees(run: ComparisonRun) {
    const result = await readWorktrees(run)
    if (!result.worktrees.length && !result.canCreate) { notify('此项目没有 Git 工作树。'); return }
    const tree = await choose('项目 Git 工作树', [...result.worktrees, ...(result.canCreate ? [{path:''}] : [])],
      item => item.path ? checkoutLabel(item) : '新建工作树')
    if (!tree) return
    if (!tree.path) {
      if (!await confirm('新建项目工作树', run.sourceCwd + '\n使用项目当前提交以及工作台的工作树位置与命名设置。')) return
      const created = await call<{path:string; branch:string}>('comparison.worktree.create', {runId:run.id, workspace:{mode:'create'}})
      notify('已新建工作树 · ' + checkoutLabel(created))
      return
    }
    if (!tree.cleanupId) { notify('此工作树受到保护：' + tree.path); return }
    await lifecycle.cleanupCheckout(run.sourceCwd, tree.cleanupId, tree.path)
  }

  async function manageProjects() {
    const [groups, sessions] = await Promise.all([
      call<WorkbenchGroup[]>('comparison.workbenches', {archiveFilter:'all', includePending:true}),
      call<NativeSessionRow[]>('api/sessions'),
    ])
    const cwd = await project([...groups.map(group => group.sourceCwd), ...sessions.map(row => row.cwd)])
    if (!cwd) return
    const projectGroups = await call<WorkbenchGroup[]>('comparison.workbenches', {cwd, archiveFilter:'all', includePending:true})
    const memberIds = new Set(projectGroups.flatMap(group => group.members.filter(member => !member.unavailable).map(member => member.sessionId)))
    const projectSessions = sessions.filter(row => row.cwd === cwd || memberIds.has(row.id))
    const section = await action(cwd, ['项目工作台', '项目会话', '管理工作树'])
    if (section === '管理工作树') { await lifecycle.cleanupProject(cwd); return }
    if (!section) return
    const filter = await action(section, ['未归档', '已归档', '全部'])
    if (!filter) return
    const matches = (archived: boolean) => filter === '全部' || archived === (filter === '已归档')
    if (section === '项目工作台') {
      const records = projectGroups.filter(group => matches(Boolean(group.archivedAt)))
      if (!records.length) { notify('此项目没有符合筛选条件的工作台。'); return }
      const group = await choose(section, records, item => item.title +
        (item.deletionPending ? ' · 待删除' : item.archivedAt ? ' · 已归档' : ''))
      if (group && await lifecycle.groupActions(group, {showOpen:true}) === 'open') return group.id
      return
    }
    const rows = projectSessions.filter(row => matches(Boolean(row.archived)))
    if (!rows.length) { notify('此项目没有符合筛选条件的会话。'); return }
    const row = await choose(section, rows, item => nativeSessionTitle(item) + (item.archived ? ' · 已归档' : ''))
    if (!row) return
    const title = nativeSessionTitle(row)
    const choice = await action(title, ['阅读对话', ...(!row.archived && row.origin !== 'subagent' ? ['发送消息'] : []),
      row.archived ? '恢复会话' : '归档会话', '永久删除会话'])
    switch (choice) {
      case '阅读对话': await readConversation(row.id, title, row.cwd); break
      case '发送消息': {
        const text = (await ui.editor('发送到 ' + oneLine(title)))?.trim()
        if (text) { await call('api/session/send', {sessionId:row.id, text, mode:'queue'}); notify('已发送到 ' + title) }
        break
      }
      case '恢复会话':
      case '归档会话': await lifecycle.changeSessionArchive(row); break
      case '永久删除会话': await lifecycle.remove('session', row.id, title); break
    }
  }

  async function home() {
    for (;;) {
      const [byProject, connected, prefs] = await Promise.all([
        call<WorkbenchGroup[]>('comparison.workbenches', {cwd:entry.cwd, includePending:true}),
        entry.sessionId ? call<WorkbenchGroup[]>('comparison.workbenches', {sessionId:entry.sessionId, includePending:true}) : [],
        call<Record<string,string>>('api/browser/preferences'),
      ])
      const groups = [...new Map([...connected, ...byProject].map(group => [group.id, group])).values()]
      async function lastDraft(cwd: string, records: WorkbenchGroup[]) {
        const lastId = prefs['dsh-multipane:last-workbench:' + cwd]
        if (!lastId || records.some(g => g.id === lastId)) return
        const run = await call<ComparisonRun>('comparison.get', {runId:lastId, view:'workbench'}).catch(() => undefined)
        if (run && !run.archivedAt && !run.dismissedAt && !run.workbenchDeletion && run.sourceCwd === cwd) {
          return {id:run.id, title:run.workbenchName || '上次打开的工作台', updatedAt:run.updatedAt, archivedAt:undefined}
        }
      }
      const last = await lastDraft(entry.cwd,groups)
      const choices = [...(last ? [{title:'继续 ' + last.title, id:last.id}] : []),
        ...groups.filter(g => !g.deletionPending).map(g => ({title:'继续 ' + g.title + ' · ' + g.members.length + ' 个窗口', id:g.id})),
        ...(entry.sessionId ? [{title:'从当前 Pi 对话创建工作台', id:'task'}] : []),
        {title:'新建独立工作台', id:'new'}, {title:'管理项目工作台、会话和工作树', id:'manage'},
        {title:'恢复其他项目的工作台', id:'restore'}, {title:'工作台设置', id:'settings'},
        ...(entry.openProject ? [{title:'图形工作台', id:'graphical'}] : []),
        ...(entry.openWeb ? [{title:'网页对话', id:'web'}] : [])]
      const selected = await choose('请外援 · ' + entry.cwd, choices, item => item.title)
      if (selected?.id === 'manage' || selected?.id === 'settings') {
        try {
          if (selected.id === 'settings') await settings()
          else {
            const id = await manageProjects()
            if (id) return id
          }
        } catch (error) {
          if (signal.aborted) return
          ui.notify(oneLine(error instanceof Error ? error.message : String(error)), 'error')
        }
        // Management may archive or remove a previously listed group. Refresh the home menu.
        continue
      }
      if (!selected) return
      if (selected.id === 'graphical') { await entry.openProject?.({cwd:entry.cwd, sessionId:entry.sessionId}); return }
      if (selected.id === 'web') { await entry.openWeb?.(); return }
      if (selected.id === 'task' || selected.id === 'new') return open(selected.id === 'task')
      if (selected.id !== 'restore') return selected.id
      const cwd = await project()
      if (!cwd) return
      const records = await call<WorkbenchGroup[]>('comparison.workbenches', {cwd, archiveFilter:'all'})
      const draft = await lastDraft(cwd,records)
      const available = records.filter(record => !record.deletionPending)
      const history = draft ? [draft,...available] : available
      if (!history.length) { notify('该项目没有历史工作台。'); return }
      const record = await choose('恢复项目工作台', history, g => (g.archivedAt ? '已归档 · ' : '') + g.title + ' · ' + g.updatedAt)
      if (!record) return
      if (record.archivedAt) {
        if (!await confirm('恢复已归档工作台', record.title)) return
        await lifecycle.changeGroupArchive(record, false)
      }
      return record.id
    }
  }

  let runId = entry.runId ?? (entry.fresh ? await open(false) : await home())
  let remembered: string | undefined
  while (runId && !signal.aborted) {
    const run = await call<ComparisonRun>('comparison.get', {runId, view:'workbench', includePreparationProgress:true})
    if (remembered !== runId && !run.archivedAt && !run.workbenchDeletion) {
      remembered = runId
      await call('api/browser/preferences', {key:'dsh-multipane:last-workbench:' + run.sourceCwd, value:runId}).catch(() => {})
    }
    const routes = run.routes.filter(r => !r.detachedAt)
    const editable = !run.archivedAt && !run.workbenchArchiveRollback && !run.workbenchDeletion
    const options = [...(editable ? [...(run.waitingLayout ? ['确认窗口数量'] : []), ...(run.gitSetupRequired ? ['准备项目 Git'] : []),
      '打开窗口', '广播消息', ...(entry.broadcastFiles ? ['广播附件或引导当前轮次'] : []),
      ...(failedBroadcasts(run).length ? ['核对或补发广播'] : []), '比较回复', '采纳本轮回复', ...(run.entry === 'task' ? ['将结果带回原 Pi 对话'] : []),
      ...(run.integrations?.length ? ['合入回执与目标复测'] : []),
      ...(run.integrations?.some(receipt => receipt.sources.some(source => source.worktree)) ? ['清理已合入的工作树'] : []),
      ...(run.selection && run.mergeTarget && !run.chatOnly ? ['在此分支上继续多窗口对话', '清理其他窗口工作树'] : []),
      ...(run.mergeTarget ? ['合入所选窗口'] : []), '处理工具审批'] :
      run.workbenchDeletion ? [] : ['打开窗口', '比较回复']),
      '管理当前工作台', ...(editable ? ['管理项目 Git 工作树'] : []),
      ...(entry.openProject && !run.workbenchDeletion ? ['图形工作台'] : []), ...(entry.openWeb ? ['网页对话'] : []),
      '工作台设置', '刷新状态', '切换工作台', '返回 Pi']
    const selected = await action((run.workbenchName || '请外援') + ' · ' + phaseLabel(run.phase) +
      (run.waitReason ? ' · ' + run.waitReason : ''), options)
    try {
      switch (selected) {
        case undefined: case '返回 Pi': return
        case '确认窗口数量': {
          const layout = await choose('本次窗口数量（含主线）', TASK_LAYOUT_CHOICES, l => l.count + ' 个窗口')
          if (layout) await call('comparison.confirmLayout', {runId, layout:layout.id})
          break
        }
        case '准备项目 Git': {
          const mode = await action('选择工作方式', ['创建 Git 起点并使用独立工作树', '仅讨论（只读）'])
          if (mode && (mode === '仅讨论（只读）' || await ensureGit(run.sourceCwd))) {
            await call('comparison.git.launch', {runId, chatOnly:mode === '仅讨论（只读）'})
          }
          break
        }
        case '打开窗口': {
          const r = await choose('选择窗口', routes, route => label(route) + (route.releasedWorktree ? ' · 工作树已释放' : ''))
          if (r) await pane(run,r)
          break
        }
        case '广播消息': await broadcast(run); break
        case '广播附件或引导当前轮次': await broadcast(run, true); break
        case '核对或补发广播': await retryBroadcast(run); break
        case '比较回复': await compare(run); break
        case '将结果带回原 Pi 对话': await handoff(run); break
        case '合入回执与目标复测': await reviewReceipt(run); break
        case '清理已合入的工作树': await cleanupMergedWorktrees(run); break
        case '采纳本轮回复': await adopt(run); break
        case '在此分支上继续多窗口对话': await nextRound(run); break
        case '清理其他窗口工作树': await cleanup(run); break
        case '合入所选窗口': await integrate(run); break
        case '处理工具审批': await approve(run); break
        case '管理项目 Git 工作树': await manageWorktrees(run); break
        case '管理当前工作台': {
          const result = await lifecycle.groupActions({id:runId, title:run.workbenchName || '此工作台', archivedAt:run.archivedAt,
            deletionPending:run.workbenchDeletion ? true : undefined}, {recoverArchive:Boolean(run.workbenchArchiveRollback)})
          if (result === 'leave') runId = await home()
          break
        }
        case '图形工作台': await entry.openProject?.({cwd:run.sourceCwd, runId:run.id,
          sessionId:run.entry === 'task' ? run.sourceSessionId : undefined}); break
        case '网页对话': await entry.openWeb?.(); break
        case '工作台设置': await settings(); break
        case '切换工作台': runId = (await home()) ?? runId
      }
    } catch (error) {
      if (signal.aborted) return
      ui.notify(oneLine(error instanceof Error ? error.message : String(error)), 'error')
    }
  }
}

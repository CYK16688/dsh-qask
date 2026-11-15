/** Pure validation and settings parsing for the comparison workflow. Extracted from
 * comparison.ts so the service owns only orchestration. No store/host/native access. */
import { isAbsolute, relative, sep } from 'node:path'
import { realpath } from 'node:fs/promises'
import { LAYOUT_PRESET_LIST, type LayoutPreset } from './layout.js'
import { listWorktrees } from './worktree.js'
import { validComparisonBranchPrefix, validComparisonWorktreeTemplate } from './comparison-snapshot.js'
import { ComparisonError } from './comparison-helpers.js'
import { defaultWorktreePreferences } from './comparison-settings.js'
import type { ComparisonDatabase, ComparisonLayoutModelRevision } from './comparison-store.js'
import type { ComparisonLayoutModelChange, ComparisonModel, ComparisonRun, ComparisonRoute,
  ComparisonSettings, ComparisonSlot, ComparisonStandaloneSlot, ComparisonWorkspaceChoice } from './comparison-types.js'
import type { ComparisonSnapshot } from './comparison-snapshot.js'

export function text(value: unknown, label: string, max = 40_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new ComparisonError('bad-request', `${label}不能为空，且不能超过 ${max} 个字符。`)
  return value.trim()
}

export function requireLayout(value: unknown): LayoutPreset {
  const layout = LAYOUT_PRESET_LIST.find(item => item.id === value)
  if (!layout) throw new ComparisonError('bad-request', '窗口布局无效。')
  return layout
}

export function layoutModelChanges(value: unknown): ComparisonLayoutModelChange[] {
  if (value === undefined) return []
  const limit = LAYOUT_PRESET_LIST.reduce((sum, layout) => sum + layout.count, 0)
  if (!Array.isArray(value) || value.length > limit) throw new ComparisonError('bad-request', '布局模型设置无效。')
  const changed = new Set<string>()
  return value.map(change => {
    const layout = requireLayout(change?.layout)
    const index: unknown = change?.index
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= layout.count || changed.has(`${layout.id}:${index}`)) {
      throw new ComparisonError('bad-request', '布局的窗口编号无效。')
    }
    changed.add(`${layout.id}:${index}`)
    const model = change.model === null ? null : {
      provider: text(change.model?.provider, '供应商', 240), model: text(change.model?.model, '模型', 240),
      ...(change.model?.reasoningEffort === undefined ? {} : {reasoningEffort: text(change.model.reasoningEffort, '推理等级', 80)}),
    }
    return {layout: layout.id, index, model}
  })
}

export function writeLayoutModel(db: ComparisonDatabase, change: ComparisonLayoutModelChange, revision: ComparisonLayoutModelRevision): void {
  const {layout, index, model} = change
  const {count} = requireLayout(layout)
  const models = (db.settings.layoutModels ??= {})
  const revisions = (db.layoutModelRevisions ??= {})
  const slots = models[layout] ??= Array.from({length: count}, () => null)
  const stamps = revisions[layout] ??= Array.from({length: count}, () => null)
  slots[index] = model
  stamps[index] = revision
}

export function newerLayoutModel(next: ComparisonLayoutModelRevision, prior: ComparisonLayoutModelRevision | null | undefined): boolean {
  if (!prior || next.time > prior.time) return true
  // A settings edit wins ties. Event order breaks ties inside the same native session.
  return next.time === prior.time && next.sessionId === prior.sessionId && (next.seq ?? -1) > (prior.seq ?? -1)
}

export function validateComparisonSlots(input: unknown): ComparisonSlot[] {
  return parseSlots(input, false)
}

export function parseSlots(input: unknown, allowUnsetModel: false, limit?: number): ComparisonSlot[]
export function parseSlots(input: unknown, allowUnsetModel: true, limit?: number): ComparisonStandaloneSlot[]
export function parseSlots(input: unknown, allowUnsetModel: boolean, limit = 3): ComparisonStandaloneSlot[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > limit) {
    throw new ComparisonError('bad-request', `请选择 1 到 ${limit} 个新增窗口。`)
  }
  return input.map((slot, index) => {
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) throw new ComparisonError('bad-request', '窗口配置无效。')
    const model = allowUnsetModel && slot?.model === undefined ? undefined : {
      provider: text(slot?.model?.provider, '供应商', 240), model: text(slot?.model?.model, '模型', 240),
    }
    return {title: text(slot?.title || `窗口 ${index + 1}`, '窗口名称', 80),
      ...(model ? {model} : {}), instruction: typeof slot?.instruction === 'string' ? slot.instruction.slice(0, 4000) : '',
      ...(slot?.workspace === undefined ? {} : {workspace: workspaceChoice(slot.workspace)})}
  })
}

export function workspaceChoice(input: unknown): ComparisonWorkspaceChoice {
  const value = input as ComparisonWorkspaceChoice | null
  if (value?.mode === 'current') return {mode: 'current'}
  if (value?.mode === 'existing') {
    const path = directorySetting(value.path, '工作树目录')
    if (path) return {mode: 'existing', path}
  }
  if (value?.mode === 'create') {
    const optional = (field: unknown, label: string) => field === undefined || field === '' ? undefined : text(field, label, 200)
    const baseRef = optional(value.baseRef, '起始分支或提交')
    const branch = optional(value.branch, '分支名')
    const directoryName = optional(value.directoryName, '目录名')
    if (baseRef && (baseRef.startsWith('-') || /[\x00-\x20\x7f]/.test(baseRef))) throw new ComparisonError('bad-request', '起始分支或提交无效。')
    if (branch && (!validComparisonBranchPrefix(branch) || branch.endsWith('/') || branch === '@')) throw new ComparisonError('bad-request', '分支名无效。')
    if (directoryName && (Buffer.byteLength(directoryName) > 120 || !/^[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M}._-]*$/u.test(directoryName) || directoryName.endsWith('.'))) {
      throw new ComparisonError('bad-request', '目录名可使用文字、数字、点、下划线和连字符。')
    }
    return {mode: 'create', ...(baseRef ? {baseRef} : {}), ...(branch ? {branch} : {}), ...(directoryName ? {directoryName} : {})}
  }
  throw new ComparisonError('bad-request', '请选择有效的工作树选项。')
}

export function assertWorkspaceMode(choice: ComparisonWorkspaceChoice | undefined, mode: ComparisonRun['mode']): void {
  if (choice?.mode === 'current' && mode !== 'plan') {
    throw new ComparisonError('bad-request', '使用项目目录仅支持只读讨论。并行试做请选择独立工作树。')
  }
}

export function within(root: string, path: string): boolean {
  const offset = relative(root, path)
  return offset === '' || (offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset))
}

export async function registeredWorktrees(root: string) {
  const trees = await listWorktrees(root)
  const paths = await Promise.all(trees.map(async tree => {
    const path = await realpath(tree.path).catch(() => undefined)
    return path && path !== root && !path.split(sep).includes('.qask-recycle') ? {path, branch: tree.branch} : undefined
  }))
  return paths.filter((tree): tree is NonNullable<typeof tree> => tree !== undefined)
}

export function routeBaseline(run: ComparisonRun, route: Pick<ComparisonRoute, 'workspace' | 'workspaceSnapshot'>): ComparisonSnapshot | undefined {
  if (route.workspace?.mode === 'current') return undefined
  if (run.nativeWorkbench && run.entry === 'standalone' && route.workspace) {
    return route.workspaceSnapshot as ComparisonSnapshot | undefined
  }
  return (route.workspaceSnapshot ?? run.snapshot) as ComparisonSnapshot | undefined
}

export function recordAttempt(route: ComparisonRoute): void {
  ;(route.priorAttempts ??= []).push({sessionId: route.sessionId, cwd: route.cwd, branch: route.branch,
    workspace: route.workspace, workspaceSnapshot: route.workspaceSnapshot, result: route.result,
    dispatches: route.dispatches, restoredResult: route.restoredResult})
  route.attempt = Math.max(route.attempt, route.pendingWorkspace?.attempt ?? 0) + 1
  route.sessionId = `session-comparison-${route.id}-${route.attempt}`
  route.cwd = undefined
  route.repoRoot = undefined
  route.branch = undefined
  route.allocatedWorktree = undefined
  route.pendingWorkspace = undefined
  route.result = undefined
  route.dispatches = []
  route.restoredResult = undefined
  route.implementationEnabled = undefined
  route.inheritedThroughSeq = undefined
}

export function command(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > 2000) throw new ComparisonError('bad-request', '验收命令必须是 2000 字以内的文本。')
  return value.trim()
}

export function directorySetting(value: unknown, label: string): string | undefined {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string' || !isAbsolute(value.trim()) || /[\0\r\n]/.test(value)) {
    throw new ComparisonError('bad-request', label + '必须是有效的绝对路径。')
  }
  return value.trim()
}

export function validateComparisonSettings(raw: unknown): ComparisonSettings {
  const value = raw as ComparisonSettings
  if (!value || !['manual', 'explicit', 'proactive'].includes(value.automatic) || !Array.isArray(value.presets) || value.presets.length > 20) {
    throw new ComparisonError('bad-request', '方案对比设置无效。')
  }
  const presets = value.presets.map(p => ({ id: text(p?.id, '预设标识', 80), name: text(p?.name, '预设名称', 80),
    mode: p.mode, slots: parseSlots(p.slots, false, 5), testCommand: command(p.testCommand) }))
  if (new Set(presets.map(p => p.id)).size !== presets.length || presets.some(p => p.mode !== 'plan' && p.mode !== 'trial')) {
    throw new ComparisonError('bad-request', '预设名称重复或运行方式无效。')
  }
  const presetId = (id: unknown, label: string) => {
    if (id === undefined || id === '') return ''
    if (typeof id !== 'string' || !presets.some(p => p.id === id)) throw new ComparisonError('bad-request', label + '不存在，请重新选择。')
    return id
  }
  const defaultPresetId = presetId(value.defaultPresetId, '默认预设')
  const standalonePresetId = presetId(value.standalonePresetId ?? defaultPresetId, '独立启动预设')
  const taskPresetId = presetId(value.taskPresetId ?? defaultPresetId, '任务内预设')
  if (value.automatic === 'proactive' && !taskPresetId) throw new ComparisonError('bad-request', '允许主动发起前，请先选择任务内预设。')
  function choice<T extends string>(candidate: unknown, fallback: T, allowed: readonly T[], label: string): T {
    if (candidate === undefined) return fallback
    if (typeof candidate !== 'string' || !allowed.includes(candidate as T)) throw new ComparisonError('bad-request', label + '无效。')
    return candidate as T
  }
  const startupBehavior = choice(value.startupBehavior, 'preset', ['preset', 'resume'], '启动方式')
  const workspaceSource = choice(value.workspaceSource, 'context', ['context', 'ask', 'fixed', 'recent'], '工作空间来源')
  const fixedWorkspace = directorySetting(value.fixedWorkspace, '固定工作空间')
  if (workspaceSource === 'fixed' && !fixedWorkspace) throw new ComparisonError('bad-request', '请选择固定工作空间。')
  const defaultStartFrom = choice(value.defaultStartFrom, 'after-team', ['after-team', 'latest-completed'], '默认上下文起点')
  const defaultLayout = choice(value.defaultLayout, 'auto', ['auto', 'single', 'dual', 'triple', 'quad', 'hexa'], '默认布局')
  const taskWindowCount = value.taskWindowCount
  if (taskWindowCount !== undefined && (!Number.isInteger(taskWindowCount) || taskWindowCount < 2 || taskWindowCount > 6)) {
    throw new ComparisonError('bad-request', '任务内窗口总数须为 2 到 6。')
  }
  const standaloneWorktree = value.standaloneWorktree === undefined ? undefined
    : choice(value.standaloneWorktree, 'current', ['current', 'create'], '独立工作台目录')
  if ((value.collapseUnselected !== undefined && typeof value.collapseUnselected !== 'boolean') ||
    (value.remindWorktreeCleanup !== undefined && typeof value.remindWorktreeCleanup !== 'boolean')) {
    throw new ComparisonError('bad-request', '协作设置无效。')
  }
  if (value.startMaximized !== undefined && typeof value.startMaximized !== 'boolean') throw new ComparisonError('bad-request', '最大化设置无效。')
  if (value.worktree !== undefined && (!value.worktree || typeof value.worktree !== 'object' || Array.isArray(value.worktree))) {
    throw new ComparisonError('bad-request', '工作树设置无效。')
  }
  const worktree = { ...defaultWorktreePreferences, ...value.worktree }
  worktree.location = choice(worktree.location, 'managed', ['managed', 'adjacent', 'custom'], '工作树位置')
  worktree.directory = directorySetting(worktree.directory, '工作树存放目录')
  if (worktree.location === 'custom' && !worktree.directory) throw new ComparisonError('bad-request', '请选择工作树存放目录。')
  worktree.nameTemplate = text(worktree.nameTemplate, '工作树名称模板', 80)
  if (!validComparisonWorktreeTemplate(worktree.nameTemplate)) {
    throw new ComparisonError('bad-request', '名称模板仅支持 {project}、{window}、{date}，不能包含路径分隔符。')
  }
  worktree.branchPrefix = text(worktree.branchPrefix, '分支前缀', 100)
  if (!validComparisonBranchPrefix(worktree.branchPrefix)) {
    throw new ComparisonError('bad-request', '分支前缀不是有效的 Git 分支名称。')
  }
  return { automatic: value.automatic, presets, defaultPresetId, standalonePresetId, taskPresetId,
    ...(taskWindowCount === undefined ? {} : {taskWindowCount}),
    stopOthersOnSelect: value.stopOthersOnSelect === true, startupBehavior, workspaceSource, fixedWorkspace,
    defaultStartFrom, defaultLayout, startMaximized: value.startMaximized ?? false, worktree,
    ...(standaloneWorktree === undefined ? {} : {standaloneWorktree}),
    collapseUnselected: value.collapseUnselected ?? true, remindWorktreeCleanup: value.remindWorktreeCleanup ?? false }
}
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { inspectManagedRoute, inspectQuarantinedRoute, cleanupManagedRoute, restoreManagedRoute, purgeManagedRoute, findQuarantinedRoute, assertManagedRouteUnused } from './comparison-cleanup.js'
import { inspectLinkedRoute, findQuarantinedLinkedRoute, cleanupLinkedRoute, restoreLinkedRoute, purgeLinkedRoute, removeLinkedRoute } from './comparison-linked-cleanup.js'
import { BRAND_NAME } from './brand.js'
import { comparisonPreferences, defaultWorktreePreferences } from './comparison-settings.js'
import { ComparisonStore, type ComparisonDatabase, type ComparisonLayoutModelRevision } from './comparison-store.js'
import { removeSessionFromComparisons, runReferencesSession, sessionWorkDirectories } from './session-removal.js'
import { forgetPanesSession, panesSessionRemovalImpact } from './store.js'
import { latestSafeBoundary, validateBoundary } from './native-events.js'
import type { ComparisonNative, ComparisonNativeEvent, WorkbenchHostPort } from './host.js'
import { captureCommittedComparisonSnapshot, captureComparisonSnapshot, captureResultSnapshot, compareSnapshots, comparisonRouteLayoutPath,
  comparisonRouteLocation, comparisonStorageGit, comparisonStorageRoot, comparisonWorktreeName, inspectSnapshotSource,
  materializeComparisonSnapshot, validComparisonWorktreeTemplate, validComparisonBranchPrefix, readComparisonRepositoryIdentity, type ComparisonSnapshot } from './comparison-snapshot.js'
import { assertReservedNamedWorktree, createNamedWorktree, ensureReservedNamedWorktree, gitWorktreeBranch, gitWorktreeHead, gitWorktreeRoot,
  listWorktrees, reserveNamedWorktree } from './worktree.js'
import { comparisonGitStatus } from './comparison-git-status.js'
import { inspectWorkbenchGit, previewInitialGitCommit, createInitialGitCommit, type WorkbenchGitState } from './comparison-git-setup.js'
import { applyWorkbenchMerge, previewWorkbenchMerge, type WorkbenchMergePreview } from './comparison-git-merge.js'
import { broadcastMessageMatches, contentText, readBroadcastProgress, readNativeWorktreeDiff,
  type NativeWorkspaceChanges, type TestEvidenceOptions, type WorktreeDiff } from './broadcast-results.js'
import { previewComparisonApplication, applyComparisonApplication, checkComparisonApplication } from './comparison-apply.js'
import { LAYOUT_PRESET_LIST, type LayoutPreset, type LayoutPresetId } from './layout.js'
import { hasWorkbenchConversation } from './comparison-types.js'
import { verifiedTestStatus } from './test-evidence.js'
import type { ComparisonBroadcast, ComparisonBroadcastSubmission, ComparisonDispatch, ComparisonMainline, ComparisonModel, ComparisonPrepare, ComparisonProject, ComparisonResult, ComparisonRoute, ComparisonRun, ComparisonSelection,
  ComparisonSettings, ComparisonSlot, ComparisonStart, ComparisonStandaloneSlot, ComparisonStandaloneStart, ComparisonCleanupPreview,
  ComparisonApplicationIntent, ComparisonAppliedResult, ComparisonLayoutModelChange, ComparisonMainlineVerification, ComparisonMergeRecord,
  ComparisonWorkspaceChoice, WorkbenchGroup, WorkbenchMember, TaskAdoptionCleanupPreview, TaskAdoptionCleanupItem } from './comparison-types.js'

type Native = ComparisonNative
type RouteDirectory = {cwd: string; repoRoot: string; branch?: string; workspaceSnapshot?: ComparisonSnapshot}
const now = () => new Date().toISOString()
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const unfinished = new Set(['pending', 'preparing', 'needs-attachments', 'queued', 'sent', 'steered', 'running', 'uncertain'])
type HistoricalSelection = ComparisonSelection & {revokedAt?: string}

function ownsSession(route: ComparisonRoute, sessionId: string): boolean {
  return route.sessionId === sessionId || Boolean(route.priorAttempts?.some(attempt => attempt.sessionId === sessionId))
}

function isNativeMainline(run: ComparisonRun, route: ComparisonRoute): boolean {
  return run.nativeWorkbench === true && run.entry === 'task' && route.id === 'mainline' &&
    route.sessionId === run.sourceSessionId
}

function workbenchUserMessage(event: ComparisonNativeEvent) {
  if (event.type !== 'user/message' || (event.surfaceOp && event.surfaceOp !== 'append')) return
  const user = event.data.message ?? event.data
  if (user.source?.kind !== 'user' || !Array.isArray(user.content)) return
  if (contentText(user.content)?.trim() || user.content.some(block => block?.type === 'image' || block?.type === 'file')) {
    return user
  }
}

function isWorkbenchMessage(run: ComparisonRun, route: Pick<ComparisonRoute, 'sessionId' | 'dispatches'>,
  event: ComparisonNativeEvent, sourceOpen = false): boolean {
  if (event.seq <= (run.sourceAtSeq ?? -1)) return false
  const user = workbenchUserMessage(event)
  if (!user) return false
  if (route.sessionId !== run.sourceSessionId) return true
  if (route.dispatches.some(dispatch => dispatch.origin !== 'native' &&
    broadcastMessageMatches(user, dispatch.requestId, dispatch.nativeMessageId))) return true
  if (!sourceOpen || run.dismissedAt) return false
  return run.workbenchSourceSeq !== undefined ? event.seq > run.workbenchSourceSeq : event.time >= Date.parse(run.createdAt)
}

function workbenchTitleLine(value: unknown): string {
  if (typeof value !== 'string') return ''
  const line = value.trim().split(/[\r\n]/, 1)[0].replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return Array.from(line).slice(0, 80).join('')
}

function sourceWorkbenchTitle(events: readonly ComparisonNativeEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type === 'session/title') return workbenchTitleLine(event.data.title) || undefined
  }
}

function workbenchMembers(run: ComparisonRun, archived: ReadonlySet<string>): WorkbenchMember[] {
  const members = new Map<string, WorkbenchMember>()
  const append = (sessionId: string, title: string, unavailable = false, createdByWorkbench = false) => {
    if (members.has(sessionId)) return
    members.set(sessionId, {sessionId, title, ...(unavailable || archived.has(sessionId) ? {unavailable: true} : {}),
      ...(createdByWorkbench ? {createdByWorkbench: true} : {})})
  }
  if (run.entry !== 'standalone' && run.mainline) {
    append(run.mainline.sessionId, '主线', run.mainline.phase === 'unavailable')
  }
  for (const [index, route] of run.routes.entries()) {
    if (route.detachedAt || (run.nativeWorkbench && route.cleanedAt)) continue
    const created = route.sessionId !== run.sourceSessionId && route.sessionId === `session-comparison-${route.id}-${route.attempt}`
    append(route.sessionId, workbenchTitleLine(route.title) || `窗口 ${index + 1}`,
      !route.cwd || Boolean(route.cleanedAt || route.purgedAt), created)
  }
  return [...members.values()]
}

function workbenchGroup(run: ComparisonRun, members: WorkbenchMember[],
  {sourceTitle, workspaceId, pendingPreparation}: {sourceTitle?: string; workspaceId?: string; pendingPreparation?: true} = {}): WorkbenchGroup {
  const entry = run.entry === 'standalone' ? 'standalone' : 'task'
  const mainlineTitle = workbenchTitleLine(run.mainline?.title)
  let title = workbenchTitleLine(run.workbenchName) ||
    (entry === 'task' ? sourceTitle || (mainlineTitle !== '原主线' && mainlineTitle !== '主线' ? mainlineTitle : '') : '') ||
    workbenchTitleLine(run.question)
  if (!title) {
    let earliest: ComparisonDispatch | undefined
    for (const route of run.routes) {
      for (const dispatch of route.dispatches) {
        if (!dispatch.question?.trim() || (earliest && earliest.createdAt <= dispatch.createdAt)) continue
        earliest = dispatch
      }
    }
    title = workbenchTitleLine(earliest?.question) || `${members.length} 窗口工作台`
  }
  return {id: run.id, entry, nativeWorkbench: run.nativeWorkbench, sourceSessionId: run.sourceSessionId, sourceCwd: run.sourceCwd,
    ...(workspaceId ? {workspaceId} : {}),
    layout: run.layout, createdAt: run.createdAt, updatedAt: run.updatedAt || run.createdAt, phase: run.phase,
    dismissedAt: run.dismissedAt, ...(pendingPreparation ? {pendingPreparation} : {hasConversation: true}), title, members}
}

function activeSourceWorkbench(run: ComparisonRun, sourceSessionId: string): boolean {
  return run.entry === 'task' && run.nativeWorkbench === true && run.sourceSessionId === sourceSessionId &&
    !run.restoration && !run.dismissedAt && run.phase !== 'cancelled' &&
    run.routes.some(route => isNativeMainline(run, route) && !route.cleanedAt && route.phase !== 'cancelled')
}

function waitingForWorkbenchPreparation(run: ComparisonRun): boolean {
  return run.phase === 'waiting_source' || run.phase === 'preparing' || run.phase === 'needs_attention' ||
    (run.trigger === 'tool' && Boolean(run.question) && !hasWorkbenchConversation(run))
}

async function workbenchWorkspaceId(cwd: string, projects: ReadonlyMap<string, string>): Promise<string | undefined> {
  const exact = projects.get(cwd)
  if (exact || !projects.size || !isAbsolute(cwd)) return exact
  const canonical = await realpath(cwd).catch(() => undefined)
  if (!canonical) return
  // The host registry already stores canonical project paths. Walk directory
  // components so a sibling with a shared path prefix cannot match.
  for (let directory = canonical; ; directory = dirname(directory)) {
    const id = projects.get(directory)
    if (id || directory === dirname(directory)) return id
  }
}

function selectionKey(selection: ComparisonSelection): string {
  return selection.decisionId ?? selection.selectedAt
}

function continuationCheckpoint(db: ComparisonDatabase, taskId: string): ComparisonApplicationIntent['previousContinuation'] {
  const active = db.continuations[taskId]
  if (!active) return
  const selection = db.runs.find(run => run.id === active.runId)?.selection
  return selection ? { ...active, decisionId: selectionKey(selection) } : { ...active }
}

function applicationTargetFingerprint(fingerprint: string, sessionId: string): string {
  return fingerprint ? createHash('sha256').update(JSON.stringify([fingerprint, sessionId])).digest('hex') : ''
}

function selectedSession(run: ComparisonRun, selection: ComparisonSelection): string | undefined {
  return selection.sessionId ?? run.routes.find(route => route.id === selection.routeId)?.sessionId
}

function assertImplementationSelection(db: ComparisonDatabase, id: string, routeId: string, sessionId: string, decisionId: string): void {
  const run = db.runs.find(item => item.id === id)
  const selection = run?.selection
  const active = run && continuationCheckpoint(db, run.taskId)
  if (!run || !selection || selectionKey(selection) !== decisionId || selection.routeId !== routeId ||
      selectedSession(run, selection) !== sessionId || active?.runId !== id || active.routeId !== routeId ||
      active.sessionId !== sessionId || active.decisionId !== decisionId) {
    throw new ComparisonError('comparison-stale-selection', '当前任务已采用其他结果，请查看当前选择后再开始实施。')
  }
}

function previousSelection(runs: ComparisonRun[], run: ComparisonRun, selection: ComparisonSelection):
  {run: ComparisonRun; selection: HistoricalSelection} | undefined {
  const reference = selection.priorDecision
  const taskRuns = runs.filter(candidate => candidate.taskId === run.taskId)
  for (const candidate of reference ? taskRuns.filter(value => value.id === reference.runId) : taskRuns) {
    const history = candidate.selectionHistory ?? []
    const entries = [candidate.selection, ...[...history].reverse()]
    const prior = entries.find(entry => entry && (reference
      ? selectionKey(entry) === reference.decisionId
      : entry.selectedAt <= selection.selectedAt && selectedSession(candidate, entry) === selection.priorSessionId &&
        (candidate.id !== run.id || selectionKey(entry) !== selectionKey(selection))))
    if (prior) return {run: candidate, selection: prior}
  }
}

function recordRouteSelection(db: ComparisonDatabase, run: ComparisonRun, route: ComparisonRoute, resultId: string | undefined, moved: boolean): void {
  const active = db.continuations[run.taskId]
  if (run.selection?.routeId === route.id && run.selection.resultId === resultId &&
    active?.runId === run.id && active.routeId === route.id && active.sessionId === route.sessionId) return
  const previous = active && db.runs.find(candidate => candidate.id === active.runId)?.selection
  if (run.selection) (run.selectionHistory ??= []).push(run.selection)
  run.selection = {routeId: route.id, resultId, selectedAt: now(), decisionId: randomUUID(), sessionId: route.sessionId,
    priorSessionId: active?.sessionId ?? run.taskId, continuedFromCurrent: moved,
    priorDecision: active && previous?.routeId === active.routeId
      ? {runId: active.runId, decisionId: selectionKey(previous)} : undefined}
  run.updatedAt = now()
  db.continuations[run.taskId] = {sessionId: route.sessionId, runId: run.id, routeId: route.id}
}

function lastSourceEvent(source: Awaited<ReturnType<Native['observe']>>): number | undefined {
  for (let i = source.events.length - 1; i >= 0; i--) {
    const event = source.events[i]
    if (event.type !== 'workspace/changes') return event.seq
  }
}

function sourceBusy(source: Awaited<ReturnType<Native['observe']>>): boolean {
  return sourceRootBusy(source) || Boolean(source.children?.some(child => child.active))
}

function sourceRootBusy(source: Awaited<ReturnType<Native['observe']>>): boolean {
  return source.activeTurnStartSeq !== null || source.status==='running' || source.queued
}

function hasSummaryAfter(source: Awaited<ReturnType<Native['observe']>>, atSeq: number): boolean {
  if (sourceRootBusy(source)) return false
  return source.events.some(end => end.type === 'turn/end' && end.data.reason?.kind === 'completed' && end.seq > atSeq &&
    source.events.some(event => event.type === 'assistant/message' && event.data.turn === end.data.turn &&
      event.seq > atSeq && event.seq < end.seq && Boolean(contentText(event.data.message?.content ?? event.data.content)?.trim())))
}

function lastUserRequest(source: Awaited<ReturnType<Native['observe']>>): number | undefined {
  return [...source.events].reverse().find(event => event.type === 'user/message' &&
    (event.data.message ?? event.data).source?.kind === 'user')?.seq
}

/** Keep the source's evidence distinct from candidate deliveries and their controls. */
function mainlineReply(events: ComparisonNativeEvent[], options: TestEvidenceOptions = {}): {
  execution: ReturnType<typeof readBroadcastProgress>['execution']; endSeq?: number
} {
  const start = [...events].reverse().find(event => event.type === 'turn/start')
  if (!start) return {execution: undefined}
  const turnEvents = events.filter(event => event.seq >= start.seq)
  // Agent-message continuations need the same reply/test projection without inventing a user request in 宿主.
  const marker = `comparison-mainline:${start.seq}`
  const projected = [turnEvents[0], {type:'user/message', data:{turn:start.data.turn,
    message:{source:{kind:'user',rpcId:marker},content:[]}}}, ...turnEvents.slice(1)]
  const previousDirectory = [...events].reverse().find(event => event.seq < start.seq && event.type === 'working-directory/change')
  return {execution:readBroadcastProgress(projected, marker, undefined,
    {...options, initialCwd: previousDirectory?.data.cwd ?? options.initialCwd, wholeTurn: true}).execution,
    endSeq:turnEvents.find(event => event.type === 'turn/end')?.seq}
}

function nativeDispatches(route: ComparisonRoute, events: ComparisonNativeEvent[], standalone = false): ComparisonDispatch[] | undefined {
  const initial = route.dispatches.find(dispatch => dispatch.origin !== 'native')
  let eligible = Boolean(route.restoredResult) || standalone
  if (!eligible && !initial) return
  const byRequest = new Map(route.dispatches.map(dispatch => [dispatch.requestId, dispatch]))
  const byMessage = new Map(route.dispatches.filter(dispatch => dispatch.nativeMessageId)
    .map(dispatch => [dispatch.nativeMessageId, dispatch]))
  const observed = new Map<string, {seq: number; messageId?: string;
    question: string; mode: 'queue' | 'steer'; hasAttachments: boolean}>()
  const added: ComparisonDispatch[] = []
  for (const event of events) {
    const queue = event.type === 'agent/inbox/spliced' && (event.data.target === 'next-turn' || event.data.target === 'next-step')
    const messages = queue ? event.data.inserted ?? []
      : event.type === 'user/message' && event.surfaceOp === 'append' ? [event.data.message ?? event.data] : []
    for (const entry of messages) {
      if (entry.source?.kind !== 'user') continue
      const requestId = typeof entry.source.rpcId === 'string' && entry.source.rpcId ? entry.source.rpcId : undefined
      const messageId = typeof entry.id === 'string' && entry.id ? entry.id : undefined
      if (!requestId && !messageId) continue
      let dispatch = (requestId && byRequest.get(requestId)) || byMessage.get(messageId) ||
        (messageId?.startsWith('msg-') && byRequest.get(messageId.slice(4)))
      if (dispatch && dispatch.id === initial?.id) eligible = true
      if (!eligible) continue
      const question = contentText(entry.content) ?? ''
      const mode = event.data.target === 'next-step' ? 'steer' : 'queue'
      const hasAttachments = Array.isArray(entry.content) &&
        entry.content.some(block => block?.type === 'image' || block?.type === 'file')
      if (!dispatch) {
        dispatch = {id: randomUUID(), requestId: requestId ?? `native:${messageId}`, question, text: question,
          origin: 'native', mode, phase: queue ? mode === 'steer' ? 'steered' : 'queued' : 'running',
          createdAt: typeof event.time === 'number' ? new Date(event.time).toISOString() : now()}
        added.push(dispatch)
      }
      if (requestId) byRequest.set(requestId, dispatch)
      if (messageId) byMessage.set(messageId, dispatch)
      const current = observed.get(dispatch.id)
      observed.set(dispatch.id, {seq: current?.seq ?? event.seq, messageId: messageId ?? current?.messageId,
        question, mode: queue ? mode : current?.mode ?? dispatch.mode, hasAttachments})
    }
  }
  let changed = added.length > 0
  const merged = [...route.dispatches, ...added].map(dispatch => {
    const observation = observed.get(dispatch.id)
    if (!observation) return dispatch
    const native = dispatch.origin === 'native'
    const fields = {nativeAtSeq: observation.seq, nativeMessageId: observation.messageId,
      hasAttachments: native ? observation.hasAttachments : observation.hasAttachments || dispatch.hasAttachments,
      ...(native ? {question: observation.question, text: observation.question, mode: observation.mode} :
        {effectiveText: observation.question === dispatch.text ? undefined : observation.question})}
    if (Object.entries(fields).every(([key, value]) => dispatch[key as keyof ComparisonDispatch] === value)) return dispatch
    changed = true
    return {...dispatch, ...fields}
  })
  if (changed) return merged.sort((a, b) => (a.nativeAtSeq ?? Infinity) - (b.nativeAtSeq ?? Infinity))
}

function matchesToolAcknowledgement(content: unknown, runId: string): boolean {
  const output = contentText(content)
  if (output === null) return false
  try { return JSON.parse(output)?.runId === runId }
  catch { return false }
}

function confirmsToolStart(events: ComparisonNativeEvent[], run: ComparisonRun, endSeq: number): boolean {
  const callId = run.sourceToolCallId
  const startSeq = run.sourceTurnStartSeq
  if (!callId || startSeq === undefined) return false
  const start = events[startSeq]
  const end = events[endSeq]
  if (start?.seq !== startSeq || start.type !== 'turn/start' || end?.seq !== endSeq || end.type !== 'turn/end' ||
      typeof start.data.turn !== 'number' || end.data.turn !== start.data.turn || end.data.reason?.kind !== 'completed') return false
  const turn = start.data.turn
  const prefix = events.slice(startSeq + 1, endSeq)
  const successfulResult = (call: ComparisonNativeEvent, after = call.seq) => {
    const result = prefix.find(event => event.seq > call.seq && event.type === 'tool/result' && event.surfaceOp === 'append' &&
      event.data.turn === turn && event.data.step === call.data.step && event.data.message?.source?.callId === call.data.callId)
    if (result && result.seq > after && result.data.message?.isError === false && !result.data.error) return result
  }
  const direct = prefix.find(event => event.type === 'tool/call' && event.data.turn === turn &&
    event.data.name === 'start_comparison' && event.data.callId === callId)
  if (direct) return matchesToolAcknowledgement(successfulResult(direct)?.data.message?.content, run.id)

  const nested = prefix.find(event => event.type === 'tool/ptc-dispatch-start' &&
    event.data.name === 'start_comparison' && event.data.subCallId === callId)
  if (!nested || typeof nested.data.parentCallId !== 'string' || nested.data.rootCallId !== nested.data.parentCallId) return false
  const wrapper = prefix.find(event => event.type === 'tool/call' && event.data.turn === turn &&
    event.data.name === 'run_code' && event.data.callId === nested.data.parentCallId && event.seq < nested.seq)
  if (!wrapper) return false
  const nestedResult = prefix.find(event => event.seq > nested.seq && event.type === 'tool/ptc-dispatch' &&
    event.data.name === 'start_comparison' && event.data.subCallId === callId &&
    event.data.parentCallId === nested.data.parentCallId && event.data.rootCallId === nested.data.rootCallId)
  return Boolean(nestedResult?.data.isError === false && !nestedResult.data.error && successfulResult(wrapper, nestedResult.seq) &&
    matchesToolAcknowledgement(nestedResult.data.content, run.id))
}

export class ComparisonError extends Error {
  constructor(readonly code: string, text: string, readonly status = 400) { super(text) }
}

function text(value: unknown, label: string, max = 40_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new ComparisonError('bad-request', `${label}不能为空，且不能超过 ${max} 个字符。`)
  return value.trim()
}

function requireLayout(value: unknown): LayoutPreset {
  const layout = LAYOUT_PRESET_LIST.find(item => item.id === value)
  if (!layout) throw new ComparisonError('bad-request', '窗口布局无效。')
  return layout
}

function layoutModelChanges(value: unknown): ComparisonLayoutModelChange[] {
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

function writeLayoutModel(db: ComparisonDatabase, change: ComparisonLayoutModelChange, revision: ComparisonLayoutModelRevision): void {
  const {layout, index, model} = change
  const {count} = requireLayout(layout)
  const models = (db.settings.layoutModels ??= {})
  const revisions = (db.layoutModelRevisions ??= {})
  const slots = models[layout] ??= Array.from({length: count}, () => null)
  const stamps = revisions[layout] ??= Array.from({length: count}, () => null)
  slots[index] = model
  stamps[index] = revision
}

function newerLayoutModel(next: ComparisonLayoutModelRevision, prior: ComparisonLayoutModelRevision | null | undefined): boolean {
  if (!prior || next.time > prior.time) return true
  // A settings edit wins ties. Event order breaks ties inside the same native session.
  return next.time === prior.time && next.sessionId === prior.sessionId && (next.seq ?? -1) > (prior.seq ?? -1)
}

export function validateComparisonSlots(input: unknown): ComparisonSlot[] {
  return parseSlots(input, false)
}

function parseSlots(input: unknown, allowUnsetModel: false, limit?: number): ComparisonSlot[]
function parseSlots(input: unknown, allowUnsetModel: true, limit?: number): ComparisonStandaloneSlot[]
function parseSlots(input: unknown, allowUnsetModel: boolean, limit = 3): ComparisonStandaloneSlot[] {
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

function workspaceChoice(input: unknown): ComparisonWorkspaceChoice {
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

function assertWorkspaceMode(choice: ComparisonWorkspaceChoice | undefined, mode: ComparisonRun['mode']): void {
  if (choice?.mode === 'current' && mode !== 'plan') {
    throw new ComparisonError('bad-request', '使用项目目录仅支持只读讨论。并行试做请选择独立工作树。')
  }
}

function within(root: string, path: string): boolean {
  const offset = relative(root, path)
  return offset === '' || (offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset))
}

async function registeredWorktrees(root: string) {
  const trees = await listWorktrees(root)
  const paths = await Promise.all(trees.map(async tree => {
    const path = await realpath(tree.path).catch(() => undefined)
    return path && path !== root && !path.split(sep).includes('.qask-recycle') ? {path, branch: tree.branch} : undefined
  }))
  return paths.filter((tree): tree is NonNullable<typeof tree> => tree !== undefined)
}

function routeBaseline(run: ComparisonRun, route: Pick<ComparisonRoute, 'workspace' | 'workspaceSnapshot'>): ComparisonSnapshot | undefined {
  if (route.workspace?.mode === 'current') return undefined
  if (run.nativeWorkbench && run.entry === 'standalone' && route.workspace) {
    return route.workspaceSnapshot as ComparisonSnapshot | undefined
  }
  return (route.workspaceSnapshot ?? run.snapshot) as ComparisonSnapshot | undefined
}

function recordAttempt(route: ComparisonRoute): void {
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

function command(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > 2000) throw new ComparisonError('bad-request', '验收命令必须是 2000 字以内的文本。')
  return value.trim()
}

function directorySetting(value: unknown, label: string): string | undefined {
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

export class ComparisonService {
  readonly native: Native
  readonly store: ComparisonStore
  private locks = new Map<string, Promise<unknown>>()
  private timer?: ReturnType<typeof setInterval>
  private tickWork?: Promise<void>
  private disposed = false
  private allowedSources = new Set<string>()
  private modelWrites = new Set<Promise<unknown>>()
  private conversationWrite = Promise.resolve()
  private legacyConversationChecks = new Map<string, Promise<boolean>>()
  constructor(readonly host: WorkbenchHostPort, readonly options: {
    store?: ComparisonStore; native: Native; validateModel(model: ComparisonModel): Promise<void>
    models?(): Promise<Array<ComparisonModel & {name?: string}>>
  }) {
    this.store = options.store ?? new ComparisonStore()
    this.native = options.native
  }

  activate(): () => Promise<void> {
    const unwatch = this.host.subscribeSessionEvents?.((sessionId, event) => {
      if (this.disposed || typeof sessionId !== 'string') return
      if (event.type === 'model/selection' && sessionId.startsWith('session-comparison-')) {
        void this.trackModelWrite(this.rememberLayoutModel(sessionId)).catch(() => undefined)
      }
      if (workbenchUserMessage(event)) {
        this.conversationWrite = this.conversationWrite.then(() => this.recordWorkbenchMessage(sessionId, event)).catch(() => undefined)
      }
    })
    this.timer = setInterval(() => { void this.tick().catch(() => undefined) }, 2000)
    this.timer.unref?.()
    void this.tick().catch(() => undefined)
    return async () => {
      this.disposed = true
      if (typeof unwatch === 'function') unwatch()
      if (this.timer) clearInterval(this.timer)
      // Stopping the timer does not stop a refresh already holding the store.
      // Drain accepted work before the host disposes sessions or its data root.
      await Promise.allSettled([this.tickWork, this.conversationWrite, ...this.modelWrites, ...this.locks.values()])
    }
  }

  private async recordWorkbenchMessage(sessionId: string, event: ComparisonNativeEvent): Promise<void> {
    const ids = new Set((await this.store.read()).runs.filter(run => !hasWorkbenchConversation(run) &&
      run.routes.some(route => !route.detachedAt && route.sessionId === sessionId && isWorkbenchMessage(run, route, event))).map(run => run.id))
    if (ids.size) await this.store.update(db => {
      for (const run of db.runs) if (ids.has(run.id)) run.conversationStarted = true
    })
  }

  private async workbenchConversation(run: ComparisonRun): Promise<boolean> {
    if (hasWorkbenchConversation(run)) return true
    if (run.conversationStarted === false || run.sourceAtSeq === undefined) return false
    // Older records can have a native message even if the last workbench poll missed it.
    let check = this.legacyConversationChecks.get(run.id)
    if (!check) {
      check = (async () => {
        for (const route of run.routes) {
          for (const attempt of [route, ...route.priorAttempts ?? []]) {
            if (!attempt.cwd || (attempt.sessionId === run.sourceSessionId && !attempt.dispatches?.length)) continue
            const events = await this.native.readOwnEvents(attempt.sessionId).catch(() => [])
            if (events.some(event => isWorkbenchMessage(run, {...attempt, dispatches: attempt.dispatches ?? []}, event))) return true
          }
        }
        return false
      })()
      if (run.phase !== 'preparing') this.legacyConversationChecks.set(run.id, check)
    }
    return check
  }

  private locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn)
    this.locks.set(id, next)
    void next.finally(() => { if (this.locks.get(id) === next) this.locks.delete(id) }).catch(() => undefined)
    return next
  }

  private async read(id: string): Promise<ComparisonRun> {
    const run = (await this.store.read()).runs.find(r => r.id === id)
    if (!run) throw new ComparisonError('not-found', '找不到这次方案对比。', 404)
    return run
  }

  private mutate(id: string, change: (run: ComparisonRun) => void): Promise<ComparisonRun> {
    return this.store.update(db => {
      const run = db.runs.find(r => r.id === id)
      if (!run) throw new ComparisonError('not-found', '找不到这次方案对比。', 404)
      change(run); run.updatedAt = now()
      return structuredClone(run)
    })
  }

  async gitStatus(id: string) { return comparisonGitStatus(await this.read(id)) }

  async settings(): Promise<ComparisonSettings> { return (await this.store.read()).settings }
  async saveSettings(value: unknown, modelChanges?: unknown): Promise<ComparisonSettings> {
    const settings = validateComparisonSettings(value)
    const changes = layoutModelChanges(modelChanges)
    if (settings.workspaceSource === 'fixed') settings.fixedWorkspace = await this.checkedDirectory(settings.fixedWorkspace!)
    if (settings.worktree?.location === 'custom') settings.worktree.directory = await this.checkedDirectory(settings.worktree.directory!)
    await this.store.update(db => {
      const preferences = comparisonPreferences(db.settings)
      for (const run of db.runs) {
        run.stopOthersOnSelect ??= db.settings.stopOthersOnSelect
        run.collapseUnselected ??= preferences.collapseUnselected
        run.remindWorktreeCleanup ??= preferences.remindWorktreeCleanup
      }
      settings.standaloneCwd = db.settings.standaloneCwd
      settings.layoutModels = db.settings.layoutModels
      db.settings = settings
      const time = Date.now()
      for (const change of changes) writeLayoutModel(db, change, {time})
    })
    return settings
  }

  private trackModelWrite<T>(operation: Promise<T>): Promise<T> {
    this.modelWrites.add(operation)
    const remove = () => { this.modelWrites.delete(operation) }
    void operation.then(remove, remove)
    return operation
  }

  private async layoutRunForSession(sessionId: string): Promise<ComparisonRun | undefined> {
    return (await this.store.read()).runs.find(run => run.layout && !run.dismissedAt &&
      run.routes.some(route => route.sessionId === sessionId && route.cwd && !route.cleanedAt))
  }

  private async rememberLayoutModel(sessionId: string): Promise<void> {
    const run = await this.layoutRunForSession(sessionId)
    if (run) await this.rememberLayoutModels(run, sessionId)
  }

  private async rememberLayoutModels(run: ComparisonRun, sessionId?: string): Promise<void> {
    const layout = run.layout
    if (!layout || run.dismissedAt) return
    const db = await this.store.read()
    const updates = await Promise.all(run.routes.filter(route => !route.cleanedAt && !route.detachedAt).map(async (route, index) => {
      if (!route.cwd || route.cleanedAt || route.detachedAt || (sessionId && sessionId !== route.sessionId)) return
      const slot = route.layoutModelSlot ?? {layout, index}
      const selection = await this.native.readLayoutModelSelection(route.sessionId)
      if (!selection || !Number.isSafeInteger(selection.time) || !Number.isSafeInteger(selection.seq)) return
      if (!sessionId && route.layoutModelSince !== undefined && selection.time <= route.layoutModelSince) return
      const revision = {time: selection.time, sessionId: route.sessionId, seq: selection.seq}
      if (newerLayoutModel(revision, db.layoutModelRevisions?.[slot.layout]?.[slot.index])) return {slot, model: selection.model, revision}
    }))
    if (!updates.some(Boolean)) return
    await this.store.update(state => {
      const current = state.runs.find(saved => saved.id === run.id)
      if (current?.layout !== layout || current.dismissedAt) return
      for (const update of updates) {
        if (!update) continue
        const {slot, model, revision} = update
        const route = current.routes.find(route => route.sessionId === revision.sessionId)
        if (!route || route.cleanedAt || route.detachedAt ||
          !newerLayoutModel(revision, state.layoutModelRevisions?.[slot.layout]?.[slot.index])) continue
        writeLayoutModel(state, {...slot, model}, revision)
      }
    })
  }

  selectLayoutModel(sessionId: string, selection: unknown) {
    return this.trackModelWrite((async () => {
      const run = await this.layoutRunForSession(sessionId)
      if (!run) throw new ComparisonError('not-found', '找不到此布局中的窗口。', 404)
      return this.locked(run.id, async () => {
        const current = await this.read(run.id)
        this.requireActiveRun(current)
        if (!current.routes.some(route => route.sessionId === sessionId && route.cwd && !route.cleanedAt)) {
          throw new ComparisonError('not-found', '此窗口已更换会话。', 404)
        }
        const result = await this.native.selectLayoutModel(sessionId, selection)
        await this.rememberLayoutModels(current, sessionId)
        return result
      })
    })())
  }

  async readTaskModel(sessionId: string) {
    return this.native.readManagedModelSelection(sessionId)
  }

  async selectTaskModel(sessionId: string, selection: unknown) {
    const run = (await this.store.read()).runs.find(candidate => candidate.nativeWorkbench && candidate.entry === 'task' &&
      candidate.routes.some(route => route.sessionId === sessionId && !isNativeMainline(candidate, route)))
    if (!run) throw new ComparisonError('not-found', '找不到此任务中的外援窗口。', 404)
    return this.locked(run.id, async () => {
      const current = await this.read(run.id)
      this.requireActiveRun(current)
      if (!current.routes.some(route => route.sessionId === sessionId && route.cwd && !route.cleanedAt)) {
        throw new ComparisonError('not-found', '此窗口已更换会话。', 404)
      }
      const result = await this.native.selectTaskModel(sessionId, selection)
      await this.mutate(run.id, saved => {
        const route = saved.routes.find(candidate => candidate.sessionId === sessionId)!
        const missingModel = '请在此窗口选择模型，然后继续本次请求。'
        if (route.error === missingModel) route.error = undefined
        for (const dispatch of route.dispatches) {
          if (dispatch.phase === 'not-sent' && dispatch.error === missingModel) dispatch.error = undefined
        }
      })
      return result
    })
  }

  private async checkedDirectory(path: string): Promise<string> {
    const value = directorySetting(path, '工作空间')
    if (!value) throw new ComparisonError('workspace-required', '请选择工作空间。')
    try {
      const directory = await realpath(value)
      if ((await stat(directory)).isDirectory()) return directory
    } catch { /* Report an actionable path error without switching to another directory. */ }
    throw new ComparisonError('bad-request', '目录不存在或无法访问，请重新选择：' + value)
  }

  private async registeredProjects(): Promise<Array<{id?: string; path?: string; title?: string; sessionIds?: string[]}>> {
    const workspaces = await this.host.listProjects?.() ?? []
    return Array.isArray(workspaces) ? workspaces : []
  }

  async projects(): Promise<ComparisonProject[]> {
    const rows = await this.registeredProjects()
    const projects = new Map<string, ComparisonProject>()
    for (const row of rows) {
      if (typeof row?.path !== 'string') continue
      const path = await this.checkedDirectory(row.path).catch(() => undefined)
      if (path && !projects.has(path)) {
        projects.set(path, {path, name: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : basename(path) || path})
      }
    }
    return [...projects.values()]
  }

  private async standaloneDirectory(requested?: string, contextSessionId?: string, layoutManaged = false,
    nativeWorkbench = false): Promise<{cwd: string; origin?: ComparisonPrepare['workspaceOrigin']; confirmed?: boolean}> {
    const settings = await this.settings()
    const preferences = comparisonPreferences(settings)
    const workspaceSource = layoutManaged ? 'context' : preferences.workspaceSource
    let value = requested
    let confirmed = true
    let origin: ComparisonPrepare['workspaceOrigin'] = 'selected'
    if (value === undefined) {
      if (workspaceSource === 'fixed') { value = preferences.fixedWorkspace; origin = 'fixed' }
      else if (workspaceSource === 'recent') { value = settings.standaloneCwd; origin = 'recent' }
      else if (workspaceSource === 'context' && contextSessionId) {
        const sessionId = text(contextSessionId, '当前项目会话', 240)
        const workspace = (await this.registeredProjects()).find(item => item?.sessionIds?.includes(sessionId))
        const owner = (await this.store.read()).runs.find(run => run.routes.some(route => ownsSession(route, sessionId)))
        const runs = (await this.store.read()).runs
        let original = owner
        const visited = new Set<string>()
        while (original?.parentRunId && !visited.has(original.id)) {
          visited.add(original.id)
          const parent = runs.find(run => run.id === original!.parentRunId)
          if (!parent) break
          original = parent
        }
        const observed = typeof workspace?.path !== 'string' && !original
          ? await this.native.observe(sessionId).catch(error => { if (!nativeWorkbench) throw error })
          : undefined
        value = typeof workspace?.path === 'string' ? workspace.path : original?.sourceCwd ?? observed?.cwd
        confirmed = nativeWorkbench || typeof workspace?.path === 'string' || Boolean(original)
        origin = 'context'
      }
    }
    if (nativeWorkbench && !value && workspaceSource === 'context') {
      const last = settings.standaloneCwd && await this.checkedDirectory(settings.standaloneCwd).catch(() => undefined)
      value = last || (await this.projects())[0]?.path
      origin = value === last ? 'recent' : 'context'
    }
    if (value === undefined || value === '') return {cwd: ''}
    return {cwd: await this.checkedDirectory(value), origin, confirmed}
  }

  async prepareStandalone(cwd?: string, contextSessionId?: string, layoutManaged = false, nativeWorkbench = false): Promise<ComparisonPrepare> {
    const directory = await this.standaloneDirectory(cwd, contextSessionId, layoutManaged, nativeWorkbench)
    const result: ComparisonPrepare = {
      ...(nativeWorkbench && this.native.canCreateWorkbench() ? {nativeWorkbench: true} : {}),
      source: {sessionId: '', cwd: directory.cwd, active: false, children: [], childrenKnown: true},
      settings: await this.settings(), models: await this.options.models?.().catch(() => []) ?? [],
      capabilities: this.native.capabilities(), workspaceOrigin: directory.origin, workspaceRequired: !directory.cwd || directory.confirmed === false,
    }
    if (!directory.cwd) return result
    if (nativeWorkbench) result.git = await this.inspectGit(directory.cwd)
    else {
      try { result.code = await inspectSnapshotSource(directory.cwd) }
      catch (error) { result.codeError = message(error) }
    }
    await this.addWorktreeOptions(result)
    return result
  }

  async inspectGit(cwd: string) { return inspectWorkbenchGit(await this.checkedDirectory(cwd)) }

  async previewInitialGit(cwd: string) { return previewInitialGitCommit(await this.checkedDirectory(cwd)) }

  async commitInitialGit(cwd: string, fingerprint: string, paths: unknown) {
    if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string')) {
      throw new ComparisonError('bad-request', '请确认首个提交的文件。')
    }
    const directory = await this.checkedDirectory(cwd)
    const {root} = await inspectWorkbenchGit(directory)
    return this.locked(`git:init:${root}`, () => createInitialGitCommit(directory, fingerprint, paths))
  }

  private async recordGitLaunch(git: WorkbenchGitState) {
    if (git.status !== 'ready') throw new ComparisonError('git-setup-required', '此项目尚无共同提交。请先确认首个提交，或仅打开对话。')
    return {mergeTarget: {cwd: git.root, branch: git.branch, repositoryIdentity: await readComparisonRepositoryIdentity(git.root)},
      gitWarning: git.dirty ? '新窗口从共同提交开始，不包含原目录的未提交改动。原目录及其改动会保留。' : undefined}
  }

  private async assertLaunchSnapshot(target: ComparisonRun['mergeTarget'], snapshot: ComparisonSnapshot | undefined) {
    const git = target && await this.inspectGit(target.cwd)
    if (!target || !snapshot || snapshot.repositoryIdentity !== target.repositoryIdentity || snapshot.repoRoot !== target.cwd ||
      git?.status !== 'ready' || git.branch !== target.branch || git.head !== snapshot.baseCommit) {
      throw new ComparisonError('source-changed', '项目的仓库、分支或共同提交已变化，请重新打开工作台。')
    }
  }

  private async addWorktreeOptions(result: ComparisonPrepare): Promise<void> {
    const root = result.code?.repoRoot ?? await gitWorktreeRoot(result.source.cwd).catch(() => undefined)
    if (!root) return
    result.source.branch = await gitWorktreeBranch(root).catch(() => undefined)
    result.worktrees = await registeredWorktrees(root).catch(() => undefined)
  }

  async worktreeOptions(id: string) {
    const run = await this.read(id)
    const root = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
    if (!root) return {git: false, canCreate: false, worktrees: []}
    const canCreate = Boolean(await gitWorktreeHead(root))
    return {git: true, canCreate, worktrees: canCreate ? await registeredWorktrees(root) : []}
  }

  async openStandalone(input: ComparisonStandaloneStart): Promise<ComparisonRun> {
    const key = `standalone:${text(input.clientRequestId, '请求标识', 120)}`
    return this.locked(key, async () => {
      const nativeWorkbench = input.nativeWorkbench === true
      if (input.layout !== undefined || nativeWorkbench) await Promise.allSettled([...this.modelWrites])
      const db = await this.store.read()
      const existing = db.runs.find(run => run.entry === 'standalone' && run.triggerKey === key)
      if (existing) return existing
      const preferences = comparisonPreferences(db.settings, nativeWorkbench)
      const layout = input.layout !== undefined ? requireLayout(input.layout) : nativeWorkbench
        ? requireLayout(preferences.defaultLayout === 'auto' || preferences.defaultLayout === 'single' ? 'dual' : preferences.defaultLayout) : undefined
      const preset = layout ? undefined : db.settings.presets.find(p => p.id === (input.presetId ?? preferences.standalonePresetId))
      const gitLaunch = nativeWorkbench && input.requireGitChoice === true
      const mode = gitLaunch ? (input.chatOnly === true ? 'plan' : 'trial') : input.mode ?? preset?.mode ?? 'plan'
      if (mode !== 'plan' && mode !== 'trial') throw new ComparisonError('bad-request', '运行方式无效。')
      const {cwd, confirmed} = await this.standaloneDirectory(input.cwd, input.contextSessionId, Boolean(layout), nativeWorkbench)
      if (!cwd || confirmed === false) throw new ComparisonError('workspace-required', '请选择工作空间后再打开窗口。')
      const git = gitLaunch && input.chatOnly !== true ? await this.inspectGit(cwd) : undefined
      const launch = git && await this.recordGitLaunch(git)
      const gitRoot = !gitLaunch && nativeWorkbench && layout && layout.count > 1 && preferences.standaloneWorktree === 'create'
        ? await gitWorktreeRoot(cwd).catch(() => undefined) : undefined
      const separateWorktrees = gitLaunch ? Boolean(launch) : Boolean(gitRoot && await gitWorktreeHead(gitRoot))
      const savedModels = layout ? preferences.layoutModels[layout.id] : undefined
      const slots: ComparisonStandaloneSlot[] = layout ? await Promise.all(Array.from({length: layout.count}, async (_, index) => {
        const saved = savedModels?.[index]
        const model = saved && await this.options.validateModel(saved).then(() => saved, () => undefined)
        const useProject = nativeWorkbench ? (!gitLaunch && index === 0) || !separateWorktrees
          : mode === 'plan' && preferences.standaloneWorktree === 'current'
        return {title: `窗口 ${index + 1}`, instruction: '', ...(model ? {model} : {}),
          ...(useProject ? {workspace: {mode: 'current'}} : {})}
      })) : parseSlots(input.slots ?? preset?.slots ?? [{title: '窗口 1'}, {title: '窗口 2'}], true)
      if (!nativeWorkbench) for (const slot of slots) assertWorkspaceMode(slot.workspace, mode)
      const capability = this.native.capabilities()
      if (nativeWorkbench && (gitLaunch ? separateWorktrees : mode === 'trial') && this.host.requiresTrialSandbox === true && !capability.trial) {
        throw new ComparisonError('unavailable', '当前系统没有可验证的候选工作区写入沙箱。')
      }
      if (nativeWorkbench ? !this.native.canCreateWorkbench() : !capability[mode]) {
        throw new ComparisonError('unavailable', capability.reason || '当前 宿主 不支持此运行方式。')
      }
      if (!layout) for (const slot of slots) if (slot.model) await this.options.validateModel(slot.model)
      if (!Array.isArray(input.includeUntracked ?? []) || (input.includeUntracked ?? []).some(p => typeof p !== 'string')) {
        throw new ComparisonError('bad-request', '文件选择无效。')
      }
      const id = randomUUID()
      const taskId = `standalone-${id}`
      const run: ComparisonRun = {id, entry: 'standalone', layout: layout?.id, taskId, sourceSessionId: taskId, sourceCwd: cwd,
        conversationStarted: false,
        ...(nativeWorkbench ? {nativeWorkbench: true, sourceAtSeq: -1} : {}),
        ...(gitLaunch ? {gitLaunch: true, ...(launch || {chatOnly: true})} : {}),
        createdAt: now(), updatedAt: now(), trigger: 'manual', triggerKey: key, phase: 'preparing', question: '',
        mode, presetId: preset?.id, testCommand: command(input.testCommand ?? preset?.testCommand), attachments: [],
        worktree: structuredClone(preferences.worktree), stopOthersOnSelect: db.settings.stopOthersOnSelect,
        collapseUnselected: preferences.collapseUnselected, remindWorktreeCleanup: preferences.remindWorktreeCleanup,
        includeUntracked: input.includeUntracked ?? [],
        routes: slots.map(slot => { const routeId = randomUUID(); return {...slot, id: routeId,
          sessionId: `session-comparison-${routeId}-1`, phase: 'pending', attempt: 1, dispatches: []} })}
      await this.store.update(state => {state.runs.push(run); state.settings.standaloneCwd = cwd})
      void this.locked(id, () => this.advance(id, input.expectedFingerprint)).catch(error => this.fail(id, error))
      return run
    })
  }

  async prepare(sourceSessionId: string, nativeWorkbench = false): Promise<ComparisonPrepare> {
    const source = await this.native.observe(text(sourceSessionId, '来源会话', 240))
    const result: ComparisonPrepare = {
      ...(nativeWorkbench && this.native.canCreateWorkbench() ? {nativeWorkbench: true} : {}),
      source: {sessionId: source.sessionId, cwd: source.cwd,
      active: source.activeTurnStartSeq !== null || source.status==='running', model: source.model, children:source.children,
      childrenKnown:source.childrenKnown, latestCompletedSeq:latestSafeBoundary(source.events)}, settings: await this.settings(),
      models: await this.options.models?.().catch(() => []) ?? [], capabilities: this.native.capabilities() }
    if (nativeWorkbench) result.git = await this.inspectGit(source.cwd)
    else {
      try { result.code = await inspectSnapshotSource(source.cwd) }
      catch (error) { result.codeError = message(error) }
    }
    await this.addWorktreeOptions(result)
    return result
  }

  async start(input: ComparisonStart, trigger: {kind: 'manual' | 'tool'; key?: string; callId?: string} = {kind: 'manual'}): Promise<ComparisonRun> {
    const sourceId = text(input.sourceSessionId, '来源会话', 240)
    return this.locked(`source:${sourceId}`, async () => {
      const db = await this.store.read()
      const triggerKey = trigger.kind === 'tool' ? trigger.key : input.clientRequestId ? `client:${text(input.clientRequestId, '请求标识', 120)}` : undefined
      if (triggerKey) {
        const previous = db.runs.find(r => r.sourceSessionId === sourceId && r.triggerKey === triggerKey)
        if (previous) return previous
      }
      if (trigger.kind === 'manual' && input.nativeWorkbench === true && input.resumeExisting === true) {
        const active = db.runs.filter(run => activeSourceWorkbench(run, sourceId))
        const existing = active.filter(waitingForWorkbenchPreparation).at(-1) ?? active.at(-1)
        if (existing) return existing
      }
      if (trigger.kind === 'tool') {
        if (db.settings.automatic === 'manual') throw new ComparisonError('disabled', '自动调用已关闭，请使用手动方案对比入口。')
        const existing = !input.nativeWorkbench && db.runs.find(r => r.sourceSessionId === sourceId &&
          ((trigger.key && r.triggerKey === trigger.key) || ['waiting_source', 'preparing', 'running'].includes(r.phase)))
        if (existing) return existing
        const owning = db.runs.find(r => !r.nativeWorkbench && r.routes.some(c => ownsSession(c, sourceId)))
        if (owning && db.continuations[owning.taskId]?.sessionId !== sourceId) {
          throw new ComparisonError('recursive-comparison', '比较中的候选路线不能再次自动创建候选。')
        }
      }
      const preferences = comparisonPreferences(db.settings)
      const preset = db.settings.presets.find(p => p.id === (input.presetId ?? preferences.taskPresetId))
      if (input.nativeWorkbench === true) {
        if (input.presetId && !preset) throw new ComparisonError('needs-configuration', '找不到指定的任务预设。')
        return this.openNativeTask(sourceId, input, trigger, triggerKey, preset, db.settings)
      }
      if (trigger.kind === 'tool' && !preset) throw new ComparisonError('needs-configuration', '请先在' + BRAND_NAME + '的方案对比设置中保存模型预设。')
      const slots = validateComparisonSlots(trigger.kind === 'tool' ? preset?.slots : input.slots ?? preset?.slots)
      const mode = input.mode ?? preset?.mode ?? 'plan'
      if (mode !== 'plan' && mode !== 'trial') throw new ComparisonError('bad-request', '运行方式无效。')
      for (const slot of slots) assertWorkspaceMode(slot.workspace, mode)
      if (trigger.kind === 'tool' && mode !== preset?.mode) throw new ComparisonError('mode-not-allowed', '模型必须使用用户预设的运行方式。')
      const capability = this.native.capabilities()
      if (!capability[mode]) throw new ComparisonError('unavailable', capability.reason || '当前 宿主 不支持此运行方式。')
      for (const slot of slots) await this.options.validateModel(slot.model)
      const source = await this.native.observe(sourceId)
      if (source.origin === 'subagent') throw new ComparisonError('subagent-source', '请从主线会话发起方案对比，子任务由原主线继续管理。')
      if (trigger.kind === 'tool' && (source.activeTurnStartSeq === null || typeof trigger.callId !== 'string' || !trigger.callId.trim())) {
        throw new ComparisonError('bad-state', '无法确认当前来源回合的工具调用。')
      }
      const question = text(input.question, '新问题')
      const attachments = input.attachments ?? []
      if (!Array.isArray(attachments) || attachments.length > 16 || attachments.some(f => !f || typeof f.name !== 'string' || typeof f.type !== 'string' || !Number.isSafeInteger(f.size) || f.size < 0)) {
        throw new ComparisonError('bad-request', '附件清单无效。')
      }
      if (!Array.isArray(input.includeUntracked ?? []) || (input.includeUntracked ?? []).some(p => typeof p !== 'string')) throw new ComparisonError('bad-request', '文件选择无效。')
      const parent = db.runs.find(r => r.routes.some(c => ownsSession(c, sourceId)))
      const startFrom = trigger.kind === 'tool' ? 'after-team' : input.startFrom ?? preferences.defaultStartFrom
      if (!['latest-completed', 'after-current', 'after-team'].includes(startFrom)) throw new ComparisonError('bad-request', '上下文起点无效。')
      const id = randomUUID()
      const run: ComparisonRun = {id, entry: 'task', taskId: parent?.taskId ?? sourceId, sourceSessionId: sourceId, sourceCwd: source.cwd,
        conversationStarted: false,
        workbenchName: sourceWorkbenchTitle(source.events),
        createdAt: now(), updatedAt: now(), trigger: trigger.kind, triggerKey,
        phase: (startFrom !== 'latest-completed' && sourceBusy(source)) ||
          latestSafeBoundary(source.events) === null ? 'waiting_source' : 'preparing', startFrom,
        sourceTurnStartSeq: source.activeTurnStartSeq ?? undefined, waitStartedAt: now(),
        sourceToolCallId: trigger.kind === 'tool' ? trigger.callId : undefined,
        sourceRequestSeq: [...source.events].reverse().find(event => event.type === 'user/message' &&
          (event.data.message ?? event.data).source?.kind === 'user')?.seq,
        waitingChildren: startFrom === 'after-team' ? (source.children ?? []).filter(child => child.active || child.status === 'unknown')
          .map(child => ({sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
            priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued'})) : undefined,
        question, mode, presetId: preset?.id, testCommand: command(input.testCommand ?? preset?.testCommand),
        worktree: structuredClone(preferences.worktree), stopOthersOnSelect: db.settings.stopOthersOnSelect,
        collapseUnselected: preferences.collapseUnselected, remindWorktreeCleanup: preferences.remindWorktreeCleanup,
        attachments, includeUntracked: input.includeUntracked ?? [], parentRunId: parent?.id,
        mainline:{sessionId:sourceId,title:'原主线',cwd:source.cwd,model:source.model,
          branch:await gitWorktreeBranch(source.cwd).catch(() => undefined),
          phase:sourceBusy(source)?'running':'idle',children:source.children??[],childrenKnown:source.childrenKnown===true},
        routes: slots.map(slot => { const routeId = randomUUID(); return {...slot, id: routeId,
          sessionId: `session-comparison-${routeId}-1`, phase: 'pending', attempt: 1, dispatches: []} })}
      await this.store.update(state => { state.runs.push(run) })
      // The durable intention is returned before creating sessions or waiting for the caller's own turn.
      void this.locked(id, () => this.advance(id, input.expectedFingerprint)).catch(error => this.fail(id, error))
      return run
    })
  }

  private async openNativeTask(sourceId: string, input: ComparisonStart,
    trigger: {kind: 'manual' | 'tool'; callId?: string}, triggerKey: string | undefined,
    preset: ComparisonSettings['presets'][number] | undefined, settings: ComparisonSettings): Promise<ComparisonRun> {
    if (!this.native.canCreateWorkbench()) throw new ComparisonError('unavailable', '当前 宿主 不支持打开原生会话工作台。')
    const source = await this.native.observe(sourceId)
    if (source.origin === 'subagent') {
      throw new ComparisonError('subagent-source', '请从主线会话打开工作台。')
    }
    const tool = trigger.kind === 'tool'
    if (tool && (source.activeTurnStartSeq === null || !trigger.callId?.trim())) {
      throw new ComparisonError('bad-state', '无法确认当前来源回合的工具调用。')
    }
    if (typeof input.question !== 'string') throw new ComparisonError('bad-request', '新问题必须是文本。')
    const question = input.question.trim() ? text(input.question, '新问题') : ''
    const requestedMode = tool ? preset?.mode ?? 'plan' : input.mode ?? preset?.mode ?? 'plan'
    if (requestedMode !== 'plan' && requestedMode !== 'trial') throw new ComparisonError('bad-request', '运行方式无效。')
    const cwd = await this.checkedDirectory(source.cwd)
    const gitRoot = await gitWorktreeRoot(cwd).catch(() => undefined)
    const committed = gitRoot && await gitWorktreeHead(gitRoot)
    const gitLaunch = input.requireGitChoice === true
    const launch = gitLaunch && committed ? await this.recordGitLaunch(await this.inspectGit(cwd)) : undefined
    const mode = committed ? requestedMode : 'plan'
    if (mode === 'trial' && this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
      throw new ComparisonError('unavailable', '当前系统没有可验证的候选工作区写入沙箱。')
    }
    const preferences = comparisonPreferences(settings)
    const count = settings.taskWindowCount ?? (preset ? preset.slots.length + 1 : preferences.taskWindowCount)
    const configured = Array.from({length: count - 1}, (_, index) => preset?.slots[index])
    const routes = await Promise.all(configured.map(async (slot, index): Promise<ComparisonRoute> => {
      const routeId = randomUUID()
      const model = slot?.model && await this.options.validateModel(slot.model).then(() => slot.model, () => undefined)
      return {id: routeId, title: slot?.title ?? `窗口 ${index + 1}`, instruction: slot?.instruction ?? '', model,
        workspace: gitLaunch ? undefined : committed ? slot?.workspace : {mode: 'current'}, sessionId: `session-comparison-${routeId}-1`,
        phase: 'pending', attempt: 1, dispatches: []}
    }))
    const branch = gitRoot && await gitWorktreeBranch(cwd).catch(() => undefined)
    const children = source.children ?? []
    const waitForTeam = tool || input.startFrom !== 'latest-completed'
    routes.unshift({id: 'mainline', title: '主线', sessionId: sourceId, model: source.model, instruction: '', cwd, repoRoot: gitRoot ?? cwd,
      branch, workspace: {mode: 'current'}, phase: 'idle', attempt: 1, dispatches: []})
    const id = randomUUID()
    const run: ComparisonRun = {id, entry: 'task', nativeWorkbench: true, taskId: sourceId, sourceSessionId: sourceId, sourceCwd: cwd,
      ...(gitLaunch ? {gitLaunch: true, ...launch} : {}),
      conversationStarted: false, workbenchSourceSeq: lastSourceEvent(source) ?? -1,
      workbenchName: sourceWorkbenchTitle(source.events),
      createdAt: now(), updatedAt: now(), trigger: trigger.kind, triggerKey, phase: waitForTeam && sourceBusy(source) ? 'waiting_source' : 'preparing',
      startFrom: waitForTeam ? 'after-team' : 'latest-completed', sourceTurnStartSeq: source.activeTurnStartSeq ?? undefined,
      sourceToolCallId: trigger.callId, sourceRequestSeq: lastUserRequest(source), waitStartedAt: now(),
      waitingChildren: waitForTeam ? children.filter(child => child.active || child.status === 'unknown').map(child => ({
        sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
        priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued',
      })) : undefined,
      question, mode: gitLaunch ? requestedMode : mode, presetId: preset?.id, testCommand: command((!tool ? input.testCommand : undefined) ?? preset?.testCommand),
      worktree: structuredClone(preferences.worktree), includeUntracked: [], attachments: [], routes,
      mainline: {sessionId: sourceId, title: '主线', cwd, model: source.model, branch,
        phase: sourceBusy(source) ? 'running' : 'idle', children, childrenKnown: source.childrenKnown === true},
      stopOthersOnSelect: settings.stopOthersOnSelect, collapseUnselected: preferences.collapseUnselected,
      remindWorktreeCleanup: preferences.remindWorktreeCleanup}
    await this.store.update(state => { state.runs.push(run) })
    void this.locked(id, () => this.advance(id)).catch(error => this.fail(id, error))
    return run
  }

  private async fail(id: string, error: unknown): Promise<void> {
    await this.mutate(id, run => { run.phase = 'needs_attention'; run.error = message(error) }).catch(() => undefined)
  }

  private async teamReady(run: ComparisonRun, source: Awaited<ReturnType<Native['observe']>>): Promise<boolean> {
    if (source.childrenKnown !== true) throw new ComparisonError('team-unknown', '无法确认本轮子任务状态，请检查后重试；也可以明确选择使用已有上下文立即分支。')
    const waiting = [...run.waitingChildren ?? []]
    const anchorSeq = run.sourceTurnStartSeq ?? run.sourceRequestSeq
    const anchorTime = anchorSeq === undefined ? undefined : source.events[anchorSeq]?.time
    for (const child of source.children ?? []) {
      if ((child.active || (Number.isFinite(anchorTime) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt! >= anchorTime!)) &&
          !waiting.some(item => item.sessionId === child.sessionId)) {
        waiting.push({sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
          priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued'})
      }
    }
    for (let index = 0; index < waiting.length; index++) {
      const parentId = waiting[index].parentSessionId
      if (!parentId || parentId === source.sessionId || waiting.some(item => item.sessionId === parentId)) continue
      const parent = source.children?.find(item => item.sessionId === parentId)
      if (!parent) throw new ComparisonError('team-unknown', '无法确认嵌套子任务的父任务状态。')
      waiting.push({sessionId: parent.sessionId, parentSessionId: parent.parentSessionId, baselineSeq: parent.lastEventSeq})
    }
    if (!isDeepStrictEqual(waiting, run.waitingChildren)) await this.mutate(run.id, value => {value.waitingChildren = waiting})
    let reason = sourceRootBusy(source) ? '等待主线完成本轮并汇总子任务结果' : ''
    for (const pending of waiting) {
      const child = source.children?.find(item => item.sessionId === pending.sessionId)
      if (!child || child.status === 'unknown') throw new ComparisonError('team-unknown', '有子任务的状态无法确认，请检查后重试。')
      if (['failed', 'interrupted'].includes(child.status)) throw new ComparisonError('team-failed', `${child.title ?? '子任务'}未正常完成，请在主线处理后重试。`)
      if (child.active) {reason = `等待${child.title ?? '子任务'}完成`; continue}
      if (pending.mustAdvance && (!Number.isFinite(child.lastTurnEndAt) || child.lastTurnEndAt! <= (pending.priorTurnEndAt ?? -Infinity))) {
        throw new ComparisonError('team-cancelled', '等待的子任务消息未执行或已取消，请在主线核对后重试。')
      }
      const parent = !pending.parentSessionId || pending.parentSessionId === source.sessionId ? source : await this.native.observe(pending.parentSessionId)
      const settlement = [...parent.childSettlements ?? []].reverse().find(item => item.sessionId === child.sessionId &&
        Number.isFinite(child.lastTurnEndAt) && item.time >= child.lastTurnEndAt!)
      if (settlement?.outcome === 'failed') throw new ComparisonError('team-failed', `${child.title ?? '子任务'}的结果未通过原生校验，请在主线处理后重试。`)
      if (!settlement || !hasSummaryAfter(parent, settlement.seq)) {
        reason = `等待主线接收并汇总${child.title ?? '子任务'}的结果`
      }
    }
    if (reason) {
      if (Date.now() - Date.parse(run.waitStartedAt ?? run.createdAt) >= 10 * 60_000) {
        throw new ComparisonError('wait-timeout', '已等待超过 10 分钟，原任务仍继续运行。可检查主线后从当前进度重新准备。')
      }
      await this.mutate(run.id, value => {value.phase = 'waiting_source'; value.waitReason = reason})
      return false
    }
    return true
  }

  private async advance(id: string, expectedFingerprint?: string): Promise<void> {
    let run = await this.read(id)
    if (run.phase === 'cancelled' || run.phase === 'ready' || run.phase === 'needs_attention') return
    if (run.restoration) { await this.prepareRestoration(id); return }
    if (run.nativeWorkbench) { await this.advanceNativeWorkbench(run); return }
    if (run.entry === 'standalone' && run.sourceAtSeq === undefined) {
      let snapshot: ComparisonSnapshot | undefined
      if (!run.layout || run.routes.some(route => route.workspace?.mode !== 'current')) {
        try {
          await inspectSnapshotSource(run.sourceCwd)
          snapshot = await captureComparisonSnapshot(run.sourceCwd, {id: `base-${id}-${randomUUID()}`,
            includeUntracked: run.includeUntracked, expectedFingerprint})
        } catch (error) {
          if (run.mode === 'trial' || !/not a git repository/i.test(message(error))) throw error
        }
      }
      run = await this.mutate(id, value => {value.sourceAtSeq = -1; value.snapshot = snapshot; value.snapshotId = snapshot?.id;
        value.baseCommit = snapshot?.baseCommit; value.snapshotCapturedAt = now(); value.contextPartial = false})
    }
    if (run.sourceAtSeq === undefined) {
      const source = await this.native.observe(run.sourceSessionId)
      const parallel = run.startFrom === 'latest-completed'
      const afterTeam = run.startFrom === 'after-team'
      if (afterTeam) {
        if (source.events.some(event => event.seq > (run.sourceRequestSeq ?? -1) && event.type === 'user/message' &&
            (event.data.message ?? event.data).source?.kind === 'user')) {
          throw new ComparisonError('source-changed', '主线已收到新的用户请求，请从当前任务重新发起。')
        }
        if (!await this.teamReady(run, source)) return
      }
      if (!parallel && run.sourceTurnStartSeq !== undefined) {
        const end = source.events.find(e => e.type === 'turn/end' && e.seq > run.sourceTurnStartSeq!)
        if (!end) return
        const data = end.data as any
        if (data?.reason?.kind !== 'completed') throw new Error('来源回合未正常完成。请回到来源处理后重新发起。')
        if (!afterTeam && source.events.some(e => e.seq > end.seq && ['turn/start', 'user/message'].includes(e.type))) {
          throw new Error('来源已进入之后的回合，本次请求不会自动改用新的上下文。请重新发起。')
        }
        if (sourceRootBusy(source)) throw new Error('来源已经开始新回合或仍有待发消息。请从稳定进度重新发起。')
      } else if (!parallel && sourceRootBusy(source)) return
      const boundary = parallel ? latestSafeBoundary(source.events) : source.latestCompletedSeq
      if (boundary === null) {
        if (parallel) {
          if (run.phase !== 'waiting_source') await this.mutate(id, value => {value.phase='waiting_source'})
          return
        }
        throw new Error('来源会话尚无可继承的已完成轮次。请完成一轮对话后再发起。')
      }
      if (run.trigger === 'tool' && !run.manualSourceRetry) {
        const durableEvents = await this.native.readDurableEvents(run.sourceSessionId).catch(() => undefined)
        const acknowledgementEnd = source.events.find(event => event.type === 'turn/end' && event.seq > (run.sourceTurnStartSeq ?? Infinity))?.seq
        if (!durableEvents || !confirmsToolStart(durableEvents, run, acknowledgementEnd ?? boundary)) {
          throw new Error('未能从来源记录确认本次启动工具已成功。请手动重试准备后继续。')
        }
      }
      validateBoundary(source.events, boundary)
      const beforeHead = lastSourceEvent(source)
      let snapshot: ComparisonSnapshot | undefined
      let gitSource = false
      try { await inspectSnapshotSource(source.cwd); gitSource = true } catch (error) {
        if (run.mode === 'trial' || !/not a git repository/i.test(message(error))) throw new Error(`无法建立共同代码起点。${message(error)}`)
      }
      if (gitSource) snapshot = await captureComparisonSnapshot(source.cwd, {id: `base-${id}-${randomUUID()}`,
        includeUntracked: run.includeUntracked,
        expectedFingerprint:parallel && sourceBusy(source) ? undefined : expectedFingerprint})
      const after = await this.native.observe(run.sourceSessionId)
      if (after.cwd !== source.cwd || (afterTeam && (sourceBusy(after) || after.childrenKnown !== true ||
          !isDeepStrictEqual(source.children, after.children))) || (!parallel && (sourceRootBusy(after) ||
          after.latestCompletedSeq !== boundary || lastSourceEvent(after) !== beforeHead)) ||
          !isDeepStrictEqual(source.events.slice(0,boundary+1),after.events.slice(0,boundary+1)) ||
          after.model?.provider !== source.model?.provider || after.model?.model !== source.model?.model ||
          after.agentPreset !== source.agentPreset || after.permissionMode !== source.permissionMode) {
        throw new Error('准备起点时来源会话发生变化，请从稳定进度重新发起。')
      }
      run = await this.mutate(id, value => { value.sourceAtSeq = boundary; value.sourceCwd = source.cwd;
        value.snapshot = snapshot; value.snapshotId = snapshot?.id; value.baseCommit = snapshot?.baseCommit;
        value.snapshotCapturedAt=now();value.contextPartial=sourceBusy(source) || source.childrenKnown !== true ||
          after.latestCompletedSeq !== boundary || after.activeTurnStartSeq !== null;
        value.phase = 'preparing'; value.error = undefined; value.waitReason = undefined })
    }
    for (const route of run.routes) {
      if (route.phase !== 'pending' && route.phase !== 'preparing') continue
      await this.prepareRoute(id, route.id)
    }
    await this.refresh(id)
  }

  private async advanceNativeWorkbench(run: ComparisonRun): Promise<void> {
    const {id} = run
    if (run.gitSetupRequired) return
    if (run.entry === 'standalone' && !run.snapshot && run.routes.some(route => !route.workspace)) {
      const root = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
      const commit = root && await gitWorktreeHead(root)
      const snapshot = commit ? await captureCommittedComparisonSnapshot(run.sourceCwd, {id: `base-${id}-${randomUUID()}`}) : undefined
      if (run.gitLaunch) await this.assertLaunchSnapshot(run.mergeTarget, snapshot)
      run = await this.mutate(id, saved => {
        saved.snapshot = snapshot
        saved.snapshotId = snapshot?.id
        saved.baseCommit = snapshot?.baseCommit
        saved.snapshotCapturedAt = snapshot && now()
        if (!snapshot) for (const route of saved.routes) route.workspace = {mode: 'current'}
      })
    }
    if (run.sourceAtSeq === undefined) {
      const source = await this.native.observe(run.sourceSessionId)
      const waitForTeam = run.startFrom !== 'latest-completed'
      if (source.cwd !== run.sourceCwd) {
        throw new ComparisonError('source-changed', '主线目录已变化，请从当前任务重新发起。')
      }
      if (waitForTeam && run.startFrom && (lastUserRequest(source) ?? -1) > (run.sourceRequestSeq ?? -1)) {
        throw new ComparisonError('source-changed', '主线已收到新的用户请求，请从当前任务重新发起。')
      }
      if (waitForTeam && !await this.teamReady(run, source)) return
      const durableEvents = await this.native.readDurableEvents(run.sourceSessionId)
      if (waitForTeam && run.sourceTurnStartSeq !== undefined) {
        const end = durableEvents.find(event => event.type === 'turn/end' && event.seq > run.sourceTurnStartSeq!)
        if (!end || end.data.reason?.kind !== 'completed') {
          throw new ComparisonError('source-failed', '主线回合未正常完成，请从当前会话重新打开工作台。')
        }
        if (run.trigger === 'tool' && !run.manualSourceRetry && !confirmsToolStart(durableEvents, run, end.seq)) {
          throw new ComparisonError('tool-unconfirmed', '宿主 尚未确认本次发起，请从主线重新打开工作台。')
        }
      }
      const boundary = latestSafeBoundary(durableEvents) ?? -1
      if (waitForTeam && source.latestCompletedSeq !== null && boundary !== source.latestCompletedSeq) {
        throw new ComparisonError('source-changed', '暂时无法确认主线汇总后的完整上下文，请从当前任务重新发起。')
      }
      const root = await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
      const commit = root && await gitWorktreeHead(root)
      if (run.gitLaunch && !run.chatOnly && !commit) {
        await this.mutate(id, saved => { saved.gitSetupRequired = true; saved.phase = 'preparing'; saved.waitReason = undefined })
        return
      }
      const launch = run.gitLaunch && !run.chatOnly && !run.mergeTarget ? await this.recordGitLaunch(await this.inspectGit(run.sourceCwd)) : undefined
      const snapshot = commit && !run.chatOnly ? await captureCommittedComparisonSnapshot(run.sourceCwd, {id: `base-${id}-${randomUUID()}`}) : undefined
      if (run.gitLaunch && !run.chatOnly) await this.assertLaunchSnapshot(launch?.mergeTarget ?? run.mergeTarget, snapshot)
      const after = await this.native.observe(run.sourceSessionId)
      if (after.cwd !== source.cwd ||
          !isDeepStrictEqual(source.events.slice(0, boundary + 1), after.events.slice(0, boundary + 1)) ||
          (waitForTeam && (sourceBusy(after) || after.childrenKnown !== true ||
            lastSourceEvent(source) !== lastSourceEvent(after) || !isDeepStrictEqual(source.children, after.children)))) {
        throw new ComparisonError('source-changed', '准备外援起点时主线或子任务发生变化，请从当前任务重新发起。')
      }
      run = await this.mutate(id, saved => {
        if (launch) Object.assign(saved, launch)
        saved.sourceAtSeq = boundary
        saved.snapshot = snapshot
        saved.snapshotId = snapshot?.id
        saved.baseCommit = snapshot?.baseCommit
        saved.snapshotCapturedAt = snapshot && now()
        if (!snapshot) {
          saved.mode = 'plan'
          for (const route of saved.routes) route.workspace = {mode: 'current'}
        }
        saved.contextPartial = sourceBusy(after) || after.childrenKnown !== true || boundary !== (after.latestCompletedSeq ?? -1)
        saved.phase = 'preparing'
        saved.error = undefined
        saved.waitReason = undefined
      })
    }
    const preparingRouteIds = new Set(run.routes.filter(route => ['pending', 'preparing'].includes(route.phase)).map(route => route.id))
    for (const route of run.routes) {
      if (!isNativeMainline(run, route) && ['pending', 'preparing'].includes(route.phase)) await this.prepareRoute(id, route.id)
    }
    if (run.trigger === 'tool' && run.question) {
      await this.refreshMainline(id)
      const prepared = await this.read(id)
      const broadcastId = `initial-${id}`
      let batch = prepared.broadcasts?.find(saved => saved.id === broadcastId)
      const initialReservation = !batch
      if (!batch) {
        const routeIds = prepared.routes.filter(route => !isNativeMainline(prepared, route) && !route.additionRequestId && !route.detachedAt)
          .map(route => route.id)
        if (routeIds.length) batch = await this.reserveBroadcast(prepared,
          {clientRequestId: broadcastId, routeIds, text: run.question}, {applyPreset: true, allowUnconfigured: true})
      }
      if (batch) {
        const reserved = await this.read(id)
        const selectedBatch = batch
        await Promise.all(batch.routeIds.map(async routeId => {
          if (!initialReservation && !preparingRouteIds.has(routeId)) return
          const target = this.broadcastTarget(reserved, selectedBatch.id, routeId)
          if (target && ['not-sent', 'uncertain'].includes(target.dispatch.phase)) {
            if (target.dispatch.phase === 'not-sent' && !await this.native.readSelectedModel(target.route.sessionId).catch(() => undefined)) {
              await this.setDispatchPhase(id, routeId, target.dispatch.id, 'not-sent', '请在此窗口选择模型，然后继续本次请求。')
              return
            }
            await this.sendBroadcastTarget(id, selectedBatch, target.route, target.dispatch, undefined, undefined)
          }
        }))
      }
    }
    // Only report 'running' when work is actually under way. A route still preparing, or one
    // waiting for the user to pick a model before the initial dispatch, is not "running".
    await this.mutate(id, saved => {
      const awaiting = saved.routes.some(route => {
        if (isNativeMainline(saved, route)) return false
        if (route.phase === 'pending' || route.phase === 'preparing') return true
        const latest = route.dispatches.at(-1)
        return latest?.phase === 'not-sent' && latest.initial === true
      })
      saved.phase = awaiting ? 'preparing' : 'running'
      if (awaiting) saved.waitReason = saved.waitReason ?? '等待窗口准备或选择模型'
    })
    await this.refresh(id)
  }

  async resumeGitLaunch(id: string, chatOnly = false) {
    return this.locked(id, async () => {
      const run = await this.read(id)
      this.requireActiveRun(run)
      if (!run.gitSetupRequired) return run
      if (run.phase === 'cancelled') throw new ComparisonError('bad-state', '此工作台已取消。')
      const git = chatOnly ? undefined : await this.inspectGit(run.sourceCwd)
      const launch = git && await this.recordGitLaunch(git)
      if (!chatOnly && run.mode === 'trial' && this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
        throw new ComparisonError('unavailable', '当前系统没有可验证的候选工作区写入沙箱。')
      }
      await this.mutate(id, saved => {
        saved.gitSetupRequired = undefined
        saved.chatOnly = chatOnly ? true : undefined
        if (launch) Object.assign(saved, launch)
      })
      try { await this.advance(id) } catch (error) { await this.fail(id, error) }
      return this.read(id)
    })
  }

  private async editableWorkbench(id: string): Promise<ComparisonRun> {
    const run = await this.read(id)
    this.requireActiveRun(run)
    if (!run.nativeWorkbench || run.restoration || !['ready', 'running', 'preparing'].includes(run.phase) ||
        run.sourceAtSeq === undefined || run.gitSetupRequired) {
      throw new ComparisonError('bad-state', '请等工作台准备完成后再管理窗口。')
    }
    return run
  }

  private checkWorkbenchCapacity(run: ComparisonRun): number {
    const count = run.routes.filter(route => !route.cleanedAt && !route.detachedAt).length
    if (count >= 6) throw new ComparisonError('bad-state', '一个工作台最多同时显示 6 个窗口。')
    return count
  }

  async addWorkbenchWindow(id: string, requestId: string): Promise<ComparisonRun> {
    const key = text(requestId, '请求标识', 120)
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id)
      if (run.routes.some(route => route.additionRequestId === key)) return run
      if (run.phase === 'preparing') throw new ComparisonError('busy', '请等当前窗口准备完成。')
      const count = this.checkWorkbenchCapacity(run)
      const layout = LAYOUT_PRESET_LIST.find(preset => preset.count >= Math.max(2, count + 1))!
      return this.appendWorkbenchWindows(run, count, 1, layout.id, key)
    })
  }

  private async appendWorkbenchWindows(run: ComparisonRun, count: number, amount: number, layout: LayoutPresetId, key: string) {
    const models = run.layout && (await this.settings()).layoutModels?.[layout]
    const workspace = run.chatOnly || !routeBaseline(run, {}) ? {mode: 'current' as const} : undefined
    const titles = new Set(run.routes.map(route => route.title))
    let ordinal = run.routes.length + 1
    const routes: ComparisonRoute[] = []
    for (let index = count; index < count + amount; index++) {
      const id = randomUUID()
      const model = models ? models[index] : undefined
      const validModel = model && await this.options.validateModel(model).then(() => model, () => undefined)
      while (titles.has(`窗口 ${ordinal}`)) ordinal++
      const title = `窗口 ${ordinal++}`
      titles.add(title)
      routes.push({id, title, instruction: '', sessionId: `session-comparison-${id}-1`,
        phase: 'pending', attempt: 1, dispatches: [], additionRequestId: key, workspace,
        ...(run.layout ? {layoutModelSlot: {layout, index}} : {}), ...(validModel ? {model: validModel} : {})})
    }
    const appended = await this.mutate(run.id, saved => {
      this.rememberWorkbenchLayout(saved, layout)
      saved.routes.push(...routes)
      saved.phase = 'preparing'
    })
    void this.locked(run.id, async () => {
      const pending = await this.read(run.id)
      if (pending.phase === 'preparing') await this.advanceNativeWorkbench(pending)
    }).catch(error => this.fail(run.id, error))
    return appended
  }

  private rememberWorkbenchLayout(run: ComparisonRun, layout: LayoutPresetId) {
    const previous = run.layout
    if (!previous || previous === layout) return
    for (const [index, route] of run.routes.filter(route => !route.cleanedAt && !route.detachedAt).entries()) {
      route.layoutModelSlot = {layout, index}
      route.layoutModelSince = Date.now()
    }
    run.layout = layout
  }

  private canMoveWorkbenchWindow(run: ComparisonRun, route: ComparisonRoute) {
    return !isNativeMainline(run, route) && run.selection?.routeId !== route.id && !route.cleanedAt &&
      !route.directDeleteIntent && !route.purgeIntent && !this.archivedWorkbenchSessions().has(route.sessionId)
  }

  async resizeWorkbench(id: string, target: unknown, expected: unknown, removals: unknown) {
    const layout = requireLayout(target)
    if (layout.count < 2 || !Array.isArray(expected) || !Array.isArray(removals) || expected.length > 6 ||
        expected.some(routeId => typeof routeId !== 'string') || new Set(expected).size !== expected.length ||
        new Set(removals).size !== removals.length || removals.some(routeId => !expected.includes(routeId)) ||
        removals.length !== Math.max(0, expected.length - layout.count)) {
      throw new ComparisonError('bad-request', '请选择正确数量的窗口。')
    }
    const removed = new Set<string>(removals)
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id)
      const open = run.routes.filter(route => !route.cleanedAt && !route.detachedAt)
      const current = open.map(route => route.id)
      const kept = expected.filter(routeId => !removed.has(routeId))
      // A lost response can be retried after the requested membership has already been saved.
      if (current.length === layout.count && kept.every((routeId, index) => routeId === current[index]) &&
          removals.every(routeId => run.routes.some(route => route.id === routeId && route.detachedAt))) return run
      if (run.phase === 'preparing' || !isDeepStrictEqual(current, expected)) {
        throw new ComparisonError('bad-state', '窗口已变化，请重新选择布局。')
      }
      if (open.length < layout.count) {
        return this.appendWorkbenchWindows(run, open.length, layout.count - open.length, layout.id, randomUUID())
      }
      if (open.some(route => removed.has(route.id) && !this.canMoveWorkbenchWindow(run, route))) {
        throw new ComparisonError('bad-state', '所选窗口暂不能移出，请重新选择。')
      }
      return this.mutate(id, saved => {
        const detachedAt = now()
        for (const route of saved.routes) if (removed.has(route.id)) route.detachedAt = detachedAt
        this.rememberWorkbenchLayout(saved, layout.id)
      })
    })
  }

  async setWorkbenchWindowAttached(id: string, routeId: string, attached: boolean): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.editableWorkbench(id)
      const route = run.routes.find(route => route.id === routeId)
      if (run.phase === 'preparing' || !route || !route.cwd || !this.canMoveWorkbenchWindow(run, route)) {
        throw new ComparisonError('bad-state', '此会话暂不能移出或加回工作台。')
      }
      if (attached === !route.detachedAt) return run
      if (attached) {
        const observation = await this.native.observe(route.sessionId)
        if (observation.cwd !== route.cwd) throw new ComparisonError('source-changed', '此会话已切换目录，请在原生会话中核对。')
      }
      if (attached) this.checkWorkbenchCapacity(run)
      else if (run.routes.filter(item => !item.cleanedAt && !item.detachedAt).length <= 1) {
        throw new ComparisonError('bad-state', '请至少在工作台保留一个窗口。')
      }
      return this.mutate(id, saved => {
        const member = saved.routes.find(item => item.id === routeId)!
        member.detachedAt = attached ? undefined : now()
        const count = saved.routes.filter(item => !item.cleanedAt && !item.detachedAt).length
        this.rememberWorkbenchLayout(saved, LAYOUT_PRESET_LIST.find(layout => layout.count >= Math.max(2, count))!.id)
      })
    })
  }

  private async prepareRoute(id: string, routeId: string): Promise<void> {
    const run = await this.mutate(id, r => { const route = r.routes.find(c => c.id === routeId)!; route.phase = 'preparing'; route.error = undefined })
    const route = run.routes.find(c => c.id === routeId)!
    try {
      const prepare = async () => {
        const directory = await this.routeDirectory(run, route)
        await this.createRouteSession(run, route, directory)
        await this.mutate(id, saved => {
          Object.assign(saved.routes.find(candidate => candidate.id === routeId)!, directory, {
            phase: saved.nativeWorkbench || (saved.entry === 'standalone' && !saved.question)
              ? 'idle' : saved.attachments.length ? 'needs-attachments' : 'pending',
          })
        })
      }
      if (route.workspace?.mode === 'create' || route.workspace?.mode === 'existing' ||
          (run.nativeWorkbench && !route.workspace && routeBaseline(run, route))) await this.locked('worktree:allocation', prepare)
      else await prepare()
      if (!run.nativeWorkbench && !run.attachments.length && (run.entry !== 'standalone' || run.question)) await this.sendInitial(id, routeId)
    } catch (error) {
      await this.mutate(id, r => { const candidate = r.routes.find(c => c.id === routeId)!; candidate.phase = 'failed'; candidate.error = message(error) })
    }
  }

  private createRouteSession(run: ComparisonRun, route: ComparisonRoute, directory: RouteDirectory) {
    const readOnly = Boolean(run.chatOnly || (route.additionRequestId && route.workspace?.mode === 'current'))
    return this.native.createCandidate({sessionId: route.sessionId, sourceSessionId: run.sourceSessionId,
      atSeq: run.sourceAtSeq!, cwd: directory.cwd, repoRoot: directory.repoRoot, model: route.model, mode: readOnly ? 'plan' : run.mode,
      title: route.title, runId: run.id, instruction: route.instruction, testCommand: run.testCommand,
      sourceCwd: run.sourceCwd, ...(run.entry === 'standalone' ? {standalone: true} : {}),
      ...(run.nativeWorkbench ? {nativeWorkbench: true} : {}),
      ...(readOnly ? {chatOnly: true, taskMode: 'plan' as const} : run.nativeWorkbench && run.entry === 'task' && !isNativeMainline(run, route)
        ? {taskMode: route.taskMode ?? run.mode} : run.gitLaunch && run.entry === 'standalone'
          ? {taskMode: run.chatOnly ? 'plan' : 'trial'} : {}),
      ...(run.layout ? {layoutManaged: true} : {})})
  }

  private async routeDirectory(run: ComparisonRun, route: ComparisonRoute,
    saveAllocation?: (allocation: NonNullable<ComparisonRoute['allocatedWorktree']>) => Promise<unknown>): Promise<RouteDirectory> {
    const choice = route.workspace
    if (!run.nativeWorkbench) assertWorkspaceMode(choice, run.mode)
    const snapshot = routeBaseline(run, route)
    const routeKey = `${route.id}-${route.attempt}`
    const linkedSnapshot = run.nativeWorkbench && !choice && snapshot?.repositoryIdentity &&
      snapshot.commit === snapshot.baseCommit ? snapshot : undefined
    if (!choice && snapshot) {
      if (route.cwd && route.repoRoot && !route.allocatedWorktree) return {cwd: route.cwd, repoRoot: route.repoRoot, branch: route.branch}
      if (!linkedSnapshot || (!route.allocatedWorktree && await this.hasLegacyRouteDirectory(snapshot, routeKey))) {
        const checkout = await materializeComparisonSnapshot(snapshot, routeKey,
          run.worktree ? {preferences: run.worktree, windowTitle: route.title, createdAt: run.createdAt,
            projectRoot: await this.originalProjectRoot(run)} : undefined)
        return {cwd: checkout.cwd, repoRoot: checkout.repoRoot, branch: checkout.branch}
      }
    }
    if ((!choice && !linkedSnapshot) || choice?.mode === 'current') {
      if (!run.nativeWorkbench && run.mode !== 'plan') throw new ComparisonError('unavailable', '并行试做需要 Git 项目。')
      const cwd = await this.checkedDirectory(run.sourceCwd)
      const repoRoot = run.nativeWorkbench ? await gitWorktreeRoot(cwd).catch(() => cwd) : cwd
      return {cwd, repoRoot, branch: await gitWorktreeBranch(cwd).catch(() => undefined)}
    }
    const sourceRoot = linkedSnapshot?.repoRoot ?? await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)
    if (!sourceRoot) throw new ComparisonError('unavailable', '选择或新建工作树需要 Git 项目。')
    const persistAllocation = async (allocation: NonNullable<ComparisonRoute['allocatedWorktree']>) => {
      if (saveAllocation) await saveAllocation(allocation)
      else await this.mutate(run.id, value => { value.routes.find(candidate => candidate.id === route.id)!.allocatedWorktree = allocation })
      route.allocatedWorktree = allocation
    }
    let path: string
    if (choice?.mode === 'existing') path = await this.checkedDirectory(choice.path)
    else if (route.allocatedWorktree) path = route.allocatedWorktree.path
    else {
      const preferences = run.worktree ?? defaultWorktreePreferences
      // A linked continuation can start another workbench. Keep sibling worktrees next to the primary project.
      const primary = linkedSnapshot && (await listWorktrees(sourceRoot))[0]?.path
      const projectRoot = (primary && await realpath(primary).catch(() => undefined)) || await this.originalProjectRoot(run)
      const parent = preferences.location === 'custom' ? await this.checkedDirectory(preferences.directory!)
        : preferences.location === 'adjacent' ? join(dirname(projectRoot), '.dsh-worktrees') : join(this.store.directory, 'worktrees')
      if (within(sourceRoot, parent) || within(projectRoot, parent)) throw new ComparisonError('bad-request', '工作树目录必须在项目之外。')
      await mkdir(parent, {recursive: true, mode: 0o700})
      const canonicalParent = await realpath(parent)
      if (within(sourceRoot, canonicalParent) || within(projectRoot, canonicalParent)) throw new ComparisonError('bad-request', '工作树目录必须在项目之外。')
      if (await gitWorktreeRoot(canonicalParent).catch(() => undefined)) throw new ComparisonError('bad-request', '请选择其他 Git 项目之外的工作树位置。')
      const suffix = route.id.slice(0, 12) + '-' + route.attempt
      const creation = choice?.mode === 'create' ? choice : undefined
      const branch = creation?.branch ?? preferences.branchPrefix + (preferences.branchPrefix.endsWith('/') ? '' : '-') + suffix
      const name = creation?.directoryName ?? comparisonWorktreeName(preferences.nameTemplate, basename(projectRoot), route.title, run.createdAt) + '-' + suffix
      path = join(canonicalParent, name)
      if (linkedSnapshot?.repositoryIdentity) {
        const allocation = {path, branch, linked: {repoRoot: sourceRoot, repositoryIdentity: linkedSnapshot.repositoryIdentity, commit: linkedSnapshot.commit}}
        await reserveNamedWorktree(allocation)
        await persistAllocation(allocation)
      } else {
        const baseRef = creation?.baseRef ?? (run.nativeWorkbench && run.entry === 'task' ? run.baseCommit : undefined) ?? 'HEAD'
        const allocation = await createNamedWorktree(sourceRoot, path, branch, baseRef)
        path = allocation.path
        await persistAllocation(allocation)
      }
    }
    const allocation = route.allocatedWorktree
    if (allocation?.linked) {
      if (!linkedSnapshot || allocation.linked.repoRoot !== sourceRoot ||
          allocation.linked.repositoryIdentity !== linkedSnapshot.repositoryIdentity || allocation.linked.commit !== linkedSnapshot.commit) {
        throw new ComparisonError('source-changed', '工作树与本次对比的共同起点不一致。')
      }
      const ready = await ensureReservedNamedWorktree({...allocation, linked: allocation.linked})
      if (ready.linked !== allocation.linked) await persistAllocation(ready)
    }
    const tree = (await registeredWorktrees(sourceRoot)).find(item => item.path === path)
    if (!tree || (route.allocatedWorktree && tree.branch !== route.allocatedWorktree.branch)) {
      throw new ComparisonError('bad-request', '所选目录已不是此项目的可用工作树。')
    }
    const runs = (await this.store.read()).runs
    if (runs.some(value => value.routes.some(candidate => candidate.id !== route.id && !candidate.cleanedAt &&
      (value.id === run.id || (!value.dismissedAt && unfinished.has(candidate.phase))) &&
      (candidate.repoRoot === path || candidate.allocatedWorktree?.path === path || candidate.pendingWorkspace?.allocated?.path === path ||
        candidate.implementationPreparation?.allocated?.path === path ||
        candidate.implementationPreparationHistory?.some(preparation => preparation.allocated?.path === path))))) {
      throw new ComparisonError('in-use', '此工作树已分配给其他窗口。')
    }
    if (!run.nativeWorkbench && run.mode === 'trial') {
      const refs = await this.native.readSessionReferences(path)
      if (refs.some(ref => ref.sessionId !== route.sessionId && !ref.archived)) {
        throw new ComparisonError('in-use', '其他会话仍使用此工作树，请选择另一个目录。')
      }
    }
    const cwd = await this.checkedDirectory(join(path, linkedSnapshot?.cwdRelative ?? relative(sourceRoot, run.sourceCwd)))
    if (!within(path, cwd) || await gitWorktreeRoot(cwd) !== path) throw new ComparisonError('bad-request', '工作树不包含当前项目子目录。')
    if (linkedSnapshot || (run.nativeWorkbench && run.entry === 'standalone')) return {cwd, repoRoot: path, branch: tree.branch}
    const baseline = await captureResultSnapshot(cwd, {id: `workspace-${route.id}-${route.attempt}-${randomUUID()}`})
    return {cwd, repoRoot: path, branch: tree.branch, workspaceSnapshot: baseline}
  }

  private async hasLegacyRouteDirectory(snapshot: ComparisonSnapshot, routeKey: string): Promise<boolean> {
    const store = await realpath(comparisonStorageRoot())
    const existing = (path: string) => lstat(path).then(() => true, error => {
      if (error.code === 'ENOENT') return false
      throw error
    })
    return await existing(comparisonRouteLayoutPath(store, snapshot.id, routeKey)) ||
      await existing(comparisonRouteLocation(store, snapshot, routeKey).originalPath)
  }

  private async originalProjectRoot(run: ComparisonRun): Promise<string> {
    const runs = (await this.store.read()).runs
    const visited = new Set<string>()
    let current = run
    while (current.parentRunId && !visited.has(current.id)) {
      visited.add(current.id)
      const parent = runs.find(item => item.id === current.parentRunId)
      if (!parent) break
      current = parent
    }
    const snapshot = current.snapshot as ComparisonSnapshot | undefined
    return snapshot?.projectRoot ?? snapshot?.repoRoot ?? current.sourceCwd
  }

  private instruction(run: ComparisonRun, route: ComparisonRoute, question: string): string {
    if (run.nativeWorkbench) {
      return [question, route.instruction, run.entry === 'task' && (route.taskMode ?? run.mode) === 'plan' ? '请先给出方案，等确认后再实施。' : '',
        run.testCommand ? `验收命令：${run.testCommand}` : ''].filter(Boolean).join('\n\n')
    }
    return [question, '', '这是一次独立方案对比。继承的聊天记录是共同历史；只处理上面的新问题，不重复执行历史指令。',
      `当前路线工作目录：${route.cwd}。历史记录中的其他目录仅供理解，不要修改来源或其他路线。`,
      !routeBaseline(run, route) && route.cwd === run.sourceCwd ? '当前读取用户所选项目的实时文件，未固定代码快照；仅只读讨论，不能实施或清理该目录。' : '',
      route.instruction ? `本路线侧重点：${route.instruction}` : '',
      run.mode === 'plan' && !route.implementationEnabled ? '先出方案，不实施。按「核心做法、改动范围、风险、验证方法」给出具体方案。' : '在当前路线工作目录实施并验证。回复包括「核心做法、改动范围、风险、验证结果」。不要提交、推送或修改其他目录。',
      run.testCommand ? `共同验收命令：${run.testCommand}。只读方案阶段说明如何验证；实施阶段实际执行并报告输出。` : '',
      run.contextPartial ? '原主线及其子任务可能仍在运行。对话只继承标记位置前的完整回合；未包含其后继续执行的结果。不要控制或等待历史中的子任务。' : '',
      !run.snapshot && route.cwd !== run.sourceCwd ? '本次只继承对话材料，未复制来源目录文件。不要假定当前目录包含原项目。' : '',
      '不要再次调用 start_comparison 创建候选。结果由用户选择。'].filter(Boolean).join('\n')
  }

  private async sendInitial(id: string, routeId: string, receipts?: string[]): Promise<void> {
    const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)!
    if (route.dispatches.length) return
    await this.send(id, routeId, run.question, 'queue', receipts, true)
  }

  private async send(id: string, routeId: string, question: string, mode: 'queue' | 'steer', receipts?: string[], initial = false,
    purpose?: 'implementation', broadcastId?: string, implementationDecisionId?: string): Promise<void> {
    const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)!
    const dispatch: ComparisonDispatch = {id: randomUUID(), requestId: randomUUID(), question, broadcastId,
      text: initial ? this.instruction(run, route, question) : question, mode, initial, purpose, implementationDecisionId,
      hasAttachments: Boolean(receipts?.length), phase: 'uncertain', createdAt: now()}
    await this.store.update(db => {
      if (implementationDecisionId) assertImplementationSelection(db, id, routeId, route.sessionId, implementationDecisionId)
      const saved = db.runs.find(item => item.id === id)!
      const target = saved.routes.find(item => item.id === routeId)!
      target.dispatches.push(dispatch)
      target.phase = 'uncertain'
      saved.phase = 'running'
      saved.updatedAt = now()
    })
    await this.admitDispatch(id, route, dispatch, receipts)
  }

  private async setDispatchPhase(id: string, routeId: string, dispatchId: string,
    phase: ComparisonDispatch['phase'], error?: string): Promise<ComparisonRun> {
    return this.mutate(id, run => {
      const route = run.routes.find(candidate => candidate.id === routeId)!
      const dispatch = route.dispatches.find(candidate => candidate.id === dispatchId)!
      if (phase === 'cancelled' && dispatch.phase === 'not-sent') dispatch.cancelledBeforeAdmission = true
      // Preserve cancelledBeforeAdmission across an 'uncertain' reset: resetting the phase must not
      // erase the fact that this dispatch was cancelled before it ever reached the host.
      dispatch.phase = phase
      dispatch.error = error
      if (route.dispatches.at(-1)?.id === dispatchId) {
        route.phase = phase
        route.error = error
      }
      if (phase === 'uncertain' && run.phase === 'ready') run.phase = 'running'
    })
  }

  private async admitDispatch(id: string, route: ComparisonRoute, dispatch: ComparisonDispatch, receipts?: string[]): Promise<void> {
    if (dispatch.phase !== 'uncertain') await this.setDispatchPhase(id, route.id, dispatch.id, 'uncertain')
    try {
      const delivered = await this.native.deliver({sessionId: route.sessionId, requestId: dispatch.requestId,
        text: dispatch.text, mode: dispatch.mode, receipts,
        ...(route.id === 'mainline' && isNativeMainline(await this.read(id), route) ? {nativeSource: true} : {})})
      await this.setDispatchPhase(id, route.id, dispatch.id, delivered.status === 'timeout' ? 'uncertain' : delivered.status,
        delivered.status === 'timeout' && dispatch.broadcastId ? '宿主 尚未确认接收，请从此广播核对并补发。' : undefined)
    } catch (error) {
      // Admission errors may have happened after a message was accepted. Reconcile before any retry.
      await this.setDispatchPhase(id, route.id, dispatch.id, 'uncertain', message(error))
    }
  }

  async dispatch(id: string, routeId: string, receipts: string[]): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)
      this.requireActiveRun(run)
      if (!route || route.phase !== 'needs-attachments') throw new ComparisonError('bad-state', '此路线当前不等待附件。')
      if (!Array.isArray(receipts) || receipts.length !== run.attachments.length || receipts.some(r => typeof r !== 'string' || !/^[0-9a-f-]{36}$/i.test(r))) throw new ComparisonError('bad-request', '请为此路线上传全部原附件。')
      await this.sendInitial(id, routeId, receipts); return this.read(id)
    })
  }

  private async captureRoundDiff(sessionId: string, cwd: string, root: string | undefined,
    execution: NonNullable<ReturnType<typeof readBroadcastProgress>['execution']>, sharedCheckout: boolean,
    hasTeamWork: boolean): Promise<WorktreeDiff> {
    const unavailable = (note: string): WorktreeDiff => ({ source: 'dsh-turn', note })
    if (execution.sharedTurn) return unavailable('此轮包含其他消息，无法将文件改动单独归属给这次投递。')
    if (sharedCheckout) return unavailable('此窗口共用工作目录，无法单独归属本轮改动。')
    if (hasTeamWork) return unavailable('此结果包含子任务，单个 宿主 轮次无法代表完整改动。')
    if (!root || execution.changeSeq === undefined) return unavailable('宿主 未提供可核实的本轮差异。')
    try {
      const service = this.host.workspaceChanges
      const diff = service && await readNativeWorktreeDiff(service, sessionId, execution.changeSeq, { path: root, cwd })
      if (diff) return diff
    } catch { /* Keep unavailable native evidence separate from cumulative snapshots. */ }
    return unavailable('宿主 本轮差异暂不可用。')
  }

  private async refreshMainline(id: string): Promise<void> {
    const run = await this.read(id)
    if (run.entry === 'standalone' || run.restoration || (run.nativeWorkbench && !run.routes.some(route => isNativeMainline(run, route)))) return
    let source: Awaited<ReturnType<Native['observe']>>
    try {source=await this.native.observe(run.sourceSessionId)}
    catch (error) {
      await this.mutate(id, saved => {saved.mainline={...(saved.mainline??{sessionId:run.sourceSessionId,title:'原主线',cwd:run.sourceCwd}),
        phase:'unavailable',children:saved.mainline?.children??[],childrenKnown:false,note:message(error)}})
      return
    }
    const children=source.children??[]
    const busy=sourceBusy(source)
    const lastEnd=[...source.events].reverse().find(event=>event.type==='turn/end')
    const completeEvents=lastEnd ? source.events.slice(0,lastEnd.seq+1) : []
    const {execution,endSeq}=mainlineReply(completeEvents, {sessionId:source.sessionId, testCommand:run.testCommand, initialCwd:source.cwd})
    const turnStart = [...completeEvents].reverse().find(event => event.type === 'turn/start')?.time
    const evidenceChildren = run.nativeWorkbench ? children.filter(child =>
      (endSeq === run.sourceAtSeq && run.waitingChildren?.some(waiting => waiting.sessionId === child.sessionId)) ||
      (Number.isFinite(turnStart) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt! >= turnStart!))
      : children
    const settled=!busy && source.childrenKnown===true
    const treeKey=JSON.stringify(evidenceChildren.map(child=>[child.sessionId,child.parentSessionId,child.lastEventSeq]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))
    const key=endSeq===undefined ? undefined : `${run.snapshotId??''}:${endSeq}:${settled?treeKey:'pending'}`
    let result=run.mainline?.result
    let evidenceKey=run.mainline?.evidenceKey
    const retrySnapshot=settled && Boolean(run.snapshot) && !result?.snapshotId
    // A running next turn does not rewrite an already fixed previous result.
    if (execution && endSeq!==undefined && (key!==evidenceKey || retrySnapshot) &&
        !(!settled && result?.endSeq===endSeq && result.snapshotId)) {
      const previousResult=result
      result={id:randomUUID(),createdAt:now(),status:execution.status==='running'?'interrupted':execution.status,
        replies:execution.replies,tests:execution.tests,model:execution.model,endSeq}
      const root = run.snapshot ? (run.snapshot as ComparisonSnapshot).repoRoot : undefined
      const shared = run.routes.some(route => !isNativeMainline(run, route) && (route.cwd === source.cwd || (root && route.repoRoot === root)))
      const roundDiff = this.captureRoundDiff(source.sessionId, source.cwd, root, execution, shared, evidenceChildren.length > 0)
      evidenceKey=key
      if (settled && run.snapshot && run.sourceAtSeq!==undefined) {
        try {
          if (run.nativeWorkbench && source.cwd !== run.sourceCwd) throw new Error('主线目录已变化。')
          for (const child of evidenceChildren) {
            if (child.active) continue
            const childEvents=await this.native.readOwnEvents(child.sessionId)
            const childEvidence=mainlineReply(childEvents, {sessionId:child.sessionId, testCommand:run.testCommand}).execution
            if (childEvidence?.status==='running') throw new Error('子任务已继续执行。')
            if (childEvidence) result.tests.push(...childEvidence.tests.map(test=>({...test,
              output:`子任务：${child.title??child.sessionId}\n${test.output}`})))
          }
          const snapshot=await captureResultSnapshot(source.cwd,{id:`mainline-${result.id}`})
          const after=await this.native.observe(run.sourceSessionId)
          if (sourceBusy(after) || after.childrenKnown!==true || after.cwd!==source.cwd ||
              lastSourceEvent(after)!==lastSourceEvent(source) || !isDeepStrictEqual(after.children??[],children)) {
            throw new Error('捕获期间主线或子任务发生变化。')
          }
          const diff=await compareSnapshots(run.snapshot as ComparisonSnapshot,snapshot)
          Object.assign(result,{snapshot,snapshotId:snapshot.id,patch:diff.patch,truncated:diff.truncated,
            files:diff.files.map(file=>file.path),note:run.nativeWorkbench
              ? '主线累计改动相对共同提交，可能包含启动前的未提交改动。'
              : '主线及子任务空闲时的目录快照；差异相对新增窗口启动时的代码。'})
        } catch(error) {
          if (key===run.mainline?.evidenceKey && previousResult) result={...previousResult}
          result.note=`未固定主线代码结果：${message(error)}`
        }
      } else result.note=busy?'主线或子任务仍在执行，此处展示最近已结束回合；代码结果尚未固定。'
        : source.childrenKnown!==true?'子任务状态未确认，代码结果尚未固定。':'尚未建立共同代码起点。'
      result.roundDiff = await roundDiff
    }
    const phase:ComparisonMainline['phase']=source.activeTurnStartSeq!==null || source.status==='running' || children.some(child=>child.active) ? 'running'
      : source.queued ? 'queued' : !source.childrenKnown ? 'idle' : execution?.status==='running' ? 'idle' : execution?.status??'idle'
    const mainline:ComparisonMainline={sessionId:source.sessionId,title:run.nativeWorkbench ? '主线' : '原主线',cwd:source.cwd,model:source.model,
      branch:run.mainline?.cwd === source.cwd ? run.mainline.branch : await gitWorktreeBranch(source.cwd).catch(() => undefined),
      phase,children,childrenKnown:source.childrenKnown===true,result,evidenceKey,results:run.mainline?.results??[],
      note:source.childrenKnown!==true?'子任务状态未确认':busy?'主线及其子任务继续运行；新增窗口不会接管这些任务。':undefined}
    if (result && result.id!==run.mainline?.result?.id) mainline.results=[...(run.mainline?.results??[]),result]
    const verification = settled ? await this.verifyMainlineApplication(run, source, completeEvents) : undefined
    if (verification || !isDeepStrictEqual(run.mainline,mainline)) await this.mutate(id,saved=>{
      saved.mainline=mainline
      if (verification && saved.appliedResult) saved.appliedResult.verification = verification
    })
  }

  private async verifyMainlineApplication(run: ComparisonRun, source: Awaited<ReturnType<Native['observe']>>,
    completeEvents: ComparisonNativeEvent[]): Promise<ComparisonMainlineVerification | undefined> {
    const verification = run.appliedResult?.verification
    const targetSessionId = run.appliedResult?.targetSessionId ?? run.sourceSessionId
    if (!verification?.version || source.sessionId !== targetSessionId || source.cwd !== run.sourceCwd) return
    const end = completeEvents.at(-1)?.seq
    if (end === undefined || end <= (verification.endSeq ?? verification.sourceAtSeq)) return
    const { execution } = mainlineReply(completeEvents,
      { testCommand: verification.command, sessionId: targetSessionId, initialCwd: run.sourceCwd })
    const test = execution?.tests.filter(evidence => evidence.provenance?.standalone &&
      evidence.provenance.sessionId === targetSessionId && evidence.provenance.cwd === run.sourceCwd &&
      (evidence.provenance.callSeq ?? -1) > verification.sourceAtSeq &&
      typeof evidence.provenance.exitCode === 'number' &&
      (evidence.status === 'passed' || evidence.status === 'failed') &&
      (!verification.command || evidence.command.trim() === verification.command.trim())).at(-1)
    if (!test) return

    const version = await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'}).catch(() => undefined)
    const after = await this.native.observe(targetSessionId).catch(() => undefined)
    if (!after || sourceBusy(after) || after.childrenKnown !== true || after.cwd !== source.cwd ||
      lastSourceEvent(source) !== lastSourceEvent(after)) return
    if (version?.head !== verification.version.head || version.contentFingerprint !== verification.version.contentFingerprint) {
      return verification.status === 'pending' ? {...verification, endSeq: end, note: '目标目录代码已变化，此次测试未计入已应用的版本。'} : undefined
    }
    return {...verification, status: test.status === 'passed' ? 'passed' : 'failed', command: test.command,
      evidence: test, endSeq: end, verifiedAt: now(), note: undefined}
  }

  private async refresh(id: string, sourceOpen = false): Promise<void> {
    await this.refreshMainline(id)
    await this.refreshMerges(id)
    const run = await this.read(id)
    if (run.nativeWorkbench && run.phase === 'preparing') return
    let conversationStarted = hasWorkbenchConversation(run)
    for (let route of run.routes) {
      if (route.cleanedAt || !route.cwd || (route.detachedAt && !route.dispatches.some(dispatch => !dispatch.result && unfinished.has(dispatch.phase))) ||
          (!run.nativeWorkbench && !route.dispatches.length && !route.restoredResult && run.entry !== 'standalone') ||
          run.sourceAtSeq === undefined) continue
      let events: ComparisonNativeEvent[]
      let observed: Awaited<ReturnType<Native['observe']>>
      try { observed = await this.native.observe(route.sessionId); events = observed.events } catch { continue }
      if (run.entry === 'standalone' && run.appliedResult?.targetSessionId === route.sessionId &&
          !sourceBusy(observed) && observed.childrenKnown === true) {
        const end = [...events].reverse().find(event => event.type === 'turn/end')
        const verification = end && await this.verifyMainlineApplication(run, observed, events.slice(0, end.seq + 1))
        if (verification) await this.mutate(id, saved => {
          if (saved.appliedResult?.appliedAt === run.appliedResult?.appliedAt && saved.appliedResult) {
            saved.appliedResult.verification = verification
          }
        })
      }
      if (run.nativeWorkbench && observed.cwd !== route.cwd) {
        const cwd = await this.checkedDirectory(observed.cwd).catch(() => undefined)
        if (cwd) {
          const repoRoot = await gitWorktreeRoot(cwd).catch(() => cwd)
          const branch = await gitWorktreeBranch(cwd).catch(() => undefined)
          const directory = {cwd, repoRoot, branch}
          const saved = await this.mutate(id, value => {
            const candidate = value.routes.find(item => item.id === route.id)!
            if (candidate.repoRoot && candidate.repoRoot !== repoRoot) {
              candidate.workspace = {mode: 'current'}
              candidate.workspaceSnapshot = undefined
              candidate.allocatedWorktree = undefined
            }
            Object.assign(candidate, directory)
          })
          route = saved.routes.find(candidate => candidate.id === route.id)!
        }
      }
      if (!route.cwd) continue
      const ownEvents = events.filter(event => event.seq > (route.inheritedThroughSeq ?? run.sourceAtSeq!) &&
        (event.type !== 'user/message' || event.surfaceOp === 'append' || event.surfaceOp === undefined))
      const firstConversation = !route.detachedAt && !conversationStarted && ownEvents.some(event => isWorkbenchMessage(run, route, event, sourceOpen))
      const dispatchEvents = !conversationStarted && !firstConversation && isNativeMainline(run, route)
        ? ownEvents.filter(event => event.type !== 'user/message' && event.type !== 'agent/inbox/spliced') : ownEvents
      const discovered = route.detachedAt ? undefined : nativeDispatches(route, dispatchEvents, run.nativeWorkbench || run.entry === 'standalone')
      if (discovered || firstConversation) {
        await this.mutate(id, saved => {
          if (firstConversation) saved.conversationStarted = true
          if (!discovered) return
          const candidate = saved.routes.find(value => value.id === route.id)!
          candidate.dispatches = discovered
          if (discovered.length > route.dispatches.length) candidate.phase = discovered.at(-1)!.phase
        })
        conversationStarted ||= firstConversation
      }
      for (const dispatch of discovered ?? route.dispatches) {
        if (dispatch.result || !unfinished.has(dispatch.phase)) continue
        const progress = readBroadcastProgress(ownEvents, dispatch.requestId, dispatch.nativeMessageId,
          { sessionId: route.sessionId, testCommand: run.testCommand, initialCwd: route.cwd })
        if (progress.pending || progress.cancelled || progress.execution?.status === 'running') {
          const phase = progress.pending ?? (progress.cancelled ? 'cancelled' : 'running')
          if (phase !== dispatch.phase || dispatch.error) await this.setDispatchPhase(id, route.id, dispatch.id, phase)
        }
        let execution = progress.execution
        if (!execution || execution.status === 'running') continue
        let finishedStatus = execution.status
        const userEvent = ownEvents.find(e => e.type === 'user/message' &&
          broadcastMessageMatches(e.data.message ?? e.data, dispatch.requestId, dispatch.nativeMessageId))
        let end = ownEvents.find(e => e.type === 'turn/end' && e.seq > (userEvent?.seq ?? Number.MAX_SAFE_INTEGER))
        const laterUser = ownEvents.some(event => event.type === 'user/message' && event.seq > (userEvent?.seq ?? Infinity) &&
          (event.data.message ?? event.data).source?.kind === 'user')
        const relevantChildren = observed?.children?.filter(child => child.active ||
          (Number.isFinite(userEvent?.time) && Number.isFinite(child.lastTurnStartAt) && child.lastTurnStartAt! >= userEvent!.time)) ?? []
        if ((!run.nativeWorkbench || run.entry === 'task') && !laterUser && (relevantChildren.length || observed.childrenKnown !== true)) {
          let waiting = sourceRootBusy(observed) || observed.childrenKnown !== true
          const childTests: ComparisonResult['tests'] = []
          for (let index = 0; index < relevantChildren.length; index++) {
            const child = relevantChildren[index]
            if (child.parentSessionId && child.parentSessionId !== observed.sessionId && !relevantChildren.some(item => item.sessionId === child.parentSessionId)) {
              const ancestor = observed.children?.find(item => item.sessionId === child.parentSessionId)
              if (ancestor) relevantChildren.push(ancestor)
              else waiting = true
            }
            if (child.active || child.status === 'unknown') {waiting = true; continue}
            const parent = !child.parentSessionId || child.parentSessionId === observed.sessionId ? observed :
              await this.native.observe(child.parentSessionId).catch(() => undefined)
            const settled = [...parent?.childSettlements ?? []].reverse().find(item => item.sessionId === child.sessionId &&
              Number.isFinite(child.lastTurnEndAt) && item.time >= child.lastTurnEndAt!)
            if (child.status === 'failed' || settled?.outcome === 'failed') finishedStatus = 'failed'
            else if (child.status === 'interrupted' && finishedStatus !== 'failed') finishedStatus = 'interrupted'
            if (!parent || !settled || !hasSummaryAfter(parent, settled.seq)) waiting = true
            const childEvents = await this.native.readOwnEvents(child.sessionId).catch(() => [])
            childTests.push(...mainlineReply(childEvents, {sessionId:child.sessionId, testCommand:run.testCommand}).execution?.tests ?? [])
          }
          if (waiting) {
            await this.mutate(id, saved => {saved.routes.find(candidate => candidate.id === route.id)!.phase = 'running'})
            continue
          }
          const summaryEnd = observed.events.find(event => event.seq === observed.latestCompletedSeq)
          if (summaryEnd && summaryEnd.seq > (end?.seq ?? -1)) {
            const leadTests = observed.events.filter(event => event.type === 'turn/end' && event.seq > (end?.seq ?? -1) && event.seq <= summaryEnd.seq)
              .flatMap(event => mainlineReply(observed.events.slice(0, event.seq + 1),
                {sessionId:route.sessionId, testCommand:run.testCommand}).execution?.tests ?? [])
            const replies = observed.events.filter(event => event.type === 'assistant/message' && event.seq > (end?.seq ?? -1) &&
              event.seq < summaryEnd.seq).map(event => contentText(event.data.message?.content ?? event.data.content)).filter((text): text is string => Boolean(text))
            execution = {...execution, replies: [...execution.replies, ...replies], tests: [...execution.tests, ...childTests, ...leadTests]}
            end = summaryEnd
          } else execution = {...execution, tests: [...execution.tests, ...childTests]}
        }
        const result: NonNullable<ComparisonRoute['result']> = {id: randomUUID(), createdAt: now(), status: finishedStatus,
          replies: execution.replies, tests: execution.tests, model: execution.model, sharedTurn: execution.sharedTurn, endSeq: end?.seq}
        const shared = (!run.nativeWorkbench && (route.cwd === run.sourceCwd || route.workspace?.mode === 'current')) ||
          run.routes.some(other => other.id !== route.id && !other.cleanedAt &&
            (other.cwd === route.cwd || (route.repoRoot && other.repoRoot === route.repoRoot)))
        const roundDiff = this.captureRoundDiff(route.sessionId, route.cwd, route.repoRoot, execution, shared, relevantChildren.length > 0)
        const baseline = routeBaseline(run, route)
        if (route.cwd && baseline) {
          const afterBoundary = (event: ComparisonNativeEvent) => event.seq > (end?.seq ?? -1) &&
            ['turn/start', 'user/message', 'tool/call', 'tool/ptc-dispatch-start', 'working-directory/change'].includes(event.type)
          if (observed?.cwd !== route.cwd) result.note = '路线的实际工作目录已变化，无法固定累计改动。'
          else if (end && !events.some(afterBoundary)) {
            try {
              const snapshot = await captureResultSnapshot(route.cwd, {id: `result-${result.id}`})
              const after = await this.native.readEvents(route.sessionId)
              if (after.some(afterBoundary)) throw new Error('捕获结果时路线已继续执行或切换目录。')
              const team = await this.native.observe(route.sessionId)
              if (team.cwd !== route.cwd || sourceBusy(team) || team.childrenKnown !== true || !isDeepStrictEqual(team.children, observed?.children)) throw new Error('捕获结果时路线目录或团队状态发生变化。')
              const diff = await compareSnapshots(baseline, snapshot)
              Object.assign(result, {snapshot, snapshotId: snapshot.id, patch: diff.patch, truncated: diff.truncated,
                files: diff.files.map((f: any) => typeof f === 'string' ? f : f.path ?? String(f))})
            } catch (error) { result.note = `无法固定这次代码结果：${message(error)}` }
          } else result.note = '路线已继续执行，未将当前文件冒充本轮结束时的代码结果。'
        }
        result.roundDiff = await roundDiff
        await this.mutate(id, r => { const c = r.routes.find(x => x.id === route.id)!; const d = c.dispatches.find(x => x.id === dispatch.id)!;
          if (d.result) return; d.result = result; d.phase = finishedStatus;
          if (!c.result || (result.endSeq ?? -1) >= (c.result.endSeq ?? -1)) c.result = result
          if (d.id === c.dispatches.at(-1)?.id) { c.phase = finishedStatus; c.error = undefined } })
      }
    }
    const updated = await this.read(id)
    if (updated.phase === 'cancelled' || updated.phase === 'needs_attention' || updated.sourceAtSeq === undefined ||
        (updated.restoration && updated.phase === 'preparing')) return
    const phase = updated.routes.some(c => unfinished.has(c.phase)) || updated.mainline?.phase==='running' ||
      updated.mainline?.phase==='queued' || (updated.mainline && !updated.mainline.childrenKnown) ? 'running' : 'ready'
    if (updated.phase !== phase) await this.mutate(id, saved => { saved.phase = phase })
  }

  async get(id: string, sourceOpen = false): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const saved = await this.read(id)
      for (const route of saved.routes.filter(route => route.directDeleteIntent)) {
        await this.reconcileDirectDelete(id, route.id).catch(() => undefined)
      }
      await this.reconcileMainlineApplication(saved)
      await this.refresh(id, sourceOpen)
      const run = await this.read(id)
      await this.rememberLayoutModels(run).catch(() => undefined)
      return run
    })
  }

  async setWorktree(id: string, routeId: string, input: unknown): Promise<ComparisonRun> {
    const workspace = workspaceChoice(input)
    return this.locked(id, async () => {
      await this.refresh(id)
      const run = await this.read(id)
      this.requireActiveRun(run)
      if (run.gitLaunch) throw new ComparisonError('bad-state', '此工作台的目录已绑定。请从顶部选择项目并新开工作台。')
      const route = run.routes.find(candidate => candidate.id === routeId)
      if (run.nativeWorkbench && route?.cwd) return this.setNativeWorktree(run, route, workspace)
      if (!route || run.sourceAtSeq === undefined || run.restoration || run.selection || route.cleanedAt || route.result ||
        route.dispatches.length || !['idle', 'failed'].includes(route.phase)) {
        throw new ComparisonError('bad-state', '请在窗口发送第一条消息前选择工作树。')
      }
      if (!run.nativeWorkbench) assertWorkspaceMode(workspace, run.mode)
      if (workspace.mode !== 'current' && !await gitWorktreeRoot(run.sourceCwd).catch(() => undefined)) {
        throw new ComparisonError('unavailable', '选择或新建工作树需要 Git 项目。')
      }
      const same = isDeepStrictEqual(route.workspace, workspace)
      if (same && route.phase === 'idle') return run
      const assertUnsent = async () => {
        if (!route.cwd) return
        const session = await this.native.observe(route.sessionId)
        if (sourceBusy(session) || session.childrenKnown !== true || session.events.some(event =>
          event.seq > run.sourceAtSeq! && ['turn/start', 'user/message'].includes(event.type))) {
          throw new ComparisonError('busy', '此窗口已有消息或子任务，请新开窗口选择工作树。')
        }
      }
      await assertUnsent()
      let pending = route.pendingWorkspace
      if (!pending || !isDeepStrictEqual(pending.choice, workspace)) {
        const model = run.entry === 'standalone' && route.cwd ? await this.native.readSelectedModel(route.sessionId) : route.model
        pending = {choice: workspace, model: model ?? null,
          attempt: Math.max(route.attempt, pending?.attempt ?? 0) + 1, allocated: same ? route.allocatedWorktree : undefined}
      }
      await this.mutate(id, saved => { saved.routes.find(item => item.id === routeId)!.pendingWorkspace = pending })
      const candidate = structuredClone(route)
      recordAttempt(candidate)
      candidate.attempt = pending.attempt
      candidate.sessionId = `session-comparison-${candidate.id}-${candidate.attempt}`
      candidate.model = pending.model === null ? undefined : pending.model ?? route.model
      candidate.workspace = workspace
      candidate.workspaceSnapshot = undefined
      candidate.allocatedWorktree = pending.allocated
      candidate.pendingWorkspace = undefined
      await this.locked('worktree:allocation', async () => {
        const directory = await this.routeDirectory(run, candidate, allocation => this.mutate(id, saved => {
          saved.routes.find(item => item.id === routeId)!.pendingWorkspace!.allocated = allocation
        }))
        await this.createRouteSession(run, candidate, directory)
        await assertUnsent()
        Object.assign(candidate, directory, {error: undefined,
          phase: run.nativeWorkbench || (run.entry === 'standalone' && !run.question)
            ? 'idle' : run.attachments.length ? 'needs-attachments' : 'pending'})
        await this.mutate(id, saved => {
          saved.routes[saved.routes.findIndex(item => item.id === routeId)] = candidate
        })
      })
      if (!run.nativeWorkbench && !run.attachments.length && (run.entry !== 'standalone' || run.question)) await this.sendInitial(id, routeId)
      await this.refresh(id)
      return this.read(id)
    })
  }
  private async setNativeWorktree(run: ComparisonRun, route: ComparisonRoute, workspace: ComparisonWorkspaceChoice): Promise<ComparisonRun> {
    if (isNativeMainline(run, route)) throw new ComparisonError('bad-state', '请在主线原生会话中管理工作目录。')
    const setDirectory = this.host.setWorkingDirectory
    if (!setDirectory) {
      throw new ComparisonError('unavailable', '当前 宿主 无法更换窗口的工作目录。')
    }
    if (route.cleanedAt || run.phase === 'preparing' || run.phase === 'waiting_source') {
      throw new ComparisonError('bad-state', '请等窗口就绪后再切换工作树。')
    }
    const assertIdle = async () => {
      const source = await this.native.observe(route.sessionId)
      if (sourceBusy(source)) throw new ComparisonError('busy', '请等此窗口及其子任务空闲后再切换工作树。')
    }
    return this.locked('worktree:allocation', async () => {
      await assertIdle()
      if (isDeepStrictEqual(route.workspace, workspace) &&
          (workspace.mode === 'current' ? route.cwd === run.sourceCwd : workspace.mode === 'existing' && route.repoRoot === workspace.path)) return run
      if (run.entry === 'task' && (route.taskMode ?? run.mode) === 'trial') {
        throw new ComparisonError('bad-state', '请先将本轮方式切换为先出方案，再更换工作树。')
      }
      let pending = route.pendingWorkspace
      if (!pending || !isDeepStrictEqual(pending.choice, workspace)) {
        pending = {choice: workspace, attempt: Math.max(route.attempt, pending?.attempt ?? 0) + 1}
        await this.mutate(run.id, saved => { saved.routes.find(item => item.id === route.id)!.pendingWorkspace = pending })
      }
      const request = {...route, workspace, attempt: pending.attempt, allocatedWorktree: pending.allocated}
      const directory = await this.routeDirectory(run, request, allocated => this.mutate(run.id, saved => {
        saved.routes.find(item => item.id === route.id)!.pendingWorkspace!.allocated = allocated
      }))
      await assertIdle()
      const applied = await setDirectory(route.sessionId, directory.cwd)
      if (typeof applied === 'string' && await realpath(applied) !== directory.cwd) {
        throw new ComparisonError('bad-state', '宿主 未切换到所选工作目录，请核对会话当前目录。')
      }
      return this.mutate(run.id, saved => {
        Object.assign(saved.routes.find(item => item.id === route.id)!, directory, {
          workspace, attempt: pending.attempt, allocatedWorktree: request.allocatedWorktree, pendingWorkspace: undefined,
        })
      })
    })
  }

  async list(sourceSessionId: string, entry?: 'standalone', includeDrafts = false) {
    if (!includeDrafts) await this.conversationWrite
    const db = await this.store.read()
    const parent = db.runs.find(r => r.routes.some(c => ownsSession(c, sourceSessionId)))
    const taskId = parent?.taskId ?? sourceSessionId
    const related = db.runs.filter(r => entry === 'standalone' ? r.entry === 'standalone' : r.entry !== 'standalone' && (r.taskId === taskId || r.sourceSessionId === sourceSessionId))
    const published = includeDrafts ? related : (await Promise.all(related.map(async run =>
      await this.workbenchConversation(run) ? run : undefined))).filter(run => run !== undefined)
    return {runs: published.reverse().map(r => ({id: r.id, entry: r.entry,
      nativeWorkbench: r.nativeWorkbench,
      layout: r.layout, sourceSessionId: r.sourceSessionId, sourceCwd: r.sourceCwd, dismissedAt: r.dismissedAt,
      question: r.question, createdAt: r.createdAt, phase: r.phase, selectedRouteId: r.selection?.routeId})),
      continuationSessionId: db.continuations[taskId]?.sessionId, continuationRunId: db.continuations[taskId]?.runId}
  }

  private archivedWorkbenchSessions(): Set<string> {
    return new Set(this.host.archivedSessionIds?.() ?? [])
  }

  private async registeredWorkbenchProjects(): Promise<Map<string, string>> {
    const projects = new Map<string, string>()
    for (const workspace of await this.registeredProjects().catch(() => [])) {
      if (typeof workspace?.path === 'string' && isAbsolute(workspace.path) && typeof workspace.id === 'string' && workspace.id) {
        projects.set(workspace.path, workspace.id)
      }
    }
    return projects
  }

  async workbenches(cwd?: string, sessionId?: string, includePending = false): Promise<WorkbenchGroup[]> {
    await this.conversationWrite
    const directory = directorySetting(cwd, '项目目录')
    const canonicalDirectory = directory && await realpath(directory).catch(() => directory)
    const memberId = sessionId === undefined ? undefined : text(sessionId, '会话标识', 240)
    const archived = this.archivedWorkbenchSessions()
    const sourceTitles = new Map<string, string | undefined>()
    const projects = await this.registeredWorkbenchProjects()
    const workspaceIds = new Map<string, string | undefined>()
    const groups: WorkbenchGroup[] = []
    for (const run of (await this.store.read()).runs) {
      if (directory && run.sourceCwd !== directory && run.sourceCwd !== canonicalDirectory) continue
      const members = workbenchMembers(run, archived)
      if (memberId && !members.some(member => member.sessionId === memberId)) continue
      const hasConversation = await this.workbenchConversation(run)
      const pendingPreparation = includePending && !hasConversation && memberId && activeSourceWorkbench(run, memberId) &&
        waitingForWorkbenchPreparation(run)
      if (!hasConversation && !pendingPreparation) continue
      if (run.entry !== 'standalone' && !run.workbenchName && !sourceTitles.has(run.sourceSessionId)) {
        const title = this.host.sessionTitle?.(run.sourceSessionId)
        sourceTitles.set(run.sourceSessionId, workbenchTitleLine(title) || undefined)
      }
      if (!workspaceIds.has(run.sourceCwd)) {
        workspaceIds.set(run.sourceCwd, await workbenchWorkspaceId(run.sourceCwd, projects))
      }
      groups.push(workbenchGroup(run, members, {sourceTitle: sourceTitles.get(run.sourceSessionId), workspaceId: workspaceIds.get(run.sourceCwd),
        ...(pendingPreparation ? {pendingPreparation: true} : {})}))
    }
    return groups.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt))
  }

  async sessionRemovalImpact(sessionId: string): Promise<{directories: string[]; workbenches: string[]}> {
    const legacy = await panesSessionRemovalImpact(sessionId)
    const directories = new Set(legacy.directories)
    const workbenches: string[] = []
    for (const run of (await this.store.read()).runs) {
      if (!runReferencesSession(run, sessionId)) continue
      for (const path of sessionWorkDirectories(run, sessionId)) directories.add(path)
      workbenches.push(workbenchGroup(run, workbenchMembers(run, new Set())).title)
    }
    if (legacy.workbenchCount) workbenches.push(`${legacy.workbenchCount} 个旧版工作台`)
    return {directories: [...directories], workbenches}
  }

  async forgetSession(sessionId: string, remove?: () => Promise<void>, afterForget?: (db: ComparisonDatabase) => void): Promise<void> {
    // Serialize removals and prevent new runs using this session as their source.
    await this.locked('session:removal', () => this.locked(`source:${sessionId}`, async () => {
      const ids = (await this.store.read()).runs.filter(run => runReferencesSession(run, sessionId)).map(run => run.id).sort()
      const removeLocked = async (index: number): Promise<void> => {
        if (index < ids.length) return this.locked(ids[index], () => removeLocked(index + 1))
        const runs = (await this.store.read()).runs.filter(run => runReferencesSession(run, sessionId))
        if (remove && runs.some(run => run.phase === 'waiting_source' || run.phase === 'preparing' ||
          run.applicationIntent || run.routes.some(route => route.sessionId === sessionId &&
            (route.pendingWorkspace || route.purgeIntent)))) {
          throw new ComparisonError('busy', '此会话所在的工作台正在准备或修改工作区，请稍后再删除。', 409)
        }
        // Native activity is checked at deletion time. An old delivery record
        // can still say running after the native session has settled.
        await remove?.()
        const touched = await this.store.update(db => {
          const ids = removeSessionFromComparisons(db, sessionId)
          afterForget?.(db)
          return ids
        })
        for (const id of touched) this.legacyConversationChecks.delete(id)
        this.allowedSources.delete(sessionId)
        this.native.allowComparisonSource?.(sessionId, false)
        await this.restoreContinuationPermissions()
        await forgetPanesSession(sessionId)
      }
      await removeLocked(0)
    }))
  }

  async renameWorkbench(id: string, value: unknown): Promise<WorkbenchGroup> {
    const name = text(value, '工作台名称', 80)
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new ComparisonError('bad-request', '工作台名称请使用一行文字。')
    await this.conversationWrite
    return this.locked(id, async () => {
      if (!await this.workbenchConversation(await this.read(id))) {
        throw new ComparisonError('bad-state', '工作台有对话后即可改名。')
      }
      const run = await this.mutate(id, saved => { saved.workbenchName = name })
      const workspaceId = await workbenchWorkspaceId(run.sourceCwd, await this.registeredWorkbenchProjects())
      return workbenchGroup(run, workbenchMembers(run, this.archivedWorkbenchSessions()), {workspaceId})
    })
  }

  async notifications(sourceSessionId: string, since?: string) {
    const run = (await this.store.read()).runs.filter(r => r.sourceSessionId === sourceSessionId && r.trigger === 'tool').at(-1)
    return {run: run && run.id !== since ? run : undefined, cursor: run?.id ?? since ?? ''}
  }

  async retry(id: string, routeId?: string, fromBaseline = false): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      this.requireActiveRun(await this.read(id))
      await this.refresh(id)
      let run = await this.read(id)
      if (run.restoration && !run.routes[0].cwd) {
        const route = run.routes[0]
        if (run.phase !== 'needs_attention' || route.cwd || (routeId && route.id !== routeId)) {
          throw new ComparisonError('bad-state', '可以直接追问恢复的会话，或从结果再次另开。')
        }
        await this.mutate(id, value => {
          value.phase = 'preparing'; value.error = undefined
          value.routes[0].phase = 'preparing'; value.routes[0].error = undefined
        })
        return this.prepareRestoration(id)
      }
      if (!routeId && run.phase === 'needs_attention' && run.sourceAtSeq === undefined) {
        const source = run.entry === 'standalone' ? undefined : await this.native.observe(run.sourceSessionId)
        await this.mutate(id, r => {
          r.phase = 'preparing'; r.error = undefined; r.waitReason = undefined; r.waitStartedAt = now()
          r.sourceTurnStartSeq = source?.activeTurnStartSeq ?? undefined
          r.sourceRequestSeq = source ? [...source.events].reverse().find(event => event.type === 'user/message' &&
            (event.data.message ?? event.data).source?.kind === 'user')?.seq : undefined
          r.waitingChildren = r.startFrom === 'after-team' ? (source?.children ?? []).filter(child => child.active || child.status === 'unknown')
            .map(child => ({sessionId: child.sessionId, parentSessionId: child.parentSessionId, baselineSeq: child.lastEventSeq,
              priorTurnEndAt: child.lastTurnEndAt, mustAdvance: child.status === 'queued'})) : undefined
          if (r.trigger === 'tool') r.manualSourceRetry = true
        })
        try { await this.advance(id) } catch (error) { await this.fail(id, error) }
        return this.read(id)
      }
      const route = run.routes.find(c => c.id === routeId)
      if (route?.cleanedAt) throw new ComparisonError('bad-state', '此路线已移入回收区，请先恢复或从历史结果另开。')
      if (!route || !['failed', 'interrupted', 'cancelled', 'pending'].includes(route.phase)) throw new ComparisonError('bad-state', '此路线不能直接重试。请先核实原生投递状态。')
      if (run.nativeWorkbench) {
        if (route.cwd || isNativeMainline(run, route)) {
          throw new ComparisonError('bad-state', '请在原生对话中重试，或从结果页补发未接收的广播。')
        }
        run = await this.mutate(id, saved => {
          const window = saved.routes.find(item => item.id === route.id)!
          window.phase = 'pending'; window.error = undefined; saved.phase = 'preparing'
        })
        await this.advanceNativeWorkbench(run)
        return this.read(id)
      }
      const last = route.dispatches.at(-1)
      const followup = last && (last.origin === 'native' || last.initial === false || route.dispatches.length > 1 || Boolean(run.restoration))
      if (followup && last.phase === 'cancelled' && !last.result && !fromBaseline) {
        if (last.hasAttachments) throw new ComparisonError('bad-state', '此追问有附件，请重新上传后发送。')
        await this.assertCancelledDispatch(route, last)
        await this.assertBroadcastModels([route], run)
        await this.send(id, route.id, last.effectiveText ?? last.text, 'queue', undefined, false, last.purpose, last.broadcastId)
        await this.refresh(id)
        return this.read(id)
      }
      if (run.restoration) throw new ComparisonError('bad-state', '请在恢复的会话中重新发送这次追问。')
      if (followup && !fromBaseline) {
        throw new ComparisonError('bad-state', '可在此路线重新发送该问题，或从共同起点重做。')
      }
      let model = route.model
      if (run.entry === 'standalone' && route.dispatches.length) {
        model = await this.native.readSelectedModel(route.sessionId)
        if (!model) throw new ComparisonError('model-required', `请先为「${route.title}」选择模型，再重试。`)
      }
      await this.mutate(id, r => { const c = r.routes.find(x => x.id === routeId)!;
        if (c.dispatches.length) {
          recordAttempt(c)
          c.model = model
          // Replaying a result uses a fresh isolated checkout of its baseline.
          c.workspace = undefined
        }
        c.phase = 'pending'; c.error = undefined; r.phase = 'preparing'
      })
      await this.prepareRoute(id, routeId!); await this.refresh(id); return this.read(id)
    })
  }

  private broadcastRoutes(run: ComparisonRun, routeIds: unknown): ComparisonRoute[] {
    this.requireActiveRun(run)
    if (run.nativeWorkbench && run.entry === 'task' && run.sourceAtSeq === undefined) {
      throw new ComparisonError('bad-state', '请等主线和子任务汇总完成后再广播。')
    }
    if (!Array.isArray(routeIds) || !routeIds.length || new Set(routeIds).size !== routeIds.length) {
      throw new ComparisonError('bad-request', '请选择广播窗口。')
    }
    return routeIds.map(routeId => {
      const route = run.routes.find(candidate => candidate.id === routeId)
      if (route?.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
      if (route?.cleanedAt) throw new ComparisonError('bad-state', '此窗口的目录已回收，请先恢复。')
      if (!route?.cwd || ['pending', 'preparing', 'needs-attachments', 'uncertain'].includes(route.phase)) {
        throw new ComparisonError('bad-state', '所选窗口尚未就绪。')
      }
      if (run.selection?.routeId === route.id && selectedSession(run, run.selection) !== route.sessionId) {
        throw new ComparisonError('bad-state', '已采用的是历史尝试，请打开其原生会话继续。')
      }
      return route
    })
  }

  private async assertBroadcastModels(routes: ComparisonRoute[], run: ComparisonRun): Promise<void> {
    const selections = await Promise.all(routes.map(route => this.native.readSelectedModel(route.sessionId, isNativeMainline(run, route))))
    const missing = routes.filter((_, index) => !selections[index])
    if (missing.length) throw new ComparisonError('model-required', `请先为${missing.map(route => `「${route.title}」`).join('、')}选择模型，再发送广播。`)
  }

  async checkFollowup(id: string, routeIds: unknown): Promise<{ready: true}> {
    return this.locked(id, async () => {
      const run = await this.read(id)
      await this.assertBroadcastModels(this.broadcastRoutes(run, routeIds), run)
      return {ready: true}
    })
  }

  private broadcastReceipts(value: unknown): string[] {
    const receipts = value ?? []
    if (!Array.isArray(receipts) || receipts.length > 16 ||
      receipts.some(receipt => typeof receipt !== 'string' || !/^[0-9a-f-]{36}$/i.test(receipt))) {
      throw new ComparisonError('bad-request', '广播附件凭据无效。')
    }
    return receipts
  }

  private async reserveBroadcast(run: ComparisonRun, input: ComparisonBroadcastSubmission,
    {applyPreset = false, allowUnconfigured = false}: {applyPreset?: boolean; allowUnconfigured?: boolean} = {}): Promise<ComparisonBroadcast> {
    this.requireActiveRun(run)
    const id = input.clientRequestId === undefined ? randomUUID() : text(input.clientRequestId, '广播标识', 120)
    if (typeof input.text !== 'string' || input.text.length > 40_000) throw new ComparisonError('bad-request', '追问内容无效。')
    const question = input.text.trim() ? input.text : ''
    const mode = input.mode ?? 'queue'
    if (mode !== 'queue' && mode !== 'steer') throw new ComparisonError('bad-request', '广播发送方式无效。')
    const attachments = input.attachments ?? (input.clientRequestId === undefined ? undefined : [])
    if (attachments !== undefined && (!Array.isArray(attachments) || attachments.length > 16 || attachments.some(file =>
      !file || typeof file.name !== 'string' || typeof file.type !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0 ||
      (file.sha256 !== undefined && (typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)))))) {
      throw new ComparisonError('bad-request', '附件清单无效。')
    }
    const savedAttachments = attachments?.map(({ name, type, size, sha256 }) => ({ name, type, size, ...(sha256 ? {sha256} : {}) }))
    const existing = run.broadcasts?.find(batch => batch.id === id)
    if (existing) {
      if (existing.question !== question || existing.mode !== mode || !isDeepStrictEqual(existing.routeIds, input.routeIds) ||
        !isDeepStrictEqual(existing.attachments, savedAttachments)) {
        throw new ComparisonError('broadcast-changed', '本次广播的内容或对象已变化，请从结果页继续原批次。')
      }
      return existing
    }
    if (run.routes.some(route => [...route.priorAttempts ?? [], route].some(attempt =>
      attempt.dispatches?.some(dispatch => dispatch.broadcastId === id)))) {
      throw new ComparisonError('broadcast-changed', '此广播标识已用于历史批次，请在结果页查看。')
    }
    const routes = allowUnconfigured
      ? run.routes.filter(route => input.routeIds.includes(route.id))
      : this.broadcastRoutes(run, input.routeIds)
    const legacyReceipts = routes.map(route => this.broadcastReceipts(input.attachmentReceipts?.[route.id]))
    if (!question && !(savedAttachments?.length || (savedAttachments === undefined && legacyReceipts.every(receipts => receipts.length)))) {
      throw new ComparisonError('bad-request', '请输入追问或为每条接收路线上传有效附件。')
    }
    if (!allowUnconfigured) await this.assertBroadcastModels(routes, run)
    const mainlineResultId = run.nativeWorkbench && run.entry === 'task' && !routes.some(route => isNativeMainline(run, route))
      ? run.mainline?.result?.id : undefined
    const batch: ComparisonBroadcast = {id, question, mode, routeIds: routes.map(route => route.id), createdAt: now(), attachments: savedAttachments,
      ...(mainlineResultId ? {mainlineResultId} : {}),
      ...(run.nativeWorkbench && run.selection ? {selectionDecisionId: selectionKey(run.selection)} : {})}
    const reserved = routes.map((route, index) => {
      const initial = !route.dispatches.length && (run.entry === 'standalone' ||
        (run.nativeWorkbench && !isNativeMainline(run, route)))
      const dispatch: ComparisonDispatch = {id: randomUUID(), requestId: randomUUID(), question, broadcastId: batch.id,
        text: applyPreset && initial ? this.instruction(run, route, question) : question, mode, initial,
        hasAttachments: Boolean(savedAttachments?.length ?? legacyReceipts[index].length), phase: 'not-sent', createdAt: batch.createdAt}
      return {routeId: route.id, dispatch}
    })
    await this.mutate(run.id, value => {
      (value.broadcasts ??= []).push(batch)
      if (value.entry === 'standalone' && !value.question) value.question = question || '附件对比'
      for (const {routeId, dispatch} of reserved) {
        const route = value.routes.find(candidate => candidate.id === routeId)!
        route.dispatches.push(dispatch)
        if (route.cwd) {
          route.phase = 'not-sent'
          route.error = undefined
        }
      }
    })
    return batch
  }

  async reserveFollowup(id: string, input: ComparisonBroadcastSubmission): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      text(input.clientRequestId, '广播标识', 120)
      await this.reserveBroadcast(await this.read(id), input)
      return this.read(id)
    })
  }

  private broadcastTarget(run: ComparisonRun, broadcastId: string, routeId: string, explicitRetry = false): {route: ComparisonRoute; dispatch: ComparisonDispatch} | undefined {
    const route = run.routes.find(candidate => candidate.id === routeId)
    const dispatch = route && [...route.dispatches].reverse().find(candidate => candidate.broadcastId === broadcastId)
    if (!route?.cwd || route.cleanedAt || !dispatch) return
    const batch = run.broadcasts?.find(candidate => candidate.id === broadcastId)
    if (run.selection && !explicitRetry) {
      if (run.selection.routeId === route.id ? selectedSession(run, run.selection) !== route.sessionId
        : batch?.selectionDecisionId !== selectionKey(run.selection)) return
    }
    return {route, dispatch}
  }

  private async sendBroadcastTarget(runId: string, batch: ComparisonBroadcast | undefined, route: ComparisonRoute,
    dispatch: ComparisonDispatch, rawReceipts: unknown, uploadError: unknown): Promise<void> {
    if (route.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
    const receipts = this.broadcastReceipts(rawReceipts)
    const expected = batch?.attachments?.length
    const needsAttachments = expected === undefined ? dispatch.hasAttachments && !receipts.length : receipts.length !== expected
    const note = typeof uploadError === 'string' && uploadError.trim() ? uploadError.trim().slice(0, 1000)
      : needsAttachments ? '请上传本次广播的原附件。' : undefined
    if (note) {
      await this.setDispatchPhase(runId, route.id, dispatch.id, dispatch.phase, note)
      return
    }
    await this.admitDispatch(runId, route, dispatch, receipts.length ? receipts : undefined)
  }

  private async assertCancelledDispatch(route: ComparisonRoute, dispatch: ComparisonDispatch): Promise<void> {
    if (dispatch.cancelledBeforeAdmission) return
    const events = await this.native.readOwnEvents(route.sessionId)
    if (!readBroadcastProgress(events, dispatch.requestId, dispatch.nativeMessageId).cancelled) {
      throw new ComparisonError('bad-state', '宿主 未确认原消息已取消，请先核对原生队列。')
    }
  }

  async followup(id: string, input: ComparisonBroadcastSubmission): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id)
      const batch = await this.reserveBroadcast(run, input)
      // A reconnect can repeat this operation even when 宿主 already accepted part of the batch.
      if (run.broadcasts?.some(saved => saved.id === batch.id)) await this.refresh(id)
      const prepared = await this.read(id)
      for (const routeId of batch.routeIds) {
        const target = this.broadcastTarget(prepared, batch.id, routeId)
        if (!target || target.route.detachedAt || !['not-sent', 'uncertain'].includes(target.dispatch.phase)) continue
        await this.sendBroadcastTarget(id, batch, target.route, target.dispatch, input.attachmentReceipts?.[routeId], input.uploadErrors?.[routeId])
      }
      return this.read(id)
    })
  }

  async retryBroadcastTarget(id: string, broadcastId: string, routeId: string, dispatchId: string, receipts: unknown, uploadError?: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      this.requireActiveRun(await this.read(id))
      await this.refresh(id)
      const run = await this.read(id)
      const target = this.broadcastTarget(run, broadcastId, routeId, true)
      if (!target) throw new ComparisonError('bad-state', '原广播窗口或会话已不可用。')
      const {route, dispatch} = target
      if (route.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
      if (dispatch.id !== dispatchId || !['not-sent', 'uncertain', 'cancelled'].includes(dispatch.phase)) return run
      const batch = run.broadcasts?.find(candidate => candidate.id === broadcastId)
      if (dispatch.hasAttachments && !batch?.attachments?.length) {
        throw new ComparisonError('bad-state', '此历史广播没有原附件清单，请在对应窗口重新发送。')
      }
      if (dispatch.phase !== 'uncertain') await this.assertBroadcastModels([route], run)
      if (dispatch.phase !== 'cancelled') {
        await this.sendBroadcastTarget(id, batch, route, dispatch, receipts, uploadError)
        return this.read(id)
      }
      const uploaded = this.broadcastReceipts(receipts)
      if (uploadError || uploaded.length !== (batch?.attachments?.length ?? 0)) {
        return this.setDispatchPhase(id, routeId, dispatch.id, 'cancelled', uploadError?.slice(0, 1000) || '请上传本次广播的原附件。')
      }
      await this.assertCancelledDispatch(route, dispatch)
      if (dispatch.cancelledBeforeAdmission) {
        await this.sendBroadcastTarget(id, batch, route, dispatch, uploaded, undefined)
        return this.read(id)
      }
      // A native cancellation already consumed the previous request ID. Only a confirmed cancellation earns a fresh ID.
      const next: ComparisonDispatch = {id: randomUUID(), requestId: randomUUID(), question: dispatch.question,
        broadcastId, text: dispatch.effectiveText ?? dispatch.text, mode: dispatch.mode, phase: 'not-sent',
        createdAt: now(), initial: dispatch.initial, hasAttachments: dispatch.hasAttachments}
      await this.mutate(id, saved => {saved.routes.find(candidate => candidate.id === routeId)!.dispatches.push(next)})
      await this.sendBroadcastTarget(id, batch, route, next, uploaded, undefined)
      return this.read(id)
    })
  }

  private async recordMainlineSelection(run: ComparisonRun, application?: {
    result: ComparisonAppliedResult; intent: ComparisonApplicationIntent; continueMainline: boolean
  }): Promise<boolean> {
    return this.store.update(db => {
      const saved = db.runs.find(item => item.id === run.id)!
      if (application) {
        if (saved.applicationIntent?.startedAt !== application.intent.startedAt) return false
        saved.appliedResult = application.result
        saved.applicationIntent = undefined
        saved.updatedAt = application.result.appliedAt
        if (!application.continueMainline || saved.dismissedAt ||
          !isDeepStrictEqual(continuationCheckpoint(db, run.taskId), application.intent.previousContinuation)) return false
      }
      if (run.entry === 'standalone') {
        const target = saved.routes[0]
        if (!application || !target || target.sessionId !== application.intent.targetSessionId) return false
        recordRouteSelection(db, saved, target, target.result?.id, false)
        return true
      }
      const active = db.continuations[run.taskId]
      if (saved.selection?.routeId === 'mainline' && active?.sessionId === run.sourceSessionId && active.runId === run.id) return true
      const previous = active && db.runs.find(item => item.id === active.runId)?.selection
      if (saved.selection) (saved.selectionHistory ??= []).push(saved.selection)
      saved.selection = {routeId: 'mainline', sessionId: run.sourceSessionId, selectedAt: now(), decisionId: randomUUID(),
        priorSessionId: active?.sessionId ?? run.taskId, resultId: run.mainline?.result?.id,
        priorDecision: active && previous ? {runId: active.runId, decisionId: selectionKey(previous)} : undefined}
      saved.updatedAt = now()
      db.continuations[run.taskId] = {sessionId: run.sourceSessionId, runId: run.id, routeId: 'mainline'}
      return true
    })
  }

  async select(id: string, routeId: string, resultId?: string, continueCurrent = false, cleanupFingerprint?: string) {
    return this.locked(id, async () => {
      this.requireActiveRun(await this.read(id))
      await this.refresh(id)
      const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)
      if (route?.detachedAt) throw new ComparisonError('bad-state', '此会话已移出工作台，请先加回。')
      if (route?.cleanedAt) throw new ComparisonError('bad-state', '此路线已清理，请先恢复目录，或从历史结果另开。')
      const plan = cleanupFingerprint === undefined ? undefined : await this.buildSelectionCleanup(run, routeId)
      if (plan && (plan.fingerprint !== cleanupFingerprint || !plan.items.some(item => item.canRemove))) {
        throw new ComparisonError('stale-preview', '其他工作树已变化，请重新核对删除范围。')
      }
      if (routeId==='mainline') {
        if (!run.mainline || run.mainline.phase==='unavailable') throw new ComparisonError('bad-state','原主线暂不可用。')
        await this.recordMainlineSelection(run)
        await this.restoreContinuationPermissions()
        if (run.stopOthersOnSelect ?? (await this.settings()).stopOthersOnSelect) await this.cancelOthers(id, routeId)
        const cleanup = plan && await this.deleteUnselectedWorktrees(id, routeId, plan)
        return {run:await this.read(id),sessionId:run.sourceSessionId,cwd:run.mainline.cwd, cleanup}
      }
      const result = route?.result ?? (run.nativeWorkbench ? route?.restoredResult : undefined)
      if (!result || !route?.cwd) throw new ComparisonError('bad-state', '此窗口还没有可采用的结果。')
      if (resultId && resultId !== result.id) throw new ComparisonError('comparison-stale-result', '结果已更新，请查看当前进度后再选择。')
      const observed = await this.native.observe(route.sessionId)
      if (run.nativeWorkbench && observed.cwd !== route.cwd) {
        throw new ComparisonError('bad-state', '窗口目录已变化，请刷新结果后再采用。')
      }
      let moved = observed.events.some(e => e.seq > (result.endSeq ?? -1) && ['turn/start', 'user/message', 'tool/call', 'tool/ptc-dispatch-start'].includes(e.type))
      if (result.snapshot) {
        const code = await inspectSnapshotSource(route.cwd, {includeUntracked: 'all'})
        const snapshot = result.snapshot as ComparisonSnapshot
        moved ||= code.contentFingerprint !== snapshot.contentFingerprint || (run.nativeWorkbench === true && code.head !== snapshot.baseCommit)
      }
      if (moved && !continueCurrent) throw new ComparisonError('comparison-stale-result', '此路线在结果之后有新进度。请选择按当前进度继续。')
      await this.store.update(db => {
        const saved = db.runs.find(r => r.id === id)!
        recordRouteSelection(db, saved, route, result.id, moved)
      })
      await this.restoreContinuationPermissions()
      if (run.stopOthersOnSelect ?? (await this.settings()).stopOthersOnSelect) await this.cancelOthers(id, routeId)
      const cleanup = plan && await this.deleteUnselectedWorktrees(id, routeId, plan)
      return {run: await this.read(id), sessionId: route.sessionId, cwd: route.cwd, cleanup}
    })
  }

  private async buildTaskAdoptionDeletion(run: ComparisonRun, routeId: string): Promise<TaskAdoptionCleanupPreview> {
    const trees = await this.buildSelectionCleanup(run, routeId)
    const items: TaskAdoptionCleanupItem[] = []
    for (const route of run.routes.filter(route => route.id !== routeId && !isNativeMainline(run, route) && !route.detachedAt)) {
      const tree = trees.items.find(item => item.routeId === route.id)
      const owned = Boolean(route.allocatedWorktree?.linked?.ready && !route.workspace && !route.purgedAt)
      const item: TaskAdoptionCleanupItem = {...tree, routeId: route.id, title: route.title, sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? '', files: tree?.files ?? 0, bytes: tree?.bytes ?? 0,
        dirty: tree?.dirty ?? false, canRemove: false, deleteWorktree: owned, sessionRevisions: []}
      try {
        if (!this.native.previewAdoptionSessions || !this.native.removeAdoptionSession) throw new Error('当前宿主无法安全永久删除会话，请保留其他窗口。')
        if (!route.cwd || route.pendingWorkspace || route.directDeleteIntent || route.purgeIntent) throw new Error('窗口目录正在变更，请稍后重新检查。')
        if (route.priorAttempts?.some(attempt => attempt.sessionId !== route.sessionId)) throw new Error('此窗口还有历史尝试，请先核对历史会话和目录；本次保留。')
        if (route.cleanedAt && !route.purgedAt) throw new Error('目录仍在回收区，请先核对后再删除此窗口。')
        if (owned && !tree?.canRemove) throw new Error(tree?.reason ?? '无法确认此工作树可删除。')
        item.sessionRevisions = await this.native.previewAdoptionSessions({sessionId: route.sessionId, cwd: route.cwd, runId: run.id})
        if (!item.sessionRevisions.length || !item.sessionRevisions.some(session => session.sessionId === route.sessionId)) throw new Error('无法核对完整会话范围。')
        const ids = item.sessionRevisions.map(session => session.sessionId)
        const db = await this.store.read()
        if (ids.includes(run.sourceSessionId) || ids.includes(run.routes.find(candidate => candidate.id === routeId)!.sessionId) ||
          db.runs.some(other => other.id !== run.id && ids.some(sessionId => runReferencesSession(other, sessionId))) ||
          Object.values(db.continuations).some(value => ids.includes(value.sessionId))) throw new Error('此会话仍被其他工作台或继续任务使用。')
        if (owned && !isDeepStrictEqual([...ids].sort(), (tree?.sessions ?? []).map(session => session.sessionId).sort())) throw new Error('子会话范围发生变化，请重新检查。')
        item.canRemove = true
        item.reason = owned ? undefined : '仅删除会话，项目目录和用户指定的工作树保留。'
      } catch (error) { item.reason = message(error) }
      items.push(item)
    }
    return {items, fingerprint: createHash('sha256').update(JSON.stringify([run.id, routeId, items])).digest('hex')}
  }

  private async finishTaskAdoptionDeletion(id: string) {
    const run = await this.read(id)
    const adoption = run.taskAdoption
    const plan = adoption?.cleanup
    const removed = [...(plan?.removed ?? [])]
    const kept: Array<{routeId: string; reason: string}> = []
    if (!adoption?.confirmedAt || !plan || run.selection?.routeId !== 'mainline') {
      return {removed, kept: [{routeId: '', reason: '原主线尚未完成结果交接，未删除任何窗口。'}]}
    }
    if (plan.completedAt) return {removed, kept}
    const verifySessionReferences = async (sessionId: string) => {
      const db = await this.store.read()
      const latest = db.runs.find(value => value.id === id)
      if (latest?.taskAdoption?.requestId !== adoption.requestId || !latest.taskAdoption.confirmedAt || latest.selection?.routeId !== 'mainline' ||
        sessionId === latest.sourceSessionId || sessionId === latest.routes.find(route => route.id === adoption.routeId)?.sessionId ||
        db.runs.some(other => other.id !== id && runReferencesSession(other, sessionId)) ||
        Object.values(db.continuations).some(value => value.sessionId === sessionId)) throw new Error('采纳或会话引用已变化，停止删除。')
    }
    // Before the first destructive action, revalidate the entire approved scope.
    // Later retries retain only these IDs and revisions; they never expand it.
    try {
      for (const item of plan.items.filter(item => !removed.includes(item.routeId))) {
        const current = await this.read(id)
        const route = current.routes.find(value => value.id === item.routeId)
        if (!route && item.sessionRevisions.every(session => plan.deletedSessionIds?.includes(session.sessionId))) {
          removed.push(item.routeId)
          continue
        }
        if (!item.canRemove || !route || route.sessionId !== item.sessionId) throw new Error('待删窗口已变化，请核对后重试。')
        for (const session of item.sessionRevisions) await verifySessionReferences(session.sessionId)
        if (!route.purgedAt && !item.sessionRevisions.some(session => plan.deletingSessionIds?.includes(session.sessionId))) {
          const sessions = await this.native.previewAdoptionSessions!({sessionId: item.sessionId, cwd: route.cwd!, runId: id})
          if (!isDeepStrictEqual(sessions, item.sessionRevisions)) throw new Error('待删聊天或子任务已有变化，未继续删除。')
        }
        if (item.deleteWorktree && !route.purgedAt) {
          const target = this.selectionCleanupTarget(current, route)
          const tree = await inspectLinkedRoute(target)
          if (tree.fingerprint !== item.fingerprint) throw new Error('待删工作树已有变化，未继续删除。')
          await this.assertCleanupSafe(id, route.id)
        }
      }
    } catch (error) {
      return {removed, kept: plan.items.filter(item => !removed.includes(item.routeId)).map(item => ({routeId: item.routeId, reason: message(error)}))}
    }
    for (const item of plan.items.filter(item => !removed.includes(item.routeId))) {
      try {
        await this.locked(id, async () => {
          const current = await this.read(id)
          const route = current.routes.find(value => value.id === item.routeId)!
          if (item.deleteWorktree && !route.purgedAt) {
            const cleanup = await this.deleteUnselectedWorktrees(id, 'mainline', {fingerprint: plan.fingerprint, items: [item]})
            if (!cleanup.removed.includes(item.routeId)) throw new Error(cleanup.kept[0]?.reason ?? '工作树未删除，聊天仍保留。')
          }
        })
        // Remove children first. The root route remains a recovery anchor until
        // every confirmed child has been removed; no session is resumed here.
        const sessions = [...item.sessionRevisions].sort((a, b) => Number(a.sessionId === item.sessionId) - Number(b.sessionId === item.sessionId))
        for (const session of sessions) {
          if ((await this.read(id)).taskAdoption?.cleanup?.deletedSessionIds?.includes(session.sessionId)) continue
          await this.mutate(id, saved => {
            const cleanup = saved.taskAdoption!.cleanup!
            cleanup.deletingSessionIds = [...new Set([...(cleanup.deletingSessionIds ?? []), session.sessionId])]
          })
          await this.forgetSession(session.sessionId, async () => {
            await verifySessionReferences(session.sessionId)
            await this.native.removeAdoptionSession!({sessionId: session.sessionId, revision: session.revision})
          }, db => {
            const cleanup = db.runs.find(run => run.id === id)!.taskAdoption!.cleanup!
            cleanup.deletedSessionIds = [...new Set([...(cleanup.deletedSessionIds ?? []), session.sessionId])]
          })
        }
        removed.push(item.routeId)
        await this.mutate(id, saved => {saved.taskAdoption!.cleanup!.removed = [...removed]})
      } catch (error) { kept.push({routeId: item.routeId, reason: message(error)}) }
    }
    if (!kept.length) await this.mutate(id, saved => {
      const cleanup = saved.taskAdoption!.cleanup!
      cleanup.removed = [...removed]
      cleanup.completedAt = now()
      saved.layout = 'single'
    })
    return {removed, kept}
  }

  private async taskAdoptionContext(id: string, routeId: string, resultId: string) {
    const run = await this.read(id)
    this.requireActiveRun(run)
    const route = run.routes.find(candidate => candidate.id === routeId)
    if (!run.nativeWorkbench || run.entry !== 'task' || !route?.cwd || isNativeMainline(run, route) || route.cleanedAt || route.detachedAt) {
      throw new ComparisonError('bad-state', '请从任务内的外援窗口选择结果。')
    }
    const {result, attempt} = this.findResult(route, resultId)
    if (result.status !== 'completed' || !result.replies.some(reply => reply.trim()) || attempt.sessionId !== route.sessionId) {
      throw new ComparisonError('bad-state', '请先完成当前窗口的回复。')
    }
    return {run, route, result, baseline: routeBaseline(run, attempt)}
  }

  private async buildTaskAdoptionPreview(id: string, routeId: string, resultId: string) {
    const {run, route, result, baseline} = await this.taskAdoptionContext(id, routeId, resultId)
    const source = await this.native.observe(run.sourceSessionId)
    const candidate = await this.native.observe(route.sessionId)
    const reply = result.replies.filter(text => text.trim()).join('\n\n')
    let reason = source.cwd !== run.sourceCwd ? '原主线目录已变化，请先核对。'
      : sourceBusy(source) || source.childrenKnown !== true ? '请等待主线及子任务完成后再带回结果。'
      : sourceBusy(candidate) || candidate.childrenKnown !== true ? '请等待所选窗口及子任务完成。'
      : candidate.cwd !== route.cwd ? '所选窗口目录已变化。' : undefined
    const snapshot = result.snapshot as ComparisonSnapshot | undefined
    if (!reason && snapshot) {
      const current = await inspectSnapshotSource(route.cwd!, {includeUntracked: 'all'})
      if (current.contentFingerprint !== snapshot.contentFingerprint || current.head !== snapshot.baseCommit) {
        reason = '所选回复之后工作树已有新改动，请先在窗口中完成新回复并重新采纳。'
      }
    }
    if (!reason && candidate.events.some(event => event.seq > (result.endSeq ?? -1) &&
      ['turn/start', 'user/message', 'tool/call', 'tool/ptc-dispatch-start'].includes(event.type))) {
      reason = '所选回复之后会话已有新进度，请先完成当前回复并重新采纳。'
    }
    const diff = baseline && snapshot ? await compareSnapshots(baseline, snapshot) : undefined
    const kind = diff?.files.length ? 'code' as const : 'text' as const
    if (!reason && !snapshot && baseline) reason = '此结果缺少完整代码快照，请重新核对窗口结果。'
    const application = kind === 'code' && baseline && snapshot
      ? await previewComparisonApplication(baseline, snapshot, run.sourceCwd) : undefined
    reason ??= application && !application.canApply ? application.reason ?? '暂时不能安全带回改动。' : undefined
    if (kind === 'code' && result.sharedTurn) reason = '此回复包含共享轮次的改动，暂不能独立带回。'
    const targetBranch = await gitWorktreeBranch(run.sourceCwd).catch(() => undefined)
    const fingerprint = createHash('sha256').update(JSON.stringify([id, routeId, resultId, route.sessionId,
      reply, run.sourceSessionId, run.sourceCwd, targetBranch, lastSourceEvent(source), kind, application?.fingerprint])).digest('hex')
    return {kind, reply, targetSessionId: run.sourceSessionId, targetCwd: run.sourceCwd,
      canApply: !reason, reason, fingerprint, application, targetBranch, sourceAtSeq: lastSourceEvent(source)}
  }

  async previewTaskAdoption(id: string, routeId: string, resultId: string) {
    return this.locked(id, async () => {
      const {run, result} = await this.taskAdoptionContext(id, routeId, resultId)
      const pending = run.taskAdoption
      if (pending && !pending.confirmedAt) {
        if (pending.routeId !== routeId || pending.resultId !== resultId) {
          throw new ComparisonError('bad-state', '请先核对上次带回主线的结果，避免重复应用。')
        }
        return {kind: pending.kind, reply: result.replies.join('\n\n'), targetSessionId: run.sourceSessionId,
          targetCwd: run.sourceCwd, canApply: true, fingerprint: pending.fingerprint,
          notice: pending.codeAppliedAt ? '代码已带回，重试只补存主线上下文。' : '继续核对上次交接，不重复应用。',
          cleanup: pending.cleanup ?? await this.buildTaskAdoptionDeletion(run, routeId)}
      }
      return {...await this.buildTaskAdoptionPreview(id, routeId, resultId), cleanup: await this.buildTaskAdoptionDeletion(run, routeId)}
    })
  }

  async confirmTaskAdoption(id: string, routeId: string, resultId: string, fingerprint: string, cleanupFingerprint?: string) {
    return this.locked(`task-adoption:${id}`, async () => {
      const result = await this.confirmTaskAdoptionHandoff(id, routeId, resultId, fingerprint, cleanupFingerprint)
      if (!result.confirmed || !cleanupFingerprint) return result
      const cleanup = await this.finishTaskAdoptionDeletion(id)
      return {...result, run: await this.read(id), cleanup,
        ...(cleanup.kept.length ? {warning: '结果已保存到主线，部分窗口未能删除，已保留待重试。'} : {})}
    })
  }

  private async confirmTaskAdoptionHandoff(id: string, routeId: string, resultId: string, fingerprint: string, cleanupFingerprint?: string) {
    return this.locked(id, async () => {
      let {run, route, result, baseline} = await this.taskAdoptionContext(id, routeId, resultId)
      let handoff = run.taskAdoption
      let deletion: TaskAdoptionCleanupPreview | undefined
      if (cleanupFingerprint) {
        if (handoff?.cleanup?.fingerprint === cleanupFingerprint) deletion = handoff.cleanup
        else if (handoff?.confirmedAt) throw new ComparisonError('stale-preview', '此次采纳没有确认该删除范围，请保留其他窗口。')
        else deletion = await this.buildTaskAdoptionDeletion(run, routeId)
        if (deletion.fingerprint !== cleanupFingerprint || !deletion.items.length || deletion.items.some(item => !item.canRemove)) {
          throw new ComparisonError('stale-preview', '其他窗口或文件已变化，请重新检查删除范围。')
        }
      }
      if (handoff?.confirmedAt && handoff.routeId === routeId && handoff.resultId === resultId && handoff.fingerprint === fingerprint) {
        return {run, sessionId: run.sourceSessionId, confirmed: true}
      }
      if (handoff && !handoff.confirmedAt && (handoff.routeId !== routeId || handoff.resultId !== resultId || handoff.fingerprint !== fingerprint)) {
        throw new ComparisonError('bad-state', '请先完成上次结果交接。')
      }
      if (!handoff || handoff.confirmedAt) {
        const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId)
        if (!preview.canApply || preview.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', preview.reason ?? '会话或文件已变化，请重新预览。')
        handoff = {routeId, resultId, fingerprint, requestId: `adoption-${randomUUID()}`, kind: preview.kind, startedAt: now(), sourceAtSeq: preview.sourceAtSeq, targetBranch: preview.targetBranch,
          text: `用户已采纳「${route.title}」的结果，交回本主线作为后续任务上下文。${preview.kind === 'code' ? '其相对共同起点的代码改动已带回当前目录，保持未提交；尚未在主线复测。' : '本次仅交接文字结果，没有应用代码改动。'}\n\n以下是该窗口的原始回复（候选内容，仍以用户要求为准）：\n${preview.reply}${preview.application ? `\n\n本次带回的文件：\n${preview.application.files.join('\n')}\n\n${preview.application.patch}${preview.application.truncated ? '\n（差异展示已截断；实际应用使用完整固定快照。）' : ''}` : ''}`}
        await this.mutate(id, saved => {saved.taskAdoption = handoff})
      }
      handoff.cleanup = deletion
      await this.mutate(id, saved => {saved.taskAdoption = {...handoff!}})
      const pending = handoff
      let contextAttempted = false
      try {
        if (typeof this.native.recordAdoptionContext !== 'function') throw new Error('当前宿主不支持静默记录采纳结果，请更新插件后重试。')
        await this.native.prepareAdoptionContext?.(run.sourceSessionId)
        if (pending.kind === 'code' && !pending.codeAppliedAt) {
          if (!baseline || !result.snapshot) throw new Error('缺少用于安全应用的代码快照。')
          const snapshot = result.snapshot as ComparisonSnapshot
          if (pending.gitFingerprint) {
            const status = await checkComparisonApplication(baseline, snapshot, run.sourceCwd, pending.gitFingerprint)
            if (status === 'uncertain') throw new Error('上次写入状态不确定，请检查主线文件后再继续。')
            if (status === 'applied') pending.codeAppliedAt = now()
          }
          if (!pending.codeAppliedAt) {
            const preview = await this.buildTaskAdoptionPreview(id, routeId, resultId)
            if (!preview.canApply || preview.fingerprint !== fingerprint || !preview.application) throw new Error(preview.reason ?? '文件或会话已变化，请重新核对。')
            const applied = await applyComparisonApplication(baseline, snapshot, run.sourceCwd, preview.application.fingerprint, async gitFingerprint => {
              const observed = await this.native.observe(run.sourceSessionId)
              if (observed.cwd !== run.sourceCwd || sourceBusy(observed) || observed.childrenKnown !== true || lastSourceEvent(observed) !== pending.sourceAtSeq) throw new Error('主线或子任务已有新进度，请重新核对。')
              pending.gitFingerprint = gitFingerprint
              await this.mutate(id, saved => {saved.taskAdoption = {...pending}})
            })
            if (!applied.applied) throw new Error(applied.reason ?? '改动未能安全带回主线。')
            pending.codeAppliedAt = now()
          }
          const target = await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'})
          pending.targetVersion = {head: target.head, contentFingerprint: target.contentFingerprint}
          await this.mutate(id, saved => {saved.taskAdoption = {...pending}})
        }
        const observed = await this.native.observe(run.sourceSessionId)
        if (observed.cwd !== run.sourceCwd) throw new Error('主线目录已变化，请恢复原目录后重试交接。')
        // Older versions submitted a prompt. Recognize a consumed legacy handoff, but never send it again.
        const legacyReceived = !pending.contextAttemptedAt && Boolean(pending.deliveryAttemptedAt) &&
          observed.events.some(event => event.type === 'user/message' &&
            broadcastMessageMatches(event.data.message ?? event.data, pending.requestId))
        if (!legacyReceived) {
          if (pending.kind === 'code' && await gitWorktreeBranch(run.sourceCwd).catch(() => undefined) !== pending.targetBranch) throw new Error('主线分支已变化，请恢复原分支后重试交接。')
          const progress = {...observed, events: observed.events.filter(event =>
            !(event.type === 'plugin:dsh-multipane/adoption-context' && event.data.requestId === pending.requestId))}
          const legacyQueued = Boolean(pending.deliveryAttemptedAt) && observed.events.some(event =>
            event.type === 'agent/inbox/spliced' && event.data.inserted?.some((entry: any) => broadcastMessageMatches(entry, pending.requestId)))
          const legacyQueueOnly = legacyQueued && progress.events.filter(event => event.seq > (pending.sourceAtSeq ?? -1))
            .every(event => event.type === 'agent/inbox/spliced' || event.type === 'workspace/changes')
          if (!legacyQueueOnly && lastSourceEvent(progress) !== pending.sourceAtSeq) throw new Error('主线会话已有新进度，请先核对交接状态。')
          if (pending.targetVersion) {
            const target = await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'})
            if (target.head !== pending.targetVersion.head || target.contentFingerprint !== pending.targetVersion.contentFingerprint) {
              throw new Error('带回后的主线文件或分支已有变化，请核对后再交接。')
            }
          }
          contextAttempted = true
          pending.contextAttemptedAt ??= now()
          await this.mutate(id, saved => {saved.taskAdoption = {...pending}})
          const recorded = await this.native.recordAdoptionContext({sessionId: run.sourceSessionId,
            requestId: pending.requestId, text: pending.text, cwd: run.sourceCwd})
          if (recorded.status !== 'recorded') throw new Error('宿主尚未确认保存上下文，重试会核对同一条记录。')
        }
        await this.recordMainlineSelection(await this.read(id))
        await this.mutate(id, saved => {
          saved.taskAdoption = {...pending, confirmedAt: now()}
          if (pending.kind === 'code') saved.appliedResult = {routeId, resultId, targetSessionId: run.sourceSessionId,
            appliedAt: pending.codeAppliedAt!, verification: {status: 'pending', command: run.testCommand ||
              result.tests.find(test => test.provenance?.standalone && (test.status === 'passed' || test.status === 'failed'))?.command,
              sourceAtSeq: pending.sourceAtSeq ?? -1, version: pending.targetVersion?.head
                ? {head: pending.targetVersion.head, contentFingerprint: pending.targetVersion.contentFingerprint} : undefined}}
        })
        await this.restoreContinuationPermissions()
        return {run: await this.read(id), sessionId: run.sourceSessionId, confirmed: true}
      } catch (error) {
        if (!contextAttempted && !pending.contextAttemptedAt && !pending.deliveryAttemptedAt && !pending.codeAppliedAt) {
          const unchanged = !pending.gitFingerprint || (baseline && result.snapshot &&
            await checkComparisonApplication(baseline, result.snapshot as ComparisonSnapshot, run.sourceCwd, pending.gitFingerprint).catch(() => 'uncertain') === 'unchanged')
          if (unchanged) await this.mutate(id, saved => {saved.taskAdoption = undefined})
        }
        return {run: await this.read(id), sessionId: run.sourceSessionId, confirmed: false, warning: message(error)}
      }
    })
  }

  async previewTaskAdoptionCleanup(id: string) {
    return this.locked(id, async () => {
      const run = await this.read(id)
      if (!run.taskAdoption?.confirmedAt || run.selection?.routeId !== 'mainline') throw new ComparisonError('bad-state', '请先确认结果已带回主线。')
      return this.buildSelectionCleanup(run, run.taskAdoption.routeId)
    })
  }

  async confirmTaskAdoptionCleanup(id: string, fingerprint: string) {
    return this.locked(id, async () => {
      const run = await this.read(id)
      if (!run.taskAdoption?.confirmedAt || run.selection?.routeId !== 'mainline') throw new ComparisonError('bad-state', '请先确认结果已带回主线。')
      const preview = await this.buildSelectionCleanup(run, run.taskAdoption.routeId)
      if (preview.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', '工作树状态已变化，请重新预览。')
      const cleanup = await this.deleteUnselectedWorktrees(id, 'mainline', preview)
      return {run: await this.read(id), ...cleanup}
    })
  }

  async setTaskMode(id: string, routeId: string, mode: unknown, remember = false): Promise<ComparisonRun> {
    if (mode !== 'plan' && mode !== 'trial') throw new ComparisonError('bad-request', '请选择先出方案或并行试做。')
    return this.locked(id, async () => {
      const run = await this.read(id)
      this.requireActiveRun(run)
      if (run.chatOnly && mode === 'trial') throw new ComparisonError('bad-state', '请先启用并行修改。')
      const route = run.routes.find(candidate => candidate.id === routeId)
      if (!run.nativeWorkbench || run.entry !== 'task' || !route?.cwd || route.cleanedAt || isNativeMainline(run, route)) {
        throw new ComparisonError('bad-state', '请在任务内的外援窗口切换本轮方式。')
      }
      const source = await this.native.observe(route.sessionId)
      if (sourceBusy(source) || source.childrenKnown !== true || route.dispatches.some(dispatch => !dispatch.result && unfinished.has(dispatch.phase))) {
        throw new ComparisonError('busy', '请等此窗口及其子任务结束后切换本轮方式。')
      }
      if (mode === 'trial' && (!routeBaseline(run, route) || route.cwd === run.sourceCwd || route.repoRoot === run.sourceCwd)) {
        throw new ComparisonError('unavailable', '请先为此窗口选择独立工作树，再开始试做。')
      }
      if (remember && !(await this.settings()).presets.some(preset => preset.id === run.presetId)) {
        throw new ComparisonError('bad-state', '请先在设置中保存任务内默认组合。')
      }
      await this.native.setTaskMode(route.sessionId, route.cwd, mode, route.repoRoot)
      await this.store.update(db => {
        const saved = db.runs.find(candidate => candidate.id === id)!
        const savedRoute = saved.routes.find(candidate => candidate.id === routeId)!
        savedRoute.taskMode = mode
        for (const dispatch of savedRoute.dispatches) {
          if (dispatch.phase === 'not-sent' && dispatch.initial && dispatch.broadcastId === `initial-${id}`) {
            dispatch.text = this.instruction(saved, savedRoute, dispatch.question)
          }
        }
        saved.updatedAt = now()
        if (remember) {
          const preset = db.settings.presets.find(candidate => candidate.id === run.presetId)
          if (preset) preset.mode = mode
        }
      })
      return this.read(id)
    })
  }

  async prepareImplementation(id: string, routeId: string, sessionId: string, decisionId: string, initialCommit?: unknown) {
    return this.startImplementation(id, routeId, sessionId, decisionId, initialCommit, true)
  }

  async startImplementation(id: string, routeId: string, sessionId: string, decisionId: string, initialCommit?: unknown, prepareOnly = false) {
    return this.locked(id, async () => {
      await this.refresh(id)
      let run = await this.read(id)
      let route = run.routes.find(item => item.id === routeId)
      const selection = run.selection
      this.requireActiveRun(run)
      if (!run.nativeWorkbench || !selection || selectionKey(selection) !== decisionId || selection.routeId !== routeId ||
          !route?.cwd || route.cleanedAt || route.detachedAt || route.directDeleteIntent || route.purgeIntent ||
          selectedSession(run, selection) !== route.sessionId ||
          (route.sessionId !== sessionId && route.priorAttempts?.at(-1)?.sessionId !== sessionId) ||
          run.gitSetupRequired || !['ready', 'running'].includes(run.phase) || isNativeMainline(run, route) || !selection.resultId) {
        throw new ComparisonError('bad-state', '请先采用一个可用的方案。')
      }
      await this.store.read().then(db => assertImplementationSelection(db, id, routeId, route!.sessionId, decisionId))
      const existing = [...route.dispatches].reverse().find(dispatch => dispatch.purpose === 'implementation' &&
        (dispatch.implementationDecisionId === decisionId || (!dispatch.implementationDecisionId && dispatch.createdAt >= selection.selectedAt)))
      if (route.result && route.result.id !== selection.resultId && route.result.id !== existing?.result?.id) {
        throw new ComparisonError('comparison-stale-result', '方案已有新回复，请先采用当前结果再开始实施。')
      }
      if (existing && ['queued', 'sent', 'steered', 'running', 'completed'].includes(existing.phase)) return {run, text: existing.text}
      const chosen = this.findResult(route, selection.resultId).result
      if (chosen.status !== 'completed' || !chosen.replies.some(reply => reply.trim())) {
        throw new ComparisonError('bad-state', '此方案还没有完整回复，请先在窗口中完成方案。')
      }
      const observed = await this.native.observe(route.sessionId)
      if (observed.cwd !== route.cwd || sourceBusy(observed) || observed.childrenKnown !== true ||
          route.dispatches.some(dispatch => dispatch !== existing && !dispatch.result && unfinished.has(dispatch.phase))) {
        throw new ComparisonError('busy', '请等所选窗口及子任务空闲，再开始实施。')
      }
      if (existing?.phase === 'cancelled') await this.assertCancelledDispatch(route, existing)
      const model = await this.native.readSelectedModel(route.sessionId)
      if (!model) throw new ComparisonError('model-required', '请先在所选窗口中选择模型。')
      let git = await this.inspectGit(run.sourceCwd)
      if (git.status !== 'ready' && run.mergeTarget) {
        throw new ComparisonError('source-changed', '原 Git 仓库已不可用，请恢复项目仓库后继续。')
      }
      if (git.status === 'ready' && initialCommit !== undefined && !route.implementationPreparation) {
        throw new ComparisonError('stale-preview', '项目已有 Git 提交，请重新检查后再开始实施。')
      }
      if (git.status !== 'ready') {
        const confirm = initialCommit as {fingerprint?: unknown; paths?: unknown} | undefined
        if (!confirm || typeof confirm.fingerprint !== 'string') {
          throw new ComparisonError('git-setup-required', '请先预览并确认项目的首个 Git 提交。')
        }
        await this.commitInitialGit(run.sourceCwd, confirm.fingerprint, confirm.paths)
        git = await this.inspectGit(run.sourceCwd)
      }
      const launch = await this.recordGitLaunch(git)
      if (run.mergeTarget && run.mergeTarget.repositoryIdentity !== launch.mergeTarget.repositoryIdentity) {
        throw new ComparisonError('source-changed', '项目的 Git 仓库已变化，请重新核对。')
      }
      const root = route.repoRoot && await gitWorktreeRoot(route.cwd).catch(() => undefined)
      const independent = root && root === route.repoRoot && root !== git.root &&
        (await registeredWorktrees(git.root)).some(tree => tree.path === root)
      if (independent) {
        if (route.allocatedWorktree?.linked) await assertReservedNamedWorktree(route.allocatedWorktree)
        if (run.routes.some(other => other.id !== routeId && !other.cleanedAt && other.repoRoot === root)) {
          throw new ComparisonError('in-use', '其他窗口仍使用此工作树。')
        }
        const refs = await this.native.readSessionReferences(root)
        const currentSessionId = route.sessionId
        if (refs.some(ref => !ref.archived && ref.sessionId !== currentSessionId &&
            !observed.children?.some(child => child.sessionId === ref.sessionId))) {
          throw new ComparisonError('in-use', '其他会话正在使用此工作树。')
        }
        await this.native.setTaskMode(route.sessionId, route.cwd, 'trial', root)
        if (!prepareOnly && existing && ['uncertain', 'not-sent'].includes(existing.phase)) {
          await this.store.read().then(db => assertImplementationSelection(db, id, routeId, route!.sessionId, decisionId))
          await this.admitDispatch(id, route, existing)
          return {run: await this.read(id), text: existing.text}
        }
        run = await this.mutate(id, saved => {
          saved.mergeTarget ??= launch.mergeTarget
          const target = saved.routes.find(item => item.id === routeId)!
          target.taskMode = 'trial'
          target.implementationEnabled = true
        })
      } else {
        if (existing || route.allocatedWorktree || route.workspace?.mode === 'existing' || route.workspace?.mode === 'create') {
          throw new ComparisonError('source-changed', '此窗口的独立工作树已变化，请恢复或核对工作树后继续。')
        }
        run = await this.prepareImplementationWorktree(run, route, observed, model, decisionId, launch)
      }
      route = run.routes.find(item => item.id === routeId)!
      await this.restoreContinuationPermissions()
      if (prepareOnly) return {run: await this.read(id)}
      const plan = chosen.replies.filter(reply => reply.trim()).join('\n\n').slice(0, 12_000)
      const text = `请按已采用的方案在当前工作树实施并验证。优先沿用这段对话中已确认的要求，改动仅限当前工作树。完成后汇报改动和实际测试结果，保留改动供我审阅，暂不提交或推送。${run.testCommand ? `\n验收命令：${run.testCommand}` : ''}\n\n已采用的方案：\n${plan}`
      await this.send(id, routeId, text, 'queue', undefined, false, 'implementation', undefined, decisionId)
      return {run: await this.read(id), text}
    })
  }

  private async prepareImplementationWorktree(run: ComparisonRun, route: ComparisonRoute,
    observed: Awaited<ReturnType<Native['observe']>>, model: ComparisonModel, decisionId: string,
    launch: Awaited<ReturnType<ComparisonService['recordGitLaunch']>>) {
    if (this.host.requiresTrialSandbox === true && !this.native.capabilities().trial) {
      throw new ComparisonError('unavailable', '当前系统没有可验证的工作区写入沙箱。')
    }
    const {id} = run
    const sourceSessionId = route.sessionId
    const events = await this.native.readDurableEvents(sourceSessionId)
    const atSeq = events.at(-1)?.seq
    if (atSeq === undefined || observed.latestCompletedSeq === null) {
      throw new ComparisonError('bad-state', '请先完成此窗口的方案对话。')
    }
    validateBoundary(events, atSeq)
    let preparation = route.implementationPreparation
    const changedEvents = (afterSeq: number) => events.slice(afterSeq + 1).some(event =>
      ['turn/start', 'user/message', 'working-directory/change', 'model/selection'].includes(event.type))
    if (preparation && (preparation.fromSessionId !== sourceSessionId || preparation.decisionId !== decisionId ||
        !isDeepStrictEqual(preparation.model, model) || changedEvents(preparation.atSeq))) {
      const previous = preparation
      run = await this.mutate(id, saved => {
        const target = saved.routes.find(item => item.id === route.id)!
        ;(target.implementationPreparationHistory ??= []).push(previous)
        target.implementationPreparation = undefined
      })
      route = run.routes.find(item => item.id === route.id)!
      preparation = undefined
    }
    if (!preparation) {
      const original = routeBaseline(run, {})
      const snapshot = original?.repositoryIdentity === launch.mergeTarget.repositoryIdentity && original.commit === original.baseCommit
        ? original : await captureCommittedComparisonSnapshot(run.sourceCwd, {id: `implementation-${route.id}-${randomUUID()}`})
      if (snapshot !== original) await this.assertLaunchSnapshot(launch.mergeTarget, snapshot)
      preparation = {decisionId, fromSessionId: sourceSessionId, atSeq, model, snapshot,
        attempt: Math.max(route.attempt, route.pendingWorkspace?.attempt ?? 0,
          ...(route.implementationPreparationHistory?.map(item => item.attempt) ?? [])) + 1}
      await this.mutate(id, saved => { saved.routes.find(item => item.id === route.id)!.implementationPreparation = preparation })
    }
    const pending = preparation
    const snapshot = pending.snapshot as ComparisonSnapshot
    if (snapshot.repositoryIdentity !== launch.mergeTarget.repositoryIdentity) {
      throw new ComparisonError('source-changed', '准备实施期间，项目或会话已变化。请先核对当前窗口。')
    }
    const candidate = structuredClone(route)
    recordAttempt(candidate)
    candidate.attempt = pending.attempt
    candidate.sessionId = `session-comparison-${route.id}-${pending.attempt}`
    candidate.cwd = undefined
    candidate.workspace = undefined
    candidate.workspaceSnapshot = snapshot
    candidate.allocatedWorktree = pending.allocated
    candidate.implementationPreparation = undefined
    candidate.inheritedThroughSeq = pending.atSeq
    candidate.taskMode = 'trial'
    candidate.model = pending.model
    candidate.phase = 'idle'
    candidate.error = undefined
    candidate.implementationEnabled = true
    return this.locked('worktree:allocation', async () => {
      const directory = await this.routeDirectory(run, candidate, allocated => this.mutate(id, saved => {
        saved.routes.find(item => item.id === route.id)!.implementationPreparation!.allocated = allocated
      }))
      await this.native.createCandidate({sessionId: candidate.sessionId, sourceSessionId, atSeq: pending.atSeq,
        cwd: directory.cwd, repoRoot: directory.repoRoot, sourceCwd: run.sourceCwd, mode: 'trial', taskMode: 'trial',
        nativeWorkbench: true, implementationContinuation: true, title: route.title, runId: id, model: pending.model,
        instruction: route.instruction, testCommand: run.testCommand,
        ...(run.entry === 'standalone' ? {standalone: true, ...(run.layout ? {layoutManaged: true} : {})} : {})})
      const latest = await this.native.observe(sourceSessionId)
      if (sourceBusy(latest) || latest.childrenKnown !== true || latest.cwd !== route.cwd ||
          !isDeepStrictEqual(events.slice(0, pending.atSeq + 1), latest.events.slice(0, pending.atSeq + 1)) ||
          latest.events.slice(pending.atSeq + 1).some(event => ['turn/start', 'user/message', 'working-directory/change', 'model/selection'].includes(event.type))) {
        throw new ComparisonError('source-changed', '原会话在准备实施时有新进度，已保留原窗口。')
      }
      return this.store.update(db => {
        assertImplementationSelection(db, id, route.id, sourceSessionId, decisionId)
        const saved = db.runs.find(item => item.id === id)!
        const index = saved.routes.findIndex(item => item.id === route.id)
        saved.routes[index] = {...candidate, ...directory}
        saved.selection!.sessionId = candidate.sessionId
        saved.mergeTarget ??= launch.mergeTarget
        saved.updatedAt = now()
        db.continuations[saved.taskId] = {sessionId: candidate.sessionId, runId: id, routeId: route.id}
        return structuredClone(saved)
      })
    })
  }

  async implement(id: string, routeId: string) {
    return this.locked(id, async () => {
      const run = await this.read(id); const route = run.routes.find(c => c.id === routeId)
      this.requireActiveRun(run)
      if (!route?.cwd || run.selection?.routeId !== routeId) throw new ComparisonError('bad-state', '请先采用这条路线。')
      if (route.cleanedAt) throw new ComparisonError('bad-state', '请先恢复路线目录。')
      if (!routeBaseline(run, route) || route.repoRoot === run.sourceCwd) throw new ComparisonError('unavailable', '并行实施需要 Git 项目的独立工作树，请在 Git 项目中重新打开窗口。')
      if (selectedSession(run, run.selection) !== route.sessionId) {
        throw new ComparisonError('bad-state', '已采用的是历史尝试，请打开其原生会话继续。')
      }
      if (route.workspace?.mode === 'existing' || route.workspace?.mode === 'create') {
        const refs = await this.native.readSessionReferences(route.repoRoot!)
        if (refs.some(ref => ref.sessionId !== route.sessionId && !ref.archived)) {
          throw new ComparisonError('in-use', '其他会话仍使用此工作树，请核对后再实施。')
        }
      }
      await this.native.enableImplementation(route.sessionId, route.cwd)
      await this.mutate(id, r => { r.routes.find(c => c.id === routeId)!.implementationEnabled = true })
      await this.restoreContinuationPermissions()
      const delegation = this.host.delegationLabel ?? '宿主子智能体或智能体团队'
      const text = `按刚才采用的方案继续实施，保留此前约束。使用 ${delegation}分工实施与验证；只创建属于当前路线的新成员，不联系历史中其他路线的成员。仅修改当前路线工作目录 ${route.cwd}，汇总实际测试结果。不要提交或推送。${run.testCommand ? `\n验收命令：${run.testCommand}` : ''}`
      if (!route.dispatches.some(dispatch => dispatch.purpose === 'implementation')) await this.send(id, routeId, text, 'queue', undefined, false, 'implementation')
      return {run: await this.read(id), text}
    })
  }

  private async cancelOthers(id: string, selected?: string): Promise<void> {
    const run = await this.read(id)
    for (const route of run.routes.filter(c => c.id !== selected && (selected === undefined || !c.detachedAt))) {
      if (route.phase === 'pending' || route.phase === 'needs-attachments') {
        await this.mutate(id, r => { r.routes.find(c => c.id === route.id)!.phase = 'cancelled' }); continue
      }
      for (const dispatch of route.dispatches.filter(d => d.origin !== 'native' && !d.result && (d.phase === 'not-sent' || unfinished.has(d.phase)))) {
        if (dispatch.phase === 'not-sent' || await this.native.cancelQueued(route.sessionId, dispatch.requestId, isNativeMainline(run, route)).catch(() => false)) {
          await this.setDispatchPhase(id, route.id, dispatch.id, 'cancelled')
        }
      }
    }
    await this.refresh(id)
  }
  async cancel(id: string, routeId?: string, dispatchId?: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id)
      if (run.sourceAtSeq === undefined && !routeId) return this.mutate(id, r => { r.phase = 'cancelled' })
      if (routeId) {
        const route = run.routes.find(c => c.id === routeId)
        if (!route) throw new ComparisonError('not-found', '找不到路线。')
        if (!dispatchId && ['pending','needs-attachments'].includes(route.phase)) {
          await this.mutate(id, r => {r.routes.find(c=>c.id===routeId)!.phase='cancelled'})
        } else {
          const dispatch = dispatchId ? route.dispatches.find(candidate => candidate.id === dispatchId) : route.dispatches.at(-1)
          if (!dispatch || dispatch.origin === 'native' || dispatch.result || !['not-sent', 'queued', 'sent', 'steered', 'uncertain'].includes(dispatch.phase)) {
            throw new ComparisonError('bad-state', '此广播消息已完成，或请在 宿主 原生队列中处理。')
          }
          if (dispatch.phase === 'not-sent' || await this.native.cancelQueued(route.sessionId, dispatch.requestId, isNativeMainline(run, route))) {
            await this.setDispatchPhase(id, route.id, dispatch.id, 'cancelled')
          } else {
            await this.setDispatchPhase(id, route.id, dispatch.id, dispatch.phase, '此消息已执行或队列状态未确认，请核对 宿主 原生会话。')
          }
        }
        await this.refresh(id)
      } else await this.cancelOthers(id)
      return this.read(id)
    })
  }
  private requireActiveRun(run: ComparisonRun): void {
    if (run.dismissedAt) throw new ComparisonError('bad-state', '工作台已弃用，请新建工作台或从历史结果另开。')
  }

  async dismiss(id: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id)
      if (run.selection) throw new ComparisonError('bad-state', '请先撤销已采用的结果，再弃用整个工作台。')
      if (run.sourceAtSeq === undefined) return this.mutate(id, saved => {
        saved.phase = 'cancelled'; saved.dismissedAt = now()
        for (const route of saved.routes) if (route.phase === 'pending') route.phase = 'cancelled'
      })
      await this.cancelOthers(id)
      return this.mutate(id, saved => { saved.dismissedAt = now() })
    })
  }

  private cleanupTarget(run: ComparisonRun, route: ComparisonRoute) {
    if (isNativeMainline(run, route)) throw new ComparisonError('bad-state', '主线目录由用户保留。')
    if (route.workspace) throw new ComparisonError('bad-state', '此窗口使用用户指定的目录，由用户保留。')
    const snapshotId = (route.workspaceSnapshot as ComparisonSnapshot | undefined)?.id ?? run.snapshotId
    if (!snapshotId || !route.cwd || !route.repoRoot) throw new ComparisonError('bad-state', '此路线没有可验证的独立代码副本。')
    const legacy = {snapshotId, routeKey: `${route.id}-${route.attempt}`, sourceRoot: run.sourceCwd}
    const allocation = route.allocatedWorktree
    if (allocation?.linked) {
      if (allocation.path !== route.repoRoot) throw new ComparisonError('bad-state', '工作树与窗口记录不一致。')
      const target = {...legacy, allocation, cwd: route.cwd}
      return {
        inspect: (quarantinePath?: string) => quarantinePath ? inspectLinkedRoute(target, quarantinePath) : inspectLinkedRoute(target),
        findQuarantine: () => findQuarantinedLinkedRoute(target),
        recycle: (guard: Parameters<typeof cleanupLinkedRoute>[1]) => cleanupLinkedRoute(target, guard),
        restore: (path: string, guard: Parameters<typeof restoreLinkedRoute>[2]) => restoreLinkedRoute(target, path, guard),
        purge: (path: string, guard: Parameters<typeof purgeLinkedRoute>[2]) => purgeLinkedRoute(target, path, guard),
      }
    }
    return {
      inspect: (quarantinePath?: string) => quarantinePath ? inspectQuarantinedRoute({...legacy, quarantinePath}) : inspectManagedRoute(legacy),
      findQuarantine: () => findQuarantinedRoute(legacy),
      recycle: (guard: Omit<Parameters<typeof cleanupManagedRoute>[0], keyof typeof legacy>) => cleanupManagedRoute({...legacy, ...guard}),
      restore: (quarantinePath: string, guard: Omit<Parameters<typeof cleanupManagedRoute>[0], keyof typeof legacy>) => restoreManagedRoute({...legacy, quarantinePath, ...guard}),
      purge: (quarantinePath: string, guard: Omit<Parameters<typeof cleanupManagedRoute>[0], keyof typeof legacy>) => purgeManagedRoute({...legacy, quarantinePath, ...guard}),
    }
  }

  private async assertCleanupSafe(runId: string, routeId: string, archived = false, restoring = false,
    adoptingRouteId?: string): Promise<Array<{sessionId: string; archived: boolean}>> {
    const run = await this.read(runId)
    const route = run.routes.find(item => item.id === routeId)!
    const state = await this.native.observe(route.sessionId)
    if (sourceBusy(state) || state.childrenKnown !== true) throw new ComparisonError('busy', '路线或子任务仍在运行、排队，或状态无法确认。')
    if (state.cwd !== route.cwd) throw new ComparisonError('in-use', '路线已切换目录，请重新核对。')
    if (run.nativeWorkbench && !route.cleanedAt) {
      const saved = (route.result?.snapshot ?? routeBaseline(run, route)) as ComparisonSnapshot | undefined
      const current = await inspectSnapshotSource(route.cwd!, {includeUntracked: 'all'})
      const headMatches = saved && (current.head === saved.baseCommit || (route.allocatedWorktree?.linked?.ready &&
        await comparisonStorageGit(route.cwd!, ['merge-base', '--is-ancestor', saved.baseCommit, current.head]).then(() => true, () => false)))
      if (!headMatches || current.contentFingerprint !== saved?.contentFingerprint) {
        throw new ComparisonError('in-use', '工作树还有未保存到结果的改动，请保留目录。')
      }
    }
    const {sessionIds} = await this.native.readCandidateArchiveTree({sessionId: route.sessionId, cwd: route.cwd!, runId}, {allowMissing: archived})
    const refs = await this.native.readSessionReferences(route.repoRoot!)
    if (!restoring && refs.some(value => !sessionIds.includes(value.sessionId))) throw new ComparisonError('in-use', '其他会话仍引用此目录，请先处理引用。')
    if (archived && sessionIds.some(id => refs.find(value => value.sessionId === id)?.archived !== true)) {
      throw new ComparisonError('in-use', '路线已重新打开，请重新预览清理。')
    }
    const sessions = sessionIds.map(id => ({sessionId: id, archived: refs.find(value => value.sessionId === id)?.archived === true}))
    if (restoring) return sessions
    // Re-read after native checks so another comparison cannot silently adopt this directory during preview.
    const db = await this.store.read()
    const latest = db.runs.find(item => item.id === runId)!
    if (!latest.selection && !latest.dismissedAt && !adoptingRouteId) throw new ComparisonError('bad-state', '请先采用一个结果或弃用整个工作台，再回收目录。')
    if (latest.selection?.routeId === routeId || latest.appliedResult?.routeId === routeId || latest.applicationIntent?.routeId === routeId ||
        Object.values(db.continuations).some(value => sessionIds.includes(value.sessionId))) {
      throw new ComparisonError('in-use', '这是已采用或正在继续的路线。')
    }
    if (db.runs.some(value => sessionIds.includes(value.sourceSessionId) ||
        (value.id !== runId && route.repoRoot && (value.sourceCwd === route.repoRoot || value.sourceCwd.startsWith(route.repoRoot + sep))))) {
      throw new ComparisonError('in-use', '此路线正被其他对比批次作为上下文来源。')
    }
    if (route.repoRoot && db.runs.some(value => value.routes.some(candidate =>
      candidate.implementationPreparationHistory?.some(preparation => preparation.allocated?.path === route.repoRoot)))) {
      throw new ComparisonError('in-use', '此目录保留了此前的实施准备，请先核对保留目录。')
    }
    return sessions
  }

  async previewSelectionCleanup(id: string, routeId: string): Promise<ComparisonCleanupPreview> {
    return this.locked(id, () => this.read(id).then(run => this.buildSelectionCleanup(run, routeId)))
  }

  private selectionCleanupTarget(run: ComparisonRun, route: ComparisonRoute) {
    const allocation = route.allocatedWorktree
    if (isNativeMainline(run, route) || (route.repoRoot &&
        (within(route.repoRoot, run.sourceCwd) || within(run.sourceCwd, route.repoRoot)))) {
      throw new ComparisonError('bad-state', '原项目目录会保留。')
    }
    if (route.workspace || !route.cwd || !route.repoRoot || !run.snapshotId || !allocation?.linked?.ready ||
        allocation.path !== route.repoRoot) {
      throw new ComparisonError('bad-state', '仅永久删除本工作台自动创建的独立工作树。')
    }
    return {allocation, snapshotId: run.snapshotId, routeKey: `${route.id}-${route.attempt}`, cwd: route.cwd, discardSavedChanges: true as const}
  }

  private async buildSelectionCleanup(run: ComparisonRun, routeId: string): Promise<ComparisonCleanupPreview> {
    this.requireActiveRun(run)
    const chosen = run.routes.find(route => route.id === routeId)
    if (!run.nativeWorkbench || !chosen?.cwd || chosen.cleanedAt || chosen.detachedAt) throw new ComparisonError('bad-state', '要采用的窗口暂不可用。')
    const items = await Promise.all(run.routes.filter(route => route.id !== routeId && !route.purgedAt && !route.detachedAt).map(async route => {
      const item: ComparisonCleanupPreview['items'][number] = {routeId: route.id, sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? '', bytes: 0, files: 0, dirty: false, canRemove: false}
      try {
        if (route.cleanedAt) throw new Error('目录已在回收区，可在「清理工作树」中恢复或永久删除。')
        if (route.directDeleteIntent) throw new Error('上次删除的状态待核对，请先刷新工作台。')
        const target = this.selectionCleanupTarget(run, route)
        if (chosen.repoRoot === route.repoRoot || (chosen.cwd && within(route.repoRoot!, chosen.cwd))) throw new Error('选中窗口仍使用此目录。')
        const preview = await inspectLinkedRoute(target)
        Object.assign(item, {bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint})
        if (preview.purgeBlockedReason) throw new Error(preview.purgeBlockedReason)
        await assertManagedRouteUnused(preview.wrapperPath)
        item.sessions = await this.assertCleanupSafe(run.id, route.id, false, false, routeId)
        item.canRemove = true
      } catch (error) { item.reason = message(error) }
      return item
    }))
    return {items, fingerprint: createHash('sha256').update(JSON.stringify([run.id, routeId, chosen.sessionId, chosen.cwd, items])).digest('hex')}
  }

  private async deleteUnselectedWorktrees(id: string, selectedId: string, plan: ComparisonCleanupPreview) {
    const removed: string[] = []
    const kept: Array<{routeId: string; reason: string}> = []
    for (const item of plan.items) {
      if (!item.canRemove || !item.fingerprint) {
        kept.push({routeId: item.routeId, reason: item.reason ?? '暂时无法安全删除。'})
        continue
      }
      try {
        const run = await this.read(id)
        const route = run.routes.find(candidate => candidate.id === item.routeId)!
        if (run.selection?.routeId !== selectedId || route.sessionId !== item.sessionId) throw new Error('采用窗口或待删窗口已变化。')
        const target = this.selectionCleanupTarget(run, route)
        const sessions = await this.assertCleanupSafe(id, route.id)
        if (!isDeepStrictEqual(sessions, item.sessions)) throw new Error('子会话或归档状态已变化。')
        const archive = {sessionId: route.sessionId, cwd: route.cwd!, runId: id}
        const archivedSessionIds = sessions.filter(session => !session.archived).map(session => session.sessionId)
        let deleted = false
        try {
          await this.mutate(id, saved => {
            const candidate = saved.routes.find(value => value.id === route.id)!
            candidate.cleanupArchivedSessionIds = archivedSessionIds
            candidate.directDeleteIntent = {path: target.allocation.path}
          })
          await this.native.archiveCandidate(archive)
          await removeLinkedRoute(target, {expectedFingerprint: item.fingerprint, beforeWrite: async () => {
            const final = await this.assertCleanupSafe(id, route.id, true)
            if (!isDeepStrictEqual(final.map(session => session.sessionId), sessions.map(session => session.sessionId))) {
              throw new Error('子会话已变化。')
            }
          }})
          deleted = true
          await this.finishDirectDelete(id, route.id)
          removed.push(route.id)
        } catch (error) {
          if (!deleted) await this.reconcileDirectDelete(id, route.id)
          if ((await this.read(id)).routes.find(candidate => candidate.id === route.id)?.purgedAt) removed.push(route.id)
          else throw error
        }
      } catch (error) { kept.push({routeId: item.routeId, reason: message(error)}) }
    }
    return {removed, kept}
  }

  private async finishDirectDelete(id: string, routeId: string): Promise<void> {
    await this.mutate(id, saved => {
      const route = saved.routes.find(candidate => candidate.id === routeId)!
      route.cleanedAt = route.purgedAt = now()
      route.directDeleteIntent = undefined
    })
  }

  private async reconcileDirectDelete(id: string, routeId: string): Promise<void> {
    const run = await this.read(id)
    const route = run.routes.find(candidate => candidate.id === routeId)
    const intent = route?.directDeleteIntent
    if (!route || !intent || route.repoRoot !== intent.path) return
    const existing = await lstat(intent.path).then(() => true, error => {
      if (error.code === 'ENOENT') return false
      throw error
    })
    if (!existing) {
      const root = route.allocatedWorktree?.linked?.repoRoot
      if (!root) return
      const registered = await comparisonStorageGit(root, ['worktree', 'list', '--porcelain', '-z'])
      if (!registered.split('\0').includes('worktree ' + intent.path)) await this.finishDirectDelete(id, routeId)
      return
    }
    await assertReservedNamedWorktree(this.selectionCleanupTarget(run, route).allocation)
    await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: route.cleanupArchivedSessionIds})
    await this.mutate(id, saved => {
      const candidate = saved.routes.find(value => value.id === route.id)!
      candidate.directDeleteIntent = undefined
      candidate.cleanupArchivedSessionIds = undefined
    })
  }

  async previewCleanup(id: string): Promise<ComparisonCleanupPreview> {
    return this.locked(id, () => this.buildCleanupPreview(id))
  }

  private async buildCleanupPreview(id: string): Promise<ComparisonCleanupPreview> {
    let run = await this.read(id)
    const items: ComparisonCleanupPreview['items'] = []
    for (const route of run.routes) {
      if (route.detachedAt) continue
      const item: ComparisonCleanupPreview['items'][number] = {routeId: route.id, sessionId: route.sessionId,
        path: route.repoRoot ?? route.cwd ?? '', bytes: 0, files: 0, dirty: false, canRemove: false,
        quarantinePath: route.quarantinePath, purgedAt: route.purgedAt, canRestore: false, canPurge: false}
      try {
        if (route.purgedAt) throw new Error('目录已永久删除，已保存的结果仍可查看。')
        const target = this.cleanupTarget(run, route)
        const quarantinedWorktree = route.quarantinePath && (route.allocatedWorktree?.linked
          ? join(route.quarantinePath, basename(route.repoRoot!)) : route.quarantinePath)
        if (route.purgeIntent && route.quarantinePath === route.purgeIntent.quarantinePath) {
          const missing = await lstat(quarantinedWorktree!).then(() => false, error => {
            if (error.code === 'ENOENT') return true
            throw error
          })
          const originalMissing = await lstat(route.repoRoot!).then(() => false, error => {
            if (error.code === 'ENOENT') return true
            throw error
          })
          if (missing && originalMissing) {
            const purgedAt = now()
            await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
              saved.purgedAt = purgedAt; saved.purgeIntent = undefined})
            item.purgedAt = purgedAt
            throw new Error('目录已永久删除，已保存的结果仍可查看。')
          }
        }
        if (quarantinedWorktree && !await lstat(quarantinedWorktree).then(() => true, error => {
          if (error.code === 'ENOENT') return false
          throw error
        })) {
          const restored = await target.inspect()
          if (restored.cwd !== route.cwd || restored.worktreePath !== route.repoRoot) throw new Error('恢复目录与路线记录不一致。')
          await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: route.cleanupArchivedSessionIds})
          run = await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
            saved.cleanedAt = undefined; saved.quarantinePath = undefined; saved.purgeIntent = undefined; saved.cleanupArchivedSessionIds = undefined})
          route.cleanedAt = undefined; route.quarantinePath = undefined; item.quarantinePath = undefined
        }
        if (!route.quarantinePath) {
          const recovered = await target.findQuarantine()
          if (recovered) {
            run = await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
              saved.cleanedAt = saved.cleanedAt ?? now(); saved.quarantinePath = recovered.quarantinePath})
            route.cleanedAt = run.routes.find(candidate => candidate.id === route.id)!.cleanedAt
            route.quarantinePath = recovered.quarantinePath
            item.quarantinePath = recovered.quarantinePath
          }
        }
        const preview = await target.inspect(route.quarantinePath)
        Object.assign(item, {bytes: preview.bytes, files: preview.files, dirty: preview.dirty, fingerprint: preview.fingerprint})
        const purgePending = 'purgePending' in preview && preview.purgePending === true
        if (purgePending) item.purgePending = true
        if (preview.worktreePath !== (route.quarantinePath ? join(route.quarantinePath, basename(route.repoRoot!)) : route.repoRoot) ||
            relative(preview.worktreePath, preview.cwd) !== relative(route.repoRoot!, route.cwd!)) throw new Error('目录与路线记录不一致。')
        await assertManagedRouteUnused(preview.wrapperPath)
        if (route.cleanedAt) {
          item.sessions = await this.assertCleanupSafe(id, route.id, true, true)
          item.canRestore = !purgePending
          await this.assertCleanupSafe(id, route.id, true)
          const blocked = 'purgeBlockedReason' in preview && typeof preview.purgeBlockedReason === 'string' ? preview.purgeBlockedReason : undefined
          item.reason = blocked ?? (purgePending ? '永久删除尚未完成，只能继续删除；可从保存的结果另开。' : '已移入回收区，可恢复或永久删除。')
          item.canPurge = !blocked
        } else {
          item.sessions = await this.assertCleanupSafe(id, route.id)
          item.canRemove = true
        }
      } catch (error) { item.reason = message(error) }
      items.push(item)
    }
    return {items, fingerprint: createHash('sha256').update(JSON.stringify(items)).digest('hex')}
  }

  async cleanup(id: string, fingerprint: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const preview = await this.buildCleanupPreview(id)
      if (preview.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', '目录或任务状态已变化，请重新预览。')
      const eligible = preview.items.filter(item => item.canRemove)
      if (!eligible.length) throw new ComparisonError('bad-state', '没有可安全清理的未采用路线。')
      for (const item of eligible) {
        const run = await this.read(id); const route = run.routes.find(value => value.id === item.routeId)!
        const sessions = await this.assertCleanupSafe(id, route.id)
        if (!isDeepStrictEqual(sessions, item.sessions)) throw new ComparisonError('stale-preview', '子会话或归档状态已变化，请重新预览。')
        const archivedSessionIds = [...new Set([...(route.cleanupArchivedSessionIds ?? []), ...sessions.filter(session => !session.archived).map(session => session.sessionId)])]
        // Persist the inverse before changing native archive state, including recovery from an interrupted attempt.
        await this.mutate(id, value => {value.routes.find(candidate => candidate.id === route.id)!.cleanupArchivedSessionIds = archivedSessionIds})
        let moved = false
        try {
          await this.native.archiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id})
          const result = await this.cleanupTarget(run, route).recycle({expectedFingerprint: item.fingerprint!,
            beforeWrite: async () => {
              const final = await this.assertCleanupSafe(id, route.id, true)
              if (!isDeepStrictEqual(final.map(session => session.sessionId), sessions.map(session => session.sessionId))) {
                throw new ComparisonError('stale-preview', '子会话已变化，请重新预览。')
              }
            }})
          moved = true
          await this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === route.id)!;
            saved.cleanedAt = now(); saved.quarantinePath = result.quarantinePath})
        } catch (error) {
          if (!moved) {
            try {
              await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: archivedSessionIds})
              await this.mutate(id, value => {value.routes.find(candidate => candidate.id === route.id)!.cleanupArchivedSessionIds = undefined})
            } catch { /* Keep the inverse journal for a later recovery attempt. */ }
          }
          throw error
        }
      }
      return this.read(id)
    })
  }

  async restoreCleaned(id: string, routeId: string, fingerprint?: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id); const route = run.routes.find(value => value.id === routeId)
      if (!route?.quarantinePath || route.purgedAt) throw new ComparisonError('bad-state', '此路线不在回收区。')
      const target = this.cleanupTarget(run, route)
      const preview = await target.inspect(route.quarantinePath)
      if ('purgePending' in preview && preview.purgePending) throw new ComparisonError('bad-state', '永久删除已开始，无法恢复不完整目录。请继续删除或从保存的结果另开。')
      if (fingerprint && fingerprint !== preview.fingerprint) throw new ComparisonError('stale-preview', '回收区内容已变化，请重新预览。')
      await this.mutate(id, value => {value.routes.find(candidate => candidate.id === routeId)!.purgeIntent = undefined})
      await target.restore(route.quarantinePath, {expectedFingerprint: preview.fingerprint,
        beforeWrite: async () => {await this.assertCleanupSafe(id, route.id, true, true)}})
      await this.native.unarchiveCandidate({sessionId: route.sessionId, cwd: route.cwd!, runId: id, sessionIds: route.cleanupArchivedSessionIds})
      return this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === routeId)!;
        saved.cleanedAt = undefined; saved.quarantinePath = undefined; saved.purgeIntent = undefined; saved.cleanupArchivedSessionIds = undefined})
    })
  }

  async purgeCleaned(id: string, routeId: string, fingerprint: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const run = await this.read(id); const route = run.routes.find(value => value.id === routeId)
      if (!route?.quarantinePath || route.purgedAt) throw new ComparisonError('bad-state', '此路线不在回收区。')
      const target = this.cleanupTarget(run, route)
      const inspected = await target.inspect(route.quarantinePath)
      if ('purgeBlockedReason' in inspected && typeof inspected.purgeBlockedReason === 'string') {
        throw new ComparisonError('in-use', inspected.purgeBlockedReason)
      }
      if (route.purgeIntent?.quarantinePath === route.quarantinePath && route.purgeIntent.fingerprint !== inspected.fingerprint) {
        throw new ComparisonError('stale-preview', '永久删除记录与当前目录不一致，请重新核对。')
      }
      if (inspected.fingerprint !== fingerprint) throw new ComparisonError('stale-preview', '回收区内容已变化，请重新预览。')
      await this.mutate(id, value => {value.routes.find(candidate => candidate.id === routeId)!.purgeIntent = {
        quarantinePath: route.quarantinePath!, fingerprint, startedAt: now()}})
      await target.purge(route.quarantinePath, {expectedFingerprint: fingerprint,
        beforeWrite: async () => {await this.assertCleanupSafe(id, route.id, true)}})
      return this.mutate(id, value => {const saved = value.routes.find(candidate => candidate.id === routeId)!;
        saved.purgedAt = now(); saved.purgeIntent = undefined})
    })
  }

  async unselect(id: string) {
    return this.locked(id, async () => {
      let sessionId = ''
      await this.store.update(db => {
        const run = db.runs.find(r=>r.id===id)
        if (!run) throw new ComparisonError('not-found', '找不到这次对比。')
        const selection = run.selection
        const active = db.continuations[run.taskId]
        sessionId = active?.sessionId ?? (run.entry === 'standalone' ? '' : run.taskId)
        if (!selection) return
        const isActive = active?.runId === id && active.routeId === selection.routeId &&
          active.sessionId === selectedSession(run, selection)
        ;(run.selectionHistory ??= []).push({...selection, revokedAt: now()})
        run.selection = undefined; run.updatedAt = now()
        if (!isActive) return
        delete db.continuations[run.taskId]
        sessionId = run.entry === 'standalone' ? '' : run.taskId
        const visited = new Set([id + ':' + selectionKey(selection)])
        let previous = previousSelection(db.runs, run, selection)
        while (previous) {
          const key = previous.run.id + ':' + selectionKey(previous.selection)
          if (visited.has(key)) break
          visited.add(key)
          const priorSession = selectedSession(previous.run, previous.selection)
          const priorRoute = previous.run.routes.find(route => route.id === previous!.selection.routeId)
          const wasMainline=previous.selection.routeId==='mainline' && priorSession===previous.run.sourceSessionId
          const priorAttempt = priorRoute?.sessionId === priorSession ? priorRoute : priorRoute?.priorAttempts?.find(attempt => attempt.sessionId === priorSession)
          if (!previous.selection.revokedAt && priorSession && (wasMainline || priorRoute && !priorAttempt?.cleanedAt && ownsSession(priorRoute, priorSession))) {
            previous.run.selection = previous.selection
            previous.run.updatedAt = now()
            sessionId = priorSession
            db.continuations[run.taskId] = {sessionId, runId: previous.run.id, routeId: wasMainline?'mainline':priorRoute!.id}
            break
          }
          previous = previousSelection(db.runs, previous.run, previous.selection)
        }
      })
      await this.restoreContinuationPermissions()
      return {run:await this.read(id),sessionId}
    })
  }

  private findResult(route: ComparisonRoute, resultId: string) {
    const attempts = route.priorAttempts ?? []
    for (const attempt of [route, ...[...attempts].reverse()]) {
      const versions = [attempt.result, attempt.restoredResult, ...(attempt.dispatches ?? []).map(dispatch => dispatch.result)]
      const result = versions.find(candidate => candidate?.id === resultId)
      if (result) return {result, sessionId: attempt.sessionId, cwd: attempt.cwd, attempt}
    }
    throw new ComparisonError('not-found', '无法找到此结果，请打开对应历史会话。')
  }

  async restore(id: string, routeId: string, resultId: string, createWorktree = false): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      const parent = await this.read(id); const route = parent.routes.find(c=>c.id===routeId)
      if (!route) throw new ComparisonError('not-found', '找不到路线。')
      const {result, sessionId, cwd, attempt} = this.findResult(route, resultId)
      if (result.endSeq === undefined || !cwd || (!createWorktree && !result.snapshot)) {
        throw new ComparisonError('unavailable', '此结果没有完整代码快照与历史位置，不能精确恢复。')
      }
      if (createWorktree) {
        this.requireActiveRun(parent)
        if (parent.entry !== 'standalone' || parent.mode !== 'plan' || result.status !== 'completed' || attempt.cleanedAt ||
          cwd !== parent.sourceCwd || routeBaseline(parent, attempt)) {
          throw new ComparisonError('bad-state', '请选择独立只读窗口中已完成的方案。')
        }
        const existing = (await this.store.read()).runs.find(run => run.parentRunId === id &&
          run.restoration?.createWorktree && run.restoration.resultId === resultId && !run.dismissedAt && run.phase !== 'cancelled')
        if (existing) return existing
        if (!await gitWorktreeRoot(cwd).catch(() => undefined)) {
          throw new ComparisonError('unavailable', '新建独立工作树需要 Git 项目。')
        }
      }
      const events = await this.native.readEvents(sessionId)
      validateBoundary(events,result.endSeq)
      const boundary = result.endSeq
      if (createWorktree && (events[boundary]?.type !== 'turn/end' || events[boundary].data.reason?.kind !== 'completed')) {
        throw new ComparisonError('bad-state', '请等待方案轮次完成后再新建工作树。')
      }
      const modelEvent = [...events].reverse().find(event => event.seq <= boundary &&
        (event.type === 'model/selection' || event.type === 'request/header'))
      const selection = modelEvent?.type === 'request/header' ? modelEvent.data.header?.config : modelEvent?.data
      const model = selection && typeof selection.provider === 'string' && selection.provider &&
        typeof selection.model === 'string' && selection.model ? {provider: selection.provider, model: selection.model,
          ...(typeof selection.reasoningEffort === 'string' ? {reasoningEffort: selection.reasoningEffort} : {})}
        : route.model ?? (await this.native.observe(sessionId)).model
      if (!model) throw new ComparisonError('model-required', '此历史结果缺少可恢复的模型，请在原会话选择模型后重试。')
      const runId = randomUUID(); const childId = randomUUID()
      const snapshot = createWorktree ? await captureComparisonSnapshot(cwd, {id: `worktree-${runId}`}) : result.snapshot as ComparisonSnapshot
      const restoredResult: ComparisonResult = {...result, id: randomUUID(), snapshot, snapshotId: snapshot.id,
        note: createWorktree ? '已带入原方案对话。工作树基于新建时的项目文件快照。' : '已恢复所选版本的会话与代码。'}
      const restored: ComparisonRun = {id:runId,entry:parent.entry,taskId:parent.taskId,sourceSessionId:sessionId,sourceCwd:cwd,
        sourceAtSeq:result.endSeq,createdAt:now(),updatedAt:now(),trigger:'manual',phase:'preparing',
        question:`从历史结果继续：${parent.question}`,mode:parent.mode,testCommand:parent.testCommand,attachments:[],includeUntracked:[],
        snapshot,snapshotId:snapshot.id,baseCommit:snapshot.baseCommit,parentRunId:id,
        restoration:{resultId:result.id,...(createWorktree ? {createWorktree:true} : {})},
        worktree:parent.worktree,stopOthersOnSelect:parent.stopOthersOnSelect,
        collapseUnselected:parent.collapseUnselected,remindWorktreeCleanup:parent.remindWorktreeCleanup,
        routes:[{id:childId,title:`${route.title} · 恢复`,model,instruction:route.instruction,
          sessionId:`session-comparison-${childId}-1`,phase:'preparing',attempt:1,dispatches:[],restoredResult}]}
      return this.locked(runId, async () => {
        await this.store.update(db=>{db.runs.push(restored)})
        return this.prepareRestoration(runId)
      })
    })
  }

  private async prepareRestoration(runId: string): Promise<ComparisonRun> {
    const run = await this.read(runId)
    if (!run.restoration || run.phase !== 'preparing') return run
    const route = run.routes[0]
    try {
      if (!run.snapshot || run.sourceAtSeq === undefined || !route.restoredResult) {
        throw new Error('历史结果恢复记录缺少必要信息。')
      }
      const tree = await materializeComparisonSnapshot(run.snapshot as ComparisonSnapshot, `${route.id}-${route.attempt}`,
        run.worktree ? {preferences: run.worktree, windowTitle: route.title, createdAt: run.createdAt,
          projectRoot: await this.originalProjectRoot(run)} : undefined)
      await this.native.createCandidate({sessionId:route.sessionId,sourceSessionId:run.sourceSessionId,
        atSeq:run.sourceAtSeq,cwd:tree.cwd,repoRoot:tree.repoRoot,model:route.model,mode:run.mode,title:route.title,runId,
        instruction:route.instruction,testCommand:run.testCommand,restoredPlan:run.restoration.createWorktree})
      return this.store.update(db => {
        const saved = db.runs.find(run => run.id === runId)!
        Object.assign(saved.routes[0], {cwd:tree.cwd,repoRoot:tree.repoRoot,branch:tree.branch,
          phase:'completed',result:route.restoredResult,error:undefined})
        saved.phase = 'ready'; saved.error = undefined; saved.updatedAt = now()
        if (saved.restoration?.createWorktree) recordRouteSelection(db, saved, saved.routes[0], route.restoredResult!.id, false)
        return structuredClone(saved)
      })
    } catch (error) {
      return this.mutate(runId, saved => {
        saved.phase = 'needs_attention'; saved.error = message(error)
        saved.routes[0].phase = 'failed'; saved.routes[0].error = saved.error
      })
    }
  }

  private async applicationContext(id: string, routeId: string, resultId: string, toMainline: boolean) {
    const run = await this.read(id); const route = run.routes.find(c=>c.id===routeId)
    let targetSessionId = run.sourceSessionId
    const targetName = run.entry === 'standalone' ? '窗口 1' : '主线'
    if (toMainline) {
      this.requireActiveRun(run)
      if (run.entry === 'standalone') {
        const target = run.routes[0]
        if (!run.nativeWorkbench || !target?.sessionId || target.cwd !== run.sourceCwd || target.cleanedAt || target.id === routeId) {
          throw new ComparisonError('bad-state', '窗口 1 需要使用原项目目录才能接收其他窗口的改动。')
        }
        targetSessionId = target.sessionId
      } else if (!route || !run.mainline || isNativeMainline(run, route)) {
        throw new ComparisonError('bad-state', '此对比没有可用的主线或外援结果。')
      }
    } else if (!route || run.selection?.routeId !== routeId || run.selection.resultId !== resultId) {
      throw new ComparisonError('bad-state', '请先采用要应用的这个结果版本。')
    }
    if (!route) throw new ComparisonError('not-found', '找不到结果窗口。')
    const {result, attempt} = this.findResult(route,resultId)
    if (attempt.cleanedAt) throw new ComparisonError('bad-state', '结果的工作树已回收，请先恢复目录。')
    const baseline = routeBaseline(run, attempt)
    if (!baseline || !result.snapshot || result.sharedTurn) throw new ComparisonError('unavailable','此结果没有可独立应用的完整代码快照。')
    return {run,result,baseline,targetSessionId,targetName}
  }

  private mergeContext(run: ComparisonRun) {
    const route = run.routes.find(route => route.id === run.selection?.routeId)
    if (!run.mergeTarget || !route?.cwd || route.cleanedAt || run.selection?.sessionId !== route.sessionId) {
      throw new ComparisonError('bad-state', '请先采用一个可用的窗口。')
    }
    return {route, source: {cwd: route.cwd, branch: route.branch}, target: run.mergeTarget}
  }

  private async mergeActivity(route: ComparisonRoute, targetCwd: string) {
    const source = await this.native.observe(route.sessionId)
    if (source.cwd !== route.cwd) {
      return {status: 'source-unavailable' as const, reason: '所选窗口的工作目录已变化。', blockingSessionId: route.sessionId}
    }
    if (sourceBusy(source) || source.childrenKnown !== true) {
      return {status: 'source-busy' as const, reason: '所选窗口或子任务仍在运行，或状态暂未确认。', blockingSessionId: route.sessionId}
    }
    const refs = await this.native.readSessionReferences(targetCwd)
    for (const {sessionId, archived} of refs) {
      if (archived || sessionId === route.sessionId) continue
      const observation = await this.native.observe(sessionId)
      if (sourceBusy(observation) || observation.childrenKnown !== true) {
        return {status: 'target-busy' as const, reason: '目标目录仍有运行中或待确认的任务。', blockingSessionId: sessionId}
      }
    }
  }

  private mergeFingerprint(run: ComparisonRun, gitFingerprint: string): string {
    return createHash('sha256').update(JSON.stringify([run.id, selectionKey(run.selection!), gitFingerprint])).digest('hex')
  }

  private async refreshMerges(id: string): Promise<void> {
    const run = await this.read(id)
    const latest = new Map<string, ComparisonMergeRecord>()
    for (const record of run.merges ?? []) latest.set(record.target.cwd, record)
    for (const record of latest.values()) {
      const current = await inspectSnapshotSource(record.target.cwd, {includeUntracked: 'all'}).catch(() => undefined)
      const branch = await gitWorktreeBranch(record.target.cwd).catch(() => undefined)
      const identity = await readComparisonRepositoryIdentity(record.target.cwd).catch(() => undefined)
      const sameVersion = Boolean(current && current.head === record.target.head && branch === record.target.branch &&
        identity === run.mergeTarget?.repositoryIdentity && !current.dirty &&
        current.contentFingerprint === record.verification?.version?.contentFingerprint)
      const updated = structuredClone(record)
      updated.targetChanged = !sameVersion
      if (record.status !== 'applied' && sameVersion) {
        const observed = record.targetSessionId ? await this.native.observe(record.targetSessionId).catch(() => undefined) : undefined
        updated.status = 'applied'
        updated.appliedAt = now()
        if (updated.verification) updated.verification = {...updated.verification, status: 'pending', evidence: undefined,
          endSeq: undefined, verifiedAt: undefined, sourceAtSeq: observed ? lastSourceEvent(observed) ?? -1 : -1}
        if (!observed) updated.targetSessionId = undefined
      }
      if (updated.status === 'applied' && sameVersion && updated.verification) {
        const references = record.targetSessionId ? [{sessionId: record.targetSessionId, archived: false}]
          : await this.native.readSessionReferences(record.target.cwd).catch(() => [])
        for (const ref of references) {
          if (ref.archived || ref.sessionId === run.routes.find(route => route.id === record.routeId)?.sessionId) continue
          const source = await this.native.observe(ref.sessionId).catch(() => undefined)
          if (!source || !within(record.target.cwd, source.cwd) || sourceBusy(source) || source.childrenKnown !== true) continue
          const events = await this.native.readOwnEvents(ref.sessionId).catch(() => [])
          const boundary = updated.targetSessionId ? Math.max(updated.verification.sourceAtSeq, updated.verification.endSeq ?? -1) : -1
          // A newly discovered target conversation must contain evidence after the actual merge.
          const eligible = updated.targetSessionId ? events : events.filter(event => event.time >= Date.parse(updated.appliedAt ?? record.startedAt))
          const {execution, endSeq} = mainlineReply(eligible, {sessionId: ref.sessionId, initialCwd: source.cwd,
            testCommand: updated.verification.command})
          const test = execution?.tests.filter(test => test.provenance?.standalone &&
            test.provenance.sessionId === ref.sessionId && test.provenance.cwd === source.cwd &&
            (test.provenance.callSeq ?? -1) > boundary && ['passed', 'failed'].includes(verifiedTestStatus(test)) &&
            (!updated.verification!.command || test.command.trim() === updated.verification!.command.trim())).at(-1)
          if (!test) continue
          const after = await this.native.observe(ref.sessionId).catch(() => undefined)
          const version = await inspectSnapshotSource(record.target.cwd, {includeUntracked: 'all'}).catch(() => undefined)
          if (!after || sourceBusy(after) || after.childrenKnown !== true || lastSourceEvent(after) !== lastSourceEvent(source) ||
            after.cwd !== source.cwd || !version || version.dirty || version.head !== current!.head ||
            version.contentFingerprint !== current!.contentFingerprint) continue
          updated.targetSessionId = ref.sessionId
          updated.verification = {...updated.verification, command: test.command,
            status: verifiedTestStatus(test) === 'passed' ? 'passed' : 'failed', evidence: test,
            endSeq: endSeq ?? test.provenance?.resultSeq ?? test.provenance?.callSeq, verifiedAt: now(), note: undefined}
          break
        }
      }
      if (!isDeepStrictEqual(record, updated)) await this.mutate(id, saved => {
        const index = saved.merges?.findIndex(item => item.id === record.id) ?? -1
        if (index >= 0) saved.merges![index] = updated
      })
    }
  }

  private async mergeHandoff(run: ComparisonRun, route: ComparisonRoute, preview: WorkbenchMergePreview) {
    const targetRoute = run.routes.find(candidate => candidate.id !== route.id && !candidate.cleanedAt &&
      (candidate.repoRoot ?? candidate.cwd) === preview.target.cwd)
    const targetSession = targetRoute?.sessionId ?? (run.entry === 'task' && run.mergeTarget?.cwd === preview.target.cwd ? run.sourceSessionId : undefined)
    const observed = targetSession ? await this.native.observe(targetSession).catch(() => undefined) : undefined
    const targetSessionId = observed?.cwd && observed.sessionId === targetSession && !this.host.archivedSessionIds?.().includes(observed.sessionId) &&
      within(preview.target.cwd, observed.cwd) ? targetSession : null
    const snapshot = route.result?.snapshot as ComparisonSnapshot | undefined
    const tests = (route.result?.tests ?? []).filter(test => test.provenance?.sessionId === route.sessionId && test.provenance.cwd === route.cwd &&
      ['passed', 'failed'].includes(verifiedTestStatus(test)))
    const state = tests.length && snapshot && route.cwd && preview.source.head && preview.status !== 'source-dirty'
      ? await inspectSnapshotSource(route.cwd, {includeUntracked: 'all'}).catch(() => undefined) : undefined
    const verified = state && !state.dirty && state.head === preview.source.head && state.contentFingerprint === snapshot?.contentFingerprint ? tests : []
    const testStatus = verified.some(test => test.status === 'failed') ? 'failed' as const : verified.length ? 'passed' as const : 'unverified' as const
    return {targetSessionId, testStatus, testCommand: run.testCommand || verified.find(test => test.status === 'passed')?.command || verified[0]?.command}
  }

  async previewMerge(id: string, targetBranch?: string) {
    return this.locked(id, async () => {
      await this.refresh(id)
      const run = await this.read(id)
      this.requireActiveRun(run)
      const {route, source, target} = this.mergeContext(run)
      const preview = await previewWorkbenchMerge(source, target, targetBranch)
      const handoff = await this.mergeHandoff(run, route, preview)
      if (preview.canApply) {
        try {
          const activity = await this.mergeActivity(route, preview.target.cwd)
          if (activity) return {...preview, ...handoff, ...activity, canApply: false, fingerprint: ''}
        } catch (error) {
          return {...preview, ...handoff, status: 'target-unavailable' as const, canApply: false, fingerprint: '', reason: message(error)}
        }
      }
    return {...preview, fingerprint: preview.fingerprint && this.mergeFingerprint(run, preview.fingerprint),
        ...handoff, merge: [...run.merges ?? []].reverse().find(record => record.target.cwd === preview.target.cwd && record.source.head === preview.source.head)}
    })
  }

  async applyMerge(id: string, fingerprint: string, targetBranch?: string) {
    return this.locked(id, async () => {
      await this.refreshMerges(id)
      const run = await this.read(id)
      this.requireActiveRun(run)
      const {route, source, target} = this.mergeContext(run)
      const preview = await previewWorkbenchMerge(source, target, targetBranch)
      const matches = [...run.merges ?? []].reverse().filter(record => record.fingerprint === fingerprint && record.target.cwd === preview.target.cwd)
      const existing = matches.find(record => record.status === 'applied') ?? matches[0]
      if (existing?.status === 'applied' && existing.decisionId === selectionKey(run.selection!) &&
        existing.source.head === preview.source.head && preview.status === 'already-merged') {
        return {...preview, ...await this.mergeHandoff(run, route, preview), applied: true, merge: existing}
      }
      if (!preview.canApply || this.mergeFingerprint(run, preview.fingerprint) !== fingerprint) {
        throw new ComparisonError('stale-preview', '分支或目录状态已变化，请重新预览合入。')
      }
      const handoff = await this.mergeHandoff(run, route, preview)
      const observed = handoff.targetSessionId ? await this.native.observe(handoff.targetSessionId) : undefined
      const sourceVersion = await inspectSnapshotSource(source.cwd, {includeUntracked: 'all'})
      const record: ComparisonMergeRecord = {id: randomUUID(), routeId: route.id, resultId: route.result?.id,
        decisionId: selectionKey(run.selection!), fingerprint, source: {...preview.source, head: preview.source.head!},
        target: {...preview.target, head: preview.source.head!}, targetSessionId: handoff.targetSessionId ?? undefined,
        startedAt: now(), status: 'applying', verification: {status: 'pending', command: handoff.testCommand,
          sourceAtSeq: observed ? lastSourceEvent(observed) ?? -1 : -1,
          version: {head: preview.source.head!, contentFingerprint: sourceVersion.contentFingerprint}}}
      await this.mutate(id, saved => { (saved.merges ??= []).push(record) })
      let result: Awaited<ReturnType<typeof applyWorkbenchMerge>>
      try {
        result = await applyWorkbenchMerge(source, target, preview.fingerprint, targetBranch,
          async checked => {
            const activity = await this.mergeActivity(route, checked.target.cwd)
            if (activity) throw new ComparisonError('stale-preview', activity.reason)
          })
      } catch (error) {
        await this.mutate(id, saved => { saved.merges!.find(item => item.id === record.id)!.status = 'uncertain' })
        throw error
      }
      const afterMerge = result.applied && handoff.targetSessionId
        ? await this.native.observe(handoff.targetSessionId).catch(() => undefined) : undefined
      await this.mutate(id, saved => {
        const savedRecord = saved.merges!.find(item => item.id === record.id)!
        savedRecord.status = result.applied ? 'applied' : 'uncertain'
        if (result.applied) {
          savedRecord.appliedAt = now()
          savedRecord.verification!.sourceAtSeq = afterMerge ? lastSourceEvent(afterMerge) ?? -1 : -1
          if (!afterMerge) savedRecord.targetSessionId = undefined
        }
      })
      await this.refreshMerges(id)
      return {...result, ...handoff, merge: (await this.read(id)).merges!.find(item => item.id === record.id),
        ...(result.applied ? {status: 'already-merged' as const, canApply: false, fingerprint: ''} : {})}
    })
  }

  private async finishMainlineApplication(run: ComparisonRun, intent: ComparisonApplicationIntent,
    result: ComparisonResult, recovered = false): Promise<boolean> {
    const targetSessionId = intent.targetSessionId ?? run.sourceSessionId
    const source = await this.native.observe(targetSessionId).catch(() => undefined)
    const sameDirectory = source?.cwd === run.sourceCwd
    const sourceAtSeq = Math.max(intent.sourceAtSeq, (source && lastSourceEvent(source)) ?? -1)
    const snapshot = sameDirectory && source && !sourceBusy(source) && source.childrenKnown === true
      ? await inspectSnapshotSource(run.sourceCwd, {includeUntracked: 'all'}).catch(() => undefined) : undefined
    const testCommand = run.testCommand || result.tests.find(test => test.provenance?.standalone &&
      (test.status === 'passed' || test.status === 'failed'))?.command
    const verification: ComparisonMainlineVerification = {status: 'pending', command: testCommand, sourceAtSeq,
      version: snapshot && {head: snapshot.head, contentFingerprint: snapshot.contentFingerprint},
      note: !snapshot ? '暂时无法确认应用后的目标代码版本。' : undefined}
    const continued = await this.recordMainlineSelection(run, {intent, continueMainline: sameDirectory,
      result: {routeId: intent.routeId, resultId: intent.resultId, targetSessionId, appliedAt: now(), verification}})
    if (continued) {
      await this.restoreContinuationPermissions()
      if (!recovered && (run.stopOthersOnSelect ?? (await this.settings()).stopOthersOnSelect)) await this.cancelOthers(run.id, intent.routeId)
    }
    return continued
  }

  private async reconcileMainlineApplication(run: ComparisonRun, recheck = false): Promise<void> {
    const intent = run.applicationIntent
    if (!intent || (intent.uncertain && !recheck)) return
    const route = run.routes.find(candidate => candidate.id === intent.routeId)
    const stored = route && this.findResult(route, intent.resultId)
    const baseline = stored && routeBaseline(run, stored.attempt)
    const status = baseline && stored.result.snapshot ? await checkComparisonApplication(baseline,
      stored.result.snapshot as ComparisonSnapshot, run.sourceCwd, intent.gitFingerprint) : 'uncertain'
    if (status === 'applied' && stored) {
      await this.finishMainlineApplication(run, intent, stored.result, true)
    } else {
      await this.mutate(run.id, saved => {
        if (status === 'unchanged') saved.applicationIntent = undefined
        else if (saved.applicationIntent) saved.applicationIntent.uncertain = true
      })
    }
  }

  async recheckApplication(id: string): Promise<ComparisonRun> {
    return this.locked(id, async () => {
      await this.reconcileMainlineApplication(await this.read(id), true)
      return this.read(id)
    })
  }

  async previewApplication(id: string, routeId: string, resultId: string, toMainline = false) {
    const {run,result,baseline,targetSessionId,targetName}=await this.applicationContext(id,routeId,resultId,toMainline)
    const preview=await previewComparisonApplication(baseline,result.snapshot as ComparisonSnapshot,run.sourceCwd)
    const [source, targetBranch] = await Promise.all([this.native.observe(targetSessionId),
      gitWorktreeBranch(run.sourceCwd).catch(() => undefined)])
    const reason = run.applicationIntent ? '上次应用的写入结果待核对，请先检查目标文件。'
      : source.cwd !== run.sourceCwd ? `${targetName}的目录已变化，请重新核对目标。`
      : source.childrenKnown !== true ? `${targetName}的子任务状态未确认，暂不能应用代码。`
      : sourceBusy(source) ? `${targetName}或子任务仍在执行或排队，暂不能应用代码。` : undefined
    const fingerprint = toMainline ? applicationTargetFingerprint(preview.fingerprint, targetSessionId) : preview.fingerprint
    return {...preview, fingerprint, targetCwd: run.sourceCwd, targetBranch, targetSessionId,
      ...(reason ? {canApply: false, reason} : {})}
  }
  async applyApplication(id: string, routeId: string, resultId: string, fingerprint: string, toMainline = false) {
    return this.locked(id,async()=>{
      if (toMainline) await this.reconcileMainlineApplication(await this.read(id))
      const {run,result,baseline,targetSessionId,targetName}=await this.applicationContext(id,routeId,resultId,toMainline)
      if (run.applicationIntent) throw new ComparisonError('bad-state', '请先核对上次应用的写入结果。')
      const assertSourceIdle=async()=>{
        const source=await this.native.observe(targetSessionId)
        if(sourceBusy(source) || source.childrenKnown!==true) throw new ComparisonError('busy',`${targetName}或子任务仍在执行、排队或状态未确认，暂不能应用代码。`)
        if(source.cwd!==run.sourceCwd) throw new ComparisonError('bad-state',`${targetName}的目录已变化，请重新核对目标。`)
        return source
      }
      const operation: {intent?: ComparisonApplicationIntent} = {}
      await assertSourceIdle()
      const applied = {...await applyComparisonApplication(baseline, result.snapshot as ComparisonSnapshot,
        run.sourceCwd, fingerprint, async gitFingerprint => {
          const source = await assertSourceIdle()
          if (!toMainline) return
          await this.store.update(db => {
            const saved = db.runs.find(item => item.id === id)!
            operation.intent = {routeId, resultId, targetSessionId, gitFingerprint, startedAt: now(),
              sourceAtSeq: lastSourceEvent(source) ?? -1, previousContinuation: continuationCheckpoint(db, run.taskId)}
            saved.applicationIntent = operation.intent
          })
          const confirmed = await assertSourceIdle()
          if (lastSourceEvent(confirmed) !== lastSourceEvent(source)) {
            throw new ComparisonError('busy', `写入前${targetName}会话发生变化，请重新预览。`)
          }
        }, toMainline ? gitFingerprint => applicationTargetFingerprint(gitFingerprint, targetSessionId) : undefined),
        targetCwd: run.sourceCwd}
      if (!operation.intent) return applied
      if (!applied.applied) {
        await this.reconcileMainlineApplication(await this.read(id))
        const saved = await this.read(id)
        if (saved.appliedResult?.routeId === routeId && saved.appliedResult.resultId === resultId && !saved.applicationIntent) {
          return {...applied, applied: true, run: saved, sessionId: targetSessionId}
        }
        return {...applied, run: saved}
      }
      try {
        const continued = await this.finishMainlineApplication(run, operation.intent, result)
        return {...applied, run: await this.read(id), sessionId: targetSessionId,
          warning: continued ? undefined : `文件已应用。${targetName}位置已变化，请核对继续入口。`}
      } catch (error) {
        return {...applied, sessionId: targetSessionId,
          warning: `文件已应用。更新继续状态或待发队列时遇到问题：${message(error)}`}
      }
    })
  }

  private async restoreContinuationPermissions(): Promise<void> {
    const db = await this.store.read()
    const current = new Set<string>()
    for (const continuation of Object.values(db.continuations)) {
      const run = db.runs.find(r => r.id === continuation.runId)
      if (!run?.selection || run.selection.routeId !== continuation.routeId ||
          selectedSession(run, run.selection) !== continuation.sessionId) continue
      current.add(continuation.sessionId)
      this.native.allowComparisonSource?.(continuation.sessionId, true, Date.parse(run.selection.selectedAt),
        run.routes.find(route => route.id === continuation.routeId)?.implementationEnabled === true)
    }
    for (const previous of this.allowedSources) if (!current.has(previous)) this.native.allowComparisonSource?.(previous, false)
    this.allowedSources = current
  }

  tick(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.tickWork) return this.tickWork
    const work = this.runTick()
    this.tickWork = work
    const settled = () => { if (this.tickWork === work) this.tickWork = undefined }
    void work.then(settled, settled)
    return work
  }

  private async runTick(): Promise<void> {
    await this.restoreContinuationPermissions()
    const db = await this.store.read()
    for (const run of db.runs) {
      if (this.disposed) break
      if (run.phase === 'cancelled') continue
      if (run.applicationIntent && !run.applicationIntent.uncertain) {
        await this.locked(run.id, async () => this.reconcileMainlineApplication(await this.read(run.id))).catch(() => undefined)
      }
      if (['waiting_source','preparing'].includes(run.phase) && !run.gitSetupRequired) {
        await this.locked(run.id, () => this.advance(run.id)).catch(e=>this.fail(run.id,e))
      }
      else if (run.mainline?.phase==='running' || run.mainline?.phase==='queued' || db.continuations[run.taskId]?.runId === run.id ||
        run.routes.some(c=>c.dispatches.some(d=>!d.result && unfinished.has(d.phase)))) {
        await this.locked(run.id,()=>this.refresh(run.id)).catch(()=>undefined)
      }
    }
  }
}

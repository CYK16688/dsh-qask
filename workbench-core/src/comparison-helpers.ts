/** Pure, stateless helpers for the comparison workflow: message/dispatch recognition, source
 * observation and selection keys. Extracted from comparison.ts so that service stays focused on
 * stateful orchestration. No store/host side effects. */
import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import type { ComparisonNativeEvent, ComparisonNativeObservation } from './host.js'
import { contentText, broadcastMessageMatches, readBroadcastProgress, type TestEvidenceOptions } from './broadcast-results.js'
import { hasWorkbenchCleanupRecovery, hasWorkbenchConversation, isNativeMainline } from './comparison-types.js'
import type { ComparisonDispatch, ComparisonRun, ComparisonRoute, ComparisonSelection, WorkbenchGroup, WorkbenchMember } from './comparison-types.js'
import type { ComparisonDatabase } from './comparison-store.js'
import type { ComparisonApplicationIntent } from './comparison-types.js'

export type HistoricalSelection = ComparisonSelection & { revokedAt?: string }

export class ComparisonError extends Error {
  constructor(readonly code: string, text: string, readonly status = 400) { super(text) }
}

const now = () => new Date().toISOString()

export function ownsSession(route: ComparisonRoute, sessionId: string): boolean {
  return route.sessionId === sessionId || Boolean(route.priorAttempts?.some(attempt => attempt.sessionId === sessionId))
}

export function isWorkbenchRouteSession(route: ComparisonRoute, sessionId: string): boolean {
  const prefix = `session-comparison-${route.id}-`
  return sessionId.startsWith(prefix) && /^[1-9]\d*$/.test(sessionId.slice(prefix.length))
}

export function workbenchUserMessage(event: ComparisonNativeEvent) {
  if (event.type !== 'user/message' || (event.surfaceOp && event.surfaceOp !== 'append')) return
  const user = event.data.message ?? event.data
  if (user.source?.kind !== 'user' || !Array.isArray(user.content)) return
  if (contentText(user.content)?.trim() || user.content.some(block => block?.type === 'image' || block?.type === 'file')) {
    return user
  }
}

export function isWorkbenchMessage(run: ComparisonRun, route: Pick<ComparisonRoute, 'sessionId' | 'dispatches'>,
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

export function workbenchTitleLine(value: unknown): string {
  if (typeof value !== 'string') return ''
  const line = value.trim().split(/[\r\n]/, 1)[0].replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return Array.from(line).slice(0, 80).join('')
}

export function sourceWorkbenchTitle(events: readonly ComparisonNativeEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.type === 'session/title') return workbenchTitleLine(event.data.title) || undefined
  }
}

export function workbenchMembers(run: ComparisonRun, archived: ReadonlySet<string>): WorkbenchMember[] {
  const members = new Map<string, WorkbenchMember>()
  const append = (member: WorkbenchMember) => {
    const {sessionId} = member
    if (members.has(sessionId)) return
    members.set(sessionId, {...member,
      ...(archived.has(sessionId) ? {archived: true} : {}),
      ...(run.workbenchStandaloneSessionIds?.includes(sessionId) ? {showSeparately: true} : {})})
  }
  if (run.entry !== 'standalone' && run.mainline) {
    append({sessionId: run.mainline.sessionId, title: '主线', generatedTitle: true,
      ...(run.mainline.phase === 'unavailable' ? {unavailable: true} : {})})
  }
  for (const [index, route] of run.routes.entries()) {
    if (route.detachedAt || (run.nativeWorkbench && route.cleanedAt)) continue
    const created = route.sessionId !== run.sourceSessionId && isWorkbenchRouteSession(route, route.sessionId)
    const title = workbenchTitleLine(route.title)
    const generatedTitle = title ? route.generatedTitle : true
    append({sessionId: route.sessionId, title: title || `窗口 ${index + 1}`,
      ...(generatedTitle ? {generatedTitle} : {}),
      ...(!route.cwd || route.cleanedAt || route.purgedAt ? {unavailable: true} : {}),
      ...(created ? {createdByWorkbench: true} : {})})
  }
  return [...members.values()]
}

export function workbenchGroup(run: ComparisonRun, members: WorkbenchMember[],
  {sourceTitle, workspaceId, pendingPreparation, canForget}: {
    sourceTitle?: string; workspaceId?: string; pendingPreparation?: true; canForget?: boolean
  } = {}): WorkbenchGroup {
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
    title = workbenchTitleLine(earliest?.question)
  }
  return {id: run.id, entry, nativeWorkbench: run.nativeWorkbench, sourceSessionId: run.sourceSessionId, sourceCwd: run.sourceCwd,
    ...(workspaceId ? {workspaceId} : {}),
    layout: run.layout, createdAt: run.createdAt, updatedAt: run.updatedAt || run.createdAt, phase: run.phase,
    dismissedAt: run.dismissedAt, selectedRouteId: run.selection?.routeId, canForget,
    ...(run.archivedAt ? {archivedAt: run.archivedAt} : {}),
    ...(run.workbenchDeletion ? {deletionPending: true} : {}),
    ...(pendingPreparation ? {pendingPreparation} : {hasConversation: true}),
    ...(title ? {title} : {title: `${members.length} 窗口工作台`, generatedTitle: true}), members}
}

export function forgetRunBlocker(run: ComparisonRun, db: ComparisonDatabase, dissolve = false): string | undefined {
  if (run.workbenchDeletion) return '组合会话正在删除。'
  if (hasWorkbenchCleanupRecovery(run)) {
    if (!dissolve) return '请先打开「清理工作树」，恢复回收区的目录或确认永久删除。'
    const unsettled = run.routes.some(route => !route.purgedAt &&
      ((!route.quarantinePath && (route.cleanedAt || route.cleanupArchivedSessionIds?.length)) || route.purgeIntent || route.directDeleteIntent)) ||
      run.retainedWorktrees?.some(old => !old.purgedAt &&
        ((!old.quarantinePath && old.cleanupArchivedSessionIds?.length) || old.recyclePending || old.purgeIntent || old.directDeleteIntent))
    if (unsettled) return '工作树操作尚未完成，请先打开「清理工作树」核对。'
  }
  if (!run.dismissedAt && run.phase !== 'ready' && run.phase !== 'cancelled') {
    return dissolve ? '请等待工作台结束，或先点「结束本次对比」再解散。' : '只能删除已结束的工作台。可先点「结束本次对比」。'
  }
  if (run.selection || run.applicationIntent || run.appliedResult) return '工作台包含已采纳或待确认的结果，请先处理采纳记录。'
  if (Object.values(db.continuations).some(entry => entry.runId === run.id) || db.runs.some(other =>
    other.id !== run.id && (other.parentRunId === run.id || other.applicationIntent?.previousContinuation?.runId === run.id ||
      other.selection?.priorDecision?.runId === run.id || other.selectionHistory?.some(item => item.priorDecision?.runId === run.id)))) {
    return '这次工作台仍被后续会话或恢复记录引用。'
  }
  if ((run.taskAdoption && (!run.taskAdoption.confirmedAt || (run.taskAdoption.cleanup && !run.taskAdoption.cleanup.completedAt))) ||
      (dissolve && (run.workbenchArchiveRollback?.length || run.integrationIntents?.length)) ||
      run.merges?.some(merge => merge.status !== 'applied') || run.routes.some(route =>
      route.pendingWorkspace || route.workspaceTransition || route.purgeIntent || route.directDeleteIntent || route.implementationPreparation)) {
    return '工作台还有需要核对的采纳、合入或工作区操作。'
  }
}

export function activeSourceWorkbench(run: ComparisonRun, sourceSessionId: string): boolean {
  return run.entry === 'task' && run.nativeWorkbench === true && run.sourceSessionId === sourceSessionId &&
    !run.restoration && !run.dismissedAt && !run.archivedAt && !run.workbenchDeletion && run.phase !== 'cancelled' &&
    run.routes.some(route => isNativeMainline(run, route) && !route.cleanedAt && route.phase !== 'cancelled')
}

export function waitingForWorkbenchPreparation(run: ComparisonRun): boolean {
  return run.phase === 'waiting_layout' || run.phase === 'waiting_source' || run.phase === 'preparing' || run.phase === 'needs_attention' ||
    (run.trigger === 'tool' && Boolean(run.question) && !hasWorkbenchConversation(run))
}

export async function workbenchWorkspaceId(cwd: string, projects: ReadonlyMap<string, string>,
  canonicalPath = (path: string) => realpath(path).catch(() => undefined)): Promise<string | undefined> {
  const exact = projects.get(cwd)
  if (exact || !projects.size || !isAbsolute(cwd)) return exact
  const canonical = await canonicalPath(cwd)
  if (!canonical) return
  // The host registry already stores canonical project paths. Walk directory
  // components so a sibling with a shared path prefix cannot match.
  for (let directory = canonical; ; directory = dirname(directory)) {
    const id = projects.get(directory)
    if (id || directory === dirname(directory)) return id
  }
}

export function selectionKey(selection: ComparisonSelection): string {
  return selection.decisionId ?? selection.selectedAt
}

export function continuationCheckpoint(db: ComparisonDatabase, taskId: string): ComparisonApplicationIntent['previousContinuation'] {
  const active = db.continuations[taskId]
  if (!active) return
  const selection = db.runs.find(run => run.id === active.runId)?.selection
  return selection ? { ...active, decisionId: selectionKey(selection) } : { ...active }
}

export function applicationTargetFingerprint(fingerprint: string, sessionId: string): string {
  return fingerprint ? createHash('sha256').update(JSON.stringify([fingerprint, sessionId])).digest('hex') : ''
}

export function selectedSession(run: ComparisonRun, selection: ComparisonSelection): string | undefined {
  return selection.sessionId ?? run.routes.find(route => route.id === selection.routeId)?.sessionId
}

export function assertImplementationSelection(db: ComparisonDatabase, id: string, routeId: string, sessionId: string, decisionId: string): void {
  const run = db.runs.find(item => item.id === id)
  const selection = run?.selection
  const active = run && continuationCheckpoint(db, run.taskId)
  if (!run || !selection || selectionKey(selection) !== decisionId || selection.routeId !== routeId ||
      selectedSession(run, selection) !== sessionId || active?.runId !== id || active.routeId !== routeId ||
      active.sessionId !== sessionId || active.decisionId !== decisionId) {
    throw new ComparisonError('comparison-stale-selection', '当前任务已采纳其他结果，请查看当前选择后再开始实施。')
  }
}

export function previousSelection(runs: ComparisonRun[], run: ComparisonRun, selection: ComparisonSelection):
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

export function recordRouteSelection(db: ComparisonDatabase, run: ComparisonRun, route: ComparisonRoute, resultId: string | undefined, moved: boolean,
  replyBoundaries?: ComparisonSelection['replyBoundaries']): void {
  const active = db.continuations[run.taskId]
  if (run.selection?.routeId === route.id && run.selection.resultId === resultId &&
    active?.runId === run.id && active.routeId === route.id && active.sessionId === route.sessionId) return
  const previous = active && db.runs.find(candidate => candidate.id === active.runId)?.selection
  if (run.selection) (run.selectionHistory ??= []).push(run.selection)
  run.selection = {routeId: route.id, resultId, selectedAt: now(), decisionId: randomUUID(), sessionId: route.sessionId,
    ...(replyBoundaries && {replyBoundaries}),
    priorSessionId: active?.sessionId ?? run.taskId, continuedFromCurrent: moved,
    priorDecision: active && previous?.routeId === active.routeId
      ? {runId: active.runId, decisionId: selectionKey(previous)} : undefined}
  run.updatedAt = now()
  db.continuations[run.taskId] = {sessionId: route.sessionId, runId: run.id, routeId: route.id}
}

export function adoptionRequestEvidence(events: readonly ComparisonNativeEvent[], dispatch: ComparisonDispatch,
  result: NonNullable<ComparisonDispatch['result']>): NonNullable<ComparisonDispatch['result']>['adoptionRequest'] {
  if (result.status !== 'completed' || result.endSeq === undefined) return
  const matches = (message: any) => message?.source?.kind === 'user' &&
    broadcastMessageMatches(message, dispatch.requestId, dispatch.nativeMessageId)
  let turn: number | undefined
  let queued: ComparisonNativeEvent | undefined
  let user: ComparisonNativeEvent | undefined
  for (const event of events) {
    if (event.seq > result.endSeq) break
    if (event.type === 'turn/start') {
      if (user) return
      turn = event.data.turn
    } else if (event.type === 'turn/end') {
      if (user) {
        if (event.data.turn !== turn || event.data.reason?.kind !== 'completed') return
        const request = queued ?? user
        return {seq: request.seq, ...(Number.isFinite(request.time) && {time: request.time})}
      }
      turn = undefined
    } else if (!user && event.type === 'user/message' && matches(event.data.message ?? event.data)) {
      // Native user messages carry their turn through the enclosing journal boundaries.
      if (turn === undefined || (event.data.turn !== undefined && event.data.turn !== turn)) return
      user = event
    } else if (!user && !queued && event.type === 'agent/inbox/spliced' &&
        Array.isArray(event.data.inserted) && event.data.inserted.some(matches)) {
      queued = event
    }
  }
}

export function lastSourceEvent(source: ComparisonNativeObservation): number | undefined {
  for (let i = source.events.length - 1; i >= 0; i--) {
    const event = source.events[i]
    if (event.type !== 'workspace/changes') return event.seq
  }
}

export function sourceBusy(source: ComparisonNativeObservation): boolean {
  return sourceRootBusy(source) || Boolean(source.children?.some(child => child.active))
}

export function sourceRootBusy(source: ComparisonNativeObservation): boolean {
  return source.activeTurnStartSeq !== null || source.status==='running' || source.queued
}

export function hasSummaryAfter(source: ComparisonNativeObservation, atSeq: number): boolean {
  if (sourceRootBusy(source)) return false
  return source.events.some(end => end.type === 'turn/end' && end.data.reason?.kind === 'completed' && end.seq > atSeq &&
    source.events.some(event => event.type === 'assistant/message' && event.data.turn === end.data.turn &&
      event.seq > atSeq && event.seq < end.seq && Boolean(contentText(event.data.message?.content ?? event.data.content)?.trim())))
}

export function lastUserRequest(source: ComparisonNativeObservation): number | undefined {
  return [...source.events].reverse().find(event => event.type === 'user/message' &&
    (event.data.message ?? event.data).source?.kind === 'user')?.seq
}

/** Keep the source's evidence distinct from candidate deliveries and their controls. */
export function mainlineReply(events: ComparisonNativeEvent[], options: TestEvidenceOptions = {}): {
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

export function nativeDispatches(route: ComparisonRoute, events: ComparisonNativeEvent[], standalone = false): ComparisonDispatch[] | undefined {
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

export function confirmsToolStart(events: ComparisonNativeEvent[], run: ComparisonRun, endSeq: number): boolean {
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

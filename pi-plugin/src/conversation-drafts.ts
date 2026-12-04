import type { BroadcastFile } from '../../workbench-ui/src/broadcast-composer.js'
import type { ComparisonRun } from '../../workbench-core/src/comparison-types.js'

interface NativeDraft { text: string; files: BroadcastFile[] }

const emptyDraft: NativeDraft = { text: '', files: [] }
const drafts = new Map<string, NativeDraft>()
const submitting = new Set<string>()
const changes = new EventTarget()
const pendingRounds = new Map<string, {decisionId: string; sources: Map<string, string>}>()

export function nativeDraft(sessionId: string): NativeDraft {
  return drafts.get(sessionId) ?? emptyDraft
}

export function subscribeNativeDraft(sessionId: string, listener: () => void): () => void {
  changes.addEventListener(sessionId, listener)
  return () => changes.removeEventListener(sessionId, listener)
}

export function changeNativeDraft(sessionId: string, patch: Partial<NativeDraft>): boolean {
  if (submitting.has(sessionId)) return false
  const draft = { ...nativeDraft(sessionId), ...patch }
  if (draft.text || draft.files.length) drafts.set(sessionId, draft)
  else drafts.delete(sessionId)
  changes.dispatchEvent(new Event(sessionId))
  return true
}

export function appendNativeDraft(sessionId: string, text: string): boolean {
  return changeNativeDraft(sessionId, { text: [nativeDraft(sessionId).text, text].filter(Boolean).join('\n\n') })
}

export function readNativeDraft(sessionId: string): 'empty' | 'present' | 'busy' {
  return submitting.has(sessionId) ? 'busy' : drafts.has(sessionId) ? 'present' : 'empty'
}

// The session-keyed cache lives across view unmount, including detached windows.
export function preserveNativeDraft(): boolean { return true }

export function captureRoundDrafts(run: ComparisonRun, decisionId: string, routeIds?: readonly string[]): void {
  if (run.chatOnly) return
  const round = run.adoptionRound?.decisionId === decisionId ? run.adoptionRound : undefined
  if (round?.ready && !round.baseCommit) return
  const previous = pendingRounds.get(run.id)
  const pending = previous?.decisionId === decisionId ? previous : {decisionId, sources: new Map<string, string>()}
  for (const route of run.routes) {
    if (routeIds && !routeIds.includes(route.id)) continue
    if (route.id === 'mainline' || !route.sessionId || route.detachedAt || route.cleanedAt || route.purgedAt ||
        route.releasedWorktree || round?.bindings[route.id]?.sessionId === route.sessionId) continue
    if (submitting.has(route.sessionId)) throw Object.assign(
      new Error(`「${route.title}」正在发送消息，请稍后再开始新一轮。`), {sessionId: route.sessionId})
    pending.sources.set(route.id, route.sessionId)
  }
  if (pending.sources.size) pendingRounds.set(run.id, pending)
}

export function restoreRoundDrafts(run: ComparisonRun, routeIds?: readonly string[]): void {
  const round = run.adoptionRound
  const pending = pendingRounds.get(run.id)
  if (!round || !pending || round.decisionId !== pending.decisionId) return
  for (const [routeId, source] of pending.sources) {
    if (routeIds && !routeIds.includes(routeId)) continue
    const binding = round.bindings[routeId]
    const route = run.routes.find(item => item.id === routeId)
    if (!binding?.sessionId || binding.sourceSessionId !== source || route?.sessionId !== binding.sessionId) continue
    if (submitting.has(source)) throw Object.assign(
      new Error(`「${route.title}」仍在发送消息，请稍后重试。`), {sessionId: source})
    // Pi keeps the browser Files until send; the new session uploads its own receipts.
    const draft = drafts.get(source)
    if (source !== binding.sessionId && draft && readNativeDraft(binding.sessionId) === 'empty') {
      changeNativeDraft(binding.sessionId, {text: draft.text, files: [...draft.files]})
    }
    pending.sources.delete(routeId)
  }
  if (!pending.sources.size) pendingRounds.delete(run.id)
}

export function discardNativeDraft(sessionId: string): boolean {
  return changeNativeDraft(sessionId, emptyDraft)
}

export function beginDraftSubmission(sessionId: string) {
  if (submitting.has(sessionId)) return
  submitting.add(sessionId)
  let finished = false
  return {
    draft: nativeDraft(sessionId),
    finish(accepted: boolean) {
      if (finished) return
      finished = true
      submitting.delete(sessionId)
      if (accepted) discardNativeDraft(sessionId)
    },
  }
}

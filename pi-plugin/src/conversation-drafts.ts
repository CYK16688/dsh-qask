import type { BroadcastFile } from '../../workbench-ui/src/broadcast-composer.js'

interface NativeDraft { text: string; files: BroadcastFile[] }

const emptyDraft: NativeDraft = { text: '', files: [] }
const drafts = new Map<string, NativeDraft>()
const submitting = new Set<string>()
const changes = new EventTarget()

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

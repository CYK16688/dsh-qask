const G: any = globalThis

/** Bridge workbench drafts to DSH's retained conversation bindings. */
export function createNativeConversationDrafts(ctx: any) {
  function nativeInput(sessionId: string): any {
    const binding = ctx.sessions?.binding?.(sessionId)
    return binding && ctx.get?.('conversation')?.input?.for?.(binding.ctx)
  }
  function nativeInputSending(phase: string): boolean {
    return phase === 'adjudicating' || phase === 'sending' || phase === 'submitting'
  }
  const nativeDraftLeases = new Map<string, () => void>()
  ctx.effect?.(() => () => {
    for (const release of nativeDraftLeases.values()) release()
  }, 'multipane: retained native drafts')
  function preserveNativeDraft(sessionId: string): boolean {
    if (nativeDraftLeases.has(sessionId)) return true
    try {
      const input = nativeInput(sessionId)
      if (!input) return true // DSH already released this binding and kept its semantic draft.
      input.actions?.persistDraft?.()
      const stillNeedsBinding = () => {
        const snapshot = input.state.getSnapshot()
        return Boolean(snapshot.attachmentIds?.length) || nativeInputSending(snapshot.phase)
      }
      if (!stillNeedsBinding()) return true
      const session = ctx.sessions?.binding?.(sessionId)?.session
      if (typeof input.state.subscribe !== 'function' || typeof ctx.sessions?.retain !== 'function') return false
      const reference = ctx.sessions.retain(sessionId, { source: 'multipane' })
      let unsubscribeInput: (() => void) | undefined
      let unsubscribeSession: (() => void) | undefined
      const release = () => {
        if (!nativeDraftLeases.delete(sessionId)) return
        unsubscribeInput?.()
        unsubscribeSession?.()
        reference.release()
      }
      // DSH releases a draft's browser attachments when its last view goes
      // away. Keep the native scope only while the draft needs those files.
      function checkDraft() {
        queueMicrotask(() => {
          if (nativeDraftLeases.get(sessionId) !== release) return
          if (session?.getSnapshot?.()?.removed || !stillNeedsBinding()) release()
        })
      }
      nativeDraftLeases.set(sessionId, release)
      try {
        unsubscribeInput = input.state.subscribe(checkDraft)
        unsubscribeSession = session?.subscribe?.(checkDraft)
        void reference.ready.then(checkDraft, release)
      } catch {
        release()
        return false
      }
      return true
    } catch { return false }
  }
  // DSH persists the semantic draft for released Session bindings in this
  // per-session Conversation store. Retain unknown versions or unreadable state.
  const nativeDraftKey = (sessionId: string) => 'dsh.conversation.' + sessionId
  function storedNativeDraft(sessionId: string): Record<string, unknown> | null | undefined {
    const raw = G.localStorage?.getItem(nativeDraftKey(sessionId))
    if (raw === null || raw === undefined) return raw
    const saved: unknown = JSON.parse(raw)
    if (typeof saved === 'object' && saved && 'draft' in saved) return saved as Record<string, unknown>
  }
  function readNativeDraft(sessionId: string): 'empty' | 'present' | 'busy' | 'unknown' {
    try {
      const live = nativeInput(sessionId)?.state?.getSnapshot?.()
      if (live) {
        if (typeof live.draft !== 'string' || !Array.isArray(live.attachmentIds) ||
            typeof live.phase !== 'string' || !Array.isArray(live.queue)) return 'unknown'
        if (live.queue.length || nativeInputSending(live.phase)) return 'busy'
        if (live.phase !== 'plain' && live.phase !== 'claimed') return 'unknown'
        return live.draft || live.attachmentIds.length || live.phase === 'claimed' ? 'present' : 'empty'
      }
      const stored = storedNativeDraft(sessionId)
      if (stored === null) return 'empty'
      const draft = stored?.draft
      if (typeof draft === 'string') return draft ? 'present' : 'empty'
      if (draft && typeof draft === 'object' && 'text' in draft && typeof draft.text === 'string' &&
          'references' in draft && Array.isArray(draft.references)) {
        return draft.text || draft.references.length || ('quotes' in draft && Array.isArray(draft.quotes) && draft.quotes.length) ||
          ('command' in draft && Boolean(draft.command)) ? 'present' : 'empty'
      }
    } catch { /* Unreadable draft state is kept. */ }
    return 'unknown'
  }
  function discardNativeDraft(sessionId: string): boolean {
    try {
      const state = readNativeDraft(sessionId)
      if (state !== 'present') return state === 'empty'
      const input = nativeInput(sessionId)
      if (input) {
        if (typeof input.setDraft !== 'function' || typeof input.removeAttachment !== 'function') return false
        const attachments = input.state.getSnapshot().attachmentIds
        const conversation = ctx.get?.('conversation')
        if (attachments.length && typeof conversation?.releaseDraftAttachment !== 'function') return false
        for (const id of attachments) {
          if (input.removeAttachment(id) !== true) return false
          conversation.releaseDraftAttachment(id)
        }
        input.setDraft('')
        input.actions?.persistDraft?.()
      } else {
        const stored = storedNativeDraft(sessionId)
        if (!stored) return false
        G.localStorage.setItem(nativeDraftKey(sessionId), JSON.stringify({ ...stored, draft: '' }))
      }
      return readNativeDraft(sessionId) === 'empty'
    } catch { return false }
  }
  function appendNativeDraft(sessionId: string, prompt: string): boolean {
    const binding = ctx.sessions?.binding?.(sessionId)
    if (!binding) return false
    const input = ctx.get?.('conversation')?.input
    return input?.requestDraftInitialization?.(binding, { prompt, whenDraftExists: 'append' }) === 'applied'
  }

  function submittingSessionIds(): string[] {
    return Object.keys(ctx.sessions.list?.getSnapshot?.()?.byId ?? {}).filter(sessionId => {
      try { return nativeInputSending(nativeInput(sessionId)?.state?.getSnapshot?.()?.phase) }
      catch { return false }
    })
  }

  return { readNativeDraft, preserveNativeDraft, discardNativeDraft, appendNativeDraft, submittingSessionIds }
}

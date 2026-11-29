// src/native-conversation-drafts.ts
var G = globalThis;
function createNativeConversationDrafts(ctx) {
  function nativeInput(sessionId) {
    const binding = ctx.sessions?.binding?.(sessionId);
    return binding && ctx.get?.("conversation")?.input?.for?.(binding.ctx);
  }
  function nativeInputSending(phase) {
    return phase === "adjudicating" || phase === "sending" || phase === "submitting";
  }
  const nativeDraftLeases = /* @__PURE__ */ new Map();
  ctx.effect?.(() => () => {
    for (const release of nativeDraftLeases.values()) release();
  }, "multipane: retained native drafts");
  function preserveNativeDraft(sessionId) {
    if (nativeDraftLeases.has(sessionId)) return true;
    try {
      let checkDraft2 = function() {
        queueMicrotask(() => {
          if (nativeDraftLeases.get(sessionId) !== release) return;
          if (session?.getSnapshot?.()?.removed || !stillNeedsBinding()) release();
        });
      };
      var checkDraft = checkDraft2;
      const input = nativeInput(sessionId);
      if (!input) return true;
      input.actions?.persistDraft?.();
      const stillNeedsBinding = () => {
        const snapshot = input.state.getSnapshot();
        return Boolean(snapshot.attachmentIds?.length) || nativeInputSending(snapshot.phase);
      };
      if (!stillNeedsBinding()) return true;
      const session = ctx.sessions?.binding?.(sessionId)?.session;
      if (typeof input.state.subscribe !== "function" || typeof ctx.sessions?.retain !== "function") return false;
      const reference = ctx.sessions.retain(sessionId, { source: "multipane" });
      let unsubscribeInput;
      let unsubscribeSession;
      const release = () => {
        if (!nativeDraftLeases.delete(sessionId)) return;
        unsubscribeInput?.();
        unsubscribeSession?.();
        reference.release();
      };
      nativeDraftLeases.set(sessionId, release);
      try {
        unsubscribeInput = input.state.subscribe(checkDraft2);
        unsubscribeSession = session?.subscribe?.(checkDraft2);
        void reference.ready.then(checkDraft2, release);
      } catch {
        release();
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  const nativeDraftKey = (sessionId) => "dsh.conversation." + sessionId;
  function storedNativeDraft(sessionId) {
    const raw = G.localStorage?.getItem(nativeDraftKey(sessionId));
    if (raw === null || raw === void 0) return raw;
    const saved = JSON.parse(raw);
    if (typeof saved === "object" && saved && "draft" in saved) return saved;
  }
  function readNativeDraft(sessionId) {
    try {
      const live = nativeInput(sessionId)?.state?.getSnapshot?.();
      if (live) {
        if (typeof live.draft !== "string" || !Array.isArray(live.attachmentIds) || typeof live.phase !== "string" || !Array.isArray(live.queue)) return "unknown";
        if (live.queue.length || nativeInputSending(live.phase)) return "busy";
        if (live.phase !== "plain" && live.phase !== "claimed") return "unknown";
        return live.draft || live.attachmentIds.length || live.phase === "claimed" ? "present" : "empty";
      }
      const stored = storedNativeDraft(sessionId);
      if (stored === null) return "empty";
      const draft = stored?.draft;
      if (typeof draft === "string") return draft ? "present" : "empty";
      if (draft && typeof draft === "object" && "text" in draft && typeof draft.text === "string" && "references" in draft && Array.isArray(draft.references)) {
        return draft.text || draft.references.length || "quotes" in draft && Array.isArray(draft.quotes) && draft.quotes.length || "command" in draft && Boolean(draft.command) ? "present" : "empty";
      }
    } catch {
    }
    return "unknown";
  }
  function discardNativeDraft(sessionId) {
    try {
      const state = readNativeDraft(sessionId);
      if (state !== "present") return state === "empty";
      const input = nativeInput(sessionId);
      if (input) {
        if (typeof input.setDraft !== "function" || typeof input.removeAttachment !== "function") return false;
        const attachments = input.state.getSnapshot().attachmentIds;
        const conversation = ctx.get?.("conversation");
        if (attachments.length && typeof conversation?.releaseDraftAttachment !== "function") return false;
        for (const id of attachments) {
          if (input.removeAttachment(id) !== true) return false;
          conversation.releaseDraftAttachment(id);
        }
        input.setDraft("");
        input.actions?.persistDraft?.();
      } else {
        const stored = storedNativeDraft(sessionId);
        if (!stored) return false;
        G.localStorage.setItem(nativeDraftKey(sessionId), JSON.stringify({ ...stored, draft: "" }));
      }
      return readNativeDraft(sessionId) === "empty";
    } catch {
      return false;
    }
  }
  function appendNativeDraft(sessionId, prompt) {
    const binding = ctx.sessions?.binding?.(sessionId);
    if (!binding) return false;
    const input = ctx.get?.("conversation")?.input;
    return input?.requestDraftInitialization?.(binding, { prompt, whenDraftExists: "append" }) === "applied";
  }
  function submittingSessionIds() {
    return Object.keys(ctx.sessions.list?.getSnapshot?.()?.byId ?? {}).filter((sessionId) => {
      try {
        return nativeInputSending(nativeInput(sessionId)?.state?.getSnapshot?.()?.phase);
      } catch {
        return false;
      }
    });
  }
  return { readNativeDraft, preserveNativeDraft, discardNativeDraft, appendNativeDraft, submittingSessionIds };
}
export {
  createNativeConversationDrafts
};

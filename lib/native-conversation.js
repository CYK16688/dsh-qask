// src/native-conversation.ts
var NATIVE_SLOT_CHILDREN = {
  "multipane.session-anchor": { kind: "single", scope: "session" }
};
var CONVERSATION_FACTORY = "conversation.content";
var OPEN_TIMEOUT_MS = 2e4;
var conversationFrame = {
  display: "flex",
  flex: "1 1 0%",
  flexDirection: "column",
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden"
};
function createNativeConversation(React, sessions, layoutModels) {
  const h = React.createElement;
  const modelLeases = /* @__PURE__ */ new WeakMap();
  function retainLayoutModels(sessionId, taskSelection) {
    const picker = layoutModels;
    const directory = picker?.directoryFor(sessionId);
    if (!picker || !directory?.store?.getSnapshot || !directory?.projected?.getSnapshot || !directory?.sessions?.selectModel) {
      throw new Error("\u5F53\u524D DSH \u65E0\u6CD5\u52A0\u8F7D\u6B64\u5E03\u5C40\u7684\u539F\u751F\u6A21\u578B\u9009\u62E9\u3002");
    }
    let lease = modelLeases.get(directory);
    if (!lease) {
      const { store, sessions: sessions2, projected } = directory;
      let cached;
      let blank;
      let ownModel = taskSelection?.model;
      const listeners = /* @__PURE__ */ new Set();
      const scopedStore = {
        subscribe: (listener) => {
          listeners.add(listener);
          const unsubscribe = store.subscribe(listener);
          return () => {
            listeners.delete(listener);
            unsubscribe();
          };
        },
        set: (value) => store.set(value),
        update: (change) => store.update(change),
        getSnapshot() {
          const snapshot = store.getSnapshot();
          if (!taskSelection && projected.getSnapshot()?.next) return snapshot;
          if (cached !== snapshot || !blank) {
            cached = snapshot;
            const { retainedEffort: _defaultEffort, ...fields } = snapshot;
            blank = { ...fields, current: ownModel ?? null, routable: ownModel ? snapshot.routable : null };
          }
          return blank;
        }
      };
      const scopedSessions = { selectModel: async (request) => {
        const { sessionId: _boundSession, ...selection } = request;
        try {
          if (!taskSelection) return { ok: true, value: await picker.selectModel(sessionId, selection) };
          if (!picker.selectTaskModel) throw new Error("\u5F53\u524D DSH \u65E0\u6CD5\u4FDD\u5B58\u6B64\u7A97\u53E3\u7684\u6A21\u578B\u3002");
          const result = await picker.selectTaskModel(sessionId, selection);
          const confirmed = result?.selected;
          ownModel = confirmed ?? selection;
          blank = void 0;
          for (const listener of listeners) listener();
          return { ok: true, value: result };
        } catch (failure) {
          const error = failure;
          return { ok: false, error: { code: error?.code ?? "selection-failed", message: error?.message ?? String(failure) } };
        }
      } };
      directory.store = scopedStore;
      directory.sessions = scopedSessions;
      lease = { count: 0, release() {
        if (directory.store === scopedStore) directory.store = store;
        if (directory.sessions === scopedSessions) directory.sessions = sessions2;
        modelLeases.delete(directory);
      } };
      modelLeases.set(directory, lease);
    }
    const held = lease;
    held.count += 1;
    return () => {
      if (--held.count === 0) held.release();
    };
  }
  function NativeConversation(props) {
    if (props.active === false) return null;
    if (!props.sessionId || typeof sessions?.retain !== "function" || typeof props.SessionProvider !== "function" || typeof props.renderFactorySlot !== "function") {
      return props.fallback ?? h("p", { role: "status" }, "\u6B64 DSH \u7248\u672C\u65E0\u6CD5\u5D4C\u5165\u539F\u751F\u5BF9\u8BDD\u3002");
    }
    return h(RetainedConversation, {
      ...props,
      key: props.sessionId,
      sessions
    });
  }
  function RetainedConversation({
    sessions: sessions2,
    sessionId,
    SessionProvider,
    renderFactorySlot,
    fallback,
    layoutManaged,
    taskModelManaged,
    historyOnly,
    onReady
  }) {
    const [retention, setRetention] = React.useState({ phase: "opening" });
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
      let reference;
      let releaseModels;
      let live = true;
      let timeout;
      const release = () => {
        const held = reference;
        reference = void 0;
        if (timeout !== void 0) clearTimeout(timeout);
        releaseModels?.();
        releaseModels = void 0;
        held?.release();
      };
      const fail = (error) => {
        if (!live) return;
        live = false;
        release();
        setRetention({ phase: "failed", message: error instanceof Error ? error.message : String(error) });
      };
      setRetention({ phase: "opening" });
      try {
        const retained = sessions2.retain(sessionId, { source: "multipane" });
        reference = retained;
        if (retained.sessionId !== sessionId) throw new Error("\u5BBF\u4E3B\u8FD4\u56DE\u4E86\u4E0D\u5339\u914D\u7684\u4F1A\u8BDD\u3002");
        timeout = setTimeout(() => fail(new Error("\u6253\u5F00\u4F1A\u8BDD\u8D85\u65F6\u3002")), OPEN_TIMEOUT_MS);
        const open = (selection) => {
          if (!live) return;
          try {
            if (selection?.managed) releaseModels = retainLayoutModels(sessionId, selection);
            else if (layoutManaged && !taskModelManaged) releaseModels = retainLayoutModels(sessionId);
          } catch (error) {
            fail(error);
            return;
          }
          clearTimeout(timeout);
          setRetention({ phase: "open", reference: retained });
        };
        if (taskModelManaged) {
          const model = Promise.resolve().then(() => {
            if (!layoutModels?.readTaskModel) throw new Error("\u5F53\u524D DSH \u65E0\u6CD5\u8BFB\u53D6\u6B64\u7A97\u53E3\u7684\u6A21\u578B\u3002");
            return layoutModels.readTaskModel(sessionId);
          });
          void Promise.all([retained.ready, model]).then(([, selection]) => open(selection), fail);
        } else void retained.ready.then(() => open(), fail);
      } catch (error) {
        fail(error);
      }
      return () => {
        live = false;
        release();
      };
    }, [sessions2, sessionId, attempt, layoutManaged, taskModelManaged]);
    React.useEffect(() => {
      if (retention.phase === "open") onReady?.();
    }, [retention, onReady]);
    if (retention.phase === "opening") return h("p", { role: "status" }, "\u6B63\u5728\u6253\u5F00\u4F1A\u8BDD\u2026");
    if (retention.phase === "failed") {
      return h(
        "div",
        { role: "status" },
        h("p", null, "\u65E0\u6CD5\u6253\u5F00\u4F1A\u8BDD\u3002" + retention.message),
        h("button", { type: "button", onClick: () => setAttempt((previous) => previous + 1) }, "\u91CD\u8BD5"),
        fallback
      );
    }
    return h(
      "div",
      {
        style: conversationFrame,
        "data-multipane-native-conversation": sessionId,
        "data-multipane-history-only": historyOnly || void 0
      },
      h(
        SessionProvider,
        { session: retention.reference },
        renderFactorySlot(CONVERSATION_FACTORY, { variant: "embedded", phase: "active", hero: false }, {
          fallback: fallback ?? h("p", { role: "status" }, "DSH \u539F\u751F\u5BF9\u8BDD\u6682\u4E0D\u53EF\u7528\u3002")
        })
      )
    );
  }
  return NativeConversation;
}
export {
  NATIVE_SLOT_CHILDREN,
  createNativeConversation
};

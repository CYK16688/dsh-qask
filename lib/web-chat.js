import {
  createSettingsOverlay
} from "./shared/chunk-DU5GCQTB.js";
import {
  createWebChatSitesEditor,
  readWebChatSettings,
  saveWebChatSettings
} from "./shared/chunk-A5NTQKLS.js";
import {
  buildWebChatDispatchScript,
  canDispatchWebChat,
  getWebChatAdapter
} from "./shared/chunk-UIW6VIIY.js";
import {
  layoutIcon
} from "./shared/chunk-CI7TA2IF.js";
import {
  MULTI_WINDOW_PRESETS,
  PRESETS
} from "./shared/chunk-42WT64OC.js";
import {
  browserLink
} from "./shared/chunk-IBRBZ4H3.js";
import {
  createBroadcastComposer
} from "./shared/chunk-5SQJPXUP.js";
import "./shared/chunk-VUQK5XXH.js";
import "./shared/chunk-EYO7ZU5X.js";

// ../workbench-ui/src/web-chat.ts
var storageIdentity = "dsh-multipane:web-chat";
var css = (name) => "dsh-multipane__" + name;
var uncertainDelivery = { status: "uncertain" };
var resultLabels = {
  sent: "\u5DF2\u53D1\u9001",
  filled: "\u5DF2\u586B\u5165\uFF0C\u5F85\u624B\u52A8\u53D1\u9001",
  blocked: "\u672A\u586B\u5165",
  unavailable: "\u672A\u586B\u5165",
  uncertain: "\u5DF2\u53D1\u9001"
};
function resultForSite(results, site) {
  const outcome = results.get(site.id);
  return outcome?.url === site.url ? outcome.result : void 0;
}
function mountWebChatGuest(bridge, viewport, destination, setState, bindDispatch) {
  let closed = false;
  let lease;
  let guest;
  let unsubscribe;
  let attached = false;
  let navigation = 0;
  let status = "loading";
  let timeout;
  function clearLoadingTimeout() {
    if (timeout === void 0) return;
    clearTimeout(timeout);
    timeout = void 0;
  }
  function updateStatus(value) {
    status = value;
    if (value === "loading") {
      timeout ??= setTimeout(() => {
        if (!attached) close();
        updateStatus("failed");
      }, 15e3);
    } else clearLoadingTimeout();
    setState(value);
  }
  function release(key) {
    void Promise.resolve().then(() => bridge.release(key)).catch(() => {
    });
  }
  function close() {
    if (closed) return;
    closed = true;
    clearLoadingTimeout();
    bindDispatch?.();
    unsubscribe?.();
    guest?.remove();
    if (lease !== void 0) release(lease);
    lease = void 0;
  }
  function navigate(url2) {
    const active = guest;
    if (closed || !active) return;
    const request = ++navigation;
    updateStatus("loading");
    void Promise.resolve().then(() => closed ? void 0 : active.loadURL(url2)).then(() => {
      if (!closed && request === navigation) updateStatus("ready");
    }).catch((error) => {
      if (closed || request !== navigation) return;
      if (error && typeof error === "object" && "code" in error && error.code === "ERR_ABORTED") {
        updateStatus("ready");
      } else updateStatus("failed");
    });
  }
  const url = browserLink(destination);
  if (!url) {
    close();
    updateStatus("failed");
    return close;
  }
  updateStatus("loading");
  bindDispatch?.(async (text) => {
    if (closed || status !== "ready" || !guest?.getURL || !guest.executeJavaScript) {
      return { status: "unavailable", message: "\u8BF7\u7B49\u7F51\u9875\u52A0\u8F7D\u5B8C\u6210\u540E\u91CD\u8BD5\u3002" };
    }
    let deadline;
    try {
      if (!canDispatchWebChat(url, guest.getURL())) {
        return { status: "blocked", message: "\u8BF7\u56DE\u5230\u8BBE\u7F6E\u4E2D\u7684\u804A\u5929\u7F51\u9875\u3002" };
      }
      const result = await Promise.race([
        guest.executeJavaScript(buildWebChatDispatchScript(url, text)),
        new Promise((resolve) => {
          deadline = setTimeout(() => resolve(void 0), 8e3);
        })
      ]);
      if (result && ["sent", "filled", "blocked", "unavailable", "uncertain"].includes(result.status)) return result;
    } catch {
    } finally {
      if (deadline) clearTimeout(deadline);
    }
    return uncertainDelivery;
  });
  void Promise.resolve().then(() => bridge.acquire(storageIdentity)).then((reservation) => {
    if (closed) {
      release(reservation.lease);
      return;
    }
    lease = reservation.lease;
    const element = viewport.ownerDocument.createElement("webview");
    guest = element;
    element.setAttribute("data-sidebar-browser-frame", "webview");
    element.setAttribute("name", reservation.lease);
    element.setAttribute("partition", reservation.partition);
    element.setAttribute("allowpopups", "");
    element.setAttribute("src", "about:blank#" + reservation.lease);
    element.style.display = "flex";
    element.style.width = "100%";
    element.style.height = "100%";
    unsubscribe = bridge.onOpenRequested(reservation.lease, (target) => {
      const next = browserLink(target);
      if (next) navigate(next);
    });
    element.addEventListener("dom-ready", () => {
      if (closed) return;
      if (attached) {
        updateStatus("ready");
        return;
      }
      attached = true;
      clearLoadingTimeout();
      navigate(url);
    });
    element.addEventListener("did-fail-load", (event) => {
      if (!closed && event.isMainFrame && event.errorCode !== -3) updateStatus("failed");
    });
    element.addEventListener("did-start-navigation", (event) => {
      if (!closed && event.isMainFrame && !event.isInPlace) updateStatus("loading");
    });
    element.addEventListener("render-process-gone", () => {
      if (closed) return;
      close();
      updateStatus("failed");
    });
    viewport.appendChild(element);
  }).catch(() => {
    if (closed) return;
    close();
    updateStatus("failed");
  });
  return close;
}
function createWebChatWorkbench(React, Modal, sessionLabel = () => "\u4F1A\u8BDD", browserBridge, localizeFeedback = (message) => message) {
  const h = React.createElement;
  const BroadcastComposer = createBroadcastComposer(React);
  const SettingsOverlay = createSettingsOverlay(React, Modal);
  const WebChatSitesEditor = createWebChatSitesEditor(React);
  const button = (label, props, content = label) => h("button", { type: "button", className: css("button"), ...props }, content);
  let broadcastState = { text: "", excluded: /* @__PURE__ */ new Set(), results: /* @__PURE__ */ new Map(), sending: false };
  const broadcastListeners = /* @__PURE__ */ new Set();
  function updateBroadcast(change) {
    broadcastState = { ...broadcastState, ...change };
    for (const listener of broadcastListeners) listener(broadcastState);
  }
  function WebChatPane({ site, index, visible, checked, busy, toggle, dispatches, result, browser }) {
    const { id, name, url } = site;
    const viewport = React.useRef(null);
    const [attempt, setAttempt] = React.useState(0);
    const [status, setStatus] = React.useState("loading");
    const deliveryMessage = result?.status !== "uncertain" && result?.message ? localizeFeedback(result.message) : void 0;
    React.useEffect(() => {
      if (!browser || !viewport.current) return;
      return mountWebChatGuest(browser, viewport.current, url, setStatus, (dispatch) => {
        if (dispatch) dispatches.set(id, dispatch);
        else dispatches.delete(id);
      });
    }, [browser, id, url, attempt, dispatches]);
    return h(
      "article",
      {
        className: css("pane"),
        "aria-label": name,
        hidden: !visible,
        style: { order: index, display: visible ? void 0 : "none" }
      },
      h(
        "header",
        { className: css("pane-header") },
        h("input", {
          type: "checkbox",
          className: css("checkbox"),
          checked,
          disabled: busy,
          "aria-label": `\u9009\u4E2D ${name} \u4F5C\u4E3A\u5E7F\u64AD\u5BF9\u8C61`,
          onChange: (event) => toggle(event.currentTarget.checked)
        }),
        h("h2", { className: css("pane-title"), title: url }, name),
        result ? h(
          "span",
          { className: "dsh-web-chat__pane-status", role: "status", title: deliveryMessage },
          resultLabels[result.status],
          deliveryMessage && result.status !== "filled" && ` \xB7 ${deliveryMessage}`
        ) : !getWebChatAdapter(url).autoSend && h("span", { className: "dsh-web-chat__pane-status" }, "\u4EC5\u586B\u5165")
      ),
      h(
        "div",
        { className: css("conversation"), style: { minHeight: 0 } },
        (!browser || status === "failed") && h(
          "div",
          { className: css("panel"), role: "status" },
          browser ? "\u7F51\u9875\u52A0\u8F7D\u5931\u8D25" : "\u6B64\u5BBF\u4E3B\u672A\u63D0\u4F9B\u5185\u5D4C\u6D4F\u89C8\u5668",
          browser && button("\u91CD\u8BD5", { onClick: () => setAttempt((value) => value + 1) }),
          h("a", { className: css("button"), href: url, target: "_blank", rel: "noopener noreferrer" }, "\u5728\u6D4F\u89C8\u5668\u6253\u5F00")
        ),
        browser && status === "loading" && h("div", { className: css("panel"), role: "status" }, "\u6B63\u5728\u6253\u5F00\u7F51\u9875\u2026"),
        browser && h("div", {
          ref: viewport,
          "data-multipane-web-guest": index,
          style: { flex: "1 1 0", minHeight: 0, minWidth: 0, position: "relative", overflow: "hidden" }
        })
      )
    );
  }
  return function WebChatWorkbench({ onBack }) {
    const [settings, setSettings] = React.useState(readWebChatSettings);
    const layout = PRESETS.find((preset) => preset.id === settings.layout) ?? PRESETS[1];
    const [mounted, setMounted] = React.useState(() => /* @__PURE__ */ new Set());
    const [settingsDraft, setSettingsDraft] = React.useState(null);
    const [discardSettings, setDiscardSettings] = React.useState(false);
    const [{ text, excluded, results, sending }, setBroadcastState] = React.useState(() => broadcastState);
    const [notice, setNotice] = React.useState("");
    const dispatches = React.useRef(/* @__PURE__ */ new Map());
    const browser = browserBridge?.();
    const backLabel = typeof sessionLabel === "function" ? sessionLabel() : sessionLabel;
    const visible = settings.sites.slice(0, layout.count);
    const selected = visible.filter((site) => !excluded.has(site.id));
    const positions = new Map(settings.sites.map((site, index) => [site.id, { site, index }]));
    const renderOrder = /* @__PURE__ */ new Set([...mounted, ...visible.map((site) => site.id)]);
    React.useEffect(() => {
      const current = settings.sites.slice(0, layout.count);
      setMounted((previous) => /* @__PURE__ */ new Set([...previous, ...current.map((site) => site.id)]));
    }, [settings.sites, layout.count]);
    React.useEffect(() => {
      broadcastListeners.add(setBroadcastState);
      setBroadcastState(broadcastState);
      return () => {
        broadcastListeners.delete(setBroadcastState);
      };
    }, []);
    function setRecipient(id, checked) {
      if (broadcastState.sending) return;
      const excluded2 = new Set(broadcastState.excluded);
      if (checked) excluded2.delete(id);
      else excluded2.add(id);
      updateBroadcast({ excluded: excluded2 });
    }
    function openSettings() {
      setDiscardSettings(false);
      setSettingsDraft(settings.sites);
    }
    function closeSettings() {
      if (JSON.stringify(settingsDraft) !== JSON.stringify(settings.sites)) setDiscardSettings(true);
      else setSettingsDraft(null);
    }
    function selectLayout(id) {
      setSettings({ ...settings, layout: id });
      try {
        saveWebChatSettings({ layout: id });
        setNotice("");
      } catch {
        setNotice("\u5F53\u524D\u5E03\u5C40\u5DF2\u5207\u6362\uFF0C\u672A\u80FD\u4FDD\u5B58\u3002");
      }
    }
    async function broadcast() {
      const original = broadcastState;
      if (original.sending || !original.text.trim()) return;
      const targets = visible.filter((site) => !original.excluded.has(site.id));
      if (!targets.length) return;
      updateBroadcast({ text: "", sending: true, results: /* @__PURE__ */ new Map() });
      setNotice("");
      const completed = await Promise.all(targets.map(async (site) => {
        const dispatch = dispatches.current.get(site.id);
        let result;
        try {
          result = dispatch ? await dispatch(original.text) : { status: "unavailable", message: "\u8BF7\u7B49\u7F51\u9875\u52A0\u8F7D\u5B8C\u6210\u540E\u91CD\u8BD5\u3002" };
        } catch {
          result = uncertainDelivery;
        }
        const outcome = { url: site.url, result };
        const results2 = new Map(broadcastState.results);
        results2.set(site.id, outcome);
        updateBroadcast({ results: results2 });
        return [site.id, outcome];
      }));
      const noneDelivered = completed.every(([, { result }]) => result.status === "blocked" || result.status === "unavailable");
      updateBroadcast({ results: new Map(completed), sending: false, ...noneDelivered ? { text: original.text } : {} });
    }
    return h(
      "section",
      { className: "dsh-multipane", "aria-label": "\u7F51\u9875\u5BF9\u8BDD\u5DE5\u4F5C\u53F0" },
      h(
        "header",
        { className: css("header") },
        h(
          "div",
          { className: css("header-leading") },
          h("h1", { className: css("title") }, "\u8BF7\u5916\u63F4"),
          h(
            "div",
            { className: css("layout"), role: "group", "aria-label": "\u7A97\u53E3\u5E03\u5C40" },
            ...MULTI_WINDOW_PRESETS.map((preset) => button(`${preset.label}\u5E03\u5C40`, {
              key: preset.id,
              title: preset.label,
              "aria-label": `${preset.label}\u5E03\u5C40`,
              "aria-pressed": preset.id === layout.id,
              disabled: sending,
              onClick: () => selectLayout(preset.id)
            }, layoutIcon(h, preset.id)))
          )
        ),
        h(
          "div",
          { className: css("toolbar") },
          button("\u8BBE\u7F6E", { onClick: openSettings, disabled: sending }),
          button(backLabel, { onClick: onBack, title: `\u8FD4\u56DE ${backLabel}` })
        )
      ),
      settingsDraft && h(
        SettingsOverlay,
        { onClose: closeSettings },
        h(
          "section",
          { className: "dsh-comparison__settings", "aria-label": "\u7F51\u9875\u5BF9\u8BDD\u8BBE\u7F6E" },
          h(
            "header",
            { className: "dsh-comparison__settings-heading" },
            h("h2", null, "\u7F51\u9875\u5BF9\u8BDD"),
            button("\u5173\u95ED\u8BBE\u7F6E", { "aria-label": "\u5173\u95ED\u8BBE\u7F6E", onClick: closeSettings }, "\xD7")
          ),
          h(WebChatSitesEditor, {
            value: settingsDraft,
            onChange: setSettingsDraft,
            onCancel: closeSettings,
            discard: discardSettings ? { onDiscard: () => setSettingsDraft(null), onKeepEditing: () => setDiscardSettings(false) } : void 0,
            onSave: (saved) => {
              setSettings(saved);
              setSettingsDraft(null);
              updateBroadcast({ results: /* @__PURE__ */ new Map() });
            }
          })
        )
      ),
      h(
        "div",
        {
          className: css("grid") + " dsh-web-chat__grid",
          "data-layout": layout.id,
          style: { "--qask-columns": layout.columns, "--qask-rows": layout.rows }
        },
        ...Array.from(renderOrder, (id) => {
          const position = positions.get(id);
          if (!position) return null;
          const { site, index } = position;
          return h(WebChatPane, {
            key: id,
            site,
            index,
            visible: index < layout.count,
            browser,
            checked: !excluded.has(id),
            busy: sending,
            toggle: (checked) => setRecipient(id, checked),
            result: resultForSite(results, site),
            dispatches: dispatches.current
          });
        }),
        ...Array.from({ length: layout.count - visible.length }, (_, index) => h(
          "article",
          { key: `blank-${index}`, className: css("pane"), style: { order: visible.length + index } },
          h("div", { className: css("empty") }, button("\u6DFB\u52A0\u7F51\u7AD9", { onClick: openSettings, disabled: sending }))
        ))
      ),
      h(
        "footer",
        { className: css("footer") },
        notice && h("div", { className: css("alert"), role: "status" }, notice),
        h(BroadcastComposer, {
          textOnly: true,
          audienceLabel: "\u7F51\u9875",
          text,
          files: [],
          busy: sending,
          onFilesChange: () => {
          },
          recipients: visible.map((site) => ({ id: site.id, title: site.name })),
          selectedPaneIds: selected.map((site) => site.id),
          onSelectRecipient: setRecipient,
          onTextChange: (text2) => {
            if (!broadcastState.sending) updateBroadcast({ text: text2 });
          },
          onSend: () => {
            void broadcast();
          }
        })
      )
    );
  };
}
export {
  createWebChatWorkbench,
  mountWebChatGuest
};

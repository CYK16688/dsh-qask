import {
  getWebChatAdapter,
  webChatPresets
} from "./chunk-UIW6VIIY.js";
import {
  MULTI_WINDOW_PRESETS
} from "./chunk-42WT64OC.js";
import {
  browserLink
} from "./chunk-IBRBZ4H3.js";
import {
  browserStorage
} from "./chunk-EYO7ZU5X.js";

// ../workbench-ui/src/web-chat-settings.ts
var storageKey = "dsh-multipane.web-chat";
function siteName(url) {
  return new globalThis.URL(url).hostname;
}
function readWebChatSettings() {
  try {
    const saved = JSON.parse(browserStorage()?.getItem(storageKey) ?? "null");
    const layout = MULTI_WINDOW_PRESETS.find((preset) => preset.id === saved?.layout)?.id ?? "dual";
    const sites = [];
    if (Array.isArray(saved?.sites)) {
      const seen = /* @__PURE__ */ new Set();
      for (const site of saved.sites) {
        const url = browserLink(site?.url);
        if (!url || typeof site.id !== "string" || !site.id || seen.has(site.id)) continue;
        seen.add(site.id);
        sites.push({ id: site.id, url, name: typeof site.name === "string" && site.name.trim() || siteName(url) });
      }
    } else if (Array.isArray(saved?.urls)) {
      for (const [index, value] of saved.urls.entries()) {
        const url = browserLink(value);
        if (url) sites.push({ id: `legacy-${index}`, url, name: siteName(url) });
      }
    }
    return { layout, sites };
  } catch {
    return { layout: "dual", sites: [] };
  }
}
function saveWebChatSettings(change) {
  const settings = { ...readWebChatSettings(), ...change };
  const target = browserStorage();
  if (!target) throw new Error("\u65E0\u6CD5\u4FDD\u5B58\u7F51\u9875\u8BBE\u7F6E");
  target.setItem(storageKey, JSON.stringify(settings));
  return settings;
}
function normalizeWebChatSites(sites) {
  return sites.map((site, index) => {
    const url = browserLink(site.url);
    if (!url) throw new Error(`\u7B2C ${index + 1} \u4E2A\u7F51\u7AD9\u9700\u8981\u6709\u6548\u7684 HTTP \u6216 HTTPS \u7F51\u5740\u3002`);
    return { ...site, url, name: site.name.trim() || siteName(url) };
  });
}
function saveWebChatSites(sites) {
  const normalized = normalizeWebChatSites(sites);
  try {
    return saveWebChatSettings({ sites: normalized });
  } catch {
    throw new Error("\u7F51\u9875\u8BBE\u7F6E\u672A\u80FD\u4FDD\u5B58\uFF0C\u8BF7\u91CD\u8BD5\u3002");
  }
}
var field = "dsh-multipane__field";
var button = "dsh-multipane__button";
var nextId = 0;
function createWebChatSitesEditor(React) {
  const h = React.createElement;
  return function WebChatSitesEditor({ onCancel, onSave, value, onChange, discard }) {
    const [localSites, setLocalSites] = React.useState(() => readWebChatSettings().sites);
    const sites = value ?? localSites;
    function setSites(change) {
      if (onChange) onChange(change(sites));
      else setLocalSites(change);
    }
    const [error, setError] = React.useState("");
    function update(id, change) {
      setSites((previous) => previous.map((site) => site.id === id ? { ...site, ...change } : site));
      setError("");
    }
    function append(preset = { name: "", url: "" }) {
      const id = globalThis.crypto?.randomUUID?.() ?? `web-${Date.now()}-${++nextId}`;
      setSites((previous) => [...previous, { id, ...preset }]);
      setError("");
    }
    function move(index, offset) {
      setSites((previous) => {
        const to = index + offset;
        if (to < 0 || to >= previous.length) return previous;
        const result = previous.slice();
        result[index] = previous[to];
        result[to] = previous[index];
        return result;
      });
    }
    function save(event) {
      event.preventDefault();
      let settings;
      try {
        settings = saveWebChatSites(sites);
      } catch (failure) {
        setError(failure.message);
        return;
      }
      onSave?.(settings);
    }
    return h(
      onSave ? "form" : "div",
      {
        className: "dsh-web-chat__settings",
        "aria-label": "\u5E38\u7528\u7F51\u7AD9",
        ...onSave ? { onSubmit: save, noValidate: true } : {}
      },
      h(
        "div",
        { className: "dsh-comparison__settings-fields" },
        h(
          "div",
          { className: "dsh-web-chat__settings-toolbar" },
          h(
            "select",
            {
              className: field,
              "aria-label": "\u9009\u62E9\u5E38\u7528\u7F51\u7AD9",
              value: "",
              onChange: (event) => {
                const preset = webChatPresets.find((site) => site.url === event.currentTarget.value);
                if (preset) append(preset);
              }
            },
            h("option", { value: "", disabled: true }, "\u9009\u62E9\u5E38\u7528\u7F51\u7AD9"),
            ...webChatPresets.map((site) => h("option", { key: site.url, value: site.url }, site.name))
          ),
          h("button", { type: "button", className: button, onClick: () => append() }, "\u6DFB\u52A0\u7F51\u7AD9")
        ),
        sites.length > 0 && h(
          "ol",
          { className: "dsh-web-chat__sites" },
          ...sites.map((site, index) => {
            const label = site.name.trim() || `\u7F51\u7AD9 ${index + 1}`;
            const url = browserLink(site.url);
            const mode = url && (getWebChatAdapter(url).autoSend ? "\u53EF\u76F4\u63A5\u53D1\u9001" : "\u4EC5\u586B\u5165");
            const control = (action, icon, onClick, disabled = false) => h("button", {
              type: "button",
              className: button + " dsh-multipane__button--icon",
              "aria-label": action + " " + label,
              title: action,
              disabled,
              onClick
            }, icon);
            return h(
              "li",
              { key: site.id, className: "dsh-web-chat__site" },
              h("label", null, "\u540D\u79F0", h("input", {
                className: field,
                "aria-label": `\u7F51\u7AD9 ${index + 1} \u540D\u79F0`,
                value: site.name,
                placeholder: "\u7F51\u7AD9\u540D\u79F0",
                onChange: (event) => update(site.id, { name: event.currentTarget.value })
              })),
              h("label", null, "\u7F51\u5740", h("input", {
                className: field,
                type: "url",
                "aria-label": `\u7F51\u7AD9 ${index + 1} \u7F51\u5740`,
                value: site.url,
                placeholder: "https://\u2026",
                autoComplete: "off",
                spellCheck: false,
                onChange: (event) => update(site.id, { url: event.currentTarget.value })
              })),
              h(
                "div",
                { className: "dsh-web-chat__site-controls" },
                mode && h("small", null, mode),
                control("\u4E0A\u79FB", "\u2191", () => move(index, -1), index === 0),
                control("\u4E0B\u79FB", "\u2193", () => move(index, 1), index === sites.length - 1),
                control("\u79FB\u9664", "\xD7", () => {
                  setSites((previous) => previous.filter((item) => item.id !== site.id));
                  setError("");
                })
              )
            );
          })
        )
      ),
      onSave && h(
        "div",
        { className: "dsh-comparison__settings-actions" },
        error && h("span", { className: "dsh-multipane__alert", role: "alert" }, error),
        discard && h("span", { role: "alert" }, "\u6709\u672A\u4FDD\u5B58\u7684\u4FEE\u6539\u3002"),
        h("button", { type: "button", className: button, onClick: discard?.onDiscard ?? onCancel }, discard ? "\u653E\u5F03\u4FEE\u6539" : "\u53D6\u6D88"),
        discard && h("button", { type: "button", className: button, onClick: discard.onKeepEditing }, "\u7EE7\u7EED\u7F16\u8F91"),
        h("button", { type: "submit", className: button + " dsh-multipane__button--primary" }, "\u4FDD\u5B58\u7F51\u7AD9")
      )
    );
  };
}

export {
  readWebChatSettings,
  saveWebChatSettings,
  normalizeWebChatSites,
  saveWebChatSites,
  createWebChatSitesEditor
};

// src/locale.ts
var messages = typeof __QASK_EN_MESSAGES__ === "undefined" ? {} : __QASK_EN_MESSAGES__;
var errors = typeof __QASK_EN_ERRORS__ === "undefined" ? {} : __QASK_EN_ERRORS__;
var placeholder = /\{(\d+)\}/g;
var readHostLanguage;
function setWorkbenchLanguage(readLanguage) {
  readHostLanguage = readLanguage;
}
function isWorkbenchEnglish() {
  const language = readHostLanguage?.() ?? globalThis.document?.documentElement?.lang;
  return /^en(?:$|[-_])/i.test(language ?? "");
}
function interpolate(template, values) {
  return values.length ? template.replace(placeholder, (token, index) => Number(index) < values.length ? String(values[Number(index)]) : token) : template;
}
function translateMessage(key, ...values) {
  const template = isWorkbenchEnglish() && Object.hasOwn(messages, key) ? messages[key] : key;
  return interpolate(template, values);
}
function escapePattern(value) {
  return value.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&");
}
var errorPatterns = Object.entries(errors).flatMap(([source, target]) => {
  const variables = [...source.matchAll(placeholder)];
  if (!variables.length) return [];
  let position = 0;
  let pattern = "^";
  for (const variable of variables) {
    pattern += escapePattern(source.slice(position, variable.index)) + "([\\s\\S]*?)";
    position = variable.index + variable[0].length;
  }
  pattern += escapePattern(source.slice(position)) + "$";
  return [{ pattern: new RegExp(pattern), target, indices: variables.map((variable) => Number(variable[1])) }];
});
function translateDiagnostic(message) {
  if (!isWorkbenchEnglish() || !new RegExp("\\p{Script=Han}", "u").test(message)) return message;
  if (Object.hasOwn(messages, message)) return messages[message];
  if (Object.hasOwn(errors, message)) return errors[message];
  for (const { pattern, target, indices } of errorPatterns) {
    const match = pattern.exec(message);
    if (!match) continue;
    const values = [];
    indices.forEach((index, position) => {
      const value = match[position + 1];
      values[index] = Object.hasOwn(messages, value) ? messages[value] : value;
    });
    return interpolate(target, values);
  }
  return message;
}
var feedbackKeys = /* @__PURE__ */ new Set([
  "message",
  "notice",
  "reason",
  "branchReason",
  "error",
  "warning",
  "gitWarning",
  "cleanupNote",
  "note",
  "detail",
  "waitReason",
  "failureLabel"
]);
var generatedLabels = /* @__PURE__ */ new Set(["\u4E3B\u7EBF", "\u539F\u4E3B\u7EBF", "\u5176\u4ED6\u7A97\u53E3", "\u5DE5\u4F5C\u6811"]);
function translateGeneratedLabel(value, generated) {
  if (generated !== true) {
    if (!generated || typeof generated !== "object") return value;
    const suffix = generated.suffix === "restored" ? " \xB7 \u6062\u590D" : generated.suffix === "old-worktree" ? " \xB7 \u65E7\u5DE5\u4F5C\u6811" : void 0;
    if (!suffix || !value.endsWith(suffix)) return value;
    const base = value.slice(0, -suffix.length);
    const label = generated.base ? translateGeneratedLabel(base, generated.base) : base;
    return generated.suffix === "restored" ? `${label} \xB7 ${translateMessage("\u6062\u590D")}` : translateMessage("{0} \xB7 \u65E7\u5DE5\u4F5C\u6811", label);
  }
  if (generatedLabels.has(value)) return messages[value] ?? errors[value] ?? value;
  const window = /^窗口 (\d+)$/u.exec(value);
  if (window) return translateMessage("\u7A97\u53E3 {0}", window[1]);
  const group = /^(\d+) 窗口工作台$/u.exec(value);
  if (group) return translateMessage("{0} \u7A97\u53E3\u5DE5\u4F5C\u53F0", group[1]);
  return value;
}
function parseLocalizedReply(text) {
  if (!isWorkbenchEnglish()) return JSON.parse(text);
  return JSON.parse(text, (key, value) => {
    if (value?.generatedTitle && typeof value.title === "string") {
      value.title = translateGeneratedLabel(value.title, value.generatedTitle);
    }
    return typeof value === "string" && feedbackKeys.has(key) ? translateDiagnostic(value) : value;
  });
}

export {
  setWorkbenchLanguage,
  isWorkbenchEnglish,
  translateMessage,
  translateDiagnostic,
  parseLocalizedReply
};

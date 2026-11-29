import {
  ComparisonError
} from "./chunk-L7R7BN3I.js";

// src/model-catalog.ts
function sessionControllerOf(ctx) {
  const service = ctx.sessionController ?? ctx.get?.("sessionController");
  if (service?.resolveAgent === void 0) {
    throw new ComparisonError("unavailable", "the sessionController service is unavailable", 503);
  }
  return service;
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
var timedOut = Symbol("timed out");
async function waitFor(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(timedOut), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
function modelValidationTimeoutMs() {
  const value = Number(process.env.MULTIPANE_TIMEOUT_MS);
  return Number.isSafeInteger(value) && value > 0 && value <= 2147483647 ? value : 15e3;
}
async function validateComparisonModel(ctx, selection) {
  const registry = ctx.get?.("llm");
  if (typeof registry?.listModels !== "function" && typeof registry?.resolveCallConfig !== "function" && typeof registry?.resolveModelInfo !== "function") {
    throw new ComparisonError("unavailable", "\u5F53\u524D DSH \u65E0\u6CD5\u6821\u9A8C\u6307\u5B9A\u6A21\u578B\u3002\u8BF7\u5C06\u4F9B\u5E94\u5546\u548C\u6A21\u578B\u7559\u7A7A\uFF0C\u4F7F\u7528\u9ED8\u8BA4\u6A21\u578B\u3002", 503);
  }
  const { provider, model } = selection;
  async function check() {
    if (typeof registry?.listModels === "function") {
      const models = await registry.listModels(provider);
      if (!models.some((entry) => entry.id === model)) throw new Error("\u8BE5\u6A21\u578B\u4E0D\u5728\u4F9B\u5E94\u5546\u7684 DSH \u6A21\u578B\u5217\u8868\u4E2D\u3002");
    }
    if (typeof registry?.resolveCallConfig === "function") await registry.resolveCallConfig({ provider, model });
    else if (typeof registry?.resolveModelInfo === "function") await registry.resolveModelInfo(provider, model);
  }
  let result;
  try {
    result = await waitFor(check(), modelValidationTimeoutMs());
  } catch (error) {
    throw new ComparisonError("bad-request", `\u6A21\u578B\u300C${provider}/${model}\u300D\u4E0D\u53EF\u7528\u3002${errorMessage(error)}`);
  }
  if (result === timedOut) throw new ComparisonError("unavailable", "\u6821\u9A8C\u6A21\u578B\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u3002", 503);
}

export {
  sessionControllerOf,
  validateComparisonModel
};

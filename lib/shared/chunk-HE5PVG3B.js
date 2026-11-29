import {
  isNativeSubagent
} from "./chunk-OPNT2DWE.js";
import {
  ComparisonError
} from "./chunk-L7R7BN3I.js";
import {
  BRAND_NAME
} from "./chunk-FSEVUXQS.js";
import {
  verifiedTestStatus
} from "./chunk-CTT3AUG3.js";

// ../workbench-core/src/comparison-tools.ts
var result = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
};
var object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
function summarizeResult(result2) {
  const round = result2.roundDiff;
  return {
    id: result2.id,
    status: result2.status,
    replies: result2.replies.map((reply) => reply.slice(0, 1e4)),
    tests: result2.tests.map((test) => ({
      command: test.command,
      status: verifiedTestStatus(test),
      output: test.output.slice(0, 4e3),
      ...test.provenance ? { provenance: test.provenance } : {},
      ...test.note ? { note: test.note } : {}
    })),
    ...round ? { roundDiff: {
      ...round.files ? { files: round.files } : {},
      ...round.note !== void 0 ? { note: round.note } : {},
      ...round.truncated !== void 0 ? { truncated: round.truncated } : {}
    } } : {},
    ...result2.files ? { files: result2.files } : {},
    ...result2.note !== void 0 ? { note: result2.note } : {}
  };
}
function currentUserRequest(events) {
  let userSeq;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.type === "turn/end") return;
    if (event.type === "turn/start") return userSeq;
    if (userSeq === void 0 && event.type === "user/message" && event.surfaceOp === "append" && event.data.source?.kind === "user") userSeq = event.seq;
  }
}
function createComparisonTools(service) {
  const definitions = [];
  const tools = { register: (tool) => definitions.push(tool) };
  tools.register({
    name: "start_comparison",
    description: "\u6253\u5F00\u300C" + BRAND_NAME + "\u300D\u539F\u751F\u4F1A\u8BDD\u5DE5\u4F5C\u53F0\uFF0C\u8BA9\u72EC\u7ACB\u7A97\u53E3\u5206\u522B\u7ED9\u65B9\u6848\u3001\u590D\u6838\u6216\u8BD5\u505A\u3002\u6839\u636E\u5F53\u524D\u4F1A\u8BDD\u7684 Agent \u53D1\u8D77\u8BBE\u7F6E\u5224\u65AD\u7528\u6237\u610F\u56FE\u3002\u6309\u4E0A\u4E0B\u6587\u4E2D\u7684\u5DF2\u4FDD\u5B58\u9884\u8BBE\u540D\u79F0\u9009\u62E9 ID\uFF0C\u6216\u7701\u7565 presetId \u4F7F\u7528\u9ED8\u8BA4\u9884\u8BBE\u3002\u4E3B\u7EBF\u4FDD\u7559\u5728\u7B2C\u4E00\u683C\uFF0C\u65B0\u589E\u7A97\u53E3\u7EE7\u627F\u53EF\u7528\u7684\u5DF2\u5B8C\u6210\u4E0A\u4E0B\u6587\u3002\u8FD4\u56DE waiting_layout \u6216 waiting_source \u540E\uFF0C\u8BF7\u7B80\u77ED\u544A\u77E5\u7528\u6237\u6B63\u5728\u7B49\u5F85\u5E03\u5C40\u786E\u8BA4\u6216\u4E3B\u7EBF\u5B8C\u6210\uFF0C\u7136\u540E\u7ED3\u675F\u5F53\u524D\u56DE\u5408\u3002",
    parameters: object({
      question: { type: "string", description: "\u672C\u6B21\u8981\u4EA4\u7ED9\u65B0\u589E\u7A97\u53E3\u7684\u5177\u4F53\u95EE\u9898\uFF0C\u6CBF\u7528\u5DF2\u6709\u4E0A\u4E0B\u6587\u3002\u4EC5\u8981\u6C42\u6253\u5F00\u4E14\u6CA1\u6709\u5177\u4F53\u95EE\u9898\u65F6\u4F20\u7A7A\u5B57\u7B26\u4E32\u3002" },
      presetId: { type: "string", description: "\u5F53\u524D\u8FD0\u884C\u4E0A\u4E0B\u6587\u4E2D\u7528\u6237\u5DF2\u4FDD\u5B58\u7684\u9884\u8BBE ID\u3002\u7701\u7565\u65F6\u4F7F\u7528\u9ED8\u8BA4\u9884\u8BBE\u3002" },
      windowCount: {
        type: "integer",
        minimum: 2,
        maximum: 6,
        description: "\u672C\u6B21\u7A97\u6570\uFF0C\u5305\u542B\u7B2C\u4E00\u683C\u4E3B\u7EBF\u3002\u4F8B\u5982\u9700\u8981 2 \u8DEF\u5916\u63F4\u65F6\u586B 3\u3002\u6CA1\u6709\u7279\u5B9A\u8981\u6C42\u65F6\u7701\u7565\uFF0C\u6CBF\u7528\u7528\u6237\u4E0A\u6B21\u9009\u62E9\u6216\u9ED8\u8BA4\u9884\u8BBE\u3002"
      }
    }, ["question"]),
    output: result,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      if (!exec.sessionId) throw new Error("\u65B9\u6848\u5BF9\u6BD4\u9700\u8981\u5F53\u524D\u4F1A\u8BDD\u3002");
      exec.signal?.throwIfAborted();
      if (exec.isSubagent) throw new Error("\u8BF7\u7531\u4E3B\u4F1A\u8BDD\u6839\u636E\u7528\u6237\u8BF7\u6C42\u53D1\u8D77\u65B9\u6848\u5BF9\u6BD4\u3002");
      if (typeof exec.callId !== "string" || !exec.callId.trim()) throw new Error("\u65E0\u6CD5\u786E\u8BA4 \u5DE5\u5177\u8C03\u7528\u6807\u8BC6\u3002");
      const sourceSessionId = exec.sessionId;
      if (typeof args?.question !== "string" || args.presetId !== void 0 && typeof args.presetId !== "string") {
        throw new Error("\u9700\u8981\u6709\u6548\u7684\u5BF9\u6BD4\u95EE\u9898\u548C\u9884\u8BBE\u3002");
      }
      const requestSeq = currentUserRequest(exec.events);
      if (requestSeq === void 0) throw new Error("\u8BF7\u4ECE\u5F53\u524D\u4F1A\u8BDD\u7684\u7528\u6237\u8BF7\u6C42\u53D1\u8D77\u65B9\u6848\u5BF9\u6BD4\u3002");
      const run = await service.start(
        {
          sourceSessionId,
          question: args.question,
          presetId: args.presetId,
          ...args.windowCount === void 0 ? {} : { windowCount: args.windowCount },
          ...service.native.canCreateWorkbench?.() ? { nativeWorkbench: true, requireGitChoice: true } : {}
        },
        { kind: "tool", key: `${sourceSessionId}:${requestSeq}`, callId: exec.callId }
      );
      const waitingLayout = run.phase === "waiting_layout";
      return {
        runId: run.id,
        phase: run.phase,
        question: run.question,
        routes: run.routes.map((r) => ({ id: r.id, title: r.title, ...r.model ? { model: r.model } : {} })),
        next: waitingLayout ? "\u5DF2\u767B\u8BB0\u591A\u7A97\u53E3\u5DE5\u4F5C\u53F0\uFF0C\u6B63\u7B49\u7528\u6237\u5728\u754C\u9762\u786E\u8BA4\u7A97\u53E3\u5E03\u5C40\uFF1B\u786E\u8BA4\u540E\u624D\u4F1A\u521B\u5EFA\u4E0A\u4E0B\u6587\u3001\u5DE5\u4F5C\u6811\u5E76\u5F00\u59CB\u3002\u8BF7\u7ED3\u675F\u5F53\u524D\u56DE\u5408\u3002" : "\u5DF2\u767B\u8BB0\u591A\u7A97\u53E3\u5DE5\u4F5C\u53F0\u3002\u8BF7\u7ED3\u675F\u5F53\u524D\u56DE\u5408\uFF0C\u7CFB\u7EDF\u4F1A\u4ECE\u5DF2\u5B8C\u6210\u7684\u4E0A\u4E0B\u6587\u51C6\u5907\u65B0\u589E\u7A97\u53E3\u3002"
      };
    }
  });
  tools.register({
    name: "get_comparison",
    description: "\u8BFB\u53D6\u672C\u4EFB\u52A1\u65B9\u6848\u5BF9\u6BD4\u7684\u9010\u8DEF\u72B6\u6001\u3001\u539F\u59CB\u56DE\u7B54\u6458\u8981\u3001\u6D4B\u8BD5\u8BC1\u636E\u548C\u91C7\u7EB3\u60C5\u51B5\u3002\u4E0D\u4F1A\u542F\u52A8\u3001\u91CD\u8BD5\u6216\u91C7\u7EB3\u7ED3\u679C\u3002\u82E5\u8FD4\u56DE waiting_source\uFF0C\u7ED3\u675F\u5F53\u524D\u56DE\u5408\u540E\u518D\u67E5\u770B\uFF1B\u4E0D\u8981\u963B\u585E\u7B49\u5F85\u3002",
    parameters: object({ runId: { type: "string", description: "start_comparison \u8FD4\u56DE\u7684\u6279\u6B21 ID\u3002" } }, ["runId"]),
    output: result,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const sessionId = exec.sessionId;
      if (!sessionId || typeof args?.runId !== "string" || !args.runId.trim()) throw new Error("\u9700\u8981\u5F53\u524D\u4F1A\u8BDD\u548C\u6709\u6548\u6279\u6B21\u3002");
      exec.signal?.throwIfAborted();
      const known = await service.list(sessionId, void 0, true);
      if (!known.runs.some((r) => r.id === args.runId)) throw new Error("\u6B64\u6279\u6B21\u4E0D\u5C5E\u4E8E\u5F53\u524D\u4EFB\u52A1\u3002");
      const run = await service.get(args.runId);
      const mainline = run.mainline;
      const applied = run.appliedResult;
      const continuedAfterApply = applied && (!run.selection || run.selection.sessionId === (applied.targetSessionId ?? run.sourceSessionId));
      const verification = applied?.verification;
      const exitCode = verification?.evidence?.provenance?.exitCode;
      return {
        runId: run.id,
        phase: run.phase,
        question: run.question,
        ...run.selection ? { selectedRouteId: run.selection.routeId } : {},
        ...applied ? { appliedResult: {
          routeId: applied.routeId,
          resultId: applied.resultId,
          appliedAt: applied.appliedAt,
          ...verification ? { verification: {
            status: verification.status,
            ...verification.command ? { command: verification.command } : {},
            ...exitCode !== void 0 ? { exitCode } : {},
            ...verification.verifiedAt ? { verifiedAt: verification.verifiedAt } : {},
            ...verification.note ? { note: verification.note } : {}
          } } : {}
        } } : {},
        ...run.error !== void 0 ? { error: run.error } : {},
        ...mainline ? { mainline: {
          sessionId: mainline.sessionId,
          title: mainline.title,
          phase: mainline.phase,
          children: mainline.children,
          childrenKnown: mainline.childrenKnown,
          ...mainline.model ? { model: mainline.model } : {},
          ...mainline.note !== void 0 ? { note: mainline.note } : {},
          ...mainline.result ? { result: summarizeResult(mainline.result) } : {}
        } } : {},
        routes: run.routes.map((r) => ({
          id: r.id,
          title: r.title,
          phase: r.phase,
          ...r.model ? { model: r.model } : {},
          ...r.error !== void 0 ? { error: r.error } : {},
          ...r.result ? { result: summarizeResult(r.result) } : {}
        })),
        next: run.phase === "waiting_source" ? "\u5148\u7ED3\u675F\u5F53\u524D\u56DE\u5408\uFF0C\u5019\u9009\u624D\u80FD\u4ECE\u5B8C\u6574\u4E0A\u4E0B\u6587\u5F00\u59CB\u3002" : continuedAfterApply ? "\u9009\u5B9A\u6539\u52A8\u5DF2\u5E26\u56DE\u539F\u4E3B\u7EBF\u3002\u8BF7\u5728\u539F\u4E3B\u7EBF\u6839\u636E\u7528\u6237\u7684\u540E\u7EED\u8981\u6C42\u7EE7\u7EED\u3002" : run.selection ? "\u8BF7\u5728\u5DF2\u91C7\u7EB3\u7A97\u53E3\u7684\u4F1A\u8BDD\u548C\u5DE5\u4F5C\u76EE\u5F55\u4E2D\u7EE7\u7EED\u3002" : "\u8BF7\u7528\u6237\u5728\u7ED3\u679C\u5361\u9009\u62E9\u4E00\u8DEF\u7EE7\u7EED\u3002"
      };
    }
  });
  return definitions;
}

// src/comparison-tools.ts
async function resolvePreset(service, args) {
  const input = args;
  if (input?.presetName === void 0) return args;
  if (typeof input.presetName !== "string" || !input.presetName.trim() || input.presetId !== void 0) {
    throw new ComparisonError("bad-request", "\u8BF7\u63D0\u4F9B\u4E00\u4E2A\u9884\u8BBE\u540D\u79F0\u6216\u4E00\u4E2A\u9884\u8BBE ID\u3002");
  }
  const name = input.presetName.trim();
  const matches = (await service.settings()).presets.filter((preset) => preset.name === name);
  if (matches.length !== 1) {
    throw new ComparisonError("needs-configuration", matches.length ? "\u6709\u591A\u4E2A\u540C\u540D\u9884\u8BBE\uFF0C\u8BF7\u5728\u300C\u8BF7\u5916\u63F4\u300D\u4E2D\u9009\u62E9\u3002" : "\u627E\u4E0D\u5230\u6307\u5B9A\u7684\u9884\u8BBE\uFF0C\u8BF7\u6838\u5BF9\u540D\u79F0\u3002");
  }
  return { ...input, presetId: matches[0].id };
}
function registerComparisonTools(scope, service) {
  const tools = scope.get?.("tools") ?? scope.tools;
  if (!tools?.register) return;
  service.native.activateTools(scope);
  const [start, read] = createComparisonTools(service);
  let automatic = "explicit";
  const stepAccess = /* @__PURE__ */ new WeakMap();
  function accessForStep(context) {
    let access = stepAccess.get(context);
    if (!access) {
      access = service.store.readToolAccess();
      stepAccess.set(context, access);
    }
    return access;
  }
  async function available(context, startTool) {
    const { agent, signal } = context;
    const sessionId = agent?.session?.header?.id;
    if (!sessionId || signal.aborted) return false;
    try {
      if (isNativeSubagent(agent)) return false;
      const access = await accessForStep(context);
      if (signal.aborted || access.restrictedSessions.has(sessionId)) return false;
      if (!startTool) return access.resultSessions.has(sessionId);
      automatic = access.automatic;
      return automatic !== "manual";
    } catch {
      return false;
    }
  }
  const execution = (exec) => ({
    sessionId: exec.agent?.session?.header?.id,
    events: exec.agent?.session?.snapshotEvents?.() ?? [],
    isSubagent: isNativeSubagent(exec.agent),
    callId: exec.callId,
    signal: exec.signal
  });
  tools.register({
    ...start,
    get description() {
      const use = "\u7528\u6237\u660E\u786E\u8981\u6C42\u5176\u4ED6\u6A21\u578B\u6216\u72EC\u7ACB\u7A97\u53E3\u53E6\u884C\u51FA\u65B9\u6848\u3001\u590D\u6838\u6216\u5E76\u884C\u8BD5\u505A\u65F6\uFF0C\u6253\u5F00\u300C\u8BF7\u5916\u63F4\u300D\u3002\u540C\u4E00\u4F1A\u8BDD\u91CC\u7684\u65B9\u6848\u8BA8\u8BBA\u7531\u5F53\u524D\u4F1A\u8BDD\u56DE\u7B54\u3002";
      return automatic === "proactive" ? use + "\u53EA\u6709\u72EC\u7ACB\u9A8C\u8BC1\u53EF\u80FD\u6539\u53D8\u5173\u952E\u51B3\u7B56\u65F6\u624D\u4E3B\u52A8\u53D1\u8D77\u3002" : use;
    },
    parameters: { ...start.parameters, properties: {
      ...start.parameters.properties,
      question: { type: "string", description: "\u4EA4\u7ED9\u72EC\u7ACB\u7A97\u53E3\u7684\u95EE\u9898\u548C\u7528\u6237\u7EA6\u675F\u3002\u53EA\u8981\u6C42\u6253\u5F00\u65F6\u4F20\u7A7A\u5B57\u7B26\u4E32\u3002" },
      presetName: { type: "string", description: "\u7528\u6237\u6307\u5B9A\u7684\u9884\u8BBE\u540D\u79F0\u3002\u7701\u7565\u65F6\u4F7F\u7528\u9ED8\u8BA4\u9884\u8BBE\u3002" },
      presetId: { type: "string", description: "\u5DF2\u77E5\u7684\u9884\u8BBE ID\u3002" }
    } },
    execute: async (args, exec) => {
      const context = execution(exec);
      context.signal?.throwIfAborted();
      if (context.isSubagent) throw new ComparisonError("forbidden", "\u8BF7\u7531\u4E3B\u4F1A\u8BDD\u6839\u636E\u7528\u6237\u8BF7\u6C42\u53D1\u8D77\u65B9\u6848\u5BF9\u6BD4\u3002");
      return start.execute(await resolvePreset(service, args), context);
    }
  }, { when: (context) => available(context, true) });
  tools.register({
    ...read,
    execute: (args, exec) => read.execute(args, execution(exec))
  }, { when: (context) => available(context, false) });
}

export {
  registerComparisonTools
};

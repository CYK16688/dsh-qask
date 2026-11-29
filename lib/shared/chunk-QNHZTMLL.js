import {
  TEST_CHECKOUT_RECORD
} from "./chunk-CTT3AUG3.js";
import {
  platformName
} from "./chunk-VUQK5XXH.js";

// ../workbench-core/src/broadcast-results.ts
import { isAbsolute, relative, resolve, sep } from "node:path";

// ../workbench-core/src/safe-git.ts
import { execFile, spawn } from "node:child_process";
import { devNull } from "node:os";
var DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
var DEFAULT_TIMEOUT_MS = 18e4;
var GUARD_ARGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=" + devNull,
  "-c",
  "core.protectHFS=true",
  "-c",
  "core.protectNTFS=true",
  "-c",
  "apply.ignoreWhitespace=no"
];
var RAW_CHECKOUT_ARGS = [
  // Plumbing in the snapshot vault uses a consistent byte representation.
  "-c",
  "core.filemode=true",
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.safecrlf=false"
];
function guardedArgs(args, options) {
  return [...GUARD_ARGS, ...options.honorCheckoutConfig ? [] : RAW_CHECKOUT_ARGS, ...args];
}
function safeGitEnv(options = {}) {
  const env = { ...process.env, LC_ALL: "C" };
  for (const name of Object.keys(env)) {
    if (name.toUpperCase().startsWith("GIT_")) delete env[name];
  }
  if (!options.includeUserConfig) {
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = devNull;
  }
  env.GIT_NO_REPLACE_OBJECTS = "1";
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_ALLOW_PROTOCOL = "file";
  if (options.env) Object.assign(env, options.env);
  return env;
}
function runGit(cwd, args, options = {}) {
  const env = safeGitEnv(options);
  return new Promise((resolve2, reject) => {
    const child = execFile("git", guardedArgs(args, options), {
      cwd,
      env,
      encoding: "buffer",
      maxBuffer: options.maxBytes ?? DEFAULT_MAX_BYTES,
      timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
      windowsHide: true
    }, (error, stdout, stderr) => {
      if (error === null) {
        resolve2(stdout);
        return;
      }
      const failure = new Error(`Git ${args[0]}: ${stderr.toString().trim() || error.message}`);
      const code = error.code;
      if (typeof code === "number" || typeof code === "string") failure.code = code;
      if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && Buffer.isBuffer(stdout)) failure.partial = stdout;
      reject(failure);
    });
    child.stdin?.on("error", () => void 0);
    child.stdin?.end(options.input);
  });
}
function runGitWithCode(cwd, args, options = {}) {
  const env = safeGitEnv(options);
  return new Promise((resolve2, reject) => {
    const child = execFile("git", guardedArgs(args, options), {
      cwd,
      env,
      encoding: "buffer",
      maxBuffer: options.maxBytes ?? DEFAULT_MAX_BYTES,
      timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
      windowsHide: true
    }, (error, stdout) => {
      if (error === null) {
        resolve2({ stdout, code: 0 });
        return;
      }
      const code = error.code;
      if (typeof code === "number") {
        resolve2({ stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0), code });
        return;
      }
      reject(new Error(`Git ${args[0]}: ${error.message}`));
    });
    child.stdin?.on("error", () => void 0);
    child.stdin?.end(options.input);
  });
}
function streamGitOutput(cwd, args, consume, options = {}) {
  return new Promise((resolve2, reject) => {
    const child = spawn("git", guardedArgs(args, options), {
      cwd,
      env: safeGitEnv(options),
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    let failure;
    const stop = (error) => {
      if (failure !== void 0) return;
      failure = error;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop(new Error(`Git ${args[0]} timed out`)), options.timeout ?? DEFAULT_TIMEOUT_MS);
    timer.unref();
    child.stdout.on("data", (chunk) => {
      if (failure !== void 0) return;
      try {
        consume(chunk);
      } catch (error) {
        stop(error);
      }
    });
    child.stdout.once("error", stop);
    child.once("error", (error) => {
      failure ??= error;
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (failure !== void 0) reject(failure);
      else if (code !== 0) reject(new Error(`Git ${args[0]} exited with status ${code}`));
      else resolve2();
    });
  });
}
async function runGitText(cwd, args, options = {}) {
  return (await runGit(cwd, args, options)).toString("utf8").replace(/\r?\n$/, "");
}

// ../workbench-core/src/broadcast-results.ts
function contentText(content) {
  if (!Array.isArray(content)) return null;
  const parts = content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text);
  return parts.length ? parts.join("\n") : null;
}
var shellTools = /* @__PURE__ */ new Set(["bash", "pwsh", "shell", "terminal"]);
var testInvocation = "(?:pytest|vitest|jest|ctest|rspec|node\\s+--test|(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?test|(?:go|cargo|swift|dotnet)\\s+test|python\\d*\\s+-m\\s+(?:pytest|unittest)|make\\s+test)(?=$|[\\s;&|<>])";
var knownTest = new RegExp("(?:^|[\\s;&|])" + testInvocation);
var directTest = new RegExp("^" + testInvocation);
function testCommand(data, expected) {
  if (!data.name || !shellTools.has(data.name)) return;
  try {
    const args = typeof data.arguments === "string" ? JSON.parse(data.arguments) : data.arguments;
    const command = typeof args?.command === "string" ? args.command.trim() : "";
    const configured = Boolean(command) && command === expected?.trim();
    if (!configured && !knownTest.test(command)) return;
    const standalone = (configured || directTest.test(command)) && !/[;&|<>()`$!#\r\n]/.test(command);
    return { command, standalone };
  } catch {
  }
}
function nativeCwd(value) {
  return typeof value === "string" && isAbsolute(value) && !/[\0\r\n]/.test(value) ? value : void 0;
}
function processExitCode(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 255 ? value : void 0;
}
function finishTest(test, jobExit) {
  const { evidence, result } = test;
  if (!result) return evidence;
  const { message, seq, meta } = result;
  const output = contentText(message.content) ?? "";
  const witnessed = test.witnessed?.cwd === nativeCwd(meta?.cwd) ? test.witnessed : void 0;
  const toolExit = processExitCode(meta?.exitCode) ?? witnessed?.exitCode;
  const conflicting = witnessed && toolExit !== witnessed.exitCode || jobExit === null || jobExit !== void 0 && toolExit !== void 0 && jobExit !== toolExit;
  const exitCode = conflicting ? void 0 : toolExit ?? jobExit ?? void 0;
  const status = !evidence.provenance.standalone || exitCode === void 0 || exitCode === 0 && message.isError ? "reported" : exitCode === 0 ? "passed" : "failed";
  const note = !evidence.provenance.standalone ? "\u547D\u4EE4\u5305\u542B\u7EC4\u5408\u3001\u5305\u88C5\u6216\u5176\u4ED6\u64CD\u4F5C\uFF0C\u65E0\u6CD5\u5355\u72EC\u786E\u8BA4\u6D4B\u8BD5\u9000\u51FA\u72B6\u6001\u3002" : conflicting || exitCode === 0 && message.isError ? "\u539F\u751F\u9000\u51FA\u8BB0\u5F55\u4E0D\u4E00\u81F4\u3002" : exitCode === void 0 ? platformName() + " \u672A\u8BB0\u5F55\u8BE5\u547D\u4EE4\u7684\u8FDB\u7A0B\u9000\u51FA\u7801\u3002" : void 0;
  return {
    ...evidence,
    status,
    output: output.length > 12e3 ? `${output.slice(0, 12e3)}
\u2026\uFF08\u8F93\u51FA\u5DF2\u622A\u65AD\uFF09` : output,
    provenance: {
      ...evidence.provenance,
      cwd: nativeCwd(meta?.cwd) ?? evidence.provenance.cwd,
      resultSeq: seq,
      exitCode,
      ...witnessed && !conflicting ? { checkout: witnessed.checkout } : {}
    },
    ...note ? { note } : {}
  };
}
function broadcastMessageMatches(message, requestId, messageId) {
  return message.source?.rpcId === requestId || message.id === `msg-${requestId}` || messageId !== void 0 && message.id === messageId;
}
function readBroadcastProgress(events, requestId, messageId, options = {}) {
  let currentTurn;
  let targetTurn;
  let userMessages = 0;
  let status = "running";
  let laterTurn = false;
  let sharedTurn = false;
  let effectiveText;
  let changeSeq;
  let cancelled = false;
  const inbox = { "next-turn": [], "next-step": [] };
  const matches = (message2) => broadcastMessageMatches(message2, requestId, messageId);
  let model;
  const replies = [];
  const tests = /* @__PURE__ */ new Map();
  const jobs = /* @__PURE__ */ new Map();
  const jobExits = /* @__PURE__ */ new Map();
  let cwd = nativeCwd(options.initialCwd);
  for (const event of events) {
    const data = event?.data;
    if (!data) continue;
    const message2 = data.message ?? data;
    if (event.type === "working-directory/change") cwd = nativeCwd(data.cwd);
    if (event.type === "job/settled" && data.owner === options.sessionId && options.sessionId && data.jobId && data.cause === "producer" && data.producerReported === true) {
      const callId = jobs.get(data.jobId);
      const settledCallId = data.toolCall?.subCallId ?? data.toolCall?.callId;
      const match = /^exit code: (\d+)$/.exec(data.detail ?? "");
      const exit = match && processExitCode(Number(match[1]));
      if (callId && (!settledCallId || settledCallId === callId) && typeof exit === "number") {
        const previous = jobExits.get(callId);
        jobExits.set(callId, previous === void 0 || previous === exit ? exit : null);
      }
    }
    if (event.type === "agent/inbox/spliced" && (data.target === "next-turn" || data.target === "next-step") && typeof data.start === "number" && Array.isArray(data.inserted)) {
      const removed = inbox[data.target].splice(data.start, data.removedCount ?? 0, ...data.inserted);
      if (removed.some(matches) && data.outcome === "canceled") cancelled = true;
      if (data.inserted.some(matches)) cancelled = false;
      continue;
    }
    if (event.type === "turn/start") {
      if (targetTurn !== void 0 && data.turn !== targetTurn) laterTurn = true;
      currentTurn = data.turn;
      userMessages = 0;
    }
    if (event.type === "user/message" && message2.source?.kind === "user") {
      const match = matches(message2);
      if (!match || !options.wholeTurn) userMessages++;
      if (match) {
        targetTurn = data.turn ?? currentTurn;
        effectiveText = contentText(message2.content) ?? "";
      }
      if (targetTurn !== void 0 && (data.turn ?? currentTurn) === targetTurn) sharedTurn ||= userMessages > 1;
    }
    if (targetTurn === void 0 || (data.turn ?? currentTurn) !== targetTurn) continue;
    const seq = typeof event.seq === "number" ? event.seq : void 0;
    if (event.type === "assistant/message") {
      if (typeof message2.source?.model === "string") model = message2.source.model;
      const text = contentText(message2.content);
      if (text !== null) replies.push(text);
    } else if (event.type === "tool/call" || event.type === "tool/ptc-dispatch-start" || event.type === "tool/ptc-dispatch") {
      const callId = event.type === "tool/call" ? data.callId : data.subCallId;
      if (!callId) continue;
      let test = tests.get(callId);
      if (!test) {
        const spec = testCommand(data, options.testCommand);
        if (!spec) continue;
        test = { evidence: { command: spec.command, output: "", status: "running", provenance: {
          sessionId: options.sessionId,
          turn: targetTurn,
          cwd,
          standalone: spec.standalone,
          callSeq: seq
        } } };
        tests.set(callId, test);
      }
      if (event.type === "tool/ptc-dispatch") test.result = { message: data, seq, meta: data.meta };
    } else if (event.type === TEST_CHECKOUT_RECORD && options.sessionId && data.sessionId === options.sessionId) {
      const test = data.callId && tests.get(data.callId);
      const exitCode = processExitCode(data.exitCode);
      if (test && !test.result && test.evidence.command === data.command && data.checkout && data.cwd && exitCode !== void 0) {
        test.witnessed = { cwd: data.cwd, exitCode, checkout: data.checkout };
      }
    } else if (event.type === "job/registered" && options.sessionId && data.owner === options.sessionId && data.kind && shellTools.has(data.kind) && data.jobId) {
      const callId = data.toolCall?.subCallId ?? data.toolCall?.callId;
      if (callId && tests.has(callId)) jobs.set(data.jobId, callId);
    } else if (event.type === "tool/result") {
      const callId = message2.toolCallId ?? message2.source?.callId;
      const test = typeof callId === "string" ? tests.get(callId) : void 0;
      if (!test) continue;
      test.result = { message: message2, seq, meta: data.meta };
    } else if (event.type === "workspace/changes" && typeof event.seq === "number") {
      changeSeq = event.seq;
    } else if (event.type === "turn/end") {
      const reason = data.reason?.kind;
      status = reason === "completed" ? "completed" : reason === "error" || reason === "failed" ? "failed" : "interrupted";
    }
  }
  if (targetTurn !== void 0) {
    if (laterTurn && status === "running") status = "interrupted";
    return { execution: {
      status,
      replies,
      tests: [...tests].map(([id, test]) => finishTest(test, jobExits.get(id))),
      model,
      sharedTurn,
      effectiveText,
      changeSeq
    }, cancelled: false };
  }
  const queued = inbox["next-turn"].find(matches);
  const steered = inbox["next-step"].find(matches);
  const message = queued ?? steered;
  if (message) return { pending: queued ? "queued" : "steered", effectiveText: contentText(message.content) ?? "", cancelled: false };
  return { cancelled };
}
var visiblePaths = ["--", ".", ":(exclude,top).dsh/multipane", ":(exclude,top).worktrees"];
var maxPatch = 64e3;
function git(cwd, args) {
  return runGitText(cwd, args, { timeout: 4e3, maxBytes: 256e3 });
}
async function worktreeBaseline(cwd) {
  const path = await worktreeRoot(cwd);
  if (!path) return;
  try {
    const commit = (await git(path, ["rev-parse", "--verify", "HEAD"])).trim();
    const dirty = Boolean(await git(path, ["status", "--porcelain=v1", ...visiblePaths]));
    return { path, cwd, commit, dirty };
  } catch {
    return void 0;
  }
}
async function worktreeRoot(cwd) {
  try {
    return (await git(cwd, ["rev-parse", "--show-toplevel"])).trimEnd();
  } catch {
    return void 0;
  }
}
async function readNativeWorktreeDiff(service, sessionId, seq, baseline) {
  const summary = service.summary(sessionId, seq);
  if (!summary) return;
  if (summary.cwd !== baseline.cwd) return { source: "dsh-turn", note: "\u5DE5\u4F5C\u76EE\u5F55\u5DF2\u5207\u6362\uFF0C\u65E0\u6CD5\u786E\u8BA4\u8BE5\u5DEE\u5F02\u5C5E\u4E8E\u53D1\u9001\u65F6\u7684\u5DE5\u4F5C\u6811\u3002" };
  let patch = "";
  const files = /* @__PURE__ */ new Set();
  const stats = [];
  let truncated = summary.files.length < summary.total;
  const signal = AbortSignal.timeout(8e3);
  for (const [index, file] of summary.files.entries()) {
    const path = relative(baseline.path, resolve(summary.cwd, file.path)).split(sep).join("/");
    if (!path || path === ".." || path.startsWith("../") || isAbsolute(path) || path.startsWith(".dsh/multipane/") || path.startsWith(".worktrees/")) {
      truncated = true;
      continue;
    }
    files.add(path);
    const { added, deleted } = file;
    const hasCounts = typeof added === "number" && Number.isSafeInteger(added) && added >= 0 && typeof deleted === "number" && Number.isSafeInteger(deleted) && deleted >= 0;
    if (file.binary) stats.push({ path, binary: true });
    else if (!file.oversized && hasCounts) stats.push({ path, added, removed: deleted });
    if (patch.length >= maxPatch || signal.aborted) {
      truncated = true;
      continue;
    }
    const display = /[\r\n\t]/.test(path) ? JSON.stringify(path) : path;
    const diff = await service.diff(sessionId, seq, index, signal).catch(() => void 0);
    if (!diff) {
      truncated = true;
      continue;
    }
    patch += `diff --git a/${display} b/${display}
`;
    if (diff.kind !== "text") {
      if (diff.kind === "binary" && !file.binary && !hasCounts) stats.push({ path, binary: true });
      patch += diff.kind === "binary" ? "\u4E8C\u8FDB\u5236\u6587\u4EF6\u5DF2\u66F4\u6539\n" : "\u6587\u4EF6\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5C55\u793A\u6587\u672C\u5DEE\u5F02\n";
      continue;
    }
    patch += `--- ${diff.before ? "a/" + display : "/dev/null"}
+++ ${diff.after ? "b/" + display : "/dev/null"}
`;
    if (!hasCounts && !file.oversized && !file.binary) {
      let added2 = 0;
      let removed = 0;
      for (const hunk of diff.hunks) for (const line of hunk.lines) {
        if (line.startsWith("+")) added2++;
        else if (line.startsWith("-")) removed++;
      }
      stats.push({ path, added: added2, removed });
    }
    for (const hunk of diff.hunks) {
      patch += `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@
${hunk.lines.join("\n")}
`;
      if (patch.length >= maxPatch) break;
    }
  }
  return {
    source: "dsh-turn",
    patch: patch.slice(0, maxPatch),
    files: [...files],
    stats,
    truncated: truncated || patch.length > maxPatch,
    ...summary.note ? { note: summary.note } : {}
  };
}

export {
  runGit,
  runGitWithCode,
  streamGitOutput,
  runGitText,
  contentText,
  testCommand,
  broadcastMessageMatches,
  readBroadcastProgress,
  worktreeBaseline,
  worktreeRoot,
  readNativeWorktreeDiff
};

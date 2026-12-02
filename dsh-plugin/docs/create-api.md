# 创建 DSH session 的最小参数集

> 证据基线：`<app>/Contents/Resources/app.asar` → `/dsh/node_modules/<pkg>/lib/index.js`（引用省略 scope 与前缀）。
> 抽取产物：`/tmp/loop`=dsh-agent-loop，`/tmp/asarx`=dsh-agent，`/tmp/x/dsh-session`，`/tmp/x/dsh-subagent`，`/tmp/x/api`=dsh-api-session-controller，`/tmp/x/q`=dsh-session-query。

## TL;DR

**`{ sessionId, meta: { cwd }, agentOptions: { provider, model } }` 就够**（`cwd` 必须绝对路径）。严格说没有断言必需的字段：`sessionId` 省略会自动 mint `session-<n>`，`agentOptions` 省略退化为 `{}`。（已证实）
`seed` / `setup` / `parentSession` / `origin` / `inheritedEventCount` / `parentAgent` 全部可选——对"普通可见 session"**都不该给**。

## 1. 调用链与校验

`ctx.agents.create(options)` 在 `dsh-agent` 只是纯委托到 loop 的 `createAgent(ownerCtx, options)`——**本层零校验**（`dsh-agent/lib/index.js:582-587`）：

```js
async create(options) {
	const ownerCtx = this.ctx;
	const { target } = this.requireFactory();
	const receiver = getTraceable(ownerCtx, target);
	return Reflect.apply(target.createAgent, receiver, [ownerCtx, options]);
}
```

真校验在 loop：`seed`/`meta`/`inheritedEventCount` 都按 `=== void 0` 条件展开，即可省略（`dsh-agent-loop/lib/index.js:1669-1673,1688-1692`）：

```js
SessionPreparation.create(this.runtime.ctx.sessions.prepare(options.sessionId, {
	...options.seed === void 0 ? {} : { seed: options.seed },
	...options.meta === void 0 ? {} : { meta: options.meta },
	...options.inheritedEventCount === void 0 ? {} : { inheritedEventCount: options.inheritedEventCount }
}));
agentOptions: options.agentOptions ?? {}, setup: options.setup, signal: options.signal,
source: "startup", parentAgent: options.parentAgent
```

**唯一的形式校验只盯 `maxTokens`**——`provider`/`model` 本层完全不校验（`dsh-agent-loop/lib/index.js:1251-1253`）：

```js
function assertAgentOptions(options) {
	if (options.maxTokens !== void 0 && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0))
		throw new TypeError("agent maxTokens must be a positive safe integer");
}
```

header 由 `meta` 逐项展开，每项皆"默认值或条件省略"：`createdAt ?? Date.now()`、`isSeeded ?? false`、`cwd`/`parentSession`/`origin`/`delegationDepth`/`agentPreset` 仅在给出时写入（`dsh-session/lib/index.js:1831-1841`）。`seed`/`inheritedEventCount` 只有 **fork** 才用（`api:792-793`）。

## 2. 最小可行调用（visible / top-level / 非 subagent）

```js
const { agent, dispose } = await ctx.agents.create({
  sessionId: `session-${crypto.randomUUID()}`,  // 亦可省略 → 自动 session-<n>
  meta: { cwd },                                 // 绝对路径
  agentOptions: { provider: '<providerId>', model: '<modelId>' }
});
```

与 Host 自身创建代码逐字对应（只多一个可选 `setup`；`cwd` 目录需先存在，host 侧 `mkdir` 见 api:426；`dsh-api-session-controller` 见 api:430-438）：

```js
return (await this.ctx.agents.create({
	sessionId,
	agentOptions: this.agentOptions(),   // { provider, model, reasoningEffort }
	meta: { cwd, ...composition.agentPreset === void 0 ? {} : { agentPreset: composition.agentPreset } },
	setup: composition.setup            // 可为 undefined
})).agent;
```

## 3. required vs optional

| 字段 | 必填 | 不填的行为 / 约束 | 证据 |
|---|---|---|---|
| `sessionId` | 否 | mint `session-<n>`；重复 id 抛 `already exists` | session:1808-1814 |
| `meta` / `meta.cwd` | 否 | 缺省 → `{version,id,createdAt,isSeeded:false}`；`cwd` 省略则无 `header.cwd`，给了必须绝对路径否则抛错 | session:1068-1073, 1047-1050 |
| `agentOptions` | 否 | `?? {}`；`.provider/.model` 缺则无模型路由（`provider && model ? toSelection(...) : void 0`） | loop:1688; agent:190-195 |
| `.maxTokens` | 否 | 唯一被形式校验的键 | loop:1252 |
| `setup` / `signal` | 否 | `setup?.(agent.ctx, agent)` / 取消创建 | loop:1574,1682 |
| `seed` / `inheritedEventCount` | 否 | 仅 fork/restore | loop:1670-1672; api:792 |

## 4. 会让 session 变"不可见"或被 subagent 接管的字段（都不要给）

`origin` **只能取 `"subagent"`**，别的值直接抛错（`dsh-session/lib/index.js:1051-1054`）：

```js
if (record.parentSession !== void 0 && typeof record.parentSession !== "string") throw ...;
if (record.origin !== void 0 && record.origin !== "subagent")
	throw new Error('session header origin must be "subagent"');
```

给了 `origin:"subagent"`（或 `parentSession` 指向当前 agent 拥有的父）⇒ 归 subagent routing，普通投递被拒（`dsh-api-session-controller/lib/index.js:130-143`）：

```js
function hasApiSessionSubagentOwner(ctx, session, agent) {
	if (session.header.origin === "subagent") return true;
	const parentId = session.header.parentSession;
	if (parentId === void 0 || agent === void 0) return false;
	const parent = ctx.agents.get(parentId);
	return parent !== void 0 && ctx.agents.isOwnedBy(agent.id, parent);
}
// → RemoteError("session/agent-busy", `session "..." owned by subagent routing`,
//     { reason: "use subagent delivery for this child session" })
```

子 session 的标准写法正是这几件套一起——**就是要避开的样板**（`dsh-subagent/lib/index.js:347-357`，节选，cwd/agentPreset 两行省略）：

```js
return { parentSession: parentHeader.id, isSeeded,
	origin: "subagent", delegationDepth: childDepth };
```

- `parentAgent`（**顶层 option，不是 meta**）⇒ `loopCtx.agents.enter(agent, parentAgent)`：agent 变子 agent、生命周期随父销毁（loop:1578，已证实）。
- `seed`+`inheritedEventCount`+`isSeeded:true` ⇒ 把父历史搬进来，不再是 plain session（api:792-796）；query 层顶层过滤即 `parentSession ?? null`（q:761）。

## 5. 返回值与关闭

`agents.create()` 解析为 **`{ agent, dispose }`**（`dsh-agent-loop/lib/index.js:1582-1585`）。创建即发布：`sessions.enter`+`announce`（1571-1572）、`agents.enter(agent,parentAgent)`+`announce`（1578-1579）都在 `create` 内，无需额外步骤。（已证实）
关闭：`await dispose()`（async、幂等 `disposing ??=`）：abort → `machine.cancel({kind:"disposed"})` → `scope.dispose()` → `stored?.handle.close()` → 解除 `agents`/`sessions` 注册；ownerCtx 卸载时同样级联（loop:1475-1519）。

## 6. 置信度

| 结论 | 状态 | 缺什么 |
|---|---|---|
| `create` 纯委托；校验在 loop；只校验 `maxTokens` | 已证实 | 坏 model id 的失败点（`llm.resolveModelInfo`）未追 |
| 三字段即够；`seed`/`setup`/`parentSession`/`origin`/`inheritedEventCount` 可选 | 已证实 | inline 引用已给 |
| `origin` 仅允许 `"subagent"`；给了即被 subagent routing 接管、普通投递被拒 | 已证实 | — |
| 返回 `{agent, dispose}` | 已证实 | — |
| GUI"主列表"是否**按 origin 过滤** | **未证实** | `dsh-client-ui-session`/`dsh-client-ui-sidebar` 的 `client.js` 均无 `origin`/`parentSession` 匹配；疑由 host 侧预过滤，未定位 list endpoint |
| 省略 `sessionId` 时 `session-<n>` 跨重启不撞 | **未证实** | 只见 `do…while(this.store.has(sessionId))` |
| 无 persistence backend 时仍算 visible | **未证实** | `createStoredSession` 无 backend 直接 `return void 0`（loop:1641-1642）不报错，影响未验证 |
# DSH 宿主 API 取证（M0-b）

三个 multipane 必需 API + webServer 注册 + 鉴权 fence，全部来自**磁盘上真实源码**。
每条结论标注 **已证实**（有调用点原文）/ **未证实**（并写明缺什么）。

读取范围（只读，未改动）：
- `P1` = `~/.dsh/profiles/desktop/node_modules/dsh-better-sidebar/src`
- `P2` = `~/.dsh/profiles/desktop/node_modules/ds-bot/src/host`
- 注：`/tmp/dshref/dsh-multi-chat-1.0.8` 只有 `webServer` 路由用法（多窗口=多实例+网关），**不含**会话 API，故未作为本文件证据。

---

## 1. 向已存在会话追加一条 user message（广播 composer 的投递 API）

### 1.1 服务与取得 agent —— 已证实

服务名 `sessionController`，方法 `resolveAgent(sessionId)`。

`P2/delivery.js:10-14`
```js
const resolveAgent = async (sessionId) => {
    const resolved = await ctx.sessionController.resolveAgent(sessionId)
    if ('error' in resolved) throw Object.assign(new Error(resolved.error?.message ?? 'Session unavailable'), { code: resolved.error?.code })
    rt.hideBotUnusedTools(resolved.agent)
    return resolved.agent
}
```
返回形状 **已证实** 为 `{ agent }` 或 `{ error: { message, code } }`（由 `'error' in resolved` 与 `resolved.agent`/`resolved.error?.code` 双向推出）。

> 替代路径（更好-sidebar 自己实现，不依赖 `sessionController`）：`P1/sidechat-routes.ts:546` `ensureLiveThread` → `:510` `resumeThread` → `agents.resume({ resumeSessionId })`。见 §1.4。

### 1.2 追加消息本体 —— 已证实

`P2/delivery.js:86-98`
```js
    // A steered message cuts into a running turn at its next step; a follow-up
    // queues for the next turn (see turns.js for how each is routed).
    const message = createUserMessage({
      content: [
        { type: 'text', text: `${headerFor(role, fromName, room?.name, audience, note, deferred, { resumed, retried, resent, asker })}\n${text}` },
        ...images.map(attachment => ({ type: 'image', attachment })),
        ...files.map(attachment => ({ type: 'file', attachment })),
      ],
      source,
    })
    if (steer) agent.steer(message)
    else agent.followup(message)
    await ctx.sessions.flush(agent.session)
```

最简形态（复制即可用），`P1/sidechat-routes.ts:243-249`（注释 243，函数 244-248）
```ts
/** Admit one user message to a live agent through the stock followup path. */
function admitFollowup(agent: Agent, blocks: ContentBlock[]): string {
  const message: UserMessage = createUserMessage({ content: blocks, source: { kind: 'user' } })
  agent.followup(message)
  return message.id
}
```

文本块构造，`P1/sidechat-routes.ts:233-236`（注释 233，函数 234-236）
```ts
function textPrompt(text: string): ContentBlock[] {
  return [{ type: 'text', text }]
}
```

**签名（已证实，按调用点归纳）**
```ts
createUserMessage({ content: ContentBlock[], source: MessageSource }) : UserMessage   // from '@deepseek-ai/dsh-llm'
agent.followup(message)    // 返回 void；message.id 由 createUserMessage 产生
agent.steer(message)       // 切入正在进行的一轮
agent.inject(message)      // 仅上下文，不唤醒 driver
ctx.sessions.flush(agent.session)   // 落盘
```

### 1.3 关键语义：要不要 / 怎么触发一轮 agent run —— 已证实

| 方法 | 语义 | 出处 |
|---|---|---|
| `agent.followup(msg)` | 排队到**下一轮**；idle 时**立刻触发新一轮** | `P2/delivery.js:86-87,97`；`P2/steer.js:94` `if (exec.agent.status === 'idle') return exec.agent.followup(message)` |
| `agent.steer(msg)` | **切进**正在跑的一轮，在下一个 step 生效 | `P2/delivery.js:86,96` |
| `agent.inject(msg)` | 只入队模型上下文，**不唤醒** driver；下个 step 先被 claim | `P1/sidechat-routes.ts:249-263` 注释 + `:265-266` `createUserMessage(...)` / `agent.inject(boundary)` |

结论：**广播 composer 用 `followup`**。空闲 pane 会立刻开跑；正在跑的 pane 排队到下一轮（这正好是广播想要的"不打扰当前轮"）。

**是否需要传 model/route —— 已证实：不需要。**
路由（provider/model）挂在 live agent 上，由会话自身持有；改模型走另一条路（`ensureModelSelection` / `agent.options`），与逐条消息无关。证据：`P1/sidechat-routes.ts:725-734` 把 provider/model 放在 `agentOptions`（**建会话时**），而 `admitFollowup` 只收 `ContentBlock[]`。

**`source.kind` —— 部分已证实**
- `{ kind: 'user' }` 已证实（用户直发）：`P1/sidechat-routes.ts:245`
- 插件自定义 producer 前缀已证实存在：`P1/sidechat-routes.ts:264-265`
  ```ts
  const boundary = createUserMessage({ content: textPrompt(injectionText), source: { kind: SIDE_INJECTION_SOURCE_KIND } })
  ```
  注释明确：`plugin:dsh-better-sidebar`，且 **session format v4 拒绝旧的裸 `kind: 'plugin'`**。
- ds-bot 用更丰富字段：`P2/delivery.js:80-81`（`...(askedBy ? { askedBy } : {})` / `...(fromRoomId ? { senderRoomId: fromRoomId } : {})`）、`P2/steer.js:83`（`source: { kind: 'tool-jobs', form: 'notice', summary }`）。
- **未证实**：`source.kind` 的完整合法枚举（union 声明不在本机任何包内）。缺：`@deepseek-ai/dsh-llm` 的 `.d.ts`（本机未安装该包）。**建议**：先只用 `{ kind: 'user' }`（已证实合法），最安全。

### 1.4 冷会话（未加载的 pane）—— 部分已证实

若 agent 不在内存，必须先 resume：
`P1/sidechat-routes.ts:514`（类型）/ `:521`（调用）
```ts
  const setup = await composePersistedSetup(ctx, childId)
  try {
    const handle = await agents.resume({ resumeSessionId: childId as SessionId, setup })
```
其中 `agents = ctx.get('agents')`，`resume(options: ResumeAgentOptions): Promise<{ agent, dispose }>`（`P1/…:513-516`）。

- **已证实**：`resume` 存在且收 `{ resumeSessionId, setup }`。
- **未证实**：`sessionController.resolveAgent` 是否**内部自动 resume** 冷会话。ds-bot 对任意 sessionId 直接调它再投递，暗示会；但无注释/代码确认。缺：`sessionController` 的类型或实现（不在本机包内；需 app.asar 或官方文档）。
- **未证实**：`setup` 的必填性/形状（`AgentSetup`，来自未安装的 `@deepseek-ai/dsh-agent`）。

---

## 2. 设置会话工作目录

### 2.1 读 —— 已证实

`P1/context-types.ts:884-889`（插件侧结构镜像）
```ts
  /** Committed current execution directory; the header keeps the original project. */
  workingDirectory: {
    readonly defaultDirectory?: string
    get(session: { header: SidebarSessionHeader }): string
  }
```
真实调用 `P1/index.ts:231`
```ts
    const cwd = ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
```
`P2/parts.js:1234`
```js
    const current = folders.get(agent.session)
```
→ **`get(session)` 收 session**（唯 `session`/`agent.session`），返回 string。

### 2.2 写 —— 已证实（且签名是 `agent` 而非 session）

`P2/parts.js:1246` 与 `P2/parts.js:1264`
```js
        await folders.set(agent, team, context.signal)
```
```js
      await folders.set(agent, target, context.signal)
```
其中 `folders = ctx.get?.('workingDirectory')`（`P2/parts.js:1232`）。

**由此签名（已证实，按调用点）**
```ts
workingDirectory.get(session: { header }) : string
workingDirectory.set(agent: Agent, path: string, signal?: AbortSignal) : Promise<void>
```
注意：**`set` 第一个参数是 `agent`，不是 session id**（这是和 `get` 最容易写错的地方）。

### 2.3 能不能对"已存在"会话改 cwd —— **已证实：能**

三条独立证据：

1. 生产代码在运行期改 cwd（不是只在建会话时）：`P2/parts.js:1246/1264` 在 `ctx.on('system-prompt/assemble', …)` 里对 live agent 调 `set`。
2. 注释直说是 DSH 官方口子：`P2/parts.js:1227-1232`
   ```js
   // DSH 0.2.1 checks a Session's folder as it puts each model request together, before
   // agent/pre-step, and fails the turn when both the folder and the one the Session was
   // made in are gone. ... changes to the folder it would move to, through DSH's
   // documented way out (`workingDirectory.set`), and the pre-step then moves it to a
   ```
3. 空闲立刻搬、跑着的下一 step 搬：`P2/parts.js:1273-1281`
   ```js
   async function followFolder(owner) {
     const sessionId = currentOf(owner)
     ...
       const agent = await rt.resolveAgent(sessionId)
       if (agent.status === 'idle' && await folderMove(agent) !== undefined) startSwitch(agent, { folder: true })
   ```
   注释 `P2/parts.js:1270-1272`：`// A Bot's own chat moves to its new folder now when it is idle; a running turn // moves at its next step…`

**补充证据（侧写）**：better-sidebar 建子会话时**不用 `set`**，而是直接种一条宿主的 `working-directory/change` 事件：
`P1/sidechat-routes.ts:697-705`
```ts
      const directorySeed: SeedEvent[] = workingDirectory === undefined ? [] : [{
        type: 'working-directory/change',
        seq: inheritance.seed.length,
        time: Date.now(),
        data: { cwd: parentCwd },
      }]
```
注释 `P1/sidechat-routes.ts:695-697`：`// Header cwd alone cannot win: the host projection replays seed working-directory/change events over it.` → 说明 `working-directory/change` 是**宿主权威事件**，`set()` 内部大概率就是追加这条事件（**未证实**：`set` 的实现体不在本机）。

### 2.4 建会话时指定 cwd —— 已证实

`P1/sidechat-routes.ts:737-738`
```ts
        meta: {
          ...(parentCwd === undefined ? {} : { cwd: parentCwd }),
```
（正确字段名见 §3；此处为 `meta.cwd`）

### 2.5 未证实 / 缺什么

- **未证实**：`set()` 对**冷会话**（无 live agent）是否可用。所有观察到调用都传 live `agent`；要改冷会话，先按 §1.4 resume 拿 agent。
- **未证实**：`set()` 的精确声明（是否有第 4 参、返回值是否总为 Promise<void>）。缺：`workingDirectory` 服务的 `.d.ts`（不在本机；仅插件侧结构镜像 + js 调用点）。`get` 在镜像里明确返回 `string` 而非 `string | undefined`，但 `P2/parts.js:1235` 又有 `if (current === undefined) return next()` → **`get` 可能返回 undefined**，按可空处理最安全。
- **未证实**：`set` 的第三参 `signal` 是否可选/是否拒绝时抛错 —— 从 `.catch(...)` 看是 Promise。

---

## 3. 建会话

### 3.1 服务/方法 —— 已证实

服务名 `agents`，方法 `create(options: CreateAgentOptions): Promise<{ agent, dispose }>`。

`P1/sidechat-routes.ts:756-762`
```ts
      const agents = ctx.get('agents') as { create(options: CreateAgentOptions): Promise<{ agent: Agent; dispose(): Promise<void> }> } | undefined
      if (agents?.create === undefined) {
        throw new SidebarError('sidechat-error', 'the agents service is unavailable', 503)
      }
      let handle: { agent: Agent; dispose(): Promise<void> }
      try {
        handle = await agents.create(options)
```
（`dispose()` 一定要收好：`P1/…:766` `threadDisposers.set(childId, () => handle.dispose())`）

### 3.2 options 实体 —— 已证实（观测形状）

`P1/sidechat-routes.ts:735-754`
```ts
      const options: CreateAgentOptions = {
        sessionId: childId,
        meta: {
          ...(parentCwd === undefined ? {} : { cwd: parentCwd }),
          parentSession: parentSession.id,
          isSeeded: true,
          origin: 'subagent',
          delegationDepth: (parentSession.header.delegationDepth ?? 0) + 1,
          ...(agentPreset === undefined ? {} : { agentPreset }),
        },
        seed: seed as unknown as readonly SessionEvent[],
        inheritedEventCount: seed.length as SessionLogOffset,
        agentOptions: childAgentOptions,
        setup,
        signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
      }
```
（`AbortSignal.timeout`/`CREATE_TIMEOUT_MS` 为上文件原文拼写，照抄即可）

**路由 provider/model —— 已证实**：`P1/sidechat-routes.ts:725-734`
```ts
      const childAgentOptions: CreateAgentOptions['agentOptions'] = {
        ...parent.options,
        ...(routeProvider === undefined ? {} : { provider: routeProvider }),
        ...(routeModel === undefined ? {} : { model: routeModel }),
      }
      if (targetEffort !== undefined) {
        childAgentOptions.reasoningEffort = targetEffort
      } else {
        delete childAgentOptions.reasoningEffort
      }
```
→ provider / model / reasoningEffort 在 `agentOptions` 里，**不在** `meta` 里。

**完整字段表（按观测）**
| 位置 | 字段 | 含义 | 状态 |
|---|---|---|---|
| 顶层 | `sessionId` | 预生成的会话 id（`session-${randomUUID()}`） | 已证实 |
| 顶层 | `seed` | 初始事件数组 `SessionEvent[]` | 已证实 |
| 顶层 | `inheritedEventCount` | 种子边界（fork 标记） | 已证实 |
| 顶层 | `agentOptions` | `{ provider?, model?, reasoningEffort?, ...parent.options }` | 已证实 |
| 顶层 | `setup` | 每步 setup 回调（preset mount） | 已证实（形状未证实） |
| 顶层 | `signal` | `AbortSignal` 超时 | 已证实 |
| `meta` | `cwd` | 工作目录 | 已证实 |
| `meta` | `parentSession` | 父会话 id | 已证实 |
| `meta` | `isSeeded` | 是否种子继承 | 已证实 |
| `meta` | `origin` | `'subagent'`（**会从主列表隐藏**） | 已证实 |
| `meta` | `delegationDepth` | 委派深度（父 +1） | 已证实 |
| `meta` | `agentPreset` | preset id | 已证实 |

### 3.3 标题 title —— 已证实：不是建会话参数

`P1/sidechat-routes.ts:790-796`（`pinTitle` 调用在 `:803` / `:808`）
```ts
      const titles = ctx.get('sessionTitle') as SidebarSessionTitleService | undefined
      const pinTitle = (label: string): void => {
        if (titles === undefined) return
        try {
          titles.rename(handle.agent.session, label)
        } catch {
```
调用点同段落 `:803` / `:808`。→ **建后改名**：`ctx.get('sessionTitle').rename(session, label)`。
另一条：`sessions.binding(id).session.rename(title)`（`P1/context-types.ts:635-639`，镜像声明，已证实存在但本项目未见调用）。

### 3.4 子会话能否挂在父会话（hub）—— 已证实：能

- 写侧：`meta.parentSession` + `meta.origin: 'subagent'` + `meta.delegationDepth`（§3.2）
- 读侧：`P1/context-types.ts:160-172`
  ```ts
  export interface SidebarSessionSummary {
    id: string
    cwd?: string
    displayTitle: string
    /** Coarse durable origin for navigation filtering (subagent children). */
    origin?: 'subagent'
    /** Durable direct parent session id (present on subagent children). */
    parentId?: string
    /** Whether the session's agent is currently running. */
    running?: boolean
  }
  ```
- 树遍历：`ctx.get('subagents')` → `listDescendants`（`P1/subagent-live-route.ts:53`、`P1/workflow-routes.ts:83`）

⚠️ **对 multipane 的关键警告（已证实）**：`origin: 'subagent'` 会**从主会话列表隐藏**子会话。
`P1/sidechat-routes.ts:8-10`（文件头注释）
```
 * seed — the parent's full event log up to the click moment, honestly closed
 * at an in-progress turn (see sidechat-core.ts). The child is marked
 * `origin: 'subagent'` so the main session list hides it, and EVERY
```
→ **multipane 的 pane 必须是普通顶层会话（不要设 `origin`/`parentSession`）**，否则用户在会话列表里看不到自己的 pane。

### 3.5 未证实 / 缺什么

- **未证实（核心缺口）**：创建**普通顶层可见会话**（不传 `parentSession`/`origin`/`seed`）是否可行、必填字段到底有哪几个。唯一的 `create` 调用点（sidechat）全部传了 `parentSession`+`origin`+`seed`。缺：`CreateAgentOptions` 的正式声明（`@deepseek-ai/dsh-agent` 的 `.d.ts`，**本机未安装**；需 app.asar 解包或官方文档）。
- **未证实**：`seed` / `inheritedEventCount` / `setup` 是否可选。语义上应可省（普通新会话无种子），但无证据。
- **未证实**：不传 `agentOptions.provider/model` 时是否回退部署默认。`P1/sidechat-routes.ts:659-666` 注释说 "a composer model switch rides `model/selection` events + the session-local selection and never rewrites options" → 暗示 `agent.options` 是创建时快照，默认值由部署给。具体缺 `agentDefaultModel` 服务文档。
- **未证实**：`sessions.fork({ sessionId, atSeq?, increaseTitle? })` 的实际行为（`P1/context-types.ts:622-628` 仅镜像声明，注释说 "The Side Chat 'save as new session' action uses this"；未在源码中看到调用）。对 multipane 有用（把某个 pane 分叉成新会话），但需实测。

---

## 4. webServer 路由注册 + 鉴权 fence（照抄区）

### 4.1 `ctx.webServer.register({ kind, path, handler })` —— 已证实

合法 `kind` 取值：**`'exact' | 'prefix'`**（仅此两个）。
`P1/context-types.ts:77-81`
```ts
/** One named webserver route (mirror of the host-webserver WebRoute). */
export interface SidebarWebRoute {
  kind: 'exact' | 'prefix'
  path: string
  handler: (req: SidebarHttpRequest, res: SidebarHttpResponse) => void | Promise<void>
}
```

服务面，`P1/context-types.ts:90-93`
```ts
export interface SidebarWebServer {
  register(route: SidebarWebRoute): () => void
  registerUpgrade(route: SidebarWebUpgradeRoute): () => void
}
```
→ 返回** disposer**，所以惯例包在 `ctx.effect(...)` 里自动注销。

真实调用（prefix），`P1/index.ts:1613-1622`
```ts
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/sidebar/api',
    handler: async (req, res) => {
      if (!fence(req)) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } })
        return
      }
```
真实调用（exact），`P1/index.ts:1672-1676`
```ts
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/sidebar/sidechat-image',
    handler: async (req, res) => {
      if (!fence(req)) { writeError(res, new SidebarError('forbidden', 'forbidden', 403)); return }
```
本插件实际用到的 kind 分布：`prefix` → 1614 / 1814 / 1884；`exact` → 1673 / 1698 / 1736 / 1789。

**WS/upgrade（已证实）**：`registerUpgrade({ path, handler })` —— **只有 path，没有 kind**（`P1/context-types.ts:84-89`，调用点 `P1/index.ts:1942/1963/1985`）。

### 4.2 鉴权 fence —— 已证实（直接抄这一行）

`P1/index.ts:1424-1425`
```ts
  // Connection owns both deployment trust and authentication; never infer or
  // bypass its policy from invocation flags or a copied trust list.
  const fence = (req: SidebarHttpRequest): boolean => ctx.connection.requestRejection(req) === undefined
```
`P1/context-types.ts:120-122`
```ts
export interface SidebarConnectionService {
  /** Public Host/Origin and authentication policy (DSH 0.2.0-rc.2+). */
  requestRejection(request: { headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined
```
→ 返回 `401 | 403 | undefined`；**`undefined` = 放行**，非 `undefined` 即拒绝。返回的是状态码，可直接回传给客户端（sidebar 固定回 403）。

**multipane 建议（照抄）**：
```ts
ctx.effect(() => ctx.webServer.register({
  kind: 'prefix',
  path: '/multipane/api',
  handler: async (req, res) => {
    if (!fence(req)) { writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } }); return }
    if (req.method !== 'POST') { writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } }); return }
    // …按 pathname 后半段分发
  },
}), 'dsh-multipane: /multipane/api routes')
```

### 4.3 附加可用面（已证实存在，multipane 会用）

| 服务/方法 | 用途 | 出处 |
|---|---|---|
| `ctx.sessions.list.getSnapshot()` / `.subscribe(fn)` | pane 列表/订阅 | `P1/context-types.ts:612-616` |
| `ctx.sessions.open?(id)` | 把某个 pane 切为当前 | `P1/context-types.ts:621` |
| `ctx.sessions.scope(id): Context` | 拿到该会话的 agent 作用域（`ctx.conversation.input.for` 需要） | `P1/context-types.ts:644` |
| `ctx.sessions.fork?({sessionId, atSeq?, increaseTitle?})` | 分叉会话 | `P1/context-types.ts:628` |
| `ctx.sessions.flush(session)` | 投递后落盘 | `P2/delivery.js:98` |
| `ctx.tools.register(defineTool({…}))` | 注册工具 | `P1/agent-opens.ts:215` |
| `ctx.get('sessionController').modelCatalog()` | 模型清单（带 default/groups/failures） | `P1/sidechat-routes.ts:610-633` |
| `ctx.get('sessionTitle').rename(session, label)` | 改标题 | `P1/sidechat-routes.ts:790-808` |
| `ctx.get('llm').resolveCallConfig({provider,model,reasoningEffort})` | 校验路由可用 | `P1/sidechat-routes.ts:583-590` |

**`ctx.tools.register` 原文**，`P1/agent-opens.ts:215`
```ts
  return ctx.tools.register(defineTool({
```
服务面，`P1/context-types.ts:854-856`
```ts
  /** Register one tool definition (raw JSON-Schema or defineTool-sugar form). */
  register(tool: unknown): () => void
```

---

## 5. 给 M2/M3 的三段可照写代码（全部基于已证实部分）

### 5.1 广播：往 N 个 pane 投递同一段文字

```ts
// 每个 pane 的 sessionId 都走同一条路：resolveAgent → followup → flush
const resolved = await ctx.sessionController.resolveAgent(paneSessionId)
if ('error' in resolved) throw new Error(resolved.error?.message ?? 'Session unavailable')
const message = createUserMessage({
  content: [{ type: 'text', text }],
  source: { kind: 'user' },
})
resolved.agent.followup(message)
await ctx.sessions.flush(resolved.agent.session)
```
依据：§1.1 `P2/delivery.js:10-14` + §1.2 `P2/delivery.js:86-98` + §1.2 `P1/sidechat-routes.ts:243-249`。
**待实测**：`resolveAgent` 对冷会话是否自动 resume（§1.4）。

### 5.2 改 pane 的 cwd

```ts
const wd = ctx.get('workingDirectory')
const agent = /* 该 pane 的 live agent，见 5.1 的 resolveAgent */
await wd.set(agent, '/abs/path/to/worktree', signal)   // 注意：第一个参数是 agent
```
依据：§2.2 `P2/parts.js:1246/1264`。

### 5.3 建一个新 pane（普通可见会话）

```ts
// 注意：不要带 meta.origin / meta.parentSession，否则会被主列表隐藏（§3.4）
const options = {
  sessionId: `session-${randomUUID()}`,
  meta: { cwd: '/abs/path/to/worktree' },
  agentOptions: { provider, model },
  signal: AbortSignal.timeout(60_000),
}
const handle = await ctx.get('agents').create(options)
// 标题建后改名
ctx.get('sessionTitle').rename(handle.agent.session, label)
```
依据：§3.1/3.2 `P1/sidechat-routes.ts:735-762`、§3.3、§3.4。
**⚠️ 未证实**：不传 `seed`/`parentSession`/`origin` 时 `create` 是否接受（§3.5 核心缺口）——**M1 必须先用最小脚本实测这一步**，否则 M3 的"新建 pane"不成立。

---

## 6. 未证实清单（按阻塞程度排序）

| # | 事项 | 缺什么 | 影响 |
|---|---|---|---|
| 1 | `agents.create` 不传 parentSession/origin/seed 是否合法 | `CreateAgentOptions` 正式声明：`@deepseek-ai/dsh-agent` 的 `.d.ts`（本机未装）→ 需 app.asar 解包或官方文档 | **阻塞 M3 新建 pane** |
| 2 | `sessionController.resolveAgent` 是否自动 resume 冷会话 | `sessionController` 类型/实现（本机无包） | 阻塞广播到未打开的 pane |
| 3 | `source.kind` 的合法枚举 | `@deepseek-ai/dsh-llm` 的 `.d.ts` | 低（用 `'user'` 即可） |
| 4 | `workingDirectory.set` 对冷会话 | 同上服务声明 | 中（可先 resume 再 set） |
| 5 | `set` 精确签名（是否第 4 参、返回类型） | `workingDirectory` 服务 `.d.ts` | 低 |
| 6 | `CreateAgentOptions.seed`/`setup`/`inheritedEventCount` 是否可选 | 同 #1 | 同 #1 |
| 7 | `sessions.fork` 实际行为 | 无调用点 | 低（非必需） |

**获取缺口的可行手段**（未执行，超出只读范围）：
- 解包 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` 找 `dsh-agent`/`dsh-llm`/`sessionController` 的 `.d.ts`
- 直接看 DSH 官方文档
- 写一个 10 行探测插件，运行时 `console.log(Object.keys(ctx.get('agents')))` 及试调 `create`
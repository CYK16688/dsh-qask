# dsh-qask · 设计

本文为早期多窗设计记录。当前工作台操作以 [插件 README](../README.md) 为准。

> 目标形态：**一个对话窗口里有 N 个窗格；每格是一个真实会话，可以各选模型、各用一个 git worktree；底部一个输入框，发给单格或广播给全部。**

---

## 1. 第一性原理（先把"不可能"的部分挑出来）

DSH 的 **模型是会话级属性**：一个 session 一个 provider/model。所以"一个对话同时用四个模型"在数据层只有两种实现：

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| A. 一个会话多模型 | 每轮换 `request/header` 里的 model | 历史会串味；工具/上下文按会话算，无法并行；一个会话同时只能跑一个 agent loop |
| **B. hub + N 个子会话** | 外层"对话"只是容器；N 个真实子会话各自跑 | N 倍 token；但天然并行、天然独立模型、天然独立工作目录 |

**选 B。** 这不是妥协：你要的"每格自己选模型 + 自己选工作树"，本质就是 N 个独立会话，缺的只是一个**容器**和**一个广播入口**。

同理，worktree 也是会话级属性（`workingDirectory`），所以每格 = (sessionId, model, cwd) 三元组。

## 2. 架构

```
┌───────────────────────────── dsh-qask ─────────────────────────────┐
│ client（web 前端，React）                                                │
│   <MultipaneView>                                                      │
│     ├─ PaneGrid（复用 split-workspace 的容器/分割思路）                  │
│     │    └─ <Pane> × N   ← 嵌官方会话视图（dsh-client-ui-session）       │
│     │         header: [模型选择器] [worktree 选择器] [最大化] [关闭]      │
│     └─ <Composer>  目标：All / 单格；发送后逐格显示状态                    │
│                    ↓ HTTP（宿主鉴权）                                    │
│ host（Node，cordis 插件）                                                │
│   ├─ 路由 /multipane/*        状态读写、建/删 pane、改模型、改 worktree    │
│   ├─ 工具 multipane_ask / multipane_panes / multipane_pane_add          │
│   ├─ WorktreeManager         git worktree add/remove/list（薄封装）       │
│   └─ PanesStore              <workspace>/.dsh/multipane/<hub>.json       │
└──────────────────────────────────────────────────────────────────────────┘
```

三层职责边界：

- **client 只做容器与交互**，不直接调模型、不直接建会话；
- **host 拥有一切会改状态的动作**（建会话、改模型、建 worktree），因为只有它拿得到 `sessions` / `workingDirectory` / `git` 这类服务，也因为它要做鉴权与落盘；
- **pane 自己的对话由官方会话组件渲染**，我们不重写消息流——这点是复用的关键，也是"看起来像原生"的原因。

## 3. 数据模型

```ts
// <workspace>/.dsh/multipane/<hubSessionId>.json
type PanesFile = {
  version: 1
  hubSessionId: string
  panes: Array<{
    id: string                    // pane 稳定 id（不是 sessionId，会话可能重建）
    sessionId: string             // 真实子会话
    title: string
    model: { provider: string; model: string } | null   // null = 跟随 hub
    worktree: { path: string; branch: string; repoRoot: string } | null
    createdAt: string
    lastTurnAt: string | null
  }>
  layout: { preset: 'single' | 'dual' | 'triple' | 'quad' | 'hexa' }   // Qask 方案 + 新增 6 格
}
```

为什么 pane 要单独有 `id`：会话会被"重启/克隆/替换"（换模型最省事的做法可以是新建会话），
但窗格位置和标题必须稳定。`sessionId` 是可变字段。

**一轮 turn 的记录**（供后续对比/审计，先只写不展示）：

```ts
type TurnRecord = {
  turnId: string; hubSessionId: string; text: string; startedAt: string
  targets: Array<{ paneId: string; sessionId: string; status:
    "sent" | "filled-only" | "pending" | "timeout" | "error"; at: string; note?: string }>
}
```

状态语义沿用 qask 的纪律，**不许含糊**：
- `sent` = 已把文本交给该会话；
- `filled-only` = 只填进了输入框（这类站点/会话无法确认发送）；
- `timeout` ≠ `error`（超时是"未确认"，不是"失败"）；
- 从不声称"模型已读取"。

## 4. 关键机制

### 4.1 广播与并发
- 默认"发给所有可见 pane"，允许按住修饰键只发一格；
- **每个 pane 一把 in-flight 锁**（同 qask 的 `createDispatchCoordinator`）：上一轮没结束就不重发，
  状态标 `pending`，绝不制造重复提问；
- 一轮结束后写 `TurnRecord`，并广播事件给 client 更新每格状态。

### 4.2 换模型
两条路，先做简单的：
1. **重建会话**（稳）：`pane.sessionId = 新建(model)`；历史留在旧会话、可在 pane 里"查看上一会话"；
2. 原地改会话选项（若官方 API 支持 `setModel`）→ 研究确认后再做，因为它可能污染历史。

### 4.3 worktree
- 建 pane 时可选：`当前目录` / `新建 worktree` / `已有 worktree`；
- 新建：`git worktree add -b multipane/<paneId> <path> <baseRef>`，base 默认当前 HEAD；
- 删除 pane **不删 worktree**（只解绑），提供显式"清理"动作 —— 用户数据安全优先；
- worktree 冲突（目录已存在/分支已占用）要在建 pane 前校验并给人话错误。

### 4.4 成本提示
N 个 pane 就是 N 份 token。首次开启多格时明确提示一次，并在 composer 旁常驻"本轮 ×N 会话"。

## 5. 复用清单（这是这个插件能不能一周出 MVP 的关键）

| 需要的东西 | 来源 | 用法 |
| --- | --- | --- |
| 多窗格容器 / 分割布局 | `dsh-split-workspace`（下载量最高的分割插件） | 抄它的 slot 挂载方式与分割容器组件，不抄业务 |
| 会话视图渲染 | 官方 `dsh-client-ui-session` | 直接嵌，别自己画消息流 |
| 会话创建/列出 | host 的 `sessions` 服务 | 建子会话、拿 snapshot |
| 每会话工作目录 | host 的 `workingDirectory` 服务 | 设置/读取 cwd（worktree） |
| 路由 + 宿主鉴权 | 抄 `dsh-better-sidebar` 的 `/sidebar/api` fence 模式 | 我们做 `/multipane/api` |
| 模型选择器 | 官方 composer 的模型选择组件（若可独立用） | 复用；不行就自建下拉（provider/model 列表来自 host） |
| worktree 语义 | `dsh-experimental-tool-worktree`（若 profile 已启用） | 优先复用；没有就自己 `git worktree` |
| 广播状态机 | **qask 自己的 `src/renderer.js`** | 移植 `settleBroadcastTasks` / `createDispatchCoordinator` / 状态分级 |

## 6. 里程碑（每步都可独立验收）

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| M0 | bundle 能装载；client 注册一个空 view；host 一条 `/multipane/ping` | 重启 DSH 后能看到入口、能打日志 |
| M1 | 单 pane 显示官方会话视图 + 模型下拉 | pane 里发一句话，答案正常出现 |
| M2 | N pane + 广播 + 每格独立模型 | 同一句发 3 格，3 个模型各自作答，互不串台 |
| M3 | worktree 建/切/清理 | 每格 cwd 不同，`git worktree list` 对得上 |
| M4 | TurnRecord + 状态语义 + 成本提示 | 断网/超时显示"未确认"而非"失败" |

## 7. 未证实 / 需要 research 落地的点（已在 `docs/reference-notes.md` 跟进）

1. client 侧挂载到"对话区"的确切 slot 名与注册 API；
2. 官方会话视图组件的 props（是否接受任意 sessionId、是否自带 composer）；
3. host 建会话的 API 形状（含 model 与 cwd 选项）；
4. 模型选择器能否被外部复用；
5. `workingDirectory` 服务是否允许为已有会话改 cwd，还是只能建会话时指定；
6. worktree 是否已有官方工具可复用。

## 8. 明确不做（这一版）

- 不做网页版 provider 对比（那是 crosscheck 那条线）；
- 不做 pane 间自动对话/互评（先人工广播）；
- 不做跨机器、不做移动端；
- 不写第二套消息渲染、不写第二套任务板。
## 实现现状（round 6 实测）

设计里写了四个里程碑，实际落地情况如下。

### 已实现

| 设计条目 | 实现位置 | 验证方式 |
| --- | --- | --- |
| hub + N 子会话（每格一个真会话） | `src/index.ts` `addPane()` → `agents.create({sessionId, meta:{cwd}, agentOptions})` | `test/host-smoke.mjs`（`createdFirst` 三字段可见） |
| 窗格持久化 | `src/store.ts`（原子 tmp+rename，落 `<workspace>/.dsh/multipane/<hub>.json`） | 冒烟跨进程读到上次窗格 |
| 广播 + 并发语义 | `runTurn()`：逐格 `resolveAgent → followup → flush`，返回 `sent/timeout/error` | 冒烟 `turn` / `turnError`（全 error 但整请求 200） |
| 每格独立模型 | 建格时 `agentOptions{provider,model}`；卡片展示 | 同上 `model:{provider:'prov',model:'mod'}` |
| 每格独立 worktree | `+ Pane（worktree）` → `pane.add{worktree:true}` → `git worktree add` + cwd 指向 | `worktree.list` 路由；UI 按钮已在 DOM 冒烟断言 |
| 删格不删 worktree | `removePane()` 只解绑记录 | 代码路径 + 冒烟 |
| 面板 UI | `src/client.tsx`：`shell.overlay` 注册 → 4 个子块（header/banner/grid/composer） | `test/dom-smoke.mjs` 断言 `root.children=4` 与文案 |
| 每格看结果 | `pane.latest`（只读 `sessionPersistence.open(id,'read')`）+ 卡片 `最新回答`；广播后自动批量刷新 | 冒烟：取最新 seq、跳过旧消息、句柄 `close` |

### 与设计的偏离

1. **`turn` 的 `timeout` 已实现且有冒烟覆盖**：`flush` 包在 `Promise.race` 里，默认 15s，可用 `MULTIPANE_TIMEOUT_MS` 压到毫秒级；`test/host-smoke.mjs` 用 50ms + 永不 resolve 的 flush 断言 `status === 'timeout'`。
2. **per-pane 模型"切换"未做**：设计里写"切模型靠重建会话"，实现只在建格时选模型（重建=删格+建格，手动）。UI 没有切换器。
3. **格内完整对话流未做**（已知限制）：`MainPanel` 单活动面板 + `bindingSource` 只认 provider 自有引用，第三方无法把任意 sessionId 渲染成一格。当前用 `pane.latest`（最新一条）替代。

### 测试资产

```sh
npm test     # test/host-smoke.mjs + test/client-smoke.mjs + test/dom-smoke.mjs
```

冒烟用 `/tmp/mp-smoke-ws-<pid>` 隔离，跑完即弃；不污染真实 workspace。

## 布局方案（照 Qask + 新增 6 格）

Qask 的做法（`Qask/src/renderer.js` `LAYOUT_PRESETS` 一线、`Qask/src/styles.css:851-852`）：预设表给出 count / columns / rows 字符串，网格容器用 `grid-template-columns` / `grid-template-rows` 消费。

本插件照同一套数据形状（`src/layout-ui.ts` 的 `PRESETS`… 实际导出名以文件为准），并**新增 hexa（六格 = 3 列 × 2 行）**：

| 预设 | 窗格数 | 列 |
| --- | --- | --- |
| single | 1 | `1fr` |
| dual | 2 | `repeat(2, 1fr)` |
| triple | 3 | `repeat(3, 1fr)` |
| quad | 4 | `repeat(2, 1fr)` × 2 行 |
| **hexa** | **6** | `repeat(3, 1fr)` × 2 行 |

- 客户端头部渲染一排布局按钮（5 个），点击 → 设置预设 + 重画 + `POST layout.set` 落盘；
- 宿主 `layout.set` 校验预设是否在表内（非法值返回 `bad-request`），写入 `PanesFile.layout.preset`；
- `state` 返回值带 `layout`，客户端刷新时用它水合当前预设。

## 工作树：可选、可换（本轮补齐）

- **建格时选目录**：头部有一个工作树下拉（选项来自 `worktree.list`，首项「当前目录」）。选中某个已有 worktree → `pane.add` 带 `cwd`，会话直接落在那个目录，**不会**额外创建 worktree。
- **建格时新建 worktree**：`+ Pane（worktree）` → 宿主 `git worktree add` 后再把 cwd 指过去。
- **建完再换**：每格卡片上的「切到选中」→ `pane.worktree`（带 `path`）→ 宿主持久化 `PaneRecord.worktree` 并调用 `workingDirectory.set(agent, path)` 切换该会话目录。
- 三条路径都不删用户的 worktree 目录（`pane.remove` 只解绑记录）。

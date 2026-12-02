# app.asar 取证（类型层）

目标：用打包产物里的**实际代码**回答 `api-findings.md` 里两条阻塞项。结论先行：**一条已解决，一条定位到了正确文件但未读完。**

## 0. 方法（可复现）

```sh
for d in /Applications/*Harness*.app; do A="$d"; done
npx --cache /tmp/npc -y @electron/asar list "$A/Contents/Resources/app.asar" > /tmp/asar-list.txt
# 25,422 条

# 抽取单个文件：它写到当前目录，不是 stdout；路径要脱掉前导 /
P=$(grep -E 'dsh-api-session-controller/lib/types/agent\.js$' /tmp/asar-list.txt | head -1)
cd /tmp && npx --cache /tmp/npc -y @electron/asar extract-file \
  "$A/Contents/Resources/app.asar" "${P#/}"
# → /tmp/agent.js (22,850 B)
```

注意：`plain npx` 在本机会因 `~/.npm` 权限失败，必须带 `--cache /tmp/npc`。

## 1. 重要事实：这个构建**没有任何 `.d.ts`**

`grep -c '\.d\.ts$' /tmp/asar-list.txt` → `0`。

所以「读类型声明」这条路不通；但**成品 JS 都在**，且更有价值（它们就是运行时行为本身）。

## 2. 客户端 UI 包齐全（M1 的蓝本在这）

```
@deepseek-ai/dsh-client-ui-session/lib/client.js        ← 「每格 re-host 原生会话」的实现
@deepseek-ai/dsh-client-ui-conversation/lib/client.js   ← 对话区组件
@deepseek-ai/dsh-client-ui-layout/lib/client.js
@deepseek-ai/dsh-client-ui-sidebar-right/lib/client.js
```
（scope 拼写以 `asar-list.txt` 为准，勿手打；上面每行都应对应包 `lib/index.js` = host 入口、`lib/client.js` = 浏览器半）

宿侧相关包：`dsh-agent`、`dsh-api-session-controller`、`dsh-llm`、`dsh-working-directory`、`dsh-experimental-tool-worktree`、`dsh-session-title`。

## 3. 阻塞项 #2：`resolveAgent` 对冷会话 —— ✅ 已解决：会 resume

文件：`@deepseek-ai/dsh-api-session-controller/lib/types/agent.js`（抽到 `/tmp/agent.js`，22,850 B）

- L158 注释原文：`Resolve or resume one ordinary Session, deduplicating concurrent resumes.`
- L181-187：`this.resumes.get(sessionId)` → 未命中则 `this.resume(sessionId, observation)`，并发去重（同一会话只 resume 一次）
- L211：resume 失败返回 `{ error: new RemoteError('gateway/internal', 'resume failed for session "…"') }`
- L304：会话不存在时 `throw new ApiSessionNotFound('session "…" not found')`，由上层转成 `{ error }`

**对我们的意义**：广播可以发给「还没打开的 pane」——host 侧 `resolveAgent` 会把它拉起来。M2 不需要先打开每个 pane。

⚠️ 仍需注意：`apiSessionSubagentOwnershipError`（文件顶部）——被 subagent 路由占用的会话不能直接投递，会报 `session/agent-busy`。pane 会话不要建成 subagent（与 api-findings 里「不要设 origin/parentSession」一致）。

## 4. 阻塞项 #1：`agents.create` 不传 parent/origin/seed —— ⏳ 未完成

`ApiSessionAgentController` 只负责 resolve/resume；`create` 在 **`dsh-agent`** 里，且它是**委派**：
`lib/index.js:582-586` → `async create(options) { … Reflect.apply(target.createAgent, receiver, [ownerCtx, options]) }`。
所以参数校验在 **`@deepseek-ai/dsh-agent-loop`**（以 asar-list 为准）的 `lib/index.js`（单文件包）。

下次抽取（一条命令）：

```
P=$(grep -E 'dsh-agent-loop/lib/index\.js$' /tmp/asar-list.txt | head -1)
```
（`head -1`）然后在 `/tmp/asarx` 里跑
`npx --cache /tmp/npc -y @electron/asar extract-file "$A/Contents/Resources/app.asar" "${P#/}"`
（`@electron/asar` → 实际为 `@electron/asar`），再 grep `createAgent`。

## 5. 下一步顺序

1. 抽 `dsh-agent` 的建会话代码，确认最小 create 参数（解 #1）→ 即可写 M2 的「建 pane」。
2. 抽 `dsh-client-ui-session/lib/client.js`，确认「每格挂真会话」的入参（slot 名 + sessionId 传递）→ 即可写 M1 的真视图。
3. 装载验证（M0-c）仍缺 `dsh` CLI 入口，待用户提供路径或授权改 profile。
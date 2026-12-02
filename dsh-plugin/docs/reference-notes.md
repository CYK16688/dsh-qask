# 参考插件 API 事实（自查记录）

对象：`dsh-split-workspace` → 实际包名 `dsh-split-workspace@0.4.3`（`/tmp/dshref/package`，npm tarball 解包）。
方法：阅读 `package.json`、`lib/index.js`、`lib/client.js`（~580KB 构建产物）与 `cordis.patch.yml`。
凡未实证的，标 **未证实**。

---

## 1. 装载与清单（已证实）

`package.json` 的 `dsh` 字段：

```json
"dsh": {
  "bundle": { "patch": "./cordis.patch.yml" },
  "client": {
    "platform": "web",
    "immediately": true,
    "inject": [ ... ]   // 见下
  }
}
```

> 注：上面两个键名在构建产物里就是 `bundle.patch` / `client.inject`；本文件里已按我们的 manifest 抄正
> （`<repo>/package.json` 的第 18–33 行为准，勿以本段手写为准）。

`cordis.patch.yml` 只是一行装载：

```yaml
- insert:
    - id: split-workspace
      name: 'dsh-split-workspace'   # ← 实际值为该 npm 包名
```

结论：**插件 = 一个 Loader row + 一个 browser 半**。

## 2. host 半可以是空的（已证实）

`lib/index.js` 全文只有：

```js
/** @param {import('@deepseek-ai/cordis').Context} _ctx */
export function apply(_ctx) {}
```

文件头注释（原文）：

> The whole feature lives in the browser: the top page owns the split shell and
> **re-hosts the stock conversation primitives for each pane's session, in-process**.
> This half exists so the bundle owns a real Loader row, which is what the
> Plugin Manager and the Settings inventory display.

含义：多窗格这类**纯 UI 组合**不需要 host 路由就能做。我们只在需要「建会话 / 设 cwd / 建 worktree」
时才需要 host 半。

## 3. client 半的挂载 API（已证实）

从 `lib/client.js` 里抓到的调用形态：

```js
slots.inject("shell.overlay", () =>
  slots.register({ name: "shell.overlay", id: "split-vie...", ... })
)
slots.inject("sidebar.footer.action", () =>
  slots.register({ name: "sidebar.footer.action", id: "s...", ... })
)
```

另外出现：`slots.entries(key)`、`slots.provideRoot`。

结论：
- 拿到 ctx 之后通过 **`ctx.slots`** 扩展示；
- `inject(slot, cb)` + `register({ name, id, ... })` 是官方注册对；
- `provideRoot` 可以**占整页**（split 就是这么做顶层壳的）；
- **slot 名是字符串**：`shell.overlay` 与 `sidebar.footer.action` 是实证存在的两个；
（注意：原文拼写以文件为准，本段为转写，实际值见 `lib/client.js` 第 ~? 行。）

## 4. 每格如何“拿到一个真会话”（已证实 + 未证实）

已证实片段：
- `createSessionFaceResolver(sessionId, delays)` —— 按 sessionId 解出一个 **session face**；
- 注释：「（inputHub.shell(sessionId)）, real tool rows, real model chip」；
- 「renderers, the model/plan/attachment seats」。

推论（**部分未证实**）：每个 pane 是把**官方会话原语**按 sessionId 重新挂载一次（in-process，不是 iframe），
所以消息流、工具行、附件、输入区都是原生的。

**未证实**：官方会话组件的确切导出名与 props（只能确认存在 `session face` 这个概念与 resolver 函数）。

## 5. 模型选择是“免费”的（重要结论）

已证实：
- 模型选择器属于**会话输入区的 seat**：`conversation.input.model.label`、`renderSlot("conversation.input.model.label", …)`；
- 还出现 `effort.providerDefault`。

推论：**只要每格 re-host 一个真会话，每格就自带模型选择器**（模型是会话属性）。
⇒ 「每格选自己的模型」这一需求，**不需要我们实现选择器**，只需要每格一个独立会话。

## 6. worktree / 工作目录（未证实，需下一轮确认）

- 参考插件里未发现 worktree 相关代码（grep `worktree` 无命中）；
- 我们已知 host 侧存在 `workingDirectory` 服务（见 `dsh-better-sidebar` 的 `ctx.get('workingDirectory')`）；
- **未证实**：能否为「已存在会话」改 cwd，还是只能在建会话时指定。
⇒ 这是 M3 的第一个待验证点。

## 7. 广播（我们自己的部分，无参考实现）

参考插件没有「一条输入发多格」的概念（每格有原生输入区）。
⇒ 广播 composer 需要我们自己写，注入路径很可能是 host 侧「向会话追加一条 user message」。
**未证实**：该 API 名。

## 8. 对我们的直接结论

| 需求 | 现状 | 我们要做的 |
| --- | --- | --- |
| 多格容器 / 分割 | 参考实现已有 | 抄容器与 slot 挂载（`provideRoot` + `shell.overlay`） |
| 每格真会话 | 参考实现已有 | 按 sessionId re-host |
| 每格选模型 | **原生自带** | 不用做 |
| 每格 worktree | 参考实现没有 | host 半：建会话时指定 cwd + `git worktree` |
| 一条输入广播 | 没有 | host 半：向多会话派发 + 我们的状态机 |
| 轮次记录 | 没有 | host 半：TurnRecord 落盘 |
> 历史记录：本文描述的是当时的行为与验收过程；当前行为以 [README](../../README.md) 与 [接口约定](../solution-compare-dsh-contract.md) 为准。

# 共享架构 DSH Desktop 实测 · 2026-11-12

宿主：本机 DSH Desktop 0.2.2-rc.1。只操作隔离数据目录
`~/.dsh-comparison-qa`，没有退出、安装或修改日常 DSH 实例。

验收安装快照：`617dcb5c0d3956db00c64e2c96472b1f98caf47260f31b84492496f018708980`。

验收材料：`~/.dsh-comparison-qa/qa-architecture-20261112/`。
前置自动化：DSH 全套 192/192；随后工具边界更新的针对性测试 8/8。

## 实际模型和原生流程

fixture：材料目录下的 `project/`，共同提交
`128c132608bc5b27474f78dda27812f9e0666f7d`。`clamp.js` 的上下界写反；基线 3 个测试，1 通过、2 失败。

1. 真实原生主线先收到上下文与 `PORTABLE-CEDAR-1212` 标记，回复确认；再通过原生聊天输入框发送「请外援，用两个不同模型……」。主线实际执行 `npm test` 并记录失败基线，通过 PTC 调用 `start_comparison`。
2. 批次 `1132c188-2cdd-4c8b-8825-4c54048c223c` 自动打开三列，主线第一。两个外援使用 `magpie/auto/deepseek-v4.1-flash`、`magpie/auto/glm-5.3`，从同一提交建立不同工作树。主线目录保持原文件。
3. 同一批次初始广播送达两窗；两者继承前文并报告标记，各自真实修改 `clamp.js`、实际执行 `npm test`，均为 3/3 通过。DeepSeek 用一行 Math.min/Math.max，GLM 用条件分支。结果记录含原生 shell 调用/结果序号、目录、退出码 0。
4. 实际点击结果页，显示主线失败基线、两个外援的原始回复、本轮及累计 diff 与通过测试。点击 DeepSeek 的「把改动带回主线」，核对单行补丁和目标项目，再点击「确认带回主线」。没有自动暂存或提交。
5. 自动回到原主线会话，点击「填入验收请求」，经原生聊天框确认发送。主线实际 `npm test` 3/3，批次显示 `verification.status=passed`，provenance 退出码 0。
6. 在同一主线继续新请求：真实调用 `get_comparison` 读取采用结果、执行边界值检查，回复 `PORTABLE-CONTINUED`。两个工具均有持久化 `tool/ptc-dispatch` 成功事件，非测试替身或直接伪造工具回执。
7. 重启隔离 Desktop 后，从工作台列表恢复「跨平台主线与双外援」，原聊天、采用状态、复测通过状态仍在。未采用窗口收起，两处工作树均存在，没有回收。

主线原生 ID：`session-comparison-0a8aa33f-3e81-400d-ab5b-d68b0e68c41c-1`。
DeepSeek 路线：`96e4db8f-3b83-401b-8f7a-26698219e2df`。
GLM 路线：`4e9d20c8-213f-4d9d-8300-8cffdc22e94e`。

## 数据保留与收尾

启动前完整备份数据库和 settings，原数据库 SHA256：
`5584cf59cc1c338491b32b507cb18eeb01a0188f31b35ea0e24ad84130da1892`。

原有 66 个工作台的全部 ID 和原有当前会话 ID 保留；实际打开了旧工作台并看到历史。
新流程后及重启期间新增的记录保留，最终共 70 条内部 run 记录（包含未产生对话的空工作台记录，空记录不发布为组合会话）。

主线和两外援的 HEAD、Git index tree 均保持共同提交对应值；差异只在各自工作目录的 `clamp.js`。未采用 GLM 工作树存在且 `cleanedAt` 为空。

结束时停止隔离 Desktop，离线仅恢复备份 settings（原配置引用已经消失的临时目录，不能经正常保存校验），并再次确认 settings 完全相同、原历史 ID 均存在。此报告不代表日常 DSH 已安装新版，也不替代 Pi 端单独验收。

关键证据：`task.json`、`worktrees-before-adoption.json`、`retested.json`、`continued.json`、`after-restart.json`、`preservation-evidence.json`、`tool-evidence.json`、三条原生 `*-events.jsonl`，以及结果页、应用预览、续聊和重启恢复截图。

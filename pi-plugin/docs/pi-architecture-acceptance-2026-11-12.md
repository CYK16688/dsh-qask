# Pi 共享核心架构：真实运行验收

日期：2026-11-12。使用实际 Pi 1.5.2 CLI RPC，加载本次构建的独立
`workbench-adapters/dist/pi/extension.mjs`。模型请求经现有本机 Magpie 网关
发送至真实 `auto/deepseek-v4.1-flash` 和 `auto/glm-5.3`；没有用模拟 provider
替代真实推理。

验收使用独立的 Pi 测试数据目录。
原有 Pi 103 个文件先生成 SHA-256 清单，验收及 UI 检查结束后全部未变。
测试专用 agent 配置、原生 Pi session、工作台存储及 DSH_HOME 兜底目录均独立。
凭据仅从既有本机配置读取并通过进程环境传入，未写入测试配置或报告。

## 已实际完成

1. 真实 Pi 主线读取独立 clamp bug 项目的前文；保留上下文标记
   `PI-CORE-HOST-THEME-1212`。
2. 用户明确要求“请外援，用两个不同模型并行修复”，主线模型实际调用
   `start_comparison`。扩展发出带 run ID 的打开工作台通知，返回
   `waiting_source` 后主线结束当前回合。
3. 工作台按预设生成主线第一、DeepSeek 和 GLM 各一窗。两外援均继承前文，
   从同一提交 `838a551321fa5264c5db0f0db7e648f2b8f8cb82` 各开独立工作树。
4. 两模型分别实际编辑 `clamp.mjs`、执行 `node --test`。四次一次性审批分别
   对两窗的 edit 与 bash 放行，范围限定在测试工作树；两边均记录独立测试
   退出码 0、一个文件的本轮及累计差异。主线文件此时未变化。
5. 结果页数据同时包含主线参考与两个外援回复、diff、测试。选 DeepSeek，
   预览后将其改动带回原主线；未采用的 GLM 工作树保留。
6. 真实 Pi 主线继续执行测试。首次模型自行使用 `cd <cwd> && node --test`，
   被现有证据规则保守保留为组合命令报告，没有错误标成已核实通过。
   随后明确要求单独执行 `node --test`，原生工具实际执行并返回退出码 0，
   工作台的主线复测状态变为 `passed`。
7. 退出并以原 Pi session 文件重启，运行 `/qask`。原 run、三条 session、
   两条结果 ID 均恢复，未创建替代历史。
8. 在连接真实 Pi CLI 的工作台网页中实际打开“结果”和“对话”，确认主线第一、
   三列布局、已带回主线/验证通过、两个外援测试及 diff 摘要、原始聊天历史。
   这一步使用 Ego Chromium；本次未测试 Electron 专有网页嵌入桥。

## 证据

- run ID：`0e02766f-cccf-4b0b-9eed-f1dc03fd3c41`
- source session：`pi-live-0799e9bcd4deec3bb795990ca75cd5220581a99869a1d6f12ddef802c63031f0`
- 隔离目录的 `evidence/summary.json`：最终结论、主线测试原始输出及出处。
- `comparison.json`：两外援的原始回复、结果快照、diff、已核实测试。
- `invocation.json`：真实主线工具调用及自动打开通知。
- `application-preview.json`、`application-applied.json`：预览、应用状态。
- `final-run.json`：主线 `verification.status=passed`，exitCode 0，原生事件序号 27/28。
- `history-restored.json`：重启恢复的 session/result ID。
- `history-before.json`、`history-after.json`：原有 Pi 数据完整性。
- `pi-results.png`、`pi-three-conversations.png`：真实工作台界面截图。
- `events.json`、`resume-events.json`、`approvals.json`：保留第一次组合命令和后续
  单独测试全过程，避免把首次待核实状态掩盖成一次通过。

`acceptance-*.mjs` 位于隔离目录的 `scripts/`。这些脚本引用该次 fixture，
不能直接当成无状态测试反复运行；新的完整验收应另建隔离目录。

源码随后归入 `pi-plugin/src`，独立构建与15项回归再次全部通过；原构建入口保留兼容。

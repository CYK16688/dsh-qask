# 请外援：共享核心与独立宿主

## 目录与依赖

| 目录 | 职责 |
| --- | --- |
| `workbench-core/src` | 工作台、广播批次、结果、Git 快照/应用/回收、历史数据；共享 API 与工具定义 |
| `workbench-ui/src` | 布局、设置、广播、结果和网页窗口；聊天组件与浏览器能力由宿主注入 |
| `dsh-plugin/src` | DSH 服务与事件适配、原生聊天、侧栏、插件入口；兼容旧模块导出 |
| `pi-plugin/src` | Pi 原生会话/实时主线、队列、团队、审批、桌面窗口与聊天渲染 |
| `dsh-plugin/src/theme.css` | DSH 原生设计变量映射和原生聊天尺寸适配 |
| `pi-plugin/theme.css` | Pi 独立颜色、字体、圆角、阴影 |
| `workbench-adapters` | 旧构建、测试及模块路径的兼容入口，业务实现已移入 Pi 插件 |

共享核心不导入任一宿主或 UI。`ComparisonService` 必须注入 `ComparisonNative` 与 `WorkbenchHostPort`；上下文和队列事件先由宿主适配为共同事件格式。共享工具只接收规范化的 sessionId、events、callId、子任务身份与取消信号，不访问 DSH 的服务容器。

共享 UI 使用 `--qask-*` 外观变量。DSH 注入自己的原生聊天组件，Pi 注入连接真实 Pi 会话的聊天组件；不要求 Pi 模仿 DSH 内部服务。网页 bridge 也是注入项，缺少嵌入能力时不假装已适配。

## 数据兼容

没有迁移或重新编号原会话/工作台。原 `state.json` 版本、run/session/request ID、继续执行引用、浏览器缓存 key 与 ownership record 保持兼容。历史 `dsh-multipane`、`dsh-turn` 字符串属于既有持久化协议，不表示运行时仍依赖 DSH。

DSH 延续 DSH_HOME 数据路径；Pi 显式构造 `options.dataDir/plugin-data/dsh-multipane/comparisons` 的 Store，其他资源也在该 dataDir 作用域内。不能仅依赖异步 scope 来推断数据库位置。两个插件分别打包，安装后的运行文件无需查找仓库内另一插件的源码。

自动测试启动器强制隔离 DSH_HOME 和 QASK_WORKBENCH_DATA_DIR。目录隔离测试同时验证被保护目录原文件字节不变，历史兼容测试验证记录、ID 和未知字段保留。

## 构建与验证

```sh
npm ci --prefix dsh-plugin
npm test --prefix dsh-plugin
npm ci --prefix pi-plugin
npm test --prefix pi-plugin
node --test workbench-core/test/*.mjs workbench-ui/test/*.mjs
```

DSH 产物是 `dsh-plugin/lib`，含共享 ESM chunks 与宿主原生 client bundle。Pi 产物是 `pi-plugin/dist`，插件入口 `pi-plugin/extension.mjs`；旧 `workbench-adapters/dist/pi` 仍输出兼容安装包。

共享功能变更应跑两端测试；宿主 SDK 改动先改该宿主 adapter。主题变更仅改本端 theme。每次升级必须再验证主线唤起、继承上下文、两模型广播、结果选择/带回、继续执行及重启恢复；mock provider 测试不能替代真实模型验收。

## 宿主能力边界

- Pi 已进入原生 steer 队列的单条消息不能可靠单独撤回；工作台排队阶段可取消，不将未确认取消标成成功。
- 实施能力由真实沙箱探测和权限决定，不用提示词代替写入隔离。Pi Windows 等未验证能力不能宣称与 DSH 等同。
- 测试“通过”需要可归属的真实退出码。`cd ... && node --test` 等组合命令仍保守标为报告结果；独立 `node --test` 才能确认为本轮复测。
- 新宿主至少要实现会话恢复/上下文边界、模型选择、队列投递、子任务汇总、权限、结果事件和继续执行的契约，不能仅实现聊天 HTTP 接口。

## 2026-11-12 实际验收

DSH 与 Pi 均使用隔离项目和真实 DeepSeek/GLM 模型完成主线自动唤起、同一提交的两棵独立工作树修复、结果对比、预览带回原主线和实际复测，重启后恢复历史；未采用工作树保留。

详见 `dsh-plugin/docs/acceptance/architecture-dsh-acceptance-2026-11-12.md` 与 `pi-plugin/docs/pi-architecture-acceptance-2026-11-12.md`。

### 开发过程中发生的数据隔离故障

Pi 新 Store 最初在 scope 外构造，早期两轮测试误写日常 DSH 默认数据库设置，并追加7条测试工作台。测试立即停止；故障已改为显式 dataDir 注入，增加测试启动器的第二层隔离与字节级回归。

原12条工作台记录内容与修改时间保留，7条合成记录完整备份后从日常列表移出。原任务预设及双窗口模型从已有配置记录/原生会话事件恢复。**没有完整误写前设置快照，不能证明所有可选偏好逐字段还原；其余项使用产品默认值。** 恢复报告与原始备份保存在本机私有目录。该事故不应与隔离 DSH 验收中原66条工作台的完整恢复混淆。

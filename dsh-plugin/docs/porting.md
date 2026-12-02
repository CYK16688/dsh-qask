# 多平台移植指南

「请外援」有 DSH 与 Pi 两个独立宿主插件，共用工作台核心和界面。各宿主负责原生会话、项目入口、权限和存储适配。

## 分层

```
workbench-core/   平台无关：对比工作流、状态机、持久化、Git/工作树、快照、结果计算
workbench-ui/      平台无关：多窗格布局、结果卡、广播编辑器、设置面板（能力由宿主注入）
├─ dsh-plugin/     DSH 适配层：把 DSH 的 session/model/worktree/delivery 映射到核心的端口，并构建发布
└─ pi-plugin/      Pi 适配层：同上，映射 Pi 的运行时
```

**规则（由 `workbench-core/test/portability-guard.mjs` 强制）：**
- `workbench-core`、`workbench-ui` 不得 import 任何平台 SDK（`@deepseek-ai/*`）、不得 import `dsh-plugin`/`pi-plugin`、
  不得引用平台专有模块（`pi-native`、`comparison-native` 等）。
- 平台差异只允许出现在 `*-plugin/` 内。

## 适配层契约：`ComparisonNative`

核心通过 `workbench-core/src/host.ts` 的 `ComparisonNative` 接口调用宿主能力。会话删除另由 `NativeSessionDeletionPort` 提供，只需实现宿主记录的预览、归档、删除与子会话查询。确认和中断后的恢复由共享服务处理。

| 分组 | 方法 | 职责 |
| --- | --- | --- |
| 观测 | `observe(sessionId)` | 返回规范化的事件流 + 会话状态（cwd、是否忙碌、子任务、模型、权限） |
| | `readEvents / readOwnEvents / readDurableEvents` | 读取会话事件（全部 / 仅本插件投递 / 持久化） |
| | `readSessionReferences(cwd)` | 某目录下有哪些会话（判断工作树是否被占用） |
| 会话 | `createCandidate(input)` | 从某会话的某事件位置 fork 出一个新会话（指定 cwd/模型/指令/模式） |
| | `isCandidate(sessionId)` | 判断某会话是否本插件创建 |
| | `assertRouteWritable(sessionId, cwd, verifiedRepoRoot)` | 验证窗口工作树及其实际可写范围，不走旧授权实施接口 |
| | `allowComparisonSource(...)` | 允许某会话作为继续入口 |
| 模型 | `readSelectedModel / readManagedModelSelection` | 读取某会话当前模型 |
| | `selectTaskModel / selectLayoutModel / readLayoutModelSelection` | 选择并回读模型 |
| 投递 | `deliver(input)` | 投递一条消息（queue/steer），返回 queued/steered/sent/timeout |
| | `cancelQueued(sessionId, requestId)` | 取消未消费的待发消息 |
| 归档/删除 | `archiveCandidate / unarchiveCandidate / readCandidateArchiveTree` | 归档/恢复会话 |
| | `previewAdoptionSessions? / removeAdoptionSession?` | 采纳时永久删除未选会话（可选能力） |
| 采纳上下文 | `recordAdoptionContext? / prepareAdoptionContext?` | 把采纳结果作为**参考上下文**写回（不新起用户回合） |
| 能力 | `capabilities() / canCreateWorkbench()` | 报告 plan/trial 是否可用等 |
| 工具 | `activateTools(scope)` | 把 compare 工具注册到平台工具系统 |

`?` 标记的是可选能力。宿主可以逐项接入，对应入口根据能力开放。

## 新增一个平台（例如 X）

1. 复制 `dsh-plugin` 或 `pi-plugin` 作为 `x-plugin`（它是最贴近新平台的模板）。
2. 实现 `ComparisonNative`：新建 `x-plugin/src/x-native.ts`，把 X 的 session/model/worktree/delivery API 映射到接口方法。
   可先只实现观测+投递+建模（只读对比可用），再逐步补工作树/归档/删除。
3. 宿主装配：在 `x-plugin/src/index.ts` 里 `new ComparisonService(hostPort, { native: createXNative(ctx) })`，
   并把 `workbench-ui` 的多窗格视图接到 X 的会话渲染能力（见 `WorkbenchHostPort`）。
4. **声明平台名**：启动时调用 `setPlatformName('X')`（`workbench-core/src/platform.ts`）。
   共享核心的用户文案和生成的合并提交信息都用这个名字；不设置时回退为中性词「宿主」，
   不会误显示别的平台名。
5. 构建：参照 `pi-plugin/build.mjs`，用 esbuild 把 `workbench-core/src`、`workbench-ui/src` bundle 进本插件产物
   （产物自包含，不依赖源码兄弟目录）。
6. 自测：`scripts/test-isolated.mjs` 已随包附带；`npm run test:portability` 校验核心未被污染
   （含"核心源码不得出现具体平台名"一条，防止文案把别的宿主名字带给用户）。

## 现状与已知差异

- 两个插件共享工作台、广播、结果和 Git 工作流。合入单个窗口时都可以选择在目标目录继续对话。
- 两个插件都支持项目登记、归档与恢复、解散组合和删除各自管理的会话。Pi 将新选目录加入自己的侧栏，终端原始记录仍由 Pi 管理。
- 两个插件都能在合入或结束对比时选择清理工作树。Pi 也提供原有的回收和恢复入口。
- DSH 的宿主入口分别装配模型目录、工作树接续和原生客户端能力。HTTP 传输、会话删除流程及确认弹窗由两个宿主共享。
- **构建产物**：`dsh-plugin/lib`、`pi-plugin/dist`，均自包含。
- 独立构建 Pi 插件时，将 `QASK_WORKBENCH_SRC` 指向包含 `workbench-core` 和 `workbench-ui` 的目录，或将两个共享包放入 `pi-plugin/vendor/`。

# 插件包结构与安装（对齐 DSH 官方插件规范）

## 官方模型

DSH 插件以 **cordis 包**形式安装：安装器只发布 `package.json`、`cordis.patch.yml`、`icon.svg`、`locale/`、`lib/` 到
`DSH_HOME/local-plugins/dsh-qask/<内容哈希>/`，再在 profile 的 `node_modules` 下用软链指向它。

- 宿主入口：`lib/index.js`（`exports["."]`），由 `cordis.patch.yml` 的 `insert` 行挂载。
- 客户端入口：`lib/dsh-client.js`（`exports["./client"]`），由 `package.json` 的 `dsh.client` 声明（platform: web、inject 列表）。
- **发布产物必须自包含**：`lib/` 由 esbuild 打包，把共享包源码内联进来，运行期不解析源码兄弟包。

## 本仓库的包图

```
Qask/
├─ dsh-plugin/          ← DSH 插件包（宿主 + 客户端），发布 lib/
├─ pi-plugin/           ← Pi 插件包，复用同一批共享包
├─ workbench-core/      ← 共享：工作流/持久化/原生桥接（无 UI）
├─ workbench-ui/        ← 共享：组件/布局（注入宿主能力）
└─ workbench-adapters/  ← 共享：平台适配
```

dsh-plugin 与 pi-plugin 通过 `src/` 里的 re-export（`export * from '../../workbench-core/src/...'`）
消费三个共享包。**这是有意的单仓多包结构**，不是冗余：两个插件共用同一套对比/工作树/持久化逻辑。

## 对官方规范的两点落实

1. **自包含测试**：`npm test` 使用 `dsh-plugin/scripts/test-isolated.mjs`（随包附带），在隔离的 `DSH_HOME` 里跑，
   不再依赖工作区外的 `../tools`。这样单独检出 `dsh-plugin` 也能构建与自测。
2. **发布自包含**：`npm run build` 用 esbuild bundle`splitting` 把共享包打进 `lib/` 与 `lib/shared/`，
   安装快照无需携带共享包源码即可运行。

## 安装

```sh
# 先完全退出 DSH Desktop
cd dsh-plugin && npm ci && npm test && npm run install:desktop
```

安装器按内容哈希生成快照并切换 profile 软链；旧快照保留可回滚。日常 Desktop 不直接链接源码目录。

## 维护

- `ComparisonStore.maintenance()` 在插件 `activate()` 时清理过期的 `.state-*.tmp` 写入文件。工作台和继续记录作为用户历史保留。

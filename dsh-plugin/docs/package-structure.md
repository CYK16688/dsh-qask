# 插件包结构与安装（对齐 DSH 官方插件规范）

## 官方模型

DSH 插件以 **cordis 包**形式安装：安装器只发布 `package.json`、`cordis.patch.yml`、`icon.svg`、`locale/`、`lib/` 到
`DSH_HOME/local-plugins/dsh-qask/<内容哈希>/`，再在 profile 的 `node_modules` 下用软链指向它。

- 宿主入口：`lib/index.js`（`exports["."]`），由 `cordis.patch.yml` 的 `insert` 行挂载。
- 客户端入口：`lib/dsh-client.js`（`exports["./client"]`），由 `package.json` 的 `dsh.client` 声明（platform: web、inject 列表）。
- **发布产物必须自包含**：`lib/` 由 esbuild 打包，把共享包源码内联进来，运行期不解析源码兄弟包。

## 本仓库的包图

```
qask-plugins/
├─ dsh-plugin/          ← DSH 插件包（宿主 + 客户端），发布 lib/
├─ pi-plugin/           ← Pi 插件包，复用同一批共享包
├─ workbench-core/      ← 共享：工作流、数据模型和宿主契约
├─ workbench-ui/        ← 共享：组件/布局（注入宿主能力）
└─ workbench-adapters/  ← 旧 Pi 构建和导入的兼容入口
```

两个插件在构建时引用 `workbench-core/` 和 `workbench-ui/`。宿主服务、主题和安装入口由各自的插件维护。

## 对官方规范的两点落实

1. **自包含测试**：`npm test` 使用 `dsh-plugin/scripts/test-isolated.mjs`（随包附带），在隔离的 `DSH_HOME` 里跑，
   源码构建和自测使用仓库中的两个共享目录。发布包的 `release-source/` 附带同一布局。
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

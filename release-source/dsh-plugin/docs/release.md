# 发布与分发指南

## DSH 官方插件安装机制（已核实）

`dsh plugin --profile <name> add <package>` 把参数原样转发给 pnpm，所以支持 pnpm 的全部来源：

| 来源 | 命令 |
| --- | --- |
| npm registry | `add dsh-qask` |
| GitHub 仓库(git) | `add github:CYK16688/dsh-qask` |
| tarball | `add ./dsh-qask-X.Y.Z.tgz`（换成实际文件名） |
| 本地目录 | `add /path/to/dist-pkg` |

> 直接 `add github:CYK16688/Qask` 装不到本插件——那是 Electron 主应用（qask, private），
> 且 dsh-plugin/lib 未提交到主仓。要从 GitHub 装，用「方式 B：独立发布仓」。

## 打包

版本号和中文简介维护在插件的 `package.json`。构建时会同步 README 首段、DSH 中文简介和锁文件版本。英文简介维护在 `locale/en.json`。

从已审查的源码提交检出干净工作区。进入 `dsh-plugin/` 执行 `npm ci`，再选择下面的分发方式。`npm pack` 和 `npm publish` 通过 `prepack` 执行 `verify`，`npm run release` 也会先跑同一套验证。记录源码提交、版本标签及 tarball 的 SHA-256。

`dist-pkg/` 可直接安装，也可用作独立 GitHub 分发仓的根目录。产物附带 `LICENSE`、`NOTICE`、`COMMERCIAL-LICENSE.md` 和 `release-source/`。从对应源码重建时，在 `release-source/dsh-plugin/` 执行 `npm ci && npm run build`。

## 三种分发方式

### A. npm registry（推荐）

1. 按下节更新独立发布仓的 `main` 分支。
2. 打开 [Publish to npm](https://github.com/CYK16688/dsh-qask/actions/workflows/publish-npm.yml)，点 **Run workflow**，选择 `main` 并输入与 `package.json` 一致的版本。
3. 勾选 **Publish this version to the npm latest tag** 后运行。GitHub Actions 使用 npm 可信发布。未勾选时，工作流验证打包产物和 OIDC 授权。
4. 发布完成后，在源码的 `dsh-plugin/` 运行 `npm run sync:metadata -- --github`，用同一份文案更新 GitHub 仓库简介。日常 DSH 安装这个 npm 版本，重启后可在插件详情核对版本和简介。

用户安装命令为 `dsh plugin --profile desktop add dsh-qask`。

### B. 独立 GitHub 发布仓（git 安装）

在源码的 `dsh-plugin/` 运行 `npm run release`。把生成的 `dist-pkg/` 产物更新到独立发布仓的 `main`，保留发布仓维护的 `.github/`。编译结果 `lib/` 随仓提交。

用户也可以用 `dsh plugin --profile desktop add github:CYK16688/dsh-qask` 安装。

### C. tarball 离线
```sh
cd dsh-plugin && npm run pack
# 用户：dsh plugin --profile desktop add ./dsh-qask-X.Y.Z.tgz
```

## 安装后启用

第一次安装前，先打开一次 DSH Desktop 以初始化配置，完全退出后再运行安装命令。默认 profile 名称为 `desktop`。macOS 应用自带 CLI 位于 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`。

安装只把包放进 profile。侧栏是否出现「请外援」取决于 profile 是否加载该 bundle
（Loader 按 cordis.patch.yml 的 insert 挂载 multipane）。未见入口时检查该行是否启用。

由旧包 `dsh-multipane` 升级时，完全退出桌面应用。先在同一 profile 安装新版，确认成功后执行
`dsh plugin --profile <name> remove dsh-multipane`。待旧包移除成功再启动。原生会话和当前工作台数据沿用原目录，旧版多窗记录留在原处。
仓库内的 `npm run install:desktop` 会在本地安装时完成包名切换。

## 前置条件

目标机器需安装 DeepSeek Harness Desktop 及其自带的 `dsh` CLI。当前桌面验收基线为 macOS 0.2.2-rc.5。Linux CI 运行完整插件回归与打包检查。Windows CI 运行构建、客户端与 Git 状态测试，Windows 桌面端待验收，当前安全删除工作树还依赖 macOS 或 Linux 的目录占用检查。

从源码构建需要 Node.js 22.12 或更高版本。开发者可在源码仓的 `dsh-plugin/` 运行 `npm run install:desktop`，从发布包的对应源码构建时进入 `release-source/dsh-plugin/`。

# 请外援的构建与发布

`CYK16688/qask-plugins` 同时维护 DSH 插件和 Pi 扩展。日常开发在同一仓库进行，发布时选择其中一个包。Qask 桌面应用在 [Qask 仓库](https://github.com/CYK16688/Qask) 单独构建和发布。

## 安装

**DSH**　先启动一次 DSH Desktop 以初始化配置，再完全退出。使用 DSH 自带的 CLI 安装，重新打开应用后，在侧栏选择「请外援」。

```sh
dsh plugin --profile desktop add dsh-qask
```

如果 macOS 提示 `profile "desktop" is managed exclusively by the Electron application`，终端调用的是另行安装的 CLI。改用桌面应用随附的命令：

```sh
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add dsh-qask
```

此前通过 `add github:CYK16688/dsh-qask` 安装的用户，升级时请改用上述 npm 命令，或把最后一个参数换成经过验证的本地 `.tgz` 路径。GitHub 的 `main` 现在同时存放两个插件的源码。使用其他 profile 时，将 `desktop` 换成相应名称。旧包 `dsh-multipane` 的用户可在新版安装成功后，在同一 profile 执行 `dsh plugin --profile desktop remove dsh-multipane`。

**Pi**　从源码安装见 [Pi 安装与用法](https://github.com/CYK16688/qask-plugins/tree/main/pi-plugin#readme)。拿到 Actions 构建的 Pi tarball 后，也可以将它解压到长期保留的空目录，安装运行依赖，再把该目录交给 Pi。例如在存放 tarball 的目录运行以下命令，将文件名换成实际版本：

```sh
mkdir -p "$HOME/.local/share/pi-qask-workbench"
tar -xzf pi-qask-workbench-X.Y.Z.tgz -C "$HOME/.local/share/pi-qask-workbench" --strip-components=1
npm install --prefix "$HOME/.local/share/pi-qask-workbench" --omit=dev
pi install "$HOME/.local/share/pi-qask-workbench"
```

## 从源码打包

进入目标插件目录后运行以下命令。DSH 需要 Node.js 22.12+，Pi 需要 22.19+。

```sh
npm ci
npm pack
```

DSH 的 `prepack` 执行完整验证；本地发布 Pi 前另执行 `npm run verify`。两个包均含运行文件、许可证及 `release-source/`：解包后，可在 `release-source/dsh-plugin/` 或 `release-source/pi-plugin/` 执行 `npm ci && npm run build` 重建对应版本。生成的包、编译目录和随包源码由构建产生。

DSH 的版本和中文简介取自 `dsh-plugin/package.json`，构建同步 README 首段、中文元数据和锁文件版本。随包源码包含文档配图，构建后可用 `npm run release` 重新组装 `dist-pkg/`。

在源码仓从 `dsh-plugin/` 执行 `npm run install:desktop` 可安装本地开发版。先启动一次 DSH Desktop 初始化 profile，再完全退出。安装器会确认 profile 及其本地模块都指向这次构建的快照。Windows 需先在 DSH Desktop 中安装终端命令，使随附的 `dsh.cmd` 能通过 PATH 找到。

## 维护者发布流程

1. 在目标插件目录更新包版本和锁文件，将修改合入 `main`，等待插件 CI 通过。两个包使用各自的版本号。
2. 打开 [npm 发布工作流](https://github.com/CYK16688/qask-plugins/actions/workflows/publish-npm.yml)，选 `main`，将 `package` 设为 `dsh-qask` 或 `pi-qask-workbench`，在 `version` 填该包清单中的版本。保留所有复选框的默认值即可运行验证，从本次运行的 Artifacts 下载并解压得到 tarball。单独勾选 `check_trust` 可在不发布新版本的情况下验证目标包的 npm OIDC 授权。
3. 需要长期公开的下载地址时，勾选 `github_release`。工作流将本轮验证的 tarball 和 SHA-256 上传至 [GitHub Releases](https://github.com/CYK16688/qask-plugins/releases)，标签为 `包名-v版本号`。两个插件分别打标签。已有版本发布后若代码变化，应先升版。
4. 要发布到 npm，再运行同一工作流并勾选 `publish`。只有明确选择的包会发布。DSH 沿用 npm 包 `dsh-qask`；`pi-qask-workbench` 首次公开发布后，Pi 用户也可用 `pi install npm:pi-qask-workbench` 安装。

npm 的可信发布授权按包配置。为目标包绑定 GitHub 所有者 `CYK16688`、仓库 `qask-plugins`、工作流 `publish-npm.yml`，并允许直接发布。Pi 首次上架时，如果包名尚未归属维护者，可由有权限的 npm 账号首次发布已验证 tarball，随后在该包设置中绑定可信发布。DSH 的授权只适用于 DSH 包。[npm 可信发布说明](https://docs.npmjs.com/trusted-publishers/)

## 验证范围

DSH 清单通过 `engines.dsh` 声明宿主版本范围 `>=0.2.2-rc.5 <0.3.0-0`，排除早于 rc.5 的版本和 0.3.0 系列的预发布版。支持该检查的 DSH 会在安装和加载插件时检查版本范围。`dsh.manifestVersion: 1` 标记清单格式。DSH 桌面验收基线为 macOS 0.2.2-rc.5。Windows 的构建和部分 Git 行为由 CI 检查，桌面交互仍需实机验证。Pi 的宿主版本与平台能力见 [Pi 使用说明](https://github.com/CYK16688/qask-plugins/tree/main/pi-plugin#readme)。

DSH 宿主升级时，在隔离 Desktop profile 安装待发布的 tarball，复核以下宿主内部接口。版本范围只约束插件准入，接口行为以目标宿主验证为准。

- **采纳后继续**。先使用宿主 Session 模块导出的记录接口，必要时只读查询 Loader 已链接的模块，校验记录接口与当前 Session 实例匹配。验证采纳上下文持久化并能在重启后读回。
- **各窗独立选模型**。模型目录适配需要会话作用域内可替换的 `store` 和 `sessions` 字段。验证布局窗和任务窗分别保存所选模型，缺少预期字段时提示用户，关窗后原生选择器恢复。
- **永久删除**。已加载的空闲会话通过 Cordis Fiber 中匹配归属的原生生命周期效果释放。宿主提供会话投影缓存时，冷会话清理通过 `sessionProjectionCache.table` 按会话 ID 删除并复核。验证缓存契约变化时保留日志，以及日志已删除但缓存清理失败时，重启可继续执行原确认任务。
- **工作树操作**。宿主发送消息的准入和文件候选查询通过包装已有原生方法接入。验证宿主方法无法安全包装时，原生发送仍可使用，依赖实时占用证据的工作树回收停止。

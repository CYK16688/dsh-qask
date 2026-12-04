# 请外援 · Qask Workbench

在 DSH 或 Pi 里让多个模型一起做项目。可以把同一个问题发给几个模型，对比回复和代码改动后选一路继续；也可以给各窗口分配不同模块，在独立 Git 工作树里并行开发，再把需要的改动合回目标分支。DSH Desktop 可在宿主内并排打开 AI 网站。Pi 在 macOS 14 及以上可从终端打开插件自带的网页窗口。[三种使用流程与验收记录](docs/journey-workbench-intents.md)

## 安装

### DeepSeek Harness Desktop

先启动一次 DSH Desktop，让应用创建桌面配置，然后完全退出。使用 DSH Desktop 随附的 `dsh` 命令从 npm 安装插件。

```sh
dsh plugin --profile desktop add dsh-qask
```

如果 macOS 上的 `dsh` 提示 `desktop` 配置只能由 Electron 管理，直接调用应用随附的 CLI。

```sh
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add dsh-qask
```

重新打开 DSH Desktop，在侧栏选择「请外援」。[DSH 使用说明](dsh-plugin/README.md)

### Pi

安装 Pi 和 Node.js 22.19 或更高版本后，从源码构建并安装扩展。

```sh
git clone https://github.com/CYK16688/qask-plugins.git
cd qask-plugins
npm ci --prefix pi-plugin
npm run build --prefix pi-plugin
pi install "$(pwd)/pi-plugin"
```

重新启动 Pi。在终端输入 `/qask` 接续当前会话，或用 `/qask new` 打开独立工作台。[Pi 使用说明](pi-plugin/README.md)

如果只想在桌面上并排使用 AI 网站，可以直接安装 [Qask 桌面版](https://github.com/CYK16688/Qask)。

## 开发与发布

`workbench-core/` 管理广播、结果、工作树和合入，`workbench-ui/` 提供共享界面。`dsh-plugin/` 和 `pi-plugin/` 分别接入各自宿主的会话、模型、审批和原生交互。两个插件各自维护版本号、依赖锁文件和安装包。

从仓库根目录运行目标插件的命令。DSH 需要 Node.js 22.12 或更高版本，Pi 需要 Node.js 22.19 或更高版本。

```sh
npm ci --prefix dsh-plugin
npm run verify --prefix dsh-plugin

npm ci --prefix pi-plugin
npm run verify --prefix pi-plugin
```

发布从本仓源码构建，每个插件包都附带对应源码与许可证。[发布流程](dsh-plugin/docs/release.md) · [工作台架构](docs/workbench-architecture.md) · [许可证](LICENSE)
